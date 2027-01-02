# Fishroom split Docker deployment

正式源码发版包把系统拆为三个镜像：

- `fishroom-frontend:<RELEASE_VERSION>`：前端与 `/api/` 反向代理。
- `fishroom-backend:<RELEASE_VERSION>`：Node API 服务。
- `fishroom-database:<RELEASE_VERSION>`：PostgreSQL 初始化镜像。

发版目录会同时提供：

- `fishroom-management-<commit>.tar.gz`：经路径排除和凭据扫描后的源码包。
- `RELEASE.env`：只含 commit、短版号和构建时间，不含密码或密钥。
- 包外 `fishroom-management-<commit>.RELEASE_MANIFEST.json` 与包内 `RELEASE_MANIFEST.json` 均含打包时的完整属性测试结果和版本。源码包校验值只在包外提供。
- `SHA256SUMS`：源码包校验值。

源码包不会包含小程序、`.env`、数据库备份、上传文件、Docker 镜像归档或任何生产凭据。

## 1. 校验并解压

```bash
sha256sum -c SHA256SUMS
tar -xzf fishroom-management-<commit>.tar.gz
cd fishroom-management-<commit>
```

包内 `.release-revision`、`RELEASE.env` 和 `RELEASE_MANIFEST.json` 应指向同一个完整 commit。

## 发版前逐环境复验

