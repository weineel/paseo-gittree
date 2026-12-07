# 真实 Paseo Web 宿主验收

从仓库根目录执行：

```sh
node scripts/ui-host.mjs
```

需要项目支持的 Paseo CLI、同版本 bundled `app-dist`、本机 Git，以及 Playwright 可用的 Chromium。脚本会核对 daemon 与 CLI 的版本。macOS 默认使用已安装的 Google Chrome，不自动下载软件。macOS 文件监听在受限沙盒中可能没有事件；在正常系统权限下运行此验收。

脚本每次建立独立 `/tmp/paseo-gittree-ui-*` 目录、动态 loopback 端口和 daemon home，启用插件并安装当前源码，创建非 Git workspace 及两个隔离仓库。第二个仓库位于第一个仓库忽略目录的隐藏后代中。用真实 workspace 新标签菜单打开 GitTree，未使用模拟插件应用或 mock RPC。

脚本运行测试后停止自己的 daemon；SIGINT/SIGTERM 同样清理。`artifacts/cleanup.json` 核验已停止。临时证据留在该私有目录，不写入发布包。`acceptance-summary.json` 记录实际完成步骤、宿主与浏览器版本；`source-verification.json` 检查测试期间源码未变化，变化时脚本返回失败，须在候选版本稳定后重跑。

仅显式保存插件面板及 diff 容器的截图。没有整页截图、录屏、trace、storage state 或 raw DOM/ARIA dump。固定 Playwright 1.65.1 的 `PLAYWRIGHT_NO_COPY_PROMPT=1` 关闭其默认整页错误快照；升级 Playwright 时须重新核对这一行为。

覆盖树形默认、紧凑目录、平铺、折叠和选择持久化、搜索、同文件暂存/未暂存双组、行级暂存/取消暂存、目录操作范围、过期 diff 拒绝、弃改确认/取消和重载。额外回归验证旧 diff 的整文件按钮不能操作新内容、未跟踪文件整块丢弃明确提示删除并可取消，以及目录取消暂存拒绝恢复范围外的重命名旧路径。关键操作之后直接读取临时仓库的真实 Git 暂存区和工作目录核验。

测试的 Git 观察器设置 `GIT_OPTIONAL_LOCKS=0`，防止 `git status` 轮询为了刷新 index 而与被验收的真实 Git 写操作抢锁；显式 fixture 写操作仍使用 Git 的必要锁。恢复候选的一次全套在 stash.save 上失败，受控真实 Git 对照复现了默认 status 与 stash 抢锁导致空 stderr/exit 1，禁用观察器可选锁后对照成功；失败记录保留，不按偶发错误忽略。

第二项测试在该临时仓库配置真实 Git clean filter，每个文件延迟 8 秒，目录暂存四个文件。它以 Git 暂存区变化轮询等待完成，采样确认 30 秒后界面仍在跟踪后台操作，最终检查逐文件成功结果和准确内容，写入 `long-job-summary.json`。这不是固定等待后猜测完成，也没有模拟 RPC 超时。

`workflows.spec.ts` 核验各仓库独立提交草稿及刷新、折叠、取消选择后的恢复，暂存提交与 smart commit、amend、分支操作、外部引用自动刷新、stash、合并/变基/cherry-pick、发布上游和 Fetch/Pull/Push/Sync。所有 remote 都是本次 `/tmp` fixture 内的裸仓库。

`amend-reuse-message.spec.ts` 使用单独的真实仓库验收 `Amend (Reuse Last Message)`：空提交说明时下拉仍可打开，普通提交、修改说明的 amend、Push/Sync 组合项禁用；取消确认保持 HEAD 和 index。确认后直接读取 Git commit 对象，核验原多行说明、原作者及作者时间完整保留、提交数量不增加，并验证同文件的未暂存尾部和另一个未暂存文件没有进入 staged-only amend。随后通过真实 smart staging 暂存全部剩余路径，核验草稿没有用于提交且成功后保留。网络请求仅在内存观察，断言 action 精确为 `{kind: "amend", reuseMessage: true}`，不模拟 RPC。结果写入 `amend-reuse-message-ui-summary.json`；可单跑 `node scripts/ui-host.mjs tests/ui/amend-reuse-message.spec.ts`。

`conflicts.spec.ts` 在单独 `conflict-ui` 仓库通过真实 Merge 创建冲突，验证未保存草稿的关闭确认、过期保存与过期解决拒绝、保存并不自动解决、显式解决后 Continue。它以仓库本地的真实 Git fsmonitor hook 暂停一次读取，核验读取期间编辑器不可编辑及读取完成后排队输入不丢失；没有替换 RPC 响应。

`authentication.spec.ts` 在单独 `auth-ui` 仓库连接真实 TLS + Basic 认证 `git-http-backend`，使用临时 CA 并保持 TLS 验证开启。测试取消认证、发布及上游结果、密码输入遮罩、另一独立 BrowserContext 实时与重连 replay 不收到认证提示或回答，并检查 daemon home 的设置与日志无本次随机凭据。该用例清空 helper 链，不创建 credential store；随机回答与网络 frame 仅在内存处理，不写入截图、trace 或断言值。TLS 私钥在结束时移除。

