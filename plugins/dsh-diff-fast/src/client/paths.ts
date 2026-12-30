/**
 * Self-contained browser-safe workspace path, `dsh-resource://file/…` address,
 * and session working-directory helpers. Keeping these inline avoids bundling
 * host-only `@deepseek-ai/*` packages inside the browser client bundle.
 */

const FILE_ADDRESS_PREFIX = "dsh-resource://file/";

function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith("\\\\");
}

export function isAbsoluteWorkspacePath(path: string): boolean {
  return path.startsWith("/") || isWindowsPath(path);
}

export function resolveWorkspacePath(cwd: string | undefined, path: string): string {
  if (isAbsoluteWorkspacePath(path)) return path;
  if (cwd === undefined || cwd === "") return path;
  const separator = isWindowsPath(cwd) && cwd.includes("\\") ? "\\" : "/";
  const base = cwd.replace(/[/\\]+$/, "");
  const relative = path.replace(/^(?:\.?[/\\])+/, "");
  return `${base}${separator}${relative}`;
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ":");
}

export function sessionFileAddress(sessionId: string, path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  const encodedPath = normalized.split("/").map(encodeSegment).join("/");
  return `${FILE_ADDRESS_PREFIX}session/${encodeSegment(sessionId)}/${encodedPath}`;
}

export function fileAddressFor(sessionId: string, cwd: string | undefined, path: string): string {
  return sessionFileAddress(sessionId, resolveWorkspacePath(cwd, path));
}

export function pathPartsOf(path: string): { readonly directory: string; readonly name: string } {
  const trimmed = path.replace(/[/\\]+$/, "");
  if (trimmed === "") return { directory: "", name: path };
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1;
  return { directory: trimmed.slice(0, cut), name: trimmed.slice(cut) };
}

function projectedString(
  values: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | undefined {
  const value = values?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function selectSessionDirectory(
  state: {
    readonly projectionsBySession?: Readonly<
      Record<string, { readonly values?: Readonly<Record<string, unknown>> }>
    >;
    readonly byId?: Readonly<
      Record<
        string,
        { readonly projectionValues?: Readonly<Record<string, unknown>>; readonly cwd?: string }
      >
    >;
  },
  sessionId: string,
): string | undefined {
  return (
    projectedString(state.projectionsBySession?.[sessionId]?.values, "workingDirectory") ??
    projectedString(state.byId?.[sessionId]?.projectionValues, "workingDirectory") ??
    state.byId?.[sessionId]?.cwd
  );
}
