import assert from "node:assert/strict";
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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
const appId = "wx00000000000000a1";
const membershipPath = "/api/customers/mini-memberships";
const personalWechatPath = "/api/personnel/service-wechat";
const contactAdminPath = path + "/contacts";
const serviceContactPath = "/api/mini/service-contact";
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
    salesperson("finance-only", "无建单权限的财务", { accessRole: "finance", permissions: {} }),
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

async function startFixture(t, fixture = fixtureState(), boundCustomerIds = fixture.customers.map(row => row.id)) {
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
    if (response.ok && ([personalWechatPath, contactAdminPath, serviceContactPath].includes(endpoint) || endpoint.includes("include=account"))) {
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    }
    return { status: response.status, body: await response.json() };
  }
  async function start() {
    let output = "";
    child = spawn(process.execPath, [fileURLToPath(new URL("./local-server.mjs", import.meta.url))], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "test", HOST: "127.0.0.1", PORT: String(port),
        DATABASE_URL: connection.href, AUTH_SESSION_SECRET: "isolated-customer-owner-secret-long-enough", UPLOAD_DIR: uploadDir,
        WECHAT_MINIPROGRAM_APP_ID: appId, FISHROOM_DISABLE_BACKGROUND_TASKS: "true", TRANSCODE_VIDEO_UPLOADS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    for (let n = 0; n < 100 && !output.includes("Local Fishroom API/static server:"); n++) {
      assert.equal(child.exitCode, null, output);
      await sleep(50);
    }
    assert.match(output, /Local Fishroom API\/static server:/);
    for (const actor of ["admin", "alice", "bob", "viewer", "finance", "finance-only"]) {
      const login = await request("/api/auth/login", null, { username: actor, password: PRICING_TEST_PASSWORD });
      status(login, 200);
      tokens.set(actor, login.body.token);
    }
  }
  // A pending application has no customer_id, even if its nickname matches the archive.
  async function addMembership(customerId, { application = appId, stateId = "main" } = {}) {
    const id = randomUUID(), reference = randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
    await pool.query("INSERT INTO mini_customers(id,app_id,identity_hash,consent_version) VALUES($1,$2,$3,'qa')",
      [id, application, `qa-${id}`]);
    await pool.query(`INSERT INTO mini_memberships
      (mini_customer_id,state_id,reference,name,consent_version,status,customer_id,reviewed_at,reviewed_by)
      VALUES ($1,$2,$3,'同名客户','qa',$4,$5,$6,$7)`,
    [id, stateId, reference, customerId ? "active" : "pending", customerId, customerId ? new Date() : null, customerId ? "fixture" : null]);
    return id;
  }
  await start();
  for (const id of boundCustomerIds) await addMembership(id);
  return {
    restart: async () => { await stop(); await start(); },
    restartWithLegacyRequests: async () => {
      // Recreate the pre-takeover constraints with real pending and reviewed
      // requests still present in this disposable PostgreSQL fixture.
      await stop();
      await pool.query(`ALTER TABLE customer_service_requests
        DROP CONSTRAINT customer_service_requests_owner_ref,
        DROP CONSTRAINT customer_service_requests_origin,
        DROP COLUMN assigned_customer_id,
        DROP COLUMN takeover_link_key,
        ADD FOREIGN KEY (state_id, customer_id) REFERENCES customer_service_owners(state_id, customer_id)`);
      await start();
    },
    originals: fixture,
    addMembership,
    miniSession: async id => {
      const token = `mfs_${randomBytes(32).toString("base64url")}`;
      await pool.query("INSERT INTO mini_customer_sessions(token_hash,customer_id,expires_at) VALUES ($1,$2,now() + interval '1 hour')",
        [createHash("sha256").update(token).digest("hex"), id]);
      tokens.set(id, token);
      return id;
    },
    lookup: (customerId, actor = "alice") => request(`${path}?customerId=${encodeURIComponent(customerId)}`, actor),
    detail: async (orderId, actor = "alice") => ok(await request(`/api/orders/new-customer/detail?orderId=${encodeURIComponent(orderId)}`, actor)),
    updatePerson: async (id, fields) => {
      const result = await pool.query("SELECT data->'personnel' AS people FROM app_state WHERE id='main'");
      const people = result.rows[0].people.map(person => person.id === id ? { ...person, ...fields } : person);
      await pool.query("UPDATE app_state SET data=jsonb_set(data, '{personnel}', $1::jsonb) WHERE id='main'", [JSON.stringify(people)]);
    },
    patch: (actor, patch, basePatch) => request("/api/state/patch", actor, { patch, basePatch }),
    appState: async () => (await pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data,
    owners: async () => (await pool.query("SELECT * FROM customer_service_owners WHERE state_id='main' ORDER BY customer_id")).rows,
    requests: async id => (await pool.query("SELECT * FROM customer_service_requests WHERE state_id='main' AND customer_id=$1 ORDER BY created_at", [id])).rows,
    list: actor => request(path, actor),
    request,
    create: (actor, customerId, stockItemId, date, extra = {}) => request("/api/orders/create", actor, {
      siteId: "nanjing", date, plannedShipDate: date, contactPersonnelId: actor, customerId,
      source: customerId ? "私域线上" : "平台下单", platformOrderNo: customerId ? "" : "PLATFORM-123",
      orderFormSchemaVersion: 4, shippingFeeMode: "collect", items: [{ stockItemId, price: 150 }], ...extra,
    }),
    link: (orderId, customerId) => request("/api/orders/new-customer/customer", "admin", {
      orderId, customerId, expectedCustomerId: "", expectedApprovalVersion: 0,
    }),
    apply: (actor, customerId, toId, reason = "交接老客户") => request(`${path}/requests`, actor, { customerId, toId, reason }),
    review: (actor, id, action = "approve", note = "核对无误") => request(`${path}/requests/${id}/review`, actor, { action, note }),
  };
}

async function expectMembershipRequired(s, actor, customerId, stockItemId, extra = {}) {
  const before = await s.appState(), owners = await s.owners();
  const result = await s.create(actor, customerId, stockItemId, "2026-11-12", extra);
  status(result, 409);
  assert.equal(result.body.code, "ORDER_MINI_MEMBERSHIP_REQUIRED");
  assert.deepEqual(await s.appState(), before);
  assert.deepEqual(await s.owners(), owners);
}

test("personal service WeChat and the current Mini Program customer's approved service owner", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const s = await startFixture(t, fixtureState(), []);
  const member = await s.miniSession(await s.addMembership("majority"));
  const peer = await s.miniSession(await s.addMembership("tie"));
  const expectId = async (endpoint, actor, serviceWechatId, body) =>
    assert.deepEqual(ok(await s.request(endpoint, actor, body)), { ok: true, serviceWechatId });
  const save = (actor, serviceWechatId) =>
    expectId(personalWechatPath, actor, serviceWechatId.trim(), { serviceWechatId });
  const contact = async (actor, serviceWechatId, serviceName) =>
    assert.deepEqual(ok(await s.request(serviceContactPath, actor)), { ok: true, serviceWechatId, serviceName });

  await t.test("only the authenticated staff account can set or read its own number, independent of sales permissions", async () => {
    for (const actor of [null, member]) {
      status(await s.request(personalWechatPath, actor), 401);
      status(await s.request(personalWechatPath, actor, { serviceWechatId: "other" }), 401);
    }
    await expectId(personalWechatPath, "alice", "");
    await contact(member, "", "甲");
    for (const actor of ["admin", "viewer", "finance-only", "bob"]) await save(actor, actor + "_wx");
    await save("alice", "  Alice.1_x-Y  ");
    await save("finance", "a".repeat(64));
    for (const body of [
      {}, { serviceWechatId: "overwrite", personnelId: "alice" },
      { serviceWechatId: "overwrite", serviceName: "冒名" }, { serviceWechatId: "overwrite", serviceNickname: "冒名" },
      ...[null, 123, ["abc"], "bad id", "bad/id", "a".repeat(65)].map(serviceWechatId => ({ serviceWechatId })),
    ]) status(await s.request(personalWechatPath, "admin", body), 400);
    status(await s.request(personalWechatPath + "?personnelId=alice", "admin"), 400);
    status(await s.request(personalWechatPath + "?personnelId=alice", "admin", { serviceWechatId: "other" }), 400);
    await s.restart();
    await expectId(personalWechatPath, "admin", "admin_wx");
    await expectId(personalWechatPath, "alice", "Alice.1_x-Y");
  });

  await t.test("only the current active membership and owner contact are exposed, never another customer's contact", async () => {
    for (const actor of [null, "admin", await s.miniSession(await s.addMembership("reject", { application: "wx0000000000000002" }))]) {
      status(await s.request(serviceContactPath, actor), 401);
    }
    status(await s.request(serviceContactPath + "?customerId=tie", member), 400);
    await contact(await s.miniSession(await s.addMembership(null)), "", "");
    await contact(await s.miniSession(await s.addMembership("majority", { stateId: "elsewhere" })), "", "");
    await contact(await s.miniSession(await s.addMembership("none")), "", "");
    await contact(member, "Alice.1_x-Y", "甲");
    await contact(peer, "bob_wx", "乙");
    await s.updatePerson("alice", { accountEnabled: false });
    await contact(member, "", "");
    await s.updatePerson("alice", { accountEnabled: true, employmentStatus: "resigned" });
    await contact(member, "", "");
    await contact(peer, "bob_wx", "乙");
    await s.updatePerson("alice", { employmentStatus: "active" });
    await contact(member, "Alice.1_x-Y", "甲");
  });

  await t.test("the live staff name follows personnel edits independently of the published WeChat ID", async () => {
    await s.updatePerson("alice", { name: "" });
    await contact(member, "Alice.1_x-Y", ""); // Never substitute the login or stored assignment name.
    await s.updatePerson("alice", { name: "小海" });
    await contact(member, "Alice.1_x-Y", "小海");
    await save("alice", "");
    await contact(member, "", "小海");
    await s.updatePerson("alice", { name: "海星" });
    await contact(member, "", "海星");
    await save("alice", "new_alice");
    await contact(member, "new_alice", "海星");
    await contact(peer, "bob_wx", "乙");
  });

  await t.test("admin edits only published service contacts, checks target eligibility and prevents stale writes", async () => {
    const payload = { personnelId: "alice", expectedServiceWechatId: "new_alice", serviceWechatId: "support_1" };
    for (const [actor, code] of [[null, 401], [member, 401], ["viewer", 403], ["alice", 403], ["finance", 403]]) {
      status(await s.request(contactAdminPath, actor), code);
      status(await s.request(contactAdminPath, actor, payload), code);
    }
    for (const personnelId of ["disabled", "resigned", "viewer", "missing"]) {
      status(await s.request(contactAdminPath, "admin", { ...payload, personnelId }), 409);
    }
    for (const data of [{ ...payload, extra: true }, { ...payload, serviceWechatId: "not valid!" },
        { ...payload, expectedServiceWechatId: undefined }]) {
      status(await s.request(contactAdminPath, "admin", data), 400);
    }
    const staff = await s.appState();
    await s.updatePerson("alice", { wechat: "internal_only" });
    const directory = async () => ok(await s.request(contactAdminPath, "admin")).contacts;
    const contacts = await directory();
    assert.ok(contacts.every(row => !["disabled", "resigned", "viewer"].includes(row.personnelId)));
    assert.deepEqual(contacts.find(row => row.personnelId === "alice"), {
      personnelId: "alice", name: "海星", serviceWechatId: "new_alice",
    });
    assert.deepEqual(ok(await s.request(contactAdminPath, "admin", payload)),
      { ok: true, personnelId: "alice", serviceWechatId: "support_1" });
    await expectId(personalWechatPath, "alice", "support_1");
    await contact(member, "support_1", "海星");
    await contact(peer, "bob_wx", "乙");
    status(await s.request(personalWechatPath, "alice", { serviceWechatId: "old", expectedServiceWechatId: "new_alice" }), 409);
    await save("alice", "updated");
    status(await s.request(contactAdminPath, "admin", payload), 409);
    await contact(member, "updated", "海星");
    ok(await s.request(contactAdminPath, "admin", { ...payload, serviceWechatId: "", expectedServiceWechatId: "updated" }));
    await contact(member, "", "海星");
    assert.ok(!JSON.stringify(await directory()).includes("internal_only"));
    const saves = await Promise.all(["first", "second"].map(serviceWechatId => s.request(contactAdminPath, "admin",
      { ...payload, serviceWechatId, expectedServiceWechatId: "" })));
    assert.deepEqual(saves.map(row => row.status).sort(), [200, 409]);
    await contact(member, saves.find(row => row.status === 200).body.serviceWechatId, "海星");
    await save("alice", "new_alice");
    await s.updatePerson("alice", { wechat: staff.personnel.find(row => row.id === "alice").wechat ?? "" });
  });

  await t.test("handoff and membership relink change the contact only after approval, without a new login", async () => {
    const { request } = ok(await s.apply("alice", "majority", "bob"));
    await contact(member, "new_alice", "海星");
    ok(await s.review("admin", request.id));
    await contact(member, "bob_wx", "乙");
    const mutationId = randomUUID();
    ok(await s.request(`${membershipPath}/${member}/relink-requests`, "alice", {
      mutationId, expectedCustomerId: "majority", targetCustomerId: "concurrent", reason: "核对会员归属",
    }));
    await contact(member, "bob_wx", "乙");
    ok(await s.request(`${membershipPath}/relink-requests/${mutationId}/review`, "admin", { action: "approve" }));
    await contact(member, "new_alice", "海星");
    await contact(peer, "bob_wx", "乙");
    ok(await s.request("/api/mini/logout", member, {}));
    status(await s.request(serviceContactPath, member), 401);
  });
});

