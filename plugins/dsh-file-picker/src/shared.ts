/**
 * Shared protocol, media-type detection, and `@path` reference formatting
 * shared between the Host and browser Client halves of `dsh-file-picker`.
 */

import type { ReferenceInsert } from "@deepseek-ai/dsh-client-ui-conversation/client";

/** Cordis plugin name (matches `id: file-picker` in `cordis.patch.yml`). */
export const FILE_PICKER_PLUGIN_NAME = "file-picker";

/** Authenticated Host route listing directories and files for one level. */
export const FILE_PICKER_LIST_PATH = "/api/file-picker.list";

/** Browser-relative form of {@link FILE_PICKER_LIST_PATH}. */
export const FILE_PICKER_LIST_ROUTE = FILE_PICKER_LIST_PATH.slice(1);

/** Authenticated Host route reading raw bytes of a selected image file. */
export const FILE_PICKER_READ_PATH = "/api/file-picker.read";

/** Browser-relative form of {@link FILE_PICKER_READ_PATH}. */
export const FILE_PICKER_READ_ROUTE = FILE_PICKER_READ_PATH.slice(1);

/** Default cap on returned entries per directory level. */
export const DEFAULT_MAX_ENTRIES = 2000;

/** Default cap on raw file reads through {@link FILE_PICKER_READ_PATH} (50 MiB). */
export const DEFAULT_MAX_READ_BYTES = 50 * 1024 * 1024;

/** Raster image MIME types accepted by DSH composer draft image intake. */
export const RASTER_IMAGE_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export type RasterImageMediaType = (typeof RASTER_IMAGE_MEDIA_TYPES)[number];

/** One ancestor breadcrumb in a directory listing. */
export interface FilePickerCrumb {
  readonly name: string;
  readonly path: string;
}

/** One filesystem row (directory or regular file) in a directory listing. */
export interface FilePickerEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "directory" | "file";
  readonly hidden: boolean;
  /** Regular file byte size, when `kind === 'file'`. */
  readonly size?: number;
  /** Detected raster image MIME type, when `kind === 'file'` is an accepted image. */
  readonly mediaType?: RasterImageMediaType;
}

/** JSON payload returned by `GET /api/file-picker.list`. */
export interface FilePickerListing {
  readonly path: string;
  readonly home: string;
  readonly separator: "/" | "\\";
  readonly crumbs: readonly FilePickerCrumb[];
  readonly entries: readonly FilePickerEntry[];
  readonly truncated: boolean;
}

/** Error payload returned by Host file-picker routes on failure. */
export interface FilePickerErrorBody {
  readonly code: string;
  readonly message: string;
}

const IMAGE_EXTENSION_TO_MIME: Readonly<Record<string, RasterImageMediaType>> = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
});

/** Detect a supported raster image MIME type from a filename extension. */
export function detectRasterImageMediaType(name: string): RasterImageMediaType | undefined {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  return IMAGE_EXTENSION_TO_MIME[name.slice(dot).toLowerCase()];
}

/** Sniff a supported raster image MIME type from leading magic bytes. */
export function sniffRasterImageMediaType(bytes: Uint8Array): RasterImageMediaType | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return undefined;
}

/** True when a value is one of DSH's accepted raster image MIME types. */
export function isRasterImageMediaType(value: string | undefined): value is RasterImageMediaType {
  return value !== undefined && (RASTER_IMAGE_MEDIA_TYPES as readonly string[]).includes(value);
}

/**
 * Determine whether an `<input type="file" accept="...">` restricts selection
 * exclusively to images (e.g. continuable subagent composers).
 */
export function isImagesOnlyAccept(accept: string | null | undefined): boolean {
  if (accept === null || accept === undefined) return false;
  const tokens = accept
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token !== "");
  if (tokens.length === 0) return false;
  return tokens.every((token) => token === "image/*" || isRasterImageMediaType(token));
}

/** Split selected picker entries into raster images (uploaded as thumbnails) and `@path` references. */
export function partitionSelection(entries: readonly FilePickerEntry[]): {
  readonly images: readonly FilePickerEntry[];
  readonly references: readonly FilePickerEntry[];
} {
  const images: FilePickerEntry[] = [];
  const references: FilePickerEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "file" && isRasterImageMediaType(entry.mediaType)) {
      images.push(entry);
    } else {
      references.push(entry);
    }
  }
  return { images, references };
}

/** Extract the trailing path segment for chip labels (matches `workspaceTitleOf`). */
export function displayBaseName(fullPath: string): string {
  const trimmed = fullPath.replace(/[\\/]+$/u, "");
  if (trimmed === "") return fullPath;
  const sep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return sep === -1 ? trimmed : trimmed.slice(sep + 1);
}

/**
 * Format an absolute path as a completed DSH `@path` / `@"path with spaces"` mention.
 * Completed directories close their quote after the trailing slash (matching Desktop
 * drag/drop in `@deepseek-ai/dsh-client-ui-conversation`).
 */
export function formatCompletedFileMention(
  fullPath: string,
  directory: boolean,
): string | undefined {
  const normalized = directory
    ? fullPath.endsWith("/") || fullPath.endsWith("\\")
      ? fullPath
      : `${fullPath}/`
    : fullPath;
  if (/[\u0000-\u001f\u007f-\u009f"]/u.test(normalized)) return undefined;
  return /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`;
}

/** Convert selected non-image files and directories into composer `ReferenceInsert` chips. */
export function buildFileReferences(entries: readonly FilePickerEntry[]): {
  readonly references: readonly ReferenceInsert[];
  readonly unsupportedPaths: readonly string[];
} {
  const references: ReferenceInsert[] = [];
  const unsupportedPaths: string[] = [];
  for (const entry of entries) {
    const directory = entry.kind === "directory";
    const mention = formatCompletedFileMention(entry.path, directory);
    if (mention === undefined) {
      unsupportedPaths.push(entry.path);
      continue;
    }
    const base = entry.name || displayBaseName(entry.path);
    references.push({
      source: "reference",
      ref: mention,
      label: directory ? `${base}/` : base,
      appearance: directory ? "folder" : "file",
      clipboardText: mention,
    });
  }
  return { references, unsupportedPaths };
}
