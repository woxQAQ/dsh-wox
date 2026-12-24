# dsh-subprocess-fast

Drop-in replacement for `@deepseek-ai/dsh-subprocess-local` derived from upstream `deepseek-harness` (`dsh-v0.3.0-rc.4`).

## What it fixes

Under Linux user-systemd scope containment, stock `dsh-subprocess-local` blocks the Host event loop repeatedly during short-lived command bursts (such as Forge's `runGit()`):

- `SystemdScopeOwner.signal()` runs `spawnSync('systemctl', ['--user', 'kill', ...])` synchronously even after the direct command has already exited, and `releaseEmptyRange()` runs `spawnSync('systemctl', ['--user', 'stop', ...])` inside async `rangeActive()`.
- `linuxManagerListener()` and `systemdRunIdentity()` invoke full `childEnv()` / `scrubbedParentEnv()` just to read `XDG_RUNTIME_DIR` or `PATH`, and `managerEnvironment()` re-scans all of `process.env` on every `systemctl` call.
- `LinuxScopeSelector.select()` re-reads `/proc/net/unix` and re-stats every `PATH` directory on every `spawn()`.
- `rangeActive()` discards a completed `systemctl show` result proving scope absence whenever `terminate()` races with `release()`.

`dsh-subprocess-fast` preserves full systemd-scope containment and host-exit teardown invariants while:

- Discovering the verified cgroup v2 transient-scope parent directory during `probeLinuxScope()` and observing `cgroup.events` directly in `SystemdScopeOwner`, eliminating both `systemctl --user show` and `systemctl --user kill` child-process spawns on clean exits while falling back to `systemctl` whenever survivors remain or cgroupfs is unavailable.
- Making fallback `SystemdScopeOwner.signal()` and `releaseEmptyRange()` non-blocking (`execFile` via serialized `pendingSignals`), keeping only `terminateForHostExit()` synchronous.
- Sharing a single short-TTL cached `scrubbedParentEnv()` snapshot across `childEnv()`, `targetEnvironment()`, `runnerEnvironment()`, and `managerEnvironment()`, invalidating immediately when key environment variables change.
- Reading `PATH`/`PATHEXT` directly in `resolveExecutable()` with a bounded, deletion-validated positive cache to avoid repeated full-`PATH` `stat()` storms.
- Caching positive `LinuxScopeSelector` manager/launcher confirmation for 2 s (still invalidated immediately on `scopeNotStarted`) and performing normal exit launch-file cleanup asynchronously.
