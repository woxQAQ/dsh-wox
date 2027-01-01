/**
 * Browser Client entry for `dsh-code-browser`.
 *
 * Mounts an L1 activity-rail section into `dsh-sidebar-enhance`:
 * - `sidebar.sections` (L1 icon)
 * - `sidebar.section.panel` (`key: 'code-browser'`, L2 Explorer/Search/Symbols pane)
 * - `ctx.leftSidebar.registerSection({ id: 'code-browser', mainPanelId: 'code-browser', ... })`
 * - `main` (`key: 'code-browser'`, VS Code-like read-only IDE view)
 */

import { createElement, useEffect, useState } from "react";
import type { Workbench, WorkspaceRef } from "../../../_shared/workbench.ts";
import type { Context as ClientContext } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-api-workspace-controller/client";
import type {} from "@deepseek-ai/dsh-client-ui-workspace/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots/client";
import { CODE_BROWSER_SECTION_ID } from "../shared.ts";
import { ExplorerPane } from "./ExplorerPane.tsx";
import { CodeBrowserRailIcon, type FileIconsBridgeLike } from "./icons.tsx";
import { IdeMainPanel } from "./IdeMainPanel.tsx";
import {
  CODE_BROWSER_DICTIONARIES,
  CODE_BROWSER_LOCALE_NS,
  type CodeBrowserLocaleKey,
} from "./locales.ts";
import { CodeBrowserStore } from "./state.ts";
import { bindFileTabs, sameWorkspace } from "./workbench.ts";
import { QuickPicker } from "./QuickPicker.tsx";

export * from "./api.ts";
export * from "./state.ts";
export * from "./highlight.ts";
export * from "./locales.ts";
export * from "./icons.tsx";
export * from "./ExplorerPane.tsx";
export * from "./CodeViewport.tsx";
export * from "./hover-markdown.ts";
export * from "./hover-controller.ts";
export * from "./markdown-utils.ts";
export * from "./HoverCard.tsx";
export * from "./BottomDrawer.tsx";
export * from "./QuickPicker.tsx";
export * from "./IdeMainPanel.tsx";
export { CODE_BROWSER_CSS } from "./styles.ts";

interface LeftSidebarServiceLike {
  registerSection(definition: {
    readonly id: string;
    readonly label: string | (() => string);
    readonly order?: number;
    readonly group?: "primary" | "bottom";
    readonly mainPanelId?: string | null;
    readonly hasPanel?: boolean;
  }): () => void;
}

interface FilePickerServiceLike {
  readonly pickDirectory?: (options?: {
    readonly initialPath?: string | undefined;
    readonly title?: string | undefined;
  }) => Promise<string | null>;
}

export const inject = ["slots", "locale", "uiSession", "sessions", "conversation", "layout"];

