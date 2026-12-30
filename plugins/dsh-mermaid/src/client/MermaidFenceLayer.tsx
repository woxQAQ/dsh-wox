/**
 * Chat Markdown fence HOC layer for `mermaid` and `mmd` code blocks.
 *
 * While the enclosing message streams, renders `children` (DSH's native
 * streaming code block) so incomplete syntax never flashes broken graphics.
 * Once settled, renders our native SVG diagram with a source toggle and
 * graceful fallback to `children` for unsupported/unrecognized syntax.
 */

import { useSyncExternalStore, type ReactNode } from "react";
import type {
  HocShare,
  PropsLocale,
  PropsRuntime,
  SlotMap,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import type {} from "@deepseek-ai/dsh-client-ui-chat/client";
import type {} from "@deepseek-ai/dsh-client-ui-theme/client";
import type { MermaidConfig } from "../types.ts";
import type { MERMAID_LOCALE_NS } from "./locales.ts";
import { MermaidDiagramCard } from "./MermaidDiagram.tsx";

export interface ConfigStore {
  readonly getSnapshot: () => MermaidConfig;
  readonly subscribe: (listener: () => void) => () => void;
}

export type MermaidFenceLayerProps = PropsRuntime<"conversation.chat.markdown.fence"> &
  HocShare<SlotMap["conversation.chat.markdown.fence"]> &
  PropsLocale<typeof MERMAID_LOCALE_NS>;

export function createMermaidFenceLayer(configStore: ConfigStore) {
  return function MermaidFenceLayer({
    code,
    streaming,
    children,
    useTheme,
    useDocumentPortal,
    t,
  }: MermaidFenceLayerProps): ReactNode {
    const activeTheme = useTheme((s) => s.active);
    const Portal = useDocumentPortal();
    const config = useSyncExternalStore(
      configStore.subscribe,
      configStore.getSnapshot,
      configStore.getSnapshot,
    );

    if (streaming) return children;

    return (
      <MermaidDiagramCard
        code={code}
        colorScheme={activeTheme.colorScheme}
        themeRevision={activeTheme}
        maxInlineHeight={config.maxInlineHeight}
        initialView={config.defaultView}
        t={t}
        Portal={Portal}
        sourceSlot={children}
      />
    );
  };
}
