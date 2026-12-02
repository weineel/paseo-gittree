# 原生 Desktop 源代码管理与历史验收

2026-12-02；本记录针对阶段6候选 `60c9d407f102af4a2e220ea42b3c4690298b1612c0b26f3d44c7f3e8f78aa104` 的47个runtime文件。该候选之后的修订需要独立差异回归，不得把本记录的旧指纹改成新指纹。

## 实际环境与隔离

| 项目 | 观察结果 |
| --- | --- |
| 系统 | macOS15.7.9、arm64；shell `/bin/zsh` |
| 原生客户端 | 已安装 `/Applications/Paseo.app`，启动日志 `0.18.2` / packaged / arm64；Electron44.2.0、Chromium152.0.7977.76 |
| 自动化目标 | 专用profile `/tmp/gittree-desktop-data`，CDP9394；页面实际协议为 `paseo://app`，未用独立Chrome替代Desktop |
| daemon | Paseo0.18.2，隔离home `/tmp/gittree-host-home`、loopback6793；先核对当前监听进程，未复用旧记录PID |
| 仓库与数据 | 本轮独立 `/tmp` workspace、样例Git仓库和本机受控HTTPS服务；未操作用户业务仓库 |
| 源码 | 主验收前后指纹一致；断连前把同一候选固定到缓存副本，避免工作目录的后续修订影响结果 |

使用文档中的 `PASEO_ELECTRON_USER_DATA_DIR` 隔离机制新开专用实例；只读核对原应用使用其他profile，没有接管、退出或重新启动原应用。`agent-browser` 0.45.0连接遇到Electron不支持 `Target.createTarget`；`doctor` 14项通过后，改用Playwright CDP连接**已经存在的Electron页面**。没有通过修改DOM、React状态或宿主实现伪造入口。

## 已通过场景

独立脚本：[desktop-acceptance.ts](../../scripts/desktop-acceptance.ts)。主流程共6项全部通过，失败列表为空；[脱敏结构化证据](evidence/phase-6/desktop-60c9/acceptance-summary.json)保留版本、指纹、结果和图片SHA-256。

| 场景 | 实际核验 |
| --- | --- |
| 紧凑SCM与入口 | 在原生Desktop新建的非Git workspace打开GitTree，显示紧凑SOURCE CONTROL及各仓库独立控件。 |
| diff行级暂存与提交 | 在一个文件的两条新增行中只暂存一条；直接Git读取index确认另一条未暂存。UI提交后HEAD只包含所选index内容，另一仓库HEAD未改变。 |
| 分支与Stash | UI创建并切到新分支，保存Stash后工作区变干净；恢复后原修改返回；显式核对并Drop该条目，Git确认Stash列表为空。 |
| 分页与父比较 | 实际125提交、多分支和merge fixture；图由50加载到100、125。选择merge第二父提交后读取提交对象中的`main.txt`，与工作目录不同内容区分；历史区无暂存、丢弃或保存操作，Git index和工作文件保持不变。 |
| 中文与真实窄分栏 | 切简体中文，显示125条既有历史；使用宿主实际`Split pane right`，在变窄的原生面板里打开SDK Modal，已加载125条仍保留。没有用浏览器viewport模拟替代这项Desktop分栏。 |
| HTTPS owner认证 | 真实TLS + `git-http-backend`，使用临时CA并开启`http.sslVerify=true`；仅此测试仓库清空继承credential helpers。实际Desktop输入用户名、遮罩密码，发布后直接核对bare远端ref；扫描隔离home未发现受控凭据。答案仅在进程内存，未截图认证提示；临时TLS私钥在结束时删除。 |

本轮认证只验证原生Desktop发起者交互；第二observer隔离没有在Desktop重跑，不能从此前Web结果扩大为本轮覆盖。

## 真实目标断连与恢复

不是模拟offline标志：`13:04:13.912Z`官方CLI确认同一隔离home已`stopped / pid=null / listen=null`；`13:04:21.853Z`同home、原app-dist和6793端口重新ready。Electron实际观察到2次WebSocket关闭、3次打开，daemon worker发生更替。

随后在原生客户端**显式刷新**扫描，再打开并刷新历史，读取新首50条和真实merge节点；HEAD、index tree及工作文件与断连前一致。缓存候选前后指纹仍为60c9。有限的Connecting/Reconnecting/Disconnected文本定位没有命中，因此本记录不声称已验证指定断线提示文案，也不声称无需交互的自动恢复。

## 截图与清理

截图只截插件区域，已人工查看，仅包含样例文件、提交和`/tmp`路径，没有账号、凭据或私人项目：

- [选择性暂存后的diff](evidence/phase-6/desktop-60c9/desktop-selected-line-diff.png)
- [第二父提交只读比较](evidence/phase-6/desktop-60c9/desktop-history-readonly-parent-two.png)
- [中文历史](evidence/phase-6/desktop-60c9/desktop-history-chinese.png)
- [实际窄分栏历史](evidence/phase-6/desktop-60c9/desktop-narrow-split-history.png)
- [真实daemon恢复后的历史](evidence/phase-6/desktop-60c9/desktop-after-real-daemon-reconnect.png)

`13:05:50.599Z`清理完成：本轮5个临时workspace已归档（包括定位脚本入口/菜单时的未完成尝试）；按当时CDP监听进程和专用profile双重核对后只停止隔离App，9394不再监听。再用官方CLI停止probe daemon，确认`stopped / pid=null / listen=null`且6793无监听。原用户App仍在运行，未操作它。仅保留私有候选、profile/home、临时样例和审计供恢复；受控HTTPS服务已关闭。

## 边界

此60c9候选在准备好的依赖环境验证。把纯源码缓存直接安装时，0.18.2宿主发现`@getpaseo/client`的type import无法解析；为固定旧候选完成断连复验，缓存仅链接既有锁定node_modules，runtime字节不变。此项**不构成无node_modules的公开Git制品安装验收**；后续修订的type import修复和干净安装须另行验证。

未覆盖：本记录之后的最终候选、真实手机、远程daemon、Git SSH认证、官方市场安装/更新。旧宿主入口探针另见[desktop-host-probe.md](desktop-host-probe.md)，不能将探针或这份旧候选记录扩大为全部Goal完成。
