# Git 工作流、冲突及认证验收

2026-12-02，阶段 5。依据 [执行入口](../../GOAL.md) 和[工作流设计](../design/git-workflows.md)。本文件记录实际测试，不将测试矩阵或设计视为通过。

## 冻结候选的整合检查

环境：macOS 15.7.9、Node 24.22.1、Apple Git 2.39.5、OpenSSH 9.9p2 / LibreSSL 3.3.6；已安装的 Paseo daemon、Web 客户端和 SDK 均为 0.18.2。`npm run check` 在正常系统权限下执行：类型检查通过，**190/190 测试通过、零跳过**（70.954 秒），客户端与服务端构建通过。受限沙盒的文件事件、进程或网络限制不能替代正常环境的结果。

阶段 5 新增专项包含：26 项 workflow、7 项 conflict、17 项 RPC replay、12 项 auth；同时重跑原有 discovery/status/diff/changes 与 runner/job 检查。临时 Git 仓库、裸远端、hooks、HTTPS 服务和 SSH 服务均由测试创建，不对用户业务仓库执行破坏性操作。

| 范围 | 实际覆盖 |
| --- | --- |
| 提交与 amend | 只提交 index；unborn 智能提交明确确认；逐文件失败后停止 commit；过期内容和额外外部暂存拒绝；hook 失败保留现场；amend 说明、HEAD 校验和 author 保留 |
| 分支与 stash | 创建、切换、重命名、安全删除；未提交变更和 worktree 占用保持 Git 的拒绝行为；stash index/工作目录/未跟踪范围、apply 保留 stash、selector/OID/list token 过期拒绝 |
| 远端 | 实际临时裸远端发布 upstream、Fetch、Push；Pull 遵循 merge/rebase/ff-only 配置；拒绝 interactive/脏仓库 autostash；Sync 的 Pull 失败或取消后 Push 为 skipped；拒绝 force/mirror 配置，不降级为强推 |
| 操作恢复 | merge、rebase、cherry-pick 的真实冲突及 Continue/Abort；merge cherry-pick mainline 显式选择；恢复外部 revert，但没有主动 revert 入口；取消后重读状态，不自动回滚 |
| 冲突编辑 | 精确字节/index 指纹；保存不暂存、不 Continue；显式 Mark resolved；missing 重建保留 executable mode或确认采用删除；binary/large/symlink/submodule 说明限制；批量逐项失败保留结果与外部锁 |
| 并发和重放 | common Git directory 内跨 worktree 串行；preview 一次启动；传输响应丢失后恢复原 job；scope、expires、容量拒绝；save/delete 独立 requestId 区分传输重试和新的用户意图 |

RPC 响应丢失在 typed handler 边界模拟，不是实际断网验收。恢复映射在 JobService 的有效保留窗口内可用；完成后的 job 保留十分钟。恢复窗口过后重新核对实际仓库状态，不自动重发 commit/push。文件快照校验不替代 Git 自己的外部锁。

## 本地受控认证

认证与 runner/job 最终专项 **45/45 通过**（11.389 秒，零跳过），随后已纳入上述 190 项整合检查。认证优先使用 daemon 现有 Git、SSH、agent 和 credential helper；只在 Git 请求交互时，将提示交给当前操作持有者。

- 真实 Node HTTPS 服务调用 `git-http-backend`，使用受信任的临时 CA 和 SAN 校验；没有关闭 TLS 校验。Basic 用户名/密码 askpass 成功；配置的既有 credential helper 成功且没有额外提示。
- 真实高端口 OpenSSH 9.9p2：首次 host-key 未回答时到期拒绝且不创建 known_hosts；核对完整目标和 SHA-256 指纹后显式接受，再输入临时加密私钥 passphrase，`ls-remote` 成功。自建 ssh-agent 加载该临时密钥后 Git 无额外交互。changed key 失败且原 known_hosts 保持原样。
- SSH launcher 与完整固定格式共同决定 host-key 确认；只包含关键词、未知或不完整的确认不推测为“信任”。未知/本地化 SSH 提示会失败，并给出在 daemon 上核验和配置 known_hosts 的恢复方式。
- 独立 Unix socket 会话、随机操作 capability、单次回答、owner 订阅断开撤销、超时、取消、动态答案脱敏和清理均有测试。临时 ssh-agent、sshd 残留检查为零。
- 回答仅在当前客户端内存、RPC 传输、内存 IPC 和 Git/SSH helper 标准输出中流转；插件不将其写入偏好或临时文件。认证实例强制启用 Git trace redaction。用户自行配置的外部 credential helper 的存储及调试日志由该 helper 决定。

