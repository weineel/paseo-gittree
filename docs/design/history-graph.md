# 历史图与提交详情设计

状态：**阶段 6 设计与接口合同，服务端已实施，真实宿主与设备验收仍待完成**。2026-12-02 核对 [GOAL 阶段 6](../../GOAL.md)、[已确认需求](../requirements.md)和[术语表](../../GLOSSARY.md)。运行代码在阶段 5 通过且制品快照固定后开始；本文件不代替端到端验收记录。

2026-12-03 交互修订：用户已确认[访谈 Q1–Q9 及文件新视图](ui-interaction-refinement.md)。窄屏 Graph 改为底部可折叠分组；仅仓库标题与提交输入框切换 Graph 目标，宽屏同时显示对应 Graph，移除专用 Graph 按钮。第二轮范围覆盖第一轮“仓库任意位置”的表述。首次默认折叠，此后恢复用户开合与目标；文件 diff 使用独立工作区标签，不清空 Graph 目标，返回后保留开合，各仓库分页／过滤／滚动不串用。下文原有窄屏列表 Modal 描述以本次新决定为准；提交详情／过滤器等弹窗与数据合同不由此自动改变。运行代码已实施，验收结果另行记录。

## 固定依据与宿主边界

- VS Code `8a14f0cc1b08d531eb83255ea3764ae22aa932b5`，1.147.0，MIT：`historyProvider.ts` 分开提供 refs、提交和指定父提交的文件变化；`git.ts` 的 log 传 refs、limit/skip、topo-order；SCM 图将上一行输出轨道接到下一行输入轨道。[provider 227–354](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/historyProvider.ts#L227-L354)、[log 1498–1567](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/extensions/git/src/git.ts#L1498-L1567)、[轨道 293–380](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/src/vs/workbench/contrib/scm/browser/scmHistory.ts#L293-L380)。借鉴行为，独立实现；不沿用其异常返回空历史、固定 40 字符正则或正文分隔协议。
- VS Code 的图绘制使用 DOM/SVG，依赖 VS Code 宿主，不能移植为 Paseo SDK 能力。[绘制 71–137](https://github.com/microsoft/vscode/blob/8a14f0cc1b08d531eb83255ea3764ae22aa932b5/src/vs/workbench/contrib/scm/browser/scmHistory.ts#L71-L137)。如后续复制或实质改编 MIT 源码，须保留版权及许可；本设计未复制实现。
- Paseo 固定 `7762ce06398a365a31befd507da9319d0175b6b6` / SDK 0.18.2，Apache-2.0：使用 React Native；不提供可任意导入的 `react-native-svg`/DOM 库。`View`、`Text`、`Pressable` 及 SDK `FlatList`、`ScrollView`、`Modal` 已有公开合同；Modal 中只设一个纵向滚动容器。[运行模块及跨平台规则](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/public-docs/plugins/reference.md#L243-L278)、[滚动](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/public-docs/plugins/reference.md#L1443-L1479)、[UI 类型](https://github.com/getpaseo/paseo/blob/7762ce06398a365a31befd507da9319d0175b6b6/packages/plugin/src/client/ui.ts#L22-L81)。图由插件自行绘制，不能把贡献入口的 SVG 图标能力当作图表 SDK。
- Git 命令以官方 **v2.39.5** 文档为基准，本地副本 `/tmp/gittree-git-2.39.5-docs`；以下命令均经现有安全 runner，以明确 cwd、argv、超时和取消执行。GitTree 不因浏览历史修改 refs、index 或工作目录，也不自动 fetch。

## 仓库、过滤和分页合同

每个已选仓库有独立历史区、过滤器、加载状态、详情和刷新按钮，区头显示仓库名与真实路径；相同 commit OID 出现在两个仓库时仍是两个目标。不同 worktree 的 HEAD/refs 选择及游标独立，不能仅以 common-dir 或 OID 作为缓存键。

拟提供五种只读请求：

| 请求 | 输入与输出 |
| --- | --- |
| `history.open` | 当前 workspace 授权范围内的 repository identity、过滤器 → 快照、首批 rows、opaque cursor |
| `history.next` | 同一 workspace/repository、cursor → 下一批 rows、下一 cursor 或明确末尾 |
| `history.check` | 同一 workspace/repository、既有 snapshot ID → 仅 `historyChanged`；校验身份、历史语义和 refs digest，不新建 session 或读取提交正文 |
| `history.detail` | 同一 session、已经返回的 commit OID、可选 parent OID → 提交元数据及变化文件页 |
| `history.file` | 同一 session、服务端签发的 file token → 指定父提交与该提交之间的只读文件比较 |

- 服务端始终重新核验已发现仓库及 workspace 范围；session 绑定 daemon、workspace、真实 worktree、git-dir/common-dir 身份和过滤器。客户端不能传任意 cwd、Git revision 表达式、路径或另一仓库的游标；详情父提交必须来自服务端返回的父列表。切换 workspace、仓库被移除或插件卸载会取消读请求并释放 session。
- 默认过滤为**所有本地分支、远程跟踪分支、指向 commit 的标签及本 worktree HEAD**的可达历史；不自动加入 stash、reflog、replace refs 或范围外 worktree 的 HEAD。可选“当前分支 / Current branch”和一个或多个明确分支/标签；分支列表的文本搜索只过滤候选项。标签递归 peel 到 commit，指向 blob/tree 的标签明确排除。detached HEAD 仍可浏览，unborn HEAD 不执行失败的 `log HEAD`。
- refs 通过 `for-each-ref` 的机器格式读取完整 refname/OID/type/symref，不解析装饰文字；验证来自枚举集合的 ref 后解析为完整 commit OID，按完整 refname 排序、tips 去重。输入 traversal 的 stdin **只包含验证过的完整十六进制 OID**，不把分支名当选项或 shell。[ref format](https://github.com/git/git/blob/v2.39.5/Documentation/git-for-each-ref.txt)、[rev-list stdin/topo-order](https://github.com/git/git/blob/v2.39.5/Documentation/rev-list-options.txt)。不提供会删掉中间节点的提交文字过滤；后续若添加搜索，须区分搜索结果与完整图。
- 首批默认 50 个，单页最多 100 个。打开时捕获 `refname → peeled OID`、本 worktree HEAD、object format、shallow 文件内容以及 replace/graft/alternates 的有效状态。读取前后再比对，变化则有界重试，持续变化显示“仓库正在变化，请刷新”。这是检测措施，不宣称跨进程原子事务。

**续页固定 tips，不重新解析活动 refs。** 对固定 tips 执行 `rev-list --topo-order --parents --max-count=<已返回数+页大小+1> --stdin`；只解析 ASCII OID/parent 行。完整旧前缀必须与 session 保存的 OID/父链逐项一致，才能返回新后缀；多读一项判断是否还有下一页。重复 next 返回相同页；客户端按 snapshot ID + page index 接受响应，不能乱序追加。只用活动 refs 加 `--skip=N` 会在提交/改写后重复或漏项，禁止采用。

- refs/HEAD 后来移动：旧图和装饰保持快照含义，显示“历史已变化 / History changed”，用户刷新后整体换新快照；不把新装饰贴到旧图，也不把新提交塞进旧分页。新 refs 不属于旧快照，不是旧快照漏项。活动仓库扫描更新后 debounce 150ms 调用 `history.check`，包括已加载末页的图；客户端用 snapshot/epoch 丢弃过期响应，并使变化提示保持到显式刷新。检查不使用 `history.open` 探测，以免创建和淘汰会话。
- 仓库身份、shallow/replace/graft 状态变化、旧前缀变化、对象被 GC 或缺失：整页拒绝，返回 `CURSOR_STALE` 或 `OBJECT_UNAVAILABLE`，保留已显示数据并提供刷新。单纯 repack 不能仅因目录 mtime 变化就使游标失效；固定 OID 的对象读取仍须验证类型和存在性。浅边界依据 shallow 集合标记，不能将未能遍历的父提交显示成真正根提交。[shallow/replace/grafts](https://github.com/git/git/blob/v2.39.5/Documentation/gitrepository-layout.txt)
- cursor 是服务端随机 session/page token；不让客户端伪造 offset、lane frontier 或 tips。会话空闲 10 分钟到期；最多 20 个会话、单会话 16 MiB、总缓存 128 MiB，满时淘汰空闲会话并返回 `CURSOR_EXPIRED`。每次历史请求总截止 20 秒，全部子命令共享截止 signal，不能逐命令重置预算；单次命令输出及单页响应各 8 MiB。命中限制明确报错，可刷新或缩小分支范围，不返回“已到末尾”。前缀重验会随已加载历史增长而重新遍历，首版需用大历史测延迟；若不能满足响应预算，应改为服务端流式 OID spool，不能删除校验以求快。
- 使用历史专用 runner 的本次环境 `GIT_NO_LAZY_FETCH=1`，防 partial clone 的缺失 blob 自动触发网络；缺对象提示用户显式 Fetch 后刷新。固定 v2.39.5 已在 `promisor-remote.c` 检查此变量并拒绝 lazy fetch，不改变 daemon 持久配置。[固定源码 13–37](https://github.com/git/git/blob/v2.39.5/promisor-remote.c#L13-L37)

## 稳定图轨道和触屏布局

每行包含 `oid`、有序 `traversalParents`、`boundary`、摘要、快照 refs，以及 `inputLanes`、`nodeLane`、`outputLanes` 和连接段。lane 保存目标父 OID、稳定 lane ID 与颜色索引；颜色只作辅助，父子关系由线段和详情父列表表达。

1. 新页从上一页最后一行的 frontier 接续，不能从空轨道重算。提交若已经在 frontier，使用其轨道；否则在尾部开轨道。
2. 第一父链尽量沿用当前轨道；额外父链按原父顺序进入新轨道，已在 frontier 的父不重复开轨道。root 关闭当前轨道；合流关闭多余轨道，连接段明确表达跨列。
3. 已返回行不可因后来页出现新分支而改列、换色或改变边线；页末“还有历史”的开放线不得画成终点。用相同输入分别一次加载、逐页加载，结果须逐行完全一致；不能为了颜色预读未来提交再改变旧行。
4. 图为固定高度行内的 `View` 线段与圆点：绝对定位的细矩形、圆角节点、必要的旋转直线；不使用 SVG、Canvas、WebView、DOM 或额外 native 库。横向图宽随轨道增加，用可触控的横向滚动保留全部连接；不能把超出可见宽度的父链静默截掉。

桌面宽屏使用提交列表与详情区域；compact 布局先列表，点整行打开宿主 Modal 的详情，返回保留滚动位置。使用 SDK `FlatList` 虚拟化，commit OID 为本 session 的行 key；单一纵向滚动容器、明确“加载更多 / Load more”和重试按钮，不依赖 hover、右键或精准点小圆点。可点击行/按钮至少 44×44 logical px；图本身不抢触摸，整行提供可访问标签（仓库、摘要、作者、分支、父数）。横滚与 sheet 手势必须在真实手机验证。

全部状态、过滤器、按钮及限制说明用现有英/简中资源；作者、分支、消息及文件名是仓库数据，保持原值不翻译。深浅主题使用 Paseo theme tokens，并以形状、文字和选中态补足颜色区分。长摘要行内省略，详情可查看完整允许内容；不因本地化改变 OID/游标。

## 提交详情与历史文件比较

`CommitDetail` 至少返回 `repositoryIdentity/snapshotId/oid`、`objectFormat`、`treeOid`、对象父列表与可遍历父列表、author/committer（名字、邮箱、Unix 秒及原 timezone）、encoding、subject/body、快照 refs、shallow/替换历史提示，以及文件页。默认比较第一父提交，merge 明确显示“相对父提交 1 / Compared with parent 1”，可选择每个真实父；不以 combined diff 冒充全部父比较。root 使用 `diff-tree --root` 的空树语义，不硬编码 SHA-1 empty-tree OID。[root](https://github.com/git/git/blob/v2.39.5/Documentation/git-diff-tree.txt#L42-L45)

- traversal 只携带 OID/父链；消息及身份由 `cat-file --batch-check` 先取类型/大小，再对允许对象 `cat-file --batch` 读取；按已知 size 分批，每批内容至多 4 MiB，列表只保留摘要，正文详情按需读。协议是 `<oid> <type> <size> LF`、**恰好 size 个 bytes**、尾部 LF；逐帧验证类型、完整 OID、长度和尾符。Git 2.39.5 的 `-z` 只将输入改为 NUL，不把输出改成可随意 split 的 NUL 协议。消息中的换行、NUL、记录分隔符、伪造 OID/header 均不能生成另一条提交。[batch output](https://github.com/git/git/blob/v2.39.5/Documentation/git-cat-file.txt#L216-L295)
- 对象内只在第一个空行分开 headers/body；识别 header 续行，未知 header 可保留但不能拼进消息协议。author/committer 解析失败、未知编码或非法字节有明确 metadata/encoding 状态，不伪造为空作者。支持声明编码的有界解码；无法解码时用替代显示并提示，服务端原 bytes 不被重新切分。消息只用原生 `Text` 展示，控制字符可见转义；不解析 HTML、终端转义或自动执行链接。
- `rev-parse --show-object-format` 确认 sha1/sha256；OID 校验、零 OID、缓存、正则均依格式使用 40/64 位，显示短 ID 不能作为请求身份。[object format](https://github.com/git/git/blob/v2.39.5/Documentation/git-rev-parse.txt)、[sha256 初始化](https://github.com/git/git/blob/v2.39.5/Documentation/git-init.txt#L53-L58)
- 文件列表来自 `diff-tree --no-commit-id --raw -z --no-abbrev -r --no-ext-diff --no-textconv -M50% -l1000` 的指定父/commit 对比（root 用 `--root`）。按 raw 元数据和 NUL 路径解析，rename 保留 old/new 两路径、两 mode、两 blob OID 与 similarity；不能 split 行、tab 或显示用的 `old → new`。rename 检测有成本上限，命中时说明部分重命名可能显示为 A/D，不把 A/D 猜成 rename。[raw/NUL](https://github.com/git/git/blob/v2.39.5/Documentation/diff-format.txt)、[rename limit](https://github.com/git/git/blob/v2.39.5/Documentation/diff-options.txt#L602-L613)
- 文件 token 在服务端绑定 commit、parent 和原始路径 bytes；历史文件读取用列表给出的 blob OID，不将 `revision:path`、显示文本或客户端路径重新解释。带空格、换行、冒号、反斜杠、Unicode/BOM 的路径保留；非 UTF-8 路径保留原 bytes/token，显示替代标记，不用有损字符串定位。symlink 显示链接 blob，不跟随 daemon 文件系统；gitlink 显示子模块 OID，不跨入子模块读取。
- 历史比较是**提交对象之间的只读内容**，不混入当前 index/worktree，不运行 external diff/textconv 或 smudge filters。复用现有 diff 的布局时另设 history 目标；隐藏暂存、取消暂存和丢弃入口。Cherry-pick 等若提供入口，另走现有工作流预览与当前状态校验，历史游标不构成写授权。[no-ext-diff/no-textconv](https://github.com/git/git/blob/v2.39.5/Documentation/diff-options.txt#L813-L825)

**首版显示上限**：单个 commit 对象、单侧 blob、单个文本 patch 各 1 MiB；文本最多 20,000 行。读取前用对象 size 拒绝超限内容；commit 太大仍保留图上的 OID/父链及“消息过大”状态。文件列表每页 100、一次枚举输出上限 8 MiB；超限显示不可完整枚举，不能显示完整数量或空列表。binary（NUL/不可支持的编码或 Git 二进制判定）、超大文件、不可用对象、mode-only、symlink/gitlink 分别给原因、大小、mode、OID 和 old/new 路径，不加载 binary patch。`-l1000` 仅限制昂贵 rename 兜底，不等于文件数量上限。元数据仍可浏览；限制不能被描述成不支持 Git 提交本身。

## 真实 Git 与宿主验收矩阵（待实施）

所有破坏性 fixture 仅临时目录；用独立 Git 命令作为 oracle，不用同一 parser 重算期望。测试前记录 Git/Node/OS 和对象格式；SHA-256 不可用时记录缺口，不把跳过计为通过。

| 场景 | 必须验证 |
| --- | --- |
| 多 repo、nested、worktree、相同 OID | 独立 refs/HEAD/详情/游标；交叉 repo/workspace token 拒绝；关闭/移除后请求终止 |
| unborn、detached、孤立根、浅 clone | 仅真实空仓库显示无提交；detached 可浏览；root 文件创建；浅边界明确，deepen 后旧游标失效 |
| 多分支、普通/八爪鱼 merge、相同/倒置时间戳 | Git topo OID 集合及父顺序正确；每种分页尺寸与一次加载轨道完全一致，无重复 OID/消失父链 |
| 至少 10,000 commits、多页与慢仓库 | 首屏和续页耗时/内存记录；重复/并行 next 幂等；不超预算或明确限制；取消确实停止进程，重试不跳页 |
| 页间 commit、amend/rebase、force-update、分支/tag 新增删除 | 旧 pinned tips 历史继续一致并提示刷新；新快照等于新 Git oracle；不将 live offset 结果拼进旧图 |
| shallow/replace/graft/GC/仓库替换、重连及 TTL | 语义变化拒旧页；丢对象显示错误；普通 repack 不误报空；过期 cursor 可刷新恢复且无跨 session 数据 |
| 消息伪分隔符/NUL/CRLF/长行/签名续行/声明编码 | cat-file 两个相邻对象仍各自成帧；正文不注入 rows；大小边界 1 MiB±1 和未知编码明确 |
| SHA-1、SHA-256、annotated/nested tags、blob tag | 40/64 位全链路；root 不用固定空树 SHA；commit peel 正确，非 commit 标签不造成假历史 |
| rename+edit、删除、binary、超限、symlink、gitlink、特殊及非 UTF-8 路径 | 精确 old/new OID/mode/path；父选择影响正确；不跟链接，不跨 repo，不误呈现可编辑/可暂存历史 |
| partial clone 缺 blob、恶意 external diff/textconv/filter | 只读浏览不联网、不启动外部转换；缺对象有恢复说明；受控 transport marker 证明没有 lazy fetch |
| 英/简中、深浅主题、窄桌面、Web、真实手机、远程 daemon | 多仓库可切换、触屏/横滚/Modal返回、可访问标签、长历史加载及错误恢复；逐环境记录版本与证据 |

设计时的协议探针记录：本机 `git version 2.39.5 (Apple Git-154)`，8 提交 fixture 证明 refs 前进后固定 tip traversal 不变、活动 HEAD traversal 改变；带 NUL/伪记录正文的两个 `cat-file --batch` 对象按字节长度仍正确分帧；`git init --object-format=sha256` 可用。临时目录已自动清理。这 5 个观察本身不构成历史图实现或设备验收。后续服务端回归位于 [tests/history.test.ts](../../tests/history.test.ts)；其临时仓库结果仍不能代替桌面、Web、真实手机或远程 daemon 验收。