单项运行可传入文件，例如 `node scripts/ui-host.mjs tests/ui/authentication.spec.ts`。冲突和认证分别写入 `conflicts-ui-summary.json`、`authentication-ui-summary.json`，同样须结合源码指纹与清理记录判断。

阶段 5 的冻结功能测试为 5/5、33 个顶层步骤，摘要及人工检查后的插件容器截图保存在 [phase-5 evidence](../../docs/verification/evidence/phase-5/ui-runs.json)。该记录对应 UI 纠偏前的版本，只证明功能行为，未作为视觉验收或市场素材。用户已暂缓实体手机验收，此记录也不替代该项。

紧凑布局下，低频操作必须通过每仓库的 `More Git actions` → 分类进入宿主 Modal，再执行真实 Git 操作；测试不跳过这些入口。`workflow-layout.spec.ts` 补充默认提交区高度不超过 120px、宽屏侧栏约 380px、工具栏位于侧栏，以及一次只出现一个类别表单的检查。布局截图仍需人工检查，不能用尺寸断言替代视觉验收。

`history.spec.ts` 创建独立历史仓库：125 个真实提交、多分支双父合并、131 个合并文件变更、共享 OID 的另一个仓库与 unborn 空仓库。它验证提交和文件分页、逐父比较与只读 blob、引用移动后的旧快照/显式刷新（含没有下一页的完整图）、当前和指定引用筛选、仓库隔离，以及英文/简中、宽窄切换后分页与筛选和详情状态保留。详情在宽窄切换后还以真实 DOM `elementFromPoint` 检查前景可操作性，不能只凭被另一弹窗覆盖的节点仍然 visible 就通过。`history-ui-summary.json` 只记录结构化响应摘要，真实宿主网络 frame 仅在内存核验，不保存 raw 数据。

`layout-operation.spec.ts` 以真实 Git clean filter 暂停行暂存的 Git 读取，随后跨宽窄断点，验证当前选行、同一后台任务及 Cancel 入口仍在，并直接检查取消后的 index 与工作文件未变。gate 位于扫描工作区外，避免它本身触发额外扫描；没有用模拟 RPC 或固定 sleep 代替实际 Git 进程。结果保存在 `layout-job-summary.json`。

`reconnection.spec.ts` 只对本次 `/tmp` fixture 的 daemon home 执行真实 CLI stop/start。执行前核对 home 的真实路径、宿主版本、server ID 和 loopback 地址；每次等待 CLI status 确认停止及重新就绪，并验证 PID 改变、同一端口及持久配置未变。测试不点击 Refresh、不重载页面，直接验证离线期间写入的唯一 marker 自动出现、旧 Watching 提示消失、旧 diff 重新读取及提交草稿保留。

第二次重启发生在真实 TLS Git Publish 的密码提示期间：旧提示必须清除，未知任务继续显示忙碌与取消入口；重新观察同一旧 ticket 得到失效结果后退出忙碌，期间不得自动重发写请求或创建 remote ref。只有用户再次明确操作并重新输入认证回答才能发布成功。浏览器 `setOffline` 是否实际关闭 WebSocket 单独记录；未关闭时不把 flag 当作断线证据，继续以真实 daemon 停止触发通道关闭，并在摘要记录实际跑到的恢复分支。`reconnection-ui-summary.json` 不包含回答、ticket key 或 raw frame，另检查设置和日志没有本次随机凭据。

可用环境变量：

- `GITTREE_PASEO_CLI`：安装的 CLI 完整路径。
- `GITTREE_PASEO_APP_DIST`：该版本 bundled Web 客户端目录。
- `GITTREE_CHROME_EXECUTABLE`：Chrome/Chromium 可执行文件。
- `TMPDIR`：隔离 UI 宿主临时根目录的父目录；需要运行文件全部位于 checkout 内时，指向其下已创建的临时目录。
- `GITTREE_AUTH_TMPDIR`：Git 认证 broker 的 Unix socket 临时目录父目录，默认 `/tmp`。与 `TMPDIR` 一起指定可将运行文件限制在 checkout 内；路径宜短，避免 Unix socket 路径长度限制。

`node scripts/ui-host.mjs --prepare-only` 仅准备并保持隔离宿主，用 SIGINT/SIGTERM 退出。它输出真实 workspace URL；路由依据为 Paseo 固定提交 `7762ce06398a365a31befd507da9319d0175b6b6` 的 `buildHostWorkspaceRoute`，不是猜测新接口。

这些测试是桌面 Chromium 对真实已安装 Paseo Web 宿主的验收，包含本地 daemon 的 TLS 认证；不是 Paseo 原生桌面壳、实体手机、远程 daemon 或市场安装验收。

最新 cde 恢复候选的原全套为 **9 项本地通过、1 项远程明确跳过、0 失败，6.0 分钟**，源码前后一致且隔离 daemon 已停止，见[最终摘要与真实截图](../../docs/verification/evidence/phase-6-ui/final-local-suite-cde18b52/README.md)。旁边保留了794旧基线、恢复smoke、首次stash失败与观察器锁对照，不能把这些不同轮次拼成同一候选的通过。
