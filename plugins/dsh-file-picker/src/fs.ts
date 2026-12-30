/**
 * Host filesystem listing and bounded file reading behind `dsh-file-picker`.
 *
 * Follows the safety and streaming invariants of `@deepseek-ai/dsh-host-directory-picker-browse`:
 * - Rejects non-fully-qualified paths so requests never rebase under `process.cwd()`.
 * - Streams directory levels with `opendir` into a bounded sorted window (directories
 *   first, then regular files, each name-sorted), keeping memory O(maxEntries).
 * - Races every filesystem call against the caller's `AbortSignal` and closes abandoned
 *   directory handles cleanly.
 */

import { opendir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, posix, resolve, sep, win32 } from "node:path";
import { readBoundedFile } from "../../_shared/fs.ts";
import {
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_READ_BYTES,
  detectRasterImageMediaType,
  sniffRasterImageMediaType,
  type FilePickerCrumb,
  type FilePickerEntry,
  type FilePickerListing,
} from "./shared.ts";

export type FilePickerFsErrorCode = "invalid-path" | "unreadable" | "not-a-file" | "too-large";

export class FilePickerFsError extends Error {
  readonly code: FilePickerFsErrorCode;
  readonly status: number;

  constructor(code: FilePickerFsErrorCode, status: number, message: string) {
    super(message);
    this.name = "FilePickerFsError";
    this.code = code;
    this.status = status;
  }
}

/**
 * True when `path` addresses one fixed filesystem location regardless of process cwd.
 * POSIX requires leading `/`; Windows requires drive-qualified (`C:\...`) or complete UNC (`\\server\share...`).
 */
export function fullyQualified(
  path: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (path.includes("\0")) return false;
  return platform === "win32"
    ? win32.isAbsolute(path) && /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/u.test(path)
    : posix.isAbsolute(path);
}

interface RawCandidate {
  readonly name: string;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
  readonly isSymbolicLink: boolean;
}

function compareCandidates(a: RawCandidate, b: RawCandidate): number {
  const aDir = a.isDirectory ? 0 : 1;
  const bDir = b.isDirectory ? 0 : 1;
  if (aDir !== bDir) return aDir - bDir;
  return a.name.localeCompare(b.name);
}

function compareEntries(a: FilePickerEntry, b: FilePickerEntry): number {
  const aDir = a.kind === "directory" ? 0 : 1;
  const bDir = b.kind === "directory" ? 0 : 1;
  if (aDir !== bDir) return aDir - bDir;
  return a.name.localeCompare(b.name);
}

/** Binary-insert a streamed candidate into a bounded sorted window (O(1) reject past full tail). */
function boundedInsert(window: RawCandidate[], candidate: RawCandidate, keep: number): boolean {
  if (window.length === keep && compareCandidates(candidate, window[window.length - 1]!) >= 0) {
    return true;
  }
  let lo = 0;
  let hi = window.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compareCandidates(candidate, window[mid]!) < 0) hi = mid;
    else lo = mid + 1;
  }
  window.splice(lo, 0, candidate);
  if (window.length <= keep) return false;
  window.pop();
  return true;
}

function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function swallowCloseFailure(): void {}

/** Race one filesystem promise against an optional AbortSignal without leaking unhandled rejections. */
function raceAbort<T>(operation: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return operation;
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = (): void => {
      operation.catch(() => {});
      rejectPromise(asError(signal.reason));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolvePromise(value);
      },
      (reason: unknown) => {
        signal.removeEventListener("abort", onAbort);
        rejectPromise(asError(reason));
      },
    );
  });
}

function ancestryCrumbs(target: string): FilePickerCrumb[] {
  const crumbs: FilePickerCrumb[] = [];
  let current = target;
  for (;;) {
    const parent = dirname(current);
    crumbs.unshift({ name: parent === current ? current : basename(current), path: current });
    if (parent === current) return crumbs;
    current = parent;
  }
}

async function resolveEntry(
  parent: string,
  candidate: RawCandidate,
  signal: AbortSignal | undefined,
): Promise<FilePickerEntry | null> {
  const fullPath = join(parent, candidate.name);
  const hidden = candidate.name.startsWith(".");

  if (candidate.isDirectory) {
    return { name: candidate.name, path: fullPath, kind: "directory", hidden };
  }

  try {
    const info = await raceAbort(stat(fullPath), signal);
    if (info.isDirectory()) {
      return { name: candidate.name, path: fullPath, kind: "directory", hidden };
    }
    if (!info.isFile()) {
      return null;
    }
    const mediaType = detectRasterImageMediaType(candidate.name);
    return {
      name: candidate.name,
      path: fullPath,
      kind: "file",
      hidden,
      size: info.size,
      ...(mediaType === undefined ? {} : { mediaType }),
    };
  } catch {
    if (signal?.aborted) throw asError(signal.reason);
    // Skip broken/cyclic symlinks or entries that vanished mid-scan.
    return null;
  }
}

