// Run with node scripts/bench-management.mjs [rounds]. Uses a disposable local
// PostgreSQL only. No caller-supplied URL, production config, customer data or login.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import pg from "pg";
import { paymentProofFixture, evidencePng, PRICING_TEST_PASSWORD } from "../server/test-support/payment-proof-fixture.mjs";
import { reconcileCommissionLedger } from "../server/commission-ledger.mjs";
import { restoreSliceBlocks } from "../src/app/utils/stateSliceBlocks.ts";
import { writePackingMedia } from "../server/test-support/packing-media.mjs";
import { maintenanceExpectedStockSnapshot } from "../server/maintenance-save-rules.mjs";

const rounds = Number(process.argv[2] || 5);
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 12);
const docker = async (...args) => (await promisify(execFile)("docker", args)).stdout.trim();
const tag = "fishroom-bench-" + randomUUID();
const rows = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const stamp = "2026-11-18T12:00:00+08:00";

function seed() {
  const s = paymentProofFixture().state;
  const template = s.stock[0], order = s.orders[0];
  s.customers = rows(2050, i => ({ id: "customer" + i, name: "合成客户" + i, source: "微信", notes: "隔离回归用例" }));
  s.stock = rows(15000, i => ({ ...template, id: "fish" + i, code: "F" + i, sold: i < 3600, lost: i >= 4500 && i < 9000 || i >= 9600,
    notes: "合成库存" + i, metadata: { seenAt: stamp, description: ("库存标记" + i).repeat(10) } }));
  s.tankGroups.push({ id: "group-qa", siteId: "nanjing", name: "维护测试", subTanks: [{ id: "tank-qa", name: "QA1" }] });
  for (let i = 3950; i < 3970; i++) s.stock[i].subTankId = "tank-qa";
  s.stock[9000].offTankTreatment = { id: "bucket-1", bucketNo: "12", siteId: "nanjing" };
  s.orders = rows(3600, i => ({ ...order, id: "order" + i, orderNo: "SO-2026-" + (i + 1), customerId: "customer" + (i % 2050),
    status: i < 3200 ? "completed" : "pending", createdAt: i < 1700 ? "2026-09-01T00:30:00+08:00" : order.createdAt,
    items: [{ ...order.items[0], stockItemId: "fish" + i, fishCode: "F" + i }], notes: ("合成记录" + i).repeat(18),
    payments: i >= 3200 ? [] : [{ id: "p" + i, type: "payment", amount: 1000, time: stamp, verifiedAt: stamp, verificationStatus: "verified" }] }));
  s.shipments = rows(3200, i => ({ id: "ship" + i, orderId: "order" + i, siteId: "nanjing", status: "delivered",
    shipMethod: "express", itemStockIds: ["fish" + i], actualShippingFee: 30, notes: ("合成运单" + i).repeat(20) }));
  s.notifications = rows(3200, i => ({ id: "notice" + i, createdAt: stamp, orderId: "order" + i,
    recipientUsername: i % 5 ? "other" : "pricing-admin", readAt: i % 3 ? "" : stamp,
    type: "sold_fish_condition", message: ("合成提醒" + i).repeat(15) }));
  s.operationLogs = rows(10000, i => ({ id: "audit" + i, time: stamp, module: "日常管理", detail: ("合成操作" + i).repeat(8) }));
  s.logs = rows(2300, i => ({ id: "log" + i, date: stamp, text: ("合成日志" + i).repeat(22), tankGroupId: "group-n", siteId: "nanjing" }));
  s.lossRecords = rows(4500, i => ({ id: "loss" + i, stockItemId: "fish" + (4500 + i), notes: ("报损记录" + i).repeat(10) }));
  s.stockStatusHistory = rows(4800, i => ({ id: "status" + i, stockItemId: "fish" + i, notes: ("状态记录" + i).repeat(8) }));
  s.waterQualityRecords = rows(900, i => ({ id: "w" + i, tankGroupId: "group-n", measuredAt: stamp, values: [{ parameterId: "ph", value: 8.1 }] }));
  if (process.argv[3] === "--cancel") {
    const target = s.orders[3200];
    s.batches.push({ ...s.batches[0], id: "batch-cancel", batchNo: "CANCEL-54" });
    for (let i = 3600; i < 3677; i++) {
      s.stock[i].batchId = "batch-cancel";
      if (i < 3653) {
        s.stock[i].sold = true;
        target.items.push({ ...target.items[0], stockItemId: s.stock[i].id, fishCode: s.stock[i].code });
      }
    }
    s.stock[3200].batchId = "batch-cancel";
    target.status = "shipped";
    s.shipments.push({ id: "ship-cancel", orderId: target.id, siteId: "nanjing", status: "outbound",
      shipMethod: "express", itemStockIds: target.items.map(item => item.stockItemId) });
  }
  s.commissionLedgerV1 = reconcileCommissionLedger(s).ledger;
  s.bioRecords = rows(120000, i => ({ id: "rec" + i, stockItemId: "fish" + (i % 15000), date: "2026-11-" + String(1 + i % 28).padStart(2, "0") + "T10:00:00",
    siteId: "nanjing", subTankId: "tank-n", operator: "synthetic-operator", text: "合成观察" + i, type: "观察",
    publicHidden: i === 3650, photos: i % 113 === 0 ? ["/uploads/2026-11/qa-" + i + ".jpg"] : [], videos: [] }));
  return s;
}

