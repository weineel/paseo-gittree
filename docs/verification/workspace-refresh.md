# 多仓库刷新、操作反馈与恢复验收

执行入口见[专项 Goal](../goals/workspace-refresh.md)。集成起点为 `4b91ea2`，包含完整文件 Diff、高亮和分组开合修复。同一工作树的 Diff 变更导航也纳入集成候选。此前分组验收指纹为 `0c7a5f248d1ace01b217e55932f7fd374414984143a3f99dce09fe2aaf3d392c`。[分组用例及记录](group-toggle-resize.md)

本轮候选以 HEAD `d448e8c9484a65a543c6810f13a66d4d4bd4d6f5` 和未提交的专项改动冻结。插件清单、入口、依赖清单以及 `client/`、`server/`、`shared/` 共 74 个运行文件，SHA-256 为 `5e35a9efba0ef82d7c0c99113b39c7952901534f169fb4c3a1230bb5de7c113c`。Web、Desktop 使用各自的工作区、插件副本和 daemon。冻结后补强了原子保存、隐藏 Graph、旧标签恢复的测试断言，74 个运行文件的内容相同。源码、副本均在测试结束后复核。[冻结文件清单](evidence/workspace-refresh-20261203/manifest.json) · [自动化检查](evidence/workspace-refresh-20261203/check.json) · [Web 功能清单](evidence/workspace-refresh-20261203/web-functional.json) · [Desktop 功能清单](evidence/workspace-refresh-20261203/desktop-functional.json)

## 阶段验收

| 阶段 | 方法与结果 |
| --- | --- |
| 0 · 复现 | 用真实临时 Git 仓 A、B 和 A 的干净子模块建立基线，通过监听入口注入确定的文件事件。旧实现保存 A 只读 A 一次、发现 0 次，却仍传输 B 的文件行；首次修改子模块漏刷父仓；一次健康校准触发全域发现 1 次、三个仓各重读一次。[原始断言](evidence/workspace-refresh-20261203/baseline-failure.txt) |
| 1 · 状态所有权 | `WorktreeStates` 统一管理每个 worktree 的身份、就绪、文件和 refs 版本及在途读取，工作区负责跨仓事件和调度，每个连接保留自己实际收到的版本。通过正常 observe/resolve 入口验证两个消费者共享读取、在途事件合并、删除后迟到的读取不能复活仓库，以及慢消费者能独立退出。[工作区回归](../../tests/workspace-repositories.test.ts) · [差量交付](../../tests/workspace-updates.test.ts) |
| 2 · 定向刷新 | 原三仓样本通过。保存 A 时仅 A 读一次、发现 0 次，B 的文件行传输 0 次；子模块首次变脏和恢复都反映在父仓。连续九次健康时钟没有全量发现或全仓重读；无后续文件通知时，分批校准仍能发现新仓和修改。三个后台读取挂起时，前台仓库仍可就绪。覆盖 linked worktree 私有 index/HEAD 和共享 refs、目录移入移出、权限不完整、监听持续 EMFILE 的退避与释放。[同候选三组时序](evidence/workspace-refresh-20261203/three-regressions.json) · [监听故障注入](../../tests/refresh.test.ts) · [发现与权限](../../tests/discovery.test.ts) |
| 3 · 视图与重开 | SCM 标题和展开树分别订阅；上次的摘要在重新核验前只读。连续十条纯进度更新均无仓库明细并保留原对象。Web 用原子 rename 替换 A 的一个跟踪文件，实际变更行消失，B 的提交草稿和文件列表滚动偏移仍保持。折叠宽屏 Graph 后更新目标仓的真实 refs，订阅已交付，历史 RPC 增量为 0；重新展开后恢复查询和原来的高度。关闭 SCM、保留独立 Diff 后，对同一文件执行外部编辑、暂存和移动均更新视图；修改无关文件增加 0 次 Diff 查询。缺序重订阅、移除和改址撤权分别有回归。旧 Diff 标签仅提供 worktree ID 和文件时，冷启动经发现核验身份，只返回原仓的文件版本，并拒绝访问其余仓库。现有完整上下文、高亮、块操作和变更导航均通过真实 Web 回归。[Diff 回归](../../tests/ui/diff-view.spec.ts) · [范围核验](../../tests/scope.test.ts) · [Web 功能清单](evidence/workspace-refresh-20261203/web-functional.json) |
| 4 · 操作与恢复 | 单文件反馈占用原按钮位置。真实 Git 回归验证同一路径分属两组、部分失败后的 index 与逐项日志。33.61 秒的真实 Git clean filter 任务期间可在 B 编辑草稿、打开 Diff；关闭并重开 SCM 后，A 仍在原文件按钮显示处理中，最终四个文件确实进入 index。丢失启动回执只读找回原票据，票据过期则核对 HEAD 和 index，自动补写 0 次。Web 验证 Commit 成功后 Push 被拒时仅重试远程步骤；Web 和原生 Desktop 分别覆盖认证与 daemon 真实停机恢复。[任务恢复](../../tests/workspace-session.test.ts) · [真实 Git 写入次数](../../tests/rpc-replay.test.ts) · [逐项结果](../../tests/changes.test.ts) |
| 4b · 已确认分组 | 同候选 Web 的八项分组专项通过。覆盖快速开合的中间帧、长列表与滚动、宽屏 Graph 折叠到标题后恢复、折叠期间改变宽度、横向高亮、拖动移出及释放、失焦取消、紧凑鼠标与不可调边界。工作树中已有的布局、草稿及 Diff 调整均进入同一候选。[分组用例](../../tests/ui/group-toggle-resize.spec.ts) |
| 5 · 宿主功能 | 类型检查、构建与 262 项测试通过。真实 Web 功能 27 项通过，两项按运行条件跳过（性能单独执行、远程 daemon 沿用暂缓范围）。macOS 15.7.9 arm64、Paseo 0.18.2 的原生 Desktop 七项通过，含按块暂存、仅提交指定仓库、amend、stash、125 个提交的历史、中文窄面板、HTTPS 认证及停机期间写文件后的自动恢复。Desktop 在实际窄面板验证，CDP 未提供调整顶层窗口的接口；宽窄切换逐帧验收来自 Web。 |

