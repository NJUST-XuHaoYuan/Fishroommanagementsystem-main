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
  const request = async (path, { token, body, method = body === undefined ? "GET" : "POST" } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (response.headers.get("content-type") === "image/jpeg") {
      return { status: response.status, image: Buffer.from(await response.arrayBuffer()) };
    }
    return { status: response.status, body: await response.json() };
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
        await client.query("UPDATE app_state SET data=$1::jsonb WHERE id='main'", [JSON.stringify(transform(current))]);
      }
      await client.query("COMMIT"); return await Promise.all(attempts);
    } finally { await client.query("ROLLBACK").catch(() => {}); await Promise.allSettled(attempts); client.release(); }
  };
  return { pool, request, tokens, submit, review, detail, giftRows, requestRow, data, mutate, whileLocked, memberIds, legacyMutationId,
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
    const tokenFor = async id => {
      const token = "mfs_" + randomBytes(32).toString("base64url");
      await s.pool.query("INSERT INTO mini_customer_sessions(token_hash, customer_id, expires_at) VALUES($1,$2,now()+interval '10 minutes')",
        [createHash("sha256").update(token).digest("hex"), s.memberIds[id]]);
      return token;
    };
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
    await t.test("one voucher product uses fixed artwork, prices in yuan, and the existing stock and points journal", async () => {
      const token = await tokenFor("automatic");
      const publish = await readFile(new URL("../scripts/publish-points-voucher.sql", import.meta.url), "utf8");
      const values = [10, 50, 88, 100, 200, 500, 1000];
      for (const value of values) {
        const art = await readFile(new URL("../public/assets/vouchers-v1/" + value + ".jpg", import.meta.url));
        assert.equal(art.readUInt16BE(0), 0xffd8);
      }
      await s.pool.query(publish);
      const details = async () => {
        const data = await shop(token);
        const vouchers = data.items.filter(i => i.voucherAmounts);
        assert.equal(vouchers.length, 1);
        return { item: vouchers[0], points: data.points, request: intent(data, data.items.indexOf(vouchers[0])) };
      };
      const { item, request } = await details();
      assert.equal(item.name, "抵扣券");
      assert.deepEqual(item.voucherAmounts, values);
      assert.equal(item.points, 1000);
      const update = { ...product, id: item.id, name: item.name, revision: item.revision, stock: 8, points: 1000,
        voucherAmounts: values, mutationId: randomUUID() };
      for (const patch of [{ voucherAmounts: [10, 10] }, { voucherAmounts: [10, 99] }, { voucherAmounts: [] },
        { variants: [{ name: "套装", points: update.points, stock: update.stock }] },
        { points: 1 }, { imageData: photo }, { id: undefined, revision: undefined }]) {
        status(await save({ ...update, ...patch }), 400);
      }
      status(await save({ ...update, voucherAmounts: undefined }), 409);
      const ordinary = (await shop(token)).items.findIndex(i => !i.voucherAmounts);
      assert.ok(ordinary >= 0);
      status(await redeem({ ...intent(await shop(token), ordinary), voucherAmount: 10 }, token), 409);
      for (const value of [0, 1, 1.5, "88", null, 999, 1001]) {
        status(await redeem({ ...request, voucherAmount: value }, token), 400);
      }
      status(await redeem(request, token), 409);
      status(await redeem({ ...request, voucherAmount: 88, points: 1 }, token), 400);
      status(await redeem({ ...request, voucherAmount: 88 }, token), 409);
      assert.equal((await details()).item.stock, item.stock);
      await s.pool.query(`INSERT INTO mini_customer_point_gifts
        (state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id)
        VALUES('main',$1,'automatic',200000,'测试兑换','fixture','fixture')`, [randomUUID()]);
      ok(await save(update));
      status(await redeem({ ...request, voucherAmount: 88 }, token), 409);
      const start = await details();
      status(await redeem({ ...start.request, voucherAmount: 10, quantity: 2 }, token), 400);
      status(await redeem({ ...start.request, voucherAmount: 10, variantName: "套装" }, token), 400);
      assert.equal((await details()).points, start.points);
      assert.equal((await details()).item.stock, start.item.stock);
      for (const amount of values) {
        const before = await details();
        const choice = { ...before.request, voucherAmount: amount };
        const one = await redeem(choice, token); ok(one);
        const r = one.body.redemption;
        assert.equal(r.voucherAmount, amount);
        assert.equal(r.points, amount * 100);
        assert.equal(r.itemName, "抵扣券 · " + amount + " 元");
        assert.equal(r.quantity, 1);
        assert.equal(r.variantName, undefined);
        assert.equal(one.body.points, before.points - amount * 100);
        assert.equal((await redeem(choice, token)).body.redemption.id, r.id);
        status(await redeem({ ...choice, voucherAmount: amount === 88 ? 10 : 88 }, token), 409);
        assert.equal((await details()).item.stock, before.item.stock - 1);
        assert.equal((await list(staff)).redemptions.find(entry => entry.id === r.id).voucherAmount, amount);
        if (amount === 88) {
          ok(await review(r.id, "fulfilled"));
          status(await review(r.id, "cancelled"), 409);
        } else {
          ok(await review(r.id, "cancelled")); ok(await review(r.id, "cancelled"));
          assert.equal((await details()).points, before.points);
          assert.equal((await details()).item.stock, before.item.stock);
        }
      }
      const end = await details();
      assert.equal(end.item.stock, start.item.stock - 1);
      assert.equal(end.points, start.points - 8800);
      ok(await save({ ...update, voucherAmounts: [500, 50], points: 5000, stock: 1, revision: end.item.revision, mutationId: randomUUID() }));
      await s.pool.query(publish);
      const edited = await details();
      assert.deepEqual(edited.item.voucherAmounts, [50, 500]);
      assert.equal(edited.item.stock, 1);
      assert.equal(edited.item.points, 5000);
      status(await redeem({ ...edited.request, voucherAmount: 88 }, token), 409);
      const history = (await shop(token)).redemptions.find(entry => entry.voucherAmount === 88);
      assert.equal(history.points, 8800);
      assert.equal(history.status, "fulfilled");
      ok(await save({ ...update, revision: edited.item.revision, enabled: false, mutationId: randomUUID() }));
      await s.pool.query(publish);
      assert.ok(!(await shop(token)).items.some(i => i.voucherAmounts));
      assert.equal((await list()).items.find(i => i.id === item.id).enabled, false);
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
