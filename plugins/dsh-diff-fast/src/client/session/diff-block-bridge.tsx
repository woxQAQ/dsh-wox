/**
 * Reversible bridge for `@deepseek-ai/dsh-client-ui-primitives/client`'s
 * `DiffBlock` export.
 *
 * `dsh-client-ui-tool`'s `ToolRow` resolves `primitives.DiffBlock` by property
 * lookup on the shared CJS exports object at render time, covering every
 * in-session file-mutation tool call (`edit`, `write`, `apply_patch`,
 * `str_replace_editor`, and any custom tool returning `meta.diffs`) while
 * keeping 100% of stock `ToolRow` header, links, context menus, and error cues.
 *
 * Disposing the bridge cleanly restores the original stock `DiffBlock`.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { languageForPath, type DiffBlockProps } from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { DiffFastConfig } from "../../types.ts";
import type { DiffTranslate } from "../engine/VirtualDiffView.tsx";
import { buildSectionsFromDiffHunks } from "./diff-parser.ts";
import { InlineDiffCard } from "./InlineDiffCard.tsx";

export interface SessionDiffBridgeDeps {
  readonly getConfig: () => DiffFastConfig;
  readonly subscribeConfig: (listener: () => void) => () => void;
  readonly translate: DiffTranslate;
}

export interface PrimitivesDiffModule {
  DiffBlock?: ((props: DiffBlockProps) => ReactNode) | undefined;
}

declare function require(id: string): unknown;

function resolvePrimitivesModule(): PrimitivesDiffModule | undefined {
  try {
    const mod = require("@deepseek-ai/dsh-client-ui-primitives/client");
    if (typeof mod === "object" && mod !== null) {
      return mod as PrimitivesDiffModule;
    }
  } catch {
    // Module unavailable in isolated test contexts.
  }
  return undefined;
}

export function createFastDiffBlock(deps: SessionDiffBridgeDeps) {
  return function FastDiffBlock({ diffs, maxLines, className }: DiffBlockProps): ReactNode {
    const [config, setConfig] = useState<DiffFastConfig>(() => deps.getConfig());
    useEffect(
      () =>
        deps.subscribeConfig(() => {
          setConfig(deps.getConfig());
        }),
      [],
    );

    const sections = useMemo(() => buildSectionsFromDiffHunks(diffs, languageForPath), [diffs]);
    if (sections.length === 0) return null;

    return (
      <InlineDiffCard
        variant="tool"
        sections={sections}
        compactMaxLines={maxLines}
        className={className}
        config={config}
        t={deps.translate}
      />
    );
  };
}

/**
 * Replace `DiffBlock` on the shared `@deepseek-ai/dsh-client-ui-primitives/client`
 * module exports object and return a disposer that restores the stock component.
 */
export function installDiffBlockBridge(
  deps: SessionDiffBridgeDeps,
  targetModule?: PrimitivesDiffModule,
): () => void {
  const mod = targetModule ?? resolvePrimitivesModule();
  if (mod === undefined) return () => {};

  const desc = Object.getOwnPropertyDescriptor(mod, "DiffBlock");
  if (desc !== undefined && desc.writable === false && desc.configurable === false) {
    return () => {};
  }

  const original = mod.DiffBlock;
  const replacement = createFastDiffBlock(deps);

  try {
    mod.DiffBlock = replacement;
  } catch {
    return () => {};
  }

  return () => {
    if (mod.DiffBlock === replacement) {
      mod.DiffBlock = original;
    }
  };
}