## 候选与失败样本

- 在 `git archive 4b91ea2` 的副本上再次运行相同的真实三仓样本，等到该次扫描交付最终状态，完整复现无关文件推送、干净 gitlink 漏刷和健康 tick 全仓读取。[原始断言差异](evidence/workspace-refresh-20261203/baseline-failure.txt)
- `96f0c3140aa1abd46f8a3978554c6e046796abb99b5b71215319587e6a4f7b87` 的 Web 全套暴露分组展开状态短暂反写。后续用例继承已折叠的测试仓，长列表和多个工作流入口随后失败。该轮 19 项通过、8 项失败、2 项按范围跳过。
- `44fa98702e32f54f8df4f54b454c4daf8a30224dc1f46d8a0f851610b8f0677f` 集成 `d448e8c` 的 Diff 导航。262 项自动化检查通过。三仓复现、移除后迟到的读取、SCM 关闭后的 Diff 观察均通过；Diff 专项在独立真实 Web 宿主也通过，修改无关文件增加 0 次 Diff 查询。完整 Web 的不同轮次分别暴露切到紧凑布局时尚在移动的宿主边栏、以及快速选择 A→B→A 时早一步到达的偏好写入。前者按布局稳定后的相同几何约束复验，后者改为等在途写入与订阅版本均确认后再同步本地意图。
- 后续候选 `a71edd60ba22d44ed27154282a0c236cb24f0e9fdbd9dfa9ea56bbf1e22490f8` 增加冲突保存和删除的只读查询，按原请求的仓库、路径、指纹、动作及内容检索已受理任务。无可恢复标识的块写入继续核对 HEAD、index 和工作区。
- `e1707b18541ae4412b1182515f3f04a95244dd5337e986279ac949008c12b730` 的慢暂存用例复现了另一处恢复缺口：任务仍在运行，重新挂载的 SCM 找不到任何处理中按钮。最终候选把目标路径和分组与原任务一起保存在工作区会话中，同一用例在关闭、重开后检查按钮、B 的草稿和实际 index，完整 Web 回归通过。[慢操作宿主用例](../../tests/ui/source-control.spec.ts)

## 前台实测

每轮准备三个真实 Git 仓库和 10,002 个目录。面板进入监听、仓库选中且文件树展开后开始采样，采样期间检查前台焦点。每个宿主分别进行 100 次普通文件暂存和 100 次外部保存。保存计时从写入完成到标题计数和展开文件行均反映新状态后的下一帧。暂存从用户点击计到原文件按钮图标变化或文件出现在暂存分组后的下一帧；本次独跑 200 次均首先观察到原按钮图标变化。每次暂存均另行核对实际分组，再用夹具 Git 准备下一次。[计时入口及断言](../../tests/ui/workspace-performance.ts)

| 条件 | 单项样本数 | 暂存 P95 / 最大值 | 保存 P95 / 最大值 | 样本失败 / 超时 | 打开至就绪 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 真实 Web，独跑 | 100 | 32.60 / 33.20 ms | 181.99 / 183.88 ms | 0 / 0 | 2.50 s |
| 原生 Desktop，独跑 | 100 | 31.20 / 33.70 ms | 313.32 / 379.69 ms | 0 / 0 | 10.03 s |
| 真实 Web，叠加完整功能 Web 与 Git 测试 | 100 | 34.90 / 41.20 ms | 514.73 / 694.43 ms | 0 / 0 | 5.01 s |

两个宿主各 100 次保存均关联到目标仓库读取、对应序列的 daemon 发布、WebSocket 收包与呈现。Web 最慢一次为 183.88 ms，写完到读取开始 113 ms，读取至发布 31 ms，发布至收包 7 ms，收包至呈现 32.88 ms。Desktop 最慢一次为 379.69 ms，同四段分别是 114、232、8、25.69 ms，其中 Git status 用时 125.08 ms。排队已经计入前段，两个宿主的排队最大值分别为 0.02 和 0.18 ms。首次打开包含发现与宿主布局，单列于表中；Web 和 Desktop 的启动期分别收到 41 和 86 条工作区事件，均触发 0 次工作流目录查询。[Web 分段与 RPC](evidence/workspace-refresh-20261203/web-summary.json) · [Desktop 分段与 RPC](evidence/workspace-refresh-20261203/desktop-summary.json)

