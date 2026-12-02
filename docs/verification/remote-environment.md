# 远程验收环境准备

本阶段只使用自有测试主机的临时目录，不修改现有Paseo Hub、Multica、DSH、Docker服务、系统SSH配置或用户业务仓库。库存来自homelab-ops skill，以下基线已重新实测；不将旧清单视为当前事实。

## 审计记录

- 录入时间 `2026-12-02T11:57:48.494470+00:00`：只读 `paseo host ls --json` 返回空列表；本机没有已登记的远程daemon。
- 只读SSH基线（首次采集命令未记录精确时刻，本条记录录入时间，不猜测采集时间）：现有SSH agent与严格known_hosts验证成功连接自有Linux测试主机；Linux 6.8.0-124 x86_64/glibc2.39，Node24.22.1/npm11.19.1/Git2.43.0，未安装Paseo；Docker29.6.1存在，未作任何变更。
- 凭据：SSH使用现有agent，不读取/导出用户私钥；本次无需Bitwarden业务字段。远程测试凭据会独立生成于临时受控环境，不复用业务账号。
- `2026-12-02T11:58:43.276826+00:00`：创建私有临时目录并开始安装；`2026-12-02T12:02:36.832457+00:00` 完成，npm exit 0，CLI 实测 `0.18.2` / exit 0，安装锁文件 SHA-256 `72dab6dddaec7799a4fd8806c23d6c19ce99b71e597f0730b5b95a432521855b`。仅在该临时目录使用官方 npm registry、独立 cache、`--ignore-scripts --no-audit --no-fund`，未全局安装。
- 同一安装进程的输出句柄曾在上下文切换时丢失；通过进程、`scope.json` 和 `installation-result.json` 恢复观察，未重复启动。固定0.18.2的公开 `app-dist` 从本机已安装 App 复制到同一临时目录；npm CLI 本身不附带Web资源。
- `2026-12-02T12:06:48.012927+00:00` 启动本次私有home的daemon，`12:06:53.229779+00:00` CLI readiness 成功；`localDaemon=running`、`daemonVersion=0.18.2`，远程只监听 `127.0.0.1`。Web `index.html` SHA-256 `b0a1eb38035fcaaa29b873627b6bdf3d248249bd91d3affe01ecc2278ef1e42d`。launcher与实际worker分别记录在私有审计文件，停止时重新核验，不凭旧PID操作。
- `2026-12-02` 后续只读核验：远程真实 daemon/CLI 均为 `0.18.2`，Node `v24.22.1`、Git `2.43.0`、Linux `6.8.0-124-generic` / x64；已有SSH隧道的Web入口返回HTTP 200。仅证明宿主环境可达，浏览器客户端在本机，不等于真实手机或原生客户端验收。
- 尝试启动远程上传验收前，自动审批审核拒绝了该动作：认为向具体远程目的地发送项目源码的范围尚未获用户直接授权。该命令未执行，随后没有拆分命令、改用其他路径或重复尝试上传。主流程请求明确目的地和数据范围后，用户选择“暂不执行远程上传”。
- `2026-12-02T12:19:10.850Z` 开始通过本次私有home的官方CLI执行 `daemon stop`；`2026-12-02T12:19:11.587Z` 再次读取 `status`，确认 `localDaemon=stopped`、`pid=null`、`listen=null`。停止前插件数 `0`、workspace数 `0`，没有本次验收的 `ui-run-*` 目录或已安装GitTree。审计保存在远程私有目录的 `daemon-stop.json`。未直接使用历史PID终止进程；已有SSH隧道由主流程单独关闭。

## 当前结果与保留内容

**远程插件源码未上传，远程核心流程、远程Git认证及远程最终UI均未验收。** 用户暂缓外发后，远程工作已停止；不能把环境准备或HTTP 200计为插件验收。

保留远程私有安装、独立npm cache、固定Web资源、已停止的daemon home，以及 `scope.json`、`installation-result.json`、`daemon-launch.json`、`daemon-readiness.json`、`daemon-stop.json`；其中私有home可能含宿主凭据，不复制进仓库或发布材料。没有为验收创建远程用户仓库或修改既有业务服务。主机地址和具体私有临时路径不写入本文，由当前授权的操作上下文提供。

