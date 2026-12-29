import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { shippingSettlementSummary } from "./shipping-settlement.mjs";
import { calculateOrderFeeBreakdown } from "./order-receivable.mjs";
import { MINI_AUTH_SCHEMA } from "./miniprogram-auth.mjs";
import { createMiniMemberships } from "./mini-membership.mjs";

// Explicit opt-in: launches only its own disposable PostgreSQL container and
// the real HTTP server. No SQL adapter, auth mock, existing DB, or business data.
// FISHROOM_TEST_REAL_POSTGRES=1 node --test server/mini-point-requests-route.postgres.integration.test.mjs
const run = promisify(execFile), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ok = result => assert.equal(result.status, 200, JSON.stringify(result.body));
const status = (result, expected) => assert.equal(result.status, expected, JSON.stringify(result.body));
const APP_ID = "wx0000000000000001";
const cases = ["staff", "admin", "reject", "duplicate", "race-approve", "race-decision", "revoked-permission", "revoked-review", "customer-gone", "member-gone", "binding-changed", "legacy", "automatic", "disabled", "invalid"];

async function startFixture(t) {
  const tag = `fishroom-point-qa-${randomUUID().slice(0, 12)}`, password = randomUUID();
  const applicationName = `${tag}-api`, uploadDir = await mkdtemp(join(tmpdir(), "fishroom-point-qa-"));
  let created = false, pool, child, output = "";
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit"), timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      child.kill("SIGTERM"); await exited; clearTimeout(timer);
    }
    await pool?.end();
    if (created) await run("docker", ["rm", "-f", tag]);
    await rm(uploadDir, { recursive: true, force: true });
  });
  await run("docker", ["run", "--detach", "--rm", "--name", tag, "--tmpfs", "/var/lib/postgresql/data", "-e", `POSTGRES_PASSWORD=${password}`,
    "-e", "POSTGRES_USER=qa", "-e", "POSTGRES_DB=fishroom_points_qa", "-p", "127.0.0.1::5432", "postgres:16-alpine"]); created = true;
  const published = (await run("docker", ["port", tag, "5432/tcp"])).stdout.trim();
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const connection = new URL(`postgresql://qa:${password}@${published}/fishroom_points_qa`);
  connection.searchParams.set("application_name", `${tag}-fixture`);
  pool = new pg.Pool({ connectionString: connection.href, max: 5, connectionTimeoutMillis: 2000 });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) { try { await pool.query("SELECT 1"); ready = true; break; } catch { await sleep(100); } }
  assert.equal(ready, true, "isolated PostgreSQL must start");
  const fixture = structuredClone(stockPricingFixture).state;
  fixture.personnel.find(person => person.id === "pricing-editor").permissions.customers = { create: true, update: true, delete: true };
  fixture.personnel.push({ ...fixture.personnel[0], id: "review-admin", username: "review-admin", name: "另一审核管理员" });
  fixture.personnel.push({ ...fixture.personnel[0], id: "revocable-admin", username: "revocable-admin", name: "可撤权管理员" });
  fixture.personnel.push({ ...fixture.personnel[1], id: "revocable-editor", username: "revocable-editor", name: "可撤权员工" });
  fixture.customers = cases.map(id => ({ id, name: `合成客户 ${id}`, source: "微信" }));
  fixture.orders = [
    { id: "automatic-order", orderNo: "QA-AUTO", customerId: "automatic", siteId: "nanjing", status: "completed", loyaltyCompletedAt: "2026-12-11T10:00:00Z", shippingFeeMode: "free", shippingFee: 0, items: [], payments: [{ id: "receipt-auto", type: "receipt", amount: 100, verificationStatus: "verified" }] },
    { id: "legacy-order", orderNo: "QA-OLD", customerId: "automatic", siteId: "nanjing", status: "completed", shippingFeeMode: "free", shippingFee: 0, items: [], payments: [{ id: "receipt-old", type: "receipt", amount: 90, verificationStatus: "verified" }] },
  ];
  fixture.shipments = []; fixture.logs = []; fixture.stock = []; fixture.bioRecords = []; fixture.operationLogs = [];
  await pool.query("CREATE TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("INSERT INTO app_state(id,data) VALUES ('main',$1::jsonb)", [JSON.stringify(fixture)]);
  // Domain schema initialization only. HTTP requests below use the server's real
  // calculation and authorization implementations, not this initializer.
  await createMiniMemberships({ pool, stateId: "main", appId: APP_ID }).ensureSchema(() => pool.query(MINI_AUTH_SCHEMA));
  const memberIds = {};
  for (const id of cases) {
    const miniId = randomUUID(); memberIds[id] = miniId;
    await pool.query("INSERT INTO mini_customers(id,app_id,identity_hash,consent_version) VALUES($1,$2,$3,'qa')", [miniId, APP_ID, `qa-${id}`]);
    await pool.query("INSERT INTO mini_memberships(mini_customer_id,state_id,reference,name,consent_version,status,customer_id,reviewed_at,reviewed_by) VALUES($1,'main',$2,$3,'qa','active',$4,now(),'fixture')", [miniId, randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase(), `合成会员 ${id}`, id]);
  }
  const legacyMutationId = randomUUID(), baselineMutationId = randomUUID();
  await pool.query("INSERT INTO mini_customer_point_gifts(state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id) VALUES('main',$1,'legacy',7,'旧赠送','价格测试editor','pricing-editor'),('main',$2,'automatic',7,'既有赠送','fixture','fixture')", [legacyMutationId, baselineMutationId]);
  await pool.query("INSERT INTO mini_order_point_awards(state_id,order_id,customer_id,points,granted_by) VALUES('main','legacy-order','automatic',11,'fixture')");
  const socket = createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  connection.searchParams.set("application_name", applicationName);
  child = spawn(process.execPath, [fileURLToPath(new URL("./local-server.mjs", import.meta.url))], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "test", HOST: "127.0.0.1", PORT: String(port),
      DATABASE_URL: connection.href, AUTH_SESSION_SECRET: "isolated-point-request-integration-secret-long-enough", UPLOAD_DIR: uploadDir,
      WECHAT_MINIPROGRAM_APP_ID: APP_ID, FISHROOM_DISABLE_BACKGROUND_TASKS: "true", TRANSCODE_VIDEO_UPLOADS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", data => { output += data; }); child.stderr.on("data", data => { output += data; });
  for (let attempt = 0; attempt < 100 && !output.includes("Local Fishroom API/static server:"); attempt++) { assert.equal(child.exitCode, null, output); await sleep(50); }
  assert.match(output, /Local Fishroom API\/static server:/);
  const request = async (path, { token, body, headers = {}, method = body === undefined ? "GET" : "POST" } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (response.headers.get("content-type") === "image/jpeg") {
      return { status: response.status, image: Buffer.from(await response.arrayBuffer()) };
    }
    return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control") };
  };
  const tokens = {};
  for (const role of ["pricing-admin", "pricing-editor", "pricing-viewer", "review-admin", "revocable-admin", "revocable-editor"]) {
    const result = await request("/api/auth/login", { body: { username: role, password: PRICING_TEST_PASSWORD } }); ok(result); tokens[role] = result.body.token;
  }
  const submit = (customerId, body, role = "pricing-editor") => request(`/api/customers/mini-points/${customerId}`, { token: tokens[role], body });
  const review = (id, body = { action: "approve" }, role = "pricing-admin") => request(`/api/customers/mini-point-requests/${id}/review`, { token: tokens[role], body });
  const detail = id => request(`/api/customers/mini-points/${id}`, { token: tokens["pricing-editor"] });
  const giftRows = id => pool.query("SELECT * FROM mini_customer_point_gifts WHERE state_id='main' AND mutation_id=$1", [id]).then(result => result.rows);
  const requestRow = id => pool.query("SELECT * FROM mini_customer_point_requests WHERE state_id='main' AND mutation_id=$1", [id]).then(result => result.rows[0]);
  const data = async () => (await pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data;
  const mutate = async transform => { const state = await data(); await pool.query("UPDATE app_state SET data=$1::jsonb WHERE id='main'", [JSON.stringify(transform(state))]); };
  let observedLockWaits = 0;
  const whileLocked = async (operations, transform) => {
    const client = await pool.connect(); let attempts = [];
    try {
      await client.query("BEGIN"); await client.query("SELECT data FROM app_state WHERE id='main' FOR UPDATE");
      attempts = operations.map(operation => operation());
      let waiting = 0;
      for (let attempt = 0; attempt < 100; attempt++) {
        waiting = (await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'", [applicationName])).rows[0].n;
        if (waiting === operations.length) break;
        await sleep(25);
      }
      assert.equal(waiting, operations.length, "HTTP routes must reach actual PostgreSQL lock contention"); observedLockWaits += waiting;
      if (transform) {
        const current = (await client.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data;
        await client.query("UPDATE app_state SET data=$1::jsonb WHERE id='main'", [JSON.stringify(await transform(current))]);
      }
      await client.query("COMMIT"); return await Promise.all(attempts);
    } finally { await client.query("ROLLBACK").catch(() => {}); await Promise.allSettled(attempts); client.release(); }
  };
  const tokenFor = async id => {
    const token = "mfs_" + randomBytes(32).toString("base64url");
    await pool.query("INSERT INTO mini_customer_sessions(token_hash, customer_id, expires_at) VALUES($1,$2,now()+interval '10 minutes')",
      [createHash("sha256").update(token).digest("hex"), memberIds[id]]);
    return token;
  };
  return { pool, request, tokens, tokenFor, submit, review, detail, giftRows, requestRow, data, mutate, whileLocked, memberIds, legacyMutationId,
    get observedLockWaits() { return observedLockWaits; }, get output() { return output; }, container: tag };
}

const gift = (points = 20, extra = {}) => ({ mutationId: randomUUID(), points, reason: "合成积分申请", ...extra });

test("mini point requests: real HTTP permissions and isolated PostgreSQL transactions", { skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000 }, async t => {
  const s = await startFixture(t);
  await t.test("customers.update staff submit pending without credit; no permission and forged admin cannot submit/review", async () => {
    const body = gift(), submitted = await s.submit("staff", { ...body, accessRole: "admin", requestedBy: "forged" }); ok(submitted);
    assert.equal(submitted.body.request.id, body.mutationId); assert.equal(submitted.body.request.status, "pending"); assert.notEqual(submitted.body.request.requestedBy, "forged");
    assert.equal(submitted.body.member.points, 0); assert.equal(submitted.body.giftEntries.length, 0); assert.equal((await s.giftRows(body.mutationId)).length, 0);
    const details = await s.detail("staff"); ok(details); assert.equal(details.body.requests[0].id, body.mutationId);
    status(await s.submit("staff", gift(), "pricing-viewer"), 403);
    status(await s.review(body.mutationId, { action: "approve", role: "admin", accessRole: "admin", reviewedBy: "pricing-admin" }, "pricing-editor"), 403);
    status(await s.request("/api/customers/mini-point-requests", { token: s.tokens["pricing-editor"] }), 403);
    status(await s.request("/api/customers/mini-point-requests"), 401);
    assert.equal((await s.requestRow(body.mutationId)).status, "pending"); assert.equal((await s.giftRows(body.mutationId)).length, 0);
  });
  await t.test("administrator's own application remains pending until a separate approve request", async () => {
    const body = gift(30), submitted = await s.submit("admin", body, "pricing-admin"); ok(submitted);
    assert.equal(submitted.body.request.status, "pending"); assert.equal(submitted.body.member.points, 0);
    const approved = await s.review(body.mutationId, { action: "approve", note: "已核对" }); ok(approved); assert.equal(approved.body.request.status, "approved");
    assert.equal((await s.giftRows(body.mutationId)).length, 1); assert.equal((await s.detail("admin")).body.member.points, 30);
    const again = await s.review(body.mutationId, { action: "approve", note: "已核对" }); ok(again); assert.equal(again.body.idempotent, true);
    status(await s.review(body.mutationId, { action: "approve", note: "不同说明" }), 409);
  });
  await t.test("rejection needs a reason, persists history and never credits the balance", async () => {
    const body = gift(40); ok(await s.submit("reject", body));
    for (const note of [undefined, "", "   ", 4, "x".repeat(501)]) status(await s.review(body.mutationId, { action: "reject", note }), 400);
    assert.equal((await s.requestRow(body.mutationId)).status, "pending");
    const rejected = await s.review(body.mutationId, { action: "reject", note: "资料不完整" }); ok(rejected);
    assert.equal(rejected.body.request.reviewNote, "资料不完整"); assert.equal((await s.giftRows(body.mutationId)).length, 0); assert.equal((await s.detail("reject")).body.member.points, 0);
    const replay = await s.review(body.mutationId, { action: "reject", note: "资料不完整" }); ok(replay); assert.equal(replay.body.idempotent, true);
    status(await s.review(body.mutationId), 409);
  });
  await t.test("same mutation exact retry returns original request; changed body or actor conflicts", async () => {
    const body = gift(50), first = await s.submit("duplicate", body); ok(first);
    const again = await s.submit("duplicate", body); ok(again); assert.equal(again.body.idempotent, true); assert.deepEqual(again.body.request, first.body.request);
    for (const changed of [{ ...body, points: 51 }, { ...body, reason: "另一原因" }]) status(await s.submit("duplicate", changed), 409);
    status(await s.submit("staff", body), 409); status(await s.submit("duplicate", body, "pricing-admin"), 409);
    assert.equal((await s.giftRows(body.mutationId)).length, 0);
  });
  await t.test("parallel approvals overlap on actual row locks and produce exactly one gift", async () => {
    const body = gift(60); ok(await s.submit("race-approve", body));
    const results = await s.whileLocked([() => s.review(body.mutationId), () => s.review(body.mutationId)]);
    results.forEach(ok); assert.deepEqual(results.map(result => result.body.idempotent).sort(), [false, true]);
    assert.equal((await s.giftRows(body.mutationId)).length, 1); assert.equal((await s.detail("race-approve")).body.member.points, 60);
    assert.equal((await s.requestRow(body.mutationId)).status, "approved");
  });
  await t.test("approve versus reject race commits one decision, with credit iff approval won", async () => {
    const body = gift(70); ok(await s.submit("race-decision", body));
    const results = await s.whileLocked([() => s.review(body.mutationId), () => s.review(body.mutationId, { action: "reject", note: "竞态驳回" }, "review-admin")]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]); const row = await s.requestRow(body.mutationId), approved = row.status === "approved";
    assert.ok(["approved", "rejected"].includes(row.status)); assert.equal((await s.giftRows(body.mutationId)).length, approved ? 1 : 0);
    assert.equal((await s.detail("race-decision")).body.member.points, approved ? 70 : 0);
  });
  await t.test("permission revoked after authentication but before transaction denies submission", async () => {
    const body = gift(80), results = await s.whileLocked([() => s.submit("revoked-permission", body, "revocable-editor")], state => ({ ...state,
      personnel: state.personnel.map(person => person.id === "revocable-editor" ? { ...person, permissions: {} } : person) }));
    status(results[0], 403); assert.equal(await s.requestRow(body.mutationId), undefined); assert.equal((await s.giftRows(body.mutationId)).length, 0);
  });
  await t.test("administrator role revoked during lock wait cannot approve with a stale token", async () => {
    const body = gift(90); ok(await s.submit("revoked-review", body));
    const results = await s.whileLocked([() => s.review(body.mutationId, { action: "approve" }, "revocable-admin")], state => ({ ...state,
      personnel: state.personnel.map(person => person.id === "revocable-admin" ? { ...person, accessRole: "staff", permissions: {} } : person) }));
    status(results[0], 403); assert.equal((await s.requestRow(body.mutationId)).status, "pending"); assert.equal((await s.giftRows(body.mutationId)).length, 0);
  });
  await t.test("deleted customer, deleted member and changed member binding cannot be approved", async () => {
    for (const id of ["customer-gone", "member-gone", "binding-changed"]) {
      const body = gift(100); ok(await s.submit(id, body));
      if (id === "customer-gone") await s.mutate(state => ({ ...state, customers: state.customers.filter(customer => customer.id !== id) }));
      if (id === "member-gone") await s.pool.query("DELETE FROM mini_customers WHERE id=$1", [s.memberIds[id]]);
      if (id === "binding-changed") {
        await s.pool.query("DELETE FROM mini_customers WHERE id=$1", [s.memberIds[id]]); const replacement = randomUUID();
        await s.pool.query("INSERT INTO mini_customers(id,app_id,identity_hash,consent_version) VALUES($1,$2,'replacement','qa')", [replacement, APP_ID]);
        await s.pool.query("INSERT INTO mini_memberships(mini_customer_id,state_id,reference,name,consent_version,status,customer_id) VALUES($1,'main','REPLACEMENT00001','替换会员','qa','active',$2)", [replacement, id]);
      }
      status(await s.review(body.mutationId), 409); assert.equal((await s.requestRow(body.mutationId)).status, "pending"); assert.equal((await s.giftRows(body.mutationId)).length, 0);
      ok(await s.review(body.mutationId, { action: "reject", note: "关联失效" }));
    }
  });
  await t.test("pre-upgrade gift retry preserves its receipt without creating request or duplicate credit", async () => {
    const body = { mutationId: s.legacyMutationId, points: 7, reason: "旧赠送" };
    const result = await s.submit("legacy", body); ok(result); assert.equal(result.body.legacyGift, true); assert.equal(result.body.idempotent, true); assert.equal(result.body.request, null);
    assert.equal(result.body.member.points, 7); assert.equal(await s.requestRow(s.legacyMutationId), undefined); assert.equal((await s.giftRows(s.legacyMutationId)).length, 1);
    status(await s.submit("legacy", { ...body, points: 8 }), 409);
  });
  await t.test("automatic points, legacy order awards and existing gifts survive pending and approval", async () => {
    const before = await s.detail("automatic"); ok(before); assert.equal(before.body.member.points, 118);
    const stateBefore = await s.data(), body = gift(5); ok(await s.submit("automatic", body)); assert.equal((await s.detail("automatic")).body.member.points, 118);
    ok(await s.review(body.mutationId)); assert.equal((await s.detail("automatic")).body.member.points, 123);
    assert.deepEqual((await s.data()).orders, stateBefore.orders);
    assert.equal((await s.pool.query("SELECT points FROM mini_order_point_awards WHERE order_id='legacy-order'")).rows[0].points, 11);
  });
  await t.test("queue contains pending and decided history; private member IDs do not leak", async () => {
    const result = await s.request("/api/customers/mini-point-requests", { token: s.tokens["pricing-admin"] }); ok(result);
    for (const state of ["pending", "approved", "rejected"]) assert.ok(result.body.requests.some(request => request.status === state));
    assert.doesNotMatch(JSON.stringify(result.body), /mini_customer_id|miniCustomerId|identity_hash|password/);
    assert.ok(s.observedLockWaits >= 6, "real transaction contention must have been observed");
    const orphans = await s.pool.query("SELECT r.mutation_id FROM mini_customer_point_requests r LEFT JOIN mini_customer_point_gifts g ON g.state_id=r.state_id AND g.mutation_id=r.mutation_id WHERE (r.status='approved')<>(g.mutation_id IS NOT NULL)");
    assert.equal(orphans.rowCount, 0, "approved requests and credited gifts must be atomic");
  });
  t.diagnostic(`Actual PostgreSQL lock wait observations: ${s.observedLockWaits}; disposable container: ${s.container}`);
});

test("points shop: real member, staff and administrator HTTP flows",
  { skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000 }, async t => {
    const s = await startFixture(t);
    const admin = s.tokens["pricing-admin"], staff = s.tokens["pricing-editor"], viewer = s.tokens["pricing-viewer"];
    const { tokenFor } = s;
    const a = await tokenFor("automatic"), b = await tokenFor("legacy"), poor = await tokenFor("staff");
    const path = "/api/customers/points-shop", mini = "/api/mini/points-shop";
    const list = async (token = admin) => {
      const result = await s.request(path, { token }); ok(result); return result.body;
    };
    const shop = async (token = a) => {
      const result = await s.request(mini, { token }); ok(result); return result.body;
    };
    const save = (body, token = admin) => s.request(path + "/items", { body, token });
    const redeem = (body, token = a) => s.request(mini + "/redeem", { body, token });
    const review = (id, action, note = "已沟通", token = staff) =>
      s.request(path + "/redemptions/" + id + "/review", { body: { action, note }, token });
    const intent = ({ memberNo, bindingKey, items }, i = 0) =>
      ({ mutationId: randomUUID(), memberNo, bindingKey, itemId: items[i].id, revision: items[i].revision });
    const product = { name: "鱼食", description: "每次一份", points: 7, stock: 3, sortOrder: 2, enabled: true };
    const jpeg = await readFile(new URL("../wechat-miniprogram/assets/brand-logo.jpg", import.meta.url));
    const photo = "data:image/jpeg;base64," + jpeg.toString("base64");
    const { points: original } = await shop();
    const membership = async () => (await s.request("/api/mini/membership", { token: a })).body.membership;
    await t.test("no cross-session access, editor cannot publish, validated JPEGs only and drafts stay private", async () => {
      status(await s.request(path), 401);
      status(await s.request(mini, { token: admin }), 401);
      status(await s.request(path, { token: a }), 401);
      status(await s.request(path, { token: viewer }), 403);
      assert.equal((await list(staff)).canManage, false);
      assert.equal((await list()).canManage, true);
      const input = { ...product, enabled: false, mutationId: randomUUID(), imageData: photo };
      status(await save(input, staff), 403);
      for (const patch of [{ points: 0 }, { points: "7" }, { stock: -1 }, { stock: 0.1 }, { imageData: "data:image/jpeg;base64,YWJj" }]) {
        status(await save({ ...input, ...patch }), 400);
      }
      ok(await save(input)); ok(await save(input));
      status(await save({ ...input, stock: 5 }), 409);
      const { items } = await list();
      assert.equal(items.length, 1);
      const { id, revision, imageUrl } = items[0];
      assert.equal((await shop()).items.length, 0);
      status(await s.request(imageUrl), 401);
      assert.ok((await s.request(imageUrl, { token: admin })).image?.equals(jpeg));
      status(await s.request(imageUrl.replace(path, mini)), 404);
      ok(await save({ ...product, id, revision, mutationId: randomUUID() }));
      status(await save({ ...product, id, revision, mutationId: randomUUID() }), 409);
      const [shown] = (await shop()).items;
      assert.ok((await s.request(shown.imageUrl)).image?.equals(jpeg));
      assert.equal(shown.enabled, undefined);
    });
    await t.test("gallery is ordered, private for drafts, immutable by ID and atomic with the item revision", async () => {
      const other = await readFile(new URL("../wechat-miniprogram/assets/shop-017.jpg", import.meta.url));
      const second = "data:image/jpeg;base64," + other.toString("base64");
      const [before] = (await list()).items;
      const draft = { ...product, id: before.id, revision: before.revision, enabled: false,
        description: "配图测试\n保留换行", mutationId: randomUUID(), gallery: [second, photo] };
      for (const gallery of ["", [""], [null], [photo, photo], ["//outside"], Array.from({ length: 9 }, () => randomUUID())]) {
        status(await save({ ...draft, gallery }), 400);
      }
      status(await save({ ...draft, gallery: [randomUUID()] }), 409);
      // Exercise the full 1 + 8 payload, including the HTTP byte limit. Pad
      // fixture JPEGs using legal comment segments, without resampling them.
      const large = index => {
        const bytes = Buffer.alloc(42_004, index);
        bytes.set([0xff, 0xfe, 0xa4, 0x12]); // JPEG comment length = 42002
        return "data:image/jpeg;base64," + Buffer.concat([jpeg.subarray(0, 2), bytes, bytes, jpeg.subarray(2)]).toString("base64");
      };
      const largeInput = { ...draft, mutationId: randomUUID(), imageData: large(0),
        gallery: Array.from({ length: 8 }, (_, i) => large(i + 1)) };
      assert.ok(JSON.stringify(largeInput).length > 1024 * 1024);
      ok(await save(largeInput));
      assert.equal((await list()).items[0].galleryUrls.length, 8);
      draft.revision++;
      draft.imageData = photo;
      ok(await save(draft)); ok(await save(draft));
      status(await save({ ...draft, gallery: [photo, second] }), 409);
      const [saved] = (await list()).items;
      assert.equal(saved.revision, before.revision + 2);
      assert.equal(saved.description, draft.description);
      assert.notEqual(saved.imageUrl, before.imageUrl);
      status(await s.request(before.imageUrl, { token: admin }), 404);
      const [firstUrl, secondUrl] = saved.galleryUrls;
      status(await s.request(firstUrl), 401);
      status(await s.request(firstUrl.replace(path, mini)), 404);
      assert.ok((await s.request(firstUrl, { token: admin })).image?.equals(other));
      assert.ok((await s.request(secondUrl, { token: staff })).image?.equals(jpeg));
      const retained = [secondUrl, firstUrl].map(url => url.split("/").pop());
      status(await save({ ...product, mutationId: randomUUID(), gallery: retained }), 409);
      assert.equal((await list()).items.length, 1);
      const reordered = { ...draft, imageData: undefined, revision: saved.revision, enabled: true, mutationId: randomUUID(), gallery: retained };
      ok(await save(reordered));
      status(await save({ ...reordered, mutationId: randomUUID(), gallery: [] }), 409);
      const [shown] = (await shop()).items;
      assert.equal(shown.imageUrl, saved.imageUrl.replace(path, mini));
      assert.deepEqual(shown.galleryUrls, [secondUrl, firstUrl].map(url => url.replace(path, mini)));
      assert.ok((await s.request(shown.galleryUrls[0])).image?.equals(jpeg));
      assert.ok((await s.request(shown.galleryUrls[1])).image?.equals(other));
      const revert = async (revision, gallery) => save({ ...product, id: before.id, revision, mutationId: randomUUID(), gallery });
      ok(await revert(shown.revision));
      assert.deepEqual((await shop()).items[0].galleryUrls, shown.galleryUrls);
      ok(await revert(shown.revision + 1, [retained[1]]));
      status(await s.request(shown.galleryUrls[0]), 404);
      ok(await revert(shown.revision + 2, []));
      status(await s.request(firstUrl, { token: admin }), 404);
      assert.equal((await shop()).items[0].galleryUrls, undefined);
      assert.equal((await shop()).points, original);
    });
    await t.test("exactly once charge even for concurrent retries, no spoofed points or stale stock", async () => {
      const request = intent(await shop());
      status(await redeem({ ...request, points: 0 }), 400);
      status(await redeem(request, poor), 409);
      status(await redeem(intent(await shop(poor)), poor), 409);
      const [first, second] = await Promise.all([redeem(request), redeem(request)]);
      ok(first); ok(second);
      assert.equal(first.body.redemption.id, second.body.redemption.id);
      assert.equal(first.body.points, original - 7);
      const current = await shop();
      assert.equal(current.items[0].stock, 2);
      assert.equal(current.redemptions.length, 1);
      assert.equal(current.redemptions[0].mutationId, request.mutationId);
      assert.equal((await shop(b)).redemptions.length, 0);
      assert.equal((await membership()).points, original - 7);
      assert.equal((await s.detail("automatic")).body.member.points, original - 7);
      assert.equal((await membership()).entries.find(e => e.kind === "redeem").points, -7);
      assert.doesNotMatch(JSON.stringify(current), /"customerId"|"handledBy"|"miniCustomerId"|"grantedBy"/);
      status(await redeem({ ...request, mutationId: randomUUID() }), 409);
      status(await redeem({ ...intent(current), mutationId: request.mutationId }), 409);
    });
    await t.test("cancel once refunds the original price and restocks even after repricing and delisting", async () => {
      const { items: [item], redemptions: [r] } = await list();
      assert.equal(r.customerId, "automatic");
      ok(await save({ ...product, id: item.id, revision: item.revision, stock: item.stock, name: "新鱼食",
        points: 3, enabled: false, mutationId: randomUUID(), imageData: "" }));
      status(await review(r.id, "cancelled", ""), 400);
      status(await review(r.id, "fulfilled", "未授权", viewer), 403);
      const results = await Promise.all([review(r.id, "cancelled"), review(r.id, "cancelled")]);
      results.forEach(ok);
      status(await review(r.id, "fulfilled"), 409);
      const { items: [updated] } = await list();
      assert.equal(updated.stock, 3);
      assert.equal(updated.imageUrl, "");
      assert.equal((await shop()).points, original);
      assert.equal((await membership()).entries.find(e => e.kind === "return").points, 7);
      assert.equal((await shop()).redemptions[0].itemName, "鱼食");
      assert.equal((await shop()).redemptions[0].status, "cancelled");
    });
    await t.test("two members racing for one unit cannot oversell; completion never charges twice", async () => {
      ok(await save({ ...product, stock: 1, mutationId: randomUUID() }));
      const first = intent(await shop(a)), second = intent(await shop(b));
      const results = await s.whileLocked([() => redeem(first), () => redeem(second, b)]);
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      const winner = results.find(r => r.status === 200).body;
      const id = winner.redemption.id;
      ok(await review(id, "fulfilled")); ok(await review(id, "fulfilled"));
      status(await review(id, "cancelled"), 409);
      assert.equal((await shop()).items[0].stock, 0);
      const updated = await shop(results[0].status === 200 ? a : b);
      assert.equal(updated.points, winner.points);
      assert.equal(updated.redemptions.find(r => r.id === id).status, "fulfilled");
    });
    await t.test("two different goods cannot spend the same points; a later refund removes earned credit", async () => {
      const remaining = (await shop()).points;
      for (const name of ["礼品一", "礼品二"]) {
        ok(await save({ ...product, name, sortOrder: 0, points: remaining, mutationId: randomUUID() }));
      }
      const current = await shop();
      const results = await s.whileLocked([0, 1].map(i => () => redeem(intent(current, i))));
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      assert.equal((await shop()).points, 0);
      const record = results.find(r => r.status === 200).body.redemption;
      const before = await s.data();
      await s.mutate(state => ({ ...state, orders: state.orders.map(o => o.id !== "automatic-order" ? o : {
        ...o, payments: [...o.payments, { id: "qa-refund", type: "refund", amount: 1, verificationStatus: "verified" }]
      }) }));
      assert.equal((await shop()).points, 0);
      assert.match((await list()).redemptions.find(r => r.id === record.id).blockReason, /积分已不足/);
      status(await review(record.id, "fulfilled"), 409);
      ok(await review(record.id, "cancelled"));
      assert.equal((await shop()).points, remaining - 100);
      await s.mutate(state => ({ ...state, orders: before.orders }));
      assert.equal((await shop()).points, remaining);
    });
    await t.test("stale account, stale staff permission, and logged-out sessions cannot mutate", async () => {
      ok(await save({ ...product, sortOrder: 0, stock: 4, mutationId: randomUUID() }));
      const request = intent(await shop());
      await s.pool.query("UPDATE mini_memberships SET reviewed_at=clock_timestamp() WHERE mini_customer_id=$1", [s.memberIds.automatic]);
      status(await redeem(request), 409);
      const result = await redeem(intent(await shop())); ok(result);
      const id = result.body.redemption.id;
      const [revoked] = await s.whileLocked([() => review(id, "fulfilled", "", s.tokens["revocable-editor"])], state => ({
        ...state, personnel: state.personnel.map(p => p.id === "revocable-editor" ? { ...p, accountEnabled: false } : p)
      }));
      status(revoked, 403);
      assert.equal((await list()).redemptions.find(r => r.id === id).status, "pending");
      await s.pool.query("UPDATE mini_memberships SET reviewed_at=clock_timestamp() WHERE mini_customer_id=$1", [s.memberIds.automatic]);
      assert.match((await list()).redemptions.find(r => r.id === id).blockReason, /会员绑定已变化/);
      status(await review(id, "fulfilled"), 409);
      ok(await review(id, "cancelled", "档案有变更"));
      assert.equal((await shop()).points, result.body.points + product.points);
      await s.pool.query("DELETE FROM mini_customer_sessions WHERE customer_id=$1", [s.memberIds.automatic]);
      status(await redeem(request), 401);
    });
    await t.test("wallet is independent of the store and issues the seven banknotes immediately and exactly once", async () => {
      const token = await tokenFor("automatic");
      const staffPath = "/api/customers/vouchers", miniPath = "/api/mini/vouchers";
      const wallet = async (who = token) => {
        const response = await s.request(miniPath, { token: who }); ok(response); return response.body;
      };
      const ledger = async (who = admin) => {
        const response = await s.request(staffPath, { token: who }); ok(response); return response.body;
      };
      const exchange = (body, who = token) => s.request(miniPath + "/redeem", { body, token: who });
      const saveWallet = body => s.request(staffPath + "/items", { body, token: admin });
      const decide = (id, action) => s.request(staffPath + "/redemptions/" + id + "/review",
        { body: { action, note: "已核实" }, token: staff });
      status(await s.request(staffPath, { token: viewer }), 403);
      status(await s.request(miniPath, { token: admin }), 401);
      const publish = await readFile(new URL("../scripts/publish-points-voucher.sql", import.meta.url), "utf8");
      const values = [10, 50, 88, 100, 200, 500, 1000];
      for (const value of values) {
        const art = await readFile(new URL("../public/assets/vouchers-v1/" + value + ".jpg", import.meta.url));
        assert.equal(art.readUInt16BE(0), 0xffd8);
      }
      await s.pool.query(publish);
      const details = async () => {
        const data = await wallet();
        const vouchers = data.items.filter(i => i.voucherAmounts);
        assert.equal(vouchers.length, 1);
        return { item: vouchers[0], points: data.points, request: intent(data, data.items.indexOf(vouchers[0])) };
      };
      const legacy = await details();
      const item = legacy.item;
      assert.equal(item.name, "抵扣券");
      assert.equal(item.description, "");
      await s.pool.query("UPDATE mini_points_shop_items SET description=$1 WHERE id=$2",
        ["确认后扣除积分，客服将与你确认发放。", item.id]);
      assert.equal((await ledger()).items.find(i => i.id === item.id).description, "");
      assert.equal((await details()).item.description, "");
      assert.deepEqual(item.voucherAmounts, values);
      assert.equal(item.points, 1000);
      const catalog = await readFile(new URL("../scripts/catalog-points-voucher.sql", import.meta.url), "utf8");
      await s.pool.query(catalog);
      await s.pool.query(catalog);
      const { request, item: published } = await details();
      assert.equal(published.revision, item.revision + 1);
      assert.equal(published.name, "代金券");
      assert.equal(published.stock, item.stock);
      assert.equal(published.id, item.id);
      assert.equal((await details()).points, legacy.points);
      const headers = { "X-Fishroom-Shop": "catalog-v2" };
      const catalogItem = async (route, who) => {
        const result = await s.request(route, { token: who, headers });
        ok(result);
        const vouchers = result.body.items.filter(i => i.voucherAmounts);
        assert.equal(vouchers.length, 1);
        assert.equal(vouchers[0].id, item.id);
        assert.ok(result.body.redemptions.every(r => !r.voucherAmount));
        return vouchers[0];
      };
      for (const i of [await catalogItem(path, admin), await catalogItem(mini, token)]) {
        assert.match(i.description, /100 积分/);
        assert.deepEqual([i.imageUrl, ...i.galleryUrls], [...values].reverse().map(n => "/assets/vouchers-v1/" + n + ".jpg"));
        assert.equal(i.revision, published.revision);
        assert.equal(i.stock, published.stock);
      }
      const update = { ...product, id: item.id, name: published.name, revision: published.revision, stock: 8, points: 1000,
        imageData: photo, gallery: [photo],
        voucherAmounts: values, mutationId: randomUUID() };
      for (const patch of [{ voucherAmounts: [10, 10] }, { voucherAmounts: [10, 99] }, { voucherAmounts: [] },
        { variants: [{ name: "套装", points: update.points, stock: update.stock }] },
        { points: 1 }, { imageData: "invalid" }, { id: undefined, revision: undefined }]) {
        status(await saveWallet({ ...update, ...patch }), 400);
      }
      status(await saveWallet({ ...update, voucherAmounts: undefined }), 409);
      assert.ok((await shop(token)).items.every(i => !i.voucherAmounts));
      assert.ok((await list()).items.every(i => !i.voucherAmounts));
      const other = intent(await shop(token));
      status(await exchange({ ...other, voucherAmount: 10 }), 409);
      status(await redeem({ ...request, voucherAmount: 10 }, token), 409);
      status(await save(update), 409);
      for (const value of [0, 1, 1.5, "88", null, 999, 1001]) {
        status(await exchange({ ...request, voucherAmount: value }, token), 400);
      }
      status(await exchange(request, token), 409);
      status(await exchange({ ...request, voucherAmount: 88, points: 1 }, token), 400);
      status(await exchange({ ...request, voucherAmount: 88 }, token), 409);
      assert.equal((await details()).item.stock, item.stock);
      await s.pool.query(`INSERT INTO mini_customer_point_gifts
        (state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id)
        VALUES('main',$1,'automatic',200000,'测试兑换','fixture','fixture')`, [randomUUID()]);
      ok(await saveWallet(update));
      status(await exchange({ ...request, voucherAmount: 88 }, token), 409);
      const start = await details();
      const storefront = await catalogItem(mini, token);
      assert.equal(storefront.stock, 8);
      assert.ok((await s.request(storefront.imageUrl)).image?.equals(jpeg));
      assert.ok((await s.request(storefront.galleryUrls[0])).image?.equals(jpeg));
      await s.pool.query(catalog);
      assert.equal((await details()).item.revision, start.item.revision);
      status(await exchange({ ...start.request, voucherAmount: 10, quantity: 2 }, token), 400);
      status(await exchange({ ...start.request, voucherAmount: 10, variantName: "套装" }, token), 400);
      assert.equal((await details()).points, start.points);
      assert.equal((await details()).item.stock, start.item.stock);
      for (const amount of values) {
        const before = await details();
        const choice = { ...before.request, voucherAmount: amount };
        const one = await exchange(choice, token); ok(one);
        const r = one.body.redemption;
        assert.equal(r.voucherAmount, amount);
        assert.equal((await catalogItem(mini, token)).stock, before.item.stock - 1);
        assert.equal(r.points, amount * 100);
        assert.equal(r.itemName, "代金券 · " + amount + " 元");
        assert.equal(r.quantity, 1);
        assert.equal(r.variantName, undefined);
        assert.equal(one.body.points, before.points - amount * 100);
        assert.equal((await exchange(choice, token)).body.redemption.id, r.id);
        status(await exchange({ ...choice, voucherAmount: amount === 88 ? 10 : 88 }, token), 409);
        assert.equal((await details()).item.stock, before.item.stock - 1);
        assert.equal((await ledger(staff)).redemptions.find(entry => entry.id === r.id).voucherAmount, amount);
        assert.equal(r.status, "fulfilled");
        assert.ok(r.completedAt);
        status(await review(r.id, "fulfilled"), 404);
        status(await decide(r.id, "cancelled"), 409);
        status(await exchange(choice, poor), 409);
      }
      const end = await details();
      assert.equal(end.item.stock, start.item.stock - values.length);
      assert.equal(end.points, start.points - values.reduce((sum, value) => sum + value * 100, 0));
      ok(await saveWallet({ ...update, voucherAmounts: [500, 50], points: 5000, stock: 1, revision: end.item.revision, mutationId: randomUUID() }));
      await s.pool.query(publish);
      const edited = await details();
      assert.deepEqual(edited.item.voucherAmounts, [50, 500]);
      assert.equal(edited.item.stock, 1);
      assert.equal(edited.item.points, 5000);
      status(await exchange({ ...edited.request, voucherAmount: 88 }, token), 409);
      const history = (await wallet()).redemptions.find(entry => entry.voucherAmount === 88);
      assert.equal(history.points, 8800);
      assert.equal(history.status, "fulfilled");
      ok(await saveWallet({ ...update, revision: edited.item.revision, enabled: false, mutationId: randomUUID() }));
      await s.pool.query(publish);
      assert.ok(!(await wallet()).items.some(i => i.voucherAmounts));
      assert.equal((await ledger()).items.find(i => i.id === item.id).enabled, false);
      assert.equal((await wallet()).redemptions.length, 7);
      assert.equal((await wallet(poor)).redemptions.length, 0);
      assert.ok((await shop(token)).redemptions.every(r => !r.voucherAmount));
      assert.ok((await list()).redemptions.every(r => !r.voucherAmount));
      // Emulate pre-upgrade redemptions. Pending and cancelled rows are never spendable.
      const old = (await wallet()).redemptions.find(r => r.voucherAmount === 50);
      await s.pool.query("UPDATE mini_points_redemptions SET status='pending',completed_at=null,handled_by=null WHERE id=$1", [old.id]);
      const count = async () => (await s.request("/api/mini/membership", { token })).body.membership.voucherCount;
      assert.equal(await count(), 6);
      ok(await decide(old.id, "fulfilled")); ok(await decide(old.id, "fulfilled"));
      assert.equal(await count(), 7);
      assert.equal((await wallet()).points, end.points);
    });

    await t.test("checkout uses the customer's issued voucher once under a real lock, survives edits and restores only on full return or deletion", async () => {
      const token = await tokenFor("automatic");
      const wallet = async () => {
        const result = await s.request("/api/mini/vouchers", { token }); ok(result); return result.body;
      };
      const post = (action, body, who = staff) => s.request("/api/orders/" + action, { token: who, body });
      const service = async (suffix = "", who = staff) => {
        const result = await s.request("/api/customers/service-owners" + suffix, { token: who });
        ok(result);
        return result.body;
      };
      const picker = "?customerId=automatic&include=vouchers";
      const account = async () => (await service("?customerId=automatic&include=account")).accountSummary;
      const date = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      await s.pool.query(`INSERT INTO customer_service_owners(state_id,customer_id,owner_id,owner_name,source,order_count,tied)
        VALUES('main','automatic','pricing-editor','测试客服','created',0,false)
        ON CONFLICT (state_id, customer_id) DO UPDATE SET owner_id='pricing-editor'`);
      await s.mutate(state => ({ ...state, systemSettings: { ...state.systemSettings, orderPackagingFee: 5 },
        stock: ["qa-a", "qa-b", "qa-c"].map(id => ({ ...stockPricingFixture.state.stock[0], id, code: id })) }));
      const initial = await wallet();
      const voucherId = initial.redemptions.find(r => r.voucherAmount === 88).id;
      const available = (await service(picker)).vouchers;
      assert.deepEqual(available.map(r => r.amount), [1000,500,200,100,88,50,10]);
      assert.ok(available.every(r => Object.keys(r).sort().join(",") === "amount,id,issuedAt"));
      assert.equal((await service(picker, admin)).vouchers, undefined);
      assert.equal((await service(picker, viewer)).vouchers, undefined);
      assert.deepEqual((await account()).vouchers, { count: 7, total: 1948 });
      assert.deepEqual((await service()).voucherBalances, [{ customerId: "automatic", count: 7, total: 1948 }]);
      const draft = stockItemId => ({
        siteId: "nanjing", customerId: "automatic", date, plannedShipDate: date, source: "私域线上",
        orderFormSchemaVersion: 4, shippingFeeMode: "prepaid", shippingFee: 30, discount: 12, voucherId,
        items: [{ stockItemId, price: 350 }],
      });
      for (const change of [
        { voucherId: [voucherId] }, { voucherAmount: 10 }, { voucher: { id: voucherId, amount: 8888 } },
        { voucherIds: [voucherId, voucherId] }, { voucherId: randomUUID() }, { customerId: "legacy" },
        { source: "平台下单", platformOrderNo: "QA-TEST" }, { items: [{ stockItemId: "qa-a", price: 99 }] },
      ]) status(await post("create", { ...draft("qa-a"), ...change }), 409);
      status(await post("create", draft("qa-a"), admin), 403);
      assert.deepEqual((await service(picker)).vouchers, available);
      // Reject the order state write after the voucher reservation succeeds.
      // Neither inventory nor the redemption may be left locked by the failed order.
      await s.pool.query(`CREATE FUNCTION qa_fail_after_reservation() RETURNS TRIGGER AS $$
        BEGIN
          IF EXISTS(SELECT FROM mini_voucher_usages WHERE released_at IS NULL) THEN
            RAISE EXCEPTION 'qa simulated order write failure';
          END IF;
          RETURN NEW;
        END; $$ LANGUAGE plpgsql;
        CREATE TRIGGER qa_order_write BEFORE UPDATE ON app_state
        FOR EACH ROW EXECUTE FUNCTION qa_fail_after_reservation()`);
      try {
        assert.ok((await post("create", draft("qa-a"))).status >= 400);
        assert.equal((await s.pool.query("SELECT * FROM mini_voucher_usages")).rowCount, 0);
        assert.deepEqual((await service(picker)).vouchers, available);
      } finally {
        await s.pool.query("DROP TRIGGER qa_order_write ON app_state; DROP FUNCTION qa_fail_after_reservation()");
      }
      const attempts = await s.whileLocked(["qa-a", "qa-b"].map(id => () => post("create", draft(id))));
      assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409], JSON.stringify(attempts.map(r => r.body.error)));
      const order = attempts.find(r => r.status === 200).body.order;
      assert.equal(order.discount, 100);
      assert.deepEqual(order.voucher, { id: voucherId, amount: 88 });
      assert.equal(order.salesAmountSnapshot.amount, 280 + order.packagingFee);
      assert.equal(calculateOrderFeeBreakdown(order).calculatedReceivable, 280 + order.packagingFee);
      assert.equal((await account()).vouchers.count, 6);
      assert.equal((await account()).vouchers.total, 1860);
      assert.equal((await service(picker)).vouchers.some(r => r.id === voucherId), false);
      const spent = (await wallet()).redemptions.find(r => r.id === voucherId);
      assert.equal(spent.orderNo, order.orderNo);
      const orderNoFor = async who => {
        const res = await s.request("/api/customers/vouchers", { token: who });
        ok(res);
        return res.body.redemptions.find(r => r.id === voucherId).orderNo;
      };
      assert.equal(await orderNoFor(staff), order.orderNo);
      await s.pool.query("UPDATE mini_voucher_usages SET site_id='jiangyin' WHERE redemption_id=$1", [voucherId]);
      assert.equal(await orderNoFor(staff), "");
      assert.equal(await orderNoFor(admin), order.orderNo);
      await s.pool.query("UPDATE mini_voucher_usages SET site_id='nanjing' WHERE redemption_id=$1", [voucherId]);
      assert.ok(spent.usedAt);
      assert.equal((await wallet()).points, initial.points);
      const update = { orderId: order.id, items: order.items, orderFormSchemaVersion: 4, discount: order.discount };
      for (const change of [{ customerId: "staff" }, { discount: 5 }, { voucherId }, { voucher: { id: voucherId, amount: 8 } }]) {
        status(await post("update", { ...update, ...change }), 409);
      }
      const edited = await post("update", { ...update, discount: 98, notes: "保留原券" }); ok(edited);
      assert.equal(edited.body.order.discount, 98);
      assert.deepEqual(edited.body.order.voucher, order.voucher);
      ok(await post("delete", { orderId: order.id }));
      assert.equal((await account()).vouchers.count, 7);
      assert.equal((await wallet()).redemptions.find(r => r.id === voucherId).usedAt, undefined);
      const next = await post("create", { ...draft("qa-a"), items: [...draft("qa-a").items, { stockItemId: "qa-c", price: 60 }] });
      ok(next);
      const orderId = next.body.order.id;
      const partial = await post("return-item", { orderId, stockItemId: "qa-a" }); ok(partial);
      assert.equal((await account()).vouchers.count, 6);
      assert.equal(calculateOrderFeeBreakdown(partial.body.order).calculatedReceivable, 30 + order.packagingFee);
      assert.equal(shippingSettlementSummary(partial.body.order).goodsDue, order.packagingFee);
      const done = await post("return-item", { orderId, stockItemId: "qa-c" }); ok(done);
      assert.equal(done.body.order.discount, 12);
      assert.equal(done.body.order.voucher, undefined);
      assert.equal((await account()).vouchers.count, 7);
      assert.equal((await wallet()).points, initial.points);
      assert.deepEqual((await s.pool.query("SELECT release_reason FROM mini_voucher_usages ORDER BY used_at")).rows,
        [{ release_reason: "delete" }, { release_reason: "return_all" }]);
    });

    const stockFields = variants => ({
      variants, points: Math.min(...variants.map(v => v.points)),
      stock: variants.reduce((sum, v) => sum + v.stock, 0),
    });
    const findProduct = async (token, name) => {
      const data = await shop(token);
      const index = data.items.findIndex(i => i.name === name);
      assert.notEqual(index, -1, name);
      const item = data.items[index];
      return { item, request: intent(data, index), points: data.points, redemptions: data.redemptions };
    };
    const editProduct = (item, patch) => save({
      ...product, id: item.id, revision: item.revision, name: item.name, category: item.category,
      points: item.points, stock: item.stock, ...patch, mutationId: randomUUID(),
    });
    await t.test("category limits, unique named variants and aggregate stock and price are server validated", async () => {
      const variants = Array.from({ length: 20 }, (_, i) => ({
        name: i === 0 ? "鱼".repeat(30) : "规格" + i, points: 20 - i, stock: i,
      }));
      const input = { ...product, name: "海水鱼图册", category: "图鉴".repeat(10), ...stockFields(variants), mutationId: randomUUID() };
      const row = { name: "甲", points: 1, stock: input.stock };
      for (const patch of [
        { category: "鱼".repeat(21) }, { category: 1 }, { variants: [] }, { variants: {} },
        stockFields([...variants, { ...row, stock: 0 }]), stockFields([row, { ...row, name: " 甲 " }]),
        { points: 2 }, { stock: input.stock + 1 },
        ...[{ name: "鱼".repeat(31) }, { name: " " }, { points: 0 }, { points: "1" }, { stock: -1 }, { stock: 1.5 },
          { hidden: true }].map(change => ({ variants: [{ ...row, ...change }] })),
      ]) status(await save({ ...input, ...patch }), 400);
      ok(await save(input));
      const item = (await list(staff)).items.find(i => i.name === input.name);
      assert.equal(item.category, input.category);
      assert.deepEqual(item.variants, variants);
      const miniItem = (await findProduct(b, input.name)).item;
      assert.equal(miniItem.category, input.category);
      assert.deepEqual(miniItem.variants, variants);
      assert.equal(miniItem.stock, input.stock);
      assert.equal(miniItem.points, 1);
      status(await editProduct(item, { voucherAmounts: [10], points: 1000 }), 409);
    });

    await t.test("single-price goods support multiple units, default quantity, total cap and safe conversion to variants", async () => {
      const token = await tokenFor("duplicate");
      await s.pool.query(`INSERT INTO mini_customer_point_gifts
        (state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id)
        VALUES('main',$1,'duplicate',1000000,'测试兑换','fixture','fixture'),
              ('main',$2,'duplicate',500000,'测试兑换','fixture','fixture')`, [randomUUID(), randomUUID()]);
      const name = "水质测试套件";
      const current = () => findProduct(token, name);
      ok(await save({ ...product, name, stock: 100, points: 500000, mutationId: randomUUID() }));
      const before = await current();
      assert.equal(before.points, 1500000);
      for (const quantity of [0, -1, 1.5, "1", 100, null, true]) {
        status(await redeem({ ...before.request, quantity }, token), 400);
      }
      status(await redeem({ ...before.request, quantity: 3 }, token), 400);
      status(await redeem({ ...before.request, variantName: "标准" }, token), 409);
      const choice = { ...before.request, quantity: 2 };
      const result = await redeem(choice, token); ok(result);
      const r = result.body.redemption;
      assert.equal(r.itemName, name + " × 2");
      assert.equal(r.quantity, 2);
      assert.equal(r.variantName, undefined);
      assert.equal(r.points, 1000000);
      assert.equal(result.body.points, 500000);
      assert.equal((await redeem(choice, token)).body.redemption.id, r.id);
      status(await redeem(before.request, token), 409);
      const after = await current();
      assert.equal(after.item.stock, 98);
      assert.equal(after.points, 500000);
      status(await redeem({ ...after.request, quantity: 2 }, token), 409);
      status(await editProduct(after.item, { stock: 1000000 }), 409);
      const named = stockFields([{ name: "标准", points: 5, stock: 99 }]);
      status(await editProduct(after.item, named), 409);
      ok(await review(r.id, "cancelled"));
      const restored = await current();
      assert.equal(restored.item.stock, 100);
      assert.equal(restored.points, before.points);
      ok(await editProduct(restored.item, named));
      const withVariants = await current();
      assert.deepEqual(withVariants.item.variants, named.variants);
      ok(await editProduct(withVariants.item, { points: 5, stock: 99 }));
      const simple = await current();
      const all = await redeem({ ...simple.request, quantity: 99 }, token); ok(all);
      assert.equal(all.body.redemption.quantity, 99);
      assert.equal(all.body.points, before.points - 495);
      assert.equal((await current()).item.stock, 0);
      ok(await review(all.body.redemption.id, "cancelled"));
      const { request } = await current();
      const one = await redeem(request, token); ok(one);
      assert.equal(one.body.redemption.quantity, 1);
      assert.equal(one.body.redemption.itemName, name);
      assert.equal((await redeem({ ...request, quantity: 1 }, token)).body.redemption.id, one.body.redemption.id);
      ok(await review(one.body.redemption.id, "fulfilled"));
      assert.equal((await current()).item.stock, 98);
    });

    await t.test("a pending variant purchase keeps the original cost and returns only the matching stock after edits", async () => {
      const token = await tokenFor("automatic"), name = "铜版画", category = "文创";
      const current = () => findProduct(token, name);
      const large = { name: "大幅", points: 60, stock: 3 }, small = { name: "小幅", points: 10, stock: 5 };
      ok(await save({ ...product, name, category, ...stockFields([large, small]), mutationId: randomUUID() }));
      const before = await current();
      const choice = { ...before.request, variantName: large.name, quantity: 2 };
      for (const variantName of [null, " ", "鱼".repeat(31)]) status(await redeem({ ...choice, variantName }, token), 400);
      status(await redeem(before.request, token), 409);
      status(await redeem({ ...choice, variantName: "不存在" }, token), 409);
      status(await redeem({ ...choice, quantity: 4 }, token), 409);
      const attempts = await s.whileLocked([() => redeem(choice, token), () => redeem(choice, token)]);
      attempts.forEach(ok);
      const r = attempts[0].body.redemption;
      assert.equal(attempts[1].body.redemption.id, r.id);
      assert.equal(r.itemName, "铜版画 · 大幅 × 2");
      assert.equal(r.variantName, large.name);
      assert.equal(r.quantity, 2);
      assert.equal(r.points, 120);
      status(await redeem({ ...choice, quantity: 1 }, token), 409);
      status(await redeem({ ...choice, variantName: small.name }, token), 409);
      const after = await current();
      assert.equal(after.points, before.points - 120);
      assert.equal(after.item.stock, 6);
      assert.deepEqual(after.item.variants, [{ ...large, stock: 1 }, small]);
      assert.equal(after.redemptions.filter(entry => entry.id === r.id).length, 1);
      const staffRecord = (await list(staff)).redemptions.find(entry => entry.id === r.id);
      assert.equal(staffRecord.variantName, large.name);
      assert.equal(staffRecord.quantity, 2);
      assert.equal(staffRecord.points, 120);
      status(await editProduct(after.item, {}), 409);
      status(await editProduct(after.item, stockFields([small])), 409);
      status(await editProduct(after.item, stockFields([small, { ...large, name: "特大幅" }])), 409);
      status(await editProduct(after.item, stockFields([small, { ...large, stock: 999995 }])), 409);
      const extra = { name: "横幅", points: 30, stock: 2 };
      const repriced = { ...large, points: 90, stock: 4 };
      ok(await editProduct(after.item, stockFields([small, extra, repriced])));
      status(await redeem({ ...choice, mutationId: randomUUID() }, token), 409);
      assert.equal((await redeem(choice, token)).body.redemption.id, r.id);
      const decisions = await Promise.all([review(r.id, "cancelled"), review(r.id, "cancelled")]);
      decisions.forEach(ok);
      const restored = await current();
      assert.equal(restored.points, before.points);
      assert.equal(restored.item.stock, 13);
      assert.deepEqual(restored.item.variants, [small, extra, { ...repriced, stock: 6 }]);
      const saved = restored.redemptions.find(entry => entry.id === r.id);
      assert.equal(saved.status, "cancelled");
      assert.equal(saved.itemName, r.itemName);
      assert.equal(saved.quantity, 2);
      assert.equal(saved.points, 120);
      assert.equal(saved.variantName, large.name);
      ok(await editProduct(restored.item, stockFields([small, extra])));
      assert.deepEqual((await current()).item.variants, [small, extra]);
    });
  });

test("daily check-in: verified membership and paginated history on real PostgreSQL",
  { skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000 }, async t => {
    const s = await startFixture(t);
    const a = await s.tokenFor("automatic"), b = await s.tokenFor("legacy");
    const mini = "/api/mini/", sign = mini + "check-in", records = mini + "points-history";
    const get = async (path, token = a, headers) => {
      const result = await s.request(path, { token, headers });
      ok(result);
      assert.match(result.cache, /no-store/);
      return result.body;
    };
    const member = async (token = a) => (await get(mini + "membership", token, { "X-Fishroom-Membership": "summary-v1" })).membership;
    const claim = (body, token = a) => s.request(sign, { token, body });
    const payload = ({ checkIn: { day, bindingKey } }) => ({ day, bindingKey });
    const count = async () => Number((await s.pool.query("SELECT count(*) FROM mini_daily_checkins")).rows[0].count);
    const seed = async (id, days, gap = 0) => s.pool.query(`
      INSERT INTO mini_daily_checkins(state_id,customer_id,mini_customer_id,business_day,streak,created_at)
        SELECT 'main',$1,$2,d.day,d.n,(d.day + time '00:00:00.000501') AT TIME ZONE 'Asia/Shanghai'
        FROM (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date - $3::int - $4::int + n - 1 AS day, n
          FROM generate_series(1,$3::int) n) d`, [id, s.memberIds[id], days, gap]);
    const before = await member(), input = payload(before);
    await t.test("no rewards on reads, no forged credits, stale days, app staff, pending or cross-session claims", async () => {
      assert.equal(before.points, 118);
      assert.equal(before.entries, undefined);
      assert.equal(before.checkIn.claimed, false);
      assert.equal(before.checkIn.reward, 1);
      assert.equal(before.checkIn.days, 0);
      assert.equal(before.checkIn.tomorrow, 2);
      assert.ok(before.checkIn.resetAfterMs > 0 && before.checkIn.resetAfterMs <= 86400000);
      assert.equal(input.day, (await s.pool.query("SELECT to_char(now() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS day")).rows[0].day);
      for (const wrong of [undefined, s.tokens["pricing-admin"]]) {
        status(await s.request(sign, { token: wrong, body: input }), 401);
        status(await s.request(records, { token: wrong }), 401);
      }
      for (const bad of [null, [], {}, { ...input, day: 0 }, { ...input, bindingKey: null },
        { ...input, points: 32 }, { ...input, customerId: "automatic" }, { ...input, streak: 20 }]) {
        status(await claim(bad), 400);
      }
      status(await claim({ ...input, day: "2001-01-01" }), 409);
      status(await claim({ ...input, day: "2099-01-01" }), 409);
      status(await claim(input, b), 409);
      status(await claim(input, await s.tokenFor("automatic")), 409);
      status(await s.request(sign + "?day=today", { token: a, body: input }), 400);
      for (const invalid of ["?direction=bad", "?cursor=abc", "?customerId=staff", "?direction=in&direction=out"]) {
        status(await s.request(records + invalid, { token: a }), 400);
      }
      const pending = await s.tokenFor("invalid");
      await s.pool.query("UPDATE mini_memberships SET status='pending', customer_id=NULL WHERE customer_id='invalid'");
      assert.equal((await member(pending)).checkIn, undefined);
      status(await claim(input, pending), 403);
      status(await s.request(records, { token: pending }), 403);
      assert.equal(await count(), 0);
    });
    await t.test("concurrent taps on different devices credit exactly once, immediately visible in all balances", async () => {
      const other = await s.tokenFor("automatic"), second = payload(await member(other));
      const results = await s.whileLocked([() => claim(input), () => claim(second, other), () => claim(input)]);
      results.forEach(ok);
      assert.deepEqual(results.map(r => r.body.credited).sort(), [0, 0, 1]);
      for (const result of [...results, await claim(input)]) {
        ok(result);
        assert.equal(result.body.points, 119);
        assert.equal(result.body.checkIn.claimed, true);
        assert.equal(result.body.checkIn.days, 1);
        assert.equal(result.body.checkIn.reward, 1);
        assert.equal(result.body.checkIn.tomorrow, 2);
        assert.match(result.cache, /no-store/);
      }
      assert.equal(await count(), 1);
      assert.equal((await member()).points, 119);
      const legacy = (await get(mini + "membership")).membership;
      assert.equal(legacy.entries.filter(row => row.kind === "checkin").length, 1);
      assert.equal(legacy.checkIn, undefined);
      const admin = await s.detail("automatic"); ok(admin);
      assert.equal(admin.body.member.points, 119);
      assert.equal(admin.body.giftEntries.length, 1);
      for (const path of ["points-shop", "vouchers", "points-history"]) assert.equal((await get(mini + path)).points, 119);
      assert.equal((await member(b)).points, 7);
      const income = (await get(records + "?direction=in")).entries;
      assert.deepEqual(income.map(e => e.kind).sort(), ["checkin", "gift", "legacy", "order"]);
      assert.equal((await get(records + "?direction=out")).entries.length, 0);
      assert.doesNotMatch(JSON.stringify(income), /customer_id|member_serial|miniCustomer|identity_hash|token_hash|granted_by/);
    });

    await t.test("consecutive days double through 32, stay capped and reset after a missed Shanghai day", async () => {
      for (const [id, days, gap, expected] of [
        ["staff", 1, 0, 2], ["admin", 2, 0, 4], ["reject", 3, 0, 8], ["duplicate", 4, 0, 16],
        ["race-approve", 5, 0, 32], ["race-decision", 6, 0, 32], ["disabled", 19, 1, 1],
      ]) {
        const token = await s.tokenFor(id);
        await seed(id, days, gap);
        const previous = await member(token);
        assert.equal(previous.checkIn.days, gap ? 0 : days);
        assert.equal(previous.checkIn.reward, expected);
        assert.equal(previous.checkIn.tomorrow, Math.min(32, 2 * expected));
        const result = await claim(payload(previous), token); ok(result);
        assert.equal(result.body.credited, expected);
        assert.equal(result.body.points, previous.points + expected);
        assert.equal(result.body.checkIn.days, gap ? 1 : days + 1);
        assert.equal(result.body.checkIn.tomorrow, Math.min(32, 2 * expected));
      }
      // UTC 16:00 is the next Shanghai day, including leap year boundaries.
      await s.pool.query(`INSERT INTO mini_daily_checkins VALUES
        ('isolated','automatic',$1,'2024-02-29',1,DEFAULT,'2024-02-28T16:00:00Z')`, [s.memberIds.automatic]);
      await assert.rejects(s.pool.query(`INSERT INTO mini_daily_checkins VALUES
        ('isolated','automatic',$1,'2024-03-01',2,DEFAULT,'2024-02-29T15:59:59.999Z')`, [s.memberIds.automatic]), { code: "23514" });
      assert.equal((await member()).points, 119);
    });

    await t.test("check-in earnings alone can fund a voucher, do not inflate gifts, and preserve full paginated history", async () => {
      await seed("legacy", 72);
      const old = await member(b);
      const result = await claim(payload(old), b); ok(result);
      assert.equal(result.body.credited, 32);
      assert.equal(result.body.points, 7 + 31 + 68 * 32);
      await s.pool.query(await readFile(new URL("../scripts/publish-points-voucher.sql", import.meta.url), "utf8"));
      const wallet = await get(mini + "vouchers", b), item = wallet.items[0];
      assert.equal(wallet.points, result.body.points);
      const spend = await s.request(mini + "vouchers/redeem", { token: b, body: {
        memberNo: wallet.memberNo, bindingKey: wallet.bindingKey, itemId: item.id,
        revision: item.revision, voucherAmount: 10, mutationId: randomUUID(),
      } });
      ok(spend);
      assert.equal(spend.body.points, wallet.points - 1000);
      assert.equal(spend.body.redemption.status, "fulfilled");
      assert.equal((await member(b)).voucherCount, 1);
      const history = await get(records + "?direction=out", b);
      assert.deepEqual(history.entries.map(e => e.points), [-1000]);
      assert.equal(history.nextCursor, "");
      assert.equal((await get(mini + "membership", b)).membership.entries.length, 50);
      const page = await get(records, b);
      assert.equal(page.entries.length, 24);
      assert.ok(page.nextCursor);
      status(await s.request(records + "?cursor=" + page.nextCursor, { token: a }), 409);
      status(await s.request(records + "?direction=in&cursor=" + page.nextCursor, { token: b }), 409);
      const loadAll = async first => {
        const rows = [...first.entries];
        let next = first.nextCursor;
        for (let i = 0; i < 8 && next; i++) {
          const more = await get(records + "?cursor=" + next, b);
          rows.push(...more.entries);
          next = more.nextCursor;
        }
        assert.equal(next, "");
        return rows;
      };
      const rows = await loadAll(page);
      assert.equal(rows.length, 75);
      assert.equal(rows.reduce((total, r) => total + r.points, 0), spend.body.points);
      assert.deepEqual(rows.filter(r => r.kind === "checkin").map(r => r.days), Array.from({ length: 73 }, (_, i) => 73 - i));
      assert.equal((await s.detail("legacy")).body.giftEntries.length, 1);
      // Immutable page position even if a newer gift arrives mid-scroll.
      await s.pool.query(`INSERT INTO mini_customer_point_gifts
        (state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id,created_at)
        SELECT 'main',gen_random_uuid(),'legacy',1,'礼物'||n,'qa','qa',now() FROM generate_series(1,53) n`);
      assert.deepEqual(await loadAll(page), rows);
      const more = await loadAll(await get(records, b));
      assert.equal(more.length, 128);
      assert.equal(new Set(more.filter(row => row.kind === "gift").map(row => row.reason)).size, 54);
      await s.pool.query("UPDATE mini_memberships SET reviewed_at=clock_timestamp() WHERE customer_id='legacy'");
      status(await s.request(records + "?cursor=" + page.nextCursor, { token: b }), 409);
    });

    await t.test("daily credit can pay for goods and any shortfall after a refund is carried forward exactly once", async () => {
      const id = "revoked-permission", token = await s.tokenFor(id);
      const order = { id: "refundable", orderNo: "QA-REFUND", customerId: id, siteId: "nanjing", status: "completed",
        loyaltyCompletedAt: "2026-12-21T10:00:00Z", shippingFeeMode: "free", shippingFee: 0, items: [],
        payments: [{ id: "credit", type: "receipt", amount: 100, verificationStatus: "verified" }] };
      await s.mutate(state => ({ ...state, orders: [...state.orders, order] }));
      await seed(id, 1);
      const path = "/api/customers/points-shop", staff = s.tokens["pricing-admin"];
      ok(await s.request(path + "/items", { token: staff, body: {
        name: "海水鱼图册", description: "", points: 101, stock: 1, sortOrder: 1, enabled: true, mutationId: randomUUID(),
      } }));
      const shop = await get(mini + "points-shop", token), product = shop.items[0];
      assert.equal(shop.points, 101);
      const exchange = await s.request(mini + "points-shop/redeem", { token, body: {
        memberNo: shop.memberNo, bindingKey: shop.bindingKey, itemId: product.id, revision: product.revision, mutationId: randomUUID(),
      } });
      ok(exchange);
      assert.equal(exchange.body.points, 0);
      await s.mutate(state => ({ ...state, orders: state.orders.map(item => item.id !== order.id ? item : {
        ...item, payments: [...item.payments, { id: "refunded", type: "refund", amount: 1, verificationStatus: "verified" }],
      }) }));
      const result = await claim(payload(await member(token)), token); ok(result);
      assert.equal(result.body.credited, 2);
      assert.equal(result.body.points, 0);
      const resource = path + "/redemptions/" + exchange.body.redemption.id + "/review";
      status(await s.request(resource, { token: staff, body: { action: "fulfilled", note: "测试" } }), 409);
      ok(await s.request(resource, { token: staff, body: { action: "cancelled", note: "退款后积分不足" } }));
      const returned = await get(records, token);
      assert.equal(returned.points, 3);
      assert.deepEqual(returned.entries.map(r => r.kind).sort(), ["checkin", "checkin", "redeem", "return"]);
    });

    await t.test("a changed archive, revoked session and relink cannot leak history or duplicate a claim", async () => {
      const stale = await s.tokenFor("binding-changed"), oldInput = payload(await member(stale));
      const [refused] = await s.whileLocked([() => claim(oldInput, stale)], async state => {
        await s.pool.query("UPDATE mini_memberships SET reviewed_at=clock_timestamp() WHERE customer_id='binding-changed'");
        return state;
      });
      status(refused, 409);
      const [revoked, hidden] = await s.whileLocked([() => claim(oldInput, stale), () => s.request(records, { token: stale })],
        async state => {
          await s.pool.query("DELETE FROM mini_customer_sessions WHERE customer_id=$1", [s.memberIds["binding-changed"]]);
          return state;
        });
      status(revoked, 401); status(hidden, 401);
      const gone = await s.tokenFor("customer-gone"), previous = payload(await member(gone));
      const [missing] = await s.whileLocked([() => claim(previous, gone)], state => ({
        ...state, customers: state.customers.filter(row => row.id !== "customer-gone"),
      }));
      status(missing, 409);
      status(await s.request(mini + "membership", { token: gone, headers: { "X-Fishroom-Membership": "summary-v1" } }), 409);
      const n = await count();
      await s.pool.query("UPDATE mini_memberships SET customer_id='invalid', reviewed_at=clock_timestamp() WHERE customer_id='automatic'");
      status(await claim(input), 409);
      const moved = await member();
      assert.equal(moved.points, 0);
      assert.equal(moved.checkIn.limited, true);
      assert.equal(moved.checkIn.reward, 0);
      const retry = await claim(payload(moved)); ok(retry);
      assert.equal(retry.body.credited, 0);
      assert.deepEqual((await get(records)).entries, []);
      const replacement = await s.tokenFor("member-gone");
      await s.pool.query("UPDATE mini_memberships SET customer_id='automatic', reviewed_at=clock_timestamp() WHERE customer_id='member-gone'");
      const rebound = await member(replacement);
      assert.equal(rebound.points, 119);
      assert.equal(rebound.checkIn.claimed, true);
      assert.equal((await claim(payload(rebound), replacement)).body.credited, 0);
      assert.equal(await count(), n);
    });

    await t.test("deferred commit failure leaves no check-in and no success response", async () => {
      const token = await s.tokenFor("revoked-review"), current = await member(token);
      await s.pool.query(`CREATE FUNCTION fail_checkin() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'fake SQL detail must not be returned'; END; $$;
        CREATE CONSTRAINT TRIGGER fail_claim AFTER INSERT ON mini_daily_checkins
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fail_checkin()`);
      const failed = await claim(payload(current), token);
      status(failed, 503);
      assert.doesNotMatch(JSON.stringify(failed.body), /fake SQL/);
      assert.equal((await member(token)).points, current.points);
      assert.equal((await member(token)).checkIn.claimed, false);
      await s.pool.query("DROP TRIGGER fail_claim ON mini_daily_checkins");
      assert.equal((await claim(payload(current), token)).body.credited, 1);
    });
  });

test("points cart: one atomic purchase, separate fulfillment and refunds", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const s = await startFixture(t);
  const staff = s.tokens["pricing-admin"], token = await s.tokenFor("automatic"), another = await s.tokenFor("legacy");
  const path = "/api/customers/points-shop", shop = "/api/mini/points-shop";
  const get = async (endpoint = shop, identity = token) => {
    const r = await s.request(endpoint, { token: identity }); ok(r); return r.body;
  };
  const pay = (body, identity = token) => s.request(shop + "/redeem", { body, token: identity });
  const publish = async values => ok(await s.request(path + "/items", { token: staff, body: {
    name: "观察册", description: "", enabled: true, mutationId: randomUUID(), stock: 6, sortOrder: 0, points: 4, ...values,
  } }));
  const review = (id, action) => s.request(path + "/redemptions/" + id + "/review",
    { token: staff, body: { action, note: "测试" } });
  await publish({ variants: [{ name: "蓝", points: 4, stock: 4 }, { name: "白", points: 7, stock: 2 }] });
  await publish({ name: "明信片", points: 3, sortOrder: 1 });
  await publish({ name: "水族画册", points: 118, sortOrder: 2 });
  await publish({ name: "大型鱼缸", points: 600000, sortOrder: 3 });
  await s.pool.query(await readFile(new URL("../scripts/publish-points-voucher.sql", import.meta.url), "utf8"));
  const original = await get();
  assert.equal(original.points, 118);
  assert.equal(original.cartLimit, 20);
  const { memberNo, bindingKey } = original;
  const line = ({ id, revision }, quantity = 1, variantName) =>
    ({ itemId: id, revision, quantity, ...(variantName ? { variantName } : {}) });
  const intent = (lines, extra = {}) => ({ mutationId: randomUUID(), memberNo, bindingKey, lines, ...extra });
  const [book, card, album, tank] = original.items;
  const lines = [line(book, 2, "蓝"), line(book, 1, "白"), line(card, 3)];
  const selection = () => get().then(r => r.items.map(item => [item.revision, item.stock, item.variants?.map(v => v.stock)]));
  const before = await selection();
  await t.test("no price, mixed voucher, duplicate SKU, stale line, partial stock or partial debit", async () => {
    const wallet = await get("/api/mini/vouchers");
    for (const invalid of [[], {}, null, Array(21).fill(lines[0]), [null], [...lines, lines[1]],
      [...lines, { ...line(album), points: 0 }], [{ ...line(card), quantity: 0 }],
      [{ ...line(wallet.items[0]), voucherAmount: 10 }], [line(tank, 2)]]) {
      status(await pay(intent(invalid)), 400);
    }
    status(await pay(intent(lines, { points: 1 })), 400);
    status(await pay(intent(lines), another), 409);
    status(await pay(intent(lines), staff), 401);
    status(await s.request("/api/mini/vouchers/redeem", { body: intent(lines), token }), 400);
    for (const invalid of [[line(card), line(wallet.items[0])], [line(card), line(album)],
      [line(card), line(book, 3, "白")], [line(card), line(book, 1, "红")],
      [line(card), { ...lines[1], revision: 99 }]]) status(await pay(intent(invalid)), 409);
    assert.deepEqual(await selection(), before);
    assert.deepEqual(await get(), original);
    assert.deepEqual(await get("/api/mini/vouchers"), wallet);
  });
  await t.test("commit failure on a later item rolls back all other goods, points and history", async () => {
    await s.pool.query(`CREATE FUNCTION abort_cart() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN IF NEW.variant_name='白' THEN RAISE EXCEPTION 'cart internal info'; END IF; RETURN NEW; END; $$;
       CREATE CONSTRAINT TRIGGER abort_cart AFTER INSERT ON mini_points_redemptions
       DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION abort_cart()`);
    const r = await pay(intent(lines));
    status(r, 503);
    assert.doesNotMatch(JSON.stringify(r.body), /cart internal info/);
    await s.pool.query("DROP TRIGGER abort_cart ON mini_points_redemptions");
    assert.deepEqual(await get(), original);
  });
  const order = intent(lines);
  let receipts;
  await t.test("concurrent checkout retries spend once and cannot be reordered, truncated or converted to single", async () => {
    const [a, b] = await s.whileLocked([() => pay(order), () => pay(order)]);
    ok(a); ok(b);
    assert.deepEqual(a.body, b.body);
    assert.equal(a.body.points, 94);
    receipts = a.body.redemptions;
    assert.deepEqual(receipts.map(r => [r.points, r.quantity, r.status]), [[8, 2, "pending"], [7, 1, "pending"], [9, 3, "pending"]]);
    assert.deepEqual((await selection()).slice(0, 2), [[2, 3, [2, 1]], [2, 3, undefined]]);
    const active = await get();
    assert.equal(active.redemptions.length, 3);
    assert.ok(active.redemptions.every(r => r.mutationId.startsWith(order.mutationId + ":")));
    assert.equal((await get(path, staff)).redemptions.length, 3);
    assert.equal((await s.detail("automatic")).body.member.points, 94);
    assert.equal((await get("/api/mini/membership")).membership.points, 94);
    assert.equal((await get("/api/mini/points-history?direction=out")).entries.length, 3);
    assert.equal((await get(shop, another)).redemptions.length, 0);
    for (const changed of [lines.slice(0, 1), lines.slice().reverse(), [...lines, line(album)]]) {
      status(await pay({ ...order, lines: changed }), 409);
    }
    status(await pay({ mutationId: order.mutationId, memberNo, bindingKey, ...lines[0] }), 409);
    status(await pay(intent(lines)), 409);
    assert.deepEqual(await get(), active);
  });
  await t.test("one line cancels exactly once and another can be fulfilled, with no second spend on retry", async () => {
    ok(await review(receipts[1].id, "cancelled"));
    ok(await review(receipts[1].id, "cancelled"));
    ok(await review(receipts[0].id, "fulfilled"));
    status(await review(receipts[0].id, "cancelled"), 409);
    const retry = await pay(order); ok(retry);
    assert.equal(retry.body.points, 101);
    assert.deepEqual(retry.body.redemptions.map(r => r.status), ["fulfilled", "cancelled", "pending"]);
    assert.deepEqual((await selection())[0], [3, 4, [2, 2]]);
  });
  await t.test("competing carts cannot oversell, and revoked sessions cannot re-submit", async () => {
    const [book, card] = (await get()).items;
    const makeOrder = () => intent([line(book, 2, "蓝"), line(card, 2)]);
    const results = await s.whileLocked([() => pay(makeOrder()), () => pay(makeOrder())]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.deepEqual((await selection()).slice(0, 2), [[4, 2, [0, 2]], [3, 1, undefined]]);
    const latest = await get();
    assert.equal(latest.points, 87);
    const request = intent([line(latest.items[1])]);
    const [revoked] = await s.whileLocked([() => pay(request)], async state => {
      await s.pool.query("DELETE FROM mini_customer_sessions WHERE customer_id=$1", [s.memberIds.automatic]);
      return state;
    });
    status(revoked, 401);
    assert.equal((await s.detail("automatic")).body.member.points, 87);
  });
});


test("points cart v3: individual vouchers and merchandise share one transaction", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const s = await startFixture(t);
  const staff = s.tokens["pricing-admin"], token = await s.tokenFor("automatic");
  const shop = "/api/mini/points-shop", admin = "/api/customers/points-shop", wallet = "/api/mini/vouchers";
  const headers = { "X-Fishroom-Shop": "catalog-v3" };
  const old = { "X-Fishroom-Shop": "catalog-v2" };
  const get = async (path = shop, identity = token, version = headers) => {
    const response = await s.request(path, { token: identity, headers: version });
    ok(response);
    return response.body;
  };
  const pay = (body, version = headers) => s.request(shop + "/redeem", { token, body, headers: version });
  const goods = { name: "月历", category: "文创", enabled: true, description: "含底座", stock: 0, points: 2000, sortOrder: 1 };
  ok(await s.request(admin + "/items", { token: staff, body: { ...goods, mutationId: randomUUID() } }));
  await s.pool.query(await readFile(new URL("../scripts/publish-points-voucher.sql", import.meta.url), "utf8"));
  await s.pool.query("UPDATE mini_points_shop_items SET stock=5 WHERE voucher_amounts IS NOT NULL");
  const original = await get(), { memberNo, bindingKey } = original;
  const [coupon, sold] = original.items;
  const line = ({ id, revision }, quantity = 1, voucherAmount) => ({
    itemId: id, revision, quantity, ...(voucherAmount ? { voucherAmount } : {})
  });
  const intent = lines => ({ memberNo, bindingKey, mutationId: randomUUID(), lines });
  const small = line(coupon, 2, 10), large = line(coupon, 1, 88);
  assert.equal(sold.stock, 0);
  assert.equal(coupon.voucherAmounts.length, 7);
  status(await pay(intent([small])), 409); // insufficient points
  await s.pool.query(`INSERT INTO mini_customer_point_gifts
    (state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id)
    VALUES('main',$1,'automatic',100000,'积分商城测试','fixture','fixture')`, [randomUUID()]);
  const ready = await get();
  await t.test("read-only display and a rejected mixed checkout never leave partial stock, spend or coupons", async () => {
    status(await pay(intent([small]), old), 400);
    status(await pay(intent([small]), {}), 400);
    for (const invalid of [[small, small], [{ ...small, variantName: "10 元" }], [{ ...small, points: 1 }],
      [{ ...small, quantity: 100 }], [{ ...small, voucherAmount: 11 }], [{ ...small, voucherAmount: "88" }]]) {
      status(await pay(intent(invalid)), 400);
    }
    for (const invalid of [[small, line(sold)], [small, line(coupon, 4, 50)], [line(coupon)],
      [line(sold, 1, 88)], [{ ...small, revision: 77 }]]) {
      status(await pay(intent(invalid)), 409);
    }
    assert.deepEqual(await get(), ready);
    assert.equal((await get(wallet)).redemptions.length, 0);
  });
  ok(await s.request(admin + "/items", { token: staff, body: {
    ...goods, id: sold.id, revision: sold.revision, stock: 1, mutationId: randomUUID()
  } }));
  const book = line((await get()).items[1]);
  const order = intent([small, book, large]);
  await t.test("failed COMMIT rolls back the entire issue and all inventory", async () => {
    const snapshot = await get();
    await s.pool.query(`CREATE FUNCTION abort_coupon() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.voucher_amount=88 THEN RAISE EXCEPTION 'reject last coupon'; END IF; RETURN NEW; END; $$;
      CREATE CONSTRAINT TRIGGER abort_coupon AFTER INSERT ON mini_points_redemptions
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION abort_coupon()`);
    try { status(await pay(order), 503); }
    finally { await s.pool.query("DROP TRIGGER abort_coupon ON mini_points_redemptions"); }
    assert.deepEqual(await get(), snapshot);
    assert.equal((await get(wallet)).redemptions.length, 0);
  });
  await t.test("concurrent retries issue once per coupon, independently of the physical receipt", async () => {
    const [a, b] = await s.whileLocked([() => pay(order), () => pay(order)]);
    ok(a); ok(b);
    assert.deepEqual(a.body, b.body);
    const rows = a.body.redemptions;
    assert.equal(new Set(rows.map(row => row.id)).size, 4);
    assert.deepEqual(rows.map(r => [r.quantity, r.points, r.status, r.voucherAmount]), [
      [1, 1000, "fulfilled", 10], [1, 1000, "fulfilled", 10], [1, 2000, "pending", undefined], [1, 8800, "fulfilled", 88]
    ]);
    const after = await get();
    assert.equal(after.points, ready.points - 12800);
    assert.deepEqual(after.items.map(i => [i.stock, i.revision]), [[2, coupon.revision + 1], [0, book.revision + 1]]);
    for (const page of [after, await get(admin, staff)]) {
      assert.equal(page.redemptions.length, 4);
      assert.equal(page.redemptions.filter(r => r.status === "pending").length, 1);
    }
    for (const page of [await get(shop, token, old), await get(admin, staff, old)]) {
      assert.deepEqual(page.redemptions.map(r => r.id), [rows[2].id]);
    }
    assert.deepEqual((await get(wallet)).redemptions.map(r => r.id).sort(), [rows[0].id, rows[1].id, rows[3].id].sort());
    for (const lines of [[small], [large, book, small], [small, book, { ...large, voucherAmount: 50 }], [{ ...small, quantity: 1 }, book, large]]) {
      status(await pay({ ...order, lines }), 409);
    }
    const redeem = (id, action) => s.request(admin + "/redemptions/" + id + "/review",
      { token: staff, body: { action, note: "测试取消" } });
    status(await redeem(rows[0].id, "cancelled"), 404);
    ok(await redeem(rows[2].id, "cancelled"));
    assert.equal((await get()).points, ready.points - 10800);
    assert.equal((await get(wallet)).redemptions.length, 3);
    assert.equal((await get()).items[1].stock, 1);
  });
  await t.test("wallet and store race on shared revision, and a direct voucher buy is replay-safe", async () => {
    const live = (await get()).items[0];
    const one = line(live, 1, 10);
    const direct = intent([one]);
    const r = await pay(direct); ok(r);
    assert.equal(r.body.redemptions[0].status, "fulfilled");
    assert.deepEqual((await pay(direct)).body, r.body);
    const item = (await get()).items[0];
    const last = line(item, 1, 10);
    const walletRequest = { ...last, memberNo, bindingKey, mutationId: randomUUID() };
    const result = await s.whileLocked([() => pay(intent([last])),
      () => s.request(wallet + "/redeem", { token, body: walletRequest })]);
    assert.deepEqual(result.map(r => r.status).sort(), [200, 409]);
    assert.equal((await get(wallet)).redemptions.length, 5);
    assert.equal((await get()).items[0].stock, 0);
    assert.equal((await get()).points, ready.points - 12800);
  });
});
