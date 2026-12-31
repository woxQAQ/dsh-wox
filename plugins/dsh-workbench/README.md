# dsh-workbench

The client adds a tab strip above the main column in DSH 0.4.0-rc.1. Build it from the repository root with `nix build .#dsh-workbench` or run `bun run --cwd plugins/dsh-workbench build` for development.

Select a workspace in the strip to restore its tabs. Selecting a session in the sidebar opens that conversation directly. The **+** menu starts a native session or an available external agent, opens tools and reopens the last closed tab. Drag tabs to reorder them. Middle-click closes a view. Closing the final tab opens the workspace home and leaves running sessions alone.

| Optional integration            | Behavior                                                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| dsh-sidebar-enhance             | Switching between the workspace tree and Explorer keeps the current tab visible.                                                                                                |
| dsh-code-browser                | Single-click previews a file. Double-click the preview tab to keep it. Cursor and scroll survive workspace switches in the same window.                                         |
| dsh-diff-fast with Forge        | Local changes open in the main column for the selected session and its workspace directory. File links open file tabs.                                                          |
| DSH native terminal             | The tab focuses the owning session's right-hand terminal. Closing it collapses the matching dock without killing the process. Expired terminals are never respawned on restore. |
| dsh-acp and registered adapters | Each agent contributes a launcher. Runtime identity is recorded in the session independently of the tab.                                                                        |

The browser stores tab references, order, preview flags and the target session locally by workspace ID and root path. The last 20 closed tabs stay in memory. An empty workspace can browse files without creating a session. Terminals and changes require a session. A missing provider leaves the tab available for retry.

## Integration

The optional Cordis `workbench` service exposes [the shared contract](../_shared/workbench.ts). Register launchers and providers in a scoped effect and return their disposers. Identify a resource with a stable `(kind, key)` pair. Keep `params` serializable and free of credentials and document contents. A provider owns navigation to its view and must guard asynchronous results against changes of workspace and active resource. Closing a view must not delete a session or terminate a process.

The strip uses `shell.overlay` and inherits AppFrame grid tracks. Verify column alignment on DSH upgrades, particularly with a collapsed sidebar and a visible right panel. Only one main view is active at a time.
