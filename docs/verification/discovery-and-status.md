# 仓库发现与本地状态验收

日期：2026-12-02。Node 24.22.1，Git 2.39.5 (Apple Git-154)，macOS，Paseo 客户端/daemon/SDK 均0.18.2。

## 自动化覆盖

- discovery：真实临时仓库覆盖所有层级、hidden/ignored/node_modules、嵌套、已初始化submodule、多个worktree、父worktree、裸仓库及其范围内worktree、链接边界、真实路径去重、排除、corrupt marker、渐进扫描、取消、无权限、重新扫描新增/移除。实际mode-000权限测试通过，另有注入EACCES的确定性测试。
- status：真实Git状态覆盖同文件index/worktree、rename双路径、空格/换行/Unicode/BOM文件名、删除、unborn/detached、ahead/behind、merge/rebase/cherry-pick/revert冲突、worktree独立index；无效协议拒绝。状态读取不写index，不fetch。
- refresh：真实递归FSEvents覆盖新建/外部子进程写入/删除；注入测试覆盖错误、null rename、连续事件有界去抖、根更新、失效路径恢复、abort/close和告警恢复通知。
- `npm run check` 2026-12-02正常权限运行，先48/48通过，整合告警恢复与6项scan测试后55/55通过；其后新增scan告警恢复第7项单模块7/7通过。类型检查与双端构建通过。
- 受限沙盒内原生FSEvents无法收到创建事件，47项时1项失败；正常权限同套真实事件测试通过。没有将注入事件视为原生监听验证，也没有跳过该项让检查变绿。

## 真实宿主UI

- 测试workspace：`/tmp/gittree-normal-workspace`。初始发现根仓库，显示realpath `/private/tmp/...`、分支和clean状态。
- 在宿主之外新建 `src/deep/change.txt`，不用手动刷新，面板自动显示该路径及未暂存计数1。
- `git init /tmp/gittree-normal-workspace/.hidden/deep-repository`，无需手动刷新，面板自动由仓库1变为2；新增仓库默认未加入用户已保存的选择。
- 点击新仓库checkbox，两个仓库独立显示状态；发现RNweb旧accessibilityState没有映射aria-checked后，补充公开aria-checked属性，真实snapshot核验checked=true。
- UI排除输入保存 `.hidden`，扫描回到仓库1，并明确显示 `Skipped by an explicit workspace exclusion`。排除仅控制发现范围，不偷偷过滤父/根仓库Git自身状态。
- 重载插件后排除与选择恢复。
- `paseo daemon restart --home /tmp/gittree-host-home --json` 实际重启隔离worker（supervisor保持），浏览器自动重连并恢复扫描、仓库状态与偏好；原daemon未操作。

## 边界

还没有diff、选择性暂存、Git工作流、历史图或成品跨端验收。此记录不是实体手机、远程daemon或认证验收。仓库刷新fingerprint只用于显示更新，不用作后续破坏性操作授权。
