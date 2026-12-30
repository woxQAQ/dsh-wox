/**
 * Browser client entry for `dsh-mermaid`.
 *
 * - Registers native Mermaid rendering on `conversation.chat.markdown.fence`
 *   for both `mermaid` and `mmd` language keys.
 * - When `ctx.documentPreviews` is available in the profile, also registers a
 *   standalone right-sidebar previewer for `.mmd` and `.mermaid` files.
 */

import type { Context as ClientContext } from "@deepseek-ai/cordis";
import type { SyncedConfig } from "@deepseek-ai/dsh-client-config/types";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type {} from "@deepseek-ai/dsh-client-ui-chat/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar-documentpreview/client";
import type {} from "@deepseek-ai/dsh-client-ui-theme/client";
import type { Config as MermaidHostConfig } from "../index.ts";
import { DEFAULT_MERMAID_CONFIG, type MermaidConfig } from "../types.ts";
import { de, en, es, fr, ja, MERMAID_LOCALE_NS, pt, ru, zh } from "./locales.ts";
import { MermaidDocumentBody } from "./MermaidDocumentBody.tsx";
import { createMermaidFenceLayer, type ConfigStore } from "./MermaidFenceLayer.tsx";

export const MERMAID_FENCE_ID = "dsh-mermaid/fence/mermaid";
export const MERMAID_DOCUMENT_ID = "dsh-mermaid/document";

export const inject = ["slots", "locale", "theme"];

function createConfigStore(
  ctx: ClientContext,
  config?: SyncedConfig<MermaidHostConfig>,
): ConfigStore {
  const read = (): MermaidConfig => ({
    defaultView: config?.defaultView?.get() ?? DEFAULT_MERMAID_CONFIG.defaultView,
    maxInlineHeight: config?.maxInlineHeight?.get() ?? DEFAULT_MERMAID_CONFIG.maxInlineHeight,
  });

  let snapshot = read();
  const listeners = new Set<() => void>();

  const refresh = () => {
    const next = read();
    if (
      next.defaultView === snapshot.defaultView &&
      next.maxInlineHeight === snapshot.maxInlineHeight
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) listener();
  };

  const defaultViewRef = config?.defaultView;
  if (defaultViewRef !== undefined) {
    ctx.effect(() => defaultViewRef.subscribe(refresh), "dsh-mermaid: watch defaultView");
  }
  const maxInlineHeightRef = config?.maxInlineHeight;
  if (maxInlineHeightRef !== undefined) {
    ctx.effect(() => maxInlineHeightRef.subscribe(refresh), "dsh-mermaid: watch maxInlineHeight");
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function apply(ctx: ClientContext, config?: SyncedConfig<MermaidHostConfig>): void {
  const dictionaries = { zh, en, ja, es, fr, de, ru, pt };
  ctx.effect(() => ctx.locale.register(MERMAID_LOCALE_NS, dictionaries), "dsh-mermaid: locale");

  const configStore = createConfigStore(ctx, config);
  const MermaidFenceLayer = createMermaidFenceLayer(configStore);

  ctx.effect(
    () =>
      ctx.slots.inject("conversation.chat.markdown.fence", () =>
        ctx.slots.register(
          {
            name: "conversation.chat.markdown.fence",
            key: "mermaid",
            id: MERMAID_FENCE_ID,
            locale: MERMAID_LOCALE_NS,
          },
          MermaidFenceLayer,
        ),
      ),
    "dsh-mermaid: fence mermaid",
  );

  ctx.effect(
    () =>
      ctx.slots.inject("conversation.chat.markdown.fence", () =>
        ctx.slots.register(
          {
            name: "conversation.chat.markdown.fence",
            key: "mmd",
            id: MERMAID_FENCE_ID,
            locale: MERMAID_LOCALE_NS,
          },
          MermaidFenceLayer,
        ),
      ),
    "dsh-mermaid: fence mmd",
  );

  // Optional right-sidebar previewer for standalone `.mmd` / `.mermaid` files.
  ctx.inject(["documentPreviews"], (subCtx) => {
    const t = subCtx.locale.bind(MERMAID_LOCALE_NS);
    subCtx.effect(
      () =>
        subCtx.documentPreviews.register({
          id: MERMAID_DOCUMENT_ID,
          extensions: ["mmd", "mermaid"],
          priority: "extension",
          title: () => t("viewer.label"),
          loading: "text-pages",
          wrap: false,
        }),
      "dsh-mermaid: document preview definition",
    );
    subCtx.effect(
      () =>
        subCtx.slots.inject("sidebar.right.tab.document", () =>
          subCtx.slots.register(
            {
              name: "sidebar.right.tab.document",
              key: MERMAID_DOCUMENT_ID,
              locale: MERMAID_LOCALE_NS,
            },
            MermaidDocumentBody,
          ),
        ),
      "dsh-mermaid: document preview body",
    );
  });
}