const work = await mkdtemp(join(tmpdir(), "fishroom-bench-"));
const samples = new Map();
let port, token, child, db, created;
const compact = { "X-Fishroom-Order-Reply": "changes-v1" };
async function call(label, route, body, headers = {}, status = 200) {
  const started = performance.now();
  const res = await new Promise((ok, fail) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/api/" + route, method: body ? "POST" : "GET",
      headers: { "accept-encoding": "gzip", "content-type": "application/json", ...(token && !route.startsWith("public/") ? { authorization: "Bearer " + token } : {}), ...headers },
      signal: AbortSignal.timeout(60000) }, ok);
    req.on("error", fail);
    req.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
  const chunks = [];
  for await (const part of res) chunks.push(part);
  const elapsed = performance.now() - started;
  const wire = Buffer.concat(chunks);
  const coding = res.headers["content-encoding"];
  const bytes = coding === "gzip" ? gunzipSync(wire) : coding === "br" ? brotliDecompressSync(wire) : wire;
  if (label === "order-list-browser" && !process.env.FISHROOM_BENCH_LEGACY) assert.equal(coding, "br");
  if (label === "order-list-new-session") assert.equal(coding, "gzip");
  const pdf = res.headers["content-type"] === "application/pdf";
  const json = pdf ? { pdf: bytes.subarray(0, 5).toString() } : JSON.parse(bytes);
  assert([status].flat().includes(res.statusCode), route + " HTTP " + res.statusCode + " " + (json.error || ""));
  if (route === "personnel/password" && json.token) {
    assert.ok(res.headers["set-cookie"]?.some(cookie =>
      cookie.includes(encodeURIComponent(json.token)) && cookie.includes("HttpOnly")), "Expected refreshed login cookie");
  }
  if (label) {
    const timings = samples.get(label) || [];
    timings.push({ ms: elapsed, appMs: Number(res.headers["server-timing"]?.split("=")[1]), bytes: bytes.length, wire: wire.length });
    samples.set(label, timings);
  }
  return json;
}

async function bootstrap() {
  assert.match(process.env.DOCKER_HOST || await docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}"),
    /^unix:\/\//, "Use a local Docker daemon");
  const password = randomUUID();
  await docker("run", "--detach", "--rm", "--pull=never", "--name", tag, "--tmpfs", "/var/lib/postgresql/data:size=1150m",
    "-e", "POSTGRES_PASSWORD=" + password, "-e", "POSTGRES_USER=qa", "-e", "POSTGRES_DB=bench_test", "-p", "127.0.0.1::5432", "postgres:17-alpine");
  created = true;
  const host = await docker("port", tag, "5432/tcp");
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const connectionString = "postgresql://qa:" + password + "@" + host + "/bench_test";
  db = new pg.Pool({ connectionString, connectionTimeoutMillis: 2000, max: 2 });
  for (let attempt = 0; attempt < 100; attempt++) {
    try { await db.query("SELECT 1"); break; } catch { await delay(100); }
  }
  await db.query("CREATE TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now())");
  const state = seed();
  const { bioRecords, ...core } = state;
  console.log("Seed bytes", Buffer.byteLength(JSON.stringify(core)), "history rows", bioRecords.length);
  await db.query("INSERT INTO app_state(id,data) VALUES ('main',$1::jsonb)", [JSON.stringify(state)]);
  await db.query(await readFile(new URL("../deploy/bio-storage/migrate.sql", import.meta.url), "utf8"));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  await mkdir(join(work, "uploads"));
  await writePackingMedia(join(work, "uploads"), photos);
  // Ephemeral credentials for the local example server only. No persistent key files.
  const exampleKeyring = JSON.stringify({ activeKid: "bench", keys: { bench: randomBytes(32).toString("base64") } });
  const start = () => startServer(connectionString, exampleKeyring);
  await start();
  return start;
}

