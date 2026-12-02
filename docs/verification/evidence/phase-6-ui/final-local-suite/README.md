# 最终本地 UI 候选验收

命令 `node scripts/ui-host.mjs`：**8 个本地用例通过，1 个远程用例明确跳过，0 失败（6.2 分钟）**。真实安装的 Paseo daemon / bundled Web app / SDK 均为 0.18.2，Chrome 158.0.8127.91，macOS arm64。源码指纹 `794e77279b041b813cf428f3f8297e76eecbbabaf725818c2c7730ed07cf360f` 前后一致，隔离 daemon 已停止。

[manifest.json](manifest.json) 汇总命令、各类摘要、文件 SHA256 和早期失败及其诊断。它保留旧 catalog 创建错误分支、详情被新 Graph 弹窗覆盖、总测试预算截断，以及一次缺少完整 trace 的早期 stash 超时；没有把失败当通过，也没有延长单动作的 15 秒断言。最后一项测试包含九条完整工作流，总预算有证据地改为 300 秒。

截图只来自实际插件容器，已逐张检查，无真实账号或口令：[默认 SCM](tree-default.png)、[宽屏 diff 容器](selected-line-diff.png)、[提交图](history-graph-first-page.png)、[窄屏英文](history-narrow-english.png)、[窄屏简中](history-narrow-chinese.png)、[只读提交文件](history-readonly-parent-one.png)、[跨布局取消结果](layout-job-cancelled.png)、[Sync 完成](workflows-completed.png)。

跳过不计入远程验收，窄视口不等于实体手机；本记录也不代表市场已经提交、审核通过、上架或从市场安装验证通过。