每次打包使用 `pnpm release:source`。云测先按[云测说明](cloud-test/README.md#每次更新前)验证，生产沿用相同源码包。**每次生产部署前**，在装好依赖、工作区干净的 Git 仓库根目录运行下列命令。将 `release_dir` 设置为本次校验并解压后的本地目录，位于 Git 工作区之外或被忽略的 `release-output/` 中。

```bash
set -eu
: "${release_dir:?请设置已解压的版本目录}"
revision=$(cat "$release_dir/.release-revision")
pnpm --silent release:check production "$revision" > "$release_dir/RELEASE_CHECK.json"
node "$release_dir/scripts/property-report.mjs" "$revision" production
```

失败立即停发，不得复用上次结果。保留本次记录，随已验包交付 `RELEASE_CHECK.json` 到生产版本目录，与包内 `RELEASE_MANIFEST.json` 同级。不要改写原始归档或覆盖其校验文件。服务端使用支持 BuildKit 的 Docker，正式镜像构建时核对两份记录和版本。单独更新服务、重新推广或沿用已建镜像时同样要先重跑上面的检查，核实镜像来源后再切换。检查记录不含密钥，也不取代备份、隔离和服务验证。

即使打包、解包使用 `umask 077`，试诊和数据库初始化也应能以普通用户读取所需文件。构建时只调整镜像内的 `/srv/triage` 源码副本与 `/checked/001-init.sql`。确认服务用户可进入目录、可读源码、不可写入。不得放开宿主机发布目录、私有配置、密钥或数据卷的权限。

## 2. 首次部署：建立版本目录外的生产配置与上传目录

```bash
sudo install -d -m 700 -o "$(id -un)" -g "$(id -gn)" /srv/fishroom/config
sudo install -d -m 750 -o "$(id -un)" -g "$(id -gn)" /srv/fishroom/uploads
install -m 600 deploy/.env.example /srv/fishroom/config/production.env
```

以上路径可按服务器规范调整，但必须是不会随版本目录更换的绝对路径。编辑 `/srv/fishroom/config/production.env`，至少替换以下四项：

```env
AUTH_SESSION_SECRET=replace_with_long_random_session_secret
PERSONNEL_DATA_KEYRING_JSON={"activeKid":"personnel-v1","keys":{"personnel-v1":"replace_with_32_byte_base64_key"}}
POSTGRES_PASSWORD=replace_with_strong_database_password
UPLOADS_DIR=/srv/fishroom/uploads
```

- 会话密钥可用 `openssl rand -base64 48` 生成。
- 人员敏感数据密钥必须单独用 `openssl rand -base64 32` 生成，不能复用会话密钥。
- 身份证号、银行卡开户名、银行卡号、开户行使用 AES-256-GCM 字段级加密；身份证正反面和学历证明图片按附件独立加密后保存在 `UPLOADS_DIR/.personnel-private`，只能通过鉴权接口访问。
- 密钥轮换必须分阶段进行：先让所有实例和回滚配置同时持有旧、新密钥且保持旧 `activeKid`；再切换新 `activeKid` 并逐一重启。健康检查通过表示数据库字段和已登记私密附件均已完成重新加密。确认所有实例、附件及仍在保留期内的备份都完成过渡后，才能移除旧 `kid`。
- `/srv/fishroom/config/production.env` 和真实密钥不得放入 Git、发版包、聊天记录或镜像层。
- 普通升级必须继续使用这同一份生产配置，不能再次从 `deploy/.env.example` 创建或覆盖。
- 已有数据库卷上不能随意更换 `POSTGRES_PASSWORD`；人员密钥轮换时不能删除任何仍用于历史数据的旧密钥。两者都只能按受控轮换流程修改。

## 3. 构建带版本指纹的镜像

从源码包根目录执行：

```bash
docker compose \
  --env-file /srv/fishroom/config/production.env \
  --env-file RELEASE.env \
  -f deploy/docker-compose.separated.yml \
  build
```

Compose 会把 `RELEASE.env` 中的完整 commit 和构建时间传给三个 Dockerfile，并使用短 commit 作为不可变镜像标签。Dockerfile 使用锁定的 `pnpm-lock.yaml` 安装依赖；缺少版本参数时构建会直接失败。

构建后可核对 OCI 标签：

```bash
docker compose \
  --env-file /srv/fishroom/config/production.env \
  --env-file RELEASE.env \
  -f deploy/docker-compose.separated.yml \
  images -q backend | xargs docker image inspect \
  --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}'
```

输出必须与 `.release-revision` 完全一致。

## 4. 升级前备份并启动

生产升级前先对数据库和 `UPLOADS_DIR` 指向的稳定上传目录做独立备份（该目录包含加密的人员证件与学历附件），并记录当前三个镜像 digest 作为回滚点。本源码包不携带生产数据或备份。升级时继续复用上一版的 `/srv/fishroom/config/production.env`，不要复制新版示例文件覆盖它。

```bash
docker compose \
  --env-file /srv/fishroom/config/production.env \
  --env-file RELEASE.env \
  -f deploy/docker-compose.separated.yml \
  up -d
```

从 [HTTPS 管理入口](https://marineforest.com.cn/) 登录。以下命令仅在服务器本机核对版本和健康状态。

```bash
curl -fsS http://127.0.0.1:8787/api/version
curl -fsS http://127.0.0.1:8787/api/health
```

`/api/version` 返回的 `revision` 必须与 `.release-revision` 一致。人员敏感数据密钥缺失时，生产后端会拒绝启动，避免以明文模式降级运行。

## AI 鱼病分析

更新管理系统后，生产环境的 `GET /api/mini/fish-analysis/offer` 可核对单价、是否开放和同意版本。云测预建相同的积分表，访问接口仍需云测登录。首次安装默认关闭，每份有效报告 50 积分，界面可改为 1 到 100000 的整数。员工无配置权限，云测的会员服务不连接外部模型。后台与小程序分开发版。

### 管理员海水鱼识别

在「AI 中心 → AI 鱼病分析 → 海水鱼识别」上传照片或一段视频，首轮可不填文字。后续可追问、补图或纠正目标。每次给出常用名、判断把握、可见特征及相似种区别。视频回看时间来自实际传入的采样帧，抽样不代表逐帧检查。

仅对已启用的指定管理员开放。媒体和请求限制与试诊共用，续接按登录、来源和模式隔离。不新增病例、报告或积分流水，不改变会员服务设置。每张照片或每段视频抽帧先独立观察一次，每个有足够对照图的目标再复核两次，遇到分歧可能增加一次。每次最多复核 12 个目标，无关画面不进入对照。纯文字追问使用加密续接中的文字摘要。各阶段对无法解析的模型 JSON 最多额外重试一次，多鱼和长视频会增加耗时和 DeepSeek 费用。

管理后端只读当前环境品种库的身份、分类、名称和主图字段。相同图片有不同物种标签时排除，同种图片按物种合并。按位置、体形、条纹、头尾和鳍部特征召回，同时保留相似种。单鱼照片优先用能定位的清楚局部检索，局部不可用或没有结果时回到整图。多鱼照片只对明显主鱼补充整图检索，其他个体分别使用自己的局部。每次请求最多串行编码六幅，检索预算 18 秒。视频按目标所在片段和原帧复核，混养画面不借用其他鱼的裁切图。服务只向 DeepSeek 传入选定画面、必要的局部放大、少量经过转码的品种图及鉴别特征，不提交图库地址、签名、库存和订单。结果中可展开本轮实际使用的图库缩略图。缩略图不进入下一轮对话，不保存用户原片。服务拒绝识别时也可能列出已经比对但无法确定的候选图。

#### 维护图库和本地图像检索

- 默认本地查图使用独立的管理端接口，见[图库操作和验收](../docs/海森识鱼图库.md)。正式站使用独立只读卷 `fishroom-gallery-v1-production`，Compose 卷标签为 `gallery-previews`，只挂到管理后端 `/run/fishroom-gallery`。仅放本环境经核对的 JPEG，每个索引键正好一张，逐个校验长度和 SHA-256。不得挂到前端或模型服务，也不得在卷内写入签名文件或原始影像。更新使用新卷并保留原卷以便回退。云测沿用独立只读缩略图目录。
- 数据库备份覆盖 `fish_gallery_photos` 和 `fish_gallery_events`。首次上线允许且只允许新增这两张表以及它们的索引、约束。核对升级前后既有表结构、业务记录和权限。应用回退时保留附表，避免覆盖之后的补图。确认匿名拒绝、缩略图能读取、未发送模型请求、真实检索有返回。

- 仅用户主动选择 DeepSeek 模式时，正式站从允许的品种主图路径取图，COS 使用短时签名。请求不跟随重定向。云测使用本环境专属只读缩略图，见[云测部署](cloud-test/README.md#海水鱼识别图库)。查询每次重读品种，转码图最多短时缓存 96 张。改名和下架随当前记录生效。新主图可通过准确名称进入候选，补充花纹和视觉索引后才能完整参与检索。
- 手工核对主图后，在 `server/fish-atlas-traits.json` 按主图 URL 的 SHA-256 前 24 位小写十六进制填写小写学名及可见特征。学名改变会使旧特征失效。不得用客户照片、私有备注、URL 或签名作为标签。变更受信任的主图请使用新 URL，避免旧索引错配。
- 从当前环境的有效品种主图生成仅包含合规 JPEG 的私有目录。每张使用完整 URL 摘要命名，扩展名为 `.jpg`。云测按相同规则生成。仅使用后端 `atlasThumbnail` 通过格式和大小检查的单帧图片。禁止使用上传目录作为输入。
- 准备 [ONNX Runtime Web 1.24.3](https://www.npmjs.com/package/onnxruntime-web/v/1.24.3) 的 `ort.wasm.bundle.min.mjs`、`ort-wasm-simd-threaded.wasm` 和 [DINOv2 Small 量化权重](https://huggingface.co/Xenova/dinov2-small/tree/c2bb04a51fab207c420665f1946016107bffc701/onnx) 的 `model_quantized.onnx`。同时保留两者的许可证和第三方声明。载入前按 `server/fish-atlas-vision.mjs` 中的固定 SHA-256 校验文件。离线执行 `node deploy/build-fish-atlas.mjs <合规缩略图目录> <运行文件目录> <新目录>/vectors-v1.bin`，需要 Node.js 和 FFmpeg。文件不进 Git、构建上下文或网站静态资源。
- 云测与正式站分别使用 `fishroom-atlas-v1-test`、`fishroom-atlas-v1-production`。只把对应环境的向量文件、运行文件和许可证放入卷，按 Compose 工程设置 `atlas-visual` 卷标签，后端只读挂载至 `/run/fishroom-atlas`。更新使用新卷或在未挂载时准备，切换后重建后端进程。单独验证相似图检索能返回当前品种记录。视觉组件不可用时仍可按形态检索并对照实拍图。少于两张有效图时不定种。
- 复测必须包含用户授权的实际素材及未用于开发的独立照片，区分误认、拒判和漏检。核对缩略图、移动端、视频定位、会员服务开关与账目。回退时同步切回管理前后端和试诊服务，保留旧资产及备份。

### 管理员对话试诊

已启用的指定管理员 `admin` 可在「AI 中心 → AI 鱼病分析 → 对话试诊」用文字、照片或短视频开始，随后直接追问、纠正或补充影像。换鱼请点「新对话」。每条消息最多 1200 字，可附 1 至 3 张 JPG、PNG、WebP 照片（合计不超过 7 MB），或一段 1 秒至 3 分钟的 MP4、MOV 视频（H.264 或 HEVC，最多 300 MB、12000 帧）。新版管理页面用同源单次二进制请求上传视频，先核验身份、来源、同意和续接信息，再流式写入私有临时目录。最多检查 3 段，每段覆盖首尾和中间时段，在局部画面变化较大处取相邻帧。超过 15 秒的视频会根据初读疑点补看邻近时间点，整段最多送出 36 个不同时间点的画面，不提交声音。回看使用原片实际时间。可能遗漏短暂动作，不能按抽帧计算呼吸频率。照片和短片可分条发送。

首次发送和每次添加影像都要确认。纯文字通常调用一次 DeepSeek。照片和视频按全景与细节分开检查。观察模型看不到玩家提问、病史或先前结论。长视频的初读决定细看哪些相邻画面，复核模型只接收画面。综合鉴别结合观察、本轮和前文。发照片通常共 3 次，视频按时长通常共 3 至 7 次。若返回的 JSON 格式损坏，整轮最多额外重试一次，共用原超时。费用取决于实际模型用量，不扣会员积分。管理系统先转码为去元数据的 JPEG 再提交。请勿提交人脸、联系信息或未获许可的素材。外部服务按其自己的数据条款处理。用眼部特写、全身和背景交叉检查，有疑点要标出，镜检或化验才能区分的只给推测及对应条件下的方案。

同一条鱼的不同问题分别展示来源和复查重点，急症优先。多条鱼要按方位、外观或时段分开。一个问题的多种解释不等于多种病，条件性方案不能叠加。没有相应证据时保留要核查的表现，不附会治疗。明确更正后只撤销相关提示。

管理系统不保存试诊病例、对话、影像或报告。服务器解码使用的临时原片和抽帧在完成或中止后清理。旧版 JSON 消息保持原大小限制，页面更新后再上传较大视频。当前页保留消息和本地预览，后端将有限的文字及观察摘要加密后交回页面，不传回原图。摘要绑定当前登录、站点和后端进程，最多保留首轮及最近共 12 轮，较长内容会提前裁减。刷新、离开页面、退出、换账号或撤权后清空。两小时未继续或后端重启后，旧摘要失效，可保留未发送的草稿重新开始。试诊不依赖会员服务开关，无需开通或接入小程序。

[云测](cloud-test/README.md#管理员对话试诊)与正式站分别使用独立的试诊容器、套接字卷和对应环境的密钥文件。正式站的分离式后端显式设置 `FISHROOM_ADMIN_TRIAGE=production`，且要求生产运行模式。正式站允许 `https://marineforest.com.cn` 和 `https://www.marineforest.com.cn` 分别在本域提交。云测只允许 `https://test.marineforest.com.cn`。来源校验失败时保留本页输入，登录失效或撤权仍清空。两个环境标记冲突时拒绝请求。只有独立服务可读取试诊所需的密钥文件，管理后端仅挂载只读套接字。试诊服务不映射端口，不接触管理数据库、登录会话或上传目录。

正式站首次启用时，在核验过的发布目录中使用本版 `RELEASE.env` 的 `RELEASE_REVISION`。将 `TRIAGE_PRODUCTION_KEY_FILE` 指向发布目录外的正式环境密钥文件，确保仅运行试诊的用户可读。先启动试诊容器，再更新管理前后端，确保新卷归属正确。相同版本可复用已验证的无密钥云测镜像。使用前先完成[生产复验](#发版前逐环境复验)并核对镜像版本。

```sh
test -n "$RELEASE_REVISION" && test -r "$TRIAGE_PRODUCTION_KEY_FILE"
docker image tag "fishroom-triage-test:$RELEASE_REVISION" "fishroom-triage-production:$RELEASE_REVISION"
docker volume inspect fishroom-triage-production >/dev/null 2>&1 || \
  docker volume create --label com.docker.compose.project=fishroom-management \
    --label com.docker.compose.volume=triage-socket fishroom-triage-production
docker compose --env-file RELEASE.env -f deploy/triage.production.yml up -d --no-build --wait triage
```

发布后核对容器健康状态、只读挂载、匿名访问拒绝与试诊版本。用公开样片验证报告，再核对会员开关、价格和积分流水。撤回时先切回原管理前后端，再停用新增的试诊容器或恢复对应旧版。试诊不涉及数据库迁移。

### 会员分析服务

下列步骤仅在另行开通会员服务时执行。

1. 管理员通过 HTTPS 进入「AI 中心 → AI 鱼病分析」。在正式环境填写 DeepSeek API 密钥，选择「测试连接并保存」。服务器使用固定的 [DeepSeek 图像理解接口](https://api-docs.deepseek.com/zh-cn/guides/vision/) 和一张随机生成的双色测试图。调用可能产生模型费用，不扣会员积分。密钥只在通过测试后加密保存，后续页面不回显。
2. 核对单价、开启「小程序分析服务」并「保存服务设置」。换新密钥后须重新开启。留空测试现有密钥会保留原开关状态。改价、重新测试或停用均更新配置版本，处理中的旧报价不能结算。失败与信息不足不扣会员积分，但上游调用仍可能产生费用。
3. 需要小程序 AppID、已有人员加密密钥环、FFmpeg 和 ffprobe。服务使用独立用途的派生密钥。切换密钥环 activeKid 后，保留旧密钥，在本页留空重测以重加密并确认可用。备份仍须保留对应解密密钥。密钥不可读时禁止新分析。不要将密钥写入小程序、源码、发布包或工单。
4. 处理前检查会员身份和积分，模型处理期间不占用业务写锁。处理后重新检查会话、绑定、余额及版本。每位会员与客户每小时最多 12 次，全站每小时 200 次，单进程同时最多处理 2 次。相同编号幂等，相同内容在 10 分钟内优先复用已有报告。原片存于本机私有临时目录，转码清除声音和拍摄元数据，完成转换或失败后清理。视频仅提供按时间排序的帧。参考 [MSD 观赏鱼管理](https://www.msdvetmanual.com/exotic-and-laboratory-animals/aquarium-fish/management-of-aquarium-fish)，影像与饲养史不等同于确诊，具体用药须由水生动物兽医评估。
5. 数据库增量增加 `fish_analysis_settings`、`fish_analysis_events`、`mini_fish_cases`、`mini_fish_reports`。积分按 `completed` 的结算记录汇总。删除报告或注销账号不会返还积分。回退小程序不影响后台账本。后台回退前先关闭服务、确认没有进行中的分析。如已有已完成记录，必须保留新版积分读取逻辑，不能直接切到忽略该支出的版本。回退应用不删除表，也不回灌旧库。

## Domain and HTTPS

The production domain uses host-level Nginx while the Docker frontend remains
available on port `8787`:

- `nginx-fishroom.conf`: HTTP bootstrap proxy used before a certificate exists.
- `nginx-fishroom-ssl.conf`: HTTPS proxy and HTTP-to-HTTPS redirect.
- `certbot-dnspod-hook.py`: DNSPod DNS-01 hook for unattended certificate renewal.
- `certbot-reload-nginx.sh`: reloads Nginx after Certbot replaces a certificate.

The DNS hook reads `COS_SECRET_ID` and `COS_SECRET_KEY` from the running
`fishroom-backend` container. Those credentials must retain DNSPod record
permissions, and the container name can be overridden with
`FISHROOM_BACKEND_CONTAINER`.

## 5. 停止服务

```bash
docker compose \
  --env-file /srv/fishroom/config/production.env \
  --env-file RELEASE.env \
  -f deploy/docker-compose.separated.yml \
  down
```

不要在生产升级或普通停机时使用 `down -v`；它会删除数据库卷。

## AI 客服试聊

从管理系统「AI 中心 → AI 客服试聊」进入。入口和全部页面资源、知识操作、模拟客户、对话接口只允许已启用的 `admin` 账号，必须同时拥有管理员角色。其他管理员无权访问。浏览器使用管理系统同源的 HttpOnly 登录 Cookie，试聊页不接收登录令牌。线上使用 [HTTPS 试聊入口](https://marineforest.com.cn/#ai/service-trial)。原 IP 管理页点击试聊或鱼病分析时会导航到对应的固定 HTTPS 地址。首次使用该站的浏览器需要正常登录，成功后回到所选页面。跨站导航不复制登录凭据，云测与本地保持各自来源。

若 HTTPS 管理会话有效但浏览器丢失 Cookie，试聊通过同源请求让管理后端恢复原 Cookie。校验登录名、角色、有效期、账号状态与来源，再用仅含 Cookie 的请求核对试聊可用性。不会重签或延长登录期限，禁用本站 Cookie 时单独提示。AI 助手仍按现有场地授权打开，顶部入口与菜单共用一个窗口。

- 管理服务只读挂载独立套接字卷，生产使用 `fishroom-dsh-production`，云测使用 `fishroom-dsh-test`。两个服务都通过 `/run/fishroom-dsh/desk.sock` 访问各自的 DSH 容器。容器无公网端口，无管理数据库口令，不挂载业务上传目录。主应用不依赖试聊服务启动，连接失败由模块单独提示。
- 在客服项目构建独立镜像，使用其 `deploy/compose.dsh.yml`，在对应环境的专用目录配置镜像版本、卷名、数据目录和服务名。为每个环境分别初始化知识快照、只读挂载密钥。需要更新时先备份对应 SQLite 与知识文稿，不要重新初始化已有数据库。回退管理系统时可直接切回兼容版本，保留客服知识目录。
- 上线前以 `node --test server/dsh-trial.test.mjs src/app/utils/dashboardAccess.test.mjs` 做隔离验证。验证两个环境的容器指纹和套接字，检查未登录请求返回 401。确认其他管理员、财务、普通员工、仅看库存的账号均无法打开页面或提交试聊。不要使用真实顾客进行写入验收。
- 只有选中模拟客户才读取其订单。管理端根据服务器会话重新核对客户、订单所属和记录版本，发给 DSH 的订单摘要排除客户名、联系电话、订单号、地址、款项和内部备注。公开商品目录单独走小程序公开接口。云测与生产都可读取这份已公开目录，云测不会读生产客户库。试聊不发微信，不改变客户档案、订单、库存或积分。