async function startServer(connectionString, exampleKeyring) {
  token = undefined;
  child = spawn(process.execPath, [fileURLToPath(new URL("../server/local-server.mjs", import.meta.url))], {
    cwd: work, stdio: ["ignore", "pipe", "pipe"],
    env: { FISHROOM_BIO_STORAGE: "records", PATH: process.env.PATH, HOME: work, TMPDIR: work, NODE_ENV: "test", HOST: "127.0.0.1", PORT: String(port),
      DATABASE_URL: connectionString, AUTH_SESSION_SECRET: randomUUID() + randomUUID(), UPLOAD_DIR: join(work, "uploads"),
      PERSONNEL_DATA_KEYRING_JSON: exampleKeyring, FISHROOM_DISABLE_BACKGROUND_TASKS: "true", TRANSCODE_VIDEO_UPLOADS: "false" },
  });
  let ready = false;
  child.stdout.on("data", chunk => { if (chunk.toString().includes("Local Fishroom API/static server:")) ready = true; });
  child.stderr.on("data", () => {});
  for (let i = 0; i < 400 && !ready && child.exitCode == null; i++) await delay(50);
  assert(ready, "Isolated backend did not start");
  if (process.argv[3] === "--restart") {
    const health = await call(samples.has("initial-migration") ? "restart" : "initial-migration", "health");
    assert.equal(health.status, "ok");
    return;
  }
  assert.equal((await call(null, "auth/login", { username: "pricing-admin", password: "invalid-login" }, {}, 401)).token, undefined);
  if (!process.env.FISHROOM_BENCH_LEGACY) {
    await call(null, "auth/login", Buffer.from("invalid-json"), {}, 400);
    await call(null, "auth/login", { username: "test", password: "a".repeat(65536) }, {}, 413);
  }
  token = (await call(null, "auth/login", { username: "pricing-admin", password: PRICING_TEST_PASSWORD })).token;
  assert(token);
}