test("single-customer account summary limits fields by permission and only shows approved balances", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const fixture = fixtureState();
  fixture.personnel.find(row => row.id === "bob").permissions = {};
  const s = await startFixture(t, fixture, ["majority", "none"]);
  const lookup = (customerId, actor) => s.request(path + "?customerId=" + customerId + "&include=account", actor);
  const summary = async (id, actor = "admin") => {
    const { accountSummary, ...rest } = ok(await lookup(id, actor));
    assert.deepEqual(rest, ok(await s.lookup(id, actor)));
    return accountSummary;
  };
  const storedPath = "/api/customers/stored-value/requests";
  const open = async (customerId, amountFen) => ok(await s.request(storedPath, "viewer", {
    mutationId: randomUUID(), customerId, amountFen, expectedVersion: 0, kind: "open", reason: "PRIVATE_VALUE_REASON",
  })).request.id;
  const approve = async id => ok(await s.request(storedPath + "/" + id + "/review", "admin", { action: "approve" }));
  const disabled = { enabled: false, balanceFen: null };

  status(await lookup("majority", null), 401);
  status(await lookup("not-found", "admin"), 409);
  for (const params of ["include=account", "customerId=tie&customerId=none&include=account", "customerId=tie&include=account&include=account"]) {
    status(await s.request(path + "?" + params, "admin"), 400);
  }
  const mutationId = randomUUID();
  const { member } = ok(await s.request("/api/customers/mini-points/majority", "viewer", {
    mutationId, points: 63, reason: "PRIVATE_POINTS_REASON",
  }));
  assert.match(member.memberNo, /^MF\d{8}$/);
  const pending = await open("majority", 12345);
  const vouchers = { count: 0, total: 0 };
  const identity = { customerId: "majority", memberNo: member.memberNo, vouchers };
  assert.deepEqual(await summary("majority"), { ...identity, points: 0, storedValue: disabled });
  await approve(pending);
  ok(await s.request("/api/customers/mini-point-requests/" + mutationId + "/review", "admin", { action: "approve" }));
  const storedValue = { enabled: true, balanceFen: 12345 };
  const before = await s.appState();
  for (const actor of ["admin", "viewer"]) {
    assert.deepEqual(await summary("majority", actor), { ...identity, points: 63, storedValue });
  }
  assert.deepEqual(await summary("majority", "alice"), identity);
  assert.deepEqual(await summary("majority", "finance"), { ...identity, storedValue });
  assert.deepEqual(await summary("majority", "finance-only"), { customerId: "majority", storedValue });
  assert.deepEqual(await summary("majority", "bob"), { customerId: "majority" });
  assert.deepEqual(await s.appState(), before);

  // Stored value is independent of a current-app membership. Closed and
  // enabled-but-empty accounts have different meanings even at zero balance.
  await s.addMembership("tie", { application: "wx00000000000000b2" });
  await approve(await open("tie", 0));
  const unbound = { customerId: "tie", memberNo: null, points: null, vouchers };
  assert.deepEqual(await summary("tie"), { ...unbound, storedValue: { enabled: true, balanceFen: 0 } });
  const close = ok(await s.request(storedPath, "viewer", {
    mutationId: randomUUID(), customerId: "tie", kind: "close", amountFen: 0, expectedVersion: 1, reason: "测试取消",
  }));
  await approve(close.request.id);
  assert.deepEqual(await summary("tie"), { ...unbound, storedValue: disabled });
  const other = await summary("none");
  assert.match(other.memberNo, /^MF\d{8}$/);
  assert.notEqual(other.memberNo, member.memberNo);
  assert.deepEqual(other, { customerId: "none", memberNo: other.memberNo, points: 0, storedValue: disabled, vouchers });
});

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
    assert.ok(candidates.includes("finance"));
    for (const id of ["viewer", "finance-only", "resigned", "disabled"]) assert.ok(!candidates.includes(id));
  });
  await t.test("single-customer lookup returns only the selected binding and caller ownership", async () => {
    for (const actor of ["alice", "bob", "admin"]) {
      assert.deepEqual(ok(await s.lookup("majority", actor)), {
        ok: true, miniProgramBound: true, bindings: [{ customerId: "majority", ownerId: "alice", ownerName: "甲", isMine: actor === "alice" }],
      });
    }
    assert.deepEqual(ok(await s.lookup("none")), { ok: true, miniProgramBound: true, bindings: [] });
    status(await s.lookup("missing"), 409);
    status(await s.lookup("majority", null), 401);
  });
  await t.test("guest, non-owner and administrator cannot impersonate a customer owner", async () => {
    status(await s.list(null), 401);
    status(await s.apply(null, "majority", "bob"), 401);
    status(await s.apply("admin", "majority", "bob"), 403);
    status(await s.apply("bob", "majority", "admin"), 403);
    for (const target of ["alice", "disabled", "resigned", "finance-only", "viewer", "missing"]) {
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
    assert.deepEqual([request.kind, request.applicantId, request.applicantName], ["transfer", "alice", "甲"]);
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
    await s.updatePerson("bob", { accountEnabled: false });
    status(await s.review("admin", id), 409);
    assert.equal((await binding("reject")).ownerId, "alice");
    assert.equal((await s.requests("reject"))[1].status, "pending");
    ok(await s.review("admin", id, "reject", "接收人已停用"));
    await s.updatePerson("bob", { accountEnabled: true });
    const { customers } = await s.appState();
    ok(await s.patch("viewer", { customers: customers.map(row => row.id === "reject"
      ? { ...row, name: "修改后的同名客户", ownerId: "bob", serviceOwnerId: "bob" } : row) }, { customers }));
    assert.equal((await binding("reject")).ownerId, "alice");
    status(await s.apply("bob", "reject", "admin"), 403);
  });
  await t.test("legacy handoff approvals and audit history survive the takeover schema upgrade", async () => {
    const { request } = ok(await s.apply("bob", "tie", "alice"));
    const before = ok(await s.list("admin")).requests;
    await s.restartWithLegacyRequests();
    assert.deepEqual(ok(await s.list("admin")).requests, before);
    const pending = ok(await s.list("bob")).requests.find(row => row.id === request.id);
    assert.deepEqual([pending.kind, pending.applicantId, pending.applicantName], ["transfer", "bob", "乙"]);
    assert.equal(ok(await s.list("alice")).requests.some(row => row.id === request.id), false);
    assert.equal((await binding("tie")).ownerId, "bob");
    status(await s.review("alice", request.id), 403);
    assert.equal(ok(await s.review("admin", request.id)).request.status, "approved");
    assert.equal((await binding("tie")).ownerId, "alice");
    assert.deepEqual((await s.appState()).orders, s.originals.orders);
  });
  await t.test("first order binds the authenticated seller directly and neither another salesperson nor admin can create by proxy", async () => {
    const attemptedDelegation = {
      contactPersonnelId: "admin", contactPerson: "管理员", expectedServiceOwnerId: "",
      ownerAssignment: { status: "accepted", toPersonnelId: "admin" },
    };
    const unbound = await s.appState();
    status(await s.create("alice", "none", "follower", "2026-11-10", attemptedDelegation), 409);
    assert.ok(!(await s.owners()).some(row => row.customer_id === "none"));
    assert.deepEqual(await s.appState(), unbound);
    const first = ok(await s.create("alice", "none", "follower", "2026-11-10", { expectedServiceOwnerId: "" })).order;
    assert.equal(first.contactPersonnelId, "alice");
    assert.equal(first.contactPerson, "甲");
    assert.notEqual(first.ownerAssignment?.status, "pending");
    const initial = (await s.owners()).find(row => row.customer_id === "none");
    assert.equal(initial.owner_id, "alice");
    assert.equal(initial.order_id, first.id);
    assert.equal(initial.source, "first_order");
    const before = await s.appState();
    status(await s.create("alice", "none", "manual-equal", "2026-11-11", {
      ...attemptedDelegation, expectedServiceOwnerId: "alice",
    }), 409);
    for (const actor of ["bob", "admin"]) {
      status(await s.create(actor, "none", "manual-equal", "2026-11-11", {
        contactPersonnelId: "alice", contactPerson: "甲", expectedServiceOwnerId: "alice",
      }), 403);
    }
    assert.deepEqual(await s.appState(), before);
    const second = ok(await s.create("alice", "none", "manual-equal", "2026-11-11")).order;
    assert.equal(second.contactPersonnelId, "alice");
    assert.equal(second.contactPerson, "甲");
    assert.notEqual(second.ownerAssignment?.status, "pending");
    assert.equal((await s.appState()).orders.find(row => row.id === second.id).contactPersonnelId, "alice");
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

test("salespeople can request an assigned or unassigned member for themselves only through administrator review", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const state = linkedOrderFixture();
  state.customers.push({ id: "relink-target", name: "同名客户" });
  const s = await startFixture(t, state, ["majority", "reject", "none", "cancel-only"]);
  const takeover = (actor, customerId, expectedOwnerId, extra = {}) => s.request(`${path}/requests`, actor, {
    kind: "takeover", customerId, expectedOwnerId, reason: "客户指定由我继续跟进", ...extra,
  });
  const binding = async (id, actor = "bob") => ok(await s.list(actor)).bindings.find(row => row.customerId === id);
  const ownerId = async id => (await s.owners()).find(row => row.customer_id === id)?.owner_id;

  await t.test("eligibility is server-side, scoped to the current app, archive, active membership and seller", async () => {
    assert.equal(ok(await s.list("bob")).actorId, "bob");
    assert.equal((await binding("reject")).canTakeOver, true);
    assert.equal((await binding("reject", "alice")).canTakeOver, false);
    assert.equal((await binding("reject", "viewer")).canTakeOver, false);
    assert.equal((await binding("reject", "admin")).canTakeOver, true);
    status(await takeover(null, "reject", "alice"), 401);
    status(await takeover("viewer", "reject", "alice"), 403);
    status(await takeover("alice", "reject", "alice"), 409);
    status(await takeover("bob", "reject", "admin"), 409);
    status(await takeover("bob", "reject", "alice", { reason: "  " }), 400);
    for (const toId of ["admin", "bob"]) status(await takeover("bob", "reject", "alice", { toId }), 400);
    assert.deepEqual(await s.requests("reject"), []);
    await s.addMembership("tie", { application: "wx00000000000000a2" });
    await s.addMembership("tie", { stateId: "other" });
    await s.addMembership(null);
    assert.equal((await binding("tie", "alice")).canTakeOver, false);
    status(await takeover("alice", "tie", "bob", { miniProgramBound: true }), 409);
    assert.deepEqual(await s.requests("tie"), []);
  });

  await t.test("finance with sales access can take over and hand off a customer only after administrator approval", async () => {
    assert.equal((await binding("reject", "finance")).canTakeOver, true);
    assert.equal((await binding("reject", "finance-only")).canTakeOver, false);
    status(await takeover("finance-only", "reject", "alice"), 403);
    const { request } = ok(await takeover("finance", "reject", "alice"));
    status(await s.review("finance", request.id), 403);
    assert.equal(await ownerId("reject"), "alice");
    ok(await s.review("admin", request.id));
    assert.equal(await ownerId("reject"), "finance");
    const transfer = ok(await s.apply("finance", "reject", "alice")).request;
    ok(await s.review("admin", transfer.id));
    assert.equal(await ownerId("reject"), "alice");
  });

  await t.test("the authenticated applicant is the sole recipient; pending and rejected requests confer no order rights", async () => {
    const { request } = ok(await takeover("bob", "reject", "alice"));
    assert.equal(request.kind, "takeover");
    assert.equal(request.status, "pending");
    assert.deepEqual([request.fromId, request.fromName, request.toId, request.toName], ["alice", "甲", "bob", "乙"]);
    assert.deepEqual([request.applicantId, request.applicantName], ["bob", "乙"]);
    for (const actor of ["bob", "alice", "admin"]) {
      const data = ok(await s.list(actor));
      assert.equal(data.requests.find(row => row.id === request.id).applicantId, "bob");
      const row = data.bindings.find(row => row.customerId === "reject");
      assert.equal(row.pending, true);
      assert.equal(row.canTakeOver, false);
      assert.equal(row.canApply, false);
    }
    assert.deepEqual(ok(await s.list("viewer")).requests, []);
    for (const actor of ["alice", "bob"]) status(await s.review(actor, request.id), 403);
    status(await takeover("admin", "reject", "alice"), 409);
    status(await s.apply("alice", "reject", "bob"), 409);
    assert.equal(await ownerId("reject"), "alice");
    status(await s.create("bob", "reject", "during", "2026-11-11"), 403);
    ok(await s.create("alice", "reject", "during", "2026-11-11"));
    status(await s.review("admin", request.id, "reject", "  "), 400);
    ok(await s.review("admin", request.id, "reject", "暂不变更"));
    assert.equal(await ownerId("reject"), "alice");
    assert.equal((await binding("reject")).canTakeOver, true);
    assert.equal(ok(await s.list("bob")).requests.find(row => row.id === request.id).note, "暂不变更");
    status(await s.create("bob", "reject", "after", "2026-11-12"), 403);
  });

  await t.test("approval rechecks the recipient, preserves every previous order and authorizes only future orders", async () => {
    const { request } = ok(await takeover("bob", "reject", "alice"));
    await s.updatePerson("bob", { accountEnabled: false });
    status(await s.review("admin", request.id), 409);
    assert.equal(await ownerId("reject"), "alice");
    await s.updatePerson("bob", { accountEnabled: true });
    await s.restart();
    const before = await s.appState();
    const approved = ok(await s.review("admin", request.id)).request;
    assert.equal(approved.status, "approved");
    assert.equal(approved.applicantId, "bob");
    assert.equal(await ownerId("reject"), "bob");
    assert.equal(ok(await s.list("bob")).requests.find(row => row.id === request.id).status, "approved");
    assert.equal(ok(await s.lookup("reject", "bob")).miniProgramBound, true);
    const after = await s.appState();
    const unrelated = state => ({ ...state, notifications: state.notifications.filter(n => n.approvalRequestId !== request.id) });
    assert.deepEqual(unrelated(after), unrelated(before));
    const notices = after.notifications.filter(n => n.approvalRequestId === request.id);
    assert.ok(notices.some(n => n.recipientUsername === "bob" && n.notificationRole === "requester"));
    assert.ok(notices.every(n => n.type === "customer_service_approval" && n.status === "completed" && n.resolution === "approved"));
    status(await s.review("admin", request.id), 409);
    status(await s.create("alice", "reject", "after", "2026-11-12"), 403);
    const created = ok(await s.create("bob", "reject", "after", "2026-11-12", { expectedServiceOwnerId: "bob" })).order;
    assert.equal(created.contactPersonnelId, "bob");
  });

  await t.test("removal, replacement or relinking of the member invalidates the earlier application", async () => {
    const member = await s.addMembership("concurrent");
    const { request } = ok(await takeover("bob", "concurrent", "alice"));
    assert.equal(JSON.stringify(ok(await s.list("admin"))).includes(member), false);
    const relink = async (expectedCustomerId, targetCustomerId) => {
      const mutationId = randomUUID();
      ok(await s.request(`${membershipPath}/${member}/relink-requests`, "alice", {
        mutationId, expectedCustomerId, targetCustomerId, reason: "核对后更正档案",
      }));
      ok(await s.request(`${membershipPath}/relink-requests/${mutationId}/review`, "admin", { action: "approve" }));
    };
    await relink("concurrent", "relink-target");
    status(await s.review("admin", request.id), 409);
    await relink("relink-target", "concurrent");
    status(await s.review("admin", request.id), 409);
    await relink("concurrent", "relink-target");
    await s.addMembership("concurrent");
    status(await s.review("admin", request.id), 409);
    assert.equal(await ownerId("concurrent"), "alice");
    ok(await s.review("admin", request.id, "reject", "会员已变更"));
  });

  await t.test("simultaneous handoff and takeover attempts share one pending slot", async () => {
    const requests = await Promise.all([s.apply("alice", "majority", "bob"),
      takeover("bob", "majority", "alice"), takeover("bob", "majority", "alice")]);
    assert.deepEqual(requests.map(r => r.status).sort(), [200, 409, 409]);
    assert.equal((await s.requests("majority")).length, 1);
    assert.equal(await ownerId("majority"), "alice");
  });

  await t.test("a pending request for an unassigned member creates no ownership; approval assigns them exactly once", async () => {
    const row = await binding("none");
    assert.equal(row.source, "unassigned");
    assert.equal(row.ownerId, "");
    assert.equal(row.canTakeOver, true);
    const { request } = ok(await takeover("bob", "none", ""));
    assert.equal(await ownerId("none"), undefined);
    assert.deepEqual(ok(await s.lookup("none")).bindings, []);
    status(await takeover("alice", "none", ""), 409);
    const reviews = await Promise.all([s.review("admin", request.id), s.review("admin", request.id)]);
    assert.deepEqual(reviews.map(r => r.status).sort(), [200, 409]);
    assert.equal(await ownerId("none"), "bob");
    assert.equal((await binding("none")).isMine, true);
  });

  await t.test("a first order assigning an unassigned member invalidates an earlier request", async () => {
    const { request } = ok(await takeover("bob", "cancel-only", ""));
    ok(await s.create("alice", "cancel-only", "late", "2026-11-13", { expectedServiceOwnerId: "" }));
    status(await s.review("admin", request.id), 409);
    assert.equal(await ownerId("cancel-only"), "alice");
    ok(await s.review("admin", request.id, "reject", "首单已分配客服"));
  });
});

test("new customer archives bind their creator before the first order, authenticated HTTP and isolated PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const state = fixtureState();
  state.personnel.find(row => row.id === "alice").permissions.customers = { create: true, delete: true };
  state.personnel.find(row => row.id === "bob").permissions.customers = { delete: true };
  state.personnel.find(row => row.id === "viewer").permissions.customers = { create: true };
  const s = await startFixture(t, state);
  const addCustomer = async (actor, id, extra = {}) => {
    const { customers } = await s.appState();
    const customer = { id, name: "同名客户", wechat: `wx-${id}`, ...extra };
    ok(await s.patch(actor, { customers: [...customers, customer] }, { customers }));
  };
  const removeCustomers = async (actor, ...ids) => {
    const { customers } = await s.appState();
    return s.patch(actor, { customers: customers.filter(row => !ids.includes(row.id)) }, { customers });
  };
  const binding = async (id, actor) => ok(await s.list(actor)).bindings.find(row => row.customerId === id);
  const assertCreated = async (id, actor) => {
    const saved = await binding(id, actor);
    assert.equal(saved?.ownerId, actor);
    assert.equal(saved.source, "created");
    assert.equal(saved.isMine, true);
    assert.equal(saved.canApply, true);
    const row = (await s.owners()).find(item => item.customer_id === id);
    assert.equal(row.owner_id, actor);
    assert.equal(row.order_count, 0);
    assert.equal(row.order_id, null);
  };

  await t.test("ordinary customer patches use the authenticated creator, ignoring forged fields and identical names", async () => {
    const before = await s.owners();
    await addCustomer("alice", "new-a", { createdBy: "bob", ownerId: "bob", serviceOwnerId: "admin" });
    await addCustomer("viewer", "new-b", { createdBy: "admin", ownerId: "alice", serviceOwnerId: "alice" });
    await assertCreated("new-a", "alice");
    await assertCreated("new-b", "viewer");
    assert.deepEqual((await s.owners()).filter(row => !row.customer_id.startsWith("new-")), before);
    assert.deepEqual((await s.appState()).orders, state.orders);
    assert.equal((await binding("new-a", "bob")).canApply, false);
    status(await s.apply("bob", "new-a", "admin"), 403);
    await s.restart();
    await assertCreated("new-a", "alice");
    await assertCreated("new-b", "viewer");
    const beforeOrders = await s.appState();
    for (const actor of ["bob", "admin"]) {
      status(await s.create(actor, "new-a", "follower", "2026-11-11"), 403);
    }
    assert.deepEqual(await s.appState(), beforeOrders);
    assert.equal(ok(await s.lookup("new-a")).miniProgramBound, false);
    await expectMembershipRequired(s, "alice", "new-a", "follower", { expectedServiceOwnerId: "alice" });
    await s.addMembership("new-a");
    assert.equal(ok(await s.lookup("new-a")).miniProgramBound, true);
    const first = ok(await s.create("alice", "new-a", "follower", "2026-11-11", { expectedServiceOwnerId: "alice" })).order;
    assert.equal(first.contactPersonnelId, "alice");
    assert.notEqual(first.ownerAssignment?.status, "pending");
    const eligibility = await s.detail(first.id);
    assert.equal(eligibility.miniProgramBound, true);
    assert.equal(eligibility.hasPriorOrder, false);
    assert.equal(eligibility.canRequest, true);
    assert.equal((await binding("new-a", "alice")).source, "created");
    await assertCreated("new-b", "viewer");
  });

  await t.test("customer creation requires customers.create on both endpoints and the dedicated route binds the actual caller", async () => {
    const customer = { id: "new-direct", name: "同名客户", wechat: "wx-direct", createdBy: "bob", ownerId: "bob" };
    const before = await s.appState();
    const owners = await s.owners();
    status(await s.request("/api/customers/create", "bob", { customer }), 403);
    status(await s.patch("bob", { customers: [...before.customers, customer] }, { customers: before.customers }), 403);
    assert.deepEqual(await s.appState(), before);
    assert.deepEqual(await s.owners(), owners);
    const response = ok(await s.request("/api/customers/create", "alice", { customer }));
    assert.equal(response.customer.id, customer.id);
    await assertCreated(customer.id, "alice");
    assert.deepEqual((await s.appState()).orders, before.orders);
  });

  await t.test("a creator without order permission can hand the customer over before the first sale without gaining order privileges", async () => {
    await addCustomer("viewer", "new-viewer");
    await assertCreated("new-viewer", "viewer");
    const denied = await s.create("viewer", "new-viewer", "manual-equal", "2026-11-12");
    status(denied, 400);
    assert.match(denied.body.error, /没有订单模块的操作权限/);
    const { request } = ok(await s.apply("viewer", "new-viewer", "bob"));
    assert.equal(request.fromId, "viewer");
    assert.equal(request.status, "pending");
    status(await s.create("bob", "new-viewer", "manual-equal", "2026-11-12"), 403);
    ok(await s.review("admin", request.id));
    assert.equal((await s.appState()).orders.some(row => row.customerId === "new-viewer"), false);
    const recipient = await binding("new-viewer", "bob");
    assert.equal(recipient.source, "transfer");
    assert.equal(recipient.ownerId, "bob");
    assert.equal(ok(await s.lookup("new-viewer", "bob")).miniProgramBound, false);
    await expectMembershipRequired(s, "bob", "new-viewer", "manual-equal", { expectedServiceOwnerId: "bob" });
    await s.addMembership("new-viewer");
    assert.equal(ok(await s.lookup("new-viewer", "bob")).miniProgramBound, true);
    const first = ok(await s.create("bob", "new-viewer", "manual-equal", "2026-11-12", { expectedServiceOwnerId: "bob" })).order;
    assert.equal(first.contactPersonnelId, "bob");
    assert.notEqual(first.ownerAssignment?.status, "pending");
    assert.equal((await binding("new-viewer", "bob")).source, "transfer");
  });

  await t.test("only the creator or admin may delete an unused archive, and transfer history protects the complete transaction", async () => {
    await addCustomer("alice", "mistake");
    await addCustomer("alice", "handover");
    const before = await s.appState();
    const owners = await s.owners();
    status(await removeCustomers("bob", "mistake"), 409);
    const { request } = ok(await s.apply("alice", "handover", "bob"));
    const submitted = await s.appState();
    const alerts = submitted.notifications.filter(n => n.approvalRequestId === request.id);
    assert.ok(alerts.some(n => n.recipientUsername === "admin" && n.status === "pending" && n.type === "customer_service_approval"));
    assert.deepEqual(submitted.notifications.filter(n => n.approvalRequestId !== request.id), before.notifications || []);
    assert.deepEqual({ ...before, notifications: submitted.notifications }, submitted);
    const pending = await s.requests("handover");
    assert.deepEqual(pending.map(row => [row.id, row.status]), [[request.id, "pending"]]);
    status(await removeCustomers("alice", "handover"), 409);
    // A failed multi-delete must also roll back the otherwise removable owner's deletion.
    status(await removeCustomers("alice", "mistake", "handover"), 409);
    assert.deepEqual(await s.appState(), submitted);
    assert.deepEqual(await s.owners(), owners);
    assert.deepEqual(await s.requests("handover"), pending);
    ok(await removeCustomers("alice", "mistake"));
    assert.equal((await s.appState()).customers.some(row => row.id === "mistake"), false);
    assert.equal((await s.owners()).some(row => row.customer_id === "mistake"), false);
    ok(await s.review("admin", request.id));
    const approved = await s.requests("handover");
    assert.deepEqual(approved.map(row => [row.id, row.status]), [[request.id, "approved"]]);
    for (const actor of ["alice", "bob", "admin"]) {
      status(await removeCustomers(actor, "handover"), 409);
    }
    assert.deepEqual(await s.requests("handover"), approved);
    assert.equal((await binding("handover", "bob")).ownerId, "bob");
    assert.equal((await s.appState()).orders.some(row => row.customerId === "handover"), false);
  });
});

test("only a wholesale source and wholesale profile together exempt a linked order from membership, isolated PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const state = fixtureState();
  state.personnel.find(row => row.id === "alice").permissions.customers = { create: true };
  state.personnel.find(row => row.id === "alice").permissions.orders.update = true;
  state.customers.find(row => row.id === "majority").customerType = "B";
  state.customers.find(row => row.id === "cancel-only").customerType = "C";
  const s = await startFixture(t, state, []);
  const customer = { id: "new-wholesale", name: "同名客户", customerType: "B" };
  ok(await s.request("/api/customers/create", "alice", { customer }));

  const wholesaleLookup = (id, actor = "alice") => s.request(
    path + "?" + new URLSearchParams({ customerId: id, include: "vouchers", orderSource: "批发" }), actor,
  );
  for (const query of ["orderSource=批发", "customerId=majority&orderSource=批发&include=account",
    "customerId=majority&orderSource=批发&orderSource=批发", "customerId=majority&orderSource=anything"]) {
    status(await s.request(path + "?" + query, "alice"), 400);
  }
  const unboundRetail = ok(await wholesaleLookup("cancel-only"));
  assert.equal(unboundRetail.orderCustomerId, "cancel-only");
  assert.equal(unboundRetail.isWholesaleCustomer, false);
  assert.equal(unboundRetail.miniProgramBound, false);
  await s.addMembership("tie");
  assert.equal(ok(await wholesaleLookup("tie")).miniProgramBound, true);
  for (const id of ["majority", customer.id]) {
    const lookup = ok(await s.lookup(id));
    assert.equal(lookup.isWholesaleCustomer, true);
    assert.equal(lookup.miniProgramBound, false);
    assert.equal(lookup.bindings[0].isMine, true);
    const check = ok(await wholesaleLookup(id));
    assert.deepEqual(check, { ok: true, orderCustomerId: id, isWholesaleCustomer: true, bindings: lookup.bindings, vouchers: [] });
    for (const actor of ["bob", "admin"]) {
      const other = ok(await wholesaleLookup(id, actor));
      assert.equal(other.bindings[0].isMine, false);
      assert.equal("vouchers" in other, false);
      const denied = await s.create(actor, id, "follower", "2026-11-12", { source: "批发" });
      status(denied, 403);
      assert.equal(denied.body.code, "CUSTOMER_SERVICE_CREATOR_REQUIRED");
    }
  }
  for (const source of ["私域线上", "线下", "平台下单"]) {
    await expectMembershipRequired(s, "alice", customer.id, "follower", {
      source, platformOrderNo: "QA-WITH-CUSTOMER", isWholesaleOrder: true, miniProgramBound: true,
    });
  }
  const wholesale = ok(await s.create("alice", customer.id, "follower", "2026-11-12",
    { source: "批发", isWholesaleOrder: true, expectedServiceOwnerId: "alice" })).order;
  assert.equal(wholesale.isWholesaleOrder, true);
  assert.equal(wholesale.contactPersonnelId, "alice");
  const eligibility = await s.detail(wholesale.id);
  assert.equal(eligibility.miniProgramBound, false);
  assert.equal(eligibility.canRequest, false);
  assert.match(eligibility.requestBlockedReason, /批发/);
  const existing = ok(await s.create("alice", "majority", "manual-equal", "2026-11-12", { source: "批发" })).order;
  assert.equal(existing.isWholesaleOrder, true);
  const toRetail = () => s.request("/api/orders/update", "alice", {
    orderId: wholesale.id, customerId: customer.id, source: "私域线上", items: wholesale.items,
    expectedSource: "批发", expectedIsWholesaleOrder: true, expectedWholesaleOrderUpdatedAt: wholesale.wholesaleOrderUpdatedAt,
  });
  const before = await s.appState();
  const bypass = await s.request("/api/orders/new-customer/customer", "alice", {
    orderId: wholesale.id, customerId: "cancel-only", expectedCustomerId: customer.id, expectedApprovalVersion: 0,
  });
  status(bypass, 403);
  assert.equal(bypass.body.code, "NEW_CUSTOMER_CUSTOMER_BLOCKED");
  const refused = await toRetail();
  status(refused, 409);
  assert.equal(refused.body.code, "ORDER_MINI_MEMBERSHIP_REQUIRED");
  assert.deepEqual(await s.appState(), before);
  await expectMembershipRequired(s, "alice", "cancel-only", "manual-different", {
    source: "批发", isWholesaleOrder: true, customerType: "B", isWholesaleCustomer: true, miniProgramBound: true,
  });
  await s.addMembership(customer.id);
  assert.equal(ok(await s.lookup(customer.id)).miniProgramBound, true);
  assert.equal("miniProgramBound" in ok(await wholesaleLookup(customer.id)), false);
  const boundWholesale = await s.detail(wholesale.id);
  assert.equal(boundWholesale.canRequest, false);
  assert.match(boundWholesale.requestBlockedReason, /批发/);
  const retail = ok(await toRetail()).order;
  assert.equal(retail.isWholesaleOrder, false);
  assert.equal((await s.detail(retail.id)).canRequest, true);
});

