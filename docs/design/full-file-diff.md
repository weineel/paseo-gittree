# 完整文件 Diff 与高亮

2026-12-03。用户要求先提交上一轮代码，再把 Diff 默认改为完整文件、增加高亮、移除逐行勾选。上一轮已提交为 `3d3b5dd refactor(workspace): share repository state and centralize logs`。

文本 Diff 默认使用连续的完整文件视图，展示未修改区间、文件首尾、增删行及旧／新行号。“仅看变更”隐藏远离变更块的上下文。切换显示模式不会发起 Git 写入，也不会重建任务。刷新页面后默认恢复完整文件。

后续的[变更块定位与导航](diff-change-navigation.md)已确认：首次打开或切回完整文件时定位首块，并提供顶部及块标题内的上下块导航；普通内容刷新保留附近阅读位置。

新增行使用绿色底色、删除行使用红色底色，行号区和边线进一步标记差异；按宿主深浅主题提供代码语法颜色。文件内容始终作为 React Native 文本渲染；高亮生成的转义标记只转成文本 token，不插入 HTML。支持 TypeScript、JavaScript、JSON、Python、SQL、Shell、HTML/XML/Vue、CSS、YAML、Markdown、Java、Go、Rust，未知语言使用普通文本。超过128K字符时保留完整文本与增删高亮，省略同步语法分析。

移除逐行复选框和选中行的暂存、取消暂存、丢弃入口。文件级、变更块级动作与丢弃小确认框继续保留；整个变更块会作为操作范围，不再把一个块内某行勾选为独立范围。

## 数据与渲染

`changes.diff` 在原来经过快照校验的结果中附加旧侧完整文本 `baseText`。客户端以它和原来的 Git hunks 还原连续行。展示上下文不改变 hunk IDs，不把 Git `--unified` 扩大到整个文件，避免一个块级动作意外覆盖其他远处变更。

暂存视图继续比较 HEAD与index，工作区视图继续比较index与working tree。完整文本沿用当前规范化和指纹校验，包含BOM、CRLF、末尾无换行、新增和删除文件。二进制、大于既有1MiB预览限制、符号链接、submodule和冲突沿用原有文件级说明与操作路径。

`DiffCode` 负责连续行、语法 token和虚拟列表，`DiffPanel` 继续负责任务、确认、刷新与文件级入口。完整文件使用虚拟列表，不为每个文件行同时创建DOM；同一代码区共用横向滚动。

## 高亮依赖

使用highlight.js 11.12.0的公开 [`highlight`](https://highlightjs.readthedocs.io/en/latest/api.html#highlight) 接口，固定版本与BSD-3-Clause许可证。Paseo 0.18.2的客户端依赖检查无法解析该库的ambient类型模块 `highlight.js/private`。因此通过 `npm run build:highlighter` 生成自包含ESM资源，提供只接受文本并返回转义标记的本地声明；宿主继续正常检查插件代码，未调整或绕过宿主规则。

构建入口为 `scripts/highlighter-entry.ts`，生成资源为 `client/vendor/highlight.js`，许可证随 `assets/licenses/highlight-js-LICENSE.txt` 分发。`npm run build` 会可重现地重新生成资源；安装插件不需要在客户端加载额外CDN或请求外部服务。
