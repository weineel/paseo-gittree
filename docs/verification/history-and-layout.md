# 历史图与 Source Control 布局验收

2026-12-02，阶段 6。产品布局依据 [Source Control 布局](../design/source-control-layout.md)，历史合同依据[固定快照设计](../design/history-graph.md)。用户指出旧布局偏离 VS Code 后，已将变更树作为主体，低频操作移入分类菜单；阶段 5 的旧截图仅保留功能证据。

## 候选与检查记录

以下是不同候选的独立证据，不能把旧记录改名为新候选，也不能把多次局部通过拼成当前全套通过。运行指纹包含 manifest、package/lock、双入口及 client/server/shared 共 47 个文件；文档和测试变化不改变该指纹。公开C1已完成制品核对与固定来源安装，当前官方审核状态见[发布记录](../release/publication.md)；尚无实际上架证据。

| 候选 | 实际结果与边界 |
| --- | --- |
| `60c9d407f102af4a2e220ea42b3c4690298b1612c0b26f3d44c7f3e8f78aa104` | 旧阶段 6 基线，保留 222 项检查与[原生 Desktop 记录](desktop-source-control.md)。Desktop 主流程 6 项及 HTTPS owner 认证通过，真实 daemon 重启后使用了显式刷新；不能称为自动恢复。旧候选依赖环境链接了既有 node_modules，不构成干净 Git 制品安装验收。 |
| `c6ec8a4afb1ccb4858898c48e0df5a31a40790fc28b32d01a303fc62b27b06d0` | [Desktop 差异记录](evidence/phase-6/desktop-c6/acceptance-summary.json)：47 文件干净副本、无 node_modules 或祖先开发依赖，真实 0.18.2 安装 running；5 项核心流程通过，amend 后分支指向新 HEAD。认证未执行（独立 harness 默认 5 秒就绪断言未满足，不能当产品 SLA）；真实重启后自动恢复失败，45 秒内未显示离线新增 marker。指纹前后一致，独立 App/daemon 已停止。不能用后来 Web 恢复结果改写本次失败。 |
| `794e77279b041b813cf428f3f8297e76eecbbabaf725818c2c7730ed07cf360f` | [旧本地全套](evidence/phase-6-ui/final-local-suite/README.md)：8 个本地用例通过、1 个远程用例跳过、0 失败，6.2 分钟；[指纹前后一致](evidence/phase-6-ui/final-local-suite/source-verification.json)，daemon stopped。这是恢复补丁前的通过基线，不扩大为 cde 恢复候选、实体手机或远程验收。 |
| `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00` | 当前恢复候选：恢复单项据执行报告 23.3 秒通过；随后[4 项 smoke](evidence/phase-6-ui/recovery-smoke-cde18b52/README.md)通过、0 失败。保持相同 runtime 和原全套条件的[最终复验](evidence/phase-6-ui/final-local-suite-cde18b52/README.md)**9 本地通过、1 远程跳过、0 失败，6.0 分钟**，源码前后一致、daemon stopped。原全套首次[8/1/1 失败](evidence/phase-6-ui/recovery-failed-stash-cde18b52/README.md)及观察器修正证据另留。 |

检查环境为 macOS 15.7.9 / arm64、Node 24.22.1、Apple Git 2.39.5、OpenSSH 9.9p2；Paseo daemon、客户端及 SDK 均为 0.18.2。旧基线在正常系统权限下执行 `npm run check`：**222/222 通过、零跳过**（72.466 秒），类型检查及双端构建通过；当时 bundle 为 client 175.4 KiB、server 210.6 KiB，宿主模块外置。

后来真实 UI 暴露 amend 后旧 catalog 仍可创建旧起点分支，已增加 UI readiness 与可选 `expectedHead` intent guard。真实 amend/commit 专项通过，随后 `npm run check` **223/223 通过、零跳过**（76.581 秒），类型检查及双端构建 exit 0；`workspace.ts` 类型 import 换界后另有 fresh 全仓 typecheck 通过。该次完整检查**没有采集运行前后指纹**，不能据此宣称当前最终候选冻结通过，也不能当作后来 scan/jobWatch 恢复改动的完整验收。此前 222 项通过与后续真实 UI 发现均保留，不相互抵销。

首次整合检查为 221/222：既有并发 diff 测试错误地要求数组中的第一项必定先进入写队列。实际仍只有一项成功，另一项为 `STALE_PREVIEW`，index 精确等于成功项，没有混入另一项。真实路径/index 的异步预解析不保证调用顺序。窄循环 12 次复现 2 次该断言错误；修正测试为根据实际 fulfilled 请求核对 index，并额外核验 worktree 不变，随后 12/12 及完整 222/222 通过。没有为迎合测试修改写锁或放宽过期校验，也没有保留临时诊断代码。

