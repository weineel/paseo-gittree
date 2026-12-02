# C1 真实 Paseo Web 浅深主题基础显示

公开 C1 `b477d36d590c3df2abe12cdf1cf4a427c979d652` 的既有匿名缓存作为首次干净目录安装，未先安装开发插件。实际 Paseo Web/daemon 0.18.2，agent-browser 0.45.0 独立会话，沿用默认配置，未 auto-connect 用户 Chrome。缓存无 node_modules 或祖先开发依赖；47文件运行前后均为 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`。

通过真实 `Cmd+, → Settings → Appearance` 分别选择 Light、Dark，并读取实际radio的checked=true，再经宿主返回按钮回到工作区。没有改CSS、调用插件主题API或模拟系统颜色偏好。使用1600×1000普通Web视口，不算Native窗口尺寸验收。

| 项目 | Light | Dark |
| --- | --- | --- |
| 插件/有效代码背景 | rgb(255,255,255) | rgb(24,27,26) |
| SCM标题、代码及Graph提交文字 | rgb(26,26,30) | rgb(250,250,250) |
| SCM侧栏 | 实际380px | 实际380px |
| diff | 5条受控fixture行可见 | 同5条受控fixture行可见 |
| Graph | 1条真实fixture提交可见 | 同1条真实fixture提交可见 |
| 插件alerts | 空数组 | 空数组 |

四份JSON仅保存插件范围的实际计算颜色、可见性及受控fixture文字。Graph截图尝试期间插件出现扫描过渡，未把空扫描图算作Graph成功图；本目录不复制图片，也没有为补图重启宿主。Graph结果依据主题选择后实际可见DOM及计算颜色，不扩大成完整视觉或对比度审核。

打开Settings时，保留的diff弹层曾挡住设置入口；用真实Close diff关闭后可正常切主题。本记录保留该观察，不更改runtime，也不将原因归给某个未证明的模块。默认扩展欢迎页曾夺活动标签，随后锁定本次localhost标签；未操作其他页面、未保存其快照。

专用浏览器已关闭；临时宿主launcher退出码0，`cleanup.json`实际为 `localDaemon: stopped, pid: null, listen: null`。私有证据在 `/private/tmp/paseo-gittree-ui-1fiaeE/artifacts`，host控制记录在 `/private/tmp/gittree-web-theme-UYlKgy`。未保存整页AX、账号/认证内容或网络帧。

本记录仅补实际Web主题基础显示，不替代Native双主题、Native窗口尺寸变化、实体手机、远程daemon、市场安装或审核验收。