function summarize() {
  for (const [route, data] of samples) {
    const stats = {};
    for (const key of ["ms", "appMs", "bytes", "wire"]) {
      const sorted = data.map(item => item[key]).sort((a, b) => a - b);
      stats[key] = Number(((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2).toFixed(1));
      if (key === "ms") stats.maxMs = Number(sorted.at(-1).toFixed(1));
    }
    console.log(JSON.stringify({ route, n: data.length, ...stats }));
  }
}

let before = null;
const photos = ["/uploads/packing-one.jpg", "/uploads/packing-two.jpg"];
const list = "state/slice?keys=" + encodeURIComponent("systemSettings,orders,customers,customerSources,stock,products,species,tankGroups,shipments,personnel") + "&lite=species";
async function fetchList(label) {
  const result = await call(label, list, undefined, { "X-Fishroom-Slice": before ? "blocks-v1." + before.token : "blocks-v1" });
  const data = restoreSliceBlocks(result, before);
  assert(data?.orders?.length && data?.stock?.length);
  before = result.blocks ? { token: result.blocks.token, data } : null;
  return data;
}

async function run(i) {
  await call("version", "state/version");
  const inbox = await call("inbox-badge", "notifications?limit=1&countOnly=1");
  const notices = await call("inbox", "notifications?limit=500");
  assert(notices.totalCount >= 640 && notices.unreadCount > 0);
  assert.equal(inbox.unreadCount, notices.unreadCount);
  assert.equal(inbox.totalCount, notices.totalCount);
  if (!process.env.FISHROOM_BENCH_LEGACY) assert.equal(inbox.notifications, undefined);
  const marked = await call("mark-read", "notifications/read", { id: "notice" + ((i * 3 + 1) * 5) });
  assert.equal(marked.unreadCount, inbox.unreadCount - 1);
  const dashboard = await call("dashboard", "dashboard-summary");
  assert(dashboard.summary);
  const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const fish = "fish" + (9000 + i);
  const draft = { id: "qa-order-" + i, date: day, plannedShipDate: day, siteId: "nanjing", source: "平台下单",
    platformOrderNo: "SYNTHETIC-" + i, contactPersonnelId: "pricing-admin", orderFormSchemaVersion: 4, shippingFeeMode: "collect",
    items: [{ stockItemId: fish, price: 120 }, { stockItemId: "fish" + (9200 + i), price: 100 }] };
  const added = await call("create", "orders/create", draft, compact);
  assert.equal(added.order.id, draft.id);
  const orderId = "order" + (3400 + i);
  await call("proof-detail", "orders/payment-proof/detail?orderId=" + orderId);
  const evidence = await call("proof-upload", "orders/payment-proof/evidence?orderId=" + orderId, evidencePng({ width: 32 + i, height: 20 }),
    { "Content-Type": "image/png", "x-file-name": "proof.png" });
  const submitted = await call("proof-submit", "orders/payment-proof/submit", { orderId, amount: 300, time: stamp,
    purpose: "order", paymentMethodId: "pm-wechat", evidenceIds: [evidence.attachment.id] }, compact);
  assert.equal(submitted.order.id, orderId);
  assert(submitted.order.paymentClaims?.length || submitted.claims?.length);
  const page = await fetchList("order-list-refresh");
  assert.equal(page.orders.find(row => row.id === draft.id)?.orderNo, added.order.orderNo);
  assert.equal(page.stock.find(row => row.id === fish)?.sold, true);
  assert.equal(page.orders.find(row => row.id === orderId)?.paymentClaims?.length, submitted.order.paymentClaims?.length);
  assert.deepEqual(await fetchList("order-list-unchanged"), page);
  // Same snapshot, alternating order to separate first-load overhead from
  // storage warmup. A new session never has a reusable manifest.
  const full = () => call("order-list-compat", list);
  const initial = () => call("order-list-new-session", list, undefined, { "X-Fishroom-Slice": "blocks-v1", "accept-encoding": "gzip, br;q=0.0" });
  const [a, b] = i % 2 ? [await full(), await initial()] : [await initial(), await full()];
  assert.deepEqual(page, a.data);
  assert.deepEqual(page, b.data);
  assert.deepEqual(page, (await call("order-list-browser", list, undefined, { "X-Fishroom-Slice": "blocks-v1", "accept-encoding": "gzip, br" })).data);
  const timeline = await call("public-detail-cold", "public/bio-records?stockItemId=fish3650");
  assert.equal(timeline.bioRecords.length, 7);
  assert(!JSON.stringify(timeline).includes("synthetic-operator"));
  // Force a revision change independent of whether the timeline warmed a catalog.
  await db.query("UPDATE app_state SET updated_at=now() WHERE id='main'");
  const { catalog, catalogTag } = await call("public-catalog-cold", "public/catalog", undefined, { "X-Fishroom-Catalog": "check" });
  assert(catalog.stock.some(item => item.id === "fish3650"));
  assert(!catalog.stock.some(item => item.id === fish || item.id === "fish1"));
  const warm = await call("public-detail-indexed", "public/bio-records?stockItemId=fish3650");
  assert.deepEqual(warm, timeline);
  assert.deepEqual((await call("public-catalog-warm", "public/catalog")).catalog, catalog);
  const check = await call("public-catalog-revalidate", "public/catalog", undefined, { "X-Fishroom-Catalog": catalogTag || "check" });
  if (catalogTag) assert.deepEqual(check, { ok: true, catalogTag, unchanged: true });
  else assert.deepEqual(check.catalog, catalog);
  const { rows: [stored] } = await db.query(`SELECT data->'orders'->-1 AS created,
    data->'stock'->$1::integer->'sold' AS sold, data->'orders'->$2::integer AS proof,
    jsonb_array_length(data->'orders') AS orders, (SELECT count(*)::int FROM app_bio_records) AS history
    FROM app_state WHERE id='main'`, [9000 + i, 3400 + i]);
  assert.equal(stored.sold, true);
  assert.equal(stored.orders, 3601 + i);
  assert.equal(stored.history, 120000 + 22 * i + Number(i > 0));
  assert.deepEqual(stored.created, added.order);
  assert.deepEqual(stored.proof, submitted.order);
  const refund = await call("refund", "orders/refund", { orderId, amount: 10, paymentMethodId: "pm-wechat", notes: "合成登记" }, compact);
  assert.equal(refund.order.payments.at(-1).type, "refund");
  const dispatch = { orderId: draft.id, selectedItemIds: [fish], shipMethod: "express", carrier: "顺丰", shipDate: day };
  const outbound = await call("outbound", "shipments/outbound", dispatch, compact);
  const shipmentId = outbound.shipment.id;
  assert.deepEqual(outbound.shipment.itemStockIds, [fish]);
  const workbench = await call("shipping-workbench", "shipping-workbench?status=outbound");
  assert(workbench.items.some(row => row.shipment.id === shipmentId));
  if (i === 0) {
    const slip = await call("pdf", "shipments/picking-slip.pdf?shipmentId=" + encodeURIComponent(shipmentId));
    assert.equal(slip.pdf, "%PDF-");
  }
  const proof = { shipmentId, packingProof: photos, expectedPackingProof: [], expectedPackingVideos: [] };
  if (i === 0) {
    const result = await call(null, "shipments/confirm", { ...proof, packingProof: photos.slice(0,1) }, compact, [400,409]);
    assert.equal(result.ok, false);
  }
  await call("packing-proof", "shipments/packing-proof", proof, compact);
  const sent = await call("confirm", "shipments/confirm", { shipmentId, expectedPackingProof: photos, expectedPackingVideos: [] }, compact);
  assert.equal(sent.shipment.status, "shipped");
  const delivered = await call("deliver", "shipments/deliver", { shipmentId }, compact);
  assert.equal(delivered.shipment.status, "delivered");
  const saved = (await db.query(`SELECT data->'shipments'->-1 AS shipment,
    jsonb_array_length(data->'orders'->-1->'items') AS items,
    data->'orders'->$1::integer->'payments'->-1 AS refund FROM app_state WHERE id='main'`, [3400+i])).rows[0];
  assert.equal(saved.items, 2);
  assert.equal(saved.shipment.status, "delivered");
  assert.deepEqual(saved.shipment.packingProof, photos);
  assert.equal(saved.refund.amount, 10);
  if (i === 0) {
    const check = await db.query("SELECT record FROM app_bio_records WHERE state_id='main' ORDER BY position DESC LIMIT 1");
    assert.equal(check.rows[0].record.sourceType, "offTankTreatment");
    assert.equal(check.rows[0].record.stockItemId, fish);
  }
  const log = { id: "daily-qa-" + i, date: "2026-11-10T12:00", tankGroupId: "group-qa",
    subTankId: "tank-qa", action: "观察", notes: "合成日常维护", photos: [], videos: [] };
  const maintenance = await call("daily-log", "daily-logs/save", { log, createOnly: true });
  assert.equal(maintenance.bioRecordUpdates.length, 20);
  if (i === 0) {
    const retry = await call(null, "daily-logs/save", { log, createOnly: true });
    assert(retry.idempotent);
  }
  const target = "fish3957";
  const bio = await call("fish-record", "bio-records/save", { action: "create", stockItemId: target, expectedSubTankId: "tank-qa",
    record: { id: "personal-" + i, stockItemId: target, date: log.date, text: "观察记录", photos: [], videos: [] } });
  assert.equal(bio.bioRecord.stockItemId, target);
  const original = page.stock.find(row => row.id === "fish" + (4000 + i));
  const batch = { mode: "status", itemIds: [original.id], expectedItems: [maintenanceExpectedStockSnapshot(original)],
    feeding: true, feedingType: "合成资料", clientMutationId: "qa-maintenance-" + i };
  const updated = await call("maintenance", "maintenance/save", batch);
  assert(updated.ok);
  if (i === 0) assert((await call(null, "maintenance/save", batch)).ok);
  const { rows: [rowCheck] } = await db.query(`SELECT data->'stock'->$1::integer AS fish, data->'customers'->$2::integer AS customer FROM app_state`, [4000+i, i]);
  assert.equal(rowCheck.fish.feedingType, batch.feedingType);
  const customer = { ...rowCheck.customer, notes: "更新资料" + i };
  const patched = await call("customer-edit", "state/patch", { patch: { customers: [customer] }, basePatch: { customers: [rowCheck.customer] } });
  assert(patched.ok);
  const savedNotes = await db.query("SELECT data->'customers'->$1::integer->>'notes' AS notes FROM app_state", [i]);
  assert.equal(savedNotes.rows[0].notes, customer.notes);
  const count = await db.query("SELECT count(*)::int AS n FROM app_bio_records WHERE state_id='main'");
  assert.equal(count.rows[0].n, 120001 + 22 * (i + 1));
  console.log("Round", i + 1, "verified");
  return draft;
}

async function checkConcurrentCreate(draft) {
  const create = id => call(null, "orders/create", { ...draft, id, platformOrderNo: id, items: [{ stockItemId: "fish9499", price: 100 }] }, compact, [200,400,409]);
  const results = await Promise.all([create("race-one"), create("race-two")]);
  assert.equal(results.filter(result => result.ok === true).length, 1);
  const count = await db.query(`SELECT count(*)::int AS n FROM app_state, jsonb_array_elements(data->'orders') AS o
    WHERE o->>'id' IN ('race-one','race-two')`);
  assert.equal(count.rows[0].n, 1);
  console.log("Verified two concurrent buyers cannot reserve the same stock");
}

async function checkSessionAndRollback() {
  const username = "pricing-admin";
  const { rows: [{ state_hash, customer, principal }] } = await db.query(`
    SELECT md5(data::text) AS state_hash, data->'customers'->0 AS customer, data->'personnel'->0 AS principal
    FROM app_state WHERE id='main'`);
  assert.equal(principal.username, username);
  // Only the ephemeral benchmark database. Simulate a rejected commit after
  // application validation, then prove that neither data nor DB details leak.
  await db.query("ALTER TABLE app_state ADD CONSTRAINT synthetic_private_detail CHECK (false) NOT VALID");
  try {
    const rejected = await call(null, "state/patch", {
      patch: { customers: [{ ...customer, notes: "变更应回滚" }] }, basePatch: { customers: [customer] },
    }, {}, [400, 500]);
    assert.doesNotMatch(JSON.stringify(rejected), /synthetic_private_detail|violates check|app_state/);
    assert.equal((await db.query("SELECT md5(data::text) AS hash FROM app_state WHERE id='main'")).rows[0].hash, state_hash);
  } finally {
    await db.query("ALTER TABLE app_state DROP CONSTRAINT synthetic_private_detail");
  }
  const replaced = await call(null, "personnel/password", { oldPassword: PRICING_TEST_PASSWORD, newPassword: randomUUID() });
  assert.ok(replaced.ok && replaced.token && replaced.token !== token);
  await call(null, "state/version", undefined, {}, 401);
  token = replaced.token;
  assert.ok((await call(null, "state/version")).version);
  assert.equal((await call(null, "personnel/self-profile")).account.username, username);
  const blocker = await db.connect();
  let pending;
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM app_state WHERE id='main' FOR UPDATE");
    pending = call(null, "personnel/permissions", { id: "pricing-editor", permissions: {} }, {}, [200, 403]);
    let observed = false;
    for (let i = 0; i < 200; i++) {
      const waiting = await blocker.query("SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))");
      if (waiting.rowCount) { observed = true; break; }
      await delay(10);
    }
    assert(observed, "Expected an actual lock wait");
    await blocker.query("UPDATE app_state SET data=jsonb_set(data,'{personnel,0,accountEnabled}','false') WHERE id='main'");
    await blocker.query("COMMIT");
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
    if (pending) assert.equal((await pending).ok, false);
  }
  await call(null, "state/version", undefined, {}, 401);
  assert.equal((await db.query("SELECT data->'personnel'->1->'permissions'->'orders'->>'update' AS allowed FROM app_state WHERE id='main'")).rows[0].allowed, "true");
  console.log("Verified rollback, sanitized DB error, session replacement and revocation while waiting for a write lock");
}

