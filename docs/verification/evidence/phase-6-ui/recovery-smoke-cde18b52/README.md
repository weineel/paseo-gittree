# 恢复补丁的真实宿主回归

4 项本地用例通过，0 失败；运行命令与源码指纹见 [manifest.json](manifest.json)。覆盖认证、Graph、双重启与 12 步 Source Control；未重跑 33 秒 filter 用例，此项留给最终全量套。源码前后一致，独立 daemon 已停止。

双重启使用同一私有 home 和持久配置，PID 为 17834 → 8267 → 14942。没有手动 Refresh 或页面 reload，离线 marker 自动出现、提交草稿保留、旧 Watching 与认证提示清除；未知任务保持忙碌和取消入口，重启后只读观察旧 ticket 收到失效结果才退出忙碌。两次恢复期间均没有自动 workflows.run；只有第二次明确的 Publish 操作才完成真实 TLS Git 写入。

浏览器 offline flag 没有关闭既有 WebSocket，本记录不将它算作实际断连。实际分支由 CLI stop 关闭真实通道，旧任务未送达终态，重启后重新观察得到 unavailable。随机回答与网络 frame 仅在内存处理，设置与日志检查未发现本次凭据；摘要没有回答或 capability key。

该记录对应 cde18b52 恢复候选，与旁边 794e7727 的旧 8 项基线分别保留；本地 Web 回归不替代原生桌面、实体手机、远程 daemon 或市场验收。
