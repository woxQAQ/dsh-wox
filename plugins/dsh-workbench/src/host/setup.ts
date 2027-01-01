import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { open, realpath, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  setupLimit,
  validScript,
  variables,
  type SetupResult,
  type SetupTarget,
  type SetupPreview,
} from "../setup.ts";
import { discover } from "./worktrees.ts";

type Project = { workspaceId: string; path: string };
const response = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const reject = (error: string, status = 400) => response({ error }, status);
const maxSource = 32 * 1024;
const maxOutput = 64 * 1024;
async function resolveTarget(projects: () => Project[], target: SetupTarget, signal: AbortSignal) {
  const project = projects().find((item) => item.workspaceId === target.workspaceId);
  if (!project || !isAbsolute(project.path)) return;
  const rows = await discover(project.path, signal);
  const found = rows.length
    ? rows.some(
        (row) =>
          row.root === target.root && row.path === target.path && row.branch === target.branch,
      )
    : target.path === project.path && target.root === project.path && target.branch === "";
  if (!found || (await realpath(target.path)) !== target.path) return;
  return target.root;
}
async function readScript(target: SetupTarget) {
  const path = join(target.path, target.script);
  if ((await realpath(path)) !== path || !(await lstat(path)).isFile())
    throw Error("Invalid script");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxSource) throw Error("Invalid script");
    const bytes = Buffer.alloc(maxSource + 1);
    let size = 0;
    while (size < bytes.length) {
      const result = await file.read(bytes, size, bytes.length - size, null);
      if (!result.bytesRead) break;
      size += result.bytesRead;
    }
    const source = new TextDecoder("utf-8", { fatal: true })
      .decode(bytes.subarray(0, size))
      .replaceAll("\r\n", "\n");
    if (
      size > maxSource ||
      !source.trim() ||
      /[\p{Bidi_Control}\p{Cc}]/u.test(source.replace(/[\n\t]/g, ""))
    )
      throw Error("Invalid script");
    const header = source.split("\n", 1)[0] ?? "";
    const shell: SetupPreview["shell"] = /^#!.*(?:\/|\s)bash\s*$/.test(header) ? "bash" : "sh";
    if (header.startsWith("#!") && !/^#!.*(?:\/|\s)(?:bash|sh)\s*$/.test(header))
      throw Error("Unsupported shell");
    return { source, shell };
  } finally {
    await file.close();
  }
}

// Run the reviewed snapshot with empty stdin so commands cannot consume later lines.
export function runSetup(
  cwd: string,
  script: Pick<SetupPreview, "source" | "shell">,
  env: Record<string, string>,
  signal: AbortSignal,
  limit = setupLimit,
) {
  signal.throwIfAborted();
  return new Promise<SetupResult>((resolve, reject) => {
    const child = spawn(script.shell, ["-c", script.source, "workbench-setup"], {
      cwd,
      detached: true,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let timedOut = false;
    const stopGroup = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
    };
    child.once("exit", stopGroup);
    const stop = () => {
      stopGroup();
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, limit);
    signal.addEventListener("abort", stop, { once: true });
    const clean = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    };
    let failed = false;
    child.on("error", () => {
      failed = true;
      clean();
      reject(Error("Could not launch shell"));
    });
    const buffer = Buffer.alloc(
      maxOutput + Math.max(0, ...Object.values(env).map((value) => Buffer.byteLength(value))),
    );
    let size = 0;
    const append = (chunk: Buffer) => {
      if (size < buffer.length) chunk.copy(buffer, size);
      size += chunk.length;
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("close", (exit) => {
      clean();
      if (failed || signal.aborted) {
        reject(Error("Setup interrupted"));
        return;
      }
      let output = stripVTControlCharacters(buffer.subarray(0, size).toString("utf8"));
      for (const value of Object.values(env).sort((a, b) => b.length - a.length))
        if (value) output = output.replaceAll(value, "•".repeat(value.length));
      resolve({
        exit,
        timedOut,
        truncated: size > maxOutput || output.length > maxOutput,
        output: output.slice(0, maxOutput),
      });
    });
  });
}

/** Register as an owner-only exact Connection route. A token authorizes one reviewed snapshot. */
export function setupHandler(
  projects: () => Project[],
  lifetime: AbortSignal,
  busy: Set<string> = new Set(),
) {
  const previews = new Map<string, { digest: string; expires: number }>();
  lifetime.addEventListener("abort", () => previews.clear(), { once: true });
  return async (request: Request) => {
    const site = request.headers.get("sec-fetch-site");
    if (
      request.method !== "POST" ||
      new URL(request.url).search ||
      request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json" ||
      request.headers.get("x-workbench-setup") !== "1" ||
      (site && site !== "same-origin")
    )
      return reject("forbidden", 403);
    if (process.platform === "win32") return reject("unsupported", 501);
    const signal = AbortSignal.any([lifetime, request.signal]);
    let body;
    try {
      const text = await request.text();
      if (text.length > 32768) return reject("invalid", 413);
      body = JSON.parse(text);
    } catch {
      return reject("invalid");
    }
    if (
      !body ||
      !["preview", "run"].includes(body.action) ||
      !validScript(body.script) ||
      ![body.workspaceId, body.path, body.root, body.branch].every((v) => typeof v === "string") ||
      !isAbsolute(body.path)
    )
      return reject("invalid");
    const env = variables(body.env);
    if (!env) return reject("invalid");
    const target: SetupTarget = {
      workspaceId: body.workspaceId,
      root: body.root,
      path: body.path,
      branch: body.branch,
      script: body.script,
    };
    const prior = previews.get(body.token);
    if (body.action === "run") {
      if (!prior || body.confirm !== true || prior.expires <= Date.now())
        return reject("expired", 409);
      previews.delete(body.token);
    }
    try {
      signal.throwIfAborted();
      const root = await resolveTarget(projects, target, signal);
      if (!root) return reject("stale", 409);
      if (busy.has(root)) return reject("locked", 409);
      busy.add(root);
      try {
        if (!(await resolveTarget(projects, target, signal))) return reject("stale", 409);
        const script = await readScript(target);
        signal.throwIfAborted();
        const token = body.action === "preview" ? randomUUID() : body.token;
        const digest = createHash("sha256")
          .update(JSON.stringify([token, target, script, env]))
          .digest("hex");
        if (body.action === "preview") {
          for (const [id, entry] of previews)
            if (entry.expires <= Date.now() || previews.size >= 64) previews.delete(id);
          previews.set(token, { digest, expires: Date.now() + 300000 });
          return response({ ...script, token });
        }
        if (!prior || prior.digest !== digest || prior.expires <= Date.now())
          return reject("expired", 409);
        try {
          return response(await runSetup(target.path, script, env, signal));
        } catch {
          return reject(signal.aborted ? "interrupted" : "launch", 409);
        }
      } finally {
        busy.delete(root);
      }
    } catch {
      return reject(signal.aborted ? "interrupted" : "unreadable", 409);
    }
  };
}
