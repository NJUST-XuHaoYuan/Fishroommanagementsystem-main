import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { createServer } from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createPublicRedis } from "./public-redis.mjs";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

const redisUrl = process.env.FISHROOM_TEST_REDIS_URL;
const localRedis = { skip: !redisUrl && "Set FISHROOM_TEST_REDIS_URL to a disposable loopback Redis" };
const exampleSessionSecret = () => `example-redis-test-${randomUUID()}`;
function environment() {
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(redisUrl).hostname));
  return {
    FISHROOM_REDIS_URL: redisUrl, FISHROOM_REDIS_NAMESPACE: randomUUID(),
    AUTH_SESSION_SECRET: exampleSessionSecret(), RELEASE_REVISION: "test-build",
  };
}

test("disabled or unresponsive Redis fails open with bounded concurrency and cooldown", async t => {
  const disabled = createPublicRedis({ env: {} });
  assert.equal(await disabled.get("catalog", "all", "1"), null);
  const server = createServer(socket => { socket.resume(); });
  let connections = 0;
  server.on("connection", () => connections++);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const cache = createPublicRedis({
    env: { FISHROOM_REDIS_URL: `redis://127.0.0.1:${server.address().port}` }, secret: "temporary",
  });
  const start = Date.now();
  const reads = await Promise.all(Array.from({ length: 32 }, () => cache.get("catalog", "all", "1")));
  assert.ok(reads.every(item => item === null));
  assert.ok(Date.now() - start < 1500);
  assert.ok(connections > 0 && connections <= 8);
  const before = connections;
  assert.equal(await cache.get("catalog", "all", "1"), null);
  assert.equal(connections, before);
});

