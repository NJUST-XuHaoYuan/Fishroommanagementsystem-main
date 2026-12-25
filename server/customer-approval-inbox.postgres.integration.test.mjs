import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { initializeCustomerService } from "./customer-service.mjs";
import { createMiniMemberships } from "./mini-membership.mjs";
import { MINI_AUTH_SCHEMA } from "./miniprogram-auth.mjs";
import { PRICING_TEST_PASSWORD, stockPricingFixture } from "./test-support/stock-pricing-fixture.mjs";

// FISHROOM_TEST_REAL_POSTGRES=1 node --test server/customer-approval-inbox.postgres.integration.test.mjs
// Use a dedicated, ephemeral, loopback-only database. Never read a configured database URL.
const run = promisify(execFile);
const appId = "wx00000000000000a1";
const points = "mini_point_approval", service = "customer_service_approval";
const notices = "/api/notifications", owners = "/api/customers/service-owners";
const pointURL = "/api/customers/mini-points/member";
const pointReview = id => `/api/customers/mini-point-requests/${id}/review`;
const transferReview = id => `${owners}/requests/${id}/review`;
const read = notices + "/read", detail = id => `${notices}/detail?id=${encodeURIComponent(id)}`;

async function seed(pool) {
  const fixture = structuredClone(stockPricingFixture).state;
  const [admin, editor] = fixture.personnel;
  const person = (id, name, fields = {}) => ({
    ...editor, permissions: { orders: { create: true }, customers: { update: true } }, id, username: id, name, ...fields,
  });
  fixture.personnel = [
    { ...admin, id: "first", username: "first", name: "首位管理员" },
    { ...admin, id: "second", username: "second", name: "第二管理员" },
    { ...admin, id: "disabled", username: "disabled", name: "停用管理员", accountEnabled: false },
    person("alice", "甲"), person("bob", "乙"), person("finance", "丙", { accessRole: "finance" }),
  ];
  fixture.orders = []; fixture.stock = []; fixture.shipments = []; fixture.notifications = [];
  fixture.customers = ["member", "legacy", "handoff"].map(id => ({ id, name: "客户" + id, source: "微信", phone: "PRIVATE_NUMBER" }));
  await pool.query("CREATE TABLE app_state(id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("INSERT INTO app_state(id,data) VALUES('main',$1::jsonb)", [JSON.stringify(fixture)]);
  await initializeCustomerService(pool, "main");
  await createMiniMemberships({ pool, stateId: "main", appId }).ensureSchema(() => pool.query(MINI_AUTH_SCHEMA));
  const miniId = randomUUID();
  await pool.query("INSERT INTO mini_customers(id,app_id,identity_hash,consent_version) VALUES($1,$2,'PRIVATE_HASH','qa')", [miniId, appId]);
  await pool.query(`INSERT INTO mini_memberships(mini_customer_id,state_id,reference,name,consent_version,status,customer_id,reviewed_at,reviewed_by)
    VALUES ($1,'main','INBOX00000000001','会员甲','qa','active','member',now(),'fixture')`, [miniId]);
  await pool.query(`INSERT INTO customer_service_owners(state_id,customer_id,owner_id,owner_name,source,order_id,order_count,tied)
    VALUES('main','member','alice','甲','created',null,0,false),('main','handoff','alice','甲','created',null,0,false),('main','legacy','alice','甲','created',null,0,false)`);
  const legacy = { points: randomUUID(), service: randomUUID(), rejected: randomUUID() };
  await pool.query(`INSERT INTO mini_customer_point_requests(state_id,mutation_id,customer_id,customer_name,mini_customer_id,member_name,
    points,reason,requested_by,requested_by_id,status,reviewed_at,review_note)
    VALUES('main',$1,'member','客户member',$3,'会员甲',9,'旧待办','甲','alice','pending',NULL,''),
    ('main',$2,'member','客户member',$3,'会员甲',9,'旧驳回','甲','alice','rejected',now(),'已处理')`, [legacy.points, legacy.rejected, miniId]);
  await pool.query(`INSERT INTO customer_service_requests(id,state_id,customer_id,customer_name,from_id,from_name,to_id,to_name,reason)
    VALUES($1,'main','legacy','客户legacy','alice','甲','bob','乙','旧客服转交')`, [legacy.service]);
  return legacy;
}

async function start(t) {
  const tag = "fishroom-inbox-qa-" + randomUUID(), password = randomUUID();
  const dir = await mkdtemp(join(tmpdir(), "fishroom-inbox-"));
  let created = false, pool, child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit"), timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    child.kill("SIGTERM"); await exited; clearTimeout(timer);
  }
  t.after(async () => {
    await stop(); await pool?.end();
    if (created) await run("docker", ["rm", "-f", tag]);
    await rm(dir, { recursive: true, force: true });
  });
  await run("docker", ["run", "--detach", "--rm", "--name", tag, "--tmpfs", "/var/lib/postgresql/data",
    "-e", "POSTGRES_PASSWORD=" + password, "-e", "POSTGRES_DB=fishroom_inbox_qa", "-p", "127.0.0.1::5432", "postgres:16-alpine"]);
  created = true;
  const address = (await run("docker", ["port", tag, "5432/tcp"])).stdout.trim();
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const connectionString = `postgresql://postgres:${password}@${address}/fishroom_inbox_qa`;
  pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 2000 });
  for (let i = 0; ; i++) {
    try { await pool.query("SELECT 1"); break; }
    catch (e) { if (i >= 80) throw e; await sleep(100); }
  }
  const legacy = await seed(pool);
  const tokens = new Map();
  let url;
  async function request(actor, path, body, expected = 200) {
    const headers = { "Content-Type": "application/json" };
    if (actor) headers.Authorization = "Bearer " + tokens.get(actor);
    const response = await fetch(url + path, { method: body ? "POST" : "GET", body: JSON.stringify(body),
      headers, signal: AbortSignal.timeout(10000) });
    const value = await response.json();
    if (Array.isArray(expected)) {
      assert.ok(expected.includes(response.status), [actor, path, value.error].join(" "));
      return response.status;
    }
    assert.equal(response.status, expected, [actor, path, value.error].join(" "));
    return value;
  }
  async function boot() {
    await stop();
    const socket = createServer();
    await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    url = "http://127.0.0.1:" + port;
    child = spawn(process.execPath, [fileURLToPath(new URL("./local-server.mjs", import.meta.url))], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: dir, NODE_ENV: "test", HOST: "127.0.0.1", PORT: String(port),
        DATABASE_URL: connectionString, AUTH_SESSION_SECRET: randomUUID(), UPLOAD_DIR: dir, WECHAT_MINIPROGRAM_APP_ID: appId,
        FISHROOM_DISABLE_BACKGROUND_TASKS: "true", TRANSCODE_VIDEO_UPLOADS: "false" }, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    for (let i = 0; !output.includes("Local Fishroom API/static server:"); i++) {
      assert.ok(i < 150 && child.exitCode === null, output); await sleep(50);
    }
    for (const username of ["first", "second", "alice", "bob", "finance"]) {
      tokens.set(username, (await request(null, "/api/auth/login", { username, password: PRICING_TEST_PASSWORD })).token);
    }
  }
  await boot();
  async function notice(actor, id, type, role = "approver", status = "pending") {
    const inbox = await request(actor, notices);
    const found = inbox.notifications.filter(n => n.approvalRequestId === id && n.type === type && n.notificationRole === role);
    assert.equal(found.length, 1, [actor, type, role, status].join(" "));
    assert.equal(found[0].status, status);
    const { notification } = await request(actor, detail(found[0].id));
    assert.equal(notification.approvalRequestId, id);
    assert.equal(notification.status, status);
    assert.equal(Boolean(notification.canApprove), status === "pending" && role === "approver");
    assert.doesNotMatch(JSON.stringify(notification), /PRIVATE_|mini_customer_id|miniCustomerId|takeover_link_key|takeoverLinkKey|password/);
    return notification;
  }
  const owner = async customerId => (await request("alice", owners + "?customerId=" + customerId)).bindings[0].ownerId;
  return { request, pool, legacy, boot, notice, owner };
}

