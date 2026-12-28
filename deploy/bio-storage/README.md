# 鱼只维护历史与小程序展示缓存

上线前先备份数据库及配置，验证转储可读，记录各环境正在运行的镜像。切换时停止同库所有后端写入，执行本目录的 migrate.sql，使用 psql 的 ON_ERROR_STOP 模式。脚本在事务内按数组顺序逐条校验，保留重复或缺少编号的旧记录。验证 app_state_history.data 与迁移前 app_state.data 相等后，以 FISHROOM_BIO_STORAGE=records 启动后端。已迁移数据库在后续发版及恢复备份时也须保留此设置。

完整备份使用 pg_dump，包括 app_state 和 app_bio_records。日常读写应按 state_id、鱼只或记录编号查询。全量只读导出可使用 app_state_history。写入前在同一事务内用单独的 SELECT FOR UPDATE 锁定 app_state 对应行，修改历史后更新主行版本。数据库约束阻止在主行重新写入 bioRecords。

回退前停止后端，保存最新两表数据，执行 rollback.sql。该脚本按当前顺序回填，包括新版本运行期间的写入。核对完整数据一致后，移除 FISHROOM_BIO_STORAGE 设置并切回旧版。失败时保留现场和备份，先查清差异。

FISHROOM_REDIS_URL 可选。每个环境使用独立的内部网络、实例和随机密码，无对外端口。仅缓存公开商品列表与公开单鱼记录，最大有效期 5 分钟，按数据库版本隔离。缓存可清空，无需持久化。请勿在日志中输出连接串。后端请求过该场地的公开列表后，运行 `node server/public-redis-probe.mjs all` 可只读验证当前版本的缓存。不可用时自动使用本机缓存和数据库。
