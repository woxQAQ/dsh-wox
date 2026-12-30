/**
 * Built-in stdio Language Server catalog, `PATH` binary detection, user
 * override merging, and project root marker resolution.
 */

import { accessSync, constants, existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { extensionOfPath, inferLanguageId, type LspServerOverrideConfig } from "../shared.ts";

export interface LspServerCandidate {
  readonly command: string;
  readonly args: readonly string[];
}

export interface LspServerSpec {
  readonly id: string;
  readonly label: string;
  readonly candidates: readonly LspServerCandidate[];
  readonly extensions: readonly string[];
  readonly languageIds: Readonly<Record<string, string>>;
  readonly rootMarkers: readonly string[];
  readonly initializationOptions?: Record<string, unknown> | undefined;
  readonly enabled: boolean;
}

export interface ResolvedLspServer {
  readonly spec: LspServerSpec;
  readonly command: string;
  readonly args: readonly string[];
  readonly binaryPath: string | null;
  readonly available: boolean;
}

export const BUILTIN_LSP_SPECS: readonly LspServerSpec[] = [
  {
    id: "typescript",
    label: "TypeScript / JavaScript",
    candidates: [
      { command: "typescript-language-server", args: ["--stdio"] },
      { command: "vtsls", args: ["--stdio"] },
    ],
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    languageIds: {
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
    },
    rootMarkers: ["tsconfig.json", "jsconfig.json", "package.json"],
    enabled: true,
  },
  {
    id: "rust",
    label: "Rust (rust-analyzer)",
    candidates: [{ command: "rust-analyzer", args: [] }],
    extensions: [".rs"],
    languageIds: { ".rs": "rust" },
    rootMarkers: ["Cargo.toml", "rust-project.json"],
    enabled: true,
  },
  {
    id: "go",
    label: "Go (gopls)",
    candidates: [{ command: "gopls", args: [] }],
    extensions: [".go"],
    languageIds: { ".go": "go" },
    rootMarkers: ["go.work", "go.mod"],
    enabled: true,
  },
  {
    id: "python",
    label: "Python (Pyright)",
    candidates: [
      { command: "basedpyright-langserver", args: ["--stdio"] },
      { command: "pyright-langserver", args: ["--stdio"] },
      { command: "pylsp", args: [] },
    ],
    extensions: [".py", ".pyi"],
    languageIds: { ".py": "python", ".pyi": "python" },
    rootMarkers: ["pyproject.toml", "pyrightconfig.json", "setup.py", "requirements.txt"],
    enabled: true,
  },
  {
    id: "nix",
    label: "Nix (nixd / nil)",
    candidates: [
      { command: "nixd", args: [] },
      { command: "nil", args: [] },
    ],
    extensions: [".nix"],
    languageIds: { ".nix": "nix" },
    rootMarkers: ["flake.nix", "default.nix", "shell.nix"],
    enabled: true,
  },
  {
    id: "lua",
    label: "Lua (lua-language-server)",
    candidates: [{ command: "lua-language-server", args: [] }],
    extensions: [".lua"],
    languageIds: { ".lua": "lua" },
    rootMarkers: [".luarc.json", ".luarc.jsonc", ".stylua.toml"],
    enabled: true,
  },
  {
    id: "clangd",
    label: "C / C++ (clangd)",
    candidates: [{ command: "clangd", args: ["--background-index"] }],
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh"],
    languageIds: {
      ".c": "c",
      ".h": "c",
      ".cc": "cpp",
      ".cpp": "cpp",
      ".cxx": "cpp",
      ".hpp": "cpp",
      ".hh": "cpp",
    },
    rootMarkers: ["compile_commands.json", "CMakeLists.txt", "Makefile"],
    enabled: true,
  },
  {
    id: "zig",
    label: "Zig (zls)",
    candidates: [{ command: "zls", args: [] }],
    extensions: [".zig"],
    languageIds: { ".zig": "zig" },
    rootMarkers: ["build.zig", "build.zig.zon"],
    enabled: true,
  },
  {
    id: "bash",
    label: "Shell (bash-language-server)",
    candidates: [{ command: "bash-language-server", args: ["start"] }],
    extensions: [".sh", ".bash", ".zsh"],
    languageIds: { ".sh": "shellscript", ".bash": "shellscript", ".zsh": "shellscript" },
    rootMarkers: [".git"],
    enabled: true,
  },
];

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Locate an executable binary by absolute path or across `PATH`. */
export function findExecutableOnPath(
  command: string,
  envPath: string = process.env.PATH ?? "",
): string | null {
  if (command.includes("/")) {
    return isExecutable(command) ? command : null;
  }
  const dirs = envPath.split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = join(dir, command);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function normalizeExtension(ext: string): string {
  const trimmed = ext.trim().toLowerCase();
  return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}

/** Merge built-in server presets with user overrides from plugin configuration. */
export function buildServerCatalog(
  overrides: readonly LspServerOverrideConfig[] = [],
  envPath: string = process.env.PATH ?? "",
): ResolvedLspServer[] {
  const merged = new Map<string, LspServerSpec>();
  for (const builtin of BUILTIN_LSP_SPECS) {
    merged.set(builtin.id, builtin);
  }

  for (const override of overrides) {
    const id = override.id.trim();
    if (id.length === 0) continue;
    const extensions = override.extensions.map(normalizeExtension).filter((ext) => ext.length > 1);
    if (extensions.length === 0) continue;
    const languageIds: Record<string, string> = {};
    for (const ext of extensions) {
      languageIds[ext] = override.languageIds?.[ext] ?? inferLanguageId(`file${ext}`);
    }
    const existing = merged.get(id);
    merged.set(id, {
      id,
      label: override.label ?? existing?.label ?? id,
      candidates: [{ command: override.command, args: override.args ?? [] }],
      extensions,
      languageIds,
      rootMarkers: override.rootMarkers ?? existing?.rootMarkers ?? [".git"],
      initializationOptions: override.initializationOptions ?? existing?.initializationOptions,
      enabled: override.enabled ?? true,
    });
  }

  const resolved: ResolvedLspServer[] = [];
  for (const spec of merged.values()) {
    if (!spec.enabled) continue;
    let foundCommand = spec.candidates[0]!.command;
    let foundArgs = spec.candidates[0]!.args;
    let foundPath: string | null = null;

    for (const candidate of spec.candidates) {
      const hit = findExecutableOnPath(candidate.command, envPath);
      if (hit !== null) {
        foundCommand = candidate.command;
        foundArgs = candidate.args;
        foundPath = hit;
        break;
      }
    }

    resolved.push({
      spec,
      command: foundCommand,
      args: foundArgs,
      binaryPath: foundPath,
      available: foundPath !== null,
    });
  }

  return resolved;
}

/** Find the LSP server responsible for `filePath`, preferring available servers. */
export function matchServerForFile(
  catalog: readonly ResolvedLspServer[],
  filePath: string,
): { readonly server: ResolvedLspServer; readonly languageId: string } | undefined {
  const ext = extensionOfPath(filePath);
  if (ext.length === 0) return undefined;
  let fallbackMatch: ResolvedLspServer | undefined;
  for (const entry of catalog) {
    if (!entry.spec.extensions.includes(ext)) continue;
    if (entry.available) {
      return {
        server: entry,
        languageId: entry.spec.languageIds[ext] ?? inferLanguageId(filePath),
      };
    }
    if (fallbackMatch === undefined) fallbackMatch = entry;
  }
  if (fallbackMatch !== undefined) {
    return {
      server: fallbackMatch,
      languageId: fallbackMatch.spec.languageIds[ext] ?? inferLanguageId(filePath),
    };
  }
  return undefined;
}

/**
 * Resolve the nearest ancestor directory (up to `workspaceRoot`) containing one
 * of the language server's `rootMarkers`, defaulting to `workspaceRoot`.
 */
export function resolveProjectRoot(
  workspaceRoot: string,
  filePath: string,
  rootMarkers: readonly string[],
): string {
  if (rootMarkers.length === 0) return workspaceRoot;
  const normRoot = workspaceRoot.replace(/\/+$/, "");
  let cursor = dirname(filePath);

  while (cursor === normRoot || cursor.startsWith(`${normRoot}/`)) {
    for (const marker of rootMarkers) {
      if (existsSync(join(cursor, marker))) {
        return cursor;
      }
    }
    if (cursor === normRoot) break;
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  return workspaceRoot;
}
