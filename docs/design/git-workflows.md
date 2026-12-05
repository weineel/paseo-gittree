# Git 工作流与当前客户端认证桥

2026-12-02。本文是阶段 5 的实现设计，依据 [GOAL.md](../../GOAL.md) 的既定范围；不是实现报告或认证验收记录。阶段 4 真实宿主验收通过后才能开始依赖它的实现。本文不增加 reset、强制推送、交互式 rebase 或 worktree 创建/删除入口。

## 来源与版本

- Paseo 固定 `7762ce06398a365a31befd507da9319d0175b6b6`，SDK `0.18.2`，见[宿主合同](../research/paseo-0.18.2.md)。普通插件 RPC 默认超时 30 秒；公共 handler context 只有 `paseo`，subscription context 才提供 `push` 和 `signal`。因此长任务与提示不能挂在一次普通 RPC 上，也不能假设插件能读取宿主认证过的 caller client ID。[runtime.ts L72](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/server/src/server/plugins/runtime.ts#L72)、[server/contracts.ts L12-67](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/server/contracts.ts#L12-L67)
- VS Code 固定 `8a14f0cc1b08d531eb83255ea3764ae22aa932b5`。其 askpass 是专有 IPC 与 VS Code 输入框的组合；不能直接用作 Paseo API。根许可 MIT，若以后复制或实质改编代码须保留版权及许可；本文只研究行为。[askpass.ts L24-49、L68-159](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/askpass.ts#L24-L49)、[MIT](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/LICENSE.txt)
- Git 命令合同固定读取官方 `git/git` 的 `v2.39.5/Documentation`，与本机此前记录的 Apple Git `2.39.5` 功能基线相符。执行时仍记录 daemon 实际 `git --version`；不将新版在线手册新增默认行为套到旧 Git。源码副本位于 `/tmp/gittree-git-2.39.5-docs`，固定链接可恢复。OpenSSH 环境行为另核对其[官方手册](https://man.openbsd.org/ssh.1#ENVIRONMENT)，支持范围要随实际 daemon 的 `ssh -V` 验证。

本次研究 shell 复核为 `git version 2.39.5 (Apple Git-154)`、`OpenSSH_9.9p2, LibreSSL 3.3.6`。这只确认该 shell 的工具版本，不代替真实 daemon 启动环境或认证实测。

## 数据合同和执行边界

客户端继续只传 live scan 发现的 `repositoryId`、类型化 action 和用户输入。server 每次通过 workspace 身份、真实 root、gitDirectory 重新解析目标。分支和 ref 必须通过 Git 验证；不能把客户端字符串当成 argv 选项或 shell。以下是合同草案，具体 Zod 名称可随代码组织调整：

```ts
type GitAction =
  | { kind: "commit"; message: string; stageAllToken?: string }
  | { kind: "amend"; message: string; rewriteToken: string; stageAllToken?: string }
  | { kind: "branch.switch"; branch: string; expectedOid: string }
  | { kind: "branch.create"; name: string; startOid: string; expectedHead?: string; checkout: boolean }
  | { kind: "branch.rename"; branch: string; name: string; expectedOid: string }
  | { kind: "branch.delete"; branch: string; expectedOid: string }
  | { kind: "stash.save"; message: string; includeUntracked: boolean }
  | { kind: "stash.restore"; selector: string; oid: string; restoreIndex: boolean; listToken: string }
  | { kind: "stash.drop"; selector: string; oid: string; listToken: string }
  | { kind: "merge"; commitOid: string }
  | { kind: "rebase"; upstreamOid: string }
  | { kind: "cherry-pick"; commitOid: string; mainline?: number }
  | { kind: "fetch"; remote?: string }
  | { kind: "pull" }
  | { kind: "push" }
  | { kind: "publish"; remote: string; localBranch: string; remoteBranch: string }
  | { kind: "sync" }
  | { kind: "continue"; operation: "merge" | "rebase" | "cherry-pick" }
  | { kind: "abort"; operation: "merge" | "rebase" | "cherry-pick" };

type OperationState =
  | "queued" | "running" | "needs_input" | "needs_resolution"
  | "succeeded" | "failed" | "cancelled";

type Operation = {
  id: string;
  repositoryId: string;
  action: GitAction["kind"];
  state: OperationState;
  phase: "preflight" | "git" | "stage-all" | "pull" | "push" | "refresh";
  steps: Array<{ name: string; state: "pending" | "running" | "succeeded" | "failed" | "skipped" }>;
  error?: { category: string; message: string };
  status?: RepositoryStatus;
  statusError?: string;
};
```

“从当前 HEAD 创建分支”的界面传 `expectedHead`（完整 40/64 位 OID）；预览时若当前 HEAD 已变化则拒绝并要求刷新。该字段可选，不将任意显式 `startOid` 请求强制限制为当前 HEAD；执行前仍重新校验完整 workflow 指纹。

`stageAllToken` 和 `rewriteToken` 是 server 保存的短时预览令牌，绑定精确内容、HEAD 与目标仓库，不接受客户端自己编造的 snapshot。它们只用于需求明确要求的智能提交与 amend 说明/确认，不要求每个普通 Git 按钮额外弹一次确认。分支、stash 及 remote 读取接口返回足够展示实际目标的结构化记录；远端 URL 必须去掉 userinfo 和敏感查询值。

所有可能互相干扰的写流程使用现有 `withRepositoryWrite` 包住整个“验证 → Git 步骤 → 实际状态重读”，不能只给每条 Git argv 单独排队。不同 worktree 的 index 可独立排队；共用分支/ref、stash 的动作还须考虑 commonDirectory 级资源冲突，避免两个 worktree 同时改同一 ref/stash。内部队列不代替 Git 的 index/ref lock，不删除外部锁。

`start` 快速返回 operationId；事件订阅先发完整 operation snapshot，之后按序列号增量更新；重连重读 operation 和仓库实际状态。相同客户端提交键重复到达时返回同一个任务，不重复 commit/push。进程结束与“刷新失败”分别记录：Git 成功但 status 读取失败时，显示 Git 已完成及状态未知，不能伪装为 Git 失败后自动重做。

成功、失败、冲突、超时及取消后均重读真实状态。终止只作用于本插件启动的进程组，不中断用户在其他终端运行的 Git。取消不是回滚；尤其 Push 已到达远端但本地尚未收到确认时，远端结果可能未知，不能自动再次 Push 或承诺未发布。

`needs_resolution` 表示该次 Git 进程已结束，写队列应释放，仓库仍有真实 merge/rebase/cherry-pick 状态；不能占着队列等待用户编辑，阻塞文件保存和标记解决。Continue/Abort 是下一次显式任务，基于当时的真实操作状态执行。

## 命令合同

下表 argv 是编译目标，不是可接收任意用户参数的通用 shell。`<oid>` 来自当前 server 校验后的单个 commit；分支名先用 `git check-ref-format --branch` 验证，stash selector 必须与当前 reflog 中的精确 OID/令牌一致。字符串参数按数组传递，提交信息走 stdin。

| Action | Git 命令与行为 | 保护与失败恢复 |
| --- | --- | --- |
| Commit | `git commit --file=-`，只提交现有 index | 不使用 `-a`、路径参数或 `--include` 隐式收录 worktree；不覆盖 author/committer，不绕过 hooks、签名或仓库配置。失败保留用户输入和 index。 |
| 智能提交 | 无 staged 内容但有变化时，先列出本仓库实际要暂存的文件并取得 stageAllToken；确认后复核精确内容，逐项暂存，再运行普通 commit | 使用现有安全变更预览/批处理，不能用不受边界约束的 `git add -A` 顺带收录嵌套仓库。任何暂存失败或范围变化都停止 commit，报告已暂存与失败文件，不清空现场。 |
| Amend | `git commit --amend --file=-` | 展示将改写的 HEAD、提交信息与 staged 范围后确认；HEAD 变化则拒绝旧确认。message-only amend 可在干净 index 上执行；如果需要把未暂存变化纳入，则沿用智能提交确认。 |
| Amend（沿用原信息） | `git commit --amend -C HEAD` | 无须输入提交信息，忽略并保留输入框草稿；沿用 amend 的范围预览、确认与过期检查，以及无暂存内容时的智能暂存。详见[交互合同](amend-reuse-head-message.md)。 |
| Branch 列表 | `for-each-ref` 返回本地/远端 ref、OID、upstream 与 HEAD；格式字段使用明确分隔 | 不通过人类彩色输出猜分支；不将远端 ref 当成本地分支直接覆盖。 |
| Switch | `git switch -- <local-branch>` | 对照 expectedOid；不使用 force/discard，不自动 stash。另一个 worktree 正在使用该分支或变更阻碍切换时保留 Git 错误。 |
| Create | `git branch -- <name> <start-oid>`；需同时切换时用 `git switch --create <name> <start-oid>` | 不使用 `-f`；存在同名 ref 时拒绝。若实现拆成创建、切换两步，必须分别报告结果，不能在第二步失败时宣称全部未发生。 |
| Rename/Delete | `git branch --move <old> <new>`；`git branch --delete -- <branch>` | 不使用强制变体 `-M`/`-D`；删除失败显示未合并/被 worktree 使用等原因，不擅自升级为 force。 |
| Stash 保存 | `git stash push --message <message>`；只有明确包含未跟踪文件时加 `--include-untracked` | 展示 tracked/index/untracked 范围；不隐式加 `--all` 收录 ignored 文件。比较前后 refs/stash，`No local changes` 不算新建了一条 stash。 |
| Stash 恢复 | `git stash apply [--index] <verified-oid>` | 是否恢复 index 必须与界面说明相符；apply 保留 stash，丢弃是独立动作。冲突保留 stash 与文件，不自动解决。 |
| Stash 丢弃 | `git stash drop <verified-selector>` | stash@{n} 会随其他动作变化；在队列内重核 selector、OID 和列表令牌，不按旧 n 丢另一条 stash。只丢明确的一条，不提供 clear。 |
| Merge | `git merge --no-edit <commit-oid>` | 运行 Git 的配置、hooks 与冲突策略，不传强制覆盖/自动 stash 参数。自动生成提交信息在动作说明中可见；失败后依据 MERGE_HEAD 与 unmerged entries 提供恢复。 |
| Rebase | `git rebase <upstream-oid>` | 不传 `-i`、exec 或 todo 编辑参数；保留 Git 的非交互重放行为。冲突与失败由实际 rebase marker 判定。 |
| Cherry-pick | `git cherry-pick <commit-oid>`；明确选中了 merge commit 的 parent 才传 `--mainline <n>` | mainline 必须与该 commit 的 parent 数量一致；不猜 parent、不自动 skip。 |
| Fetch | `git fetch` 或用户选择的已配置 remote | 只在用户操作时执行；不因打开面板、监听、重连而 fetch，不默认 `--all`/`--prune` 改变操作范围。 |
| Pull | `git pull` | 不强加 ff-only、rebase/no-rebase、remote 或 branch；按实际 Git 版本与有效配置执行。特殊配置边界见下节。 |
| Push | 根据当前分支、upstream 和配置解析、展示实际 push destination，再执行不含 force 的 Push | 不接受 `+refspec`、`--force`、`--force-with-lease`、mirror 或删除 refspec；若既有 mirror/force 配置会违反首版范围则拒绝并说明，不把普通 Push 自动升级。准确目标应在执行前可见。 |
| Publish | `git push --set-upstream <remote> refs/heads/<local>:refs/heads/<remote-branch>` | remote 来自当前列表，两边都是验证后的 branch ref；无 upstream 时引导选择发布目标，不猜一个用户没有选择的远端。成功后重读 upstream。 |
| Sync | 同一仓库任务内依次 Pull、重读状态、Push | Pull 任意非成功状态，包括冲突/认证失败/取消/超时，Push 都是 skipped。不得把 Pull 和 Push 放进并行 Promise 或 finally。Push 失败保留已完成的 Pull。 |

Commit 的 stdin、amend 与 hooks 依据 [git-commit v2.39.5](https://github.com/git/git/blob/v2.39.5/Documentation/git-commit.txt#L167-L170)、[amend L272-296](https://github.com/git/git/blob/v2.39.5/Documentation/git-commit.txt#L272-L296)、[githooks](https://github.com/git/git/blob/v2.39.5/Documentation/githooks.txt)。分支命令、safe delete、rename 依据 [git-branch](https://github.com/git/git/blob/v2.39.5/Documentation/git-branch.txt#L98-L136)、[git-switch](https://github.com/git/git/blob/v2.39.5/Documentation/git-switch.txt)。stash 的 apply/pop、index 和范围依据 [git-stash](https://github.com/git/git/blob/v2.39.5/Documentation/git-stash.txt)。Fetch/Push 与 upstream 依据 [git-fetch](https://github.com/git/git/blob/v2.39.5/Documentation/git-fetch.txt)、[git-push L372-377](https://github.com/git/git/blob/v2.39.5/Documentation/git-push.txt#L372-L377)。这些是 Git 命令语义；GitTree 的状态令牌、边界与恢复策略是本项目设计。

### Pull 配置与无自动 stash 的边界

普通 Pull 不补 `--ff-only`/`--no-rebase` 来“统一”仓库策略；尤其不能复制参考插件强制 ff-only 的行为。先读取当前分支的 upstream、`branch.<name>.rebase`、`pull.rebase`、`pull.ff` 及相应 merge/rebase 配置，界面解释将采用的策略，执行仍交给当前 Git。Git 2.39.5 在分叉且策略未配置时可能要求用户配置；这是应展示的 Git 结果，不替用户改配置。[git-pull v2.39.5](https://github.com/git/git/blob/v2.39.5/Documentation/git-pull.txt#L15-L31)、[config/pull](https://github.com/git/git/blob/v2.39.5/Documentation/config/pull.txt)

两条既定边界不能通过静默覆盖配置解决：

1. 有效配置选择 interactive rebase 时，首版在启动前拒绝，说明其超出范围；不能自动改成 merge，也不能设 `GIT_SEQUENCE_EDITOR=true` 静默接受 todo。
2. 有效 `rebase.autoStash`、`merge.autoStash` 或分支 merge options 会在脏仓库上创建自动 stash 时，提示先手动提交/stash 并重新执行；不自动 stash，也不偷偷改仓库配置。干净仓库可继续按原 Pull 策略执行。Git 的 autostash 配置及其恢复冲突风险有明确文档。[config/rebase](https://github.com/git/git/blob/v2.39.5/Documentation/config/rebase.txt#L14-L22)、[config/merge](https://github.com/git/git/blob/v2.39.5/Documentation/config/merge.txt#L82-L90)

使用本插件发起的非交互 merge/rebase/cherry-pick 可在明确接受 Git 准备的 message 后，使用局部 no-edit/编辑器适配完成。不要为了不弹编辑器而全局清空 `core.editor`、签名设置或 hooks。来自外部终端的 interactive rebase/todo 状态可以识别并说明其恢复方式；不能将它伪装成本插件支持的 interactive rebase。

### 冲突、继续和中止

读取实际 `gitDirectory` 下的 MERGE_HEAD、rebase-merge/rebase-apply、CHERRY_PICK_HEAD/相关 sequencer 信息及 NUL 分隔的 unmerged index entries。不要从错误文本中的英文单词推断当前操作，也不能只检查主仓库 `.git` 而漏掉 worktree 专用目录。

| 实际操作 | Continue | Abort | 验证要求 |
| --- | --- | --- | --- |
| Merge | `git merge --continue` | `git merge --abort` | Continue 前确认所有冲突路径已标记解决；Abort 后重读，不能承诺总能还原操作前脏文件。 |
| Rebase | `git rebase --continue` | `git rebase --abort` | 保留原提交信息；不自动 skip 空提交/失败步骤；再次冲突仍显示新的实际状态。 |
| Cherry-pick | `git cherry-pick --continue` | `git cherry-pick --abort` | 依据实际 sequencer 状态；不把某个缺失 marker 当作成功结束。 |
| Stash apply 冲突 | 没有通用 stash --continue | 没有通用 stash --abort | 保留 stash，展示手动解决路径；不得凭空运行 merge/rebase abort 或 reset。 |

冲突编辑使用插件已确认的文件边界、精确字节指纹和安全写入能力；保存后显式执行对应文件的 `git add`/删除确认来标记解决。只做内容编辑或暂存并不等于整个 Git 操作已完成。Continue/Abort 是用户指定动作，重新验证操作类型后才执行；进程取消不自动触发 Abort。[git-merge](https://github.com/git/git/blob/v2.39.5/Documentation/git-merge.txt#L49-L62)、[merge abort 限制](https://github.com/git/git/blob/v2.39.5/Documentation/git-merge.txt#L101-L124)、[git-rebase](https://github.com/git/git/blob/v2.39.5/Documentation/git-rebase.txt)、[git-cherry-pick](https://github.com/git/git/blob/v2.39.5/Documentation/git-cherry-pick.txt)

## 当前客户端 askpass 桥

### 凭据复用与原始环境

保留 daemon 的 PATH、Git 系统/全局/仓库配置、user/author/committer、hooks、签名、credential helpers、`SSH_AUTH_SOCK`、SSH 配置和现有 `GIT_SSH`/`GIT_SSH_COMMAND`。仅清理会重定向仓库/索引的继承变量，并添加本次任务的受控桥配置。`GIT_SSH_COMMAND` 本来就由 Git 按 shell 命令解释，不能把它重写成插件自行拼接的 ssh 命令，也不能因自定义 SSH 工具不兼容桥而静默换身份。[Git 环境合同](https://github.com/git/git/blob/v2.39.5/Documentation/git.txt#L665-L704)

HTTPS 先由既有 helper 提供凭据，确需输入时才进入 askpass。`GIT_TERMINAL_PROMPT=0` 禁止 terminal fallback，不禁止 Git 调用 askpass；askpass 的约定是从 argv 接收提示、把回答写到 stdout。桥只覆盖本任务的 `GIT_ASKPASS`/`SSH_ASKPASS`，不替换 helper，不改变用户已有凭据来源。[gitcredentials](https://github.com/git/git/blob/v2.39.5/Documentation/gitcredentials.txt#L25-L67)、[Git askpass 环境](https://github.com/git/git/blob/v2.39.5/Documentation/git.txt#L695-L704)

插件本身只在内存中持有密码/令牌，不写 preferences、磁盘、任务结果、日志或素材。已有 credential helper 可能按用户既有策略执行 approve/cache/store；这是 Git/helper 的行为，不能谎称桥改变了它的存储策略。验收应区分“插件没有持久化”和“受控 helper 按原配置存储”。不提供插件自己的记住密码功能。

### 所有权与 RPC 路由

Paseo 会把 RPC 响应交回请求 session，并为订阅建立 owner，但不会把 caller 身份注入公共插件 handler。[session.ts L3016-3061](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/server/src/server/session.ts#L3016-L3061)。因此使用以下能力令牌设计，不宣称 SDK 提供了不存在的 clientId 认证：

1. 发起客户端通过短 RPC 创建短时 `ownerSession`。server 用安全随机数生成高熵 capability，只把明文返回该次 RPC；server 保存摘要，客户端只存当前安装实例内存。capability 不放 URL、tab state、settings 或一般 operation snapshot。
2. 当前客户端用 sessionId/capability 建立私有事件订阅；`start` 绑定该 ownerSession、repositoryId、operationId。没有活跃 owner channel 的任务不可开始等待交互。
3. auth prompt 只发送给经 capability 验证的 owner channel，不经 workspace scan、全局 operation 广播、notifications 或其他客户端的普通订阅发送。其他已连接客户端可以看非敏感忙碌状态，不能领取或回答该 prompt。
4. `auth.respond` 必须同时匹配 ownerSession、capability、operationId、随机 promptId；每个 prompt 只消费一次，过期、重复、取消后的响应均拒绝。比较 capability 摘要时使用恒定时间比较。
5. 订阅释放、客户端关闭、任务取消、提示超时、任务超时、插件卸载或 daemon 重启会释放等待者、清除回答并撤销能力。重连先恢复非敏感任务状态；不能把未完成提示改发给另一个客户端。

这是应用层的持有能力证明；不把客户端自报的名称/ID 当成可信归属。认证过的 daemon 及其 trusted、unsandboxed 插件仍是执行环境，不声称能对抗有权读取 daemon 进程内存的插件。远程验收须记录实际安全连接形态（如 WSS/SSH 通道/已验证 E2EE），不能在明文远程链路上宣称安全传递口令；无法确认的环境标记该交互认证项待验收。

### daemon 到 askpass helper

每个任务创建私有运行目录和本机 IPC endpoint。POSIX 使用受限权限目录中的 Unix socket；Windows 使用经实际 ACL/隔离测试的 named pipe 适配，未测试时不能宣称支持。helper 源码/launcher 可以落盘，但不得包含凭据；生成文件只包含固定程序，不插入用户输入。launcher 正确传递 `"$@"`，回答通过 IPC 到 helper 内存，再写 stdout 后立即释放；不能使用“密码输出临时文件再 cat”的方案。

固定 VS Code 的 [askpass-main.ts](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/askpass-main.ts) 与 [askpass.sh](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/askpass.sh) 使用临时输出文件；GitTree 不能照搬这条传递路径。其 [IPC server](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/ipc/ipcServer.ts) 可作为 socket 生命周期参考，不能替代本项目的 capability、大小限制、请求校验和取消控制。

本机 IPC 请求带任务专用随机 token，server 校验 token、operation/prompt 生命周期和消息长度；helper 不可通过猜 endpoint 路径领取别的任务。token 只用于桥认证，密码不通过环境变量或命令行传递。`process.execPath` 在 Electron 宿主中可能是 Electron，可按已验证的 Node 启动方式调用 helper；不能假定 daemon PATH 中另有正确 node。清理只删除该任务确实创建的脚本/socket/目录，不删除用户 Git 锁或无关文件。

### SSH 提示与失败关闭

- 有当前 owner channel 且实际 OpenSSH 支持时，设置该任务的 `SSH_ASKPASS` 和 `SSH_ASKPASS_REQUIRE=force`，保留 `SSH_AUTH_SOCK`、known_hosts 和用户 SSH 配置。agent 能提供密钥时不应重复问 passphrase。OpenSSH 的 `force` 可以在没有 DISPLAY 时使用 askpass；`never` 则禁止 askpass。[ssh(1) 环境](https://man.openbsd.org/ssh.1#SSH_ASKPASS_REQUIRE)
- 没有 owner channel 时使用不可交互模式并及时退出，不唤起 daemon 主机的另一套 GUI askpass。用户设置了 BatchMode 或自定义 SSH 工具时保留它们；不宣称所有工具都支持 OpenSSH askpass 协议。[BatchMode](https://man.openbsd.org/ssh_config.5#BatchMode)
- passphrase/password 使用安全输入框；用户名可用普通输入。未知/本地化提示不能靠英文关键词武断当作 host-key yes。优先使用已验证的 askpass 类型信号，不能确定安全类型时给明确失败和 daemon 端处理步骤。
- 首次 host-key 确认必须显示实际目标、算法和指纹，由用户核对并显式选择；默认拒绝。changed host key 按 OpenSSH 的检查结果失败，不能自动清 known_hosts、设置 StrictHostKeyChecking=no 或用 accept-new 绕过用户核对。[StrictHostKeyChecking](https://man.openbsd.org/ssh_config.5#StrictHostKeyChecking)
- GPG/pinentry、硬件安全密钥触摸、浏览器 OAuth helper 等可能不经过该桥；不禁用签名或改凭据来掩盖不兼容。若无法在当前客户端完成，说明具体环节，保留状态并给 daemon 主机上的恢复步骤。

每个提示与整个 Git 任务都必须有有限超时；operationId 机制意味着提示可以超过普通 RPC 的 30 秒，但不能无限等待。取消和无客户端时应让 helper 非零退出，结束其等待并触发 Git 任务清理；不能把用户取消解释为空密码继续反复尝试。输出脱敏同时覆盖 argv 中的远端 URL、HTTP 头、helper 提示及动态输入值；失败也不能将密码回显进 RPC error。认证响应不能进入通用请求输入调试日志或 session transcript。

## 待执行验证矩阵

以下全部是拟执行场景，不代表已验证。所有可写测试使用隔离仓库、临时裸远端、专用账号/密钥和受控网络服务；不对用户真实仓库做破坏性验收。记录 OS、Git/SSH、daemon/client 精确版本、连接形态、fixture 路径与命令、结果和脱敏证据。

| 场景 | 本地 daemon | 独立远程 daemon | 应证明的结果 |
| --- | --- | --- | --- |
| HTTPS helper 无需交互 | 待验收 | 待验收 | helper 被实际调用，成功 fetch/pull/push；插件不额外索取已提供的秘密。 |
| HTTPS 当前客户端输入 | 待验收 | 待验收 | helper 无答案后，只有发起端收到用户名/口令提示；输入完成真实受保护 Git 传输。 |
| HTTPS 失败/取消/无客户端 | 待验收 | 待验收 | 无无限等待；错误不含输入值；取消后迟到回答拒绝；Git/索引现场可恢复。 |
| SSH agent 与已知 host key | 待验收 | 待验收 | 使用 daemon agent/SSH 配置，无额外 passphrase；真实受保护 Git 传输成功。 |
| SSH 加密私钥 passphrase | 待验收 | 待验收 | agent 未解锁时由当前客户端承接，秘密只经内存 IPC；正确/错误/取消都验证。 |
| SSH 首次 host key | 待验收 | 待验收 | 显示实际指纹，默认拒绝，明确同意后由 SSH 按既有配置更新 known_hosts。 |
| SSH changed key、BatchMode、自定义 SSH | 待验收 | 待验收 | 不自动绕过 host 检查/用户配置；不支持的交互及时说明。 |
| 双客户端与重连 | 待验收 | 待验收 | 另一客户端看不到、不能答/取消别人的 prompt；断连等待关闭，重连不自动重放写动作。 |
| Secret 检查 | 待验收 | 待验收 | 受控测试值不出现在插件文件、preferences、任务快照、错误、日志、截图；既有 helper 的存储另记。 |
| Web/桌面/真实手机 UI | 待验收 | 待验收 | 触屏提示、键盘、安全输入、取消/切后台恢复；浏览器模拟不代替真实设备。 |

工作流独立测试至少包括：普通与 unborn commit、已有 staged 时不收录 worktree、智能提交取消/过期/部分暂存失败、hook 拒绝与身份/签名保留、amend 前后 HEAD、branch 创建切换重命名安全删除和 worktree 占用、stash index/未跟踪范围和列表位移、三类实际冲突的 edit→mark resolved→continue/abort、脏文件阻碍、不自动 stash、配置化 merge/rebase/ff-only Pull、无 upstream 发布、Push non-fast-forward 不强推、Sync 的 Pull 失败时远端 Push 未发生。网络测试必须通过临时远端的 ref/hook 证据验证，不只 mock 一个成功 Promise。

## 失败后的恢复入口

| 阻塞 | 保留证据 | 恢复步骤 |
| --- | --- | --- |
| 身份、hook、签名失败 | Git 分类错误、operationId、实际 status、原提交输入；不记录凭据 | 在 daemon 对应环境修正 Git 身份/hook/agent，再重新预览并提交；不跳 hooks 或关签名。 |
| 认证不可交互/超时 | 认证类别、协议、daemon/client 版本、已终止的 prompt/进程证据 | 在相同 daemon 配置 Git helper、SSH agent/known_hosts 或补齐当前客户端桥，验证后重试该单项。 |
| 冲突 | 操作 marker、冲突文件与实际 index stages | 编辑并标记解决后显式 Continue；需要撤回则执行对应 Abort。Abort 失败保留现场，不 reset。 |
| 网络中断/Push 结果未知 | 已完成步骤与未知步骤、预期 local/remote ref，脱敏错误 | 重新读取本地状态并核对远端 ref；用户明确再次操作前不自动重发写动作。 |
| 真实设备/远程服务缺失 | 缺失条件、已跑 fixture 和完整复现步骤 | 环境补齐后按同一矩阵实跑；保持该项待验收，继续其余无依赖工作。 |

实现阶段应把实际结果追加到 verification/execution 文档，而不是把本设计的“待验收”批量改成通过。真实设备、远程认证和宿主限制仍服从 GOAL 的完整完成定义。
