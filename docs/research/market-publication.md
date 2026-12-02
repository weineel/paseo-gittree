# 官方插件市场发布依据

调查日期：2026-12-02。本文记录规则与恢复流程，不表示 GitTree 已提交、已通过审核或已上架。执行依据为 [GOAL.md](../../GOAL.md)。

## 固定来源与实测

官方市场仓库 `getpaseo/plugins` 固定为 `b372beced9f4587255dee61f4515959818e88a04`，通过联网执行 `git ls-remote https://github.com/getpaseo/plugins.git HEAD`，随后隔离克隆并以 `git rev-parse HEAD` 核对。克隆路径为 `/tmp/paseo-gittree-market-registry`，仅作调查缓存，不能作为长期证据唯一位置。该仓库为 MIT 许可，以下链接均指向固定提交。

| 来源 | 用途 |
| --- | --- |
| [README.md](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/README.md) | 提交、资料、元数据和更新合同 |
| [REVIEW.md](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/REVIEW.md) | 当前审核要求 |
| [PROTOCOL.md](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/PROTOCOL.md) | 安装 pin、市场更新语义 |
| [提交表单](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/.github/ISSUE_TEMPLATE/submit-plugin.yml) | `Source` 与分类输入、`submission` 标签 |
| [官方发布指南](https://paseo.sh/docs/plugins/publishing) | 发布准备，动态页面，实际提交时须再次核对 |

本次 `gh auth status` 有环境差异：受限沙盒显示默认 `weineel` 凭据无效；允许联网后同命令确认 `weineel` 为 active、keyring 登录有效并拥有 `repo` scope，Git protocol 为 SSH。没有修改认证或切换身份。因此旧规划中的“凭据无效”目前不能作为发布阻塞。创建目标公开仓库及向官方仓库开 issue 的实际权限仍须在对应操作时验证；认证成功不等于目标权限已验证。本文不保存令牌或凭据。

## 提交、审核与上架

使用[官方提交表单](https://github.com/getpaseo/plugins/issues/new?template=submit-plugin.yml)，标题为 `Paseo GitTree`，Source 提供公开 GitHub 源，并明确固定 Git 提交。GitTree 采用 `https://github.com/weineel/paseo-gittree/tree/<40位提交>`。本次用可信 registry 的 `parseSubmissionSource`（Node v24.22.1）以占位 40 位 SHA 验证此格式，返回正确的 Git source 与 ref；这是 intake 格式检查，不验证提交存在或插件可运行。[解析依据：submission-source.ts 第 20–29 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/scripts/lib/submission-source.ts#L20)。分类首先选择 Git，其次 Workspaces。表单的 `submission` 标签启动 intake，由机器人创建审核 PR。官方允许省略引用后解析 main，但本项目必须按 GOAL 固定提交。[来源：README 第 9–35 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/README.md#submit-a-plugin)。

区分五个状态：未提交、已提交 issue、审核 PR 中、审核通过并合并、实际市场可见且安装验证通过。审核对象是 `artifact.remote`、`artifact.commit` 与可选 `artifact.pluginPath` 的精确内容。审核者静态检查制品、依赖、命令和数据访问，不运行插件；审核通过不能替代 GitTree 自己的真实宿主测试。资料缺失不阻止 intake 开 PR，但发布前必须补齐。资料和元数据通常由审核者在 PR 完善，制品错误则需作者提交新 revision。[来源：REVIEW 第 12–72 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/REVIEW.md#from-submission-to-review)。

执行时也可通过 `gh issue create --body-file` 提交同一表单格式的正文。新固定版本的 [`submit.ts`](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/scripts/submit.ts#L24) 明确接受 `submission` 标签 **或** `isSubmissionIssue(body)`，并由机器人为后者补标签；[`issue.ts`](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/scripts/lib/issue.ts) 以 `### Source` / `Source:` 为 intake 边界，以 `- [x] Git`、`- [x] Workspaces` 解析分类。工作流响应 opened/edited/reopened/labeled，并有定时恢复。此路径不依赖作者管理官方标签的权限；正文内容、公开固定提交及验收要求不变。具体模板见 [submission.md](../release/submission.md)。

## 制品与资料合同

公开 Git 提交中须包含 `paseo-plugin.json`、运行入口、全部本地 import、资产、必要生成文件和同步锁文件。Paseo 能编译普通 TypeScript 插件；若没有额外运行依赖，不为发布平添安装命令。若 manifest `build` 安装 npm 依赖，采用受锁约束、用途清楚的命令，例如 `npm ci --omit=dev --ignore-scripts`，并审查所有显式调用的脚本。仅锁定直接版本不能固定传递依赖。[来源：发布指南的 Git 与 build 章节](https://paseo.sh/docs/plugins/publishing#share-through-github-or-git)。

GitTree 的资料清单如下。英文为默认语言，简中是本项目额外必须交付的语言，不能据官方“翻译可选”缩减。

| 文件或字段 | GitTree 要求 | 固定源码依据 |
| --- | --- | --- |
| `README.md`、`README.zh-CN.md` | 安装、更新、操作、版本与实际验收边界 | GOAL 第 7 阶段 |
| `OVERVIEW.md`、`OVERVIEW.zh-CN.md` | 放在 manifest 旁；说明用途、必要设置、权限、数据流和真实限制，不含插件安装命令、徽章、变更日志或营销承诺 | [REVIEW 第 178–225 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/REVIEW.md#overview) |
| `name`、`description` | 默认英文，description 一句话 | [metadata.ts 第 132–142 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/scripts/lib/metadata.ts#L132) |
| `translations.zh-CN` | 只含非空 `name` 与/或 `description`；标签大小写必须 canonical，不能写 `zh-cn` 或 `en` | [translations.ts 第 8–46 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/scripts/lib/translations.ts#L8) |
| `requirements.paseo` | `>=0.18.2`，且实际代码只用此基线能力 | [metadata.ts 第 125–130 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/scripts/lib/metadata.ts#L125) |
| `media` | 至少一张真实 GitTree 界面截图；样例仓库及脱敏信息；首张作为卡片缩略图 | [REVIEW 第 156–175 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/REVIEW.md#images-and-media) |
| `icon` | 如提供，只能是插件目录内相对 PNG 路径；图标不能代替界面截图 | [metadata.ts 第 69–81 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/scripts/lib/metadata.ts#L69) |

本地媒体路径不得越出插件目录。远程媒体须 HTTPS 且有 PNG/JPG/JPEG/WebP/GIF 或 MP4/WebM 扩展名；SVG 不接受。当前媒体检查发送 HEAD，请求需返回 HTTP 200 与 image/video content type，10 秒超时。[来源：media.ts 第 1–39 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/scripts/lib/media.ts#L1)。

媒体也可由审核 PR 的 registry `listing.media` 覆盖提供，不强制写进插件 manifest。此次只读复核使用本地缓存内精确 `4076a0904a756436adf6675594ecea56f144995f` 的源码：[record.ts 第 388–390 行](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/scripts/lib/record.ts#L388)接受 `listing.media`，[metadata.ts 第 105–106 行](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/scripts/lib/metadata.ts#L105)将其置于 manifest media 之前，[REVIEW 第 167–170 行](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/REVIEW.md#L167)说明同样的覆盖顺序。作者可准备指向公开固定媒体提交的 HTTPS 真实截图 URL，由审核 PR 填入；因此不必为 media 修改当前已验收的 manifest 或重置 cde runtime 指纹。图片与实际候选的一致性、作者素材来源及发布后的 HTTP/content-type 核验仍须记录，本轮未联网验证可达性。

安全说明应准确披露 daemon 主机 Git 子进程、workspace/父仓库文件读取、用户授权的写入与删除、Git hooks 和用户触发的远端访问。审查输入到命令的路径、凭据处理及日志；不能将有意使用 Git/SSH/helper 本身写成风险发现。若运行时需要下载软件，必须说明来源并先得到用户明确确认。[来源：REVIEW 第 74–100 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/REVIEW.md#security-review)。

注意文档漂移：动态发布指南称校验器会拒绝 overview 中的安装命令；本次固定的 [`requireOverview`](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/scripts/lib/overview.ts#L27) 和 [`validateArtifact`](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/scripts/lib/validate-artifact.ts#L7) 只检查 overview 存在、制品和元数据，内容要求仍由审核政策约束。GitTree 按不写安装命令准备，不能把 validator 通过当成文案审核通过。

## 安装、更新与核验

以下命令是发布后的验收模板，目前未执行，也不表示条目已经存在。市场默认 registry 是 `https://plugins.paseo.sh`；显式 `github:`/`git:` 源绕过 registry，因此直接 Git 安装不能算市场验收。市场安装使用审核 pin；`--ref`/`--version` 不能用于覆盖市场 pin。[来源：PROTOCOL 安装及更新章节](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/PROTOCOL.md#updates)。

```sh
paseo plugin add plugins.paseo.sh/weineel/paseo-gittree
paseo plugin ls
paseo plugin update paseo-gittree --check
paseo plugin update paseo-gittree --yes
```

运行时插件 ID 必须先从 manifest 和 `paseo plugin ls` 核对，不能把上述示例 ID 当成已确定结果。更新只安装当前市场 pin；来源 remote 或 pluginPath 改变需重新安装确认。Git 来源没有自动更新审核：后续发布新提交，须新建 submission 或更新现有 registry record，再经过审核；直接推动 main/tag 不会使市场自动升级。[来源：README 第 32–35 行](https://github.com/getpaseo/plugins/blob/b372beced9f4587255dee61f4515959818e88a04/README.md#submit-a-plugin)。

## 可复用发布检查清单

以下各项由实际执行者填写证据，不能仅凭此调查勾选。

- [ ] 复核当时官方规则 SHA，确认发布身份仍为 weineel，且有目标仓库及提交权限。
- [ ] 创建/核对公开仓库 `weineel/paseo-gittree`，检查无凭据、私有路径或私人数据泄漏。
- [ ] 完成各阶段代码、适当测试、真实宿主验收；缺设备/认证的项如实列出。
- [ ] 核对清单、入口、import、锁、生成文件、版权和最低 Paseo 版本。
- [ ] 完成英文与简中 README、OVERVIEW、元数据翻译及真实脱敏媒体。
- [ ] 从全新隔离目录获取候选提交；用同一精确制品安装并验收，记录安装与运行结果。
- [ ] 记录候选 40 位 Git SHA，再以官方表单提交；保存 issue URL、Source 和分类。
- [ ] 保存机器人审核 PR URL，回应具体问题；如 pin 改变，重新核验对应提交。
- [ ] 在可信 registry checkout 核验提案；仅修改目标记录与 overview，不改 registry 执行脚本。可用 `npm run validate -- --online --changed --base origin/main`，但须先检查 CLI 与 Node 要求。当前 registry 要求 Node `>=22.18`。
- [ ] 确认审核实际通过、PR 合并及市场页面可见，记录精确 approved artifact 和链接。
- [ ] 确认 `https://plugins.paseo.sh/plugins/weineel/paseo-gittree.json` 返回预期 pin，fresh daemon 从官方市场安装并跑核心操作。
- [ ] 完成真实市场更新路径验证，记录更新前后 pin 和功能结果。若只有首版 pin，更新到新版需再走 Git 审核，不能用本地更改替代。
- [ ] 只有 GOAL 的全部验收都通过，才删除 GOAL.md 并标记 Goal 完成。

## 阻塞与恢复

本次调查未提交仓库或市场，也未运行插件，市场状态仍是“未提交”。后续若遇身份/权限错误，保留动作、时间、无敏感信息的错误及所用账号，继续本地制品与文档工作；由用户通过标准 `gh auth login -h github.com` 恢复原身份后重试，不切换发送者。若审核等待，保留 issue/PR、提交 SHA、最近反馈与下一步；不要把等待审核记为已上架。真实设备与认证场景是否完成，以项目验收记录为准，市场审查或网页截图均不能替代。

## 阶段 7 提交前静态复核

发布准备期间再次联网核对，官方 HEAD 已到 **`4076a0904a756436adf6675594ecea56f144995f`**。已获取精确提交，与 `ebf5d53c0fa9dac47a1c0f506b66441757336eb6` 比较 README、REVIEW、PROTOCOL、提交表单、submit workflow、全部 scripts 和 categories，差异为空；上述固定规则与 CLI 正文 intake 结论仍成立。`gh api user` 同时再次确认发布身份为 `weineel`（ID `13328625`），未切换身份、未打印令牌。[此轮固定政策](https://github.com/getpaseo/plugins/blob/4076a0904a756436adf6675594ecea56f144995f/REVIEW.md)。

2026-12-02 此前一次复核通过 `git ls-remote https://github.com/getpaseo/plugins.git HEAD` 确认为 **`ebf5d53c0fa9dac47a1c0f506b66441757336eb6`**。下载该提交到研究缓存后，比较旧基准与新提交的 `README.md`、`REVIEW.md`、`PROTOCOL.md`、提交表单、`scripts/lib/`、validator 和 categories，内容差异为空。上述旧固定链接仍支持规则结论。[该次固定审核政策](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/REVIEW.md)、[提交表单](https://github.com/getpaseo/plugins/blob/ebf5d53c0fa9dac47a1c0f506b66441757336eb6/.github/ISSUE_TEMPLATE/submit-plugin.yml)。本段只读复核没有创建 GitHub 仓库、issue 或 PR，没有读取、打印令牌，也没有切换发布账号。

以下结果针对**未提交的工作树**，不是已审核的最终制品。当前 runtime 的 47 文件指纹仍为 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`；真实 Web 原全套已达到9本地通过/1远程跳过/0失败，Native差异验收正在进行，最终完整检查、clean/package/public安装结果不能预填。公开 Source 必须指向随后固定且已验证的完整提交，不能使用仅含早期阶段的旧开发 HEAD。

| 项目 | 本轮实际结果 | 发布前仍需处理 |
| --- | --- | --- |
| Manifest | `paseo-gittree`、英文一句描述、canonical `zh-CN`、`requirements.paseo >=0.18.2` 均可被可信 registry 元数据解析器接受；没有 install/build 准备命令 | 最终候选复核后固定 SHA |
| 双语资料 | 两份 README 与两份 OVERVIEW 齐备；OVERVIEW 无插件安装命令；使用可信 registry 的 metadata、translation、overview 和 Source-format 纯函数检查通过 | 同最终候选的实际支持范围同步；当前没有声称整个 release/Goal 完成 |
| 运行依赖闭包 | 从双入口递归解析 44 个本地源码模块，无缺失本地 import；当前外部模块仅 Node builtins、Paseo 公开 host 模块、React、React Native、Zod；剩余 type-only 外部引用为公开 `@getpaseo/plugin/server` | type-only 也必须能被宿主编译解析；开发目录的 node_modules 不能充当交付依赖。须在无 node_modules 的干净候选安装，不将 AST 检查当成通过 |
| 锁与安装 | lockfile v3 与根 devDependencies 一致，282 个锁定包均有 integrity，resolved 全部为官方 npm registry；直接版本固定 | Git 交付提交同步 package-lock；当前没有需安装的非 host runtime dependency，故不额外添加 preparation。npm 路径未采用，`private:true` 不阻碍 Git 来源 |
| `files` 包含范围 | 此前 `npm pack --dry-run --ignore-scripts`：52 文件、413143 unpacked bytes，含双 README/OVERVIEW、清单、双入口及全部运行源码；没有 node_modules、测试、docs、私有目录或 dist。该数字保留为此前辅助检查，不作为当前最终 package 结果 | 当前 clean/package/public 安装待实际记录，不能用旧 dry-run 数字代替。Git 包含提交树；npm 不发布 package-lock，本项目当前不走该路径 |
| 许可与来源 | MIT LICENSE；NOTICE 记录 Paseo/VS Code/GitLens，补充 Git v2.39.5 与 OpenSSH V_9_9_P2 的研究来源；未发现借入无许可代码或素材的证据 | 若后来实质复制/改编第三方实现，另核查并保留对应许可，不能继续声称独立实现 |
| 视觉资料 | 当前 cde [Web 原全套及9张插件容器图](../verification/evidence/phase-6-ui/final-local-suite-cde18b52/README.md)已保存，包含SCM、inline diff、Graph与中英窄视口；逐张检查仅含受控fixture和临时路径，未当作市场素材 | 市场选图/公开HTTPS可达性仍待处理；可通过审核PR `listing.media`引用作者pinned真实图，无需为media改manifest。须与实际候选一致，旧探针或旧UI不能冒充成品 |
| 公开隐私 | 检查 128 个工作树文本文件与 3 个未发布开发提交中的 80 个文本 blob；高置信私钥/GitHub token/AWS key 模式无命中；含 userinfo 的 URL 均定位到 example.invalid 脱敏测试 fixture | 模式扫描不是完整安全审核。最终公开树、历史和媒体仍须再次检查；未读取 credential store 或宿主私有 home |

公开前发现并处理的个人信息：`docs/research/paseo-0.18.2.md` 与 `docs/verification/web-host-probe.md` 各一处实际个人 home 路径已改为明确占位。旧版本已在本地未发布开发历史中存在，改当前文件不能清除旧 blob；历史不在本轮重写。主流程计划保留本地 archive，并为公开交付创建干净 root 快照，公开推送不得包含该 archive 或旧开发分支。现有开发提交含非 GitHub no-reply 邮件身份，未在报告中输出邮箱；公开候选提交应使用已核实属于作者的公开/no-reply 身份。

`scripts/remote-host.mjs` 的 SSH host/root/baseURL 原本已要求显式环境变量，没有真实远程地址或目标根目录默认值。本轮去掉其用户 home 下 Node/mise 路径默认值，`GITTREE_REMOTE_NODE` 改为必填；远端 PATH 从实际 Node executable 的目录和既有 PATH 构成。已通过 `node --check`，没有执行 SSH、上传或任何远程测试，不能据此将远程验收改为通过。

实际 clean 副本安装随后暴露了静态闭包审计的限制：`server/workspace.ts` 的 `import type { PaseoApi } from "@getpaseo/client"` 虽不进入运行时 bundle，Paseo 0.18.2 编译仍要求它可解析；开发仓库已有的 node_modules 曾掩盖此问题。主流程已改为公开 host 模块 `@getpaseo/plugin/server` 的 `PluginHandlerContext["paseo"]`，没有增加 npm 安装或 preparation 命令。修正后重新解析的 44 个本地模块不再引用 `@getpaseo/client`；无 node_modules、同一精确候选的实际安装 probe 仍由主流程记录，不能从静态扫描或 npm check 推定通过。

当前只读复核补充：双入口递归闭包仍为44个本地模块，无缺失本地import或非字面量动态import；外部依赖仅Node builtins、公开Paseo host模块、React/React Native/Zod，`@getpaseo/client`未重新出现。lockfile v3与根devDependencies一致，282个锁定包均有integrity、resolved均为官方npm registry。双语README/OVERVIEW的功能、Git/hooks/认证/helper数据访问说明与验收边界相互一致；MIT及第三方来源NOTICE齐备。本轮只读取工作树及本地固定官方源码，没有网络请求、外部写入、构建、安装或测试；这仍不是干净制品安装或最终公开树审计的替代。

上述静态复核当时的未完成范围（后续实际执行见本文末尾及publication.md）：

- 当前cde真实Web原全套已9/1/0通过，来源前后指纹一致；后续runtime如改动需对应复核。最终完整检查、Native差异验收及clean/package/public安装仍须由主流程分别记录，不把当前Web证据扩大到尚未完成的环境或来源。
- 原生 Desktop 完整 GitTree 工作流尚不能由旧桌面入口/分栏探针推定通过；当前对应专项状态以最新执行记录为准。
- 真实手机与远程源码上传由用户明确暂缓；远程只有隔离宿主准备，不等于 GitTree 或远程认证验收。Windows 认证 IPC 不可用，未声称 Windows workflows 通过。
- 公共目标仓库尚未在本轮创建；没有最终 Source SHA、审核 issue/PR、已通过记录、实际市场页面、市场 fresh install 或 update 证据。这些都不是静态检查可补足的结果。

可审核的提交草稿见 [release/submission.md](../release/submission.md)。其中 Source 和媒体必须在最终公开候选确定后填入；不能把草稿、格式解析成功或提交 issue 描述成审核通过或上架。

## 后续实际交付状态

公开C1 `b477d36d590c3df2abe12cdf1cf4a427c979d652` 已完成PUBLIC仓库推送、匿名获取和独立Paseo首次直接Git安装2/2（15.7秒），无开发预热或依赖；最终223检查、Web9/1/0、Native6核心及独立自动恢复与两张200/image/png固定截图均已记录。最新状态以[publication.md](../release/publication.md)为准，以上静态审计时的未完成项目不代表其后仍未执行。官方市场在本段更新时尚未提交/上架，真机和远程仍按用户暂缓。
