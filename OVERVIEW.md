# Paseo GitTree

Manage multiple Git repositories from a Paseo workspace. GitTree scans the workspace's own directory recursively, including hidden and ignored directories, and also shows its nearest containing repository. Nested repositories, initialized submodules and in-scope worktrees remain distinct. Directory symlinks are not followed; bare repositories appear as notices. Add explicit path exclusions in Source Control options when needed.

Review staged and unstaged changes in a compact file tree or a flat list. GitTree Diff shows the full file with syntax highlighting. Choose **Changes only** to focus on the hunks, then stage, unstage or discard a file or hunk. Discard requires a scope review and identifies untracked files that will be deleted. Each repository has its own commit draft, branch and Git actions. Branches, stash, integration and remote operations are available through the repository's action menu.

Compare changed images side by side, including transparent images and animations. SVG files can be inspected as source or previews. The daemon renders the previews locally and limits each side to 8 MiB and 16 million pixels.

On wide screens, keep Source Control beside GitTree Diff in separate workspace panes. Narrow layouts place history in a collapsible bottom group.

![Wide-screen Source Control and GitTree Diff in separate workspace panes](assets/source-control.png)

![Narrow-screen GitTree source control with its bottom history group](assets/source-control-narrow.png)

[View the full-file diff](assets/full-file-diff.png).

Open a repository's Graph to browse its local commit objects, branches, tags and merge history. Pages retain a fixed snapshot; refresh when references change. Commit details and historical file comparisons are read-only. Large, binary, unavailable and shallow-history content has explicit limits rather than a misleading empty result. Browsing does not fetch remote objects automatically.

![Repository history graph with a merge commit's files expanded inline](assets/history-graph.png)

GitTree runs the daemon host's Git executable and uses its repository configuration, hooks, identity, SSH agent and credential helpers. It reads repository metadata and files within the discovered scope. Explicit Git actions can modify the index, working files, branches and selected remotes; the plugin does not run automatic fetch, stash, reset or force push. Interactive authentication is delivered to the initiating operation's client. GitTree keeps answers out of its settings and temporary files; an existing credential helper can apply its own storage policy.

The interface supports English, Simplified Chinese, and Traditional Chinese and requires Paseo 0.18.2 or later. Verification covers macOS Git, the real Paseo Web client, six native Desktop core scenarios and a separate automatic daemon-recovery run. Native host split-pane narrowing was verified; native window resizing, light/dark theme switching and native SSH authentication were not covered. Physical-phone and remote-daemon testing are currently deferred. The Windows daemon authentication bridge is unavailable. Text editing and patch displays have bounded sizes; unsupported content remains available through applicable file-level Git actions.