test("customer approvals in station inbox via real HTTP and disposable PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const { request, pool, legacy, boot, notice, owner } = await start(t);
  await t.test("only outstanding historical requests are delivered, once per administrator across restarts", async () => {
    const first = await notice("first", legacy.points, points);
    assert.equal(first.customerApproval.kind, "points");
    assert.equal((await notice("second", legacy.service, service)).customerApproval.kind, "transfer");
    assert.ok(!(await request("first", notices)).notifications.some(n => n.approvalRequestId === legacy.rejected));
    await request("first", read, { id: first.id });
    await boot();
    assert.ok((await notice("first", legacy.points, points)).readAt);
    assert.ok(!(await notice("second", legacy.points, points)).readAt);
    assert.equal((await notice("first", legacy.service, service)).customerApproval.status, "pending");
  });
  await t.test("points require separate explicit approval; read state is per administrator and retries never duplicate", async () => {
    const id = randomUUID(), gift = { mutationId: id, points: 43, reason: "活动赠送" };
    const submit = await request("alice", pointURL, gift);
    assert.equal(submit.member.points, 0);
    assert.equal((await request("alice", pointURL, gift)).idempotent, true);
    const first = await notice("first", id, points), second = await notice("second", id, points);
    assert.notEqual(first.id, second.id);
    assert.equal(first.customerApproval.points, 43);
    assert.equal(first.customerApproval.reason, gift.reason);
    assert.equal(first.customerApproval.applicantName, "甲");
    assert.equal(first.customerApproval.memberName, "会员甲");
    assert.ok(!first.readAt);
    await request(null, notices, undefined, 401);
    for (const actor of ["alice", "bob", "finance"]) {
      assert.ok(!(await request(actor, notices)).notifications.some(n => n.approvalRequestId === id && n.notificationRole === "approver"));
      await request(actor, detail(first.id), undefined, 404);
      await request(actor, pointReview(id), { action: "approve", accessRole: "admin" }, 403);
    }
    await request("second", read, { id: first.id });
    assert.ok(!(await notice("first", id, points)).readAt);
    const unread = (await request("first", notices)).unreadCount;
    assert.equal((await request("first", read, { id: first.id })).unreadCount, unread - 1);
    assert.ok((await notice("first", id, points)).readAt);
    assert.ok(!(await notice("second", id, points)).readAt);
    assert.equal((await request("alice", pointURL)).member.points, 0);
    await request("first", pointReview(id), { action: "approve" });
    assert.ok((await request("first", pointReview(id), { action: "approve" })).idempotent);
    await request("second", pointReview(id), { action: "reject", note: "不能二次审核" }, 409);
    assert.equal((await request("alice", pointURL)).member.points, gift.points);
    for (const actor of ["first", "second"]) {
      const resolved = await notice(actor, id, points, "approver", "completed");
      assert.ok(resolved.readAt);
      assert.equal(resolved.customerApproval.status, "approved");
    }
    const receipt = await notice("alice", id, points, "requester", "completed");
    assert.ok(!receipt.readAt);
    assert.equal(receipt.customerApproval.status, "approved");
  });
  await t.test("admin applicants still must explicitly review and rejection must carry a reason", async () => {
    const id = randomUUID(), before = (await request("first", pointURL)).member.points;
    await request("first", pointURL, { mutationId: id, points: 7, reason: "自提申请" });
    const task = await notice("first", id, points);
    assert.equal((await request("first", pointURL)).member.points, before);
    await request("first", pointReview(id), { action: "reject" }, 400);
    await request("first", pointReview(id), { action: "reject", note: "金额需复核" });
    assert.equal((await request("first", pointURL)).member.points, before);
    const receipt = await notice("first", id, points, "requester", "completed");
    assert.equal(receipt.id, task.id);
    assert.ok(receipt.readAt);
    assert.equal(receipt.customerApproval.reviewNote, "金额需复核");
  });
  await t.test("outgoing owner's transfer can be approved once; other administrators lose their action", async () => {
    const body = { customerId: "handoff", toId: "bob", reason: "转交维护" };
    const { request: { id } } = await request("alice", owners + "/requests", body);
    await request("alice", owners + "/requests", body, 409);
    const first = await notice("first", id, service);
    const data = first.customerApproval;
    assert.equal(data.kind, "transfer");
    assert.equal(data.applicantName, "甲");
    assert.equal(data.fromName, "甲");
    assert.equal(data.toName, "乙");
    assert.equal(data.customerName, "客户handoff");
    await request("bob", detail(first.id), undefined, 404);
    await request("alice", transferReview(id), { action: "approve" }, 403);
    assert.equal(await owner("handoff"), "alice");
    await request("second", transferReview(id), { action: "approve" });
    await request("first", transferReview(id), { action: "approve" }, 409);
    assert.equal(await owner("handoff"), "bob");
    assert.ok((await notice("first", id, service, "approver", "completed")).readAt);
    assert.equal((await notice("alice", id, service, "requester", "completed")).customerApproval.status, "approved");
  });
  await t.test("takeover rejection is returned to the incoming applicant and leaves ownership intact", async () => {
    const { request: { id } } = await request("bob", owners + "/requests", {
      kind: "takeover", customerId: "member", expectedOwnerId: "alice", reason: "申请接手",
    });
    const data = (await notice("second", id, service)).customerApproval;
    assert.equal(data.kind, "takeover");
    assert.equal(data.applicantName, "乙");
    assert.equal(data.fromName, "甲");
    assert.equal(data.toName, "乙");
    assert.equal(await owner("member"), "alice");
    await request("first", transferReview(id), { action: "reject" }, 400);
    await request("first", transferReview(id), { action: "reject", note: "暂不转移" });
    assert.equal(await owner("member"), "alice");
    const receipt = await notice("bob", id, service, "requester", "completed");
    assert.equal(receipt.customerApproval.reviewNote, "暂不转移");
    assert.equal(receipt.customerApproval.status, "rejected");
    assert.ok(!(await request("alice", notices)).notifications.some(n => n.approvalRequestId === id && n.notificationRole === "requester"));
    const all = (await pool.query("SELECT data->'notifications' AS entries FROM app_state WHERE id='main'")).rows[0].entries;
    assert.ok(!all.some(n => n.recipientUsername === "disabled"));
  });
  await t.test("simultaneous admin approvals send only one result and add points once", async () => {
    const id = randomUUID(), before = (await request("alice", pointURL)).member.points;
    await request("alice", pointURL, { mutationId: id, points: 6, reason: "并行审核" });
    const results = await Promise.all(["first", "second"].map(actor =>
      request(actor, pointReview(id), { action: "approve" }, [200, 409])));
    assert.deepEqual(results.sort(), [200, 409]);
    assert.equal((await request("alice", pointURL)).member.points, before + 6);
    assert.equal((await notice("alice", id, points, "requester", "completed")).customerApproval.status, "approved");
    await boot();
    for (const actor of ["first", "second"]) {
      assert.ok((await notice(actor, id, points, "approver", "completed")).readAt);
    }
    assert.equal((await notice("alice", id, points, "requester", "completed")).customerApproval.status, "approved");
  });
  await t.test("new administrators receive open requests while demoted reviewers lose even old detail links", async () => {
    const previousTask = await notice("second", legacy.points, points);
    const { rows: [row] } = await pool.query("SELECT data->'personnel' AS people FROM app_state WHERE id='main'");
    const people = row.people.map(person => person.id === "second" ? { ...person, accessRole: "staff", visibleSiteIds: ["nanjing"] }
      : person.id === "finance" ? { ...person, accessRole: "admin" } : person);
    await pool.query("UPDATE app_state SET data=jsonb_set(data,'{personnel}',$1) WHERE id='main'", [JSON.stringify(people)]);
    await boot();
    const demoted = await request("second", notices);
    assert.ok(!demoted.notifications.some(n => n.type === points || n.type === service));
    assert.equal(demoted.unreadCount, 0);
    await request("second", detail(previousTask.id), undefined, 404);
    await request("second", pointReview(legacy.points), { action: "approve" }, 403);
    assert.ok((await notice("finance", legacy.points, points)).canApprove);
    assert.ok((await notice("finance", legacy.service, service)).canApprove);
    assert.ok(!(await request("finance", notices)).notifications.some(n => n.approvalRequestId === legacy.rejected));
  });
});
