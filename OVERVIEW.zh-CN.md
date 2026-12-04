# Paseo GitTree

在 Paseo 工作区中管理多个 Git 仓库。扫描以工作区自身目录为起点，递归隐藏和 ignored 目录，并额外展示最近的父仓库。嵌套仓库、已初始化 submodule 和范围内 worktree 分别展示；不跟随目录符号链接，裸仓库只显示提示。需要缩小扫描范围时，在源代码管理选项中设置明确的排除路径。

使用紧凑文件树或列表查看暂存、未暂存更改。打开 GitTree Diff 可以查看带语法高亮的完整文件，也可以切换到「仅看变更」，按文件或代码块暂存、取消暂存或丢弃更改。丢弃前核对范围，并明确标记将删除的未跟踪文件。每个仓库有独立的提交草稿、分支和 Git 操作；分支、stash、集成及远端功能通过仓库操作菜单进入。

宽屏可在工作区分栏中并排查看源代码管理和 GitTree Diff；窄屏将历史图放入可折叠的底部分组。

![GitTree 窄屏源代码管理及底部历史分组](assets/source-control-narrow.png)

![宽屏 TypeScript 完整文件差异，分别高亮新增行和删除行](assets/full-file-diff.png)

[查看窄屏文件差异](assets/full-file-diff-narrow.png)。

从仓库的提交图入口浏览本地提交对象、分支、标签及合并关系。分页保留固定快照，引用变化后刷新获取新历史。提交详情和历史文件比较只读；大文件、二进制、缺失对象及浅历史均显示具体限制，不把错误伪装成空历史。浏览历史不会自动获取远端对象。

![Paseo GitTree 仓库提交图](assets/history-graph.png)

插件调用 daemon 主机的 Git，沿用仓库配置、hooks、身份、SSH agent 和 credential helper；读取发现范围内的 Git 元数据和文件。显式 Git 操作可以修改暂存区、工作文件、分支和所选远端；不会自动 fetch、stash、reset 或强推。交互认证发送给发起操作的客户端，插件不把回答写入偏好或临时文件；已有 credential helper 的保存策略由该 helper 决定。

界面支持英文与简体中文，要求 Paseo 0.18.2 或以上。目前已验证 macOS Git、真实 Paseo Web 客户端、原生 Desktop 六项核心场景及独立的 daemon 自动恢复专项。原生宿主分栏变窄已验证；原生窗口尺寸变化、浅/深主题切换及原生 SSH 认证未覆盖。实体手机与远程 daemon 测试当前暂缓。Windows daemon 的认证桥尚不可用。文本编辑和 patch 展示有明确大小上限，无法展示的内容仍保留适用的整文件 Git 操作。
