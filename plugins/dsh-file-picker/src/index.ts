/**
 * Host half of `dsh-file-picker`:
 * - Registers authenticated `GET /api/file-picker.list` and `GET /api/file-picker.read`
 *   routes on `ctx.connection.fetch` (inside DSH's authenticated Connection fence).
 * - Supplies full directory + file listings (including hidden flags, file sizes, and
 *   raster image detection) and bounded image byte reads for the browser Miller-column
 *   composer file picker.
 */

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import type {} from "@deepseek-ai/dsh-settings";
import Schema from "@deepseek-ai/schemastery";
import { FilePickerFsError, listHostDirectory, readHostFile } from "./fs.ts";
import {
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_READ_BYTES,
  FILE_PICKER_LIST_PATH,
  FILE_PICKER_PLUGIN_NAME,
  FILE_PICKER_READ_PATH,
  type FilePickerErrorBody,
} from "./shared.ts";

export {
  buildFileReferences,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_READ_BYTES,
  detectRasterImageMediaType,
  displayBaseName,
  FILE_PICKER_LIST_PATH,
  FILE_PICKER_LIST_ROUTE,
  FILE_PICKER_PLUGIN_NAME,
  FILE_PICKER_READ_PATH,
  FILE_PICKER_READ_ROUTE,
  formatCompletedFileMention,
  isImagesOnlyAccept,
  isRasterImageMediaType,
  partitionSelection,
  RASTER_IMAGE_MEDIA_TYPES,
  sniffRasterImageMediaType,
  type FilePickerCrumb,
  type FilePickerEntry,
  type FilePickerErrorBody,
  type FilePickerListing,
  type RasterImageMediaType,
} from "./shared.ts";
export {
  FilePickerFsError,
  fullyQualified,
  listHostDirectory,
  readHostFile,
  type FilePickerFsErrorCode,
  type ListHostDirectoryOptions,
  type ReadHostFileOptions,
  type ReadHostFileResult,
} from "./fs.ts";

/** Cordis plugin name (matches `id: file-picker` in `cordis.patch.yml`). */
export const name = FILE_PICKER_PLUGIN_NAME;

export interface Config {
  /** Maximum number of entries returned for one directory level. */
  maxEntries: number;
  /** Maximum byte size for one file read through `/api/file-picker.read`. */
  maxReadBytes: number;
}

export const Config = Schema.object({
  maxEntries: Schema.natural().min(1).default(DEFAULT_MAX_ENTRIES),
  maxReadBytes: Schema.natural().min(1024).default(DEFAULT_MAX_READ_BYTES),
});

function errorResponse(error: unknown): Response {
  if (error instanceof FilePickerFsError) {
    return Response.json(
      { code: error.code, message: error.message } satisfies FilePickerErrorBody,
      { status: error.status, headers: { "cache-control": "no-store" } },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return Response.json({ code: "internal", message } satisfies FilePickerErrorBody, {
    status: 500,
    headers: { "cache-control": "no-store" },
  });
}

/** Handle `GET /api/file-picker.list[?path=<absPath>]`. */
export async function handleListRequest(config: Config, request: Request): Promise<Response> {
  const url = new URL(request.url, "http://127.0.0.1");
  const rawPath = url.searchParams.get("path");
  const path = rawPath === null || rawPath === "" ? undefined : rawPath;
  try {
    const listing = await listHostDirectory({
      path,
      maxEntries: config.maxEntries,
      signal: request.signal,
    });
    return Response.json(listing, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error: unknown) {
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    return errorResponse(error);
  }
}

/** Handle `GET /api/file-picker.read?path=<absPath>`. */
export async function handleReadRequest(config: Config, request: Request): Promise<Response> {
  const url = new URL(request.url, "http://127.0.0.1");
  const rawPath = url.searchParams.get("path");
  if (rawPath === null || rawPath === "") {
    return Response.json(
      {
        code: "invalid-path",
        message: "path query parameter is required",
      } satisfies FilePickerErrorBody,
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
  try {
    const file = await readHostFile({
      path: rawPath,
      maxBytes: config.maxReadBytes,
      signal: request.signal,
    });
    const body = new ArrayBuffer(file.bytes.byteLength);
    new Uint8Array(body).set(file.bytes);
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": file.mediaType,
        "content-length": String(file.size),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error: unknown) {
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    return errorResponse(error);
  }
}

export function apply(ctx: Context, config: Config): void {
  ctx.inject(["settings"], (child) => {
    child.effect(
      () => child.settings.configure({ auto: false }, ctx.fiber),
      "dsh-file-picker: settings auto=false",
    );
  });

  ctx.inject(["connection"], (child) => {
    child.effect(
      () =>
        child.connection.fetch.register({
          path: FILE_PICKER_LIST_PATH,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => handleListRequest(config, request),
        }),
      "dsh-file-picker: /api/file-picker.list route",
    );
    child.effect(
      () =>
        child.connection.fetch.register({
          path: FILE_PICKER_READ_PATH,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => handleReadRequest(config, request),
        }),
      "dsh-file-picker: /api/file-picker.read route",
    );
  });
}
