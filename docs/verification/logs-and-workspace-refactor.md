# 日志、可调分组与工作区读取重构验收

本页记录首次共享工作区重构的冻结版本。后续的逐仓增量推送、逐文件反馈、任务恢复、真实 Web 与原生 Desktop 计时单独登记在[多仓库刷新专项验收](workspace-refresh.md)。

2026-12-03。对应[已确认需求](../design/log-group-and-commit-spacing.md)、[刷新设计](../design/source-control-refresh.md)与[架构决定](../adr/0002-workspace-session-and-layout.md)。本轮只修改当前 checkout，未提交、推送或更新日常 daemon。

## 实现

- daemon 共享仓库发现与监听，每个 worktree 核准身份并读出状态后即可操作。普通保存只刷新所属仓库；新增、移除目录在原工作区范围内发现相关子树。发现进度合并发送，慢消费者只接收最新待交付状态，释放消费者不会等待其停滞的交付。
- 分支、stash、远端资料按引用版本及使用需求读取；冲突和继续入口消费当前仓库状态。独立 Diff 观察自己的目标，主面板关闭后仍能读取，并在刷新时保留已有内容。
- 任务与日志属于客户端会话。关闭面板前启动响应尚未返回也能保存原票据；重开只恢复观察。无交互视图时使用经过 capability 校验的 `jobs.read` 取得结果，既不接收认证提示，也不成为认证观察者。
- 所有视图的诊断与实际结果集中在左列最后的 Logs；窄屏在 Graph 之后。清空展示记录不取消任务，之后的进度不会复活已清空记录。会话保留100条、扫描去重、刷新清空，失败展开。
- 四个顶层区域独立滚动，通过分隔线调节高度。尺寸按设备、host、工作区、宽窄模式保存；小窗口只压缩实际尺寸。Graph 使用稳定节点，切换布局不重挂正在展示的历史。
- 输入框上下实测各8px；正文移除扫描、读取、重连与执行进度占位文本。取消、认证、小确认框、失败入口及远程步骤重试继续可达。

## 回归中修复的问题

1. SDK 对订阅参数作浅比较，临时创建目标对象会使独立 Diff 反复重订阅。现在按目标身份稳定参数。
2. 冲突编辑返回统一日志时保留草稿；保存完成后当前编辑器重新核验基准。手动重读点击即禁用编辑，读取期间发生的新输入通过编辑版本保护，迟到读取不能覆盖草稿。
3. 读取状态和 refs 资料分离后，已解决冲突是否可继续操作必须消费当前状态，避免旧 catalog 的冲突列表继续禁用入口。
4. 文件操作预览仍在进行时禁用关闭 Diff，避免返回列表后新文件因原操作未结束而无法打开。
5. 分隔线持有当前 responder，向上拖动进入相邻滚动区时不会被其接管手势。
6. 任务结果、部分失败、状态重读失败和连接诊断统一更新原任务记录。视图只记录独立读取／预览失败，避免任务失败重复记账，或清空后被视图生成另一条错误记录。
7. 后台刷新分支资料时保持“更多 Git 操作”入口可点击；依赖资料的具体动作继续校验就绪状态，避免按钮在一次点击中途被背景加载禁用。

## 验证与证据

最终功能验收的运行源码 SHA-256 为 `11fdd74b6be9addd7da08c8a1c7978f14b726850f29f422390e76ed4ddc5fe79`。单元及集成测试覆盖共享读取、逐仓就绪、独立目标、子树增删、慢消费者、日志隔离／上限／清空、票据晚到／恢复、无视图结果读取，以及原有真实 Git、认证、指纹和路径安全合同。

| 检查 | 结果 |
| --- | --- |
| `npm run check` | 类型检查通过，242项测试全部通过、无跳过，客户端与服务端构建成功。[摘要](evidence/logs-refactor-20261203/check-summary.json) |
| `node scripts/ui-host.mjs` | 16项本地通过、0失败、2跳过，runner显示5.1分钟；跳过项为暂停的远程验收及需单独启用的性能用例。 |
| 源码一致性与清理 | [前后指纹一致](evidence/logs-refactor-20261203/suite-source-verification.json)，[隔离 daemon 已停止](evidence/logs-refactor-20261203/suite-cleanup.json)。 |
| 布局截图专项 | 2项再次通过；已逐张检查[左侧操作日志](evidence/logs-refactor-20261203/left-log-operation.png)、[宽屏调节](evidence/logs-refactor-20261203/resized-wide-groups.png)、[窄屏调节](evidence/logs-refactor-20261203/resized-narrow-groups.png)，[源码一致](evidence/logs-refactor-20261203/layout-source-verification.json)，[daemon已停止](evidence/logs-refactor-20261203/layout-cleanup.json)。 |

功能 UI 使用隔离的真实 Paseo 0.18.2 daemon、其实际 app-dist 与 Chrome，未使用独立插件 mock。覆盖认证所有权、重连不重放、历史与 Graph、独立 Diff、冲突编辑、范围与过期校验、宽窄布局、日志归集、四组拖动与设备尺寸恢复。只保存插件裁剪截图和结构化摘要。

性能使用独立工作区：三个真实仓库，新增10,002个目录（含三个分组父目录）。每项各100次，工作区已就绪，前台1440×1100 Chrome。暂存从浏览器实际点击捕获到处理状态及下一动画帧；保存从 Node 写入完成计时到标题计数与已展开文件行均匹配，再等待一帧，使用同一个 Node 单调时钟计时。每轮暂存后由 fixture 的 Git reset 在测量外准备下一轮，保留原100任务保留上限。失败和超时单列，不能只用成功样本宣称通过。

曾在功能 UI 与重叠的完整 Git 测试并发期间采样，第56次保存未在5秒内达到期望状态，未完成完整数据集；[该失败及全部已有样本单独保留](evidence/logs-refactor-20261203/parallel-performance-summary.json)，不用于宣称性能达标。随后停止重复运行，并在其他验证结束后单独采样。

最终单独运行通过：暂存首反馈 **P95 32ms**（目标≤100ms），保存至标题与文件树更新 **P95 215.48ms**（目标≤1s）；每项100次、0失败。[全部时序](evidence/logs-refactor-20261203/standalone-performance-summary.json) · [源码指纹一致](evidence/logs-refactor-20261203/standalone-source-verification.json) · [daemon已停止](evidence/logs-refactor-20261203/standalone-cleanup.json)。该结果只说明单独本地Web宿主条件下达到目标，不说明并发压力场景无超时。

功能、布局与性能使用同一运行源码指纹；[证据清单](evidence/logs-refactor-20261203/manifest.json)记录了命令、计数、隔离fixture及验收边界。真实33.57秒慢Git任务仍能跟踪至完成，[取消专项](evidence/logs-refactor-20261203/suite-layout-job-summary.json)核对了原任务ID、index及工作文件。[长任务采样](evidence/logs-refactor-20261203/suite-long-job-summary.json)与[冲突编辑摘要](evidence/logs-refactor-20261203/suite-conflicts-ui-summary.json)保留实际Git结果。

## 验收边界

本轮是本机真实 Web 宿主与自动化宽窄视口验收，包含真实本地 TLS Git、私有认证 IPC 和隔离 daemon 重启；不能替代原生 Desktop 时序、实体手机或远程 Linux daemon 验收。用户此前暂停的手机与远程上传范围保持暂停，市场发布状态未变更。
