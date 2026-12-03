# Marketplace screenshots

These screenshots show the English GitTree interface in Paseo's built-in **Midnight** theme. A local Paseo 0.18.2 daemon loaded a clean copy of commit `4b91ea2a34ac1db68cf183435c7ba6091d781575`. The Atlas Studio sample workspace contains two Git repositories. Each PNG is a 2304 × 1296 crop of the rendered Web client at its original resolution.

| Listing order | Image | Visible features |
| --- | --- | --- |
| 1 · Card thumbnail | [Source Control](source-control.png) | Two selected repositories, a commit draft and a change tree alongside GitTree Diff in a second workspace pane. |
| 2 | [Full-file diff](full-file-diff.png) | A TypeScript change with syntax highlighting, unchanged context, old and new line numbers, and hunk actions. |
| 3 | [History graph](history-graph.png) | Branch lanes, three merges and release tags in an 18-commit history. |
| 4 | [Merge conflict](merge-conflict.png) | Both sides of a Git merge conflict in the editor, with separate save and resolution actions. |

For the next release, update the registry's `listing.media` array in the order above. Use `https://raw.githubusercontent.com/weineel/paseo-gittree/<release-commit>/assets/<filename>` with the public commit containing these PNGs. The [registry record](https://github.com/getpaseo/plugins/blob/main/plugins/weineel/paseo-gittree.json) pins its media independently of the plugin version.

## Capture checksums

The plugin source fingerprint at capture was `0c7a5f248d1ace01b217e55932f7fd374414984143a3f99dce09fe2aaf3d392c`. SHA-256 sums below are for the four PNGs. The [previous release's capture notes](https://github.com/weineel/paseo-gittree/blob/b477d36d590c3df2abe12cdf1cf4a427c979d652/assets/README.md) preserve its source and checksums.

```text
202cb62b9735433e5403be40a0cd25336f3e0e2cce52ee8b8073eeb739011636  source-control.png
af4241963a7b40e1305c8089beb13660b897aa01d87b11cf9642a030407bc4d2  full-file-diff.png
6afe2b13a10c1cba2826b622b4b5ae9445c6bee0c4037a8803414cd8839ae564  history-graph.png
5e4952cdf7fcc7cef894b8ec89a8ffe670245fc88d9801debe21e84b145dadb4  merge-conflict.png
```