export function apply(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(CODE_BROWSER_LOCALE_NS, CODE_BROWSER_DICTIONARIES),
    "dsh-code-browser: register locale dictionaries",
  );

  const rawTranslate = ctx.locale.bind(CODE_BROWSER_LOCALE_NS);
  const translate = (key: CodeBrowserLocaleKey): string => rawTranslate(key as never);

  const store = new CodeBrowserStore();
  ctx.inject(["workbench" as never], (subCtx) => {
    const workbench = subCtx.get("workbench" as never) as Workbench | undefined;
    if (!workbench) return;
    subCtx.effect(
      () =>
        bindFileTabs(
          store,
          workbench,
          () => {
            ctx.layout.selectPanel(CODE_BROWSER_SECTION_ID as MainPanelId);
          },
          (pane, workspace) =>
            createElement(IdeMainPanel, {
              key: JSON.stringify([workspace.id, workspace.path]),
              store: pane,
              workspacePaths: [workspace.path],
              getCommentTarget: () => workbench.getTargetSessionId(),
              resolveInput: () =>
                sameWorkspace(workbench.getWorkspace(), workspace) ? resolveInput() : undefined,
              t: translate,
            }),
        ),
      "dsh-code-browser: bind workspace file tabs",
    );

    // Canceling the launcher must leave the current conversation or panel in place.
    const FileLauncher = () => {
      const [workspace, setWorkspace] = useState<WorkspaceRef | null>(null);
      useEffect(
        () =>
          workbench.registerLauncher({
            id: "code-browser.open-file",
            group: "tools",
            title: translate("welcome.quickOpen"),
            create: (target) => setWorkspace(target),
          }),
        [],
      );
      useEffect(
        () =>
          workbench.subscribe(() => {
            if (!sameWorkspace(workbench.getWorkspace(), workspace)) setWorkspace(null);
          }),
        [workspace],
      );
      if (!workspace || !sameWorkspace(workbench.getWorkspace(), workspace)) return null;
      const current = () => sameWorkspace(workbench.getWorkspace(), workspace);
      const active = store.getSnapshot();
      const file = active.tabs.find((tab) => tab.path === active.activeTabPath);
      return createElement(QuickPicker, {
        mode: "files",
        root: workspace.path,
        activeFilePath: file?.path ?? null,
        activeLineCount: file?.doc?.lineCount ?? 1,
        documentSymbols: file?.symbols ?? [],
        t: translate,
        onClose: () => setWorkspace(null),
        onOpenFile: (path) => {
          if (current()) void store.openFile(path, { pinned: true });
        },
        onJumpToLocation: (path, range) => {
          if (current()) store.jumpToRange(path, range);
        },
        onGoToLine: (line) => {
          if (file && current()) void store.openFile(file.path, { line, pinned: true });
        },
      });
    };
    subCtx.effect(
      () =>
        subCtx.slots.inject("shell.overlay", () =>
          subCtx.slots.register(
            { name: "shell.overlay", id: "code-browser.open-file" },
            FileLauncher,
          ),
        ),
      "dsh-code-browser: register workbench file launcher",
    );
  });
  ctx.effect(
    () => () => {
      store.dispose();
    },
    "dsh-code-browser: store lifetime",
  );

  const getFileIcons = (): FileIconsBridgeLike | undefined =>
    ctx.get("fileIcons" as never) as FileIconsBridgeLike | undefined;

  const getFilePicker = (): FilePickerServiceLike | undefined =>
    ctx.get("filePicker" as never) as FilePickerServiceLike | undefined;

  // L1 Activity Rail Icon (`sidebar.sections`)
  function RailIcon({ size }: { readonly size: number }) {
    return createElement(CodeBrowserRailIcon, { size });
  }

  // L2 Explorer / Search Panel (`sidebar.section.panel`, key `'code-browser'`)
  function L2ExplorerHost(props: PropsRuntime<"main">) {
    const workspaces = props.useWorkspaces((snapshot) => snapshot.items);
    const options = workspaces.map((ws) => ({
      id: ws.workspaceId,
      title: ws.title,
      path: ws.path,
    }));
    const picker = getFilePicker();
    const onPickDirectory =
      typeof picker?.pickDirectory === "function"
        ? (initialPath?: string) => picker.pickDirectory!({ initialPath })
        : undefined;
    return createElement(ExplorerPane, {
      store,
      workspaces: options,
      fileIcons: getFileIcons(),
      onPickDirectory,
      t: translate,
    });
  }

  // Main Panel VS Code-like Read-Only IDE (`main`, key `'code-browser'`)
  const resolveInput = () => {
    const key = ctx.uiSession.adapter.current.getSnapshot().key;
    const workbench = ctx.get("workbench" as never) as Workbench | undefined;
    if (workbench?.getWorkspace() && workbench.getTargetSessionId() !== key) return undefined;
    const binding = key && ctx.sessions.binding(key as SessionId);
    return binding ? ctx.conversation.input.for(binding.ctx) : undefined;
  };

  function MainIdeHost(props: PropsRuntime<"main">) {
    const workspaces = props.useWorkspaces((snapshot) => snapshot.items);
    const paths = workspaces.map((ws) => ws.path);
    return createElement(IdeMainPanel, {
      store,
      workspacePaths: paths,
      resolveInput,
      t: translate,
    });
  }

  // Register L1 rail icon slot.
  ctx.effect(
    () =>
      ctx.slots.inject("sidebar.sections" as never, () =>
        ctx.slots.register(
          {
            name: "sidebar.sections" as never,
            id: CODE_BROWSER_SECTION_ID,
            order: -500,
            label: () => translate("section.title"),
          } as never,
          RailIcon as never,
        ),
      ),
    "dsh-code-browser: register L1 rail section icon",
  );

  // Register L2 contextual Explorer panel slot.
  ctx.effect(
    () =>
      ctx.slots.inject("sidebar.section.panel" as never, () =>
        ctx.slots.register(
          {
            name: "sidebar.section.panel" as never,
            key: CODE_BROWSER_SECTION_ID,
          } as never,
          L2ExplorerHost as never,
        ),
      ),
    "dsh-code-browser: register L2 explorer panel",
  );

  // Register Main IDE panel slot.
  ctx.effect(
    () =>
      ctx.slots.inject("main", () =>
        ctx.slots.register(
          {
            name: "main",
            key: CODE_BROWSER_SECTION_ID,
          },
          MainIdeHost,
        ),
      ),
    "dsh-code-browser: register main IDE panel",
  );

  // Register section metadata with `dsh-sidebar-enhance`'s `ctx.leftSidebar` service
  // so clicking the L1 icon synchronously switches Main to `'code-browser'` AND opens L2.
  ctx.inject(["leftSidebar" as never], (subCtx) => {
    const leftSidebar = subCtx.get("leftSidebar" as never) as LeftSidebarServiceLike | undefined;
    if (leftSidebar === undefined || typeof leftSidebar.registerSection !== "function") return;
    subCtx.effect(
      () =>
        leftSidebar.registerSection({
          id: CODE_BROWSER_SECTION_ID,
          label: () => translate("section.title"),
          order: -500,
          group: "primary",
          mainPanelId: CODE_BROWSER_SECTION_ID,
          hasPanel: true,
        }),
      "dsh-code-browser: register leftSidebar section metadata",
    );
  });
}
