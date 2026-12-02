# 最终候选的真实 Paseo Desktop 验收

2026-12-02 UTC，冻结候选 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00` 在实际安装的 Paseo Electron Desktop 0.18.2 中完成六项核心场景和独立的真实 daemon 自动恢复专项。两次有效运行各自从47个 runtime 文件建立干净副本，副本及其父目录均无 `node_modules`，由实际宿主编译、安装并运行；源码与安装副本前后指纹均一致。

本记录仅覆盖 macOS 原生 Desktop 和本地真实 daemon。浏览器/CDP 是测试驱动，页面实际来自 `paseo://app`，不是以 Chrome 网页结果代替原生壳。真实手机、远程 daemon、SSH 认证、市场审核及实际上架不在本记录的通过范围内。

## 环境与证据

| 项目 | 实际值 |
| --- | --- |
| 操作系统 | macOS 15.7.9 arm64 |
| App / daemon / CLI | Paseo 0.18.2 |
| Electron / Chromium | 44.2.0 / 152.0.7977.76 |
| 页面协议 / shell | `paseo://app` / `/bin/zsh` |
| App | `/Applications/Paseo.app` |
| 测试驱动 | 独立临时 profile、loopback CDP，Playwright CDP fallback |
| 主题观察 | 插件实际背景 `rgb(255, 255, 255)`；未切换宿主主题 |

执行脚本为 [desktop-host.mjs](../../scripts/desktop-host.mjs) 和 [desktop-acceptance.ts](../../scripts/desktop-acceptance.ts)。agent-browser 先前对本机 Electron 的 `Target.createTarget` 返回不支持，因此本次沿用已记录的 CDP fallback。所有截图只截插件局部，并已人工查看；图片中只有本次 `/tmp` 样例仓库，没有私人账号、真实项目或认证答案。未保存全页 AX dump、网络帧或认证弹窗截图。

长期证据目录为 [desktop-cde](evidence/phase-6/desktop-cde/SHA256SUMS)，每个 JSON 和图片均有 SHA-256。

## 六项核心场景

核心运行位于私有临时 scope `paseo-gittree-desktop-host-2vdn2s`。六项均实际通过，随后恢复步骤被错误的测试断言中止，不能将该次运行称作完整恢复通过。原始结构化结果保留在 [core-run.json](evidence/phase-6/desktop-cde/core-run.json)。

1. 从干净副本安装，实际宿主返回插件 `running`，在原生 workspace 打开 GitTree。
2. 在同一文件的两条新增行中仅暂存选定一行；提交只使用该仓库 index，未暂存行与另一个仓库 HEAD 保持正确。
3. 提交后 amend，立即打开 Branches 并创建分支。真实 Git 核对新分支 ref 等于 amend 后 HEAD，而非旧 HEAD；随后 stash save、restore、drop 全流程通过。
4. 读取真实125次提交 fixture，以50、100、125分页；选择 merge 的第二父提交，读取对应历史 blob。实际前景命中检查通过，历史文件没有写操作，仓库状态前后不变。
5. 切换简体中文，经宿主真实 `Split pane right` 进入较窄分栏，保留已加载125行历史。
6. 使用本次受控 HTTPS Git 服务，TLS 校验保持开启；在原生客户端 owner job 中输入用户名与遮罩密码并 publish。真实 remote ref 匹配本地 HEAD，服务记录1次 challenge、2次 authenticated、0次 backend error；检查 daemon home 的37个文件，未发现受控认证答案。答案仅存在于本次内存，测试关闭 transport 并删除私钥。

Amend 前 HEAD 为 `b64104c02339c8c9197ab081defc04056c69e851`，amend 后和新分支 ref 均为 `0bd4ee6592465f71cdeb199ee8393f93a3357013`。

局部截图：

- [紧凑 SCM 与 amend 后分支](evidence/phase-6/desktop-cde/desktop-compact-scm-after-amend.png)
- [单行暂存后的 working diff](evidence/phase-6/desktop-cde/desktop-selected-line-diff.png)
- [历史首屏](evidence/phase-6/desktop-cde/desktop-history-first-page.png)、[第二父提交的只读文件](evidence/phase-6/desktop-cde/desktop-history-readonly-parent-two.png)
- [中文125行历史](evidence/phase-6/desktop-cde/desktop-history-chinese.png)、[实际较窄分栏](evidence/phase-6/desktop-cde/desktop-narrow-split-history.png)

