# dsh-sidebar-enhance

Two-level extensible left sidebar plugin for DeepSeek Harness (`dsh`).

Replaces the stock single-level `@deepseek-ai/dsh-client-ui-sidebar` with a **fixed 56px L1 Activity Icon Rail** plus a **pluggable L2 Contextual Menu Pane**, while preserving 100% compatibility with all existing DSH sidebar slots (`sidebar.workspaces`, `sidebar.settings`, `sidebar.panellist`, `sidebar.footer.action`, `sidebar.brand.*`, `sidebar.session.action`, `sidebar.toggle.badge`).

## Architecture

```mermaid
flowchart LR
  subgraph L1["L1 Fixed Icon Rail (56px)"]
    Brand["Brand / L2 Toggle"]
    WS["Workspaces (builtin)"]
    Ext1["Extension Section A"]
    PL["Bridged sidebar.panellist (Plugins / Schedules)"]
    More["More Menu (sidebar.panellist.actions)"]
    Bottom["Bottom Band: footer.action + settings"]
  end

  subgraph L2["L2 Contextual Pane (width - 56px)"]
    WSPane["Workspaces Pane: New Session + sidebar.workspaces"]
    ExtPane["Extension Pane: sidebar.section.panel (keyed by sectionId)"]
  end

  subgraph Main["AppFrame Main Column"]
    Conv["Conversation"]
    GlobalPanel["Global Panel (Plugins / Schedules / Custom)"]
  end

  WS -->|hasPanel=true| WSPane
  WS -->|mainPanelId=null| Conv
  Ext1 -->|hasPanel=true| ExtPane
  PL -->|hasPanel=false, collapse L2| GlobalPanel
```

### Core Navigation Rules

- **Workspaces (`workspaces`)** is the default zone. Its session list stays mounted across section changes.
- **Extension menus** open when their section is selected and unmount when you switch away.
- **Plugins, Schedules and other main-only sections** collapse the sidebar to the icon rail. Returning to Conversation opens Workspaces. Narrow drawers follow the host layout.
- **Clicking an already-active L2 zone** toggles L2 collapse/expand cleanly against `AppFrame`'s native 56px rail width.

## Extending the Left Sidebar

### Replace the Workspaces menu

Register `sidebar.workspaces.content` to replace the default new-session row and project browser inside the existing Workspaces section. This single root slot receives no owner props. Its host is a flex column with limited height, so provide scrolling in the menu component. The header keeps **Manage projects** and **Back** available. Native search also opens project management. Removing the registration restores the native view.

```ts
ctx.slots.inject("sidebar.workspaces.content", () =>
  ctx.slots.register({ name: "sidebar.workspaces.content" }, WorktreeMenu),
);
```

### Add a section

Other plugins can attach new functional zones without touching `dsh-sidebar-enhance` core logic via two complementary tracks:

### Track 1: Zero-Coupling Declarative Slots (`ctx.slots`)

No runtime import from `dsh-sidebar-enhance` is required. Register an L1 icon in `sidebar.sections` and an L2 body in `sidebar.section.panel` under the same `id` / `key`:

```ts
export const inject = ["slots"];

export function apply(ctx) {
  ctx.slots.inject("sidebar.sections", () =>
    ctx.slots.register(
      { name: "sidebar.sections", id: "prompts", order: 10, label: "Prompts" },
      PromptsRailIcon,
    ),
  );

  ctx.slots.inject("sidebar.section.panel", () =>
    ctx.slots.register({ name: "sidebar.section.panel", key: "prompts" }, PromptsSecondaryMenu),
  );

  // Optional corner badge on the L1 icon:
  ctx.slots.inject("sidebar.section.badge", () =>
    ctx.slots.register({ name: "sidebar.section.badge", id: "prompts" }, PromptsCountBadge),
  );
}
```

### Track 2: Cordis Service Controller (`ctx.leftSidebar`)

For rich metadata (`group: 'primary' | 'bottom'`, `mainPanelId`, custom `onActivate`) or programmatic navigation (`selectSection`, `toggleSection`, `expand`, `collapse`, reactive `state`):

```ts
export const inject = ["slots", "leftSidebar"];

export function apply(ctx) {
  ctx.effect(() =>
    ctx.leftSidebar.registerSection({
      id: "knowledge",
      label: () => "Knowledge",
      order: 20,
      group: "primary",
      mainPanelId: null, // optional: return main area to Conversation
    }),
  );

  ctx.slots.inject("sidebar.section.panel", () =>
    ctx.slots.register({ name: "sidebar.section.panel", key: "knowledge" }, KnowledgePane),
  );
}
```

## Configuration (`cordis.patch.yml`)

| Option           | Type                  | Default        | Description                                 |
| ---------------- | --------------------- | -------------- | ------------------------------------------- |
| `defaultSection` | `string`              | `'workspaces'` | Initial L1 section id activated on startup. |
| `resizeMode`     | `'preview' \| 'live'` | `'preview'`    | Sidebar divider drag mode.                  |

## Development

```sh
bun run typecheck
bun run build
bun run test
```