test("non-wholesale profiles require a current Mini Program binding when supplied, isolated PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const state = fixtureState();
  state.personnel.find(row => row.id === "alice").permissions.orders.update = true;
  state.customers.push({ id: "fresh-target", name: "同名客户" });
  for (const id of ["before-relink", "after-relink"]) state.stock.push({ ...state.stock[0], id, code: id });
  const s = await startFixture(t, state, []);
  const unbound = { ok: true, miniProgramBound: false, bindings: [] };

  await t.test("every source rolls back first-order ownership and inventory when the selected archive is unbound", async () => {
    assert.deepEqual(ok(await s.lookup("none")), unbound);
    for (const source of ["私域线上", "线下", "批发", "平台下单", "闲鱼平台", "微拍堂平台"]) {
      await expectMembershipRequired(s, "alice", "none", "follower", {
        source, platformOrderNo: "QA-WITH-CUSTOMER", expectedServiceOwnerId: "", miniProgramBound: true,
      });
    }
    await expectMembershipRequired(s, "admin", "cancel-only", "follower");
  });

  await t.test("a different Mini Program or state cannot satisfy the current archive binding", async () => {
    await s.addMembership("cancel-only", { application: "wx00000000000000a2" });
    await s.addMembership("none", { stateId: "other" });
    for (const id of ["cancel-only", "none"]) {
      assert.deepEqual(ok(await s.lookup(id)), unbound);
      await expectMembershipRequired(s, "alice", id, "follower");
    }
  });

  await t.test("the three platform sources still accept a platform number without a customer", async () => {
    const before = await s.owners();
    for (const [source, stockId] of [["平台下单", "follower"], ["闲鱼平台", "manual-equal"], ["微拍堂平台", "manual-different"]]) {
      const platformOrderNo = `QA-${stockId}`;
      const { order } = ok(await s.create("alice", "", stockId, "2026-11-12", { source, platformOrderNo }));
      assert.equal(order.customerId, "");
      assert.equal(order.platformOrderNo, platformOrderNo);
      assert.deepEqual((await s.appState()).orders.find(row => row.id === order.id), order);
    }
    assert.deepEqual(await s.owners(), before);
  });

  await t.test("a pending namesake grants no access and an approved relink invalidates an earlier lookup", async () => {
    const member = await s.addMembership(null);
    assert.deepEqual(ok(await s.lookup("none")), unbound);
    await expectMembershipRequired(s, "alice", "none", "before-relink", { miniCustomerId: member });
    ok(await s.request(`${membershipPath}/${member}/review`, "alice", { action: "link", customerId: "none" }));
    const mutationId = randomUUID();
    ok(await s.request(`${membershipPath}/${member}/relink-requests`, "alice", {
      mutationId, expectedCustomerId: "none", targetCustomerId: "fresh-target", reason: "核对并更正同名客户档案",
    }));
    assert.deepEqual(ok(await s.lookup("none")), { ...unbound, miniProgramBound: true });
    assert.equal(ok(await s.lookup("fresh-target")).miniProgramBound, false);
    await expectMembershipRequired(s, "alice", "fresh-target", "before-relink");
    const original = ok(await s.create("alice", "none", "before-relink", "2026-11-12")).order;
    assert.equal((await s.detail(original.id)).miniProgramBound, true);
    const stale = ok(await s.lookup("none"));
    assert.equal(stale.miniProgramBound, true);
    ok(await s.request(`${membershipPath}/relink-requests/${mutationId}/review`, "admin", { action: "approve" }));
    assert.deepEqual(ok(await s.lookup("none")), { ...stale, miniProgramBound: false });
    assert.equal(ok(await s.lookup("fresh-target")).miniProgramBound, true);
    const oldDetail = await s.detail(original.id);
    assert.equal(oldDetail.miniProgramBound, false);
    assert.equal(oldDetail.canRequest, false);
    assert.match(oldDetail.requestBlockedReason, /未绑定小程序/);
    await expectMembershipRequired(s, "alice", "none", "after-relink", {
      expectedServiceOwnerId: stale.bindings[0].ownerId, miniProgramBound: stale.miniProgramBound,
    });
    assert.deepEqual((await s.appState()).orders.find(row => row.id === original.id), original);
    const edited = ok(await s.request("/api/orders/update", "alice", {
      orderId: original.id, customerId: original.customerId, items: original.items, notes: "更正改绑前订单的备注",
    })).order;
    assert.equal(edited.customerId, "none");
    assert.equal(edited.notes, "更正改绑前订单的备注");
    const next = ok(await s.create("alice", "fresh-target", "after-relink", "2026-11-13")).order;
    assert.equal(next.customerId, "fresh-target");
    // Only the former profile contains earlier orders. Its history must block
    // a duplicate first-order claim without exposing that profile's records.
    const eligibility = await s.detail(next.id);
    assert.equal(eligibility.miniProgramBound, true);
    assert.equal(eligibility.hasPriorOrder, true);
    assert.equal(eligibility.canRequest, false);
    assert.match(eligibility.requestBlockedReason, /老客/);
    assert.equal(eligibility.customerEvidence.otherOrderCount, 0);
    assert.deepEqual(eligibility.customerEvidence.priorOrders, []);
    const response = JSON.stringify(eligibility);
    for (const value of [member, original.id, '"none"', "order-none-", "previousProfiles"]) assert.equal(response.includes(value), false);
  });
});

