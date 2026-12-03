# Paseo GitTree

[English](README.md)

在 Paseo 工作区中发现并管理多个 Git 仓库，默认用文件树展示变更。客户端和 daemon 的最低版本均为 **Paseo 0.18.2**。

当前处于开发阶段，已[提交官方市场审核](https://github.com/getpaseo/plugins/issues/4121)，尚未上架。完整交付目标和验收状态见 [GOAL.md](GOAL.md) 与[执行记录](docs/execution.md)。

扫描以工作区自身目录为起点，递归所有后代目录，不因隐藏、ignored 或常见目录名默认排除；额外展示包含工作区的最近父仓库。不同 worktree 分别展示，不跟随目录符号链接，裸仓库仅提示。可以显式配置实际路径排除项。

实现包含渐进发现、本地文件事件刷新与校准、独立暂存/未暂存状态、工作区偏好，以及按仓库隔离的文件/块/行 diff 与变更操作。各仓库拥有独立提交草稿、分支、stash、merge/rebase/cherry-pick、远端操作和冲突编辑器。执行前核对内容与范围，沿用 hooks 和配置，逐项报告失败；交互认证只交给发起操作的客户端。历史图使用固定快照，提交与历史文件详情只读。

源代码管理按固定版本的 VS Code 参照组织仓库工具栏、全宽 Commit 分体按钮、逐级缩进的变更分组和文件行内操作。文件 diff 打开独立 GitTree Diff 工作区标签，窄屏历史图位于可折叠的底部分组；二次确认使用紧凑小弹窗。见[布局合同](docs/design/source-control-layout.md)和[导航兼容说明](docs/research/paseo-diff-navigation.md)。本轮结果见[交互修订验收](docs/verification/ui-interaction-refinement.md)。已实现、已验收及待验收范围以执行记录区分，不将开发中的能力描述为完整首版。

![Paseo 午夜蓝主题下，GitTree 分栏显示两个仓库和 TypeScript 文件差异](assets/source-control.png)

[完整文件差异](assets/full-file-diff.png) · [提交图](assets/history-graph.png) · [合并冲突编辑器](assets/merge-conflict.png)

macOS、Paseo 0.18.2 的本地验收包括：[Web 9 项通过、1 项远程跳过](docs/verification/evidence/phase-6-ui/final-local-suite-cde18b52/README.md)、[原生 Desktop 6 项核心场景及独立的 daemon 自动恢复专项](docs/verification/desktop-source-control-cde.md)，以及[223 项自动化检查、类型检查和双端构建](docs/verification/evidence/phase-6/final-check-cde18b52/summary.json)。无开发依赖、无插件预热的干净副本首次目录安装另有两项 UI 用例通过。这些记录使用同一冻结运行指纹。[公开 C1 提交的匿名获取和实际固定 Git 安装](docs/verification/evidence/phase-7/public-source-b477d36/README.md)另有两项 UI 用例通过，耗时15.7秒；市场安装与更新仍未验收。

以下命令安装已验证的公开 C1 提交。后续更新时，将引号内 `NEXT_PUBLIC_40_HEX_COMMIT` 占位符替换为已验证、公开可获取的 **40 位十六进制 Git 提交**：

```sh
paseo plugin add git:https://github.com/weineel/paseo-gittree.git --ref b477d36d590c3df2abe12cdf1cf4a427c979d652
paseo plugin ls
paseo plugin update paseo-gittree --check --ref '<NEXT_PUBLIC_40_HEX_COMMIT>'
paseo plugin update paseo-gittree --ref '<NEXT_PUBLIC_40_HEX_COMMIT>'
```

先核对检查结果再更新：`update --ref` 会直接应用所选提交，不再询问。以上命令使用直接 Git 来源，并非从官方市场安装；[官方申请](https://github.com/getpaseo/plugins/issues/4121)及[审核PR](https://github.com/getpaseo/plugins/pull/4122)已创建，尚未上架。

本地开发安装：

```sh
npm ci --ignore-scripts
npm run check
paseo plugin add /absolute/path/to/paseo-gittree
```

插件代码受信任，以 daemon 用户权限运行，只安装可信来源。打开工作区，从 **New tab → GitTree** 或 Command Center 的 **Open GitTree** 进入，也可放入 Explorer。在面板中切换英文和简体中文。

Paseo 自行编译分开的 TypeScript 入口；`npm run build` 在本地验证双端打包。宿主模块只作为开发依赖，运行时由 Paseo 提供。修改最低版本前必须核对实际已发布接口。

本地编辑后重载，或移除安装：

```sh
paseo plugin reload paseo-gittree
paseo plugin remove paseo-gittree
```

移除目录来源的安装保留源码，但宿主会删除该安装的偏好设置。待审核条目实际可用后，再补官方市场安装和更新指引。

自动化 Git 测试仅使用临时仓库。macOS 受限执行环境可能屏蔽原生文件事件，监听验收需要正常系统权限。原生宿主分栏变窄已验证；原生窗口尺寸变化和浅/深主题切换未验。浏览器测试使用真实安装的宿主，窄桌面视口不等于实体手机验收。用户当前暂缓实体手机和远程上传；原生 Desktop 此轮未覆盖 SSH 认证。Windows daemon 认证桥不可用，Windows 工作流尚未验收。实际版本、证据与覆盖边界见[验收记录](docs/verification/)。

[需求](docs/requirements.md) · [术语](GLOSSARY.md) · [固定宿主接口](docs/research/paseo-0.18.2.md) · [引用与许可](THIRD_PARTY_NOTICES.md) · [市场规则](docs/research/market-publication.md)

MIT 许可。参考项目保留各自许可证；没有复制无许可参考项目的代码或素材。

Web浅/深主题已通过真实宿主Appearance设置验证SCM、5行diff及基础提交图，见[主题证据](docs/verification/evidence/phase-7/web-theme-cde/README.md)；不计作原生Desktop双主题验收。