async function stopServer() {
  if (child && child.exitCode == null && child.signalCode == null) {
    const done = once(child, "exit");
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    child.kill("SIGTERM");
    await done;
    clearTimeout(timer);
  }
}

async function runTreatment(i) {
  const path = "stock/off-tank-treatment";
  const id = "fish" + (4300 + i);
  const inspect = path + "?stockItemId=" + id;
  const current = await call("bucket-info", inspect);
  assert.equal(current.stockItem.id, id);
  assert.equal(current.treatment, null);
  const command = { stockItemId: id, action: "start", expectedRevision: current.revision,
    expectedSubTankId: current.stockItem.subTankId, bucketNo: String(70 + i), clientMutationId: "treat-" + i };
  const started = await call("bucket-start", path, command);
  assert.equal(started.stockItem.offTankTreatment.bucketNo, command.bucketNo);
  assert.equal(started.bioRecord.publicHidden, true);
  const replay = await call("bucket-replay", path, command);
  assert.ok(replay.idempotent);
  assert.deepEqual(replay.operationLog, started.operationLog);
  const occupied = await call(null, inspect);
  assert.ok(occupied.buckets.some(row => row.bucketNo === command.bucketNo &&
    row.occupants.some(item => item.stockItemId === id)));
  const boardPath = "maintenance/treatment-buckets?siteId=nanjing";
  const board = await call("bucket-board", boardPath);
  const detail = await call("bucket-history", boardPath + "&bucketNo=" + command.bucketNo);
  assert.deepEqual(detail.buckets, board.buckets.filter(bucket => bucket.bucketNo === command.bucketNo));
  assert.equal(detail.buckets.length, 1);
  assert.ok(Array.isArray(detail.records));
  if (i === 0) {
    const other = await call(null, path + "?stockItemId=fish4380");
    const conflict = await call(null, path, { ...command, stockItemId: other.stockItem.id,
      expectedSubTankId: other.stockItem.subTankId, clientMutationId: "occupied" }, {}, 409);
    assert.equal(conflict.code, "OFF_TANK_BUCKET_OCCUPIED");
    assert.equal(conflict.occupants[0].stockItemId, id);
  }
  const ended = await call("bucket-end", path, { ...command, expectedRevision: occupied.revision,
    action: "end", clientMutationId: "return-" + i });
  assert.ok(!ended.stockItem.offTankTreatment);
  const check = await db.query(`SELECT
    jsonb_array_length(data->'stock') AS fish, jsonb_array_length(data->'operationLogs') AS audits,
    (SELECT count(*)::int FROM app_bio_records) AS history,
    data->'stock'->$1::int->>'offTankTreatmentRevision' AS revision
    FROM app_state WHERE id='main'`, [4300 + i]);
  assert.deepEqual(check.rows[0], { fish: 15000, audits: 10000, history: 120002 + 2*i, revision: ended.stockItem.offTankTreatmentRevision });
  console.log("Bucket", i + 1, "verified");
}