export interface ListHostDirectoryOptions {
  readonly path?: string | undefined;
  readonly maxEntries?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly homeDir?: string | undefined;
}

/**
 * List one directory level (both subdirectories and regular files) on the Host.
 */
export async function listHostDirectory(
  options: ListHostDirectoryOptions = {},
): Promise<FilePickerListing> {
  const { path, signal } = options;
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const home = options.homeDir ?? homedir();

  if (path !== undefined && !fullyQualified(path)) {
    throw new FilePickerFsError(
      "invalid-path",
      400,
      `cannot list "${path}": not a fully qualified path`,
    );
  }
  const target = resolve(path ?? home);
  const keep = maxEntries + 1;
  const window: RawCandidate[] = [];
  let evicted = false;

  try {
    const opening = opendir(target);
    const dir = await raceAbort(opening, signal).catch((error: unknown) => {
      void opening.then(
        (handle) => handle.close().catch(swallowCloseFailure),
        () => {},
      );
      throw error;
    });
    try {
      for (;;) {
        const dirent = await raceAbort(dir.read(), signal);
        if (dirent === null) break;
        const isDir = dirent.isDirectory();
        const isFile = dirent.isFile();
        const isLink = dirent.isSymbolicLink();
        if (!isDir && !isFile && !isLink) continue;
        if (
          boundedInsert(
            window,
            { name: dirent.name, isDirectory: isDir, isFile, isSymbolicLink: isLink },
            keep,
          )
        ) {
          evicted = true;
        }
      }
    } finally {
      const closing = dir.close();
      if (signal?.aborted) {
        closing.catch(swallowCloseFailure);
      } else {
        await closing;
      }
    }
  } catch (error: unknown) {
    signal?.throwIfAborted();
    throw new FilePickerFsError("unreadable", 400, `cannot list ${target}: ${messageOf(error)}`);
  }

  const resolved: FilePickerEntry[] = [];
  let truncated = evicted;

  // Resolve file stats and symlinks in bounded parallel batches to keep large directories snappy.
  const BATCH_SIZE = 32;
  for (let i = 0; i < window.length; i += BATCH_SIZE) {
    signal?.throwIfAborted();
    const slice = window.slice(i, i + BATCH_SIZE);
    const rows = await Promise.all(
      slice.map((candidate) => resolveEntry(target, candidate, signal)),
    );
    for (const row of rows) {
      if (row === null) continue;
      resolved.push(row);
    }
  }

  // Symlinks to directories are sorted alongside real directories after stat resolution.
  resolved.sort(compareEntries);
  if (resolved.length > maxEntries) {
    truncated = true;
    resolved.length = maxEntries;
  }

  return {
    path: target,
    home,
    separator: sep === "\\" ? "\\" : "/",
    crumbs: ancestryCrumbs(target),
    entries: resolved,
    truncated,
  };
}

export interface ReadHostFileOptions {
  readonly path: string;
  readonly maxBytes?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ReadHostFileResult {
  readonly bytes: Uint8Array;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
}

/**
 * Read one regular file from the Host filesystem (bounded by `maxBytes`),
 * sniffing magic bytes to report an accurate MIME type for raster images.
 */
export async function readHostFile(options: ReadHostFileOptions): Promise<ReadHostFileResult> {
  const { path, signal } = options;
  const maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_MAX_READ_BYTES);

  if (!fullyQualified(path)) {
    throw new FilePickerFsError(
      "invalid-path",
      400,
      `cannot read "${path}": not a fully qualified path`,
    );
  }
  const target = resolve(path);

  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await raceAbort(stat(target), signal);
  } catch (error: unknown) {
    signal?.throwIfAborted();
    throw new FilePickerFsError("unreadable", 404, `cannot read ${target}: ${messageOf(error)}`);
  }

  if (!info.isFile()) {
    throw new FilePickerFsError("not-a-file", 400, `${target} is not a regular file`);
  }

  let buffer;
  try {
    buffer = await raceAbort(readBoundedFile(target, info.size, maxBytes, signal), signal);
  } catch (error: unknown) {
    signal?.throwIfAborted();
    throw new FilePickerFsError("unreadable", 400, `cannot read ${target}: ${messageOf(error)}`);
  }

  if (buffer === undefined) {
    throw new FilePickerFsError(
      "too-large",
      413,
      `${target} exceeds the ${maxBytes}-byte read limit`,
    );
  }

  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const name = basename(target);
  const mediaType =
    sniffRasterImageMediaType(bytes) ??
    detectRasterImageMediaType(name) ??
    "application/octet-stream";

  return { bytes, name, mediaType, size: bytes.byteLength };
}
