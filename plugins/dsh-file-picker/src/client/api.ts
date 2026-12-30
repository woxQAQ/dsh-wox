/**
 * Browser-side HTTP client for Host `file-picker` routes and DOM file delivery
 * into the composer's hidden `<input type="file">`.
 */

import {
  detectRasterImageMediaType,
  FILE_PICKER_LIST_ROUTE,
  FILE_PICKER_READ_ROUTE,
  isRasterImageMediaType,
  type FilePickerEntry,
  type FilePickerErrorBody,
  type FilePickerListing,
} from "../shared.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as Partial<FilePickerErrorBody>;
    if (typeof body.message === "string" && body.message !== "") return body.message;
  } catch {
    // Fall back to HTTP status text.
  }
  return response.statusText || `HTTP ${response.status}`;
}

/** Fetch one directory + file listing from the Host. */
export async function fetchHostDirectory(
  path: string | undefined,
  signal?: AbortSignal,
  doFetch: FetchLike = (input, init) => globalThis.fetch(input, init),
): Promise<FilePickerListing> {
  const url =
    path === undefined || path === ""
      ? FILE_PICKER_LIST_ROUTE
      : `${FILE_PICKER_LIST_ROUTE}?path=${encodeURIComponent(path)}`;
  const response = await doFetch(url, {
    method: "GET",
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  return (await response.json()) as FilePickerListing;
}

/** Read one selected image file from the Host and wrap it as a browser `File`. */
export async function fetchHostImageFile(
  entry: FilePickerEntry,
  signal?: AbortSignal,
  doFetch: FetchLike = (input, init) => globalThis.fetch(input, init),
): Promise<File> {
  const url = `${FILE_PICKER_READ_ROUTE}?path=${encodeURIComponent(entry.path)}`;
  const response = await doFetch(url, {
    method: "GET",
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  const bytes = await response.arrayBuffer();
  const headerMime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  const mime = isRasterImageMediaType(headerMime)
    ? headerMime
    : (entry.mediaType ?? detectRasterImageMediaType(entry.name) ?? "application/octet-stream");
  return new File([bytes], entry.name, { type: mime });
}

/**
 * Deliver browser `File` objects into the composer's hidden `<input type="file">`
 * so `InputBar`'s native `onPickFiles` -> `intakeFiles` pipeline handles image
 * limits, previews, upload staging, and subagent inline encoding identically.
 */
export function deliverFilesToInput(fileInput: HTMLInputElement, files: readonly File[]): boolean {
  if (files.length === 0) return true;
  if (!fileInput.isConnected || fileInput.disabled) return false;
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  fileInput.files = transfer.files;
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}
