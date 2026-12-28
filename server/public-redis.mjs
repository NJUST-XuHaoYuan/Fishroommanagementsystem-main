import { createHmac, timingSafeEqual } from "node:crypto";
import { createConnection } from "node:net";

// A single bounded RESP2 exchange per L1 miss/write. No background reconnects,
// unbounded command queue, or persistent socket to block process shutdown.
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_ACTIVE = 8;
const DEADLINE_MS = 150;
const BACKOFF_MS = 3000;

function frame(...args) {
  const chunks = [Buffer.from(`*${args.length}\r\n`)];
  for (const arg of args) {
    const data = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg));
    chunks.push(Buffer.from(`$${data.length}\r\n`), data, Buffer.from("\r\n"));
  }
  return Buffer.concat(chunks);
}

function connectionOptions(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "redis:" || !parsed.hostname || !["", "/", "/0"].includes(parsed.pathname)
    || parsed.search || parsed.hash || (parsed.username && !parsed.password)) throw new Error("Unsupported Redis URL");
  const password = decodeURIComponent(parsed.password);
  const auth = !password ? null : parsed.username
    ? frame("AUTH", decodeURIComponent(parsed.username), password) : frame("AUTH", password);
  return { host: parsed.hostname.replace(/^\[|\]$/g, ""), port: Number(parsed.port || 6379), auth };
}

async function exchange({ host, port, auth }, command, isWrite) {
  const socket = createConnection({ host, port, noDelay: true });
  const timer = setTimeout(() => socket.destroy(new Error("Redis deadline")), DEADLINE_MS);
  try {
    socket.write(auth ? Buffer.concat([auth, command]) : command);
    const chunks = [];
    let length = 0, start = 0, end = 0;
    for await (const chunk of socket) {
      length += chunk.length;
      if (length > MAX_BYTES + 64) break;
      chunks.push(chunk);
      if (!end) {
        // Only inspect a bounded header until the full bulk length is known.
        const head = Buffer.concat(chunks, Math.min(length, 64)).toString("latin1");
        const prefix = auth ? "+OK\r\n" : "";
        if (length < prefix.length + 5) continue;
        if (!head.startsWith(prefix)) break;
        const reply = head.slice(prefix.length);
        if (isWrite && reply === "+OK\r\n") return true;
        if (!isWrite && reply === "$-1\r\n") return null;
        if (isWrite || !reply.startsWith("$")) break;
        const crlf = reply.indexOf("\r\n");
        if (crlf < 0 && length < 64) continue;
        const size = reply.slice(1, crlf);
        if (crlf < 0 || !/^\d{1,8}$/.test(size) || Number(size) > MAX_BYTES) break;
        start = prefix.length + crlf + 2;
        end = start + Number(size);
      }
      if (length < end + 2) continue;
      if (length !== end + 2) break;
      const bytes = Buffer.concat(chunks, length);
      if (bytes[end] !== 13 || bytes[end + 1] !== 10) break;
      return bytes.subarray(start, end);
    }
    throw new Error("Invalid Redis reply");
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

// Redis holds only public projections. Bind each value to the precise request,
// DB revision, deployment and signing key, even if a cache entry is misplaced.
export function createPublicRedis({
  env = process.env, secret = env.AUTH_SESSION_SECRET || env.SESSION_SECRET, stateId = "main",
} = {}) {
  const disabled = { enabled: false, get: async () => null, set: async () => false };
  if (!env.FISHROOM_REDIS_URL || !secret) return disabled;
  let connection;
  try {
    connection = connectionOptions(env.FISHROOM_REDIS_URL);
  } catch {
    console.warn("[public-redis] Invalid configuration, using local cache");
    return disabled;
  }
  const scope = createHmac("sha256", secret).update(JSON.stringify([
    "fishroom:public:v1", env.FISHROOM_REDIS_NAMESPACE, env.FISHROOM_CLOUD_TEST === "true",
    env.NODE_ENV, env.RELEASE_REVISION, env.RELEASE_BUILT_AT, stateId, env.FISHROOM_BIO_STORAGE,
    env.DATABASE_URL, env.PGHOST, env.PGPORT, env.PGDATABASE || env.POSTGRES_DB, env.PGUSER || env.POSTGRES_USER, env.PGOPTIONS,
    env.COS_BUCKET, env.COS_REGION, env.COS_PUBLIC_BASE_URL, env.COS_PREFIX,
  ])).digest();
  const cacheKey = (kind, id, revision) => {
    const digest = createHmac("sha256", scope).update(JSON.stringify([kind, id, String(revision)])).digest("hex");
    return `fishroom:public:v1:${kind}:${digest}`;
  };
  const sign = (key, body) => createHmac("sha256", scope).update(key).update(body).digest();

  let active = 0, retryAfter = 0;
  async function run(revision, action) {
    if (!revision || active >= MAX_ACTIVE || Date.now() < retryAfter) return null;
    active++;
    try {
      return await action();
    } catch {
      if (Date.now() >= retryAfter) console.warn("[public-redis] Cache unavailable, using local cache");
      retryAfter = Date.now() + BACKOFF_MS;
      return null;
    } finally {
      active--;
    }
  }

  return {
    enabled: true,
    get(kind, id, revision) {
      return run(revision, async () => {
        const key = cacheKey(kind, id, revision);
        const data = await exchange(connection, frame("GET", key), false);
        if (!data || data.length <= 32) return null;
        const body = data.subarray(32);
        if (!timingSafeEqual(data.subarray(0, 32), sign(key, body))) return null;
        const { value, expiresAt } = JSON.parse(body.toString("utf8"));
        if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null;
        return { value, expiresAt };
      });
    },
    async set(kind, id, revision, value, expiresAt) {
      // Skip negative results to keep arbitrary nonexistent IDs out of Redis.
      if (value == null || !Number.isSafeInteger(expiresAt)) return false;
      return await run(revision, async () => {
        const key = cacheKey(kind, id, revision);
        const body = Buffer.from(JSON.stringify({ value, expiresAt }));
        const ttl = expiresAt - Date.now();
        if (body.length + 32 > MAX_BYTES || ttl <= 0) return false;
        const data = Buffer.concat([sign(key, body), body]);
        return exchange(connection, frame("SET", key, data, "PX", ttl), true);
      }) === true;
    },
  };
}
