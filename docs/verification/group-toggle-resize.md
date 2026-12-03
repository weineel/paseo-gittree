# 2026-12-03 分组开合与高度调节验收

状态：实现、Standards／Spec 两轴复审及最终完整检查完成。范围依据：[已确认交互](../design/group-toggle-and-resize-feedback.md)。

## 根因与修复

- Graph 内容宽度原先依赖 `onLayout` 测量后更新状态。真实宿主重复复现重开时先按 380px、再按 400px 绘制；折叠期间改变窗口宽度的用例另捕捉到沿用 400px、再恢复 440px 的中间帧。改为横向内容至少填满容器、提交列表保留图形及文字的最小宽度，直接由布局引擎计算，不再保存测量宽度。
- 宽屏 Graph 折叠后原来仍占 1020px；现按展开状态收缩到 28px 标题，重开恢复原高度。
- 分隔线常态 1px，悬停／拖动为 3px 主题强调色横条，桌面／触屏命中高度分别为 8px／12px。Web 使用 `ns-resize`，拖出分隔线期间通过临时 Web 遮罩保持指针，释放／失焦／responder 终止后恢复。
- 调节提示由当前区域、后续展开邻居及两者可分配空间决定。折叠、无邻居、空间耗尽的边界不响应拖动或显示可拖提示。宽屏 Graph 另检查自身最小高度。

## 回归覆盖

新增 [group-toggle-resize.spec.ts](../../tests/ui/group-toggle-resize.spec.ts) 八项真实宿主用例：

1. 全宽高亮、鼠标方向、命中高度、拖出保持及释放清理。
2. 仓库和 Changes 子分组连续开合时，展开状态不因保存短暂反写。
3. 长列表开合后的滚动位置，以及逐帧分组边界只出现原布局和最终布局。
4. Graph 同宽连续开合的首帧宽度及内容可见性。
5. 宽屏 Graph 折叠到标题、重新展开恢复高度。
6. 紧凑 Web 的鼠标反馈、深浅主题对比及失焦终止。
7. Graph 折叠期间改变窗口宽度后，重开首帧直接使用当前宽度。
8. 可用空间耗尽时不显示调整指针。

布局模型另有可调边界回归；已有尺寸恢复、历史分页／过滤／详情、宽窄切换及 Git 操作流程继续保留。

## 审查

- Standards：初审及复审均未发现需报告的问题。
- Spec：初审发现折叠改宽后的旧宽度首帧、空间耗尽时的误导拖动反馈两项 P2。两项分别补红例并修正，复审通过，未发现新增明确问题。
- 既有 GOAL 与其他并行任务改动不属于本轮提交。

## 最终候选结果

- `npm run check`：类型检查、247／247 项测试、客户端与服务端构建通过，退出码 0。最终布局约束调整后另跑类型检查通过。
- `node scripts/ui-host.mjs`：25 项通过、2 项明确跳过、0 失败，耗时 5.0 分钟，退出码 0。本轮新增的 8 项 UI 用例全部执行并通过。
- 两项跳过分别为独立性能用例（需显式 `GITTREE_PERFORMANCE=1`，本轮未执行）及远程 Linux daemon 用例（没有恢复先前暂缓的远程验收）。不将它们计为已通过。
- 真实宿主运行前后源码指纹一致：`0c7a5f248d1ace01b217e55932f7fd374414984143a3f99dce09fe2aaf3d392c`。
- 本轮独立宿主 `/private/tmp/paseo-gittree-ui-twYv26` 已停止，`pid`／`listen` 均为 null。
- 完整检查日志：`/private/tmp/gittree-group-final-check-unrestricted-20261203.log`；最终 UI 日志：`/private/tmp/gittree-group-accepted-final-ui-20261203.log`。

持久证据：[摘要](evidence/group-toggle-resize-20261203/summary.json)、[源码一致性](evidence/group-toggle-resize-20261203/source-verification.json)、[清理结果](evidence/group-toggle-resize-20261203/cleanup.json)。已检查仅含受控插件内容的截图：[宽屏高亮](evidence/group-toggle-resize-20261203/group-resize-hover.png)、[浅色紧凑布局](evidence/group-toggle-resize-20261203/group-resize-light.png)、[深色紧凑布局](evidence/group-toggle-resize-20261203/group-resize-dark.png)。

早期受限沙箱检查的 15 项失败涉及真实 socket／TLS／SSH 和文件监听；没有将其计为通过。完整检查已转到具备相应系统权限的环境重跑。第一次 UI 全套因审查修订主动中止，不计为最终完整通过。

测试属于真实本机 Paseo 0.18.2 Web 宿主上的桌面 Chromium。窗口尺寸模拟不替代实体手机；此前暂缓的手机与远程上传验收未恢复。没有重载用户日常 daemon，也未推送远端或更新市场版本。
