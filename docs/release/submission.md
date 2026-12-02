# Paseo GitTree 市场提交草稿

状态：**尚未提交**。cde 候选已通过最终223项检查、真实Web全套、原生Desktop六项核心及独立自动恢复、无开发预热的干净安装。公开仓库已创建，固定Source首次推送与公开获取验收仍待执行。此文件不代表官方审核或上架。提交者使用已核实的 **weineel** GitHub 身份。

规则基准：[官方 REVIEW](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/REVIEW.md)、[官方表单](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml)、[本项目复核](../research/market-publication.md)。实际提交前再核对当时规则。

## 表单字段

- Title: `Paseo GitTree`
- Source: `https://github.com/weineel/paseo-gittree/tree/<FINAL_PUBLIC_40_HEX_COMMIT>`
- Categories: **Git**，然后 **Workspaces**。按表单生成的 Markdown 正文提交，或直接使用官方网页表单。
- Source 是根目录 Git 插件，无 `pluginPath`，不走 npm 发布。

Source 占位符必须替换为**公开可获取且已完成对应检查的精确 40 位提交**。不要填本地开发 HEAD、可移动 main/tag、私有 archive ref 或未验证的未来 SHA。仓库已创建，当前尚无公开源码 pin。

官方 intake 同时接受带 `submission` 标签的 issue 和正文含 `### Source` 的 issue；后者由机器人补标签。无需作者拥有官方仓库的标签管理权限。[检测及补标签](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/scripts/submit.ts#L24)、[正文解析](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/scripts/lib/issue.ts)。CLI 提交应把最终正文写入文件，再使用 `gh issue create --repo getpaseo/plugins --title 'Paseo GitTree' --body-file <正文文件>`；不需要另行申请标签权限。分类必须保留勾选格式，不能只写逗号分隔的分类名：

```md
### Source
https://github.com/weineel/paseo-gittree/tree/<FINAL_PUBLIC_40_HEX_COMMIT>

### Categories
- [x] Git
- [x] Workspaces

### Verification
<FINAL_SOURCE_VERIFICATION_AND_MEDIA_LINKS>
```

这是待填模板，尚未发出。提交前使用可信 registry 的 `parseSubmissionIssue` 检查最终正文，确认只包含预期的公开 Source 与两个分类。

## 可附的英文说明

下列说明用于补充表单；媒体链接与精确验收摘要填好后才可提交。

> Paseo GitTree provides tree-first source control for multiple repositories in a Paseo workspace. It discovers nested repositories, initialized submodules and in-scope worktrees, and includes the nearest containing repository. Staged and unstaged changes remain separate; repositories have independent commit drafts and Git operations. History graphs use pinned snapshots and read-only commit/file details.
>
> The plugin requires Paseo 0.18.2 or later and the daemon host's Git. It invokes local Git and SSH, preserves repository hooks/configuration and existing credential helpers, reads discovered repository files, and performs writes or remote operations in response to explicit user actions. Interactive authentication is scoped to the initiating job. It does not automatically fetch, stash, reset or force-push.
>
> English and Simplified Chinese overviews are shipped beside the manifest. Current verification and limitations are recorded in the linked repository. Physical-phone and remote-daemon acceptance are deferred at the user's request; the Windows daemon authentication bridge is unavailable. These environments are not claimed as accepted.
>
> Interface images: `<FINAL_PUBLIC_HTTPS_IMAGE_URLS>`.
>
> Exact artifact verification: `<FINAL_SOURCE_SHA_AND_LINK_TO_MATCHING_ACCEPTANCE_RECORD>`.

精确验收摘要应填写最终候选对应的 Web/Desktop 结果；不要直接把旧候选的通过数字复制到新提交。若提交时某环境仍缺失，保留相应限制。审核者的静态审核与 review platforms 字段不能代替项目自身的真实设备验收。

媒体可由审核 PR 的 registry record `listing.media` 提供作者准备的、固定提交的 HTTPS 真实截图 URL；不要求为此修改 `paseo-plugin.json`。4076 固定规则的 [REVIEW](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/REVIEW.md#images-and-media)要求先用制品元数据，再应用 listing override；[metadata.ts](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/scripts/lib/metadata.ts#L105)明确优先 `record.listing?.media`，并由 [record.ts](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/scripts/lib/record.ts#L388)解析。选图须与实际已验证界面一致，URL 应固定到作者公开媒体提交，不用可移动 main；至少一张真实界面图，首张作为卡片图。HTTP 200/正确 content type 的公共可达性仍待公开后验证。这样可以保持已验收的 cde runtime/manifest 不变，但不会免除最终公开 Source pin 与干净安装验收。

## 交付前须填入的证据

| 证据 | 当前值 |
| --- | --- |
| 公开仓库 | `https://github.com/weineel/paseo-gittree` 已通过 gh 创建为 public；源码尚待首次推送和匿名获取验收 |
| Source SHA | 待最终公开 root 快照；旧开发历史仅本地 archive，不推送 |
| 候选 runtime/source fingerprint | 当前 47 文件 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`；最终公开 Source 与该指纹的映射仍待记录，不能借用阶段 5 或中间 UI 值 |
| 双语 README / OVERVIEW | 当前工作树已准备；公开 pin 后复核可获取与内容一致 |
| 真实 UI 媒体 | 已目视选定 `assets/source-control.png`（干净安装的两仓库树与diff同屏，首图）和 `assets/history-graph.png`（真实合并历史图）；原图复制、无合成或私人数据，来源和hash见assets/README.md。待公开pin形成HTTPS地址供listing.media |
| 公共媒体可达性 | 待固定 pin/HTTPS URL；HTTP 200、正确 image/video content type |
| 隔离 fixed-source 安装 | 待公开 commit 获取，在无 node_modules 的干净副本与私有测试 home 安装验证；不能复用开发仓库依赖掩盖缺失模块 |
| 自动化/真实宿主结果 | cde[冻结检查](../verification/evidence/phase-6/final-check-cde18b52/README.md)223/223/typecheck/build通过；[Web全套](../verification/evidence/phase-6-ui/final-local-suite-cde18b52/README.md)9本地通过/1远程跳过/0失败；[Native](../verification/desktop-source-control-cde.md)6核心及独立自动恢复通过；干净目录首次直接安装2/2通过，前后指纹一致、测试daemon均已停止。公开Git来源尚待；真机/远程及Native窗口尺寸/双主题切换未验 |
| Privacy / license | 静态复核已准备；最终公开树与干净历史再次核查，NOTICE 随候选提交 |
| Issue / review PR / approved artifact | 未提交 / 无 / 未通过 |
| 实际市场页 / fresh install / update | 尚无证据 |

公开 commit 产生后，再从隔离目录读取该精确树，核对 manifest、全部本地及外部 import（包括 type-only）、锁、媒体、许可及双语资料；确认无个人路径、真实目标默认值、私有 home、凭据或旧 archive ref。实际安装使用无 node_modules 的干净副本，不能仅依赖 AST 或开发目录构建。只读核对身份和权限后，由主流程按原 Goal 授权执行公开仓库与官方表单提交；本草稿没有发出任何外部消息。

审核后仍须记录 issue/PR 链接、精确 approved artifact 和市场实际可见链接，在新的隔离 daemon home 从**官方市场**安装并验证。直接 Git 安装只验证源码交付，不算市场安装。Git 来源更新须另有通过审核的新 pin，验证更新前后结果；仅提交、合并或本地 reload 都不能代替这些条件。