function linkedOrderFixture() {
  const state = fixtureState();
  for (const person of state.personnel.filter(row => ["alice", "bob"].includes(row.id))) {
    person.permissions.orders.update = true;
  }
  state.stock = ["during", "after", "late", "editing", "unlinked", "race-alice", "race-bob"].map(id => ({ ...state.stock[0], id, code: id }));
  const active = {
    ...state.orders.find(row => row.customerId === "reject"),
    source: "私域线上", status: "pending", id: "legacy", orderNo: "SO-2026-201",
    ownerAssignment: {
      requestId: "legacy-assignment", status: "pending", version: 1,
      requestedBy: "alice", requestedByPersonnelId: "alice", requestedByName: "甲",
      fromPersonnelId: "alice", fromName: "甲", toPersonnelId: "admin", toUsername: "admin", toName: "管理员",
      requestedAt: "2026-11-06T09:00:00+08:00",
    },
  };
  state.orders.push(active, { ...active, id: "legacy-reject", orderNo: "SO-2026-204",
    ownerAssignment: { ...active.ownerAssignment, requestId: "legacy-reject-assignment" } });
  for (const [index, phase] of ["shipped", "cancelled"].entries()) {
    const { ownerAssignment: _omitted, ...base } = active;
    state.orders.push({ ...base, status: phase, id: `legacy-${phase}`, orderNo: `SO-2026-${202 + index}` });
  }
  return state;
}

