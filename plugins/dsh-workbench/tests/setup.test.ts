import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setupHandler, runSetup } from "../src/host/setup.ts";
import { setupPreferences, validScript, variables } from "../src/setup.ts";

const posix = test.skipIf(process.platform === "win32" || !Bun.which("sh"));
const gitTest = test.skipIf(process.platform === "win32" || !Bun.which("git") || !Bun.which("sh"));
async function fixture(run: (path: string, base: string) => Promise<void>) {
  const tmp = await realpath(tmpdir());
  const base = await mkdtemp(join(tmp, "workbench-setup-"));
  const path = join(base, "test project");
  try {
    await mkdir(path);
    await run(path, base);
  } finally {
    if (dirname(base) === tmp && basename(base).startsWith("workbench-setup-"))
      await rm(base, { recursive: true, force: true });
  }
}
function host(root: string) {
  let registered = true;
  const busy = new Set<string>();
  const lifetime = new AbortController();
  const handler = setupHandler(
    () => (registered ? [{ workspaceId: "w", path: root }] : []),
    lifetime.signal,
    busy,
  );
  const call = (fields: Record<string, unknown> = {}, site = "same-origin") =>
    handler(
      new Request("http://dsh.internal/api/workbench.setup", {
        method: "POST",
        headers: {
          "sec-fetch-site": site,
          "content-type": "application/json",
          "x-workbench-setup": "1",
        },
        body: JSON.stringify({
          workspaceId: "w",
          path: root,
          root,
          branch: "",
          action: "preview",
          env: "EXAMPLE=hidden",
          script: "setup.sh",
          ...fields,
        }),
      }),
    );
  return {
    call,
    busy,
    lifetime,
    unregister: () => {
      registered = false;
    },
  };
}
test("setup preferences retain variable names only and reject unsafe names and paths", () => {
  expect(setupPreferences("tools/install.sh", "NODE_ENV=development\nCONFIG=hidden=value")).toEqual(
    { script: "tools/install.sh", names: ["NODE_ENV", "CONFIG"] },
  );
  for (const script of [
    "../x.sh",
    "/tmp/x.sh",
    "d/../x.sh",
    ".git/setup.sh",
    "./setup.sh",
    "cmd.exe",
    "scripts\\bad.sh",
    "bad\0.sh",
  ])
    expect(validScript(script)).toBe(false);
  for (const value of [
    "BAD",
    "BAD=1\nBAD=2",
    "LD_PRELOAD=foo",
    "BASH_ENV=foo",
    "PATH=foo",
    "DSH_TEST=foo",
    "__proto__=yes",
    "X=\0",
  ])
    expect(variables(value)).toBeNull();
  expect(variables("A=one=two\r\nB=hello there")?.A).toBe("one=two");
});
posix(
  "owner requests need a fresh preview and confirmation bound to script, checkout and literal env",
  () =>
    fixture(async (path, base) => {
      const { call, busy, unregister } = host(path);
      const file = join(path, "setup.sh");
      const script = '#!/bin/sh\nprintf "%s" "$EXAMPLE" > receipt\nprintf "%s" "$EXAMPLE"\nexit 4';
      await writeFile(file, script);
      await symlink(file, join(path, "alias.sh"));
      const token = async () => {
        const res = await call();
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
        const data = await res.json();
        expect(data.source).toBe(script);
        return data.token;
      };
      const run = { action: "run", confirm: true };
      expect((await call({}, "cross-site")).status).toBe(403);
      expect((await call({ workspaceId: "wrong" })).status).toBe(409);
      expect((await call({ path: base })).status).toBe(409);
      expect((await call({ script: "alias.sh" })).status).toBe(409);
      expect((await call(run)).status).toBe(409);
      const nonce = await token();
      expect((await call({ ...run, token: nonce, confirm: false })).status).toBe(409);
      expect((await call({ ...run, token: nonce, env: "EXAMPLE=changed" })).status).toBe(409);
      const next = await token();
      await writeFile(file, script + "\n# changed");
      expect((await call({ ...run, token: next })).status).toBe(409);
      await expect(readFile(join(path, "receipt"))).rejects.toThrow();
      await writeFile(file, script);
      busy.add(path);
      expect((await call()).status).toBe(409);
      busy.delete(path);
      const fresh = await token();
      const result = await (await call({ ...run, token: fresh })).json();
      expect(result.exit).toBe(4);
      expect(result.output).not.toContain("hidden");
      expect(await readFile(join(path, "receipt"), "utf8")).toBe("hidden");
      expect(busy.size).toBe(0);
      expect((await call({ ...run, token: fresh })).status).toBe(409);
      unregister();
      expect((await call()).status).toBe(409);
    }),
);
gitTest(
  "checkout selection is resolved from the registered repository and checked under its lock",
  () =>
    fixture(async (root, base) => {
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            ...args,
          ],
          {
            cwd: root,
            stdio: "pipe",
            env: { PATH: process.env.PATH, HOME: base, GIT_CONFIG_NOSYSTEM: "1" },
            timeout: 4000,
          },
        );
      git("init", "-b", "main");
      git("commit", "--allow-empty", "-m", "init");
      const path = join(base, "topic");
      git("worktree", "add", "-b", "feature", path);
      await writeFile(join(path, "setup.sh"), "pwd\n");
      const { call, busy } = host(root);
      const fields = { path, branch: "feature" };
      expect((await call({ ...fields, branch: "main" })).status).toBe(409);
      const preview = await (await call(fields)).json();
      const run = { ...fields, action: "run", token: preview.token, confirm: true };
      busy.add(root);
      expect((await call(run)).status).toBe(409);
      busy.delete(root);
      const fresh = await (await call(fields)).json();
      expect((await (await call({ ...run, token: fresh.token })).json()).output.trim()).toBe(path);
      git("-C", path, "branch", "-m", "changed");
      expect((await call(fields)).status).toBe(409);
    }),
);
posix("setup limits output, times out and responds to request cancellation", () =>
  fixture(async (path) => {
    const run = (source: string, signal = new AbortController().signal, ms = 2000) =>
      runSetup(path, { source, shell: "sh" }, {}, signal, ms);
    expect((await run("read value || true\nprintf done")).output).toBe("done");
    const output = await run(`printf '%070000d' 1`);
    expect(output.truncated).toBe(true);
    expect(output.output.length).toBe(65536);
    const timeout = await run("sleep 2", undefined, 60);
    expect(timeout.timedOut).toBe(true);
    const controller = new AbortController();
    const job = run("sleep 2", controller.signal);
    controller.abort();
    await expect(job).rejects.toThrow("interrupted");
  }),
);
