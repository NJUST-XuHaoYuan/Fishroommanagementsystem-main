import assert from "node:assert/strict";
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

// FISHROOM_TEST_REAL_POSTGRES=1 node --test server/customer-service-route.postgres.integration.test.mjs
// The real HTTP server and auth stack only see this disposable local PostgreSQL database.
const run = promisify(execFile);
const path = "/api/customers/service-owners";
const status = (response, expected) => assert.equal(response.status, expected, JSON.stringify(response.body));
function ok(response) {
  status(response, 200);
  assert.equal(response.body.ok, true);
  return response.body;
}

function fixtureState() {
  const fixture = structuredClone(stockPricingFixture).state;
  const [admin, staff] = fixture.personnel;
  const salesperson = (id, name, extra = {}) => ({ ...staff, id, username: id, name, permissions: { orders: { create: true } }, ...extra });
  fixture.personnel = [
    { ...admin, id: "admin", username: "admin", name: "管理员" },
    salesperson("alice", "甲"),
    salesperson("bob", "乙"),
    salesperson("disabled", "已停用", { accountEnabled: false }),
    salesperson("resigned", "已离职", { employmentStatus: "resigned" }),
    salesperson("viewer", "非销售", { permissions: { customers: { update: true } } }),
    salesperson("finance", "财务", { accessRole: "finance" }),
  ];
  fixture.customers = ["majority", "tie", "none", "cancel-only", "reject", "concurrent"].map(id => ({
    id, name: "同名客户", phone: "PRIVATE_PHONE", notes: "PRIVATE_NOTES",
  }));
  function order(customerId, owner, day, siteId = "nanjing", status = "completed") {
    const date = `2026-11-${String(day).padStart(2, "0")}`, id = `order-${customerId}-${day}`;
    return { id, orderNo: id, siteId, customerId, status, date, createdAt: `${date}T09:00:00+08:00`,
      contactPersonnelId: owner, contactPerson: owner === "alice" ? "甲" : "乙", items: [], payments: [] };
  }
  fixture.orders = [
    // Alice wins overall even though Bob has the newest order and leads in Nanjing.
    order("majority", "bob", 3), order("majority", "alice", 1, "jiangyin"), order("majority", "alice", 2, "jiangyin"),
    // Input order is intentionally misleading. Excluding the cancellation leaves Bob's newer order.
    order("tie", "bob", 2, "jiangyin"), order("tie", "alice", 1), order("tie", "alice", 3, "nanjing", "cancelled"),
    order("cancel-only", "bob", 4, "nanjing", "cancelled"),
    order("none", "resigned", 1), order("none", "disabled", 2),
    order("reject", "alice", 5), order("concurrent", "alice", 6),
  ];
  fixture.stock = fixture.stock.filter(row => ["follower", "manual-equal", "manual-different"].includes(row.id));
  fixture.shipments = []; fixture.logs = []; fixture.operationLogs = [];
  return fixture;
}

