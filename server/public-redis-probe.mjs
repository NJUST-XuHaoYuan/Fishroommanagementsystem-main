// In the backend container: node server/public-redis-probe.mjs [siteId] [stockItemId]
// Read-only: PostgreSQL SELECT, Redis AUTH/GET. No keys, URLs, or fish data in output.
import pg from "pg";
import { validateCloudTestEnvironment } from "./cloud-test-access.mjs";
import { createPublicRedis } from "./public-redis.mjs";

validateCloudTestEnvironment();
const env = process.env;
const stateId = "main";
const site = (process.argv[2] ?? "all").trim() || "nanjing";
const stock = (process.argv[3] || "").trim();
const redis = createPublicRedis({ stateId });
const db = new pg.Client({
  ...(env.DATABASE_URL ? { connectionString: env.DATABASE_URL } : {
    host: env.PGHOST || "127.0.0.1", port: Number(env.PGPORT || 5432),
    database: env.PGDATABASE || env.POSTGRES_DB || "fishroom",
    user: env.PGUSER || env.POSTGRES_USER || "fishroom",
    password: env.PGPASSWORD || env.POSTGRES_PASSWORD || "fishroom_local_password",
  }),
  connectionTimeoutMillis: 3000, query_timeout: 3000,
});
try {
  await db.connect();
  const { rows } = await db.query("SELECT revision::text AS version FROM app_state WHERE id = $1", [stateId]);
  const revision = rows[0]?.version;
  const kind = stock ? "bio-records" : "catalog";
  const hit = await redis.get(kind, stock ? JSON.stringify([site, stock]) : site, revision);
  console.log(JSON.stringify({
    kind, hit: Boolean(hit), revision,
    items: hit ? (stock ? hit.value : hit.value.stock).length : undefined,
    remainingMs: hit ? hit.expiresAt - Date.now() : undefined,
  }));
  if (!hit) process.exitCode = 1;
} catch {
  console.error("Could not check public Redis cache");
  process.exitCode = 2;
} finally {
  await db.end();
}
