import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { MINI_AUTH_SCHEMA } from "./miniprogram-auth.mjs";
import { createMiniMemberships } from "./mini-membership.mjs";

import { calculateMembershipOrderPoints } from "./mini-membership-points.mjs";

// FISHROOM_TEST_REAL_POSTGRES=1 node --test server/mini-membership-relink-route.postgres.integration.test.mjs
// Uses only a disposable PostgreSQL container plus the actual local-server HTTP
// auth/router. No production data, no PG query stub, no existing database.
const run = promisify(execFile), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ok = result => assert.equal(result.status, 200, JSON.stringify(result.body));
const status = (result, expected) => assert.equal(result.status, expected, JSON.stringify(result.body));
const APP_ID = "wx0000000000000001";
const activeCases = ["main", "reject", "retry", "race", "race-decision", "occupied", "occupied-later", "stale", "deleted", "binding-changed", "member-gone", "aba", "revoked-submit", "revoked-review", "target-race-a", "target-race-b"];
const pendingCases = ["first", "create", "reject", "finance", "revoked", "parallel", "finance-sales"];
async function startFixture(t) {
  const tag = `fishroom-relink-qa-${randomUUID().slice(0, 12)}`, password = randomUUID();
  const applicationName = `${tag}-api`, uploadDir = await mkdtemp(join(tmpdir(), "fishroom-relink-qa-"));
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
    "-e", "POSTGRES_USER=qa", "-e", "POSTGRES_DB=fishroom_relink_qa", "-p", "127.0.0.1::5432", "postgres:16-alpine"]); created = true;
  const published = (await run("docker", ["port", tag, "5432/tcp"])).stdout.trim();
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const connection = new URL(`postgresql://qa:${password}@${published}/fishroom_relink_qa`);
  connection.searchParams.set("application_name", `${tag}-fixture`);
  pool = new pg.Pool({ connectionString: connection.href, max: 5, connectionTimeoutMillis: 2000 });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) { try { await pool.query("SELECT 1"); ready = true; break; } catch { await sleep(100); } }
  assert.equal(ready, true, "isolated PostgreSQL must start");
  const fixture = structuredClone(stockPricingFixture).state;
  const template = fixture.personnel[1], adminTemplate = fixture.personnel[0];
  fixture.personnel = [
    { ...adminTemplate, id: "admin", username: "admin" },
    { ...adminTemplate, id: "admin2", username: "admin2" },
    { ...adminTemplate, id: "revocable-admin", username: "revocable-admin" },
    ...["sales", "sales2", "revocable-sales", "revocable-link"].map(id => ({ ...template, id, username: id, name: id, permissions: { orders: { create: true, update: false, delete: false } } })),
    { ...template, id: "observer", username: "observer", permissions: {} },
    { ...template, id: "nonsales", username: "nonsales", permissions: { customers: { create: true, update: true, delete: true } } },
    { ...template, id: "finance-only", username: "finance-only", accessRole: "finance", permissions: { customers: { update: true } } },
    { ...template, id: "finance", username: "finance", accessRole: "finance", permissions: { orders: { create: true }, customers: { update: true }, finance: { create: true, update: true } } },
  ];
  const customerIds = [...activeCases.flatMap(id => [`old-${id}`, `new-${id}`]), ...pendingCases.map(id => `first-${id}`), "shared-target", "spare", "other-customer"];
  fixture.customers = customerIds.map(id => ({ id, name: `同名客户 ${id}`, phone: "13800000000", wechat: `wx-${id}`, secret: "PRIVATE_CUSTOMER_SECRET" }));
  const completed = (id, customerId, amount, extra = {}) => ({ id, orderNo: id, customerId, customerName: "客户", siteId: "nanjing", status: "completed", date: "2026-12-10", shippingFeeMode: "free", shippingFee: 0, items: [], payments: [{ id: `pay-${id}`, type: "receipt", amount, verificationStatus: "verified" }], ...extra });
  fixture.orders = [
    completed("old-automatic", "old-main", 100, { loyaltyCompletedAt: "2026-12-11T10:00:00Z" }),
    completed("new-automatic", "new-main", 50, { loyaltyCompletedAt: "2026-12-11T10:00:00Z" }),
    completed("old-legacy", "old-main", 90), completed("new-legacy", "new-main", 60),
    completed("hidden-order", "old-main", 10, { siteId: "jiangyin", orderNo: "PRIVATE_JIANGYIN_ORDER" }),
    completed("different-customer-order", "other-customer", 10),
  ];
  fixture.shipments = []; fixture.logs = []; fixture.stock = []; fixture.bioRecords = []; fixture.operationLogs = [];
  await pool.query("CREATE TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("INSERT INTO app_state(id,data) VALUES ('main',$1::jsonb)", [JSON.stringify(fixture)]);
  const memberships = createMiniMemberships({ pool, stateId: "main", appId: APP_ID, calculateOrderPoints: (order, shipments) => calculateMembershipOrderPoints(order, shipments, { paid: (order.payments ?? []).reduce((sum, p) => sum + Number(p.amount), 0), customerShippingFee: 0 }) });
  await memberships.ensureSchema(() => pool.query(MINI_AUTH_SCHEMA));
  // Start the API against the previous table shape, populated with both
  // approved accounts and pending applications.
  await pool.query("ALTER TABLE mini_memberships DROP COLUMN member_serial");
  const memberIds = {}, references = {};
  for (const key of [...activeCases.map(id => `active-${id}`), ...pendingCases.map(id => `pending-${id}`)]) {
    const miniId = randomUUID(), ref = randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase(); memberIds[key] = miniId; references[key] = ref;
    await pool.query("INSERT INTO mini_customers(id,app_id,identity_hash,consent_version) VALUES($1,$2,$3,'qa')", [miniId, APP_ID, `qa-${key}`]);
    const active = key.startsWith("active-"), customerId = active ? `old-${key.slice(7)}` : null;
    await pool.query("INSERT INTO mini_memberships(mini_customer_id,state_id,reference,name,consent_version,status,customer_id,reviewed_at,reviewed_by) VALUES($1,'main',$2,$3,'qa',$4,$5,$6,'fixture')", [miniId, ref, `测试会员 ${key}`, active ? "active" : "pending", customerId, active ? new Date() : null]);
  }
  await pool.query("INSERT INTO mini_customer_point_gifts(state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id) VALUES('main',$1,'old-main',7,'旧档案赠送','fixture','fixture'),('main',$2,'new-main',13,'新档案赠送','fixture','fixture'),('main',$3,'first-first',8,'首次绑定前赠送','fixture','fixture')", [randomUUID(), randomUUID(), randomUUID()]);
  await pool.query("INSERT INTO mini_order_point_awards(state_id,order_id,customer_id,points,granted_by) VALUES('main','old-legacy','old-main',11,'fixture'),('main','new-legacy','new-main',17,'fixture')");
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
    return { status: response.status, body: await response.json() };
  };
  const tokens = {};
  for (const person of fixture.personnel) {
    const result = await request("/api/auth/login", { body: { username: person.username, password: PRICING_TEST_PASSWORD } }); ok(result); tokens[person.username] = result.body.token;
  }
  const firstReview = (key, body, role = "sales") => request(`/api/customers/mini-memberships/${memberIds[key]}/review`, { token: tokens[role], body });
  const submit = (key, body, role = "sales") => request(`/api/customers/mini-memberships/${memberIds[key]}/relink-requests`, { token: tokens[role], body });
  const review = (id, body = { action: "approve", note: "已核对" }, role = "admin") => request(`/api/customers/mini-memberships/relink-requests/${id}/review`, { token: tokens[role], body });
  const active = (query = "", role = "sales") => request(`/api/customers/mini-memberships/active?${new URLSearchParams({query})}`, { token: tokens[role] });
  const memberRow = key => pool.query("SELECT * FROM mini_memberships WHERE mini_customer_id=$1", [memberIds[key]]).then(result => result.rows[0]);
  const requestRow = id => pool.query("SELECT * FROM mini_membership_relink_requests WHERE state_id='main' AND mutation_id=$1", [id]).then(result => result.rows[0]);
  const balance = key => memberships.customerMembership(memberIds[key]);
  const ledgers = async () => ({ gifts: (await pool.query("SELECT * FROM mini_customer_point_gifts ORDER BY mutation_id")).rows,
    awards: (await pool.query("SELECT * FROM mini_order_point_awards ORDER BY order_id")).rows, orders: (await data()).orders });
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
  return { pool, request, tokens, firstReview, submit, review, active, memberRow, requestRow, balance, ledgers, data, mutate, whileLocked, memberIds, references,
    get observedLockWaits() { return observedLockWaits; }, get output() { return output; }, container: tag };
}