async function runLoss(i) {
  const fishId = "fish" + (4200 + i);
  const item = (await db.query("SELECT data->'stock'->$1::int AS item FROM app_state WHERE id='main'", [4200 + i])).rows[0].item;
  assert.equal(item.id, fishId);
  const mutation = { mode: "loss", itemIds: [fishId], expectedItems: [maintenanceExpectedStockSnapshot(item)],
    lossDate: "2026-11-18", lossReason: "", lossProof: [photos[0]], clientMutationId: "qa-loss-" + i };
  const result = await call("stock-loss", "maintenance/save", mutation);
  assert.ok(result.ok && !result.idempotent && result.stockUpdates[0].lost);
  const record = result.lossRecordUpdates[0];
  assert.equal(record.stockItemId, fishId);
  assert.equal(record.sourceBioRecordId, result.bioRecordUpdates[0].id);
  const correction = { recordId: record.id, expectedReason: "", reason: "合成记录" + i };
  const changed = await call("loss-reason", "stock-loss-records/reason", correction);
  assert.equal(changed.stockUpdates[0].lossReason, correction.reason);
  assert.ok(changed.bioRecordUpdates[0].text.includes(correction.reason));
  const replay = await call("stock-loss-replay", "maintenance/save", mutation);
  assert.ok(replay.idempotent);
  assert.equal(replay.lossRecordUpdates[0].reason, correction.reason);
  assert.equal(replay.bioRecordUpdates[0].id, record.sourceBioRecordId);
  if (i === 0) {
    assert.ok((await call(null, "stock-loss-records/reason", correction)).idempotent);
    await call(null, "stock-loss-records/reason", { ...correction, reason: "冲突" }, {}, 409);
    await call(null, "maintenance/save", { ...mutation, clientMutationId: "qa-loss-conflict" }, {}, 409);
  }
  const { rows: [check] } = await db.query(`SELECT
    jsonb_array_length("lossRecords") AS loss_count, jsonb_array_length("operationLogs") AS audit_count,
    "operationLogs"->1->>'clientMutationId' AS replay_id, "lossRecords"->-1->>'id' AS last_id,
    stock->$1::int->>'lossReason' AS reason, (SELECT count(*)::int FROM app_bio_records) AS history
    FROM app_state CROSS JOIN LATERAL jsonb_to_record(data) AS fields(stock jsonb, "operationLogs" jsonb, "lossRecords" jsonb)
    WHERE id='main'`, [4200 + i]);
  assert.deepEqual(check, { loss_count: 4501 + i, audit_count: 10000, last_id: record.id,
    reason: correction.reason, replay_id: mutation.clientMutationId, history: 120001 + i });
  console.log("Loss", i + 1, "verified");
}