test("a cache entry copied to another key cannot pass verification", async t => {
  let saved;
  const server = createServer(socket => socket.once("data", request => {
    if (request.includes("\r\nSET\r\n")) {
      const parts = request.toString("latin1").split("\r\n");
      saved = Buffer.from(parts.slice(6, -5).join("\r\n"), "latin1");
      socket.end("+OK\r\n");
    } else {
      socket.write(`$${saved.length}\r\n`);
      socket.end(Buffer.concat([saved, Buffer.from("\r\n")]));
    }
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const cache = createPublicRedis({
    env: { FISHROOM_REDIS_URL: `redis://127.0.0.1:${server.address().port}` }, secret: "temporary",
  });
  const value = { stock: [{ id: "鱼" }] };
  assert.ok(await cache.set("catalog", "all", "1", value, Date.now() + 5000));
  assert.deepEqual((await cache.get("catalog", "all", "1"))?.value, value);
  assert.equal(await cache.get("catalog", "nanjing", "1"), null);
  assert.equal(await cache.get("catalog", "all", "2"), null);
  saved[0] ^= 1;
  assert.equal(await cache.get("catalog", "all", "1"), null);
});

test("real Redis enforces original expiry, revision, environment, release and signing key", localRedis, async () => {
  const env = environment();
  const create = extra => createPublicRedis({ env: { ...env, ...extra } });
  const cache = create();
  const value = { stock: [{ id: "蓝鱼\r\n".repeat(50_000) }] };
  const expiresAt = Date.now() + 1000;
  assert.equal(await cache.set("catalog", "all", "12", value, expiresAt), true);
  assert.deepEqual(await create().get("catalog", "all", "12"), { value, expiresAt });
  for (const variant of [
    { AUTH_SESSION_SECRET: exampleSessionSecret() }, { RELEASE_REVISION: "other" }, { FISHROOM_BIO_STORAGE: "records" },
    { FISHROOM_CLOUD_TEST: "true" }, { PGDATABASE: "other" }, { FISHROOM_REDIS_NAMESPACE: randomUUID() },
  ]) assert.equal(await create(variant).get("catalog", "all", "12"), null);
  assert.equal(await cache.get("catalog", "all", "13"), null);
  assert.equal(await cache.get("bio-records", "all", "12"), null);
  assert.equal(await cache.set("catalog", "all", "", value, expiresAt), false);
  assert.equal(await cache.set("bio-records", "id", "12", null, expiresAt), false);
  assert.equal(await cache.set("catalog", "all", "12", "a".repeat(4 * 1024 * 1024), expiresAt), false);
  await delay(Math.max(0, expiresAt - Date.now()) + 5);
  assert.equal(await cache.get("catalog", "all", "12"), null);
});

test("real Redis serves a second HTTP process, then L1, without crossing sites or visibility changes", localRedis, async t => {
  const env = environment();
  const data = structuredClone(stockPricingFixture);
  Object.assign(data.state, {
    _publicCatalogPolicySchemaVersion: 1, publicCatalogPolicy: {}, orders: [], shipments: [],
    stock: data.state.stock.slice(0, 3),
    bioRecords: [
      { id: "visible", siteId: "nanjing", stockItemId: "follower", date: "2026-11-02", text: "公开", photos: ["/uploads/public.jpg"], videos: [] },
      { id: "hidden", siteId: "nanjing", stockItemId: "follower", date: "2026-11-03", text: "PRIVATE_RECORD", publicHidden: true, photos: ["/uploads/hidden.jpg"], videos: [] },
    ],
  });
  const first = await startMutableRouteServer(data, { env });
  t.after(() => first.stop());
  const catalog = "/api/public/catalog?siteId=nanjing";
  const timeline = "/api/public/bio-records?stockItemId=follower&siteId=nanjing";
  const original = [await first.request(catalog), await first.request(timeline)];
  assert.deepEqual(original[1].body.bioRecords.map(row => row.id), ["visible"]);
  const second = await startMutableRouteServer(data, { env });
  t.after(() => second.stop());
  for (const [index, path] of [catalog, timeline].entries()) {
    const shared = await second.request(path);
    assert.equal(shared.response.headers.get("X-Fishroom-Cache"), "redis", second.output);
    assert.equal(shared.response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(shared.body, original[index].body);
    assert.doesNotMatch(JSON.stringify(shared.body), /PRIVATE_RECORD|hidden.jpg|PRIVATE_JY_FOLLOWER/);
    assert.equal((await second.request(path)).response.headers.get("X-Fishroom-Cache"), "memory");
  }
  assert.equal((await second.request(timeline.replace("nanjing", "jiangyin"))).response.status, 404);
  const token = await second.login("pricing-admin", PRICING_TEST_PASSWORD);
  const saved = await second.request("/api/maintenance-records/public-visibility", {
    token, body: { kind: "bio", recordId: "visible", hidden: true, expectedHidden: false },
  });
  assert.equal(saved.response.status, 200);
  assert.deepEqual((await second.request(timeline)).body.bioRecords, []);
  assert.deepEqual((await second.request(catalog)).body.catalog.bioRecords, []);
});

test("L1 refresh uses the original expiry and a Redis outage cannot extend or bypass it", async () => {
  const source = await readFile(new URL("./local-server.mjs", import.meta.url), "utf8");
  const helpers = source.slice(source.indexOf("function cachedPublicProjection("), source.indexOf("function publicCatalogProjectionFromRow("));
  let now = 0, reads = 0, available = true, shared;
  const cache = new Map();
  const { read, store } = runInNewContext(helpers + "\n({read: readPublicProjection, store: storePublicProjection})", {
    publicCatalogCache: cache, PUBLIC_REDIS_CHECK_MS: 30_000, PUBLIC_PROJECTION_CACHE_TTL_MS: 300_000,
    Date: { now: () => now },
    publicRedis: {
      enabled: true,
      set(kind, id, revision, value, expiresAt) { shared = { value, expiresAt }; },
      async get() { reads++; return available ? shared : null; },
    },
  });
  const value = { stock: [{ id: "follower" }] };
  store(cache, "all", "1", value, 8);
  now = 29_999;
  assert.equal((await read(cache, "all", "1")).value, value);
  assert.equal(reads, 0);
  now = 30_000;
  await Promise.all(Array.from({ length: 10 }, () => read(cache, "all", "1")));
  assert.equal(reads, 1);
  assert.equal(cache.get("all").expiresAt, 300_000);
  available = false;
  now = 299_999;
  assert.equal((await read(cache, "all", "1")).value, value);
  assert.equal(reads, 2);
  now = 300_000;
  assert.equal((await read(cache, "all", "1")).hit, false);
  store(cache, "all", "1", value, 8);
  assert.equal((await read(cache, "all", "2")).hit, false);
});