原始逐次时序和脱敏传输轨迹分别保存，包含 RPC 方法、序列、耗时、收发时间、工作树匿名标识和消息字节数。历史分组级计时采用不同控件与结束条件，原始记录仍可查阅。用户截图只给出了宿主 `paseo-gittree.invoke` 超时；缺少该次请求的业务方法和请求时序，不能据本轮样本追认其具体原因。[Web 样本](evidence/workspace-refresh-20261203/web-samples.json) · [Web 传输](evidence/workspace-refresh-20261203/web-wire.jsonl.gz) · [Web daemon](evidence/workspace-refresh-20261203/web-daemon.jsonl.gz) · [Desktop 样本](evidence/workspace-refresh-20261203/desktop-samples.json) · [Desktop 传输](evidence/workspace-refresh-20261203/desktop-wire.jsonl.gz) · [Desktop daemon](evidence/workspace-refresh-20261203/desktop-daemon.jsonl.gz) · [旧分组采样](evidence/logs-refactor-20261203/standalone-performance-summary.json)

## 压力与恢复

旧版并发采样的第 56 次保存超过 5 秒。首次用新候选同时启动功能 Web、Git 测试和性能 Web，第二个 Chromium 实例在创建测试上下文阶段超时 180 秒，性能工作区尚未创建，取得 0 个暂存或保存样本。同轮 Git 测试 262 项、功能 Web 27 项均通过。该例保留为测试宿主启动失败 1 次、超时 1 次。[旧版压力失败](evidence/logs-refactor-20261203/parallel-performance-summary.json) · [本次启动失败](evidence/workspace-refresh-20261203/stress-startup-failure.json)

复测先打开完整功能 Web，待其浏览器进入认证用例后启动性能 Web，再于性能工作区就绪时启动 Git 测试。三者使用隔离夹具与相同插件，功能 Web 27 项和 Git 测试 262 项均通过。全部 100 次保存和前 86 次暂存完整落在三任务重叠时段，余下 14 次暂存仍与功能 Web 并发。只取三者重叠的暂存样本，P95 为 35.30 ms。历史上超时的第 56 次保存用时 216.09 ms，本轮最慢为第 10 次的 694.43 ms。其中写完到开始读 126 ms（含调度排队 0.01 ms），读到发布 524 ms（同窗最长的一次 Git status 为 191.92 ms），发布到收包 4 ms，收包到呈现 40.43 ms。增加的耗时主要落在 daemon 开始读到发布的区间。该区间还包括状态归集与多个子进程，不能全部归为单个 Git 命令。压力下 `changes.preview` P95 为 389 ms，原按钮反馈 P95 为 34.90 ms，用户可在预览、Git 写入完成前看到原控件响应。[并发时段与第 56 个样本](evidence/workspace-refresh-20261203/stress-workloads.json) · [压力分段](evidence/workspace-refresh-20261203/stress-summary.json) · [全部压力样本](evidence/workspace-refresh-20261203/stress-samples.json) · [压力传输](evidence/workspace-refresh-20261203/stress-wire.jsonl.gz) · [压力 daemon](evidence/workspace-refresh-20261203/stress-daemon.jsonl.gz)

## 结项范围

2026-12-03，阶段 0–5（含 4b）完成。当前工作树和两个宿主验收副本匹配同一运行文件指纹。本专项采用本机 Web 与原生 Desktop 两个真实宿主。实体手机、远程上传及市场审核、安装和更新继续按[总交付审计](../release/completion-audit.md)跟踪。

## 复验命令

在已冻结的候选目录执行。两个功能宿主和两个性能宿主均使用隔离工作区。性能独跑串行执行；压力轮另行并发执行完整 Web、`npm test` 和同一 Web 性能用例。

```sh
npm run check
GITTREE_REFRESH_TRACE=1 node --experimental-transform-types --test --test-name-pattern='an ordinary save|Diff alone|coalesced dirty reads' tests/workspace-repositories.test.ts
node scripts/ui-host.mjs
GITTREE_REFRESH_TRACE=1 GITTREE_PERFORMANCE=1 node scripts/ui-host.mjs tests/ui/performance.spec.ts
export GITTREE_DESKTOP_ACCEPTANCE_GATE=1
export GITTREE_DESKTOP_EXPECTED_FINGERPRINT=5e35a9efba0ef82d7c0c99113b39c7952901534f169fb4c3a1230bb5de7c113c
node scripts/desktop-host.mjs
GITTREE_REFRESH_TRACE=1 GITTREE_DESKTOP_PERFORMANCE=1 node scripts/desktop-host.mjs
node scripts/workspace-refresh-pressure.mjs
```