0.18.2 公共 handler 没有可验证的 caller client ID，因此当前操作使用不广播的 job capability 和发起客户端的订阅通道。不得把它描述为宿主提供的账号级认证隔离。未知 capability 不能读取或回答提示；其他普通客户端不收到它。

## 真实 Paseo Web 交互

专项使用真实安装的 0.18.2 daemon 和 bundled Web 客户端，Chrome 158.0.8127.91；没有 mock 插件 RPC。

- Git 工作流 9 个大步骤调试通过，包含独立草稿、智能提交、amend、分支、stash、integration 和真实裸远端。首次运行时源码并行变化，harness 正确返回失败；该次不作冻结验收。
- 冲突专项 7 步通过：dirty close 确认；stale Save 保留磁盘和草稿；真实 Git 读取受控阻塞期间禁止编辑；Save 后仍 unmerged；stale Mark 和确认后的外部修改拒绝；显式 resolve 后 Continue 产生实际双 parent merge commit。该次 runtime 指纹 `030625639b8beef683bb26602137145c4898f7e65cebcef92e046d35f5b16024` 前后一致。
- HTTPS 认证专项 4 步通过：取消后裸远端没有 ref；再次 Publish 经 username/password 两个提示，密码输入为 `type=password`，实际远端 ref 与本地 HEAD 一致并设置 upstream；第二个独立 BrowserContext 的 80 个实时及 reload replay 接收帧没有 authPrompt 或受控凭据；owner 的 108 个接收帧不回传回答。daemon home 检查 37 个文件，没有受控凭据。该次 runtime 指纹 `1d238cdc04e4e3e37bf98056d5d77fb690cf0b2f3026eb181259335bafee6aa2` 前后一致。

专项证据原始目录分别为 `/private/tmp/paseo-gittree-ui-iLzRhd/artifacts` 与 `/private/tmp/paseo-gittree-ui-hlyqbi/artifacts`；两个 fixture 均核验 daemon 已停止。没有保留认证回答、原始网络帧、trace、storage state 或整页截图。

最终 `node scripts/ui-host.mjs` **5/5 通过**（约 2.5 分钟），覆盖 **33 步**：12 步 Source Control、1 个长任务、9 步工作流、7 步冲突、4 步认证。真实 slow clean filter 耗时 33.528 秒，超过 30 秒时 UI 仍跟踪 busy，最终 4 个文件的 index 内容正确。runtime SHA-256 `1d238cdc04e4e3e37bf98056d5d77fb690cf0b2f3026eb181259335bafee6aa2` 前后一致，`cleanup.json` 为 stopped / pid null。原始证据 `/private/tmp/paseo-gittree-ui-k5mmBB/artifacts`；可公开摘要和裁剪截图存放于 [evidence/phase-5](evidence/phase-5/)。截图只作对应 UI 证据，最终市场素材将在阶段 6 完成布局后重新采集。

## 剩余范围与恢复

这些结果证明本地真实 Git/SSH/HTTPS 与 Web 客户端行为，不代替原生 Desktop 完整工作流、真实手机、远程 daemon 或市场安装验收。Linux 远程环境准备见[远程记录](remote-environment.md)。用户表示有 Android／鸿蒙手机，随后明确“先不验收了”；暂停该项设备安排，继续其他工作。真实手机仍是 GOAL 的未完成条件，不能以模拟视口或本地 Web 结果替代。

Windows 认证 IPC 尚未实现或验收，当前明确拒绝该认证桥，不能声称 Windows 支持。Git 自身的身份、签名、hook 或 helper 故障须在相同 daemon 环境修正后重新操作；插件保留仓库现场，不绕过 hooks/签名、不清理外部锁、不自动强推。认证取消不是撤回已经到达远端的写入，网络不确定时先核对 ref。
