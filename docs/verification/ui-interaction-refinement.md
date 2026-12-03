# 2026-12-03 交互修订验收

状态：实现完成；同一最终源码的完整检查及本机真实 Web 宿主回归均通过。范围依据：[访谈决定](../design/ui-interaction-refinement.md)、[布局合同](../design/source-control-layout.md)、[文件导航研究](../research/paseo-diff-navigation.md)。

## 本次实现

| 范围 | 行为与回归 |
| --- | --- |
| 按钮高亮 | 树形／平铺的单一选中态驱动真实节点；普通动作不保留鼠标点击边框。验证取消确认框后的指针焦点及 Shift+Tab 键盘焦点。 |
| 提示与标题信息 | 操作提示在滚动内容外层显示，标题提供真实路径和类型；鼠标 hover、键盘聚焦及长按入口各有对应实现。回归以实际前景命中检查提示未被后续仓库遮挡。 |
| 小确认框 | 文件／块／行弃改、冲突草稿与解决、工作流及 SSH 信任共用紧凑对话框；范围清单滚动，按钮固定，保留取消和过期校验。 |
| 按钮布局和缩进 | 标题右侧工具栏、全宽 Commit 分体按钮、四项下拉；仓库 → 分组 → 文件区递进，同层图标及右侧操作列进行坐标检查。 |
| Graph | 窄屏底部分组、首次折叠、后续恢复；标题／输入框切换目标，文件和操作按钮不切换。双客户端用例验证外部偏好更新不会被旧本地状态反写；连续折叠／展开与 Graph 选择合并保存，刷新后恢复最后状态。 |
| 独立 Diff | 公开 openPanel 打开／复用 GitTree Diff 标签；实际增删行、刷新恢复、同文件重开、index／worktree 隔离，以及关闭 SCM 后独立读取均有回归。 |
| 组合提交 | Commit & Push／Sync 为同一受控任务；本地提交成功后清空消息，远程失败保留提交且只重试远程步骤。测试用真实裸仓库拒绝 hook 及真实 Pull 冲突核对实际 Git 结果。 |
| 原有工作流 | 保留真实文件／块／行操作、目录范围、冲突编辑、认证、历史分页与过滤、布局变化、慢 Git 任务和实际 daemon 重启回归。 |

## 关键实现边界

- Paseo App、CLI 和 SDK 为实际安装的 0.18.2；不通过宿主私有 PaneContext／布局 store 打开原生 working_diff。
- 同一工作区复用一个固定标题的 GitTree Diff 标签；仓库、路径及分组在内容中标明。SDK 当前没有每文件动态命名的独立 panel 实例。
- Diff 优先复用仍挂载的 SCM 扫描结果；只有 SCM 已关闭时才维护自己的扫描租约，避免每次打开 Diff 都重复完整扫描工作区。
- 工作流控制按文件状态与本地引用／配置摘要刷新，扫描进度未改变这些内容时不重启资料查询；非 HEAD 引用及远端配置变化仍会更新。
- 用户原来报告的所有空白场景并未在旧版隔离 fixture 中复现。验收只证明本次新导航能真实显示内容，并覆盖恢复、重开与分组隔离；没有编造原故障根因。

## 最终候选记录

- `npm run check`：类型检查通过，**231／231 测试通过**，客户端与服务端构建通过，退出码 0。
- `node scripts/ui-host.mjs`：真实 Paseo 0.18.2 Web 宿主，Desktop Chromium 158.0.8127.91；**14 项通过、1 项远程用例跳过、0 失败**，耗时 3.4 分钟，退出码 0。未配置远程 fixture，未恢复暂停的远程范围。
- UI 运行前后源码指纹一致：`68a63308c4465befd62e156b2957493656d70874bf739ee42740f32ad457578b`。不是将不同候选的单项通过结果合并成完整通过。
- 隔离目录：`/private/tmp/paseo-gittree-ui-5VjEpE`；每次独立 daemon home、动态 loopback 端口和受控仓库，未使用 standalone 插件 mock。收尾确认测试 daemon 已停止，pid／listen 均为 null。
- 新增 UI 文件：`diff-view.spec.ts`、`graph-preferences.spec.ts`、`interaction-refinement.spec.ts`。已有测试按新标签／小弹窗入口迁移，继续核对真实 Git 内容，未放宽单个动作的超时或删除范围／陈旧快照检查。
- 完整检查日志：`/private/tmp/gittree-ui-refinement-final-check-20261203.log`；真实宿主日志：`/private/tmp/gittree-ui-refinement-final-ui-20261203.log`。

保存到仓库的证据包括[结果摘要](evidence/ui-refinement-2026-12-03/summary.json)、[源码一致性](evidence/ui-refinement-2026-12-03/source-verification.json)和[测试 daemon 清理](evidence/ui-refinement-2026-12-03/cleanup.json)。截图只截取受控插件内容，不含宿主账号区、凭据、存储或原始网络 frame：

- [标题信息与工具栏](evidence/ui-refinement-2026-12-03/scm-refined-tooltip.png)
- [紧凑二次确认](evidence/ui-refinement-2026-12-03/scm-compact-confirmation.png)
- [窄屏底部 Graph 分组](evidence/ui-refinement-2026-12-03/scm-narrow-graph-group.png)
- [独立文件 Diff 实际内容](evidence/ui-refinement-2026-12-03/source-control-diff-view.png)

## 未扩大的验收范围

这些结果属于本机真实 Paseo Web 宿主上的桌面 Chromium。窗口尺寸模拟不等于实体手机；远程 daemon 与手机安排沿用用户此前的暂缓决定。它们也不代表公开市场审核、上架或用户主 daemon 已更新。
