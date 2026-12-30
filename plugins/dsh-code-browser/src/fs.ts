/**
 * Host read-only filesystem & search operations for `dsh-code-browser`.
 *
 * Strictly read-only: no file writes, deletes, renames, or arbitrary shell execution.
 * Directory listings and workspace searches stay anchored to a validated root directory,
 * while individual file reads also permit read-only inspection of external targets
 * (e.g. `.d.ts` definitions or `/nix/store` standard library sources jumped to by LSP).
 */

import { spawn } from "node:child_process";
import { lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  basenameOfPath,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_SEARCH_RESULTS,
  DEFAULT_MAX_TREE_ENTRIES,
  detectImageMediaType,
  fuzzyScore,
  inferLanguageId,
  toRelativePath,
  type BrowserFileDocument,
  type BrowserFileSearchMatch,
  type BrowserFileSearchResponse,
  type BrowserTextSearchHit,
  type BrowserTextSearchResponse,
  type BrowserTreeEntry,
  type BrowserTreeListing,
  type TreeEntryKind,
} from "./shared.ts";

export type CodeBrowserFsErrorCode =
  | "invalid-path"
  | "not-found"
  | "not-directory"
  | "not-file"
  | "permission-denied"
  | "too-large";

export class CodeBrowserFsError extends Error {
  readonly code: CodeBrowserFsErrorCode;
  readonly status: number;

  constructor(code: CodeBrowserFsErrorCode, status: number, message: string) {
    super(message);
    this.name = "CodeBrowserFsError";
    this.code = code;
    this.status = status;
  }
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const SKIPPED_WALK_DIRS = new Set([
  ".git",
  "node_modules",
  ".direnv",
  "target",
  "dist",
  ".next",
  ".nuxt",
  "__pycache__",
  ".venv",
  ".cache",
]);

function mapFsError(error: unknown, targetPath: string): CodeBrowserFsError {
  if (error instanceof CodeBrowserFsError) return error;
  const err = error as NodeJS.ErrnoException | undefined;
  if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
    return new CodeBrowserFsError("not-found", 404, `Path does not exist: ${targetPath}`);
  }
  if (err?.code === "EACCES" || err?.code === "EPERM") {
    return new CodeBrowserFsError("permission-denied", 403, `Permission denied: ${targetPath}`);
  }
  const msg = error instanceof Error ? error.message : String(error);
  return new CodeBrowserFsError("invalid-path", 400, msg);
}

export function normalizePathInput(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "") {
    throw new CodeBrowserFsError("invalid-path", 400, "Path must not be empty");
  }
  if (trimmed.includes("\0")) {
    throw new CodeBrowserFsError("invalid-path", 400, "Path must not contain NUL bytes");
  }
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return trimmed;
}

export async function canonicalizeDirectory(rawDir: string): Promise<string> {
  const expanded = normalizePathInput(rawDir);
  if (!isAbsolute(expanded)) {
    throw new CodeBrowserFsError("invalid-path", 400, `Root directory must be absolute: ${rawDir}`);
  }
  try {
    const canonical = await realpath(expanded);
    const info = await stat(canonical);
    if (!info.isDirectory()) {
      throw new CodeBrowserFsError("not-directory", 400, `Not a directory: ${canonical}`);
    }
    return canonical;
  } catch (error) {
    throw mapFsError(error, expanded);
  }
}

export function resolveFilePath(root: string, rawPath: string): string {
  const normalized = normalizePathInput(rawPath);
  return isAbsolute(normalized) ? resolve(normalized) : resolve(root, normalized);
}

/** Detect binary content by scanning the first 8 KiB for NUL bytes or excessive control bytes. */
export function isLikelyBinaryBuffer(buf: Uint8Array): boolean {
  const limit = Math.min(buf.byteLength, 8192);
  if (limit === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < limit; i += 1) {
    const byte = buf[i]!;
    if (byte === 0) return true;
    if (byte < 7 || (byte > 14 && byte < 32 && byte !== 27)) {
      suspicious += 1;
    }
  }
  return suspicious / limit > 0.2;
}

