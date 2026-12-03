# 完整文件 Diff 验收

2026-12-03。按用户要求，先提交上一轮改动：`3d3b5dd refactor(workspace): share repository state and centralize logs`，再实现本轮Diff。本轮提交包含Diff实现、测试与验收记录；其他并行文档改动未纳入。

实现决定见[完整文件 Diff 与高亮](../design/full-file-diff.md)。默认连续显示完整文本文件，提供仅看变更切换；新增／删除行底色、语法颜色和等宽字体同时生效。移除行复选框及按选中行操作入口，保留文件和块级操作、取消及丢弃确认。原1MiB、二进制等预览边界保持适用。

| 验证 | 结果 |
| --- | --- |
| `npm run check` | 246项测试全部通过、0失败、0跳过，类型检查及双端构建成功。[摘要](evidence/full-file-diff-20261203/check-summary.json) |
| 真实 Paseo 0.18.2完整UI套件 | 17项本地通过、0失败，2项按既有条件跳过（远程验收、单独启用的性能用例）；runner显示4.9分钟。 |
| 完整文件专项 | 文件首尾及远离变更的中间上下文可见；Full file默认选中，Changes only隐藏无关上下文；刷新后仍默认Full file；行复选框与选中行操作入口均为0。 |
| 高亮与字体 | 实际计算样式确认语法颜色有差异、新增与删除底色有差异、高亮token为等宽字体；深浅配色及文本转义／多行注释保真由单元测试覆盖。 |
| 范围与安全 | 两个相隔较远的变更块，只暂存第一个；实际index只包含第一处修改。过期Diff拒绝、CRLF/BOM/无结尾换行、新增／删除文件、丢弃确认和慢任务取消均继续通过。 |
| 2000行文件 | 实际首尾可滚动到达，挂载代码行保持少于500，切换只看变更后展示真实修改；额外独立专项1/1通过。 |
| 构建资源 | 高亮库生成资源重复构建后字节摘要一致；使用固定11.12.0构建依赖与完整BSD许可证，不依赖客户端CDN。 |

所有功能与附加专项使用同一运行源码指纹，见[清单](evidence/full-file-diff-20261203/manifest.json)；[全套指纹](evidence/full-file-diff-20261203/suite-source-verification.json)与[附加专项指纹](evidence/full-file-diff-20261203/detail-source-verification.json)均前后一致。[全套](evidence/full-file-diff-20261203/suite-cleanup.json)及[附加专项](evidence/full-file-diff-20261203/detail-cleanup.json)的隔离daemon均已停止。

已检查插件区域的[完整文件与语法／增删高亮截图](evidence/full-file-diff-20261203/full-file-syntax-diff.png)和[窄屏截图](evidence/full-file-diff-20261203/full-file-diff-narrow.png)。截图来自受控fixture，不含宿主账号区域；窄屏截图在第一处已暂存后拍摄，因此前半部分为正常上下文，尚未暂存的远处变更仍可滚动查看。

本轮修复了两处真实宿主适配问题：库内ambient类型无法由Paseo 0.18.2依赖检查解析，改为可重现的本地资源与文本接口；宿主默认字体会覆盖嵌套Text，在每个高亮token上显式保持等宽字体。块级取消用例在设置真实Git阻塞前先等待Diff就绪，继续验证同一任务ID、真实index与工作文件不被取消误改。

验收为本地真实Web宿主与模拟窄视口；未恢复实体手机、远程上传或市场发布范围。
