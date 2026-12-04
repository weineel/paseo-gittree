# Marketplace screenshots

These screenshots show the English GitTree interface in Paseo's built-in **Midnight** theme. An isolated Paseo 0.18.2 daemon loaded GitTree at commit `65243e6f1cae7e62854e2e4dabf8f248bfbacd63` and opened the Atlas Studio sample workspace with two local Git repositories. Each image is cropped to the real plugin area in the Web client at 2× pixel density.

| Listing order | Image | Size | Visible features |
| --- | --- | --- | --- |
| 1 · Card thumbnail | [Wide Source Control](source-control.png) | 2304 × 1296 | Two repositories, a commit draft, and a staged and unstaged change tree alongside GitTree Diff in a second pane. |
| 2 | [Narrow Source Control](source-control-narrow.png) | 860 × 1672 | Commit controls and the change tree stack above the collapsible Graph group in a 430 CSS-pixel-wide viewport. |
| 3 | [Wide full-file diff](full-file-diff.png) | 2304 × 1296 | A TypeScript file with syntax highlighting, unchanged context, paired line numbers, and hunk actions. |
| 4 | [History graph](history-graph.png) | 2304 × 1296 | Branch lanes and tags, with a merge commit expanded to show parent comparisons and its changed files. |

For the next release, update the registry's `listing.media` array in the order above. Use `https://raw.githubusercontent.com/weineel/paseo-gittree/<release-commit>/assets/<filename>` with the public commit containing these PNGs. The [registry record](https://github.com/getpaseo/plugins/blob/main/plugins/weineel/paseo-gittree.json) pins its media independently of the plugin version.

## Capture checksums

The plugin source fingerprint at capture was `1fb3c384a83e19de56d94b1aa10bb4160a263c374c01ede1aa6b2466475ceb7c`. The [v0.2.0 capture notes](https://github.com/weineel/paseo-gittree/blob/70426a04dfc6c28499dcc37095c652f5848cfa80/assets/README.md) preserve the source and checksums for the historical release.

```text
367203c102b073e43b66e984c2b83f2832508f1faf472f5e18a3b6e1c4c8f113  source-control.png
f5b86c8878dce29cb51c83df4437b24211990e46543482f2d8ccd1ff77b51b6e  source-control-narrow.png
044ee0e89c30ebb2967e488c07d93baff34aea8e0d9fc705fcca3742c227b759  full-file-diff.png
dd17e611261acc5431085b686131fe5857b0adf580ee217747aea6dbfc04f9f8  history-graph.png
```
