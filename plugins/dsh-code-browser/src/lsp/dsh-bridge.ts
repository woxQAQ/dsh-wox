/**
 * Bridges detected stdio Language Servers from `LspManager` into DSH's native
 * `ctx.lsp` capability seam so Agent sessions also benefit from semantic
 * `goToDefinition`, `findReferences`, `goToImplementation`, and `hover` queries.
 *
 * Registers one `LspProvider` per available server independently: if another
 * plugin already owns an extension (raising `LSP_CONFLICT`), only that server
 * is skipped while all other non-conflicting servers remain active.
 */

import { realpath } from "node:fs/promises";
import { canonicalizeDirectory, resolveFilePath } from "../fs.ts";
import type { LspPosition, LspRange } from "../shared.ts";
import { filePathToUri } from "./client.ts";
import type { LspManager } from "./manager.ts";
import type { ResolvedLspServer } from "./presets.ts";

export type DshLspOperation = "goToDefinition" | "findReferences" | "goToImplementation" | "hover";

export interface DshLspLocation {
  readonly uri: string;
  readonly range: LspRange;
}

export interface DshLspHover {
  readonly contents: string;
  readonly range?: LspRange;
}

export interface DshLspProviderQuery {
  readonly operation: DshLspOperation;
  readonly filePath: string;
  readonly position: LspPosition;
  readonly workspaceRoot: string;
  readonly languageId: string;
}

export type DshLspQueryResult =
  | {
      readonly kind: "locations";
      readonly locations: readonly DshLspLocation[];
      readonly resolvedWorkspaceUri: string;
    }
  | {
      readonly kind: "hover";
      readonly hover: DshLspHover | null;
    };

export interface DshLspProvider {
  readonly id: string;
  readonly extensionToLanguage: Readonly<Record<string, string>>;
  query(request: DshLspProviderQuery, signal?: AbortSignal): Promise<DshLspQueryResult>;
}

export interface DshLspServiceLike {
  registerProvider(provider: DshLspProvider): () => void;
}

function createProviderForServer(manager: LspManager, server: ResolvedLspServer): DshLspProvider {
  return {
    id: `code-browser:${server.spec.id}`,
    extensionToLanguage: { ...server.spec.languageIds },
    async query(request: DshLspProviderQuery, signal?: AbortSignal): Promise<DshLspQueryResult> {
      const canonicalRoot = await canonicalizeDirectory(request.workspaceRoot);
      const resolvedPath = resolveFilePath(canonicalRoot, request.filePath);
      const filePath = await realpath(resolvedPath).catch(() => resolvedPath);
      const client = manager.acquireClient(server, canonicalRoot, filePath);

      if (request.operation === "hover") {
        const hover = await client.hover(filePath, request.languageId, request.position, signal);
        return {
          kind: "hover",
          hover:
            hover === null
              ? null
              : {
                  contents: hover.markdown,
                  ...(hover.range !== undefined ? { range: hover.range } : {}),
                },
        };
      }

      const opKind =
        request.operation === "goToDefinition"
          ? "definition"
          : request.operation === "goToImplementation"
            ? "implementation"
            : "references";

      const locations = await client.locations(
        opKind,
        filePath,
        request.languageId,
        request.position,
        canonicalRoot,
        signal,
      );
      return {
        kind: "locations",
        locations: locations.map((loc) => ({
          uri: filePathToUri(loc.path),
          range: loc.range,
        })),
        resolvedWorkspaceUri: filePathToUri(canonicalRoot),
      };
    },
  };
}

/**
 * Register every available server from `manager.catalog` on `lspService`.
 * Returns a single disposer that unregisters all providers cleanly.
 */
export function registerServersWithDshLsp(
  lspService: DshLspServiceLike,
  manager: LspManager,
): { readonly registeredIds: readonly string[]; readonly dispose: () => void } {
  const disposers: Array<() => void> = [];
  const registeredIds: string[] = [];

  for (const server of manager.catalog) {
    if (!server.available) continue;
    const provider = createProviderForServer(manager, server);
    try {
      const dispose = lspService.registerProvider(provider);
      disposers.push(dispose);
      registeredIds.push(provider.id);
    } catch {
      // Skip servers whose extensions are already claimed by a higher-priority provider.
    }
  }

  return {
    registeredIds,
    dispose: () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          /* ignore */
        }
      }
    },
  };
}
