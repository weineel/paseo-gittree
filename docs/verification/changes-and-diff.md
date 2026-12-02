# 变更树、diff 和暂存验收

日期：2026-12-02；macOS、Node 24.22.1、Apple Git 2.39.5；真实安装的 Paseo客户端/daemon/SDK 0.18.2。

## 自动化

`npm run check` 在正常系统权限下通过：121项，无失败、无跳过；包括strict全仓typecheck与双端bundle。

- changes16项：文件/目录明确范围、同文件index/worktree隔离、内容/HEAD/index/属性/配置过期拒绝、逐项部分失败、rename双路径和跨目录边界、unborn、删除、9MiB文件、binary、特殊UTF8/反斜杠路径、symlink不写外部目标、嵌套与bare元数据拒绝、父submodule仅更新gitlink、外部index.lock保留。
- diff16项：HEAD→index与index→working独立、块/行stage/unstage/discard、MM与rename的部分unstage、同大小及恢复mtime后内容变化拒绝、CRLF/EOF/BOM、Git EOL、非幂等clean/smudge、binary属性/driver、submodule/conflict限制说明、竞态串行与旧选择拒绝。
- tree9项：默认tree、compact单子目录链、flat、同文件MM双组、status/count、old/new路径搜索、特殊名、精确目录leaf范围、多repo/group ID隔离。
- scope3项：live discovery绑定workspace+realpath、不同面板lease独立、未知id/不同workspace/旧identity拒绝。
- runner16项及前序阶段43项继续通过；新增旧diff文件操作5项、目录重命名scope 2项、长任务10项回归通过。
- 另有真实Git批量取消集成：a成功stage→b的clean filter写marker后挂起→owner cancel→a success/b ABORTED/c未执行；实际index仅a，working全部保留，filter PID以ESRCH确认已退出，不清理Git lock。

文件内容指纹绑定具体文件/索引对象/HEAD及属性配置；不是仅用XY、大小或mtime。插件内部整次写操作串行；外部Git仍依靠自身锁与即时内容校验，不宣称跨进程事务。Windows安全路径适配仅经过代码检查，尚无Windows真实宿主验收。

## 真实宿主手动UI

仅使用隔离 `/tmp/gittree-normal-workspace`：

1. 新标签打开GitTree，默认树与compact `src/deep`正确；已暂存和未暂存显示独立分组。
2. 打开未跟踪 `src/deep/change.txt`，真实RPC返回diff。选择 `first` 行→Stage selected lines，直接 `git diff --cached -- src/deep/change.txt` 核验index仅含 `first`。
3. 在宿主外追加 `second`，同文件同时出现在两组；工作目录diff仅显示新增 `second`。
4. Discard hunk→Cancel，直接Git diff确认 `second`仍在；再次Discard hunk→Confirm discard selection，工作目录diff为空，cached diff仍仅含 `first`，已暂存内容保留。
5. 面板以onLayout测量实际宽度，窄Explorer/分栏采用纵向布局，不仅依赖app整体compact字段；实体触屏仍待阶段6。

## 独立审查及修正

审查确认并修复四项集成P2：

- diff内文件操作必须同时匹配显示的diff与server预览snapshot，不能重新预览新内容后把旧diff当作授权。
- 全选未跟踪新增内容的丢弃确认明确提示该文件将被删除。
- 目录按钮除精确可见leaf路径外，保留directoryScope；rename两条路径越界时逐项拒绝，不影响范围内其他文件。
- 普通RPC 30秒超时并不停止后台Git写操作。apply/selection改为立即返回短时owner capability ticket，由订阅报告真实终态、逐项结果和取消进度；断线可重订阅。已完成结果保留10分钟、容量100。取消不会回滚已执行内容，批量取消保留已完成结果及未执行项。

另外，扫描渐进阶段保持上次已核验scope直到最终结果，且diff文件按钮使用固定repositoryId，不依赖瞬时空列表吞掉用户操作；每次RPC仍重新核验真实仓库identity。

## 真实宿主自动化（通过）

`npm run test:ui` 使用真实安装的Paseo和bundled Web client，每次创建独立daemon home/loopback port/多repo fixture。无standalone插件mock；测试逐步直接核对Git实际index和working内容。最终候选 `node scripts/ui-host.mjs` 通过：2 tests / 12个主流程步骤，测试总46.0秒。包括旧diff文件级操作拒绝、未跟踪删除确认、目录rename边界三项P2回归。独立慢filter场景实际33025.6ms；30.27至32.37秒期间UI仍busy且可取消，最后四项逐项成功，Git index内容正确。runtime源码SHA-256前后均为 `d2fa788604e5c33a15ed173bd88c35e5c0fb67d70a50b62f765ae528cae10c45`。测试daemon已核验stopped/pidnull/listennull。

证据长期保存于 [phase-4](evidence/phase-4/acceptance-summary.json)，包括 [慢操作结果](evidence/phase-4/long-job-summary.json)、[源码一致性](evidence/phase-4/source-verification.json)、[清理结果](evidence/phase-4/cleanup.json)及 [SHA-256清单](evidence/phase-4/sha256.json)。截图仅裁剪真实插件区域，已人工检查，不含账号；不是完整产品市场素材。

![真实宿主默认文件树](evidence/phase-4/tree-default.png)

![未跟踪删除警告](evidence/phase-4/untracked-discard-warning.png)

早期导航定位错误已修复：宿主有两个同名New tab按钮，测试改用实际菜单testID。未采集宿主账号区域、原始ARIA、trace或storage。阶段6待打磨：diff行号当前分隔显示字面反斜杠t，需改为真正列布局并随UI适配回归。

## 尚未完成

阶段5 Git工作流/认证，阶段6历史图和跨端/真机/远程，阶段7公开制品和官方审核/上架仍未完成。本文不是市场发布或完整Goal完成记录。
