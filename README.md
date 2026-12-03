# Paseo GitTree

[简体中文](README.zh-CN.md)

Tree-first source control for multiple Git repositories inside a Paseo workspace. Minimum host and client version: **Paseo 0.18.2**.

This repository is under active development. The release goal and exact acceptance status are tracked in [GOAL.md](GOAL.md) and [execution records](docs/execution.md). The [official marketplace submission](https://github.com/getpaseo/plugins/issues/4121) is awaiting review; it is not listed yet.

GitTree uses the workspace's own directory, scans every descendant directory without implicit hidden/ignored-folder exclusions, and additionally shows the nearest containing repository. Separate worktrees remain separate repositories. Directory symlinks are not followed. Bare repositories produce notices. Configure literal exclusions explicitly.

The implementation includes incremental discovery and local refresh, independent staged/unstaged trees, per-workspace preferences, and repository-specific file/hunk/line diffs and change operations. Each repository has its own commit draft, branches, stash, merge/rebase/cherry-pick, remotes and conflict editor. Git operations validate their reviewed content and scope, preserve hooks and configuration, and report partial failures. Interactive authentication stays with the initiating operation. History graphs use pinned snapshots and read-only commit/file details.

The Source Control layout follows the pinned VS Code reference: repository toolbars, a full-width Commit split button, nested change groups and inline file actions. File diffs open in a dedicated GitTree Diff workspace tab; narrow layouts put history in a collapsible bottom group. Confirmations use compact dialogs. See the [layout contract](docs/design/source-control-layout.md) and [navigation compatibility](docs/research/paseo-diff-navigation.md). The execution log distinguishes implementation, verification and outstanding acceptance; this is not a completed-release claim. See the separate [interaction refinement verification](docs/verification/ui-interaction-refinement.md) for this revision.

![Two repositories in GitTree beside a TypeScript diff in Paseo's Midnight theme](assets/source-control.png)

[Full-file diff](assets/full-file-diff.png) · [History graph](assets/history-graph.png) · [Merge conflict editor](assets/merge-conflict.png)

[Real Web Light/Dark appearance checks](docs/verification/evidence/phase-7/web-theme-cde/README.md) verified Source Control, five diff rows and a basic history graph through the host Appearance settings; these are separate from native Desktop theme acceptance.

Local verification on macOS with Paseo 0.18.2 includes [9 Web cases passed and 1 remote case skipped](docs/verification/evidence/phase-6-ui/final-local-suite-cde18b52/README.md), [6 native Desktop core scenarios plus a separate automatic daemon-recovery run](docs/verification/desktop-source-control-cde.md), and [223 automated checks, type checking and both builds](docs/verification/evidence/phase-6/final-check-cde18b52/summary.json). A first directory installation from a clean copy, without development dependencies or a prewarmed plugin, passed two UI cases. These records share the frozen runtime fingerprint. [Anonymous retrieval and actual fixed-Git installation of public commit C1](docs/verification/evidence/phase-7/public-source-b477d36/README.md) also passed two UI cases in 15.7 seconds; marketplace installation and update remain unverified.

Install the verified public C1 commit below. For a later update, replace the quoted `NEXT_PUBLIC_40_HEX_COMMIT` placeholder with a verified public **40-hex Git commit**:

```sh
paseo plugin add git:https://github.com/weineel/paseo-gittree.git --ref b477d36d590c3df2abe12cdf1cf4a427c979d652
paseo plugin ls
paseo plugin update paseo-gittree --check --ref '<NEXT_PUBLIC_40_HEX_COMMIT>'
paseo plugin update paseo-gittree --ref '<NEXT_PUBLIC_40_HEX_COMMIT>'
```

Review the check result before updating: `update --ref` applies the selected commit without another prompt. These commands use the Git source directly; they do not install from the official marketplace. The [marketplace submission](https://github.com/getpaseo/plugins/issues/4121) is pending review.

For local development:

```sh
npm ci --ignore-scripts
npm run check
paseo plugin add /absolute/path/to/paseo-gittree
```

Plugin code is trusted and runs with the daemon user's permissions. Install it only from a source you trust. Open a workspace, select **New tab → GitTree**, or use Command Center **Open GitTree**. Explorer is also supported. The UI offers English and Simplified Chinese; use the language button in the panel.

Paseo compiles the shipped TypeScript entries; `npm run build` verifies both bundles locally. Host modules are development dependencies because Paseo provides their runtime instances. Do not copy a development `dist` directory into the plugin or change the minimum host version without checking the actual released APIs.

Reload a local installation after editing, or remove it:

```sh
paseo plugin reload paseo-gittree
paseo plugin remove paseo-gittree
```

Removing a directory installation keeps its source directory. Paseo deletes installation settings on removal. Official marketplace installation and update instructions will be added after the reviewed listing is actually available.

Automated Git tests use temporary repositories only. On macOS, restricted execution environments may suppress real filesystem events; native watcher verification must run with normal system permissions. Native host split-pane narrowing was verified; native window resizing and light/dark theme switching were not. Browser tests use the installed real host; narrow desktop viewports do not count as physical-phone acceptance. Physical-phone and remote uploads are currently deferred at the user's request. Native SSH authentication was not covered by the Desktop run. The Windows daemon authentication bridge is unavailable; Windows workflows are not accepted. See [verification](docs/verification/) for tested versions and coverage limits.

[Requirements](docs/requirements.md) · [Glossary](GLOSSARY.md) · [Pinned host API](docs/research/paseo-0.18.2.md) · [Source references and licenses](THIRD_PARTY_NOTICES.md) · [Marketplace rules](docs/research/market-publication.md)

MIT licensed. Reference projects retain their respective licenses; unlicensed reference code and assets have not been copied.
