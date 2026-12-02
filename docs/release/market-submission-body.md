### Source
https://github.com/weineel/paseo-gittree/tree/b477d36d590c3df2abe12cdf1cf4a427c979d652

### Categories
- [x] Git
- [x] Workspaces

### Overview
Paseo GitTree provides tree-first source control for multiple repositories in a workspace. It discovers nested repositories, initialized submodules and in-scope worktrees, and includes the nearest containing repository. Each repository has independent staged/unstaged changes, selective file/hunk/line operations, commit drafts, branches, stash, integration, remotes and a read-only history graph.

It requires Paseo 0.18.2 or later and the daemon host's Git. Explicit actions invoke Git/SSH with repository configuration, hooks and credential helpers; they can modify the index, working files, branches and selected remotes. Interactive authentication is scoped to the initiating job. The plugin does not automatically fetch, stash, reset or force-push. English and Simplified Chinese README and OVERVIEW files are included in the artifact.

### Verification
The submitted artifact is exactly `b477d36d590c3df2abe12cdf1cf4a427c979d652`, tree `a3957c1839116e9cf9ffdea35d93be51bb036426`. Its 47 runtime files have SHA-256 fingerprint `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`.

- macOS 15.7.9 arm64, Paseo App/daemon/CLI/SDK 0.18.2: 223 automated tests passed with zero failures or skips, type checking and both builds passed; runtime fingerprint unchanged.
- Actual Paseo Web client: 9 local UI cases passed, 1 remote case explicitly skipped, zero failures. Includes HTTPS owner authentication, conflicts, selective operations, pinned history, real long-running Git and two actual daemon restarts without automatic write retries.
- Actual Paseo Electron Desktop: 6 core scenarios passed, including amend/new-HEAD branch creation, stash, merge-parent history, Chinese split panes and HTTPS owner authentication. A separate real daemon stop/restart test recovered new offline file contents without Refresh or reload. Same runtime fingerprint throughout.
- Anonymous public checkout and a first direct Git-source installation into a fresh isolated home: 2 UI cases passed, including 12 core steps. No node_modules, ancestor development dependencies or prewarmed development plugin. Both anonymous and host-managed checkouts matched the submitted commit and fingerprint; the test daemon was stopped afterward.

[Exact publication and acceptance record](https://github.com/weineel/paseo-gittree/blob/619722b6063a1e9c08fef790438b57b813b0cedc/docs/release/publication.md) · [public-source installation proof](https://github.com/weineel/paseo-gittree/blob/619722b6063a1e9c08fef790438b57b813b0cedc/docs/verification/evidence/phase-7/public-source-b477d36/README.md) · [native Desktop evidence](https://github.com/weineel/paseo-gittree/blob/b477d36d590c3df2abe12cdf1cf4a427c979d652/docs/verification/desktop-source-control-cde.md).

Coverage limits: physical-phone acceptance and remote-daemon uploads/testing are deferred at the author's request. Narrow Web layouts are not physical-phone evidence. Native window resizing and light/dark theme switching were not accepted by the Desktop run; native SSH was not covered there. Controlled local Git HTTPS/SSH/helper tests are documented separately. The Windows daemon authentication bridge is unavailable, and Windows workflows are not claimed as accepted. Marketplace installation/update remain pending actual listing and approved pins.

### Screenshots
These unmodified images show the actual plugin in Paseo 0.18.2 with isolated sample repositories. Both pinned HTTPS URLs were checked with HEAD: HTTP 200, image/png. Please use them as registry `listing.media`, with Source Control first for the card image:

1. https://raw.githubusercontent.com/weineel/paseo-gittree/b477d36d590c3df2abe12cdf1cf4a427c979d652/assets/source-control.png
2. https://raw.githubusercontent.com/weineel/paseo-gittree/b477d36d590c3df2abe12cdf1cf4a427c979d652/assets/history-graph.png

Image provenance and SHA-256 are in the artifact's `assets/README.md`. MIT LICENSE and third-party reference notices are included. The submitted Source remains C1; the later documentation commit above records its independently verified public installation.
