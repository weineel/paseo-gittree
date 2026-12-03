# 公开交付与市场状态

2026-12-03 后续状态已记录在 [v0.2.0 发布记录](v0.2.0.md)。首次市场审核 PR #4122 已合并，v0.2.0 的 GitHub Release 已发布并提交市场更新申请 #4265。以下保留 2026-12-02 的首次交付快照。

2026-12-02。公开源码已交付，官方市场已[提交申请#4121](https://github.com/getpaseo/plugins/issues/4121)，尚未审核通过或上架。Goal 未完成，GOAL.md 保留。手机验收和远程源码上传继续按用户指示暂缓。

## 精确公开制品

- 仓库：[weineel/paseo-gittree](https://github.com/weineel/paseo-gittree)，GitHub 已确认 `PUBLIC`、默认分支 `main`，发布身份 `weineel`（ID `13328625`）。
- 已提交审核的 Source：[b477d36d590c3df2abe12cdf1cf4a427c979d652](https://github.com/weineel/paseo-gittree/tree/b477d36d590c3df2abe12cdf1cf4a427c979d652)。该提交为独立根提交，tree 为 `a3957c1839116e9cf9ffdea35d93be51bb036426`。
- 47 文件运行指纹：`cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`。manifest、锁文件、双入口与 client/server/shared 对应全部本地验收及公开来源安装。
- 原开发历史已保留在本地 `archive/development-2026-12-02`；仅推送 public `main`，没有推送该 archive。公开提交使用 GitHub noreply 身份。

## 已完成的验证

| 验证 | 实际结果 |
| --- | --- |
| 最终类型、测试、构建 | [223/223通过、无跳过，双端构建成功](../verification/evidence/phase-6/final-check-cde18b52/README.md)，47文件前后指纹一致 |
| 真实 Web 全套 | [9本地通过、1远程跳过、0失败](../verification/evidence/phase-6-ui/final-local-suite-cde18b52/README.md)，含真实认证、冲突、历史、双重启恢复和35秒Git任务 |
| 原生 Desktop | [6核心及独立真实自动恢复通过](../verification/desktop-source-control-cde.md)，实际Paseo0.18.2 Electron；原生窗口尺寸和双主题切换未验 |
| 干净目录安装 | [首次直接安装2/2通过](../verification/evidence/phase-6/clean-package-cde/README.md)，无node_modules、祖先开发依赖或开发插件预热 |
| 公开固定 Git 来源 | [匿名获取和实际Git安装2/2通过](../verification/evidence/phase-7/public-source-b477d36/README.md)，独立空HOME、禁credential helper/askpass，fetch与宿主管理checkout均为精确C1和cde指纹，测试daemon已停止 |
| 资料与隐私 | 双语README/OVERVIEW、MIT/NOTICE、同步锁和运行依赖闭包已检查；公开前256文件、215文本、4,657,028字节扫描无个人home、暂缓远程目标或高置信凭据模式命中，真实图片另经目视检查。模式扫描不等于完整安全审核 |

两张拟用于 `listing.media` 的固定图片地址已用 HEAD 验证 HTTP 200、`image/png`：

1. [Source Control与inline diff（首图）](https://raw.githubusercontent.com/weineel/paseo-gittree/b477d36d590c3df2abe12cdf1cf4a427c979d652/assets/source-control.png)
2. [提交图](https://raw.githubusercontent.com/weineel/paseo-gittree/b477d36d590c3df2abe12cdf1cf4a427c979d652/assets/history-graph.png)

图片为原始插件区域截图，无合成或修图；来源和SHA-256见[素材说明](../../assets/README.md)。官方规则允许审核PR的 `listing.media` override，因此不为市场展示修改已冻结的manifest。

## 市场与恢复

正式提交前再次核对官方规则HEAD为 `4076a0904a756436adf6675594ecea56f144995f`；与先前固定规则的相关文件差异为空。提交正文使用官方 `### Source` 与勾选分类格式，由机器人补 `submission` 标签并创建审核PR，见[提交记录](submission.md)。

已提交官方issue [#4121](https://github.com/getpaseo/plugins/issues/4121)；精确发送正文保存在[market-submission-body.md](market-submission-body.md)，已由官方parseSubmissionIssue确认Source为C1、分类为git/workspaces。机器人已生成审核PR [#4122](https://github.com/getpaseo/plugins/pull/4122)；已读取[其固定head的submissions/4121.json](https://github.com/getpaseo/plugins/blob/3489eb43e123856135aae3464a6864ce9e102099/submissions/4121.json)，作者weineel、C1 ref和git/workspaces分类均正确。PR为OPEN、无reviews、无批准或合并；当前查询没有check结果。精确状态见[market-status.json](market-status.json)。尚无approved artifact、实际上架、市场全新安装或更新证据。后续文档提交可以记录结果，但审核Source始终明确填写上述C1，不以可移动main代替。按反馈改变运行制品时，另固定新pin并验证受影响行为。

直接Git安装已验证，不能记为市场安装。审核通过后仍需核对官方registry的精确artifact，在新的隔离home从市场安装并跑核心操作；市场更新需要另一个通过审核的pin。用户暂缓的真实手机与远程daemon/认证仍须恢复验收，不能由本地、模拟视口或提交审核替代。

2026-12-02T14:43:25Z实际请求官方 `https://plugins.paseo.sh/plugins/weineel/paseo-gittree.json` 返回404/application/json；当前尚无市场条目，不进行假设性的市场安装或更新。恢复执行时先读取现有issue/PR的反馈与审批/合并状态，再重新核对该registry endpoint及精确pin；如需要修改制品，另固定和验证新commit，按当时官方流程更新申请。不要重复创建同一申请或把direct Git来源记为市场来源。

## Web主题补验与当前待办

[真实Appearance浅/深主题基础检查](../verification/evidence/phase-7/web-theme-cde/README.md)通过，C1/cde运行源码未改；SCM、5行diff及1提交Graph实际可见，专用浏览器与daemon已关闭。此项不代表原生Desktop双主题验收。

14:56 UTC收尾复核：审核PR仍OPEN，无reviews/批准/合并或check结果，官方registry仍404。当前尚不能进行真实市场全新安装或更新；手机与远程验收仍按用户指示暂缓。完成条件未满足，Goal未完成，GOAL.md保留。

## 当前Goal状态：blocked

第三轮同一外部阻塞于2026-12-02T15:06:41.162Z复核仍成立，Goal工具于2026-12-02T15:07:22.000Z实际返回blocked。审核PR仍OPEN且无批准，registry404；手机与远程仍按用户暂缓。未改审核Source C1、未完成市场安装更新，GOAL.md保留。已有实现与交付证据均保留；待官方状态变化或用户恢复验收安排后继续。
