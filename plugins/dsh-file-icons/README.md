# dsh-file-icons

Extensible file-type icon plugin for DeepSeek Harness (`dsh`).

## Supported file types

| Icon ID | Matched paths (case-insensitive) |
| --- | --- |
| `nix` | `*.nix`, `flake.lock` |
| `just` | `justfile`, `.justfile`, `*.just`, `*.justfile` |

Icons render anywhere DSH uses `@deepseek-ai/dsh-client-ui-primitives` `FileTypeIcon` / `classifyFileType`:

- Right sidebar workspace file tree (`dsh-client-ui-sidebar-files`)
- Document preview tab titles & empty states (`dsh-client-ui-sidebar-documentpreview`)
- Deliverables & changed-file cards (`dsh-client-ui-deliverables`)
- Chat & composer file attachments (`dsh-client-ui-attachment`, `dsh-client-ui-chat`, `dsh-client-ui-conversation`)
- Diff / trajectory / import views

## Configuration

All fields are volatile and update live without restarting `dsh`:

- `enableNix` (`boolean`, default `true`): Enable Nix file-type icons.
- `enableJustfile` (`boolean`, default `true`): Enable Justfile file-type icons.
- `matchFlakeLock` (`boolean`, default `true`): Render `flake.lock` with the Nix icon instead of the generic JSON/other icon.

## Extensibility (`ctx.fileIcons`)

Other Client plugins can inject `fileIcons` and register additional rules with automatic Cordis cleanup:

```ts
ctx.effect(() =>
  ctx.fileIcons.register({
    id: 'typst',
    extensions: ['typ'],
    artwork: '<rect x="1" y="1" width="18" height="18" rx="4" fill="#239DAD"/>...',
  }),
)
```
