# Source Control 布局与视觉验收

2026-12-02。用户指出早期 UI 与 VS Code 差距过大，后续执行优先纠正这一点。阶段 5 的功能测试通过，不代表旧布局通过视觉验收；旧布局截图不能用作最终市场素材。

## 固定参照与实施决定

VS Code `8a14f0cc1b08d531eb83255ea3764ae22aa932b5` 的 SCM 主体按提交输入、主操作、变更分组组织，普通文件行高度 22 px，分组为名称、数量及行内工具，分支/stash/remotes 在操作菜单中。见 [scmViewPane](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/src/vs/workbench/contrib/scm/browser/scmViewPane.ts#L2163-L2187)、[普通行](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/src/vs/workbench/contrib/scm/browser/scmViewPane.ts#L637-L647)、[Git 菜单](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/package.json#L1923-L2003)。研究结构与交互，独立实现，不复制 VS Code 宿主代码。

早期实现将 88 px 提交框、多行说明、Remotes 配置和高级操作表单堆在文件树之前，文件、目录操作又使用带文字的大按钮。该信息层级偏离了已确认的 Source Control 目标；宿主限制不能解释这些布局决策。

- 宽桌面使用约 380 px 的 Source Control 列，右侧是当前文件 diff 或独立仓库历史；工具栏属于 Source Control 列。窄面板保留树，详情使用 Paseo SDK Modal。
- 仓库为紧凑标题行，显示名称、分支、数量；真实路径保留于可选择的说明和仓库选择器。仓库选择器可折叠，不为每个仓库重复大卡片。
- 每仓库的提交输入及主操作默认总高不超过 120 px。常态不显示长说明、Remotes/branch/stash/integration 表单；低频动作通过 More 菜单进入单一分类的宿主 Modal，不能把所有表单重新堆入同一个弹窗。
- 分组标题显示名称、数量和组操作；文件与目录为一行，桌面约 26 px，高频动作使用行内图标，状态位于右侧。保留明确的可访问名称和丢弃范围确认。
- 原生 iOS/Android 或宿主 compact 布局保留 44 px 触摸目标。桌面窄 Explorer 面板不因自身宽度窄就强制变成大按钮表单。
- 只有错误、警告、进行中的 Git 操作才占用额外空间；任务细节可展开。提交草稿与任务不因折叠、隐藏、菜单切换或手动刷新丢失。
- 使用 SDK 0.18.2 已有的 `Icon`、`Modal`、主题色和 React Native 布局；不依赖 DOM、SVG 图库或新版本布局 API。

## 验收

实际宿主截图必须检查默认态、文件 diff、操作菜单和单分类表单，不能只确认按钮存在。宽桌面核验左列实际宽度，提交区高度及至少一个完整变更分组在首屏可见；紧凑文件行不因操作按钮换行。英文、简中、深浅主题和窄布局需分别观察。

功能回归通过真实 UI 操作，不以直接 RPC 跳过新的菜单。保留文件/块/行、过期内容、范围确认、提交、分支、stash、冲突和认证回归。模拟触屏只补布局证据；用户当前暂不做实体手机验收，仍不能计真机通过。远程上传同样按用户最新决定暂缓。

本文件是本次纠偏的实现与验收标准，不表示视觉、真机、远程或市场验收已完成。
