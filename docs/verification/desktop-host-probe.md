# Paseo 0.18.2 真实桌面宿主探针验收

日期：2026-12-02。此记录验证发布版 Desktop 的插件入口、workspace 上下文和手动布局；它不是 GitTree 功能验收、真实手机验收或市场安装验收。

## 环境与隔离

| 项目 | 实际值 |
| --- | --- |
| OS | macOS 15.7.9，Build 24G830，arm64 |
| Desktop | `/Applications/Paseo.app`，Info.plist 与启动日志均为 `0.18.2` |
| daemon | 复用此前建立的隔离 0.18.2 daemon，`127.0.0.1:6793`，home `/tmp/gittree-host-home` |
| Desktop 独立数据目录 | `/tmp/gittree-desktop-data` |
| CDP | `127.0.0.1:9394`，隔离 app PID `4944`（仅本次进程号） |
| 自动化 | agent-browser `0.45.0`，独立 session `gittree-desktop-7cb7444a171c` |
| 非 Git workspace | `wks_ee3d8e633c723794`，`/tmp/gittree-non-git-workspace` |
| 探针 | `/tmp/gittree-host-probe`，SDK 0.18.2，运行时插件 ID `gittree-host-probe` |

先检查固定 [Paseo main.ts](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/desktop/src/main.ts#L302)：`PASEO_ELECTRON_USER_DATA_DIR` 在 single-instance lock 前设置 userData，可让同一发布版运行隔离实例。再检查 [daemon-manager.ts](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/desktop/src/daemon/daemon-manager.ts#L271)：daemon home 来自环境；已有同版本 running daemon 直接复用，版本不匹配的重启策略另有条件。没有关闭用户原 app，也没有重启原 daemon。

实际启动命令：

```sh
PASEO_HOME=/tmp/gittree-host-home \
PASEO_ELECTRON_USER_DATA_DIR=/tmp/gittree-desktop-data \
/Applications/Paseo.app/Contents/MacOS/Paseo --remote-debugging-port=9394
agent-browser --session gittree-desktop-7cb7444a171c connect 9394
```

启动日志确认 `version: '0.18.2'`、`isPackaged: true` 和强制 userData 路径。验收前后 `lsof -nP -iTCP:6793 -sTCP:LISTEN` 均为同一隔离 daemon PID `99812`，没有因 Desktop 测试替换该 daemon。以上 PID 仅作本次证据，恢复时应重新从端口核对，不能直接复用旧 PID 操作。

## 操作及结果

探针使用 0.18.2 的 `addWorkspacePanel`，`locations: ["workspace", "explorer"]`，以及 `useWorkspace(workspaceId, selector)` 显示 directory/name/projectKind。它没有依赖 0.18.3 布局 API。

| 验收项 | 实际操作与结果 |
| --- | --- |
| 非 Git workspace 入口 | 从 workspace 空面板点击 `GitTree Probe`，成功显示探针。正文为 workspace 名称、`Directory: /tmp/gittree-non-git-workspace`、`Kind: non_git`、`Compact: false`。没有把非 Git workspace 拒之门外。 |
| 向右分栏 | 点击面板 `More actions` → `Split pane right`，新增右侧空面板，再点击该面板的 `GitTree Probe`，两份探针并存。 |
| Explorer | 点击 `Open Explorer sidebar` → Explorer `New tab` → `GitTree Probe`，右侧 Explorer 成功挂载第三份探针；其 directory 与 workspace 两份相同。 |
| 向下分栏 | 在左侧 workspace 面板 `More actions` → `Split pane down`，新增下方面板，再打开 `GitTree Probe`；三个 workspace 面板与一个 Explorer 面板共四份探针并存。 |
| 关闭与重开 | hover Explorer 的探针标签后点击其 `Close`，该标签关闭，其他三份仍在；从 Explorer 新标签菜单重新打开成功。关闭按钮要先 hover，未 hover 时点击会被标签文本覆盖。 |
| renderer 重载 | `agent-browser ... reload` 后等待探针正文，读取可见 DOM 计数：`probeCount: 4`、正确 directory 文本 `directoryCount: 4`、`document.hidden: false`。布局和 workspace 上下文恢复。此操作没有重启 daemon。 |

三面板阶段读取探针标题的实际 DOM 几何位置为 `(24,96)`、`(464.5,96)` 和 `(904,60)`，对应左右 workspace 分栏与右侧 Explorer。后续四实例阶段只计数探针自己的文本，不采集账号区内容。

## 自动化限制与处理

独立 Electron 刚启动时 `document.hasFocus()` 为 true，但 `document.hidden` 为 true。宿主菜单能进入 accessibility tree，布局测量仍停在屏幕外 `(-9994,-9994)`，真实点击因 viewport 外被工具拒绝；此时不能据菜单存在声明分栏验收成功。运行 `agent-browser doctor` 未发现工具故障。

通过 `lsof` 先确定 CDP 9394 归属的精确 PID，然后只将该隔离进程置前：

```sh
osascript -e 'tell application "System Events" to set frontmost of (first process whose unix id is 4944) to true'
```

置前后 `document.hidden: false`，菜单测量恢复，随后所有分栏均通过真实鼠标点击完成，没有修改 DOM 样式、React 状态或注入宿主功能。该问题是本次后台窗口自动化条件，尚不能据此判断发布版前台菜单存在产品缺陷。

## 脱敏证据与剩余范围

先通过宿主真实 UI/快捷键收起主侧边栏，再保存 `/tmp/gittree-desktop-host-panels.png`，并人工查看确认图中只有样例 workspace 与 `/tmp` 路径，没有账号、令牌或私人项目。SHA-256 为 `869cc6607ddb53b88b45233720f8aa4d6f12ae2a40d63722cc18794e01d455f9`。该图展示两 workspace 面板加 Explorer，属于宿主能力证据，不可作为 GitTree 成品市场截图。临时截图尚未作为仓库长期资产提交；未将包含真实账号的 raw snapshot 写入文件。

尚未覆盖：真手机、远程 daemon、认证、GitTree 功能、探针卸载/重装与独立 app 完整退出后重启。此次验证了 renderer 重载，不将它扩大为 app 或 daemon 重启验收。探针和隔离 app 暂留供后续验收复用；清理应先结束独立浏览器 session，再在核对 PID/userData 后只退出隔离实例，不影响原 app 或 daemon。隔离 daemon 的最终清理由创建它的主执行者统一完成。
