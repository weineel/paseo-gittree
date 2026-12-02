# Source Control 固定源码核验

核验日期：2026-12-02。本文只记录实际下载并阅读的上游源码，不代表 GitTree 已实现，也不代替真实 Paseo、手机或远程 daemon 验收。

## 固定版本与许可

| 参考 | 固定提交 | 已核验版本 | 许可与复用边界 |
| --- | --- | --- | --- |
| Microsoft VS Code | `8a14f0cc1b08d531eb83255ea3764ae22aa932b5` | 根 `package.json` 为 `1.147.0` | 根 `LICENSE.txt` 为 MIT，版权 Microsoft Corporation；复制或实质改编时保留完整版权及许可文本 |
| MinLeeV5/paseo-gitlens | `9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39` | 根 `package.json` 为 `0.9.0`，开发依赖 `@getpaseo/plugin`、`@getpaseo/client` 均固定 `0.16.0` | tarball 未找到 LICENSE/COPYING/NOTICE，package 未声明 license，GitHub 仓库 API 的 `license` 为 null；公开可读不代表允许复制，当前只研究行为，不复制、移植其源码、图标或截图 |

版本与许可证据：[VS Code package](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/package.json#L1-L4)、[VS Code MIT](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/LICENSE.txt)、[GitLens package](https://github.com/MinLeeV5/paseo-gitlens/blob/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39/package.json)、[GitLens 固定树](https://github.com/MinLeeV5/paseo-gitlens/tree/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39)、[仓库 API](https://api.github.com/repos/MinLeeV5/paseo-gitlens)。API 的 license 结论只对应本次读取时间；许可将来可能变化，复用前仍需重新核查。

## VS Code：发现与刷新

1. `Model` 监听 workspace、可见编辑器、配置和文件系统事件。初扫并行考虑 workspace 根、编辑器和子目录；子目录扫描默认深度为 1，可配置为 -1 全深度。遍历使用 `readdir` 的目录项，不进入 `.git`，忽略项来自显式配置；不可读取目录会记录警告。它不是本产品“默认全深度、遗漏路径可见”的现成合同。[model.ts 295–440](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/model.ts#L295-L440)
2. `.git` 事件会收集候选路径，500ms debounce 后重新尝试打开；`openRepository` 通过 Git 得到根目录，处理已打开、忽略、父目录、unsafe/trust 等状态，记录逻辑路径和 real path。父仓库是否打开有独立设置，不能照搬为 GitTree 的可选发现规则。[model.ts 445–467](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/model.ts#L445-L467)、[600–705](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/model.ts#L600-L705)
3. 每个 Repository 分别监听 working tree 与 `.git`/worktree common-dir；专用 watcher 失败时警告并回退，明确可能丢事件。自动刷新 1s debounce、等操作空闲及窗口聚焦后 status，并节流；大型仓库可能跳过自动刷新。GitTree 可借鉴“事件触发 + 合并刷新 + 操作结束重读”，但须另做重连/监听失败全量校准和遗漏提示。[repository.ts 930–952](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/repository.ts#L930-L952)、[3333–3378](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/repository.ts#L3333-L3378)
4. Git 根路径的读取保留目录名尾部空格；`.git` 路径与 common-dir 分开处理并识别 bare 标记。GitTree 不应对路径粗暴 `.trim()`，也不能按 common-dir 将不同 worktree 合并为一个工作目录。[git.ts 512–600](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/git.ts#L512-L600)

## VS Code：状态、diff 与选择性暂存

1. `git status -z -uall` 使用 NUL 分隔，查询环境设 `GIT_OPTIONAL_LOCKS=0`；状态读取能够报告 limit 命中。Repository 分别构建 index、working tree、untracked、merge groups，XY 的两个维度保持独立，冲突组合单独处理。[git.ts 2840–2933](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/git.ts#L2840-L2933)、[repository.ts 3104–3250](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/repository.ts#L3104-L3250)
2. HEAD→index 与 index→working tree 使用独立读取接口，不能把所有改动都归为 HEAD→working tree。GitTree 应以 repository identity + group + path + version 作为 diff/操作目标，不能复用 workspace 根 diff 的隐含仓库。[repository.ts 1185–1222](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/repository.ts#L1185-L1222)、[git.ts 1799–1862](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/git.ts#L1799-L1862)
3. VS Code 行/块暂存读取编辑器 diff 信息，将选区与变化相交，生成保留未选内容的新 index 文本；取消暂存将选中的 index diff 反向应用，再写 index。底层写入先 `hash-object --stdin -w --path`，再 `update-index --cacheinfo`，并考虑文件 mode 和 unborn HEAD。该实现依赖 VS Code 的 `TextDocument`、`TextEditorDiffInformation`、虚拟 Git URI 和编辑器选区，不是 Paseo 可直接调用的 SDK。[commands.ts 1777–1808](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/commands.ts#L1777-L1808)、[1940–1955](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/commands.ts#L1940-L1955)、[2063–2121](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/commands.ts#L2063-L2121)、[git.ts 2052–2092](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/git.ts#L2052-L2092)
4. `staging.ts` 明确处理插入、删除、文件末尾换行、等长变化选区和反向变化。若独立实现 patch 选择，必须覆盖 CRLF、无尾换行、纯插入/删除、不同长度替换、多 hunk 和相同行同时 staged/unstaged；仅验证一般修改不够。[staging.ts](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/staging.ts)

## VS Code：进程、失败恢复与认证

- 进程由 `cp.spawn(executable, args, options)` 执行，显式 cwd 和参数数组，环境继承宿主并注入集成设置；取消订阅能终止进程。GitTree 应采用相同的明确 cwd/参数数组原则，并清除会把命令指向别处的继承 Git 路径环境变量，不把用户路径、消息或分支拼进 shell。[git.ts 218–276](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/git.ts#L218-L276)、[684–715](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/git.ts#L684-L715)
- Repository 的 operation wrapper 在写操作成功或失败后都会重新读取 model state，并发出带 error 的结束事件。GitTree 应另外显式按仓库串行写操作；不能只依赖客户端按钮禁用或 Git 的 index.lock，也不应删用户锁。[repository.ts 2857–2901](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/repository.ts#L2857-L2901)
- VS Code 通过专有 IPC askpass bridge 注入 `GIT_ASKPASS` 和 `SSH_ASKPASS`，HTTPS 由密码输入框、SSH 由 passphrase/主机指纹确认交互承接，并可调用 credential providers。该桥依赖 VS Code 宿主，不能因继承 Git 环境就宣称 Paseo 已支持交互认证。GitTree 需自行验证 Paseo 的 prompt/RPC 桥，设置超时，避免记录口令、含凭据 URL 或 askpass 响应。[askpass.ts 24–184](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/askpass.ts#L24-L184)
- 上游低层 pull 可接受 UI 指定选项；GitTree 产品合同优先：普通 Pull 运行仓库本身的配置，Sync 严格等待 Pull 成功后 Push，不引入上游可选 autostash、force push 或交互式 rebase。[git.ts 2532–2568](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/git.ts#L2532-L2568)

## GitLens：Paseo 接入参考与不可沿用部分

下列均是固定版本的行为观察，不是复制授权，也不能作为 Paseo 0.18.2 宿主实测证据。

| 源码观察 | 对 GitTree 的意义 |
| --- | --- |
| `index.client.tsx` 17–31、58–63、82–90：workspace panel 注册 `context: workspace`，locations 为 workspace/explorer；通过 workspace header action 和 Command Center 打开 | 可验证同类公开 SDK 入口；header 注册并未检查 workspace 是否 Git 仓库，实际 0.18.2 仍需单独验证 |
| 同文件 92–127：workspaces.list 分页 + subscription upsert/remove 维护 header，dispose 移除按钮、panel、command 和订阅 | GitTree 应覆盖已有、新建、归档 workspace 与插件重载生命周期，不能只给初始 workspace 注册 |
| `client/changes-panel.tsx` 87–104：从 `useWorkspace(workspaceId)` 的 `directory` 取扫描目录，不可用时显示原因 | 与本项目目录来源一致，不应改为 project root/agent cwd |
| `server/repositories.ts` 93–108、271–359：起点先 `rev-parse --show-toplevel`，再只递归 `.gitmodules`/gitlink 子模块；对子模块确认 `.git` 并 realpath 去重 | 非 Git workspace 起点会失败，任意普通嵌套仓库不是此扫描范围；GitTree 必须独立递归目录扫描，不照搬 |
| `client/use-changes.ts` 15–150：默认 2s polling，渐进结果快速继续读取，前后台 AppState 切换调整轮询，保留旧数据与错误 | 不能将该实现描述为文件事件驱动。GitTree 仍须建立 daemon 文件监听和恢复校准 |
| `server/git.ts`：execCommand 参数数组 + shell false + timeout + maxBuffer，禁终端 prompt，保留 helper/SSH 环境 | 有用的执行边界，但禁 prompt 不等于当前客户端已能交互认证 |
| `server/repository-actions.ts` 102–165：reset 检查版本、祖先符号链接/嵌套仓库；restore 同时写 staged/worktree 并清除新文件 | 可借鉴“先校验版本和范围”的行为原则；它丢弃 staged 内容，不符合 GitTree 的“只丢弃未暂存部分”，不能沿用该语义 |
| 同文件 195–248：commit 校验 HEAD、conflicts，可显式 stageAll；pull 强制 ff-only/no-rebase | GitTree commit 应只提交 staged，智能提交需确认；Pull 必须尊重仓库配置，不能复制强制 ff-only |

固定源码：[客户端入口](https://github.com/MinLeeV5/paseo-gitlens/blob/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39/index.client.tsx)、[workspace directory](https://github.com/MinLeeV5/paseo-gitlens/blob/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39/client/changes-panel.tsx#L87-L104)、[发现](https://github.com/MinLeeV5/paseo-gitlens/blob/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39/server/repositories.ts#L260-L359)、[刷新](https://github.com/MinLeeV5/paseo-gitlens/blob/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39/client/use-changes.ts#L15-L150)、[执行器](https://github.com/MinLeeV5/paseo-gitlens/blob/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39/server/git.ts)、[Git actions](https://github.com/MinLeeV5/paseo-gitlens/blob/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39/server/repository-actions.ts#L102-L248)。

## 获取与复核

本次通过公开 GitHub API 固定 GitLens main，下载固定 SHA tarball；VS Code 下载固定 SHA 的 `model.ts`、`repository.ts`、`commands.ts`、`staging.ts`、`git.ts`、`askpass.ts`、根 package 与许可证，使用 `rg`、`sed`、`nl` 阅读。副本位于 `/tmp/paseo-gittree-reference/`，临时目录可能被清理，以本文固定 URL 为可恢复证据。所有结论来自源码静态核验；未运行这两个参考项目的测试，未将其测试结果算入 GitTree 验收。

可重复的下载入口：

```sh
curl -fLsS https://api.github.com/repos/MinLeeV5/paseo-gitlens/commits/main
curl -fLsS https://codeload.github.com/MinLeeV5/paseo-gitlens/tar.gz/9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39 -o /tmp/gitlens.tar.gz
curl -fLsS https://raw.githubusercontent.com/microsoft/vscode/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/model.ts
curl -fLsS https://raw.githubusercontent.com/microsoft/vscode/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/LICENSE.txt
```

GitLens main API 只用于发现本次固定提交；后续复核使用固定 SHA，不让 main 漂移改变本轮基准。许可证未明确前，GitTree 保持独立实现；本文没有复制上游实现代码或素材。
