# dsh-session-switch-fast

Lightweight, non-invasive DSH client plugin that eliminates layout reflow jank when switching between sessions whose right sidebar was previously open.

## Why switching felt sluggish

In stock DSH, switching from a session without a right sidebar to a session whose right sidebar was previously open goes through two layout stalls:

1. **Two-phase layout jump**: `AppFrame` renders the incoming session's `ChatView` at full width on commit #1; `RightbarSeat` then calls `ctx.layout.openRightbar()` inside `useLayoutEffect`, forcing a synchronous re-layout at the narrower width.
2. **240ms `grid-template-columns` reflow animation**: `SidebarRight` renders the panel in place (`opening = false`), while `AppFrame` still treats the track change as an animated toggle (`data-animating`), reflowing the entire incoming conversation tree on every frame for 240ms.

## What this plugin does

- Subscribes to `ctx.uiSession.adapter.current` and `ctx.layout.panelInfo`.
- Before React renders the incoming session, predicts its right-sidebar presentation (from live in-memory state and `dsh.sidebar-right.v1.<sessionId>` persistence, respecting transient `dsh-content://` tabs and narrow-viewport rules) and pre-aligns `ctx.layout` synchronously.
- Marks `html[data-dsh-session-switching]` across the switch's paint frames so `AppFrame`'s `grid-template-columns` and drag-handle transitions are suppressed only during session/panel switches—manual sidebar open/close animations remain intact.

## Configuration

| Option                   | Default | Description                                                                     |
| ------------------------ | ------- | ------------------------------------------------------------------------------- |
| `suppressTrackAnimation` | `true`  | Suppress `AppFrame` grid transitions while switching sessions or main panels    |
| `prealignRightbar`       | `true`  | Pre-align `ctx.layout` rightbar track before React renders the incoming session |