## 真实停机与自动恢复

恢复专项使用另一份同指纹干净安装和独立 home/profile，scope 为 `paseo-gittree-desktop-host-xxJu4q`，实际退出码为0。该专项只验证宿主入口和恢复，没有重复执行上述六项核心或声称重新执行认证。[recovery-run.json](evidence/phase-6/desktop-cde/recovery-run.json) 保存原始结果。

| UTC 时间 | 实际事件 |
| --- | --- |
| 14:28:42.550 | CLI stop 后核对 daemon `stopped`、PID 为 null |
| 14:28:42.551 | 在停机期间写入此前不存在的唯一 marker 文件和内容 |
| 14:28:42.555 | 使用原 caller environment 与本次私有 Paseo 配置启动 daemon |
| 14:28:45.528 | 新 daemon 实际 ready，worker PID 与旧实例不同 |
| 14:28:45.843 | GitTree 自动出现新文件 |
| 14:28:46.781 | 打开 diff 读到唯一内容，草稿保留且 Commit 按钮恢复可用 |

停机期间 Commit 写按钮被禁用、旧 Watching 状态消失，草稿仍保留。全程没有点击 Refresh 或在停机后 reload；专项脚本没有发起任何写 job，也未出现认证弹窗。新内容见 [自动恢复后的新文件 diff](evidence/phase-6/desktop-cde/desktop-automatic-reconnect-fresh-diff.png)。Git 状态观察器单独关闭 optional locks；被测 daemon 的环境没有注入这一测试观察设置。

## 清理与限制

核心运行的 [core-cleanup.json](evidence/phase-6/desktop-cde/core-cleanup.json) 证明专用 App 已停止，daemon 为 `stopped`，PID/listen 均为 null；未向无关进程发送信号。由于错误断言发生在 daemon 已停之后，该 scope 的 workspace archive 调用失败，私有临时 home 和审计数据保留，未为归档再启动实例。恢复专项的 [recovery-cleanup.json](evidence/phase-6/desktop-cde/recovery-cleanup.json) 证明 workspace 已 archive，专用 App/daemon 已停止，PID/listen 为 null，清理于14:28:47.821 UTC完成。两次运行都未操作用户原 App 或默认 daemon。

以下限制保留为未验证，不扩大通过结论：

- 原生窗口 wide → narrow → wide 尺寸切换未完成。macOS `osascript` 缺辅助功能权限，Electron CDP 的 `Browser.getWindowForTarget` 不受支持；可选 main-inspector 启动也未得到页面。已停止这些尝试，没有要求更改系统权限，也没有把 viewport 模拟记作真实窗口变化。真实宿主分栏变窄已经验证，但与窗口尺寸切换不同。
- 本轮实际观察浅色背景，没有切换宿主浅/深主题或验证两种主题对比。
- 初次恢复脚本错误地要求草稿 textarea 在离线时禁用。产品允许离线编辑草稿，实际写动作按 availability 禁用。更正测试后仅运行恢复专项，未修改插件 runtime，也未将该错误归类为产品失败。

两次早期 harness 阻断和错误断言均保留在 [harness-limitations.json](evidence/phase-6/desktop-cde/harness-limitations.json)。旧候选 [60c9](desktop-source-control.md) 与 [c6](desktop-source-control-c6.md) 的历史结果保持原指纹；本轮通过不覆盖或改写其失败记录。

复验需要显式设置 `GITTREE_DESKTOP_ACCEPTANCE_GATE=1`、冻结候选路径和 `GITTREE_DESKTOP_EXPECTED_FINGERPRINT` 后运行 driver；`GITTREE_DESKTOP_RECOVERY_ONLY=1` 只执行恢复专项。driver 拒绝接管已占用的专用 CDP 端口，建立自己的临时 home/profile，最后通过正确 home 的 CLI stop 和新鲜进程身份检查清理。
