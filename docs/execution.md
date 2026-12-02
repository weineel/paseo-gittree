# 执行与验收记录

依据：[GOAL.md](../GOAL.md)、[需求](requirements.md)、[术语](../GLOSSARY.md)。开始日期：2026-12-02。当前Goal为blocked（外部审核与用户暂缓验收），未完成；全部完成条件满足后才移除GOAL.md。

## 当前阶段

| 阶段 | 状态 | 证据与剩余项 |
| --- | --- | --- |
| 1 固定基准和宿主能力 | 最低阶段验收通过 | 固定源码/许可研究完成；真实0.18.2 Web和隔离Desktop非Git/Explorer面板通过，手动分栏通过；完整多端仍属阶段6 |
| 2 骨架与 Git 执行 | 通过 | 双入口/RPC/偏好/en及zh-CN实现；typecheck、13项真实Git测试、构建通过；真实宿主安装/重载/移除/重装/普通与非Git workspace通过 |
| 3 仓库发现与刷新 | 通过 | typecheck+55项整合检查+构建通过，后补scan第7项单独通过；真实0.18.2自动新增repo/外部变更/排除/重载/重连通过，见verification |
| 4 变更树、diff 和暂存 | 通过 | 121项检查/类型/构建通过；真实Paseo0.18.2两项UI测试、12步全流程及33秒慢Git job通过；4项P2已修复，证据已入库 |
| 5 Git 工作流和认证 | 通过 | 完整190项检查/typecheck/build通过；冻结真实Paseo0.18.2 Web 5/5测试、33步骤通过，源码指纹一致，fixture daemon已停止；详见工作流认证记录 |
| 6 历史图及多端验收 | 本地Web、Native核心及干净制品通过；多端仍有未验项 | cde最终223/223、typecheck及双端构建通过，47文件前后指纹一致；Web原全套9本地通过/1远程跳过/0失败，6.0分钟；Native六项核心及独立自动恢复通过；干净制品2/2通过，16.6秒。原生窗口尺寸/主题切换未验，手机及远程上传暂缓；旧候选失败记录保留 |
| 7 公开交付及市场 | 公开源码及固定Git安装已交付，待市场流程 | C1 b477d36已推送PUBLIC仓库；匿名获取及全新home直接Git安装2/2通过，15.7秒。双语资料和两张固定HTTPS真实图齐备；已提交官方[#4121](https://github.com/getpaseo/plugins/issues/4121)，审核、实际上架及市场安装更新仍待，见[交付记录](release/publication.md) |

## 阶段 1 原始观察

- `paseo --version`：0.18.2。symlink 指向 `/Applications/Paseo.app/Contents/Resources/bin/paseo`。
- `/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' /Applications/Paseo.app/Contents/Info.plist`：0.18.2。
- `paseo daemon status --json`（联网提权环境）：`daemonVersion=0.18.2`，`desktopManaged=true`，`connectedDaemon=reachable`。
- 沙盒中的 daemon status 报 `uv_uptime EPERM`；此结果是执行环境限制，不能推断 daemon 未运行。同样，沙盒 gh 认证结果不代表 keyring 认证状态。
- `paseo plugin init /tmp/gittree-host-probe --id gittree-host-probe --json` 成功；生成器锁定 SDK 0.18.2。
- 固定源码研究分别记录于 `docs/research/`，宿主运行证据将记录于 `docs/verification/`。所有临时破坏性 Git 场景仅在隔离目录进行。

## 未验收项目与恢复

- 真实手机：用户表示有 Android／鸿蒙手机，随后明确“先不验收了”；本次暂停该项设备安排，继续其他工作。尚无实体设备证据，模拟视口不计通过，GOAL全部完成条件未改变。
- 本地受控 HTTPS、SSH、credential helper 与真实Web交互认证已通过专项；远程 Linux daemon 已在私有临时环境准备，远程插件核心流程及认证仍待验收，见[工作流认证](verification/git-workflows-and-auth.md)与[远程环境](verification/remote-environment.md)。
- 官方市场：已[提交#4121](https://github.com/getpaseo/plugins/issues/4121)，等待审核。必须区分材料完成、审核中、审核通过、市场可见、全新安装及更新验证。
- 当前未出现重复三轮的不可恢复阻塞，不将 Goal 标记 blocked 或 complete。

## 继续执行入口

阶段1至5已经通过各自功能验收；用户指出旧UI偏离VSCode后，阶段6按[布局合同](design/source-control-layout.md)纠正信息层级。47文件运行指纹、命令结果和真实宿主结果逐候选保留，详细 ledger 见[历史与布局](verification/history-and-layout.md)：

| 候选/检查 | 保留的实际状态 |
| --- | --- |
| `60c9d407…` | 旧222/222检查与Desktop证据；Desktop使用已有依赖环境、断连后显式刷新，不称自动恢复或干净公开制品安装通过 |
| `c6ec8a4a…` | Desktop干净47文件安装及5项核心流程通过；认证未执行，真实重启后的自动恢复失败；旧失败不改为新候选通过 |
| `794e7727…` | [旧真实Web原全套](verification/evidence/phase-6-ui/final-local-suite/README.md)8本地通过、1远程跳过、0失败，6.2分钟，指纹一致、daemon stopped；恢复补丁前基线 |
| `npm run check` 223项 | HEAD intent guard真实回归后223/223、零跳过，76.581秒，typecheck/build通过；无运行前后hash，不声称最终候选冻结，也不据此覆盖后续恢复改动 |
| cde最终 `npm run check` | [冻结检查](verification/evidence/phase-6/final-check-cde18b52/README.md)223/223、0失败/跳过/取消，65.493秒，typecheck与双端构建成功；47文件前后均为cde完整指纹。记录器前缀解析错误已从同份原始日志修正，npm本身退出0，无重跑 |
| `cde18b52…` | 当前恢复候选完整指纹 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`；恢复单项23.3秒及[4项smoke](verification/evidence/phase-6-ui/recovery-smoke-cde18b52/README.md)通过；[最终原全套](verification/evidence/phase-6-ui/final-local-suite-cde18b52/README.md)9本地通过/1远程跳过/0失败，6.0分钟，源码前后一致、daemon stopped，真实双重启未自动重发写操作；首次原全套8/1/1失败保留 |

cde 首次失败为 stash.save 真正收到 Git failed，工作文件保留、stash为空。[受控20次对照](verification/evidence/phase-6-ui/recovery-failed-stash-cde18b52/observer-lock-experiment.json)中，4个默认 status 观察器并发时失败10/20，禁其可选写锁后失败0/20；原失败具体持锁进程未捕获。仅测试观察器增加 `GIT_OPTIONAL_LOCKS=0`，重启daemon不继承该观察器选项，runtime及原全套条件不变，没有放宽单动作15秒断言。新隔离宿主 `/private/tmp/paseo-gittree-ui-JjrGTl` 的[最终复验](verification/evidence/phase-6-ui/final-local-suite-cde18b52/manifest.json)9本地通过、1远程跳过、0失败，42个具名步骤及3个独立用例完成；真实慢Git任务35.340秒，双重启PID98863→9848→19666，两次恢复自动写请求均为0。源码前后均为cde指纹，daemon stopped；12份结构化记录和9张逐张检查后的插件截图已入库。

当前 cde 的[原生 Desktop 记录](verification/desktop-source-control-cde.md)证明干净47文件安装、六项核心流程及独立真实daemon自动恢复通过；旧60c9/c6的结果与失败仍按各自候选保留。原生窗口wide→narrow→wide尺寸切换及宿主浅/深主题切换未验，真实分栏变窄不能代替窗口变化。[干净制品复验](verification/evidence/phase-6/clean-package-cde/README.md)首次直接安装candidate、未预热开发插件，两项真实用例2/2通过、0跳过，16.6秒，Source Control十二步完成，cde三处指纹一致且daemon已停止；首次截图gate错误与tests-only修正另留记录。

公开固定C1提交已通过匿名获取和实际Git安装；仍需官方审核、实际上架及市场安装更新。原生窗口/主题保留已披露的窄边界，Web浅深主题已另行补验。实体手机和远程源码上传均已按用户指示暂缓，不重复要求；它们仍属GOAL未完成条件，Goal保持active，GOAL.md不移除。

- 主验证隔离daemon home `/tmp/gittree-host-home`，Web `http://127.0.0.1:6793`；使用前先 `paseo daemon status --home /tmp/gittree-host-home --json` 核验，不复用旧PID操作。原用户daemon未变更。
- 主agent-browser session `gittree-7cb7444a171c`；独立Desktop session `gittree-desktop-7cb7444a171c` / CDP9394 / userData `/tmp/gittree-desktop-data`。如实例已退出，按host-probe文档恢复，不能接管原app。
- 自动化host harness每次自建并清理独立daemon，执行 `npm run test:ui`，不会操作上述手工probe或原用户daemon。
- `npm run check` 含原生文件事件与真实process probe，macOS需正常系统权限；不能用沙盒事件不达代替实现失败或跳过验收。
- 公开仓库 [weineel/paseo-gittree](https://github.com/weineel/paseo-gittree) 已交付C1并验证固定Git安装；市场已[提交审核](https://github.com/getpaseo/plugins/issues/4121)，尚未上架。GitHub API已核验weineel（公开ID13328625）。公开根提交使用noreply身份，旧开发历史仅保留本地archive。精确Source及交付证据见[发布记录](release/publication.md)。
- GOAL保持active；不得在设备/认证/审核未验收时移除GOAL.md或标记complete。

## 公开固定提交交付

[公开交付记录](release/publication.md)：C1 `b477d36d590c3df2abe12cdf1cf4a427c979d652` 已推送PUBLIC仓库，独立根提交不含旧开发父历史。匿名checkout与实际Paseo直接Git安装均为精确C1，47文件前后均为cde，2/2核心UI通过（15.7秒）、daemon stopped。两张固定截图HEAD均200/image/png。官方市场已[提交#4121](https://github.com/getpaseo/plugins/issues/4121)，审核及市场安装更新未完成；本段更新此前的发布准备状态，历史检查记录保留。

官方机器人已建立[审核PR #4122](https://github.com/getpaseo/plugins/pull/4122)，其申请JSON正确固定C1；当前OPEN、无reviews/批准/合并，尚无市场安装或更新。详见[发布状态](release/publication.md)和[结构化状态](release/market-status.json)。

Web浅/深主题基础验收已完成：实际Appearance Light/Dark radio切换后，SCM、真实5行diff及1提交Graph均可见，文字/背景取色正确，alerts为空；专用浏览器已关闭、daemon stopped。见[主题证据](verification/evidence/phase-7/web-theme-cde/README.md)，不扩大为Native双主题、全历史重跑或实体设备通过。

当前可自主推进的实现、检查、公开交付及官方intake已完成。剩余依赖是官方PR审核/实际市场条目与安装更新，以及用户明确恢复手机和远程验收。此次是本地可行工作完成后的首次外部阻塞检查；Goal继续active、未标complete，GOAL.md保留。后续有新审核反馈时处理并验证对应制品，无反馈时不重复跑已通过检查或擅自恢复暂缓上传。

## 第一次自动继续后的完成条件复核

[逐阶段完成条件审计](release/completion-audit.md)确认：没有手机/远程暂停和官方市场依赖之外的明确必需实现或验收遗漏。15:00 UTC复核PR仍OPEN、无reviews/批准/合并，registry仍404。仅修正旧台账残留，本轮按无进展计，连续同一外部阻塞记录为2；未达到blocked阈值，Goal仍active，GOAL.md保留。

## 第三轮同一阻塞：Goal已标记blocked

2026-12-02T15:06:41.162Z复核：官方审核PR #4122仍OPEN、无reviews/批准/合并或check结果，官方registry仍404。手机与远程暂停未收到恢复授权。逐阶段审计没有发现额外独立必做项；不以重复测试或重复申请制造进展。同一条件连续三轮，Goal工具于2026-12-02T15:07:22.000Z实际返回`blocked`，不是complete或用户暂停整个Goal。GOAL.md保留。恢复入口是现有官方PR反馈/上架制品，以及用户明确恢复手机与远程验收；恢复后的阻塞审计重新计数。
