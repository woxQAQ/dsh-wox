/**
 * Browser HTTP client for Host `code-browser` authenticated read-only endpoints.
 */

import {
  CODE_BROWSER_FILE_ROUTE,
  CODE_BROWSER_LSP_ROUTE,
  CODE_BROWSER_SEARCH_FILES_ROUTE,
  CODE_BROWSER_SEARCH_TEXT_ROUTE,
  CODE_BROWSER_TREE_ROUTE,
  type BrowserFileDocument,
  type BrowserFileSearchResponse,
  type BrowserTextSearchResponse,
  type BrowserTreeListing,
  type CodeBrowserErrorBody,
  type LspActionRequest,
  type LspActionResponse,
} from "../shared.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as Partial<CodeBrowserErrorBody>;
    if (typeof body.message === "string" && body.message.length > 0) return body.message;
  } catch {
    // Fall back to HTTP status text.
  }
  return response.statusText || `HTTP ${response.status}`;
}

async function fetchJson<T>(
  url: string,
  init: RequestInit,
  doFetch: FetchLike = (input, opts) => globalThis.fetch(input, opts),
): Promise<T> {
  const response = await doFetch(url, init);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response));
  }
  return (await response.json()) as T;
}

export function fetchDirectoryTree(
  root: string,
  path?: string,
  options?: { readonly showHidden?: boolean; readonly signal?: AbortSignal },
  doFetch?: FetchLike,
): Promise<BrowserTreeListing> {
  const params = new URLSearchParams({ root });
  if (path !== undefined && path.length > 0) params.set("path", path);
  if (options?.showHidden === false) params.set("showHidden", "false");
  return fetchJson<BrowserTreeListing>(
    `${CODE_BROWSER_TREE_ROUTE}?${params.toString()}`,
    {
      method: "GET",
      headers: { accept: "application/json" },
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    },
    doFetch,
  );
}

export function fetchFileDocument(
  root: string,
  path: string,
  signal?: AbortSignal,
  doFetch?: FetchLike,
): Promise<BrowserFileDocument> {
  const params = new URLSearchParams({ root, path });
  return fetchJson<BrowserFileDocument>(
    `${CODE_BROWSER_FILE_ROUTE}?${params.toString()}`,
    {
      method: "GET",
      headers: { accept: "application/json" },
      ...(signal !== undefined ? { signal } : {}),
    },
    doFetch,
  );
}

export function fetchFileSearch(
  root: string,
  query: string,
  options?: { readonly includeHidden?: boolean; readonly signal?: AbortSignal },
  doFetch?: FetchLike,
): Promise<BrowserFileSearchResponse> {
  const params = new URLSearchParams({ root, query });
  if (options?.includeHidden) params.set("includeHidden", "true");
  return fetchJson<BrowserFileSearchResponse>(
    `${CODE_BROWSER_SEARCH_FILES_ROUTE}?${params.toString()}`,
    {
      method: "GET",
      headers: { accept: "application/json" },
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    },
    doFetch,
  );
}

export function fetchTextSearch(
  root: string,
  query: string,
  options?: {
    readonly caseSensitive?: boolean;
    readonly regex?: boolean;
    readonly signal?: AbortSignal;
  },
  doFetch?: FetchLike,
): Promise<BrowserTextSearchResponse> {
  const params = new URLSearchParams({ root, query });
  if (options?.caseSensitive) params.set("caseSensitive", "true");
  if (options?.regex) params.set("regex", "true");
  return fetchJson<BrowserTextSearchResponse>(
    `${CODE_BROWSER_SEARCH_TEXT_ROUTE}?${params.toString()}`,
    {
      method: "GET",
      headers: { accept: "application/json" },
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    },
    doFetch,
  );
}

export function postLspAction<T extends LspActionResponse = LspActionResponse>(
  payload: LspActionRequest,
  signal?: AbortSignal,
  doFetch?: FetchLike,
): Promise<T> {
  return fetchJson<T>(
    CODE_BROWSER_LSP_ROUTE,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      ...(signal !== undefined ? { signal } : {}),
    },
    doFetch,
  );
}
