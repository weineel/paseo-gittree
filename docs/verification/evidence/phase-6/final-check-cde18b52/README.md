# 最终冻结检查

2026-12-02，在正常 macOS 系统权限下执行 `npm run check`：类型检查、223 项真实 Git/协议测试、客户端与服务端构建均成功，npm 退出码 0。测试 223 通过、0 失败、0 跳过、0 取消，测试耗时 65.493 秒；Node v24.22.1。

运行前后 manifest、package/lock、双入口和 client/server/shared 共 47 文件的指纹均为 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`，见 [summary.json](summary.json)。本次检查覆盖恢复补丁后的候选，区别于此前未采集前后指纹的 223 项检查。

外层记录器首次只识别 TAP 的 `#` 前缀，而 Node 的实际 spec reporter 使用 `ℹ`：npm 已退出 0，记录器却因计数解析为 -1 而退出 1。已从同一份原始日志修正摘要提取并保留说明，没有重跑测试、修改运行源码或抹去记录器错误。原始日志留在私有 `/tmp/paseo-gittree-final-check-LRs7oO`，未复制进公开树。

该结果不代替原生 Desktop、实体手机、远程 daemon 或市场安装验收；这些分别记录。
