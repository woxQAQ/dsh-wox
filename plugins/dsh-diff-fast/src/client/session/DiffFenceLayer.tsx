/**
 * High-performance replacement for `@deepseek-ai/dsh-client-ui-chat`'s
 * `diff` and `patch` Markdown fence layers (`conversation.chat.markdown.fence`),
 * mounted at `priority: -10` with the exact stock slot `id` so DSH's `hoc` slot
 * cell shadows the stock renderer cleanly and reversibly.
 */

import { useMemo, type ReactNode } from "react";
import {
  languageForPath,
  type MarkdownDelegateFenceInfo,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import { useDiffConfig, type DiffViewDeps } from "../view-deps.ts";
import {
  DIFF_FENCE_KEYS,
  DIFF_FENCE_SLOT_ID,
  DIFF_FENCE_SLOT_NAME,
  parseUnifiedDiffText,
} from "./diff-parser.ts";
import { InlineDiffCard } from "./InlineDiffCard.tsx";

export { DIFF_FENCE_KEYS, DIFF_FENCE_SLOT_ID, DIFF_FENCE_SLOT_NAME };

export type DiffFenceDeps = DiffViewDeps;

type DiffFenceProps = MarkdownDelegateFenceInfo & {
  readonly children?: ReactNode;
};

export function createFastDiffFenceLayer(deps: DiffFenceDeps) {
  return function FastDiffFenceLayer({ lang, code, children }: DiffFenceProps): ReactNode {
    const config = useDiffConfig(deps);

    const sections = useMemo(() => parseUnifiedDiffText(code, languageForPath), [code]);
    if (sections.length === 0) {
      return children ?? null;
    }

    return (
      <InlineDiffCard
        variant="fence"
        sections={sections}
        rawCopyText={code}
        langLabel={lang}
        config={config}
        t={deps.translate}
      />
    );
  };
}
