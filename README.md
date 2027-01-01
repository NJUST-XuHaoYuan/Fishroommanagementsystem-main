# 鱼房管理系统

后续开发先读 [开发与发布规范](docs/开发与发布规范.md) 和 [性能与安全核查](docs/性能与安全核查-2026-12-28.md)。已分表环境的备份和恢复另见 [维护历史存储说明](deploy/bio-storage/README.md)。

这是从 Figma Make 导出的鱼房管理系统初稿。当前版本已改为完全本地独立运行，不再依赖 Supabase。

## Docker 本地部署

```bash
docker compose up --build -d
```

启动前必须设置会话密钥、人员敏感数据密钥和数据库密码。身份证号、工资银行卡号、开户名与开户行使用独立的 AES-256-GCM 字段级加密；身份证正反面和学历证明图片使用同一人员数据 keyring、按附件独立加密后存入受保护目录，不会通过公开上传地址访问：

```env
AUTH_SESSION_SECRET=请替换为高强度随机值
PERSONNEL_DATA_KEYRING_JSON={"activeKid":"personnel-v1","keys":{"personnel-v1":"请替换为 openssl rand -base64 32 的输出"}}
POSTGRES_PASSWORD=请替换为高强度数据库密码
```

轮换人员数据密钥必须分阶段进行：先让所有运行实例和回滚配置同时持有旧、新密钥，再把 `activeKid` 指向新密钥并逐一重启；健康检查通过表示数据库敏感字段和已登记私密附件均已完成重新加密。确认所有实例、附件及仍在保留期内的备份都不再依赖旧密钥前，不得移除旧 `kid`。不要把真实密钥提交到代码仓库或发版包。

启动后打开：

```text
http://127.0.0.1:8787
```

数据会保存在同一个容器里的本地 PostgreSQL 中。PostgreSQL 数据目录挂载到 Docker 命名卷 `fishroom-postgres-data`，上传文件（包括加密的人员私密附件）挂载到 `fishroom-uploads`，升级容器时不会随容器消失；备份与恢复必须同时覆盖数据库和该上传卷。

镜像会把完整项目源码、`node_modules` 依赖、生产构建产物和 PostgreSQL 服务都放进同一个容器。运行时不会挂载宿主机代码目录，只挂载 Docker 数据卷。

常用命令：

```bash
docker compose ps
docker compose logs -f
docker compose down
```

## 生成正式源码发版包

每次发版前必须跑完全部属性测试，未通过禁止发布。新缺陷和改进要同时补入[历史清单](docs/历史问题与属性测试.md)和可执行测试。后续对话按[开发与发布规范](docs/开发与发布规范.md#发版前的强制属性测试)执行。

在已提交、工作区干净的版本打包时，脚本会自动重跑全套属性测试。

```bash
pnpm release:source
```

脚本只打包当前 Git 提交，会在 `release-output/fishroom-management-<commit>/` 生成源码包、`RELEASE.env`、清单和 SHA-256 校验文件。它会排除小程序、环境变量、凭据、上传、备份、构建产物和 Git 元数据，并在校验完成前把候选产物留在临时目录。生成发版包不会自动部署生产；[云测](deploy/cloud-test/README.md#每次更新前)和[生产](deploy/README.md#发版前逐环境复验)发版前还要分别为同一提交运行 `pnpm release:check` 并提供对应环境的检查结果。[微信端](wechat-miniprogram/README.md#正式发布前)上传、送审和发布单独检查。

进入同容器里的 PostgreSQL：

```bash
docker exec -it fishroom-management-local psql -U fishroom -d fishroom
```

## 本地独立运行说明

- 前端 API 调用已从 Supabase Edge Function 改为 `/api/state`。
- `server/local-server.mjs` 同时提供静态页面和本地状态 API，并将状态存入 PostgreSQL 的 `app_state` 表。
- 生产容器里会先启动 PostgreSQL，再由 `node server/local-server.mjs` 运行应用服务。

## AI 助手与飞书集成

登录系统后，右下角会出现 AI 助手入口。助手会读取当前场地的库存、订单、发货、损耗和养护摘要，只做只读问答，不会直接修改业务数据。

后端通过环境变量配置 AI 服务：

```env
AI_API_KEY=sk-...
AI_API_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
AI_TEMPERATURE=0.2
```

`AI_API_BASE_URL` 支持 OpenAI-compatible 的 Chat Completions 服务。没有配置 `AI_API_KEY` 时，助手仍会显示系统摘要，但不会调用模型。

飞书有两种接入方式：

```env
# 从系统内把 AI 问答摘要推送到飞书自定义机器人
FEISHU_WEBHOOK_URL=
FEISHU_WEBHOOK_SECRET=

# 飞书里直接问机器人，并由系统回复消息事件
FEISHU_APP_ID=
FEISHU_APP_SECRET=
FEISHU_VERIFICATION_TOKEN=
FEISHU_DEFAULT_SITE_ID=all
```

飞书应用事件订阅的请求地址配置为：

```text
http://你的域名或服务器地址/api/assistant/feishu/events
```

如果启用了飞书事件回调加密，需要先关闭加密，或再补充解密逻辑；当前版本支持 verification token 校验和文本消息回复。

## 移缸签发与签收

- 同场地和跨场地移缸均从「日常管理」选择鱼只，点击「签发移缸」。此时不必指定目的缸。
- 签发后鱼只进入「移缸在途」，不计入原缸实物数量，不展示在公开鱼单/小程序，也不能新选入订单、补发或实际出库。原订单、健康状态、采购批次和售价保留。
- 鱼到达后，在目的场地的子缸点击「签收入缸」，从全场地在途列表搜索、勾选并确认。可以分批签收，也可以签回原缸；签收后才计入目的缸，并按原鱼单规则恢复展示。
- 在途列表仅向有日常管理修改权限的人员开放，签收目标必须是其授权场地。全场地列表不开放客户、订单和成本；移缸备注请勿填写敏感信息。
- 系统保留签发人、签发时间、原缸位以及签收人、签收时间和目标缸位，移缸历史不可手工修改或删除。库存编辑页不再直接修改现有鱼只的缸位。
- 发布后请刷新已打开的管理页面；旧版直接移缸请求会提示刷新。重复点击不会重复移缸，状态冲突时刷新在途列表后再确认。
