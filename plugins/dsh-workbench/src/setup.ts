// Only the relative script path and variable names are safe to retain across page loads.
export const setupLimit = 120_000;
export type SetupTarget = {
  workspaceId: string;
  root: string;
  path: string;
  branch: string;
  script: string;
};
export type SetupPreview = { source: string; shell: "sh" | "bash"; token: string };
export type SetupResult = {
  exit: number | null;
  output: string;
  truncated: boolean;
  timedOut: boolean;
};
export function validScript(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 512 &&
    value.endsWith(".sh") &&
    value
      .split("/")
      .every(
        (part) =>
          /^[a-zA-Z0-9_. -]+$/.test(part) &&
          part.trim() === part &&
          part !== "." &&
          part !== ".." &&
          part.toLowerCase() !== ".git",
      )
  );
}
export function variables(text: unknown): Record<string, string> | null {
  if (typeof text !== "string" || text.length > 8192 || text.includes("\0")) return null;
  const result: Record<string, string> = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const split = line.indexOf("=");
    const key = line.slice(0, split);
    if (
      split < 1 ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) ||
      /^(?:PATH|HOME|USER|SHELL|PWD|OLDPWD|IFS|ENV|SHELLOPTS|BASHOPTS|CDPATH|GLOBIGNORE|NODE_OPTIONS|NODE_PATH|SYSTEMROOT|COMSPEC|PATHEXT|PS[0-9]|__PROTO__|CONSTRUCTOR|PROTOTYPE|(?:BASH_|LD_|DYLD_|GIT_|DSH_).*)$/i.test(
        key,
      ) ||
      Object.hasOwn(result, key)
    )
      return null;
    result[key] = line.slice(split + 1);
  }
  return Object.keys(result).length <= 32 ? result : null;
}
export function setupPreferences(script: string, env: string) {
  const parsed = variables(env);
  if (!validScript(script) || !parsed) return null;
  return { script, names: Object.keys(parsed) };
}
