# 恢复候选全套的 stash 失败记录

原命令 `node scripts/ui-host.mjs`：8 项本地通过、1 项远程跳过、1 项工作流失败，耗时 3.9 分钟。cde18b52 源码前后一致，隔离 daemon 已停止。该记录不作为全套验收通过。

失败不是点击未发出、旧 Modal 层或测试总预算截断：stash.save 已预览、运行并收到终态；通用 job 成功交付了 workflow failed，界面显示 `Git command failed.`，stash 列表仍空且两项工作变更保留。详见 [结构化链路](manifest.json) 和 [工作流摘要](workflows-summary.json)。

独立临时仓库中的真实 Git 对照：stash push 与四个默认 status 观察器同时运行，20 次中 10 次 stash 失败（9 次 exit 1 且 stdout/stderr 为空，1 次明确 index.lock）；观察器设置 GIT_OPTIONAL_LOCKS=0 后 20 次全部成功。本轮原失败没有捕获锁的具体持有进程，因此保留这一证据边界；对照结果见 [observer-lock-experiment.json](observer-lock-experiment.json)。

仅测试观察器随后禁用可选锁，显式 fixture 写操作仍取必要锁。插件 runtime 不变，原慢 filter、重启和完整工作流条件保留，每操作 15 秒不变；在新隔离宿主重跑原全套。此前 794e 版本的失败与通过基线仍在旁边 final-local-suite 目录。
