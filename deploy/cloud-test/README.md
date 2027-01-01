# 云端测试环境

测试域名：`https://test.marineforest.com.cn`。测试环境使用生产数据的独立副本；不会自动与生产数据同步。

本配置与正式服务分开使用容器、网络、数据库卷、上传目录、会话密钥和数据库口令。只有前端绑定 `127.0.0.1:8797`，由专用 HTTPS 域名代理；不要公开数据库、后端端口或同域不同端口入口。

## 准备配置

私有配置保存在版本目录之外，权限为 `600`，目录权限为 `700`。不得把生产配置直接作为 `env_file` 加载。只设置下面的变量；加密密钥用于读取副本中已有的加密资料，不得输出到日志：

- `RELEASE_REVISION`、`RELEASE_BUILT_AT`
- `CLOUD_TEST_FRONTEND_BASE_IMAGE`、`CLOUD_TEST_BACKEND_BASE_IMAGE`：已核验、已缓存的运行时镜像。
- `CLOUD_TEST_DATABASE_IMAGE`：与生产相同大版本的 PostgreSQL 缓存镜像。
- `AUTH_SESSION_SECRET`、`POSTGRES_PASSWORD`：测试专用随机值，不复用生产值。
- `PERSONNEL_DATA_KEYRING_JSON`：数据库副本及附件对应的加密密钥环。
- `CLOUD_TEST_UPLOADS_DIR`：独立测试上传目录的绝对路径。
- `CLOUD_TEST_MEDIA_DIR`：宿主机生成的只读历史媒体签名映射目录；不得放入网页静态目录。

## 每次更新前

