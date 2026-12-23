# dsh-mermaid

Zero-dependency native Mermaid diagram renderer for [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness), ported from [Winc's Mermaid parser & typesetting engine](https://github.com/DEEIX-AI/Winc/blob/dev/crates/winc-preview/src/markdown/mermaid.rs).

## Features

- **9 diagram families rendered natively to crisp SVG** (no `mermaid.js`, D3, or iframe sandbox):
  - Flowcharts (`flowchart`, `graph`, `flowchart-elk`) with `subgraph`, local `direction`, 14 shapes, Sugiyama layered layout, and orthogonal rounded-corner routing
  - State diagrams (`stateDiagram`, `stateDiagram-v2`) with `[*]`, composite states, `<<choice>>`, `<<fork>>`/`<<join>>`
  - Sequence diagrams (`sequenceDiagram`) with participants/actors, `autonumber`, activation bars, notes, and `alt`/`loop`/`opt`/`par` frames
  - Pie charts (`pie`, `showData`)
  - Class diagrams (`classDiagram`, `classDiagram-v2`) with namespaces, generics (`~T~`), annotations, and UML markers
  - Entity-relationship diagrams (`erDiagram`) with attribute tables and crow's-foot cardinality
  - Mindmaps (`mindmap`) with balanced left/right branches
  - Git graphs (`gitGraph`) with branches, merges, cherry-picks, and tags
  - Gantt charts (`gantt`) with sections, `after`/`until` dependencies, adaptive time axes, and milestones
- **First-class DSH integration**:
  - Hooks `conversation.chat.markdown.fence` for `mermaid` and `mmd` code fences: streams safely as DSH's native code block while tokens arrive, then renders SVG once settled (falling back cleanly to source on unsupported/invalid syntax).
  - Optionally registers a right-sidebar viewer for `.mmd` and `.mermaid` files when `ctx.documentPreviews` is present.
  - Adapts live to DSH light/dark themes via `--dsw-alias-*` CSS tokens.
  - Includes Diagram/Source toggle, Copy source, Download SVG, tall-diagram collapse/expand, and a zoom/pan fullscreen lightbox.

## Configuration

Configurable via your profile's `cordis.patch.yml` under `id: mermaid`:

```yaml
- id: mermaid
  config:
    defaultView: diagram # "diagram" | "source"
    maxInlineHeight: 460 # px before collapsing tall diagrams (0 disables)
```

## Development

```sh
bun run typecheck
bun run build
bun run test
```
