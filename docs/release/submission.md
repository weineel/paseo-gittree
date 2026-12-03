# Paseo GitTree 市场提交记录

本页保留 2026-12-02 的首次申请与恢复记录。首次审核已于当日合并，最新 v0.2.0 的公开制品、验证和更新申请见 [v0.2.0 发布记录](v0.2.0.md)。

状态：**已提交，等待审核**。官方issue [#4121](https://github.com/getpaseo/plugins/issues/4121)，精确发送正文见[market-submission-body.md](market-submission-body.md)。cde 候选已通过最终223项检查、真实Web全套、原生Desktop六项核心及独立自动恢复、无开发预热的干净安装。公开仓库和固定Source已交付，匿名获取与首次直接Git安装2/2通过。此文件不代表官方审核或上架。提交者使用已核实的 **weineel** GitHub 身份。

规则基准：[官方 REVIEW](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/REVIEW.md)、[官方表单](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml)、[本项目复核](../research/market-publication.md)。实际提交前再核对当时规则。

## 表单字段

- Title: `Paseo GitTree`
- Source: `https://github.com/weineel/paseo-gittree/tree/b477d36d590c3df2abe12cdf1cf4a427c979d652`
- Categories: **Git**，然后 **Workspaces**。按表单生成的 Markdown 正文提交，或直接使用官方网页表单。
- Source 是根目录 Git 插件，无 `pluginPath`，不走 npm 发布。

Source 已固定到上述公开40位提交，匿名获取、实际宿主管理checkout和47文件运行指纹已核对；不使用可移动main或本地archive。

官方 intake 同时接受带 `submission` 标签的 issue 和正文含 `### Source` 的 issue；后者由机器人补标签。无需作者拥有官方仓库的标签管理权限。[检测及补标签](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/scripts/submit.ts#L24)、[正文解析](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/scripts/lib/issue.ts)。CLI 提交应把最终正文写入文件，再使用 `gh issue create --repo getpaseo/plugins --title 'Paseo GitTree' --body-file <正文文件>`；不需要另行申请标签权限。分类必须保留勾选格式，不能只写逗号分隔的分类名：

```md
### Source
https://github.com/weineel/paseo-gittree/tree/b477d36d590c3df2abe12cdf1cf4a427c979d652

### Categories
- [x] Git
- [x] Workspaces

### Verification
见publication.md的C1安装、实际宿主验收与两张固定图片记录；最终issue正文另以英文填写。
```

这是表单结构说明；实际发送正文另存market-submission-body.md。提交前官方parseSubmissionIssue实际返回C1精确ref与git/workspaces两分类，且isSubmissionIssue=true。

## 可附的英文说明

下列说明用于补充表单；媒体链接与精确验收摘要填好后才可提交。

> Paseo GitTree provides tree-first source control for multiple repositories in a Paseo workspace. It discovers nested repositories, initialized submodules and in-scope worktrees, and includes the nearest containing repository. Staged and unstaged changes remain separate; repositories have independent commit drafts and Git operations. History graphs use pinned snapshots and read-only commit/file details.
>
> The plugin requires Paseo 0.18.2 or later and the daemon host's Git. It invokes local Git and SSH, preserves repository hooks/configuration and existing credential helpers, reads discovered repository files, and performs writes or remote operations in response to explicit user actions. Interactive authentication is scoped to the initiating job. It does not automatically fetch, stash, reset or force-push.
>
> English and Simplified Chinese overviews are shipped beside the manifest. Current verification and limitations are recorded in the linked repository. Physical-phone and remote-daemon acceptance are deferred at the user's request; the Windows daemon authentication bridge is unavailable. These environments are not claimed as accepted.
>
> Interface images: `https://raw.githubusercontent.com/weineel/paseo-gittree/b477d36d590c3df2abe12cdf1cf4a427c979d652/assets/source-control.png ; https://raw.githubusercontent.com/weineel/paseo-gittree/b477d36d590c3df2abe12cdf1cf4a427c979d652/assets/history-graph.png`.
>
> Exact artifact verification: `b477d36d590c3df2abe12cdf1cf4a427c979d652; docs/release/publication.md and docs/verification/evidence/phase-7/public-source-b477d36/README.md`.

精确验收摘要应填写最终候选对应的 Web/Desktop 结果；不要直接把旧候选的通过数字复制到新提交。若提交时某环境仍缺失，保留相应限制。审核者的静态审核与 review platforms 字段不能代替项目自身的真实设备验收。

媒体可由审核 PR 的 registry record `listing.media` 提供作者准备的、固定提交的 HTTPS 真实截图 URL；不要求为此修改 `paseo-plugin.json`。4076 固定规则的 [REVIEW](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/REVIEW.md#images-and-media)要求先用制品元数据，再应用 listing override；[metadata.ts](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/scripts/lib/metadata.ts#L105)明确优先 `record.listing?.media`，并由 [record.ts](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/scripts/lib/record.ts#L388)解析。选图与已验证界面一致，URL固定到公开C1；两张图片已HEAD验证HTTP 200、image/png，首张为卡片图，见[交付记录](publication.md)。已验收的cde runtime/manifest保持不变，C1公开Source和干净安装亦有独立证据。

## 交付前须填入的证据

| 证据 | 当前值 |
| --- | --- |
| 公开仓库 | `https://github.com/weineel/paseo-gittree` 已确认为PUBLIC；C1源码已推送，匿名获取及直接Git安装2/2通过 |
| Source SHA | 公开根提交 b477d36d590c3df2abe12cdf1cf4a427c979d652；旧开发历史仅本地archive，未推送 |
| 候选 runtime/source fingerprint | 当前 47 文件 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`；C1匿名checkout与宿主管理checkout前后均匹配该指纹，见publication.md |
| 双语 README / OVERVIEW | 已随C1公开；README后续文档提交记录实际C1安装证据与精确安装命令 |
| 真实 UI 媒体 | 已目视选定 `assets/source-control.png`（干净安装的两仓库树与diff同屏，首图）和 `assets/history-graph.png`（真实合并历史图）；原图复制、无合成或私人数据，来源和hash见assets/README.md。固定C1 HTTPS地址已HEAD验证200/image/png，可供listing.media |
| 公共媒体可达性 | 两张C1固定HTTPS图片均HTTP 200、image/png，见publication.md |
| 隔离 fixed-source 安装 | C1匿名获取及全新home首次直接Git安装2/2通过，15.7s；无node_modules/祖先开发依赖/开发插件预热，源码一致且daemon已停止 |
| 自动化/真实宿主结果 | cde[冻结检查](../verification/evidence/phase-6/final-check-cde18b52/README.md)223/223/typecheck/build通过；[Web全套](../verification/evidence/phase-6-ui/final-local-suite-cde18b52/README.md)9本地通过/1远程跳过/0失败；[Native](../verification/desktop-source-control-cde.md)6核心及独立自动恢复通过；干净目录首次直接安装2/2通过，前后指纹一致、测试daemon均已停止。公开C1来源2/2通过；真机/远程及Native窗口尺寸/双主题切换未验 |
| Privacy / license | 静态复核已准备；最终公开树与干净历史再次核查，NOTICE 随候选提交 |
| Issue / review PR / approved artifact | [#4121](https://github.com/getpaseo/plugins/issues/4121)已提交 / [#4122](https://github.com/getpaseo/plugins/pull/4122)审核中 / 未通过 |
| 实际市场页 / fresh install / update | 尚无证据 |

公开 commit 产生后，再从隔离目录读取该精确树，核对 manifest、全部本地及外部 import（包括 type-only）、锁、媒体、许可及双语资料；确认无个人路径、真实目标默认值、私有 home、凭据或旧 archive ref。实际安装使用无 node_modules 的干净副本，不能仅依赖 AST 或开发目录构建。只读核对身份和权限后，由主流程按原 Goal 授权执行公开仓库与官方表单提交；本记录对应已授权发出的官方审核申请，不表示审核通过。

审核后仍须记录 issue/PR 链接、精确 approved artifact 和市场实际可见链接，在新的隔离 daemon home 从**官方市场**安装并验证。直接 Git 安装只验证源码交付，不算市场安装。Git 来源更新须另有通过审核的新 pin，验证更新前后结果；仅提交、合并或本地 reload 都不能代替这些条件。

## 机器人回执

官方机器人于2026-12-02T14:40:49Z回复已建立[审核PR #4122](https://github.com/getpaseo/plugins/pull/4122)。已核对其固定head `3489eb43e123856135aae3464a6864ce9e102099` 的申请JSON：作者weineel、ref为C1、分类git/workspaces。当前OPEN、无审核批准或合并，不等于实际上架；后续从[market-status.json](market-status.json)恢复检查。
