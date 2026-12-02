# cde 恢复候选的真实本地全套

`node scripts/ui-host.mjs`：**9 项本地用例通过、1 项远程用例明确跳过、0 失败，耗时 6.0 分钟**。Paseo CLI / daemon / bundled Web app / SDK 为 0.18.2，Chrome 158.0.8127.91，macOS arm64。[源码指纹](source-verification.json)前后均为 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`；[独立 daemon 已停止](cleanup.json)。完整命令、文件校验和和边界见 [manifest.json](manifest.json)。

本轮包含 42 个具名顶层操作步骤，另有长 Git 任务、跨宽窄断点取消及紧凑布局 3 个独立用例。完整工作流 9 步全部完成，逐步实际耗时已记录；每动作 15 秒断言保持不变，完整多操作 workflow 用例总预算为 300 秒。真实 clean filter 任务耗时 35.340 秒，30 秒之后仍跟踪同一后台操作，最终暂存内容与逐项结果正确。

双重启实际 PID 为 98863 → 9848 → 19666，同一私有 home/config 无手动 Refresh 或 reload。离线 marker 自动出现、草稿保留、旧 Watching/认证提示清除；未知任务保持 busy 与取消入口，重启后只读重订阅旧 ticket 得到 unavailable 后退出 busy。两次恢复自动 workflows.run 均为 0；只有明确新 Publish 才完成 TLS Git 写入。浏览器 offline flag 没有关掉既有 WebSocket，实际断连来自 CLI stop；本轮准确覆盖旧 ticket 失效后只读恢复分支。设置/日志 37 文件及返回 frame 未发现受控凭据。

测试 Git 观察器禁用 optional index writes，避免 status 轮询与被验收的 stash 抢锁。daemon 重启使用原进程环境，不继承观察器专用设置；插件 runtime 未变，慢 filter、双重启及所有原用例条件保留。[首次 8/1/1 失败与对照实验](../recovery-failed-stash-cde18b52/README.md)、[4 项恢复 smoke](../recovery-smoke-cde18b52/README.md)和 [794e 的旧 8/1/0 基线](../final-local-suite/README.md)分别保留，不拼接为本轮结果。主动中断纠正测试环境的轮次也单独记录。

只复制 12 份结构化摘要及以下 9 张已人工检查的插件容器截图，没有账号侧栏、认证回答、raw frame、整页快照、capability key 或私钥。图为受控 QA fixture，不作为市场素材。

| 图 | 范围 |
| --- | --- |
| [默认 SCM](tree-default.png) | 380px 侧栏、紧凑提交区和树 |
| [宽屏 diff 编辑区](selected-line-diff.png) | 只截 inline diff 容器 |
| [Graph 首屏](history-graph-first-page.png) | 真实多分支图 |
| [英文窄图](history-narrow-english.png) | 125 提交分页与旧快照提示 |
| [简中窄图](history-narrow-chinese.png) | SDK Modal 和中文控件 |
| [历史文件](history-readonly-parent-one.png) | 只读提交比较 |
| [布局切换取消](layout-job-cancelled.png) | 同一真实慢任务取消结果 |
| [重连完成](reconnection-recovered.png) | 保留草稿、refs 就绪与完成状态 |
| [工作流完成](workflows-completed.png) | 同步后的真实仓库控件 |

远程跳过不算验收，窄桌面视口不等于实体手机；本记录也不替代原生 Desktop、远程 daemon、市场安装、审核或上架。
