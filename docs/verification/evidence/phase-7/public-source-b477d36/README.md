# 公开固定 Git 提交交付验收

2026-12-02，公开仓库 [weineel/paseo-gittree](https://github.com/weineel/paseo-gittree) 的固定提交 [`b477d36d590c3df2abe12cdf1cf4a427c979d652`](https://github.com/weineel/paseo-gittree/commit/b477d36d590c3df2abe12cdf1cf4a427c979d652) 完成真实公开源码交付验收。`scripts/public-source-acceptance.mjs` 实际退出码为 0；真实 Paseo 0.18.2 的两项 UI 用例串行 **2/2 通过、0 跳过、0 失败，15.7 秒**，每项仅一次尝试。

## 获取与安装

匿名获取使用新建空 HOME / XDG_CONFIG_HOME，隔离调用方 Git 配置和 scope 环境变量，禁用 credential helper、askpass 和终端交互，没有读取或使用发布身份凭据。取得的 commit 精确为上述固定 SHA，Git tree 为 `a3957c1839116e9cf9ffdea35d93be51bb036426`。

独立私有 daemon 首次直接通过 `git:https://github.com/weineel/paseo-gittree.git --ref b477d36d590c3df2abe12cdf1cf4a427c979d652` 安装，没有先安装开发插件预热（`developmentPluginPrewarmed=false`）。脚本在 UI 前后均核对真实宿主插件为 `running`、来源为该 direct Git remote、非 registry 来源，`installation.currentRevision` 等于固定 SHA，managed checkout 位于本次私有 daemon home 内且路径未变。获取副本和宿主管理副本均没有 `node_modules`、祖先开发依赖、额外 runtime 文件或符号链接。

[public-source-summary.json](public-source-summary.json) 记录源目录前后、匿名获取副本前后和安装副本前后共六处 47 文件指纹一致，均为 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`。这是此前冻结 cde runtime 的公开固定提交交付，不以公开提交 SHA 代替文件指纹核对。

## 真实用例与清理

[acceptance-summary.json](acceptance-summary.json) 记录 Source Control 十二步全部完成：真实非 Git workspace 入口、MM 分组、视图与偏好、搜索及多仓库选择、选定行暂存/取消暂存、目录范围、外部修改后的过期 diff 拒绝、文件级旧指纹拒绝、未跟踪文件删除提示及取消、跨目录 rename 保护、明确确认后删除及重载恢复。另一项紧凑布局用例通过，实际提交区高度 84 px、侧栏宽度 380 px，见 [compact-workflow-layout.json](compact-workflow-layout.json)。

[cleanup.json](cleanup.json) 与公开交付摘要均记录本次独立 daemon 为 `stopped`，PID/listen 为 null。本目录仅复制这四份结构化安全摘要，没有复制原始私有 Playwright reporter、认证答案、capability、私钥或账号侧栏资料。

本记录是 macOS Chromium 驱动真实已安装 Paseo 宿主的公开固定 Git 源安装验收。它不等于官方市场审核、市场可见、市场全新安装或更新通过，也不替代实体手机、远程 daemon 与原生 Desktop 的独立记录；Goal 尚未完成。
