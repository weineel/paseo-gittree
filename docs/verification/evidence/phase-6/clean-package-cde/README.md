# cde 干净制品安装与两项真实 UI 验收

2026-12-02，Paseo 0.18.2 在独立私有 home 中直接安装 47 文件干净副本；副本及祖先目录没有 `node_modules` 或开发依赖，未先安装开发插件预热（`developmentPluginPrewarmed=false`）。实际宿主编译并运行插件后，串行执行 Source Control 与紧凑工作流布局两项用例：**2/2 通过、0 跳过、0 失败，16.6 秒**，每项仅一次尝试。Source Control 的 12 个真实操作步骤全部完成，详见 [acceptance-summary.json](acceptance-summary.json)；布局观测见 [compact-workflow-layout.json](compact-workflow-layout.json)。

[clean-package-summary.json](clean-package-summary.json) 记录源目录运行前、运行后和安装副本的指纹均为 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`，47 文件完全一致。两项用例退出码为 0；[cleanup.json](cleanup.json) 记录独立 daemon 已 stopped，PID/listen 均为 null。

首次干净制品运行 `paseo-gittree-ui-qzVdBI` 已实际安装、编译并运行插件，紧凑布局用例通过；Source Control 被新加截图 gate 的错误断言阻断：`Stage selected lines (0)` 在没有选中行时应为 disabled，测试却等待 enabled。Root 将该截图 gate 改为等待 `Stage file` enabled，随后在本轮独立环境 `paseo-gittree-ui-VlTFXS` 复验两项用例通过。该改动只涉及测试，插件 runtime 指纹不变；首次失败及 stopped 清理结果留在原私有审计目录，没有把它记作产品失败或抹去原记录。

本目录只复制以上四份结构化安全摘要；不复制原始私有 Playwright report、认证答案、capability 或整页账号资料。本记录覆盖 macOS Chromium 对真实已安装 Paseo 宿主的本地干净制品验收；不等于公开 Git 固定提交匿名获取、原生 Desktop、实体手机、远程 daemon 或市场安装、审核、上架通过。