test("customer-linked orders use the current service owner, authenticated HTTP and isolated PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const s = await startFixture(t, linkedOrderFixture());
  const read = async id => (await s.appState()).orders.find(row => row.id === id);
  const edit = (actor, order, changes) => s.request("/api/orders/update", actor, {
    ...order, orderId: order.id, expectedContactPersonnelId: order.contactPersonnelId,
    expectedOwnerAssignmentRequestId: order.ownerAssignment?.requestId ?? "", ...changes,
  });
  const decide = (actor, orderId, requestId, decision) => s.request("/api/orders/owner-assignment/decision", actor, {
    orderId, requestId, decision,
  });
  const assertOwner = (order, expected) => {
    assert.equal(order.contactPersonnelId, expected);
    assert.equal(order.contactPerson, expected === "alice" ? "甲" : "乙");
    assert.notEqual(order.ownerAssignment?.status, "pending");
  };

  await t.test("prior confirmation tasks on linked orders cannot be accepted, but may be rejected or withdrawn", async () => {
    for (const [orderId, requestId, actor, action] of [
      ["legacy", "legacy-assignment", "alice", "cancel"],
      ["legacy-reject", "legacy-reject-assignment", "admin", "reject"],
    ]) {
      const before = await read(orderId);
      const detail = ok(await s.request(`/api/orders/owner-assignment?orderId=${orderId}`, "admin"));
      assert.equal(detail.canAccept, false);
      assert.equal(detail.canReject, true);
      status(await decide("admin", orderId, requestId, "accept"), 409);
      assert.deepEqual(await read(orderId), before);
      const result = ok(await decide(actor, orderId, requestId, action));
      assert.equal(result.ownerAssignment.status, action === "reject" ? "rejected" : "cancelled");
      assertOwner(await read(orderId), "alice");
    }
  });

  await t.test("pending and rejected transfers keep the original seller as the only permitted creator", async () => {
    const { request } = ok(await s.apply("alice", "reject", "bob"));
    status(await s.create("bob", "reject", "during", "2026-11-11"), 403);
    status(await s.create("admin", "reject", "during", "2026-11-11", { contactPersonnelId: "alice" }), 403);
    const created = ok(await s.create("alice", "reject", "during", "2026-11-11", { expectedServiceOwnerId: "alice" })).order;
    assertOwner(created, "alice");
    const before = await s.appState();
    ok(await s.review("admin", request.id, "reject", "尚未交接"));
    assert.deepEqual((await s.appState()).orders, before.orders);
    status(await s.create("bob", "reject", "after", "2026-11-12"), 403);
    assertOwner(await read(created.id), "alice");
  });

  await t.test("transfer changes who can create, not ownership of existing orders, including open and shipped orders", async () => {
    const { request } = ok(await s.apply("alice", "reject", "bob"));
    const before = await s.appState();
    ok(await s.review("admin", request.id));
    const after = await s.appState();
    assert.equal((await s.owners()).find(row => row.customer_id === "reject").owner_id, "bob");
    assert.deepEqual(after.orders, before.orders);
    assert.deepEqual(after.stock, before.stock);
    const earlier = after.orders.find(row => row.items.some(item => item.stockItemId === "during"));
    assertOwner(earlier, "alice");
    status(await edit("bob", earlier, { notes: "新客服不能编辑转交前的订单" }), 403);
    const edited = ok(await edit("alice", earlier, { notes: "原负责人继续跟进" })).order;
    assertOwner(edited, "alice");
    assert.equal((await read(earlier.id)).notes, "原负责人继续跟进");
    const current = await read(earlier.id);
    for (const actor of ["alice", "admin"]) {
      status(await edit(actor, current, { contactPersonnelId: "bob", contactPerson: "乙" }), 409);
      status(await s.patch(actor, { orders: [{ ...current, contactPersonnelId: "bob", contactPerson: "乙" }] }, { orders: [current] }), 409);
    }
    assert.deepEqual(await read(earlier.id), current);
    const unchanged = await s.appState();
    for (const actor of ["alice", "admin"]) {
      status(await s.create(actor, "reject", "after", "2026-11-12", { contactPersonnelId: "bob" }), 403);
    }
    for (const actor of ["alice", "bob"]) {
      status(await s.create(actor, "reject", "after", "2026-11-12", { expectedServiceOwnerId: "alice" }), 409);
    }
    assert.deepEqual(await s.appState(), unchanged);
    const created = ok(await s.create("bob", "reject", "after", "2026-11-12", { expectedServiceOwnerId: "bob" })).order;
    assertOwner(created, "bob");
    await s.restart();
    assertOwner(await read(created.id), "bob");
    assertOwner(await read(earlier.id), "alice");
    for (const prior of before.orders.filter(row => row.id !== earlier.id)) assert.deepEqual(await read(prior.id), prior);
  });

  await t.test("an administrator may link a platform order only when its original owner matches the target customer", async () => {
    const unlinked = ok(await s.create("alice", "", "late", "2026-11-12")).order;
    assertOwner(unlinked, "alice");
    const before = await s.appState();
    status(await s.link(unlinked.id, "tie"), 409);
    assert.deepEqual(await s.appState(), before);
    const linked = ok(await s.link(unlinked.id, "majority")).order;
    assert.equal(linked.customerId, "majority");
    assertOwner(linked, "alice");
    assertOwner(await read(linked.id), "alice");
  });

  await t.test("changing customers cannot cross service owners via ordinary edits or a generic state patch", async () => {
    // A bound platform order passes the generic patch's pre-existing platform
    // number validation, so this exercises the customer ownership check itself.
    const original = ok(await s.create("alice", "majority", "editing", "2026-11-13", {
      source: "平台下单", platformOrderNo: "QA-EDIT-BOUND",
    })).order;
    const current = await read(original.id);
    const before = await s.appState();
    for (const actor of ["alice", "admin"]) {
      status(await edit(actor, current, { customerId: "tie" }), 409);
      status(await s.patch(actor, { orders: [{ ...current, customerId: "tie" }] }, { orders: [current] }), 409);
    }
    assert.deepEqual(await s.appState(), before);
    const edited = ok(await edit("alice", current, { customerId: "concurrent", notes: "同一客服更正档案" })).order;
    assert.equal(edited.customerId, "concurrent");
    assertOwner(await read(original.id), "alice");
  });

  await t.test("parallel first orders by different sellers create just one order and one binding", async () => {
    const sellers = ["alice", "bob"];
    const attempts = await Promise.all(sellers.map(actor => s.create(actor, "none", `race-${actor}`, "2026-11-14")));
    assert.deepEqual(attempts.map(item => item.status).sort(), [200, 403]);
    const winner = attempts.findIndex(item => item.status === 200);
    const created = ok(attempts[winner]).order;
    assertOwner(created, sellers[winner]);
    const after = await s.appState();
    const placed = after.orders.filter(row => row.customerId === "none" && row.status === "pending");
    assert.deepEqual(placed.map(row => row.id), [created.id]);
    assertOwner(placed[0], sellers[winner]);
    const owners = (await s.owners()).filter(row => row.customer_id === "none");
    assert.deepEqual(owners.map(row => [row.owner_id, row.order_id]), [[sellers[winner], created.id]]);
    for (const row of after.stock.filter(item => item.id.startsWith("race-"))) {
      assert.equal(row.sold, row.id === `race-${sellers[winner]}`);
    }
  });

  await t.test("a platform order without a linked customer retains the original confirmation flow", async () => {
    const order = ok(await s.create("alice", "", "unlinked", "2026-11-13", {
      platformOrderNo: "QA-NO-CUSTOMER", contactPersonnelId: "bob", contactPerson: "乙",
    })).order;
    assert.equal(order.contactPersonnelId, "alice");
    assert.equal(order.ownerAssignment.status, "pending");
    const accepted = ok(await decide("bob", order.id, order.ownerAssignment.requestId, "accept")).order;
    assertOwner(accepted, "bob");
  });
});
