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
  PL -->|hasPanel=false -> auto-collapse L2| GlobalPanel
```

### Core Navigation Rules

- **Workspaces (`workspaces`)** is the built-in default L1 zone; its L2 pane hosts `New Session` and `sidebar.workspaces` (kept mounted while expanded so watermarks, ordering, dialogs, and `Mod+K` search never reset across L1 switches).
- **Bridged `sidebar.panellist` panels** (such as official **Plugins** and **Schedules**) are promoted to the L1 rail automatically. When clicked without a dedicated L2 panel, the main column switches to that panel and L2 **auto-collapses** to the 56px L1 rail so stale Workspaces lists never linger beside full-area panels. Returning to Conversation (or clicking an L2-backed zone) restores L2 automatically.
- **Clicking an already-active L2 zone** toggles L2 collapse/expand cleanly against `AppFrame`'s native 56px rail width.

## Extending the Left Sidebar

Other plugins can attach new functional zones without touching `dsh-sidebar-enhance` core logic via two complementary tracks:

### Track 1: Zero-Coupling Declarative Slots (`ctx.slots`)

No runtime import from `dsh-sidebar-enhance` is required. Register an L1 icon in `sidebar.sections` and an L2 body in `sidebar.section.panel` under the same `id` / `key`:

```ts
export const inject = ['slots']

export function apply(ctx) {
  ctx.slots.inject('sidebar.sections', () =>
    ctx.slots.register(
      { name: 'sidebar.sections', id: 'prompts', order: 10, label: 'Prompts' },
      PromptsRailIcon,
    ),
  )

  ctx.slots.inject('sidebar.section.panel', () =>
    ctx.slots.register(
      { name: 'sidebar.section.panel', key: 'prompts' },
      PromptsSecondaryMenu,
    ),
  )

  // Optional corner badge on the L1 icon:
  ctx.slots.inject('sidebar.section.badge', () =>
    ctx.slots.register(
      { name: 'sidebar.section.badge', id: 'prompts' },
      PromptsCountBadge,
    ),
  )
}
```

### Track 2: Cordis Service Controller (`ctx.leftSidebar`)

For rich metadata (`group: 'primary' | 'bottom'`, `mainPanelId`, custom `onActivate`) or programmatic navigation (`selectSection`, `toggleSection`, `expand`, `collapse`, reactive `state`):

```ts
export const inject = ['slots', 'leftSidebar']

export function apply(ctx) {
  ctx.effect(() =>
    ctx.leftSidebar.registerSection({
      id: 'knowledge',
      label: () => 'Knowledge',
      order: 20,
      group: 'primary',
      mainPanelId: null, // optional: return main area to Conversation
    }),
  )

  ctx.slots.inject('sidebar.section.panel', () =>
    ctx.slots.register({ name: 'sidebar.section.panel', key: 'knowledge' }, KnowledgePane),
  )
}
```

## Configuration (`cordis.patch.yml`)

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `autoCollapseOnMainPanel` | `boolean` | `true` | Auto-collapse L2 when switching to a main-only L1 section without an L2 panel. |
| `defaultSection` | `string` | `'workspaces'` | Initial L1 section id activated on startup. |

## Development

```sh
bun run typecheck
bun run build
bun run test
```
