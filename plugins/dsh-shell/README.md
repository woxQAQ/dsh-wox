# dsh-shell

Native desktop shell plugin for [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness), built with [Native Shell (`nsh.dev`)](https://nsh.dev/).

Following DSH's *everything is a plugin* design, `dsh` owns the process lifecycle and mounts `dsh-shell` as a standard profile bundle:

- Suppresses `dsh-web-app`'s default browser handoff (`web-runtime.openBrowser: false`) while this bundle is installed; removing the bundle restores default browser launch.
- Collects the authenticated Web UI URL in-process through `webserver/entry-url` and passes it to the native WebView process via `DSH_SHELL_URL` (never via CLI arguments or stdout scraping).
- Respects `--no-open`, SSH sessions, and headless Linux environments.
- Shuts down `dsh` cleanly via `ctx.appExit(0)` when the native window closes (configurable via `exitOnClose`).

## Configuration

Override defaults in `$DSH_HOME/profiles/web/cordis.patch.yml`:

```yaml
- id: native-shell
  config:
    exitOnClose: false
```

| Field | Default | Description |
| --- | --- | --- |
| `open` | `ctx.webStartup.openBrowser` (`true`) | Launch the native window once startup settles (`--no-open` sets this to `false`). |
| `exitOnClose` | `true` | Request graceful `dsh` exit when the native window closes normally. |
| `command` | auto (`lib/runtime.json` or `nsh run`) | Optional override for the native viewer executable. |
| `args` | `[]` | Extra CLI arguments forwarded to the viewer executable. |

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl + ,` | Open / close `dsh` Settings |
| `Cmd/Ctrl + R` | Reload WebView |
| `Cmd/Ctrl + [` / `]` | Navigate back / forward |
| `Cmd/Ctrl + Shift + O` | Open current `dsh web` URL in default browser |
