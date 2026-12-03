# Paseo Changes 文件导航与 GitTree 适配

核对日期：2026-12-03。实际安装 App、CLI、插件 SDK 均为 0.18.2。官方源码以本地干净 checkout 的 `7762ce06398a365a31befd507da9319d0175b6b6` 为准。

## Changes 的文件点击链路

1. [changed-files-tree.tsx](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/git/changed-files-tree.tsx#L43-L48) 的文件激活回调把路径传给 DiffPane。
2. [DiffPane.handleSelectTreeFile](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/git/diff-pane.tsx#L1692-L1703) 在独立文件树模式下调用 `onSelectDiffFile(path)`。
3. [ChangesPanel](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/panels/diff-panel.tsx#L96-L109) 通过内部 PaneContext 打开 `working_diff`，附带 focusPath／focusRequestId；“打开文件”则使用另一种 file target。
4. [openPreferredWorkspacePreview](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/workspace-tabs/open-beside.ts#L135) 优先聚焦已有目标，并可替换预览标签；因此参考行为不等于每点一个文件都新建永久标签。

## 公开 SDK 边界

- 0.18.2 公开 `openPanel` 可打开插件自己的 workspace 标签，不能直接打开 working_diff／file target；也不能传 repo／group／path、自定义 instanceId 或动态标签标题。
- [WorkspaceWorkingDiffTabTarget](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/workspace-tabs/model.ts#L15) 本身没有仓库及暂存分组输入；Changes 的 cwd 来自 workspace，不能拿它冒充嵌套仓库的 HEAD→index 或 index→worktree diff。
- [PluginTab](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/contracts.ts) 提供当前标签的 JSON state／setState，可恢复文件选择；这属于客户端布局状态，不是 daemon 同步的跨设备设置。
- 插件 panel 的 compactSheet 为 null，窄布局也可以保留工作区标签，而不是强制使用弹窗。

## 本次适配

- 新增固定标题 `GitTree Diff` 的 workspace panel。点击文件先更新按 host／workspace 隔离的请求，再通过公开 openPanel 打开或聚焦它。
- 内容继续通过本插件的仓库作用域、diff 指纹及任务 RPC 读取和操作，保留文件、块、行级暂存／取消暂存／丢弃，不调用宿主私有导航或布局 store。
- 重复打开同一文件也触发重新读取；index 与 worktree 的同名文件分别定位。目标标签通过 tab.state 恢复，恢复时等待扫描建立仓库身份后再读取。
- 写任务运行时拒绝替换当前文件，标签标记为有未完成操作；连接恢复只重读和观察原任务，不重放写入。
- SCM 仍挂载时复用其已验证仓库扫描；关闭 SCM 后，Diff 才取得自己的只读扫描租约，继续核验原仓库身份。
- 独立标签页复用符合用户本次“新视图而非弹窗”的要求。每文件独立标签和动态文件名标题仍需要宿主公开新的 API，本次没有以私有接口绕过。

## 复现边界

本次隔离 600px 场景的旧实现能够显示测试文件的实际 diff 行，因此没有宣称复现用户原来的所有空白场景。新增回归首先确认实际增删行在可见区域，再检查无 diff 弹窗、独立标签、刷新恢复、同文件重开及暂存分组隔离。新标签迁移的初始回归因仍存在 dialog 而失败，实施后该检查通过。
