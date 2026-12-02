# 原生 Desktop 干净安装与自动恢复补充验收

日期2026-12-02；候选 `c6ec8a4afb1ccb4858898c48e0df5a31a40790fc28b32d01a303fc62b27b06d0`，47个runtime文件。**本候选未通过自动重连，不能将本记录标为全部通过。** 先前60c9的完整Desktop与显式刷新恢复记录保留在[desktop-source-control.md](desktop-source-control.md)，不修改其旧指纹。

## 新隔离环境与结果

新建独立临时Desktop profile及daemon home，未复用原用户配置；daemon0.18.2使用独立loopback端口，客户端为实际`paseo://app`页面。macOS15.7.9/arm64、Electron44.2.0、Chromium152.0.7977.76、shell`/bin/zsh`。源码副本及其祖先目录没有node_modules，也没有依赖链接；真实`plugin add`编译并进入running，安装前后源码均为c6。

[脱敏证据JSON](evidence/phase-6/desktop-c6/acceptance-summary.json)保存实际结果。原生Desktop通过5项：

1. 新workspace入口与紧凑SCM。
2. 单行暂存、只提交index、另一仓库HEAD不变。
3. Commit后Amend，再立即打开Branches，不手动刷新或固定等待；UI待新catalog就绪后创建分支。直接Git读取新分支ref与Amend后HEAD完全一致，随后单独新增未提交内容并完成Stash保存、恢复、Drop。
4. 125提交图分页及第二父提交只读blob比较，index与工作文件不变。
5. 简体中文和宿主实际向右分栏，已加载125行保留。

HTTPS步骤未进入网络操作：独立脚本的`expect`默认5秒，在打开Remote operations前等待控件ready超时。该阈值不是产品SLA；受控服务计数为零，本轮不计认证通过。后续脚本已统一项目UI的15秒expect设置，仍以真实ready条件为准，不用固定sleep代替完成。

## 自动重连失败证据

本项停止的是**实际daemon**，没有使用模拟offline、刷新或页面reload作为恢复操作：

| 事件 | UTC |
| --- | --- |
| 官方CLI确认stopped、pid=null、listen=null | `13:20:54.846Z` |
| 停机期间写入此前不存在的唯一文件及唯一内容 | `13:20:54.847Z` |
| 相同home/端口重新ready | `13:21:00.320Z` |
| 重新ready后等待45秒，唯一文件仍未出现 | `13:21:45.322Z` |

Electron实际观察到2次WebSocket关闭、3次打开；服务端插件为running，客户端仍显示`Plugin stopped: paseo-gittree`并保留旧变更列表，唯一文件row为0。成功条件原本是该行出现且只读diff包含新唯一内容；未满足，因此记录为失败。

固定Paseo0.18.2的`packages/plugin/src/client/rpc-context.tsx`说明：subscription closed/error之后，hook在input改变时才再次订阅；不会自行重试。插件当前只有手动Refresh会改变revision，这与真实失败一致。对应修复及新候选必须重新执行同一无刷新场景，不能引用先前“显式刷新后恢复”作为自动恢复证据。

## 图片与清理

- [Amend及分支/Stash后的原生紧凑SCM](evidence/phase-6/desktop-c6/desktop-compact-scm-after-amend.png)
- [daemon已ready但客户端仍终止订阅的插件区域](evidence/phase-6/desktop-c6/desktop-automatic-reconnect-terminal-error.png)

截图已人工查看，仅插件和样例临时路径；JSON仅存脱敏结论与error message，未复制宿主raw ARIA、账号区或认证答案。失败画面只作问题证据。

`13:24:17.133Z`清理完成：本home的两个本轮workspace归档；核对当时CDP监听者和本次profile后只停止专用Desktop；官方CLI停止新daemon并确认stopped/pid=null/listen=null，专用端口不再监听。原用户App仍运行且未操作。候选c6副本前后指纹一致，保持无node_modules；没有对当前开发源码作修改。

本记录不覆盖之后的GraphModal前景修复、自动订阅恢复修复、实体手机、远程daemon或市场安装。