async function checkCancellation() {
  const route = "shipments/cancel-preview?shipmentId=ship-cancel";
  const version = async () => (await db.query("SELECT revision FROM app_state WHERE id='main'")).rows[0].revision;
  const original = await version();
  const first = await call("cancel-preview-first", route);
  assert.equal(first.items.length, 54);
  assert.ok(first.items.every(item => item.candidates.length === 24));
  for (let i = 0; i < rounds; i++) assert.deepEqual(await call("cancel-preview", route), first);
  assert.equal(await version(), original);
  const body = { shipmentId: first.shipmentId, reviewToken: first.reviewToken, confirmedPhysicalReturn: true,
    returnItems: first.items.map(({ stockItemId, subTankId }) => ({ stockItemId, subTankId })) };
  const result = await call("cancel-confirm", "shipments/cancel", body,
    { "x-fishroom-order-reply": "changes-v1", "x-fishroom-order-base": String(original) });
  for (const key of ["shipments", "orders", "stock", "bioRecords", "batches"]) assert.equal(result[key], undefined);
  assert.deepEqual(result.orderDelta.shipments.removed, ["ship-cancel"]);
  assert.equal(result.orderDelta.partial, undefined);
  assert.equal(result.returnHistory.stockItemIds.length, 54);
  const ids = new Set(first.items.map(item => item.stockItemId));
  assert.equal(result.returnHistory.records.filter(row => row.sourceType === "shipmentCancellation").length, 54);
  assert.ok(result.returnHistory.records.every(row => ids.has(row.stockItemId)));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1_000_000);
  const order = result.orderDelta.orders.updates.find(row => row.record.id === "order3200").record;
  assert.equal(order.status, "pending");
  assert.equal(order.items.length, 54);
  assert.equal(order.orderItemHistory.at(-1).kind, "cancel_outbound");
  const after = await version();
  await call(null, "shipments/cancel", body, {}, 404);
  assert.equal(await version(), after);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM app_bio_records WHERE state_id='main'")).rows[0].n, 120054);
  console.log("Verified 54 fish, 24 candidates, preview-only reads, confirmed return, preserved order and rejected replay");
}

