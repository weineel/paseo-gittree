# 真实 Paseo 0.18.2 Web 宿主探针

日期：2026-12-02；macOS；安装客户端和 daemon 均 0.18.2。浏览器使用专用 agent-browser session，打开安装包自带 `app-dist`，不是模拟的插件 standalone harness。

## 环境与操作

- daemon home `/tmp/gittree-host-home`，loopback `127.0.0.1:6793`；原 daemon 未重启、未变更。
- 固定源码 `7762ce06398a365a31befd507da9319d0175b6b6`；探针由 `paseo plugin init /tmp/gittree-host-probe --id gittree-host-probe --json` 生成，SDK 0.18.2，typecheck 通过。
- 默认隔离配置全局关闭插件。安装后状态 `disabled`，reload 明确报 `Plugins are globally disabled`。仅在隔离 home 执行 `paseo daemon config set pluginsEnabled true --home /tmp/gittree-host-home`；ready 后 `plugin ls` 状态为 `running`，不是空白成功。
- `paseo workspace create --home /tmp/gittree-host-home --isolation local --path /tmp/gittree-non-git-workspace --title 'GitTree non-Git fixture' --json` 成功；workspace ID `wks_ee3d8e633c723794`。
- 实际点击 workspace 的新标签菜单 → GitTree Probe，面板文字为 `Directory: /tmp/gittree-non-git-workspace`、`Kind: non_git`、`Compact: false`。
- 实际点击 Open Explorer sidebar → Explorer 新标签 → GitTree Probe，主区域和 Explorer 同时显示正确 workspace 目录；非 Git workspace 未被入口拦截。

## GitTree 骨架验证

- 安装当前项目：`paseo plugin add <project-root> --home /tmp/gittree-host-home --json`（原个人项目路径已脱敏）；状态 `running`。双端源码经过真实宿主编译。
- 工作区新标签 → GitTree；真实 RPC `workspace.context` 显示 `Workspace connected`、`/tmp/gittree-non-git-workspace` 和 `git version 2.39.5 (Apple Git-154)`。
- 静态类型检查发现 daemon DTO 字段为 `workspaceDirectory`，不同于 client snapshot 的 `directory`；已修正并重载后核验，不使用 projectRootPath 回退。
- 点击简体中文后显示“工作区已连接”；`plugin reload paseo-gittree` 后仍为中文，验证 host settings 持久化。
- 此时面板明确显示“仓库发现正在开发，尚未执行扫描”，尚不代表功能完整。

## 骨架生命周期与普通 Git 工作区

- `plugin remove paseo-gittree` 返回 disabled，源码目录仍保留；同一路径再次 `plugin add` 返回 running。
- 临时 `git init /tmp/gittree-normal-workspace`，创建 `wks_f2ca1fb325c693d9`，UI 新标签打开 GitTree；显示 `/tmp/gittree-normal-workspace`、`Workspace connected` 和正确 Git 版本，不复用上一个 workspace 的目录。
- `npm run typecheck && npm test && npm run build` 通过；13项真实隔离进程/Git测试覆盖 hooks、并发队列、锁保留、取消/超时、输出限制与凭据脱敏。

## 证据边界

本记录证明真实安装的 0.18.2 Web 宿主可以安装、编译并打开非 Git workspace 和 Explorer 插件面板，以及骨架 RPC 和持久偏好；不是实体手机、远程 daemon、认证、完整 Git 功能或市场验收。

真实桌面分栏另见 [desktop-host-probe.md](desktop-host-probe.md)。未落盘含账号的原始 accessibility snapshot。市场截图将来自完成后的实际 GitTree 界面。
