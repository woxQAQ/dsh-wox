# dsh-shell

Electron desktop shell plugin for [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness), unified across **Linux** (native Wayland fractional scaling & IME, or X11) and **macOS**.

Following DSH's _everything is a plugin_ design, `dsh` owns the process lifecycle and mounts `dsh-shell` as a standard profile bundle:

- Suppresses `dsh-web-app`'s default browser handoff (`web-runtime.openBrowser: false`) while this bundle is installed; removing the bundle restores default browser launch.
- Collects the authenticated Web UI URL in-process through `webserver/entry-url` and passes it to the Electron viewer via `DSH_SHELL_URL` (never via CLI arguments or stdout scraping).
- Isolates Electron `userData` per DSH profile so multiple profiles can run concurrently without storage lock contention.
- Respects `--no-open`, SSH sessions, and headless Linux environments.
- Shuts down `dsh` cleanly via `ctx.appExit(0)` when the desktop window closes (configurable via `exitOnClose`).

## Workbench previews

Update `dsh-workbench` and the desktop viewer together, then restart the window. The Browser tab can request a one-use WebView partition from the top-level DSH frame. Each guest has isolated, nonpersistent storage and its own DevTools. The viewer rejects requests to the DSH origin, unapproved guests, popups, downloads and permission prompts. Moving a tab can recreate the webview and end its login session. Web clients retain the iframe preview.

## Desktop artwork

The launcher and plugin use `icon.svg`, the Linux window uses `icon.png`, and the macOS Dock uses `icon-macos.png`. These files are unmodified copies from [DeepSeek Harness desktop 0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/tree/22a53e17f6b4c38096bfa655da76c46f2f9887b3/apps/desktop/resources), distributed under the [MIT license](app/assets/LICENSE).

## Configuration

Override defaults in `$DSH_HOME/profiles/web/cordis.patch.yml`:

```yaml
- id: native-shell
  config:
    exitOnClose: false
```

| Field         | Default                                 | Description                                                                        |
| ------------- | --------------------------------------- | ---------------------------------------------------------------------------------- |
| `open`        | `ctx.webStartup.openBrowser` (`true`)   | Launch the desktop window once startup settles (`--no-open` sets this to `false`). |
| `exitOnClose` | `true`                                  | Request graceful `dsh` exit when the desktop window closes normally.               |
| `command`     | auto (`lib/runtime.json` or `electron`) | Optional override for the viewer executable.                                       |
| `args`        | `[]`                                    | Extra CLI arguments forwarded to the viewer executable.                            |

## Keyboard shortcuts

| Shortcut                        | Action                                           |
| ------------------------------- | ------------------------------------------------ |
| `Cmd/Ctrl + ,`                  | Open / close `dsh` Settings                      |
| `Cmd/Ctrl + R`                  | Reload page (`Shift` for cache-bypassing reload) |
| `Cmd/Ctrl + [` / `]`            | Navigate back / forward                          |
| `Cmd/Ctrl + Shift + O`          | Open current `dsh web` URL in default browser    |
| `Cmd/Ctrl + = / - / 0`          | Zoom in / out / reset                            |
| `Cmd+Option+I` / `Ctrl+Shift+I` | Toggle Developer Tools                           |