本地保留阶段5冻结候选副本：runtime共41文件、443637字节，指纹 `1d238cdc04e4e3e37bf98056d5d77fb690cf0b2f3026eb181259335bafee6aa2`；`upload-manifest.json` 列出待发送范围。该副本不受后续开发修改影响，但尚未部署远程。后续应对最终候选重新验收，不能把旧阶段5候选当作最终UI结果。

后续本地与公开交付已固定C1 `b477d36d590c3df2abe12cdf1cf4a427c979d652`，当前runtime为47文件、指纹 `cde18b522a6299487828bc453d65ef02f8827165b91dd4b594f516e04bd2bb00`，见[交付记录](../release/publication.md)。若用户明确恢复远程验收，应以这份或之后重新验证的精确候选确认发送范围；不沿用旧41文件申请代表新范围。源码公开后仍遵守用户的远程上传暂停决定，不通过远端Git获取或其他传输方式绕过。

## 恢复步骤

1. 用户明确授权远程目的地、待发送源码范围与执行隔离测试后再恢复上传。此前保持暂停，不自动重试已拒绝的动作。
2. 使用现有agent和 `StrictHostKeyChecking=yes`，只读核对私有目录的scope、安装版本和停止记录。不要修改known_hosts、SSH配置、系统安装或既有服务。远程非交互SSH的PATH需要包含既有Node/mise目录。
3. 在远程会话内，使用保留的配置和官方CLI重新启动同一私有home；端口及Web资源路径以私有 `daemon-launch.json` 和 `daemon-home/config.json` 为准。示例中的值均为操作时核验的占位符：

   ```sh
   export GITTREE_REMOTE_ROOT='<retained-private-temporary-root>'
   export PATH='<existing-node-bin-or-mise-shims>:'"$PATH"
   PASEO_HOME="$GITTREE_REMOTE_ROOT/daemon-home" \
   PASEO_LISTEN='127.0.0.1:<verified-remote-port>' \
   PASEO_WEB_UI_ENABLED=true \
   PASEO_WEB_UI_DIST_DIR="$GITTREE_REMOTE_ROOT/app-dist" \
   PASEO_RELAY_ENABLED=false \
     "$GITTREE_REMOTE_ROOT/runtime/node_modules/.bin/paseo" daemon run \
       --home "$GITTREE_REMOTE_ROOT/daemon-home"
   ```

   用同一CLI的 `status --home <private-home> --json` 验证版本和running状态，再由操作方建立已授权loopback SSH隧道；不要依据保留的旧PID发信号，也不要重复启动已有daemon或隧道。
4. 本地独立harness `scripts/remote-host.mjs` 默认拒绝可写验收；只读 `--inspect` 不上传。运行前必须显式设置 `GITTREE_REMOTE_SSH`、`GITTREE_REMOTE_ROOT`、`GITTREE_REMOTE_BASE_URL` 和 `GITTREE_REMOTE_NODE`；按候选需要设置 `GITTREE_REMOTE_SOURCE_ROOT`、`GITTREE_REMOTE_EXPECTED_FINGERPRINT`，并在本机阶段门槛通过且用户已授权后设 `GITTREE_REMOTE_STAGE5_PASSED=1`。Node 路径没有个人 home 默认值，远端子命令 PATH 从实际 Node 可执行文件目录与原 PATH 构成。该变量只是阶段保护，不能代替用户上传授权。
5. harness只为本次运行创建私有 `ui-run-*` 范围，上传所选候选的package/lock/manifest/入口及client/server/shared源码，不上传node_modules、业务仓库或凭据；双端指纹一致后才安装。其 `tests/ui/remote.spec.ts` 将运行多仓库、hidden nested、worktree、暂存／提交／分支／stash、远程机器上的本地bare发布及Fetch/Pull/Push/Sync、外部更新与浏览器断连恢复，并通过SSH核对实际refs/files。**这些用例当前仅完成语法与类型静态检查，未执行远程流程。**
6. 用例证据留在本机私有临时目录；harness只归档本次workspace、移除本次候选注册、删除本次run目录，保留调用方已有daemon和隧道。最终由操作方通过正确home的官方CLI停止daemon并核验stopped。远程HTTPS/SSH/helper认证、真实手机、隧道或daemon重启须另行实际验证，不能从浏览器offline/online或本地bare远端推断完成。