当前 cde 候选随后完成了[最终冻结检查](evidence/phase-6/final-check-cde18b52/README.md)：`npm run check` 退出 0，223/223 测试、类型检查和双端构建成功，0 失败/跳过/取消，测试耗时 65.493 秒；47 文件前后均为完整 cde 指纹。外层记录器最初未识别 Node spec reporter 的 `ℹ` 前缀，计数提取错误已根据同份原始日志纠正并记录，没有重跑或修改运行文件。此前不带前后 hash 的结果仍作为独立旧记录保留。

## 历史服务与图模型

`tests/history.test.ts` **23/23**、图轨道 **9/9** 真实 Git 专项通过。独立 10,000 提交 fixture 首屏约 125 ms，100 页完整加载约 12.255 秒，OID 集合与独立 `git rev-list` 对照一致；这是该受控环境的观察，不是所有仓库的性能保证。

- 固定 refs/tips 的分页、重复 next、缓存页前后语义核验、SHA-1/SHA-256、普通及 octopus 合并、倒置日期、独立根、浅仓库/deepen、replace/graft/GC、游标 TTL/容量和 scope 撤销均已验证。
- `cat-file` 按声明字节长度分帧，正文中的 NUL/伪记录不注入新提交；原始非法 UTF-8 tree 路径通过 server token 读取，不用替代字符串定位。非 UTF-8 refname 明确拒绝。控制字符在 UI 中可见转义，普通仓库内容只用 Text，不执行 HTML/Markdown。
- 历史文件只读，支持按真实父提交比较、root、rename、mode、symlink/gitlink、binary/large/unavailable。单对象、单侧 blob 和 patch 有 1 MiB 上限；文件列表分页和不完整枚举明确说明。
- 历史专用 Git 进程禁 lazy fetch、external diff/textconv；真实 partial clone 缺对象时 marker 证明没有隐式网络调用。
- `history.check` 只核验原会话的身份、语义和 refs，不创建会话、不重读提交或文件。真实单页末尾、HEAD 不变的 branch/tag 新增删除，以及 peeled commit 不变的 annotated tag 改写均能提示变化。
- 增量图按真实父顺序绘制。分页尺寸 1/2/50 与一次加载的行、轨道、颜色和边完全相同；浅边界与真实根使用不同形状。使用 React Native View 线段，没有引入 SVG/DOM/native 图库。

普通 0.18.2 RPC 没有客户端断线 signal；历史读使用总 20 秒截止、前后 scope 核验及卸载取消，不能宣称客户端断开即终止普通 RPC。

## 实际 UI 观察、恢复与当前复验

新布局的 12 步 Source Control 用例已在真实宿主通过，运行指纹前后一致，证据见 [phase-6-ui](evidence/phase-6-ui/)。默认提交区实测 84 px，宽屏 Source Control 列 380 px；桌面文件行约 26 px，touch 目标 44 px。文件/块/行操作、范围确认和过期内容保护没有因布局改变而移除。

历史专项已通过多轮真实宿主：125 提交按 50+50+25 加载、131 文件分页、merge 两父只读比较、refs 移动保留旧快照及显式刷新、多仓库相同 OID 隔离、空仓库、英文/简中、宽窄布局。布局切换时稳定保留 DiffPanel 的 job ticket，以及 HistoryPanel 的分页、过滤、详情父选择、历史文件比较和滚动位置；这来自组件生命周期修正和相应真实 UI 回归。

长 diff 回归使用真实 Git clean filter gate：操作确实启动后跨宽窄断点，仍跟踪同一个 job，可取消；取消后 index/worktree 原样，回宽屏仍显示取消结果。它不以模拟 Promise 或固定 sleep 代替实际 Git 完成信号。

旧整合过程中出现过 **7 通过、1 远程跳过、1 workflow 失败** 的 stash.restore 轮次及其他早期失败；[794 全套 manifest](evidence/phase-6-ui/final-local-suite/manifest.json)保留这些 prior attempts 和诊断。最终 794 的 8/1/0 结果仅属于其自身候选，不抹去早期失败，也不自动覆盖恢复补丁。

cde 恢复 smoke 的[结构化记录](evidence/phase-6-ui/recovery-smoke-cde18b52/reconnection-ui-summary.json)证明同一私有 home/config 两次真实 CLI stop/start，没有手动 Refresh 或页面 reload：离线 marker 自动出现，提交草稿保留，旧 Watching/认证提示清除。未知 job 先保持 busy，重启后只读重订阅旧 ticket 得到 unavailable 才退出；两次恢复均未自动重试 workflows.run，第二次显式 Publish 才产生真实 TLS Git 写入。浏览器 offline flag 未关闭既有 WebSocket，未将它算为真实断连。这 4 项 smoke 没有重跑 33 秒 filter，用于恢复专项而非全套替代。

