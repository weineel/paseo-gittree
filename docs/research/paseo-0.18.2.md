# Paseo 0.18.2 宿主合同

核验日期：2026-12-02。本文区分固定源码证据、实现建议和实际验收；源码支持不等于客户端已验证。真实宿主探针结果由主执行记录保存。

## 固定来源与本机环境

- Paseo 固定提交：[`7762ce06398a365a31befd507da9319d0175b6b6`](https://github.com/getpaseo/paseo/tree/7762ce06398a365a31befd507da9319d0175b6b6)，提交标题 `chore(release): cut 0.18.2`。本次真实 checkout：`/tmp/gittree-paseo-reference`，`git rev-parse HEAD` 与上述提交一致，`git status --short` 无输出。
- [许可证](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/LICENSE#L1-L8)：Apache-2.0，Copyright (c) 2025-present Mohamed Boudra；第三方部分保留各自许可。研究不代表已复制源代码。
- `command -v paseo` 返回 `/Users/<user>/.local/bin/paseo`（个人 home 已脱敏），symlink 指向 `/Applications/Paseo.app/Contents/Resources/bin/paseo`；`paseo --version` 实测 `0.18.2`。CLI 启动有 Electron codesign 诊断，但版本命令成功退出。
- [`packages/plugin/package.json`](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/package.json#L1-L6) 的 SDK 名称为 `@getpaseo/plugin`、版本 `0.18.2`。客户端、server 和 CLI 包也均为 `0.18.2`。
- 宿主 [app package](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/package.json#L121-L145) 使用 React `19.2.3`、React Native `0.86.3`。生成器的开发依赖仍为 React `19.1.0`、RN `0.81.5`，见 [scaffold.ts L199-207](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/cli/src/commands/plugin/scaffold.ts#L199-L207)；这不是宿主运行版本。SDK peers 接受 React `>=19.1.0 <20`、RN `>=0.81.5`，实际渲染必须用宿主实例，不能打包另一份 React。

## 入口、非 Git workspace 与布局

| 能力 | 固定源码证据 | 对 GitTree 的约束 |
| --- | --- | --- |
| Workspace panel 和 Explorer panel | [client/contracts.ts L161-172、L236-249](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/contracts.ts#L161-L172) | 注册 `locations: ["workspace", "explorer"]`；默认位置为 workspace。 |
| Workspace Command Center 入口 | [client/contracts.ts L389-417](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/contracts.ts#L389-L417)、[actions.ts L78-105](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/plugins/actions.ts#L78-L105) | workspace 存在即可创建 action context，没有 Git 检查；只注册 workspace action，不增加全局插件入口。 |
| 主面板显示 | [workspace-panels/panel.tsx L35-124](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/plugins/workspace-panels/panel.tsx#L35-L124) | 宿主只检查插件、贡献项、workspace 是否存在和 host 是否在线，不要求根目录是 Git 仓库。 |
| 打开位置验证 | [locations.ts L9-33、L45-56](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/plugins/workspace-panels/locations.ts#L9-L33) | `openPanel` 可显式指定 Explorer；未声明的位置会拒绝。 |
| 宿主手动分栏 | [workspace-desktop-tabs-row.tsx L356-387](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/app/src/screens/workspace/workspace-desktop-tabs-row.tsx#L356-L387) | 宿主提供 Split right/down 控件，但需要真实宿主验收，不能从源码推定所有面板位置都支持。 |
| 插件布局编排 | [PluginHostNavigationActions / PluginNavigableHostProps L50-76](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/contracts.ts#L50-L76) | 0.18.2 公共 navigation 只有 openAgent、openWorkspace、可选 openBrowser；没有 0.18.3 workspace-layout 编排接口。 |

`PluginWorkspacePanelProps` 含 `workspaceId`、`host`、`theme`、`layout`、`tab` 和 `revision`。`layout.compact` 是宿主紧凑布局，`layout.platform` 为 web/ios/android（[contracts.ts L38-47、L174-201](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/contracts.ts#L174-L201)）。插件必须用 React Native 组件实现触屏布局；桌面 Electron 在该字段仍属于 web，不能据此宣称原生手机验收。

使用 `useWorkspace(workspaceId, selector)` 读取 `directory`，字段与 `projectRootPath` 分开定义（[plugin/contracts.ts L25-65](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/contracts.ts#L25-L65)）。记录未加载时 hook 可返回 null；daemon RPC 可用 `paseo.workspaces.ref(id).refresh()` 核对当前目录（[client/index.ts L183-213](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/client/src/index.ts#L183-L213)）。不要替换为 project root 或 agent cwd。

## RPC、事件与进程

- [server/contracts.ts L12-67](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/server/contracts.ts#L12-L67)：`server.handle` 支持 Zod 约束的 RPC 与 subscription。普通 handler context 只有 `paseo`；subscription context 另外提供 `push(event)` 和 `signal`，断连、取消订阅或插件停止时 signal abort。
- [client/contracts.ts L272-282](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/contracts.ts#L272-L282)：`client.subscribe` 在重连后重订阅，插件停止时释放。重新订阅应重新扫描与发布完整 snapshot，不只依赖断线期间丢失的增量事件。
- [runtime.ts L72](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/server/src/server/plugins/runtime.ts#L72) 定义普通请求超时 `30_000` 毫秒。长扫描、网络 Git 操作和认证等待应使用短 RPC 启动任务后返回 operationId，再通过 subscription 报告进度；由插件管理显式取消和超时。
- [runtime.ts L325-330](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/server/src/server/plugins/runtime.ts#L325-L330) 以 Node fork 启动插件进程，stdio 不提供交互终端。`spawnProcess`、`execCommand`、`terminateProcess` 是公共 server 导出（[server/index.ts L37-38](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/server/index.ts#L37-L38)），[process.ts](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/server/process.ts#L18-L36) 接受 env/cwd/timeout/signal。GitTree 仍须显式指定仓库 cwd、禁用 shell 拼接并限制路径与操作范围。
- 公开 `PaseoApi` 不包含目录文件监听或任意 Git 操作 API，只列 hosts/terminals/workspaces/projects/agents/providers/config 和 observeEvents（[client/index.ts L590-600](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/client/src/index.ts#L590-L600)）。递归发现和本地 Git 状态监听需要插件 server 自行实现，并上报监听受限、扫描遗漏和重连重校准状态。

## 文件、diff 和认证适配

已发布的 `PluginFile` 仅由宿主 file panel 注入，可读取、写入、监听该文件；write 会在内容版本已变化时拒绝（[client/file.ts L8-45](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/file.ts#L8-L45)）。这不能直接充当任意已发现仓库文件的打开 API。公共 navigation 没有 openFile/openDiff，公共 [client/ui.ts](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/ui.ts) 没有 diff、行级暂存或编辑器组件。低级 DaemonClientCore 的文件方法不是 PluginPaseoApi 的公开成员，不能凭私有能力承诺支持。

实现建议：为每个真实仓库路径在 server 调 Git 生成 index/worktree 两组 diff；插件 RN UI 显示文件、块和行选择，通过受版本指纹保护的 patch RPC 操作，冲突文件使用插件内文本编辑与并发写保护。宿主将来公开满足需要的文件/diff 接口时再增加适配层；现阶段不将根 checkout diff 复用为嵌套仓库 diff，也不声称三路合并编辑器已支持。

固定公共 server/client 合同没有通用的 Git credential/SSH askpass 提示桥。插件进程也没有 stdin 交互终端。因此先继承 daemon 的 Git 配置、SSH agent 与 credential helper；需要交互时由插件短时任务与客户端 Modal 提示桥处理，并限制请求生命周期、输出脱敏、超时与取消。无法呈现交互的客户端应及时失败并给恢复步骤。认证验收仍须分别覆盖本地/远程、HTTPS/SSH 和 helper，不能以静态研究代替。

## 持久化与本地化

- `defineSettings` 支持 `scope: "host" | "device"`、version、schema 与 migration（[settings.ts L5-22](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/settings.ts#L5-L22)）。server `registerSettings` 读订阅；client `useSettings` 保存时提供 revision。宿主 settings 文档说明原子验证、冲突拒绝、更新与重载后保留、移除安装时删除（[reference.md settings](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/public-docs/plugins/reference.md#settings-screens)）。host scope 文档天然按 daemon 的安装隔离，内部仍需以 workspaceId 为键保存排除路径与选择、树形/平铺及折叠偏好。凭据不能放此处。
- `tab.state/setState` 是每个 tab 的持久 JSON（contracts.ts L174-180），适合面板临时视图恢复；同一 workspace 的不同位置面板共享偏好应放 workspace 键下，不能仅靠 tab state。
- 固定源码已导出 `defineTranslations`、`useTranslation`、`client.i18n`（[translations.tsx L27-60](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/translations.tsx#L27-L60)）。可提供 en、zh-CN 资源并使用 message reference 注册标题。固定文档某些翻译章节仍标 unreleased，实际采用之前要用 0.18.2 安装与运行验证，不单凭文档措辞判断。

## 制品与隔离宿主恢复命令

清单由 [manifest.ts L25-36](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/server/src/server/plugins/manifest.ts#L25-L36) 验证；至少需要 `id`，本项目 minimum 为 `requirements.paseo: ">=0.18.2"`。入口为 `index.client.tsx` 与 `index.server.ts`，代码分别放 client/server/shared。宿主编译器自行打包双入口，client 是 neutral/es2020、server 是 node/node20（[compiler-build.ts L360-404](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/server/src/server/plugins/compiler-build.ts#L360-L404)）；SDK、React、RN、Zod 和 React Query runtime 由宿主提供。额外依赖才需要明确的准备过程，锁文件必须随仓库交付。

本次 CLI 已核验 `paseo plugin install/reload/remove --home` 和 `daemon run --home` 命令存在。隔离启动所用环境变量经 [config.ts L396-414、L477-492](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/server/src/server/config.ts#L396-L414) 核对：

```sh
PASEO_LISTEN=127.0.0.1:6793 \
PASEO_WEB_UI_ENABLED=true \
PASEO_WEB_UI_DIST_DIR=/Applications/Paseo.app/Contents/Resources/app-dist \
PASEO_RELAY_ENABLED=false \
paseo daemon run --home /tmp/gittree-host-home
paseo plugin install /absolute/path/to/plugin --home /tmp/gittree-host-home --json
paseo plugin reload paseo-gittree --home /tmp/gittree-host-home --json
paseo plugin remove paseo-gittree --home /tmp/gittree-host-home --json
```

这些命令面向临时 home，不修改默认 daemon。真实空面板、Explorer、分栏、断连、重载/移除和手机验收需在执行日志逐项记录，本研究文档本身不将其标为通过。