async function startFixture(t) {
  const tag = `fishroom-owner-qa-${randomUUID().slice(0, 12)}`, password = randomUUID();
  const uploadDir = await mkdtemp(join(tmpdir(), "fishroom-owner-qa-"));
  let created = false, pool, child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit"), timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    child.kill("SIGTERM");
    await exited;
    clearTimeout(timer);
  }
  t.after(async () => {
    await stop();
    await pool?.end();
    if (created) await run("docker", ["rm", "-f", tag]);
    await rm(uploadDir, { recursive: true, force: true });
  });
  await run("docker", ["run", "--detach", "--rm", "--name", tag, "--tmpfs", "/var/lib/postgresql/data",
    "-e", `POSTGRES_PASSWORD=${password}`, "-e", "POSTGRES_USER=qa", "-e", "POSTGRES_DB=fishroom_owner_qa",
    "-p", "127.0.0.1::5432", "postgres:16-alpine"]);
  created = true;
  const published = (await run("docker", ["port", tag, "5432/tcp"])).stdout.trim();
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const connection = new URL(`postgresql://qa:${password}@${published}/fishroom_owner_qa`);
  pool = new pg.Pool({ connectionString: connection.href, connectionTimeoutMillis: 2000 });
  for (let n = 0; ; n++) {
    try { await pool.query("SELECT 1"); break; }
    catch (err) { if (n >= 60) throw err; await sleep(100); }
  }
  const fixture = fixtureState();
  await pool.query("CREATE TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("INSERT INTO app_state(id,data) VALUES ('main',$1::jsonb)", [JSON.stringify(fixture)]);
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const tokens = new Map();
  async function request(endpoint, actor, body) {
    const headers = {};
    if (actor) {
      assert.ok(tokens.has(actor), "missing fixture login");
      headers.Authorization = `Bearer ${tokens.get(actor)}`;
    }
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
      method: body ? "POST" : "GET", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, body: await response.json() };
  }
  async function start() {
    let output = "";
    child = spawn(process.execPath, [fileURLToPath(new URL("./local-server.mjs", import.meta.url))], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "test", HOST: "127.0.0.1", PORT: String(port),
        DATABASE_URL: connection.href, AUTH_SESSION_SECRET: "isolated-customer-owner-secret-long-enough", UPLOAD_DIR: uploadDir,
        FISHROOM_DISABLE_BACKGROUND_TASKS: "true", TRANSCODE_VIDEO_UPLOADS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    for (let n = 0; n < 100 && !output.includes("Local Fishroom API/static server:"); n++) {
      assert.equal(child.exitCode, null, output);
      await sleep(50);
    }
    assert.match(output, /Local Fishroom API\/static server:/);
    for (const actor of ["admin", "alice", "bob", "viewer"]) {
      const login = await request("/api/auth/login", null, { username: actor, password: PRICING_TEST_PASSWORD });
      status(login, 200);
      tokens.set(actor, login.body.token);
    }
  }
  await start();
  return {
    restart: async () => { await stop(); await start(); },
    originals: fixture,
    setEnabled: async (id, enabled) => {
      const result = await pool.query("SELECT data->'personnel' AS people FROM app_state WHERE id='main'");
      const people = result.rows[0].people.map(person => person.id === id ? { ...person, accountEnabled: enabled } : person);
      await pool.query("UPDATE app_state SET data=jsonb_set(data, '{personnel}', $1::jsonb) WHERE id='main'", [JSON.stringify(people)]);
    },
    patch: (actor, patch, basePatch) => request("/api/state/patch", actor, { patch, basePatch }),
    appState: async () => (await pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data,
    owners: async () => (await pool.query("SELECT * FROM customer_service_owners WHERE state_id='main' ORDER BY customer_id")).rows,
    requests: async id => (await pool.query("SELECT * FROM customer_service_requests WHERE state_id='main' AND customer_id=$1 ORDER BY created_at", [id])).rows,
    list: actor => request(path, actor),
    create: (actor, customerId, stockItemId, date) => request("/api/orders/create", actor, {
      siteId: "nanjing", date, plannedShipDate: date, contactPersonnelId: actor, customerId,
      source: customerId ? "私域线上" : "平台下单", platformOrderNo: customerId ? "" : "PLATFORM-123",
      orderFormSchemaVersion: 4, shippingFeeMode: "collect", items: [{ stockItemId, price: 150 }],
    }),
    link: (orderId, customerId) => request("/api/orders/new-customer/customer", "admin", {
      orderId, customerId, expectedCustomerId: "", expectedApprovalVersion: 0,
    }),
    apply: (actor, customerId, toId, reason = "交接老客户") => request(`${path}/requests`, actor, { customerId, toId, reason }),
    review: (actor, id, action = "approve", note = "核对无误") => request(`${path}/requests/${id}/review`, actor, { action, note }),
  };
}

test("customer service ownership, authenticated HTTP and isolated PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const s = await startFixture(t);
  const binding = async (id, actor = "admin") => ok(await s.list(actor)).bindings.find(row => row.customerId === id);
  await t.test("startup assigns across sites by order count, then recency, never by customer name", async () => {
    const rows = await s.owners();
    assert.deepEqual(rows.map(row => [row.customer_id, row.owner_id, row.source]), [
      ["concurrent", "alice", "history"], ["majority", "alice", "history"], ["reject", "alice", "history"], ["tie", "bob", "history"],
    ]);
    const majority = rows.find(row => row.customer_id === "majority");
    assert.equal(majority.order_count, 2);
    assert.equal(majority.tied, false);
    assert.equal(rows.find(row => row.customer_id === "tie").tied, true);
    const alice = ok(await s.list("alice"));
    assert.equal(alice.canReview, false);
    assert.equal(ok(await s.list("admin")).canReview, true);
    assert.equal(alice.bindings.find(row => row.customerId === "majority").canApply, true);
    assert.equal((await binding("majority", "bob")).canApply, false);
    assert.equal((await binding("majority")).canApply, false);
    assert.equal((await binding("tie")).ownerName, "乙");
    assert.doesNotMatch(JSON.stringify(alice), /PRIVATE_PHONE|PRIVATE_NOTES|order-majority-|order-tie-/);
    const candidates = alice.candidates.map(entry => entry.id);
    assert.ok(candidates.includes("bob") && candidates.includes("admin"));
    for (const id of ["viewer", "finance", "resigned", "disabled"]) assert.ok(!candidates.includes(id));
  });
  await t.test("guest, non-owner and administrator cannot impersonate a customer owner", async () => {
    status(await s.list(null), 401);
    status(await s.apply(null, "majority", "bob"), 401);
    status(await s.apply("admin", "majority", "bob"), 403);
    status(await s.apply("bob", "majority", "admin"), 403);
    for (const target of ["alice", "disabled", "resigned", "finance", "viewer", "missing"]) {
      const result = await s.apply("alice", "majority", target);
      assert.ok([400, 403, 409].includes(result.status), JSON.stringify(result));
    }
    status(await s.apply("alice", "majority", "bob", "  "), 400);
    assert.deepEqual(await s.requests("majority"), []);
  });
  await t.test("only administrator approval commits a pending transfer and disallows another review", async () => {
    const { request } = ok(await s.apply("alice", "majority", "bob"));
    assert.equal(request.status, "pending");
    assert.equal(request.fromId, "alice");
    assert.equal(request.toId, "bob");
    assert.equal(request.reason, "交接老客户");
    status(await s.apply("alice", "majority", "admin"), 409);
    status(await s.review(null, request.id), 401);
    status(await s.review("alice", request.id), 403);
    status(await s.review("bob", request.id), 403);
    assert.equal((await binding("majority")).ownerId, "alice");
    assert.equal(ok(await s.list("admin")).requests.find(row => row.id === request.id).status, "pending");
    for (const viewer of ["viewer", "bob"]) assert.deepEqual(ok(await s.list(viewer)).requests, []);
    assert.equal(ok(await s.list("alice")).requests[0].id, request.id);
    const accepted = ok(await s.review("admin", request.id)).request;
    assert.equal(accepted.status, "approved");
    assert.ok(accepted.reviewedAt && accepted.reviewedBy);
    assert.equal(accepted.note, "核对无误");
    status(await s.review("admin", request.id), 409);
    status(await s.review("admin", request.id, "reject"), 409);
    assert.equal((await binding("majority")).ownerId, "bob");
    assert.equal((await binding("majority", "bob")).canApply, true);
    assert.equal((await binding("majority", "alice")).canApply, false);
    status(await s.apply("alice", "majority", "admin"), 403);
    assert.deepEqual((await s.requests("majority")).map(row => [row.from_id, row.to_id, row.status]), [["alice", "bob", "approved"]]);
  });
  await t.test("reject requires a note, retains the owner and allows a fresh request", async () => {
    const { request } = ok(await s.apply("alice", "reject", "admin"));
    status(await s.review("admin", request.id, "reject", "  "), 400);
    assert.equal((await s.requests("reject"))[0].status, "pending");
    const rejected = ok(await s.review("admin", request.id, "reject", "继续跟进")).request;
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.note, "继续跟进");
    assert.equal((await binding("reject", "alice")).canApply, true);
    const next = ok(await s.apply("alice", "reject", "bob")).request;
    assert.notEqual(next.id, request.id);
    assert.equal((await binding("reject")).ownerId, "alice");
  });
  await t.test("concurrent duplicate requests and concurrent approvals have exactly one winner", async () => {
    const attempts = await Promise.all([s.apply("alice", "concurrent", "bob"), s.apply("alice", "concurrent", "bob")]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
    const request = ok(attempts.find(r => r.status === 200)).request;
    const reviews = await Promise.all([s.review("admin", request.id), s.review("admin", request.id)]);
    assert.deepEqual(reviews.map(r => r.status).sort(), [200, 409]);
    assert.deepEqual((await s.requests("concurrent")).map(row => row.status), ["approved"]);
    assert.equal((await binding("concurrent")).ownerId, "bob");
  });
  await t.test("restarting preserves transfers, history and pending applications without editing orders or customer records", async () => {
    const before = await s.owners();
    assert.equal(before.find(row => row.customer_id === "majority").source, "transfer");
    await s.restart();
    assert.deepEqual(await s.owners(), before);
    assert.equal((await binding("majority")).ownerId, "bob");
    assert.deepEqual((await s.requests("reject")).map(row => row.status), ["rejected", "pending"]);
    const after = await s.appState();
    assert.deepEqual(after.orders, s.originals.orders);
    assert.deepEqual(after.customers, s.originals.customers);
  });
  await t.test("inactive recipient blocks approval, and ordinary customer edits cannot bypass the workflow", async () => {
    const [{ id }] = (await s.requests("reject")).filter(row => row.status === "pending");
    await s.setEnabled("bob", false);
    status(await s.review("admin", id), 409);
    assert.equal((await binding("reject")).ownerId, "alice");
    assert.equal((await s.requests("reject"))[1].status, "pending");
    ok(await s.review("admin", id, "reject", "接收人已停用"));
    await s.setEnabled("bob", true);
    const { customers } = await s.appState();
    ok(await s.patch("viewer", { customers: customers.map(row => row.id === "reject"
      ? { ...row, name: "修改后的同名客户", ownerId: "bob", serviceOwnerId: "bob" } : row) }, { customers }));
    assert.equal((await binding("reject")).ownerId, "alice");
    status(await s.apply("bob", "reject", "admin"), 403);
  });
  await t.test("first new order binds once, subsequent orders by another salesperson do not displace the owner", async () => {
    const first = ok(await s.create("alice", "none", "follower", "2026-11-10")).order;
    const initial = (await s.owners()).find(row => row.customer_id === "none");
    assert.equal(initial.owner_id, "alice");
    assert.equal(initial.order_id, first.id);
    assert.equal(initial.source, "first_order");
    const second = ok(await s.create("bob", "none", "manual-equal", "2026-11-11")).order;
    assert.equal(second.contactPersonnelId, "bob");
    assert.deepEqual((await s.owners()).find(row => row.customer_id === "none"), initial);
    assert.equal((await binding("none")).ownerId, "alice");
  });
  await t.test("linking a platform order binds the effective salesperson, not the administrator linking the archive", async () => {
    const order = ok(await s.create("alice", "", "manual-different", "2026-11-12")).order;
    assert.equal(order.customerId, "");
    assert.ok(!(await s.owners()).some(row => !row.customer_id || row.customer_id === "cancel-only"));
    const linked = ok(await s.link(order.id, "cancel-only")).order;
    assert.equal(linked.customerId, "cancel-only");
    const after = await s.owners();
    const owner = after.find(row => row.customer_id === "cancel-only");
    assert.equal(owner.owner_id, "alice");
    assert.equal(owner.source, "first_order");
    assert.equal(owner.order_id, order.id);
    await s.restart();
    assert.deepEqual(await s.owners(), after);
    assert.equal((await binding("cancel-only")).ownerId, "alice");
    assert.equal((await binding("none")).ownerId, "alice");
    assert.equal((await binding("majority")).ownerId, "bob");
  });
});