cde 首次原全套失败发生于 **stash.save**：预览、run 和终态均到达，job 交付的是 workflow failed，Git 报错、stash 列表为空，工作文件保持原有修改。这不是点击未发出、旧 Modal 遮挡或总预算截断。独立临时仓库的[20 次对照](evidence/phase-6-ui/recovery-failed-stash-cde18b52/observer-lock-experiment.json)显示：stash push 与 4 个默认 status 观察器并行时失败 10/20（9 次 exit 1 且 stdout/stderr 为空，1 次明确 index.lock）；观察器设 `GIT_OPTIONAL_LOCKS=0` 后失败 0/20。原失败没有捕获锁的具体持有进程，因此不能把对照扩大成对原进程持锁者的直接证明。

归因后的修正仅限测试 Git status 观察器禁用 optional writes；显式 fixture 写操作仍使用必要锁，重启 daemon 使用原进程环境、不继承观察器专用选项，插件 runtime 未改变。没有移除慢 filter、双重启或完整工作流条件，也未延长每动作 15 秒断言。新隔离宿主 `/private/tmp/paseo-gittree-ui-JjrGTl` 的原全套已结束：**9 本地通过、1 远程跳过、0 失败，6.0 分钟**；[前后指纹](evidence/phase-6-ui/final-local-suite-cde18b52/source-verification.json)同为cde，[清理状态](evidence/phase-6-ui/final-local-suite-cde18b52/cleanup.json)为stopped/pid null/listen null。

本轮42个具名顶层步骤全部完成，另有长Git任务、宽窄切换取消和紧凑布局3个独立用例。真实clean filter任务35.340秒，完整workflow九步的实际耗时见[最终manifest](evidence/phase-6-ui/final-local-suite-cde18b52/manifest.json)，不是先前的RPC观察窗口。双重启PID98863→9848→19666，同home/config；无手动Refresh或reload，marker自动出现、草稿保留、旧提示清除，未知busy保留直至只读观察旧票收到unavailable，两次恢复自动workflows.run均为0。浏览器offline flag未关闭既有WebSocket，实际分支由CLI stop触发真实断连，不扩大成浏览器offline自动关通道的证明。12份结构化记录与[9张逐张检查后的插件容器图](evidence/phase-6-ui/final-local-suite-cde18b52/README.md)已复制，没有认证回答、raw frame、账号侧栏或私钥；图为QA fixture，不作为市场素材。

## 当前 cde 的 Native 与干净制品

[原生 Desktop cde 验收](desktop-source-control-cde.md)在实际 Paseo Electron 0.18.2 的 `paseo://app` 页面完成六项核心场景，包括单行暂存、amend后新HEAD建分支、stash、125提交历史/第二父只读文件、中文窄分栏及受控HTTPS owner认证；随后独立运行真实daemon停机与自动恢复专项通过。两次有效运行均由47文件干净副本安装，副本及其祖先无node_modules，源码及安装副本前后cde指纹一致，专用App/daemon已停止。初次恢复脚本错误要求离线草稿框禁用，修正测试后仅重跑恢复专项，未改runtime；旧60c9/c6及该harness错误记录均保留。原生窗口wide→narrow→wide尺寸变化、宿主浅/深主题切换仍未验；真实宿主分栏变窄不等于窗口尺寸切换。

[干净制品两项复验](evidence/phase-6/clean-package-cde/README.md)以独立home直接安装candidate，没有先安装开发插件（`developmentPluginPrewarmed=false`）；真实宿主编译运行后，Source Control与紧凑工作流布局串行 **2/2通过、0跳过、0失败，16.6秒**，Source Control十二步完成。47文件源目录前后及干净安装副本指纹同为cde；daemon stopped、PID/listen为null。首次`qzVdBI`运行的截图gate错误要求零选中行按钮enabled，改为等待Stage file后同runtime复验通过，首次失败与清理证据留在原私有目录。只复制四份安全摘要，不复制raw private report；本地干净目录安装不代替公开固定提交匿名获取与安装验收。

用户明确暂不进行实体手机验收，并暂不向远程主机上传源码；手机、远程 daemon 及远程认证仍未通过。远程临时 daemon 和隧道已停止，恢复条件见[远程环境](remote-environment.md)。公开仓库[weineel/paseo-gittree](https://github.com/weineel/paseo-gittree)已推送C1并完成匿名获取与实际Git安装2/2；[官方审核PR #4122](https://github.com/getpaseo/plugins/pull/4122)已创建，尚未批准或上架。GOAL.md 保留且 Goal 未完成。

## Web浅深主题补验

同一C1/cde候选通过真实宿主Appearance设置完成Light/Dark基础显示检查，见[安全取色记录](evidence/phase-7/web-theme-cde/README.md)。Light背景255/255/255、实际文字26/26/30；Dark背景24/27/26、实际文字250/250/250。SCM380px、真实5行diff及1条commit Graph均可见，alerts为空；源码前后cde一致，浏览器/daemon已停止。过渡态截图没有采用。这不是Native双主题、实体手机或全历史专项的替代。
