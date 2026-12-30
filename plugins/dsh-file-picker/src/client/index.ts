/**
 * Browser Client entry for `dsh-file-picker`.
 *
 * - Mounts a tiny renderless probe in `conversation.input.overlay` inside every
 *   active composer card (`[data-composer-card]`) to intercept clicks on its
 *   hidden `<input type="file">` and prevent the OS system file picker.
 * - Mounts the in-app Miller-column `FilePickerDialog` in `shell.overlay`.
 * - Disabling or unloading this plugin removes all listeners and slots cleanly,
 *   restoring the stock OS file dialog immediately.
 */

import type { Context as ClientContext } from "@deepseek-ai/cordis";
import type { ISessions } from "@deepseek-ai/dsh-api-session-controller/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import { FilePickerController } from "./controller.ts";
import {
  ComposerFilePickerProbe,
  FilePickerOverlay,
  type ComposerProbeInjected,
  type FilePickerOverlayInjected,
} from "./FilePickerDialog.tsx";
import {
  FILE_PICKER_DICTIONARIES,
  FILE_PICKER_LOCALE_NS,
  formatMessage,
  type FilePickerLocaleKey,
} from "./locales.ts";

export { deliverFilesToInput, fetchHostDirectory, fetchHostImageFile } from "./api.ts";
export {
  FilePickerController,
  type CommitResult,
  type FilePickerActiveRequest,
  type FilePickerDirectoryOptions,
  type FilePickerDirectoryRequest,
  type FilePickerHostDeps,
  type FilePickerSessionRequest,
  type IFilePickerService,
} from "./controller.ts";
export {
  ComposerFilePickerProbe,
  FilePickerDialog,
  FilePickerOverlay,
  type ComposerProbeInjected,
  type ComposerProbeProps,
  type FilePickerDialogProps,
  type FilePickerOverlayInjected,
  type FilePickerOverlayProps,
} from "./FilePickerDialog.tsx";
export {
  en,
  FILE_PICKER_DICTIONARIES,
  FILE_PICKER_LOCALE_NS,
  formatMessage,
  zh,
  type FilePickerLocaleDict,
  type FilePickerLocaleKey,
} from "./locales.ts";
export { FILE_PICKER_CSS } from "./styles.ts";

function projectedString(values: object | undefined, key: string): string | undefined {
  if (values === undefined) return undefined;
  const value: unknown = Reflect.get(values, key);
  return typeof value === "string" ? value : undefined;
}

function resolveSessionDirectory(sessions: ISessions, sessionId: SessionId): string | undefined {
  const live: unknown = sessions
    .binding(sessionId)
    ?.session.projections.faceOf("workingDirectory")
    .getSnapshot();
  if (typeof live === "string" && live !== "") return live;
  const list = sessions.list.getSnapshot();
  return (
    projectedString(list.projectionsBySession[sessionId]?.values, "workingDirectory") ??
    projectedString(list.byId[sessionId]?.projectionValues, "workingDirectory") ??
    list.byId[sessionId]?.cwd
  );
}

export const inject = ["slots", "locale", "sessions", "conversation"];

export function apply(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(FILE_PICKER_LOCALE_NS, FILE_PICKER_DICTIONARIES),
    "dsh-file-picker: locale dictionaries",
  );

  const rawTranslate = ctx.locale.bind(FILE_PICKER_LOCALE_NS);
  const translate = (key: FilePickerLocaleKey, params?: Record<string, string | number>): string =>
    formatMessage(rawTranslate(key as never, params), params);

  const sessions = ctx.get("sessions") as ISessions;
  const controller = new FilePickerController({
    resolveWorkspacePath: (sessionId) => resolveSessionDirectory(sessions, sessionId),
    resolveSessionInput: (sessionId) => {
      const binding = sessions.binding(sessionId);
      if (binding === undefined) return undefined;
      return ctx.conversation.input.for(binding.ctx);
    },
    t: translate,
  });
  ctx.effect(
    () => () => {
      controller.dispose();
    },
    "dsh-file-picker: controller lifetime",
  );

  // Provide `ctx.filePicker` so sibling plugins (e.g. `dsh-code-browser`) can open the
  // Miller-column directory picker directly without coupling to DOM or Host routes.
  ctx.effect(() => {
    const disposeService = ctx.reflect.provide("filePicker", controller);
    return () => {
      void disposeService();
    };
  }, "dsh-file-picker: provide ctx.filePicker");

  const probeFace: ComposerProbeInjected = {
    attachComposerCard: (card, sessionId) => controller.attachComposerCard(card, sessionId),
  };
  const overlayFace: FilePickerOverlayInjected = {
    controller,
    translate,
  };

  ctx.effect(
    () =>
      ctx.slots.inject("conversation.input.overlay", () =>
        ctx.slots.register(
          {
            name: "conversation.input.overlay",
            id: "file-picker.composer-probe",
            inject: () => probeFace,
          },
          ComposerFilePickerProbe,
        ),
      ),
    "dsh-file-picker: register composer probe",
  );

  ctx.effect(
    () =>
      ctx.slots.inject("shell.overlay", () =>
        ctx.slots.register(
          {
            name: "shell.overlay",
            id: "file-picker.dialog",
            inject: () => overlayFace,
          },
          FilePickerOverlay,
        ),
      ),
    "dsh-file-picker: register overlay modal",
  );
}
