# dsh-workbench

The client manages the center column in DSH 0.4.0-rc.1. Build the distribution and plugin with `nix build .#dsh .#dsh-workbench` or run `bun run --cwd plugins/dsh-workbench build` for plugin development. The distribution adds the optional `layout.center` slot to DSH. The native panel remains available when the plugin is disabled. Upstream DSH (`.#dsh-stock`) uses overlay compatibility mode.

With `dsh-sidebar-enhance`, the second sidebar column groups Git worktrees under their project. Select a worktree to restore its layout, or select a conversation to open it directly. **Manage projects** opens the native DSH browser. Use the refresh button after changing worktrees outside DSH. The host reads `git worktree list` at registered checkout roots. Non-Git projects and unavailable Git installations use their registered directories.

Opening an empty worktree does not start an agent. Starting a conversation in an unregistered checkout registers its path with DSH first. Native and ACP sessions use that registration. The sidebar combines registrations for the same repository.

## Manage worktrees

Use **＋** beside a Git project to create a worktree. Choose `HEAD`, a local branch or an existing remote-tracking branch, then enter a new branch name. The host creates a sibling directory beside the primary checkout with a unique suffix. Creation uses locally available commits and disables Git hooks. It does not fetch or publish branches.

Use **↧** beside a linked worktree to archive it in this browser. Open **Archived** and select **↶** to restore it. Archiving preserves the checkout, sessions, terminals and saved layout. A session opened through DSH can still reveal its archived checkout while selected.

**Remove checkout** is a separate action under **Archived**. Confirm the exact branch name to remove the directory and keep the branch. Only linked worktrees created here with matching Git metadata are eligible. The host rejects registered worktrees, session directories, locked checkouts, unverifiable indexes, submodules and local changes including untracked or ignored files. Worktrees used to start a session normally remain registered. Use archive to hide those worktrees without affecting their sessions.

Use **‹** and **›** to navigate up to 100 recent selections of open tabs within this checkout. The **+** menu starts a native session or an available external agent, opens tools and reopens the last closed tab. Drag tabs to reorder them. Middle-click closes a view. Closing the final tab opens the workspace home and leaves running sessions alone.

| Optional integration            | Behavior                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| dsh-sidebar-enhance             | Switching between the workspace tree and Explorer keeps the current tab visible.                                                                                                     |
| dsh-code-browser                | Single-click previews a file. Double-click the preview tab to keep it. Cursor and scroll survive workspace switches in the same window.                                              |
| dsh-diff-fast with Forge        | Local changes open in the main column for the selected session and its workspace directory. File links open file tabs.                                                               |
| DSH native terminal             | The main column uses the native terminal screen. If the built-in renderer is unavailable, the tab focuses the original right panel. Closing a workspace tab keeps the process alive. |
| dsh-acp and registered adapters | Each agent contributes a launcher. Runtime identity is recorded in the session independently of the tab.                                                                             |

The browser stores tab references, order, preview flags and the target session locally by workspace ID and root path. The last 20 closed tabs stay in memory. An empty workspace can browse files without creating a session. Terminals and changes require a session. A missing provider leaves the tab available for retry.

## Review a checkout

Select the statistics below a branch to open its Review tab. Local status refreshes on focus, sidebar refresh and setup completion. It shows changed paths, additions and deletions against HEAD, and ahead/behind counts when the branch tracks an upstream. Binary files and untracked files beyond the scan limit (200 files or 4 MiB) count as paths without line estimates. Select an existing file to open it with the code browser. Forge provides the line diff for a session.

**Check GitHub PR** uses the host's authenticated `gh` CLI to query github.com for the latest pull request from this branch in the `origin` repository. The action sends the repository name and branch. Review shows its title, description, state and external link. Refresh the PR explicitly to update it. Fork-to-upstream PRs and enterprise hosts are outside this lookup.

## Set up a workspace