首次启动、日常更新和独立服务发版均执行。在已集成且干净的 Git 仓库运行 `pnpm release:source`，按[包校验步骤](../README.md#1-校验并解压)校验并解包。将 `release_dir` 设为工作区外或 `release-output/` 下本次本地解包目录。在同一个 Git 工作区构建前端并复验。

```bash
set -eu
: "${release_dir:?请设置已解压的版本目录}"
revision=$(cat "$release_dir/.release-revision")
pnpm run build
pnpm --silent release:check cloud-test "$revision" > "$release_dir/RELEASE_CHECK.json"
node "$release_dir/scripts/property-report.mjs" "$revision" cloud-test
```

任一步失败都要停发。传输同一版解包源码、本次的 `dist/`、包内的 `RELEASE_MANIFEST.json` 和新生成的 `RELEASE_CHECK.json` 到专用测试版本目录，保留 `scripts/property-report.mjs`。核对环境中的完整提交号。使用支持 BuildKit 的 Docker，云测镜像构建会复核打包和云测两次记录。云测通过后[生产前独立复验](../README.md#发版前逐环境复验)，不得沿用云测记录。

## 首次启动

以下命令的私有配置路径以实际部署为准。

```sh
docker compose --env-file /home/ubuntu/fishroom-cloud-test/private/runtime.env -f deploy/cloud-test/compose.yml build backend frontend
docker compose --env-file /home/ubuntu/fishroom-cloud-test/private/runtime.env -f deploy/cloud-test/compose.yml up -d --wait database
```

只在首次初始化时把一致性数据库快照恢复到测试库，并复制所需原始附件。不要复制可再生的 `.video-derived` 缓存，不要使用正式上传目录作为测试挂载。恢复数据库时去掉生产角色属主及 ACL。确认数据库名、用户和卷均属于测试环境后启动：

```sh
docker compose --env-file /home/ubuntu/fishroom-cloud-test/private/runtime.env -f deploy/cloud-test/compose.yml up -d --wait backend frontend
```

证书签发完成后，将本目录 `nginx.conf` 安装为独立虚拟主机；先通过 `nginx -t` 再重载。不得覆盖正式站点配置。

## 验证与日常更新

- 核对测试 `/api/version` 与镜像标签；检查数据库身份是 `fishroom_test`。
- 验证登录、保存后重开、手机维护工作台、媒体上传，并核对正式系统版本未改变。
- 页面及弹窗底部始终标注云端测试；公开鱼单接口不开放，媒体仍需登录权限。
- 后端与数据库仅加入内部网络；COS、微信、飞书、AI 凭据均为空；自动订单流转与凭证清理定时任务关闭。
- 历史 COS 素材通过 `refresh-media-map.py` 在宿主机签发只读 GET 地址，测试后端只读映射，不持有 COS 密钥。每小时刷新，链接有效期 24 小时；刷新只读取测试数据库并借用现有签名运行时，不改生产数据或云存储。签名映射缺失或过期时拒绝返回旧链接。新媒体仅写测试上传目录。
- 更新只重建、重启测试前后端，不重新导入数据库或覆盖测试上传。停止使用 `stop`，不得使用 `down -v`。
- 后端与数据库各 2 GB、前端 256 MB 内存上限；数据库恢复整行 JSONB 快照时需要足够的解析内存。视频转码并发为 1，日志轮转。定期检查磁盘空间，防止长期测试附件占满服务器。

## 管理员海水鱼识别

与下方对话试诊共用隔离容器和权限。从「AI 中心 → AI 鱼病分析 → 海水鱼识别」试发非隐私照片、视频，再用文字追问。确认有定位依据、相似种比较和回看按钮。两种模式的会话不能交叉续接。检查未登录和非指定管理员无权使用，会员设置、病例与积分无变化。详见[发布说明](../README.md#管理员海水鱼识别)。

## 管理员对话试诊

云测的「AI 中心 → AI 鱼病分析 → 对话试诊」只对指定的已启用管理员 admin 开放。可文字起聊或直接发照片、短视频，逐轮追问和补充。照片每次 1 至 3 张共 7 MB 以内，视频每次 1 段，1 秒至 3 分钟、300 MB 以内。按时段与局部画面变化选取代表帧，长视频再按初读疑点复核相邻时刻，最多分析 36 个时间点。同一条鱼的多个问题分别记录、分别核实。独立进程通过专用 Unix 套接字处理，不读取管理会话、客户资料、上传目录或数据库。外部模型调用有费用。详见[试诊隐私、调用次数和上下文限制](../README.md#管理员对话试诊)。用隔离的数据库和模拟模型运行 `node scripts/verify-fish-triage.mjs`，验证电脑和手机多轮、权限、回看时间点、停止和清空。

从已核验的管理发布目录构建试诊镜像。先导出与 RELEASE.env 一致的 RELEASE_REVISION 和指向云测专用密钥文件的 TRIAGE_TEST_KEY_FILE。密钥文件位于发布目录外，仅容器内的 node 用户可读，不能写入 Compose 环境、命令行、镜像或日志。管理后端继续使用内部网络和空的模型凭据。首次启动时让试诊容器先挂载空的套接字卷，以便继承镜像中目录的所有者。

```sh
test -n "$RELEASE_REVISION" && test -r "$TRIAGE_TEST_KEY_FILE"
docker build --network none --build-arg RELEASE_REVISION="$RELEASE_REVISION" \
  -t "fishroom-triage-test:$RELEASE_REVISION" -f deploy/cloud-test/triage.Dockerfile .
docker volume inspect fishroom-triage-test >/dev/null 2>&1 || \
  docker volume create --label com.docker.compose.project=fishroom-cloud-test \
    --label com.docker.compose.volume=triage-socket fishroom-triage-test
docker compose --env-file RELEASE.env -f deploy/cloud-test/triage.yml up -d --no-build --wait triage
```

随后按正常流程更新云测前后端。检查试诊容器镜像标签、运行用户、健康状态、只读密钥、无端口和后端只读套接字。用公开样片检查带版本号的报告及会员计费记录无变化。健康检查只检测进程、密钥文件和技能加载，不能证明模型已正确识图。试诊中断不影响管理系统启动。若需撤回，切回核验过的上个云测前后端版本，再对试诊服务执行 `stop triage` 或切回对应镜像。无需恢复业务数据库，不操作正式站点或小程序。

### 海水鱼识别图库

本环境只读云测库的品种数据。按[图库维护说明](../README.md#维护图库和本地图像检索)构建独立的缩略图和向量索引。将合规 JPEG 放在私有 `CLOUD_TEST_MEDIA_DIR` 下的 `fish-atlas/`，以主图 URL 的完整 SHA-256 加 `.jpg` 命名，通过原只读挂载访问。下载前按云测当前品种 ID 和图片 URL 筛选，禁止复制正式库数据目录或签名凭据。切换前后逐张验证校验和，确认现有媒体映射文件未改动。缩略图缺失时跳过该候选，不连接正式站补图。

验证管理后端只读挂载 `fishroom-atlas-v1-test`，识图容器只接收候选缩略图。确认一次实际查询有视觉候选，原图与对照图都参与复核，匿名访问失败，试诊与识别不可互用续接凭据，会员设置、账户余额和业务表未被修改。
