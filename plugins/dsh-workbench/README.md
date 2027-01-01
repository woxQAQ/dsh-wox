# dsh-workbench

The client adds a tab strip above the main column in DSH 0.4.0-rc.1. Build it from the repository root with `nix build .#dsh-workbench` or run `bun run --cwd plugins/dsh-workbench build` for development.

With `dsh-sidebar-enhance`, the second sidebar column groups Git worktrees under their project. Select a worktree to restore its layout, or select a conversation to open it directly. **Manage projects** opens the native DSH browser. Use the refresh button after changing worktrees outside DSH. The host reads `git worktree list` at registered checkout roots. Non-Git projects and unavailable Git installations use their registered directories.

Opening an empty worktree does not start an agent. Starting a conversation in an unregistered checkout registers its path with DSH first. Native and ACP sessions use that registration. The sidebar combines registrations for the same repository. The workbench does not create or delete Git checkouts.

Use **‹** and **›** to navigate up to 100 recent selections of open tabs within this checkout. The **+** menu starts a native session or an available external agent, opens tools and reopens the last closed tab. Drag tabs to reorder them. Middle-click closes a view. Closing the final tab opens the workspace home and leaves running sessions alone.

| Optional integration            | Behavior                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| dsh-sidebar-enhance             | Switching between the workspace tree and Explorer keeps the current tab visible.                                                                                                     |
| dsh-code-browser                | Single-click previews a file. Double-click the preview tab to keep it. Cursor and scroll survive workspace switches in the same window.                                              |
| dsh-diff-fast with Forge        | Local changes open in the main column for the selected session and its workspace directory. File links open file tabs.                                                               |
| DSH native terminal             | The main column uses the native terminal screen. If the built-in renderer is unavailable, the tab focuses the original right panel. Closing a workspace tab keeps the process alive. |
| dsh-acp and registered adapters | Each agent contributes a launcher. Runtime identity is recorded in the session independently of the tab.                                                                             |

The browser stores tab references, order, preview flags and the target session locally by workspace ID and root path. The last 20 closed tabs stay in memory. An empty workspace can browse files without creating a session. Terminals and changes require a session. A missing provider leaves the tab available for retry.

## Split view

Open at least two tabs. Use **◫** beside **+** to move a tab to the right or below. Repeat in a pane to split it again. Narrow columns stack the panes automatically. Drag a tab onto another pane's tab to move it. Moving a preview pins it. Use the arrow to bring the selected tab back, or **⊞** to merge that pane into the main group.

Drag a divider or focus it and use the arrow keys. Double-click to reset its ratio. The workspace remembers each pane's selection and each divider's direction and position. Existing two-pane layouts migrate on load.

The secondary conversation uses DSH's embedded composer and its own session reference. File comments and tool launchers still target the workspace's primary chat. A changes view keeps its original session and opens file links in the primary pane. To show a terminal with its own chat, place the terminal in the main pane and the chat in the secondary pane. The swap action offers this arrangement when the native dock may still own the terminal screen.

## Integration

The terminal adapter reuses the DSH 0.4 sidebar occurrence and its process binding. Only **New terminal** can allocate a new shell. The workspace tab and native sidebar refer to the same terminal. Closing the native sidebar tab can terminate the process. Check the native renderer contract when upgrading DSH.

The optional Cordis `workbench` service exposes [the shared contract](../_shared/workbench.ts). Register launchers and providers in a scoped effect and return their disposers. Identify a resource with a stable `(kind, key)` pair. Keep `params` serializable and free of credentials and document contents. A provider owns navigation to its view and must guard asynchronous results against changes of workspace and active resource. Closing a view must not delete a session or terminate a process.

The strip uses `shell.overlay` and measures AppFrame's center and right columns. Verify alignment on DSH upgrades, particularly with a collapsed sidebar, a visible right panel and the bottom inspector. Providers can implement `renderPane(resource, runtime, paneId)` to return an independent React element. `getTabs()` covers all groups. `getActive()` refers to the primary view and `getSideActive(paneId)` to a specific secondary view.
