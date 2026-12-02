# Actual interface images

These unmodified plugin-container captures show Paseo GitTree running in the actual Paseo 0.18.2 Web client with isolated test repositories. They were visually inspected for private account labels and repository data before release selection. No UI was synthesized or composited.

- `source-control.png`: two repositories, staged/unstaged tree and inline working-tree diff; direct clean-directory installation without node_modules or a prewarmed development plugin.
- `history-graph.png`: real merge history and local branch references from the final cde Web regression. Its original QA evidence is retained separately.

Both captures use runtime fingerprint `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`. They demonstrate the visible interface, not physical-phone, remote-daemon or marketplace acceptance. The Source Control image is the proposed first listing image. The reviewer can set pinned HTTPS URLs in registry listing.media without changing the plugin manifest.

SHA-256:

2fa4d9bf3b40ae0ceae72a1088ab307bdaad0cb35e581e304eddf2b7a6d48a6b  source-control.png
b4488950fc9473bae110e110afcc6551acd306851e17287b436c15503ffd1208  history-graph.png