async function restartChecks(start) {
  const fingerprint = async () => (await db.query(`
    SELECT md5(data::text) AS core,
      (SELECT md5(string_agg(md5(record::text),'' ORDER BY position))
       FROM app_bio_records WHERE state_id='main') AS history
    FROM app_state WHERE id='main'`)).rows[0];
  const beforeRestart = await fingerprint();
  assert.ok(beforeRestart?.core && beforeRestart.history);
  for (let i = 0; i < rounds; i++) {
    await stopServer();
    await start();
    assert.deepEqual(await fingerprint(), beforeRestart);
    console.log("Restart", i + 1, "verified");
  }
}

try {
  const start = await bootstrap();
  if (process.argv[3] === "--restart") {
    await restartChecks(start);
  } else if (process.argv[3] === "--plans") {
    const route = "maintenance-workbench?siteId=nanjing";
    let snapshot = await call(null, route);
    for (let batch = 0; batch < 3; batch++) {
      snapshot = await call("plans-create-100", route, {
        siteId: "nanjing", action: "create_plan", clientMutationId: randomUUID(), expectedRevision: snapshot.revision,
        plan: { title: "隔离单鱼计划", type: "inspection", frequency: "daily" },
        targets: rows(100, i => ({ targetType: "fish", stockItemId: "fish" + (3600 + 100 * batch + i) })),
      });
    }
    for (let i = 0; i < rounds; i++) {
      const current = await call("plans-read-300", route);
      assert.equal(current.revision, snapshot.revision);
      assert.equal(current.plans.length, 300);
      assert.equal(current.tasks.length, 300);
      assert.ok(current.tasks.every(task => task.status === "pending" && !task.targetUnavailable));
    }
  } else if (process.argv[3] === "--draft") {
    const route = "stock/adjustment-draft";
    let prior = null;
    for (let i = 0; i < rounds; i++) {
      const read = await call("draft-load", route);
      assert.deepEqual(read.draft, prior);
      const result = await call("draft-save", route, {
        action: "save", expectedVersion: prior?.version ?? null,
        draft: { id: prior?.id, siteId: "nanjing", activeSubTankId: "tank-n", removeStockIds: ["fish3600"],
          notes: "盘库回归" + i, additions: [{ id: "qa", productId: "price-product", batchId: "batch-n", subTankId: "tank-n",
            quantity: 1, status: "healthy", priceMode: "product", inDate: "2026-11-18" }] },
      });
      assert.equal(result.draft.notes, "盘库回归" + i);
      assert.deepEqual(result.draft.removeStockIds, ["fish3600"]);
      assert.equal(result.draft.additions.length, 1);
      prior = result.draft;
    }
    await call("draft-discard", route, { action: "delete", expectedVersion: prior.version, draft: { id: prior.id } });
    assert.equal((await call(null, route)).draft, null);
  } else if (process.argv[3] === "--cancel") {
    await checkCancellation();
  } else if (process.argv[3] === "--loss") {
    for (let i = 0; i < rounds; i++) await runLoss(i);
  } else if (process.argv[3] === "--treatment") {
    for (let i = 0; i < rounds; i++) await runTreatment(i);
  } else {
    await fetchList("order-list-first");
    let draft;
    for (let i = 0; i < rounds; i++) draft = await run(i);
    await checkConcurrentCreate(draft);
    if (!process.env.FISHROOM_BENCH_LEGACY) await checkSessionAndRollback();
  }
  summarize();
} finally {
  await stopServer();
  await db?.end();
  if (created) await docker("rm", "-f", tag);
  await rm(work, { recursive: true, force: true });
}
