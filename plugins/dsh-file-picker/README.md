# dsh-file-picker

In-app Miller-column file picker plugin for DeepSeek Harness (`dsh`) that replaces the OS system file chooser when opening files from the composer (`+` → **File** / `/file`).

## Behavior

- Intercepts clicks on the composer's hidden `<input type="file">` inside `[data-composer-card]` (via a renderless `conversation.input.overlay` probe) and cancels the browser/OS file dialog.
- Opens an in-app Miller-column `Modal` (`shell.overlay`) styled with `--dsw-*` tokens and DSH's `FileTypeIcon` (automatically picking up custom icons from `dsh-file-icons`), starting in the active Session's working directory with one-click jumps between **Workspace** and **Home**.
- Supports multi-select across folders, `Shift+Click` range selection, double-click instant add, optional folder selection (`@folder/`), breadcrumb navigation, click-to-edit path bar with live prefix filtering, inline directory filtering, and a **Show hidden files** toggle.
- Commits confirmed selections cleanly:
  - **Raster images** (`PNG`, `JPEG`, `WebP`, `GIF`) are read through the Host endpoint with magic-byte MIME sniffing and fed back into the composer's `<input type="file">` so DSH's native image limits, thumbnails, previews, and upload/inline pipeline remain intact.
  - **Non-image files & folders** are inserted directly as completed `@path` / `@"path with spaces"` reference chips via `SessionInput.addReferences` (matching DSH Desktop behavior with zero copy overhead).
- Respects `imagesOnly` mode for continuable subagent composers (`accept="image/png,..."`).
- Fully reversible: disabling or removing the bundle unmounts all listeners and slots and immediately restores the stock OS file chooser.

## Architecture

```mermaid
sequenceDiagram
    participant User
    participant InputBar as Composer InputBar
    participant Probe as ComposerFilePickerProbe
    participant Dialog as FilePickerDialog (shell.overlay)
    participant Host as Host Routes (ctx.connection.fetch)

    User->>InputBar: + -> File (/file)
    InputBar->>Probe: fileInput.click() (captured on [data-composer-card])
    Probe->>Probe: preventDefault() (cancels OS dialog)
    Probe->>Dialog: open(sessionId, fileInput, imagesOnly, workspacePath)
    Dialog->>Host: GET /api/file-picker.list?path=...
    Host-->>Dialog: directories + files + crumbs + truncated
    User->>Dialog: select images / files / folders -> Add
    opt Raster images selected
        Dialog->>Host: GET /api/file-picker.read?path=...
        Host-->>Dialog: raw bytes + sniffed image MIME
        Dialog->>InputBar: DataTransfer -> fileInput change event
    end
    opt Non-image files or folders selected
        Dialog->>InputBar: SessionInput.addReferences(@path chips)
    end
```

## Host Routes

Registered inside DSH's authenticated `ctx.connection.fetch` fence:

- `GET /api/file-picker.list[?path=<absPath>]` — streams one directory level (directories first, then regular files, bounded by `maxEntries`), rejecting relative paths.
- `GET /api/file-picker.read?path=<absPath>` — reads a regular file bounded by `maxReadBytes` (default 50 MiB) with magic-byte MIME sniffing for raster images.

## Development

```sh
bun run typecheck
bun run build
bun run test
```