const relink = (name, extra = {}) => ({ mutationId: randomUUID(), expectedCustomerId: `old-${name}`, targetCustomerId: `new-${name}`, reason: "核对后申请更换客户档案", ...extra });

test("membership binding and relink approval: real HTTP and isolated PostgreSQL", { skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000 }, async t => {
  const s = await startFixture(t), ledgerBefore = await s.ledgers();
  await t.test("upgrade and restart allocate stable member numbers without exposing private identities", async () => {
    const snapshot = async () => (await s.pool.query("SELECT mini_customer_id, member_serial, reference, customer_id, reviewed_at FROM mini_memberships ORDER BY mini_customer_id")).rows;
    const before = await snapshot();
    assert.equal(new Set(before.map(row => row.member_serial)).size, before.length);
    assert.ok(before.every(row => /^[1-9]\d{7}$/.test(row.member_serial)));
    assert.equal((await s.balance("pending-first")).memberNo, undefined);
    const again = createMiniMemberships({ pool: s.pool, stateId: "main", appId: APP_ID });
    await again.ensureSchema(() => s.pool.query(MINI_AUTH_SCHEMA));
    assert.deepEqual(await snapshot(), before);
    const info = await s.balance("active-main");
    assert.match(info.memberNo, /^MF\d{8}$/);
    assert.notEqual(info.memberNo, info.reference);
    for (const query of [info.memberNo.toLowerCase(), info.memberNo.slice(2)]) {
      const listing = await s.active(query); ok(listing);
      assert.equal(listing.body.members.length, 1);
      assert.equal(listing.body.members[0].customerId, "old-main");
      assert.equal(listing.body.members[0].memberNo, info.memberNo);
      const points = await s.request("/api/customers/mini-points?query=" + query, { token: s.tokens.nonsales }); ok(points);
      assert.equal(points.body.members.length, 1);
      assert.equal(points.body.members[0].memberNo, info.memberNo);
    }
    const points = await s.request("/api/customers/mini-points/old-main", { token: s.tokens.nonsales }); ok(points);
    assert.equal(points.body.member.memberNo, info.memberNo);
    for (const role of ["sales", "admin", "nonsales", "finance-only", "observer"]) {
      const owners = await s.request("/api/customers/service-owners", { token: s.tokens[role] }); ok(owners);
      if (role === "observer") assert.deepEqual(owners.body.memberNumbers, []);
      else assert.deepEqual(owners.body.memberNumbers.find(row => row.customerId === "old-main"),
        { customerId: "old-main", memberNo: info.memberNo });
      if (role === "nonsales" || role === "finance-only") assert.ok(!owners.body.bindings.some(row => row.canTakeOver));
    }
  });
  await t.test("sales can first-link without customers.update; staff and finance without orders.create cannot", async () => {
    const pendingPath = "/api/customers/mini-memberships";
    ok(await s.request(pendingPath, { token: s.tokens.sales }));
    for (const role of ["finance-only", "nonsales"]) {
      status(await s.request(pendingPath, { token: s.tokens[role] }), 403);
      status(await s.firstReview("pending-finance", { action: "link", customerId: "first-finance", accessRole: "admin" }, role), 403);
      status(await s.active("", role), 403);
    }
    status(await s.request(pendingPath), 401);
    const linked = await s.firstReview("pending-first", { action: "link", customerId: "first-first", reviewer: "forged" }); ok(linked);
    const member = await s.memberRow("pending-first");
    assert.equal(member.status, "active"); assert.equal(member.customer_id, "first-first"); assert.equal(member.reviewed_by, "sales");
    assert.equal((await s.balance("pending-first")).points, 8);
    status(await s.firstReview("pending-first", { action: "link", customerId: "spare" }), 409);
    status(await s.firstReview("pending-first", { action: "link", customerId: "spare" }, "admin"), 409);
    assert.equal((await s.memberRow("pending-first")).customer_id, "first-first");
  });
  await t.test("finance staff can link customers and request changes, but cannot perform administrative reviews", async () => {
    ok(await s.request("/api/customers/mini-memberships", { token: s.tokens.finance }));
    const key = "pending-finance-sales", customerId = "first-finance-sales";
    status(await s.firstReview(key, { action: "create" }, "finance"), 403);
    status(await s.firstReview(key, { action: "reject" }, "finance"), 403);
    ok(await s.firstReview(key, { action: "link", customerId }, "finance"));
    assert.equal((await s.memberRow(key)).reviewed_by, "finance");
    const found = await s.active(customerId, "finance"); ok(found);
    assert.ok(found.body.members.some(row => row.id === s.memberIds[key]));
    const change = relink("finance", { expectedCustomerId: customerId, targetCustomerId: "first-finance" });
    status(await s.submit(key, change, "finance-only"), 403);
    ok(await s.submit(key, change, "finance"));
    status(await s.review(change.mutationId, { action: "approve" }, "finance"), 403);
    assert.equal((await s.memberRow(key)).customer_id, customerId);
    ok(await s.review(change.mutationId));
    assert.equal((await s.memberRow(key)).customer_id, "first-finance");
  });
  await t.test("first-link create and reject remain admin-only", async () => {
    status(await s.firstReview("pending-create", { action: "create" }), 403);
    status(await s.firstReview("pending-reject", { action: "reject" }), 403);
    const created = await s.firstReview("pending-create", { action: "create" }, "admin"); ok(created);
    assert.equal((await s.memberRow("pending-create")).customer_id, created.body.customer.id);
    const { rows } = await s.pool.query("SELECT owner_id,source,order_id,order_count FROM customer_service_owners WHERE state_id='main' AND customer_id=$1", [created.body.customer.id]);
    assert.deepEqual(rows, [{ owner_id: "admin", source: "created", order_id: null, order_count: 0 }]);
    ok(await s.firstReview("pending-reject", { action: "reject" }, "admin"));
    assert.equal((await s.memberRow("pending-reject")).status, "rejected");
  });
  await t.test("two sales first-linking the same pending membership cannot overwrite the winner", async () => {
    const results = await s.whileLocked([
      () => s.firstReview("pending-parallel", { action: "link", customerId: "first-parallel" }),
      () => s.firstReview("pending-parallel", { action: "link", customerId: "spare" }, "sales2"),
    ]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const member = await s.memberRow("pending-parallel");
    assert.equal(member.customer_id, results[0].status === 200 ? "first-parallel" : "spare");
  });
  await t.test("active search supports member/reference/customer without private identity fields", async () => {
    for (const query of ["active-main", s.references["active-main"], "old-main", "wx-old-main"]) {
      const result = await s.active(query); ok(result);
      assert.ok(result.body.members.some(member => member.id === s.memberIds["active-main"]));
      assert.doesNotMatch(JSON.stringify(result.body), /identity_hash|openid|password|PRIVATE_CUSTOMER_SECRET/);
    }
    assert.deepEqual((await s.active("definitely-no-match")).body.members, []);
  });
  await t.test("sales detail is read-only and filters history by site without crossing customer identity", async () => {
    const path = "/api/customers/mini-memberships/customer-detail?customerId=old-main";
    const detail = await s.request(path, { token: s.tokens.sales }); ok(detail);
    assert.equal(detail.body.customer.memberNo, (await s.balance("active-main")).memberNo);
    assert.ok(detail.body.orders.some(order => order.id === "old-automatic"));
    assert.ok(!detail.body.orders.some(order => order.id === "hidden-order"));
    status(await s.request(path + "&targetOrderId=hidden-order", { token: s.tokens.sales }), 403);
    status(await s.request(path + "&targetOrderId=different-customer-order", { token: s.tokens.sales }), 404);
    const finance = await s.request(path, { token: s.tokens.finance }); ok(finance);
    assert.deepEqual(finance.body.orders, detail.body.orders);
    status(await s.request(path, { token: s.tokens["finance-only"] }), 403);
    status(await s.request(path, { token: s.tokens.nonsales }), 403);
    assert.doesNotMatch(JSON.stringify(detail.body), /PRIVATE_/);
  });
  await t.test("pending then rejected relink changes neither binding nor ledger; reason required", async () => {
    const body = relink("reject", { reason: "已核对身份\n仍需管理员确认" });
    for (const reason of ["", " ", "x".repeat(501)]) status(await s.submit("active-reject", { ...body, reason }), 400);
    const balance = await s.balance("active-reject");
    const submitted = await s.submit("active-reject", { ...body, requestedBy: "forged", status: "approved" }); ok(submitted);
    assert.equal(submitted.body.request.status, "pending"); assert.notEqual(submitted.body.request.requestedBy, "forged");
    assert.equal((await s.memberRow("active-reject")).customer_id, "old-reject"); assert.deepEqual(await s.balance("active-reject"), balance);
    const active = await s.active("old-reject"); assert.equal(active.body.members[0].pendingRequestId, body.mutationId);
    status(await s.review(body.mutationId, { action: "approve", accessRole: "admin" }, "sales"), 403);
    status(await s.review(body.mutationId, { action: "reject", note: "" }), 400);
    ok(await s.review(body.mutationId, { action: "reject", note: "客户对应不正确\n请重新核对" }));
    assert.equal((await s.requestRow(body.mutationId)).status, "rejected"); assert.equal((await s.memberRow("active-reject")).customer_id, "old-reject");
    assert.deepEqual(await s.balance("active-reject"), balance);
    assert.ok(!(await s.active("old-reject")).body.members[0].pendingRequestId);
    assert.deepEqual(await s.ledgers(), ledgerBefore);
  });
  await t.test("approval switches visible customer points without migrating gifts, awards or orders", async () => {
    assert.equal((await s.balance("active-main")).points, 118);
    const { memberNo } = await s.balance("active-main");
    const body = relink("main"); ok(await s.submit("active-main", body));
    assert.equal((await s.active(memberNo)).body.members[0].customerId, "old-main");
    assert.equal((await s.balance("active-main")).points, 118);
    const approved = await s.review(body.mutationId); ok(approved);
    assert.equal(approved.body.request.status, "approved"); assert.equal((await s.memberRow("active-main")).customer_id, "new-main");
    assert.equal((await s.balance("active-main")).points, 80);
    assert.equal((await s.balance("active-main")).memberNo, memberNo);
    assert.equal((await s.active(memberNo)).body.members[0].customerId, "new-main");
    const refreshed = await s.request("/api/customers/service-owners", { token: s.tokens.sales });
    assert.deepEqual(refreshed.body.memberNumbers.filter(row => row.memberNo === memberNo), [{ customerId: "new-main", memberNo }]);
    assert.deepEqual(await s.ledgers(), ledgerBefore);
    const retry = await s.review(body.mutationId); ok(retry); assert.equal(retry.body.idempotent, true);
    status(await s.review(body.mutationId, { action: "reject", note: "另一个决议" }), 409);
  });
  await t.test("submit retries are idempotent and changed payload, actor or concurrent pending request conflicts", async () => {
    const body = relink("retry"); ok(await s.submit("active-retry", body));
    const same = await s.submit("active-retry", body); ok(same); assert.equal(same.body.idempotent, true);
    status(await s.submit("active-retry", { ...body, targetCustomerId: "spare" }), 409);
    status(await s.submit("active-retry", { ...body, reason: "不同原因" }), 409);
    status(await s.submit("active-retry", body, "sales2"), 409);
    status(await s.submit("active-retry", relink("retry")), 409);
    assert.equal((await s.memberRow("active-retry")).customer_id, "old-retry");
  });
  await t.test("occupied target, stale origin and same-customer requests cannot change a binding", async () => {
    status(await s.submit("active-occupied", relink("occupied", { targetCustomerId: "old-reject" })), 409);
    status(await s.submit("active-stale", relink("stale", { expectedCustomerId: "spare" })), 409);
    status(await s.submit("active-stale", relink("stale", { targetCustomerId: "old-stale" })), 400);
    status(await s.submit("pending-finance", { ...relink("finance"), expectedCustomerId: "first-finance" }), 409);
    assert.equal((await s.memberRow("active-stale")).customer_id, "old-stale");
  });
  await t.test("target occupied or deleted after submission blocks approval but remains rejectable", async () => {
    const occupied = relink("occupied-later"); ok(await s.submit("active-occupied-later", occupied));
    ok(await s.firstReview("pending-finance", { action: "link", customerId: "new-occupied-later" }));
    status(await s.review(occupied.mutationId), 409);
    assert.equal((await s.memberRow("active-occupied-later")).customer_id, "old-occupied-later");
    ok(await s.review(occupied.mutationId, { action: "reject", note: "目标已占用" }));
    const deleted = relink("deleted"); ok(await s.submit("active-deleted", deleted));
    await s.mutate(state => ({ ...state, customers: state.customers.filter(customer => customer.id !== "new-deleted") }));
    status(await s.review(deleted.mutationId), 409);
    assert.equal((await s.requestRow(deleted.mutationId)).status, "pending");
    ok(await s.review(deleted.mutationId, { action: "reject", note: "目标已删除" }));
  });
  await t.test("source binding changes, ABA or member deregistration cannot approve a stale request", async () => {
    for (const name of ["binding-changed", "member-gone", "aba"]) {
      const body = relink(name); ok(await s.submit(`active-${name}`, body));
      if (name === "member-gone") await s.pool.query("DELETE FROM mini_customers WHERE id=$1", [s.memberIds[`active-${name}`]]);
      else if (name === "aba") {
        await s.pool.query("UPDATE mini_memberships SET customer_id='new-aba', reviewed_at=now() WHERE mini_customer_id=$1", [s.memberIds[`active-${name}`]]);
        await s.pool.query("UPDATE mini_memberships SET customer_id='old-aba', reviewed_at=now() WHERE mini_customer_id=$1", [s.memberIds[`active-${name}`]]);
      } else await s.pool.query("UPDATE mini_memberships SET customer_id='new-binding-changed', reviewed_at=now() WHERE mini_customer_id=$1", [s.memberIds[`active-${name}`]]);
      status(await s.review(body.mutationId), 409);
      assert.equal((await s.requestRow(body.mutationId)).status, "pending");
      ok(await s.review(body.mutationId, { action: "reject", note: "关联已失效" }));
      assert.equal((await s.requestRow(body.mutationId)).status, "rejected");
    }
  });
  await t.test("parallel approval is exactly once under actual PostgreSQL row lock contention", async () => {
    const body = relink("race"); ok(await s.submit("active-race", body));
    const results = await s.whileLocked([() => s.review(body.mutationId), () => s.review(body.mutationId)]);
    results.forEach(ok); assert.deepEqual(results.map(result => result.body.idempotent).sort(), [false, true]);
    assert.equal((await s.memberRow("active-race")).customer_id, "new-race");
    assert.equal((await s.pool.query("SELECT count(*)::int n FROM mini_membership_relink_requests WHERE mutation_id=$1 AND status='approved'", [body.mutationId])).rows[0].n, 1);
  });
  await t.test("approve versus reject and two members claiming one target cannot both win", async () => {
    const body = relink("race-decision"); ok(await s.submit("active-race-decision", body));
    const results = await s.whileLocked([() => s.review(body.mutationId), () => s.review(body.mutationId, { action: "reject", note: "不同审核结论" }, "admin2")]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const decided = await s.requestRow(body.mutationId);
    assert.equal((await s.memberRow("active-race-decision")).customer_id, decided.status === "approved" ? "new-race-decision" : "old-race-decision");
    const a = relink("target-race-a", { targetCustomerId: "shared-target" }), b = relink("target-race-b", { targetCustomerId: "shared-target" });
    ok(await s.submit("active-target-race-a", a)); ok(await s.submit("active-target-race-b", b));
    const targetRace = await s.whileLocked([() => s.review(a.mutationId), () => s.review(b.mutationId)]);
    assert.deepEqual(targetRace.map(result => result.status).sort(), [200, 409]);
    assert.equal((await s.pool.query("SELECT count(*)::int n FROM mini_memberships WHERE customer_id='shared-target'")).rows[0].n, 1);
  });
  await t.test("permission revocation during lock wait blocks first-link and relink submission", async () => {
    const change = id => state => ({ ...state, personnel: state.personnel.map(person => person.id === id ? { ...person, permissions: {} } : person) });
    const first = await s.whileLocked([() => s.firstReview("pending-revoked", { action: "link", customerId: "first-revoked" }, "revocable-link")], change("revocable-link"));
    status(first[0], 403); assert.equal((await s.memberRow("pending-revoked")).status, "pending");
    const body = relink("revoked-submit");
    const submit = await s.whileLocked([() => s.submit("active-revoked-submit", body, "revocable-sales")], change("revocable-sales"));
    status(submit[0], 403); assert.equal(await s.requestRow(body.mutationId), undefined);
  });
  await t.test("administrator revoked during approval wait cannot commit stale-authority relink", async () => {
    const body = relink("revoked-review"); ok(await s.submit("active-revoked-review", body));
    const results = await s.whileLocked([() => s.review(body.mutationId, { action: "approve", note: "已核对" }, "revocable-admin")], state => ({ ...state,
      personnel: state.personnel.map(person => person.id === "revocable-admin" ? { ...person, accessRole: "staff", permissions: {} } : person) }));
    status(results[0], 403); assert.equal((await s.memberRow("active-revoked-review")).customer_id, "old-revoked-review");
    assert.equal((await s.requestRow(body.mutationId)).status, "pending");
  });
  await t.test("disabled sales account cannot list, first-link or submit with an old token", async () => {
    await s.mutate(state => ({ ...state, personnel: state.personnel.map(person => person.id === "sales2" ? { ...person, accountEnabled: false } : person) }));
    for (const result of [await s.active("", "sales2"), await s.firstReview("pending-revoked", { action: "link", customerId: "first-revoked" }, "sales2"), await s.submit("active-stale", relink("stale"), "sales2")]) {
      assert.ok([401, 403].includes(result.status), JSON.stringify(result.body));
    }
    assert.equal((await s.memberRow("pending-revoked")).status, "pending");
    assert.equal((await s.memberRow("active-stale")).customer_id, "old-stale");
  });
  await t.test("admin audit queue and atomic final state preserve all preexisting ledgers", async () => {
    const path = "/api/customers/mini-memberships/relink-requests";
    for (const role of ["sales", "finance", "nonsales"]) status(await s.request(path, { token: s.tokens[role] }), 403);
    const queue = await s.request(path, { token: s.tokens.admin }); ok(queue);
    for (const statusName of ["pending", "approved", "rejected"]) assert.ok(queue.body.requests.some(request => request.status === statusName));
    assert.doesNotMatch(JSON.stringify(queue.body), /identity_hash|openid|password/);
    assert.deepEqual(await s.ledgers(), ledgerBefore);
    const orphans = await s.pool.query("SELECT r.mutation_id FROM mini_membership_relink_requests r JOIN mini_memberships m ON m.mini_customer_id=r.mini_customer_id WHERE r.status='approved' AND m.customer_id<>r.to_customer_id");
    assert.equal(orphans.rowCount, 0);
    assert.ok(s.observedLockWaits >= 11, "must observe real PostgreSQL contention, not merely Promise.all");
  });
  t.diagnostic(`Actual PostgreSQL lock waits: ${s.observedLockWaits}; disposable container: ${s.container}`);
});