function isInsideGitMetadataDir(dirPath: string): boolean {
  return dirPath.split("/").includes(".git");
}

/**
 * Batch-resolve gitignored entry names inside `dirPath` via `git check-ignore --stdin -z`.
 * Supports root `.gitignore`, nested `.gitignore` files, negation patterns, `.git/info/exclude`,
 * and global excludes, while gracefully returning an empty set outside Git repositories.
 */
async function resolveGitIgnoredNames(
  dirPath: string,
  names: readonly string[],
  signal?: AbortSignal,
): Promise<ReadonlySet<string>> {
  signal?.throwIfAborted();
  if (names.length === 0) return new Set<string>();
  if (isInsideGitMetadataDir(dirPath)) return new Set<string>(names);

  const ignored = new Set<string>();
  const candidates: string[] = [];
  for (const name of names) {
    if (name === ".git") {
      ignored.add(name);
    } else {
      candidates.push(name);
    }
  }
  if (candidates.length === 0) return ignored;

  const stdinPayload = Buffer.from(`${candidates.join("\0")}\0`, "utf8");
  const matched = await new Promise<readonly string[]>((resolvePromise) => {
    let child;
    try {
      child = spawn("git", ["check-ignore", "--stdin", "-z"], {
        cwd: dirPath,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      resolvePromise([]);
      return;
    }

    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (items: readonly string[]) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolvePromise(items);
    };
    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish([]);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.stdin.on("error", () => {
      /* ignore EPIPE if git exits early (e.g. non-git dir) */
    });
    child.on("error", () => {
      finish([]);
    });
    child.on("close", (code) => {
      if (code !== 0) {
        finish([]);
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8");
      const out = raw.split("\0").filter((item) => item.length > 0);
      finish(out);
    });

    try {
      child.stdin.end(stdinPayload);
    } catch {
      // Ignore write error on immediate exit.
    }
  });

  signal?.throwIfAborted();
  for (const item of matched) {
    ignored.add(item.replace(/\/+$/, ""));
  }
  return ignored;
}

export interface ListDirectoryOptions {
  readonly root: string;
  readonly path?: string | undefined;
  readonly showHidden?: boolean | undefined;
  readonly maxEntries?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export async function listBrowserDirectory(
  options: ListDirectoryOptions,
): Promise<BrowserTreeListing> {
  options.signal?.throwIfAborted();
  const canonicalRoot = await canonicalizeDirectory(options.root);
  options.signal?.throwIfAborted();
  const targetInput =
    options.path === undefined || options.path === ""
      ? canonicalRoot
      : resolveFilePath(canonicalRoot, options.path);
  const canonicalTarget = await canonicalizeDirectory(targetInput);
  options.signal?.throwIfAborted();
  const rel = toRelativePath(canonicalRoot, canonicalTarget);
  if (rel.external) {
    throw new CodeBrowserFsError(
      "invalid-path",
      400,
      "Directory listing must remain inside the selected workspace root",
    );
  }

  const showHidden = options.showHidden ?? true;
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_TREE_ENTRIES);

  let dirents;
  try {
    dirents = await readdir(canonicalTarget, { withFileTypes: true });
  } catch (error) {
    throw mapFsError(error, canonicalTarget);
  }

  const entries: BrowserTreeEntry[] = [];
  for (const dirent of dirents) {
    options.signal?.throwIfAborted();
    const name = dirent.name;
    const hidden = name.startsWith(".");
    if (!showHidden && hidden) continue;

    const entryPath = join(canonicalTarget, name);
    const entryRel = toRelativePath(canonicalRoot, entryPath).relativePath;
    let kind: TreeEntryKind = "other";
    let size = 0;
    const isSymlink = dirent.isSymbolicLink();

    if (dirent.isDirectory()) {
      kind = "directory";
    } else if (dirent.isFile()) {
      kind = "file";
      try {
        const st = await lstat(entryPath);
        size = st.size;
      } catch {
        size = 0;
      }
    } else if (isSymlink) {
      try {
        const st = await stat(entryPath);
        kind = st.isDirectory() ? "directory" : st.isFile() ? "file" : "symlink";
        size = st.isFile() ? st.size : 0;
      } catch {
        kind = "symlink";
      }
    }

    entries.push({
      name,
      path: entryPath,
      relativePath: entryRel,
      kind,
      hidden,
      ignored: false,
      size,
      isSymlink,
    });
  }

  options.signal?.throwIfAborted();
  entries.sort((left, right) => {
    const leftDir = left.kind === "directory" ? 0 : 1;
    const rightDir = right.kind === "directory" ? 0 : 1;
    if (leftDir !== rightDir) return leftDir - rightDir;
    return NATURAL_COLLATOR.compare(left.name, right.name);
  });

  const truncated = entries.length > maxEntries;
  const sliced = truncated ? entries.slice(0, maxEntries) : entries;
  const ignoredNames = await resolveGitIgnoredNames(
    canonicalTarget,
    sliced.map((entry) => entry.name),
    options.signal,
  );
  options.signal?.throwIfAborted();
  const finalEntries =
    ignoredNames.size === 0
      ? sliced
      : sliced.map((entry) => (ignoredNames.has(entry.name) ? { ...entry, ignored: true } : entry));

  return {
    root: canonicalRoot,
    path: canonicalTarget,
    relativePath: rel.relativePath,
    entries: finalEntries,
    truncated,
  };
}

export interface ReadBrowserFileOptions {
  readonly root: string;
  readonly path: string;
  readonly maxBytes?: number | undefined;
  readonly rawRoutePrefix?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export async function readBrowserFile(
  options: ReadBrowserFileOptions,
): Promise<BrowserFileDocument> {
  options.signal?.throwIfAborted();
  const canonicalRoot = await canonicalizeDirectory(options.root);
  options.signal?.throwIfAborted();
  const targetInput = resolveFilePath(canonicalRoot, options.path);

  let canonicalFile: string;
  let info;
  try {
    canonicalFile = await realpath(targetInput);
    info = await stat(canonicalFile);
  } catch (error) {
    throw mapFsError(error, targetInput);
  }

  options.signal?.throwIfAborted();
  if (!info.isFile()) {
    throw new CodeBrowserFsError("not-file", 400, `Not a regular file: ${canonicalFile}`);
  }

  const maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_FILE_BYTES);
  const { relativePath, external } = toRelativePath(canonicalRoot, canonicalFile);
  const name = basenameOfPath(canonicalFile);
  const languageId = inferLanguageId(canonicalFile);
  const mediaType = detectImageMediaType(canonicalFile);
  const rawRoute = options.rawRoutePrefix ?? "api/code-browser.raw";

  if (mediaType !== undefined && mediaType !== "image/svg+xml") {
    return {
      path: canonicalFile,
      relativePath,
      name,
      external,
      kind: info.size > maxBytes * 4 ? "too-large" : "image",
      size: info.size,
      mtimeMs: info.mtimeMs,
      languageId,
      mediaType,
      rawUrl: `${rawRoute}?path=${encodeURIComponent(canonicalFile)}`,
    };
  }

  if (info.size > maxBytes) {
    return {
      path: canonicalFile,
      relativePath,
      name,
      external,
      kind: "too-large",
      size: info.size,
      mtimeMs: info.mtimeMs,
      languageId,
    };
  }

  let bytes: Buffer;
  try {
    bytes = await readFile(canonicalFile, { signal: options.signal });
  } catch (error) {
    options.signal?.throwIfAborted();
    throw mapFsError(error, canonicalFile);
  }
  options.signal?.throwIfAborted();

  if (isLikelyBinaryBuffer(bytes)) {
    return {
      path: canonicalFile,
      relativePath,
      name,
      external,
      kind: "binary",
      size: info.size,
      mtimeMs: info.mtimeMs,
      languageId,
    };
  }

  const text = bytes.toString("utf8");
  const lineCount = text.length === 0 ? 1 : text.split(/\r?\n/).length;
  return {
    path: canonicalFile,
    relativePath,
    name,
    external,
    kind: "text",
    size: info.size,
    mtimeMs: info.mtimeMs,
    languageId,
    text,
    lineCount,
    ...(mediaType !== undefined
      ? { mediaType, rawUrl: `${rawRoute}?path=${encodeURIComponent(canonicalFile)}` }
      : {}),
  };
}

export async function readBrowserRawFile(
  rawPath: string,
  maxBytes: number = DEFAULT_MAX_FILE_BYTES * 4,
  signal?: AbortSignal,
): Promise<{ readonly bytes: Uint8Array; readonly mediaType: string; readonly size: number }> {
  signal?.throwIfAborted();
  const normalized = normalizePathInput(rawPath);
  if (!isAbsolute(normalized)) {
    throw new CodeBrowserFsError("invalid-path", 400, `Raw file path must be absolute: ${rawPath}`);
  }
  let canonicalFile: string;
  let info;
  try {
    canonicalFile = await realpath(normalized);
    info = await stat(canonicalFile);
  } catch (error) {
    throw mapFsError(error, normalized);
  }
  signal?.throwIfAborted();
  if (!info.isFile()) {
    throw new CodeBrowserFsError("not-file", 400, `Not a regular file: ${canonicalFile}`);
  }
  if (info.size > maxBytes) {
    throw new CodeBrowserFsError(
      "too-large",
      413,
      `File exceeds raw preview cap (${info.size} bytes)`,
    );
  }
  const bytes = await readFile(canonicalFile, { signal });
  signal?.throwIfAborted();
  const mediaType = detectImageMediaType(canonicalFile) ?? "application/octet-stream";
  return { bytes, mediaType, size: bytes.byteLength };
}

/** Read a single 0-based line snippet from a file (used to enrich LSP location results). */
export async function readLinePreview(
  filePath: string,
  zeroBasedLine: number,
): Promise<string | undefined> {
  if (zeroBasedLine < 0) return undefined;
  try {
    const handle = await open(filePath, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > DEFAULT_MAX_FILE_BYTES) return undefined;
      const content = await handle.readFile({ encoding: "utf8" });
      const lines = content.split(/\r?\n/);
      const raw = lines[zeroBasedLine];
      return raw === undefined ? undefined : raw.trim().slice(0, 220);
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

function runSubprocessCapture(
  cmd: string,
  args: readonly string[],
  cwd: string,
  signal?: AbortSignal,
  maxStdoutBytes: number = 4 * 1024 * 1024,
): Promise<{ readonly exitCode: number | null; readonly stdout: string } | null> {
  signal?.throwIfAborted();
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      resolvePromise(null);
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (
      result: { readonly exitCode: number | null; readonly stdout: string } | null,
    ) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      resolvePromise(result);
    };

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish(null);
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (totalBytes >= maxStdoutBytes) {
        try {
          child.kill("SIGTERM");
        } catch {
          /* ignore */
        }
        return;
      }
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
    });
    child.on("error", () => {
      finish(null);
    });
    child.on("close", (code) => {
      finish({ exitCode: code, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

async function walkFilesFallback(
  root: string,
  maxFiles: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const results: string[] = [];
  const queue: string[] = [root];
  while (queue.length > 0 && results.length < maxFiles) {
    signal?.throwIfAborted();
    const current = queue.shift()!;
    let dirents;
    try {
      dirents = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    signal?.throwIfAborted();
    for (const dirent of dirents) {
      if (results.length >= maxFiles) break;
      const name = dirent.name;
      if (dirent.isDirectory()) {
        if (SKIPPED_WALK_DIRS.has(name)) continue;
        queue.push(join(current, name));
      } else if (dirent.isFile()) {
        results.push(toRelativePath(root, join(current, name)).relativePath);
      }
    }
  }
  return results;
}

export interface SearchFilesOptions {
  readonly root: string;
  readonly query: string;
  readonly limit?: number | undefined;
  readonly includeHidden?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Enumerate workspace files via `rg --files` (with bounded JS walk fallback) and fuzzy-rank by `query`. */
export async function searchWorkspaceFiles(
  options: SearchFilesOptions,
): Promise<BrowserFileSearchResponse> {
  options.signal?.throwIfAborted();
  const canonicalRoot = await canonicalizeDirectory(options.root);
  options.signal?.throwIfAborted();
  const limit = Math.max(1, options.limit ?? DEFAULT_MAX_SEARCH_RESULTS);
  const rgArgs = ["--files", "--color=never"];
  if (options.includeHidden) {
    rgArgs.push("--hidden", "--glob", "!.git");
  }

  let relativePaths: string[];
  const rgRes = await runSubprocessCapture("rg", rgArgs, canonicalRoot, options.signal);
  options.signal?.throwIfAborted();
  if (rgRes !== null && (rgRes.exitCode === 0 || rgRes.exitCode === 1 || rgRes.stdout.length > 0)) {
    relativePaths = rgRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } else {
    relativePaths = await walkFilesFallback(canonicalRoot, 10_000, options.signal);
    options.signal?.throwIfAborted();
  }

  const scored: BrowserFileSearchMatch[] = [];
  for (const relativePath of relativePaths) {
    const score = fuzzyScore(options.query, relativePath);
    if (score < 0) continue;
    scored.push({
      path: join(canonicalRoot, relativePath),
      relativePath,
      name: basenameOfPath(relativePath),
      score,
    });
  }

  scored.sort(
    (a, b) => b.score - a.score || NATURAL_COLLATOR.compare(a.relativePath, b.relativePath),
  );
  const truncated = scored.length > limit;
  return {
    root: canonicalRoot,
    query: options.query,
    matches: truncated ? scored.slice(0, limit) : scored,
    truncated,
  };
}

export interface SearchTextOptions {
  readonly root: string;
  readonly query: string;
  readonly caseSensitive?: boolean | undefined;
  readonly regex?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

interface RgJsonMatch {
  readonly type: "match";
  readonly data: {
    readonly path?: { readonly text?: string };
    readonly lines?: { readonly text?: string };
    readonly line_number?: number;
    readonly submatches?: ReadonlyArray<{
      readonly start?: number;
      readonly end?: number;
    }>;
  };
}

/** Full-text workspace search powered by `rg --json` with bounded fallback. */
export async function searchWorkspaceText(
  options: SearchTextOptions,
): Promise<BrowserTextSearchResponse> {
  options.signal?.throwIfAborted();
  const canonicalRoot = await canonicalizeDirectory(options.root);
  options.signal?.throwIfAborted();
  const query = options.query;
  const limit = Math.max(1, options.limit ?? DEFAULT_MAX_SEARCH_RESULTS);
  if (query.trim().length === 0) {
    return { root: canonicalRoot, query, hits: [], truncated: false };
  }

  const rgArgs = ["--json", "--max-count=50", "--max-filesize=1M"];
  if (!options.caseSensitive) rgArgs.push("--ignore-case");
  if (!options.regex) rgArgs.push("--fixed-strings");
  rgArgs.push("--", query, ".");

  const rgRes = await runSubprocessCapture("rg", rgArgs, canonicalRoot, options.signal);
  options.signal?.throwIfAborted();
  if (rgRes !== null) {
    const hits: BrowserTextSearchHit[] = [];
    let truncated = false;
    for (const rawLine of rgRes.stdout.split(/\r?\n/)) {
      if (rawLine.trim().length === 0) continue;
      let parsed: Partial<RgJsonMatch>;
      try {
        parsed = JSON.parse(rawLine) as Partial<RgJsonMatch>;
      } catch {
        continue;
      }
      if (parsed.type !== "match" || parsed.data === undefined) continue;
      const relRaw = parsed.data.path?.text;
      const lineNum = parsed.data.line_number;
      const lineText = parsed.data.lines?.text?.replace(/\r?\n$/, "") ?? "";
      if (typeof relRaw !== "string" || typeof lineNum !== "number") continue;
      const relativePath = relRaw.replace(/^\.\//, "");
      const fullPath = join(canonicalRoot, relativePath);
      const submatches = parsed.data.submatches ?? [{ start: 0, end: 0 }];
      for (const sub of submatches) {
        if (hits.length >= limit) {
          truncated = true;
          break;
        }
        const byteStart = sub.start ?? 0;
        const byteEnd = sub.end ?? byteStart;
        // Convert UTF-8 byte offsets from ripgrep into UTF-16 code units.
        const lineBuf = Buffer.from(lineText, "utf8");
        const character = lineBuf.subarray(0, byteStart).toString("utf8").length;
        const endCharacter = lineBuf.subarray(0, byteEnd).toString("utf8").length;
        hits.push({
          path: fullPath,
          relativePath,
          line: Math.max(0, lineNum - 1),
          character,
          endCharacter,
          lineText: lineText.slice(0, 300),
        });
      }
      if (truncated) break;
    }
    return { root: canonicalRoot, query, hits, truncated };
  }

  // Fallback when `rg` is absent: bounded JS scan over workspace files.
  const files = await walkFilesFallback(canonicalRoot, 500, options.signal);
  options.signal?.throwIfAborted();
  const hits: BrowserTextSearchHit[] = [];
  let truncated = false;
  let regex: RegExp | null = null;
  if (options.regex) {
    try {
      regex = new RegExp(query, options.caseSensitive ? "g" : "gi");
    } catch {
      return { root: canonicalRoot, query, hits: [], truncated: false };
    }
  }
  const needle = options.caseSensitive ? query : query.toLowerCase();

  for (const relativePath of files) {
    options.signal?.throwIfAborted();
    if (hits.length >= limit) {
      truncated = true;
      break;
    }
    const fullPath = join(canonicalRoot, relativePath);
    let raw: Buffer;
    try {
      const info = await stat(fullPath);
      if (!info.isFile() || info.size > 512 * 1024) continue;
      raw = await readFile(fullPath, { signal: options.signal });
    } catch {
      options.signal?.throwIfAborted();
      continue;
    }
    options.signal?.throwIfAborted();
    if (isLikelyBinaryBuffer(raw)) continue;
    const lines = raw.toString("utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i]!;
      if (regex !== null) {
        regex.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = regex.exec(lineText)) !== null) {
          hits.push({
            path: fullPath,
            relativePath,
            line: i,
            character: m.index,
            endCharacter: m.index + m[0].length,
            lineText: lineText.slice(0, 300),
          });
          if (hits.length >= limit) {
            truncated = true;
            break;
          }
          if (m[0].length === 0) regex.lastIndex += 1;
        }
      } else {
        const hay = options.caseSensitive ? lineText : lineText.toLowerCase();
        let pos = 0;
        while ((pos = hay.indexOf(needle, pos)) >= 0) {
          hits.push({
            path: fullPath,
            relativePath,
            line: i,
            character: pos,
            endCharacter: pos + needle.length,
            lineText: lineText.slice(0, 300),
          });
          if (hits.length >= limit) {
            truncated = true;
            break;
          }
          pos += Math.max(1, needle.length);
        }
      }
      if (truncated) break;
    }
  }

  options.signal?.throwIfAborted();
  return { root: canonicalRoot, query, hits, truncated };
}
