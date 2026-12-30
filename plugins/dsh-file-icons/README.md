# dsh-file-icons

Unified `@lobehub/assets-fileicon` file and folder icon set for DeepSeek Harness (`dsh`).

Replaces all stock DSH file icons (the 11 traditional folded-sheet icons and 48 mixed-style code icons) and workspace file-tree directory icons with the consistent Material-style SVG set from [`@lobehub/assets-fileicon`](https://www.npmjs.com/package/@lobehub/assets-fileicon) (910 SVGs: 468 file icons, 204 closed/open semantic folder pairs, and 34 `*_light.svg` light-theme variants).

## Coverage

All SVGs are served on demand through DSH's native immutable package asset route (`plugins/dsh-file-icons/assets/<rev>/<name>.svg`), keeping `lib/client.js` small and avoiding inline SVG DOM bloat:

- Right sidebar workspace file tree (`dsh-client-ui-sidebar-files`) — both files and semantic closed/open folders (`src`, `tests`, `docs`, `scripts`, `plugins`, `nix`, `node_modules`, `.git`, etc.)
- Composer `@` references (`dsh-client-ui-reference`) — folders first, preserving search order within folders and files, session groups, and Tab navigation
- Document preview tab titles & empty states (`dsh-client-ui-sidebar-documentpreview`)
- Deliverables & changed-file cards (`dsh-client-ui-deliverables`)
- Chat & composer file attachments (`dsh-client-ui-attachment`, `dsh-client-ui-chat`, `dsh-client-ui-conversation`)
- Diff / plan / trajectory / file-picker views (`dsh-diff-fast`, `dsh-file-picker`, `dsh-client-ui-plan`, `dsh-client-ui-trajectory`)

## Configuration

All fields are volatile and update live without restarting `dsh`:

- `folderIcons` (`boolean`, default `true`): Use semantic folder icons in the workspace tree and `@` menu. Turning this off keeps folders first.
- `themeAware` (`boolean`, default `true`): Automatically switch icons that ship `*_light.svg` variants (such as `bun`, `deno`, `pnpm`, `next`, `vercel`, `turborepo`) when DSH is in light mode.

## Extensibility (`ctx.fileIcons`)

Other Client plugins can inject `fileIcons` and register custom overrides with automatic Cordis cleanup. Rules can reference any bundled `@lobehub/assets-fileicon` stem (`iconName`), a custom URL (`src`), or inline SVG (`artwork`):

```ts
ctx.effect(() =>
  ctx.fileIcons.register({
    id: "my-dsl",
    extensions: ["mydsl"],
    iconName: "robot",
  }),
);
```