Select the checkout, choose **Set up workspace**, and enter a relative `.sh` path and optional literal `KEY=value` lines. Review the script, confirm trust and select **Run once**. Only run trusted code. It runs with the host user's privileges, including any commands and files it calls. Review expires after five minutes and changes to the script, checkout or inputs require another review. Setup never runs automatically.

Use a regular UTF-8 file up to 32 KiB on a POSIX host, with `sh` or a Bash shebang. Standard input is closed. Setup is intended for foreground commands, with a two-minute timeout and 64 KiB output limit. Stop requests interrupt the process group. Completed changes on disk remain. Environment values apply only to this run. Optional local preferences save the path and variable names per checkout and branch. Keep secrets out of scripts and logs.

## Browser tabs

Choose **+ → Tools → Browser** in any checkout, including one with no session. Enter `localhost:5173` or an HTTP(S) URL. Loopback addresses default to HTTP and bare domains to HTTPS. The preview runs on the client, so `localhost` points to the device displaying DSH. Credentials in the URL and the DSH application origin are rejected.

Each tab keeps the address draft and up to 50 submitted URLs in memory. Moving a tab or returning to it can reload the last submitted address. Links, redirects, scroll position and form state inside the sandbox are outside this history. Reloading DSH restores the tab layout with blank previews. The workbench does not save the URLs in its layout storage.

In the web client the iframe sandbox allows scripts and forms with an opaque origin. Sites may require storage, block embedding or fail under mixed-content rules. Use **↗** to open the submitted URL externally. Press **Esc** in the address bar to discard an edit first.

With the updated `dsh-shell` viewer, restart the desktop window to enable native WebView previews. The desktop address bar follows page navigation and redirects. Use **DevTools** to inspect the current guest. Each mount gets a fresh in-memory session without Node, host preload, popup, download or permission access. Moving or switching tabs may remount the guest and clear its login state.

## Split view

Open at least two tabs. Use **◫** beside **+** to move a tab to the right or below. Repeat in a pane to split it again. Narrow columns stack the panes automatically. Drag a tab onto another pane's tab to move it. Moving a preview pins it. Use the arrow to bring the selected tab back, or **⊞** to merge that pane into the main group.

Drag a divider or focus it and use the arrow keys. Double-click to reset its ratio. Right-click or press Enter to switch direction when the split has at least 720 pixels of width. The workspace remembers each pane's selection and each divider's direction and position. Existing two-pane layouts migrate on load.

The secondary conversation uses DSH's embedded composer and its own session reference. File comments and tool launchers still target the workspace's primary chat. A changes view keeps its original session and opens file links in the primary pane. To show a terminal with its own chat, place the terminal in the main pane and the chat in the secondary pane. The swap action offers this arrangement when the native dock may still own the terminal screen.

## Integration

The terminal adapter reuses the DSH 0.4 sidebar occurrence and its process binding. Only **New terminal** can allocate a new shell. The workspace tab and native sidebar refer to the same terminal. Closing the native sidebar tab can terminate the process. Check the native renderer contract when upgrading DSH.

The optional Cordis `workbench` service exposes [the shared contract](../_shared/workbench.ts). Register launchers and providers in a scoped effect and return their disposers. Identify a resource with a stable `(kind, key)` pair. Keep `params` serializable and free of credentials and document contents. A provider owns navigation to its view and must guard asynchronous results against changes of workspace and active resource. Closing a view must not delete a session or terminate a process.

The distribution builds the original AppFrame with a center slot that passes its native main panel to the primary pane. The workbench measures its own container. The shell still owns window chrome, drawers, right panel and bottom inspector. Only compatibility mode uses `shell.overlay` and measures the original columns. Verify both paths on DSH upgrades. Providers can implement `renderPane(resource, runtime, paneId)` to return an independent React element. `getTabs()` covers all groups. `getActive()` refers to the primary view and `getSideActive(paneId)` to a specific secondary view.
