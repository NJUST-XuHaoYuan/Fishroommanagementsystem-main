import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import { orderCompletionFinancialCheck } from "./order-completion-finance.mjs";
import { paymentProofFixture } from "./test-support/payment-proof-fixture.mjs";
import { PRICING_TEST_PASSWORD, stockPricingFixture } from "./test-support/stock-pricing-fixture.mjs";

// FISHROOM_TEST_REAL_POSTGRES=1 node --test server/mini-profile-route.postgres.integration.test.mjs
// The real API and its schema migrations run against a disposable database only.
const run = promisify(execFile);
const appId = "wx0000000000000001";
const path = "/api/mini/profile";
const original = { name: "小鱼", wechat: "test_fish", phone: "13800000000", address: "南京市测试路1号" };
const status = (result, expected) => assert.equal(result.status, expected, JSON.stringify(result.body));
function ok(result) {
  status(result, 200);
  return result.body;
}

async function startFixture(t, setup, testVision = false) {
  const tag = `fishroom-profile-qa-${randomUUID()}`, password = randomUUID();
  const uploads = await mkdtemp(join(tmpdir(), "fishroom-profile-qa-"));
  let created = false, pool, child, output = "";
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit"), timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      child.kill("SIGTERM");
      await exited;
      clearTimeout(timer);
    }
    await pool?.end();
    if (created) await run("docker", ["rm", "-f", tag]);
    await rm(uploads, { recursive: true, force: true });
  });
  await run("docker", ["run", "-d", "--rm", "--name", tag, "--tmpfs", "/var/lib/postgresql/data",
    "-e", `POSTGRES_PASSWORD=${password}`, "-e", "POSTGRES_USER=qa", "-e", "POSTGRES_DB=profile_qa",
    "-p", "127.0.0.1::5432", "postgres:16-alpine"]);
  created = true;
  const published = (await run("docker", ["port", tag, "5432/tcp"])).stdout.trim();
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const url = new URL(`postgresql://qa:${password}@${published}/profile_qa`);
  pool = new pg.Pool({ connectionString: url.href, connectionTimeoutMillis: 2000 });
  for (let n = 0; ; n++) {
    try { await pool.query("SELECT 1"); break; }
    catch (error) { if (n >= 60) throw error; await sleep(100); }
  }

  const fixture = structuredClone(stockPricingFixture.state);
  fixture.customers = ["main", "peer", "race", "target", "logout", "delete", "foreign"].map(id => ({
    id, ...original, notes: `PRIVATE_NOTE_${id}`, douyin: "PRIVATE_OTHER", source: "私域线上", addedDate: "2026-01-01",
  }));
  fixture.customers.push({ id: "legacy", name: "历史用户", phone: "座机 025-12345678", notes: "PRIVATE_LEGACY" });
  fixture.orders = [{ id: "history", orderNo: "HISTORY", customerId: "main", customerName: original.name,
    status: "completed", siteId: "nanjing", date: "2026-01-01", items: [], payments: [],
    contactPersonnelId: "pricing-editor", newCustomerApproval: {
      status: "approved", version: 2, requestId: "request1", reviewedAt: "2026-01-01T12:00:00+08:00",
      contactPersonnelId: "pricing-editor", reviewedBy: "pricing-admin", customerId: "main",
      customerSnapshot: { id: "main", phone: original.phone, wechat: original.wechat, douyin: "PRIVATE_OTHER" },
    },
  }];
  fixture.shipments = []; fixture.logs = []; fixture.operationLogs = [];
  setup?.(fixture);
  await pool.query("CREATE TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("INSERT INTO app_state(id,data) VALUES ('main',$1::jsonb)", [JSON.stringify(fixture)]);

  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  url.searchParams.set("application_name", tag);
  const preload = testVision ? ["--import", new URL("../tests/fish-analysis-provider.fixture.mjs", import.meta.url).href] : [];
  child = spawn(process.execPath, [...preload, fileURLToPath(new URL("./local-server.mjs", import.meta.url))], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "test",
      HOST: "127.0.0.1", PORT: String(port), DATABASE_URL: url.href, AUTH_SESSION_SECRET: randomUUID(),
      ...(testVision ? { PERSONNEL_DATA_KEYRING_JSON: JSON.stringify({ activeKid: "local", keys: { local: randomBytes(32).toString("base64") } }) } : {}),
      WECHAT_MINIPROGRAM_APP_ID: appId, UPLOAD_DIR: uploads, FISHROOM_DISABLE_BACKGROUND_TASKS: "true", TRANSCODE_VIDEO_UPLOADS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  for (let n = 0; n < 100 && !output.includes("Local Fishroom API/static server:"); n++) {
    assert.equal(child.exitCode, null, output);
    await sleep(50);
  }
  assert.match(output, /Local Fishroom API\/static server:/);

  async function request(endpoint, token, body, type = "application/json") {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = type;
    const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
      method: body === undefined ? "GET" : "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    const result = { status: response.status, body: await response.json() };
    if (response.ok && (endpoint.startsWith("/api/customers/stored-value") ||
        endpoint.startsWith("/api/orders/stored-value") || endpoint === "/api/mini/membership")) {
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    }
    if (endpoint.includes("fish-analysis")) {
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      assert.doesNotMatch(JSON.stringify(result.body), /PRIVATE_|mfs_|apiKey|credential|customer_id|mini_id/);
    }
    if (endpoint === path) {
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      assert.doesNotMatch(JSON.stringify(result.body), /PRIVATE_|mfs_/);
      if (!response.ok) assert.equal(Object.hasOwn(result.body, "profile"), false);
    }
    return result;
  }
  const { token: admin } = ok(await request("/api/auth/login", null, {
    username: fixture.personnel[0].username, password: PRICING_TEST_PASSWORD,
  }));
  assert.ok(admin);
  async function session(id, expired = false) {
    const token = `mfs_${randomBytes(32).toString("base64url")}`;
    await pool.query("INSERT INTO mini_customer_sessions(token_hash, customer_id, expires_at) VALUES ($1,$2,$3)",
      [createHash("sha256").update(token).digest("hex"), id, new Date(Date.now() + (expired ? -60000 : 3600000))]);
    return token;
  }
  async function member(customerId, { application = appId, state = "main", role = "active", expired = false, id = randomUUID() } = {}) {
    await pool.query("INSERT INTO mini_customers(id,app_id,identity_hash,consent_version) VALUES($1,$2,$3,'qa')", [id, application, randomUUID()]);
    if (role) await pool.query(`INSERT INTO mini_memberships
      (mini_customer_id,state_id,reference,name,consent_version,status,customer_id,reviewed_at,reviewed_by)
      VALUES ($1,$2,$3,'申请昵称','qa',$4,$5,now(),'fixture')`,
    [id, state, randomBytes(8).toString("hex").toUpperCase(), role, customerId]);
    return session(id, expired);
  }
  const data = async () => (await pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data;
  const read = async token => ok(await request(path, token)).profile;
  const write = (token, revision, changes) => request(path, token, { revision, changes });
  const management = async () => ok(await request("/api/state/slice?keys=customers", admin));

  // Wait until every real HTTP request is blocked on this transaction, then
  // commit a competing change. No sleep-based assumptions about lock ordering.
  async function blocked(operations, change, lock = "SELECT id FROM app_state WHERE id='main' FOR UPDATE") {
    const client = await pool.connect();
    let pending = [];
    try {
      await client.query("BEGIN");
      await client.query(lock);
      pending = operations.map(start => start());
      for (let n = 0; ; n++) {
        const { rows } = await pool.query("SELECT pid FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'", [tag]);
        if (rows.length === pending.length) break;
        assert.ok(n < 100, "expected PostgreSQL lock contention");
        await sleep(25);
      }
      await change?.(client);
      await client.query("COMMIT");
      return await Promise.all(pending);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
      await Promise.allSettled(pending);
    }
  }
  return { pool, admin, request, member, session, data, read, write, management, blocked };
}

test("mini customer profiles: local HTTP, management and isolated PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const { pool, admin, request, member, session, data, read, write, management, blocked } = await startFixture(t);
  const main = await member("main"), peer = await member("peer");
  const edit = (customers, fields) => customers.map(row => row.id === "main" ? { ...row, ...fields } : row);
  const patch = (customers, base) => request("/api/state/patch", admin, {
    patch: { customers }, ...(base ? { basePatch: { customers: base } } : {}),
  });

  await t.test("only authenticated active members of this app and state can read and write", async () => {
    const before = await data();
    const { revision } = await read(main);
    for (const [token, code] of [
      [null, 401], [admin, 401], [await member(null, { role: null, expired: true }), 401],
      [await member("foreign", { application: "wx0000000000000002" }), 401],
      [await member("main", { state: "elsewhere" }), 403],
      ...await Promise.all([null, "pending", "rejected"].map(async role => [await member(null, { role }), 403])),
      [await member("missing-customer"), 409],
    ]) {
      status(await request(path, token), code);
      status(await write(token, revision, { name: "越权" }), code);
    }
    // Both accounts have the same public fields. Revisions must still be bound to the member.
    assert.notEqual((await read(peer)).revision, revision);
    status(await write(peer, revision, { name: "串档" }), 409);
    assert.deepEqual(await data(), before);
  });

  await t.test("strict payload shape, field allowlist, valid lengths and no customer selector", async () => {
    const before = await data();
    const { revision } = await read(main), changes = { name: "测试" };
    for (const body of [
      { changes }, { revision }, { revision: 7, changes }, { revision, changes, customerId: "peer" }, { revision, changes, status: "active" },
      ...[{}, [], null, { ...changes, customerId: "peer" }, { ...changes, notes: "覆盖" }, { points: 99 },
        { name: null }, { phone: 12345678 }, { address: ["地址"] }, { name: "  " }, { address: "a\u0000b" },
        { wechat: "bad id" }, { phone: "12" }, { phone: "abcdef" }, { name: "鱼".repeat(61) },
        { wechat: "a".repeat(65) }, { phone: "1".repeat(33) }, { address: "路".repeat(301) },
      ].map(changes => ({ revision, changes })),
    ]) status(await request(path, main, body), 400);
    status(await request(path + "?customerId=peer", main), 400);
    status(await request(path + "?customerId=peer", main, { revision, changes }), 400);
    status(await request(path, main, { revision, changes }, "text/plain"), 415);
    assert.deepEqual(await data(), before);
  });

  await t.test("full and partial edits persist in the management API, preserving orders, notes and points", async () => {
    await pool.query(`INSERT INTO mini_customer_point_gifts(state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id)
      VALUES('main',$1,'main',27,'客户回馈','fixture','fixture')`, [randomUUID()]);
    const membership = async () => ok(await request("/api/mini/membership", main)).membership;
    const history = await membership(), before = await data(), pc = await management();
    assert.equal(history.points, 27);
    const first = ok(await request(path, main)), { revision } = first.profile;
    assert.match(revision, /^[0-9a-f]{64}$/);
    assert.deepEqual(first, { ok: true, profile: { ...original, revision } });
    const fields = { name: "新用户", wechat: "fish_abc-2", phone: "+86 139-0000-0001", address: "江阴市测试路2号" };
    const saved = ok(await write(main, revision, { ...fields, name: "  新用户  " })).profile;
    assert.notEqual(saved.revision, revision);
    assert.deepEqual(saved, { ...fields, revision: saved.revision });
    assert.deepEqual(await read(main), saved);
    const after = await management();
    assert.notEqual(after.version, pc.version);
    assert.deepEqual(after.data.customers, edit(pc.data.customers, fields));
    assert.deepEqual(ok(await write(main, saved.revision, fields)).profile, saved);
    assert.equal((await management()).version, after.version, "unchanged fields must not bump app_state revision");
    const current = await data();
    assert.deepEqual(current.customers, edit(before.customers, fields));
    assert.deepEqual(current.orders, before.orders);
    assert.equal(current.operationLogs.length, before.operationLogs.length + 1);
    for (const value of Object.values(fields)) assert.ok(!JSON.stringify(current.operationLogs[0]).includes(value));
    assert.deepEqual(await membership(), history);
    const partial = ok(await write(main, saved.revision, { phone: "" })).profile;
    assert.deepEqual(await read(main), { ...saved, phone: "", revision: partial.revision });
    assert.deepEqual((await data()).customers, edit(before.customers, { ...fields, phone: "" }));
  });

  await t.test("missing contacts read as empty and an old phone format survives an unrelated edit", async () => {
    const token = await member("legacy");
    const profile = await read(token);
    assert.deepEqual(profile, { name: "历史用户", phone: "座机 025-12345678", wechat: "", address: "", revision: profile.revision });
    ok(await write(token, profile.revision, { address: "补录收货地址" }));
    assert.deepEqual((await data()).customers.find(row => row.id === "legacy"), {
      id: "legacy", name: "历史用户", phone: "座机 025-12345678", notes: "PRIVATE_LEGACY", address: "补录收货地址",
    });
  });

  await t.test("Unicode limits are inclusive and all contact fields can be cleared", async () => {
    const fields = { name: "🐟".repeat(60), wechat: "x".repeat(64), phone: "1".repeat(32), address: "路".repeat(300) };
    const saved = ok(await write(peer, (await read(peer)).revision, fields)).profile;
    assert.deepEqual(await read(peer), { ...fields, revision: saved.revision });
    const cleared = ok(await write(peer, saved.revision, { phone: "", address: "", wechat: "" })).profile;
    assert.deepEqual(await read(peer), { ...fields, phone: "", address: "", wechat: "", revision: cleared.revision });
  });

  await t.test("concurrent management writes cannot overwrite newer profile edits in either direction", async () => {
    const { customers } = (await management()).data;
    const initial = await read(main);
    ok(await patch(edit(customers, { address: "客服更新的地址" }), customers));
    assert.equal((await read(main)).address, "客服更新的地址");
    status(await write(main, initial.revision, { address: "过期的小程序编辑" }), 409);
    const base = (await management()).data.customers;
    const current = await read(main);
    ok(await patch(edit(base, { notes: "PRIVATE_OFFICE_UPDATE" }), base));
    const beforeCustomerEdit = (await management()).data.customers;
    ok(await write(main, current.revision, { address: "会员更新的地址" }));
    assert.equal((await data()).customers.find(row => row.id === "main").notes, "PRIVATE_OFFICE_UPDATE");
    for (const old of [beforeCustomerEdit, undefined]) {
      const conflict = await patch(edit(beforeCustomerEdit, { address: "过期的客服编辑" }), old);
      status(conflict, 409);
      assert.equal(conflict.body.code, "CUSTOMER_PROFILE_CONFLICT");
    }
    ok(await patch(edit(beforeCustomerEdit, { notes: "PRIVATE_NEW_NOTE" }), beforeCustomerEdit));
    assert.equal((await data()).customers.find(row => row.id === "main").notes, "PRIVATE_NEW_NOTE");
    assert.equal((await read(main)).address, "会员更新的地址");
  });

  await t.test("one of two simultaneous saves wins, with no lost update", async () => {
    const { revision } = await read(main);
    const results = await blocked(["甲地址", "乙地址"].map(address => () => write(main, revision, { address })));
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const winner = results.find(result => result.status === 200);
    assert.deepEqual(await read(main), winner.body.profile);
    assert.equal(winner.body.profile.address, results[0].status === 200 ? "甲地址" : "乙地址");
  });

  await t.test("a rebind to an identical profile during a blocked save invalidates the old edit", async () => {
    const token = await member("race"), originalProfile = await read(token), before = await data();
    const [result] = await blocked([() => write(token, originalProfile.revision, { name: "旧表单" })],
      client => client.query("UPDATE mini_memberships SET customer_id='target', reviewed_at=clock_timestamp() WHERE customer_id='race'"));
    status(result, 409);
    assert.notEqual((await read(token)).revision, originalProfile.revision);
    await pool.query("UPDATE mini_memberships SET customer_id='race', reviewed_at=clock_timestamp() WHERE customer_id='target'");
    status(await write(token, originalProfile.revision, { name: "换回后旧表单" }), 409);
    assert.deepEqual(await data(), before);
  });

  await t.test("logout and deletion invalidate pending and future saves but preserve the business archive", async () => {
    const before = await data();
    for (const [id, endpoint] of [["logout", "/api/mini/logout"], ["delete", "/api/mini/account/delete"]]) {
      const miniId = randomUUID(), token = await member(id, { id: miniId }), otherDevice = await session(miniId);
      const { revision } = await read(token);
      const save = () => write(token, revision, { address: "旧登录提交" });
      const pending = await blocked([save, () => request(path, token)], async () => ok(await request(endpoint, token, {})));
      for (const result of pending) status(result, 401);
      status(await request(path, token), 401);
      status(await save(), 401);
      status(await request(path, otherDevice), id === "logout" ? 200 : 401);
      const links = await pool.query("SELECT customer_id FROM mini_memberships WHERE customer_id=$1", [id]);
      assert.equal(links.rowCount, id === "logout" ? 1 : 0);
    }
    assert.deepEqual(await data(), before);
  });

  await t.test("duplicate management records fail closed on both read and write", async () => {
    const { revision } = await read(main);
    await pool.query("UPDATE app_state SET data=jsonb_set(data,'{customers}',(data->'customers') || (data->'customers'->0)) WHERE id='main'");
    const before = await data();
    status(await request(path, main), 409);
    status(await write(main, revision, { name: "歧义" }), 409);
    assert.deepEqual(await data(), before);
  });
});

function storedValueApi({ request, admin }) {
  const api = "/api/customers/stored-value", applications = api + "/requests";
  const login = async username => ok(await request("/api/auth/login", null, { username, password: PRICING_TEST_PASSWORD })).token;
  const list = async (token = admin) => ok(await request(api, token));
  const submit = (fields, token) => request(applications, token, { mutationId: randomUUID(), ...fields });
  const review = (id, token = admin, fields = {}) => request(applications + "/" + id + "/review", token, {
    action: "approve", note: "", ...fields,
  });
  return { api, applications, login, list, submit, review };
}

test("stored value: approvals, customer archive and mini membership on isolated PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const { pool, admin, request, member, session, data, read, write, management, blocked } = await startFixture(t, fixture => {
    const staff = fixture.personnel[1];
    staff.permissions = { customers: { update: true }, finance: { update: true } };
    fixture.personnel.push({ ...staff, id: "cashier", username: "cashier", name: "财务", accessRole: "finance", permissions: {} });
    fixture.personnel.push({ ...fixture.personnel[0], id: "reviewer", username: "reviewer", name: "复核员" });
  });
  const { api, applications, login, list, submit, review } = storedValueApi({ request, admin });
  const finance = await login("cashier"), editor = await login("pricing-editor"), viewer = await login("pricing-viewer");
  const reviewer = await login("reviewer");
  const miniId = randomUUID(), main = await member("main", { id: miniId }), peer = await member("peer");
  const mini = "/api/mini/membership";
  const membership = async token => ok(await request(mini, token)).membership;
  const opening = { customerId: "main", kind: "open", amountFen: 50001, expectedVersion: 0, reason: "PRIVATE_OPENING" };
  const save = (fields, token = editor) => submit({ ...opening, ...fields }, token);
  const approved = async fields => {
    const pending = ok(await save(fields)).request;
    assert.equal(pending.status, "pending");
    assert.equal(ok(await review(pending.id)).request.status, "approved");
  };
  const error = (result, expected, code) => {
    status(result, expected);
    assert.equal(result.body.ok, false);
    assert.equal(result.body.code, code);
  };
  const entries = async id => (await pool.query(`SELECT version, enabled, balance_fen::text, reason, changed_by_id
    FROM customer_stored_value_entries WHERE state_id='main' AND customer_id=$1 ORDER BY version`, [id])).rows;

  // A different state can have the very same archive ID. Neither the list
  // nor the current account's balance may use the other state's history.
  await pool.query(`INSERT INTO customer_stored_value_entries
    (state_id, customer_id, version, enabled, balance_fen, reason, changed_by, changed_by_id)
    VALUES('other', 'main', 7, true, 1234, 'other', 'other', 'other')`);

  await t.test("only customer editors, finance and administrators may submit, direct changes are retired", async () => {
    for (const [token, code] of [[null, 401], [main, 401], [viewer, 403]]) {
      status(await request(api, token), code);
      status(await save({}, token), code);
    }
    for (const token of [admin, finance, editor]) {
      assert.deepEqual(await list(token), { ok: true, canManage: true, canReview: token === admin, accounts: [], requests: [] });
      status(await request(api, token, {
        customerId: "main", enabled: true, balanceFen: 50001, expectedVersion: 0, reason: "绕过审批",
      }), 410);
    }
    assert.deepEqual(await entries("main"), []);
  });

  await t.test("reject malformed or forged requests without creating entries", async () => {
    for (const fields of [
      { mutationId: undefined }, { mutationId: "x" }, { customerId: "" }, { customerId: " main" }, { customerId: 3 },
      { expectedVersion: undefined }, { expectedVersion: -1 }, { expectedVersion: "0" }, { expectedVersion: 0.3 },
      { kind: undefined }, { kind: "order" }, { kind: "set" }, { kind: "close", amountFen: 1 },
      { kind: "recharge", amountFen: 0 }, { kind: "deduct", amountFen: 0 }, { balanceFen: 100 }, { enabled: true },
      { reason: " " }, { reason: 0 }, { reason: "鱼".repeat(121) }, { changedBy: "forged" }, { role: "admin" },
      { status: "approved" }, { reviewedBy: "pricing-admin" }, { orderId: "history" },
      ...[undefined, null, true, -1, 0.01, "100", 10000000000, Number.MAX_SAFE_INTEGER].map(amountFen => ({ amountFen })),
    ]) error(await save(fields), 400, "STORED_VALUE_INVALID");
    error(await save({ customerId: "missing" }), 404, "STORED_VALUE_CUSTOMER_NOT_FOUND");
    status(await request(applications, finance, { ...opening, mutationId: randomUUID() }, "text/plain"), 415);
    assert.deepEqual((await list()).requests, []);
    assert.deepEqual((await list()).accounts, []);
  });

  await t.test("administrator cannot self-review, only another administrator can reject, replay never reopens it", async () => {
    const fields = { mutationId: randomUUID() };
    const pending = ok(await save(fields, admin)).request;
    assert.equal(pending.status, "pending");
    assert.equal(pending.own, true);
    assert.equal((await list(reviewer)).requests[0].own, false);
    for (const token of [admin, finance, editor, viewer]) {
      status(await review(pending.id, token), 403);
      status(await review(pending.id, token, { action: "reject", note: "不通过" }), 403);
    }
    for (const invalid of [{ action: "reject" }, { action: "reject", note: " " }, { action: "edit" },
      { note: "鱼".repeat(121) }, { amountFen: 999 }, { status: "approved" }]) {
      status(await review(pending.id, reviewer, invalid), 400);
    }
    const rejected = ok(await review(pending.id, reviewer, { action: "reject", note: "金额有误" })).request;
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.reviewNote, "金额有误");
    assert.ok(rejected.reviewedAt && rejected.reviewedBy);
    assert.equal(ok(await save(fields, admin)).request.status, "rejected");
    status(await review(pending.id, reviewer), 409);
    assert.equal((await list()).requests.length, 1);
    assert.deepEqual(await entries("main"), []);
    assert.ok(!Object.hasOwn(await membership(main), "storedValue"));
  });

  await t.test("balance is attached to the approved customer only, independent of points and profile edits", async () => {
    await pool.query(`INSERT INTO mini_customer_point_gifts(state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id)
      VALUES('main',$1,'main',27,'客户回馈','fixture','fixture')`, [randomUUID()]);
    const old = await membership(main), before = await data(), profile = await read(main);
    assert.equal(old.points, 27);
    assert.ok(!Object.hasOwn(old, "storedValue"));
    const account = { customerId: "main", enabled: true, balanceFen: 50001, version: 1 };
    const fields = { mutationId: randomUUID() };
    const pending = ok(await save(fields, finance)).request;
    assert.equal(pending.kind, "open");
    assert.equal(pending.status, "pending");
    assert.equal(pending.beforeFen, 0);
    assert.equal(pending.afterFen, 50001);
    assert.equal(pending.amountFen, 50001);
    assert.equal(pending.customerId, "main");
    assert.equal(pending.customerName, original.name);
    assert.equal(pending.reason, opening.reason);
    assert.ok(pending.requestedBy && pending.createdAt);
    assert.deepEqual(ok(await save(fields, finance)).request, pending);
    status(await save({ ...fields, amountFen: 1 }, finance), 409);
    status(await save(fields, editor), 409);
    status(await save({}), 409);
    assert.deepEqual((await list()).accounts, []);
    assert.deepEqual(await entries("main"), []);
    assert.deepEqual(await membership(main), old);
    const posted = ok(await review(pending.id)).request;
    assert.equal(posted.status, "approved");
    assert.ok(posted.reviewedBy && posted.reviewedAt);
    assert.equal(ok(await save(fields, finance)).request.status, "approved");
    status(await review(pending.id), 409);
    assert.deepEqual((await list(editor)).accounts, [account]);
    assert.deepEqual(await membership(main), { ...old, storedValue: { balanceFen: 50001 } });
    for (const token of [peer, await member("main", { state: "other" }),
      ...await Promise.all([null, "pending", "rejected"].map(role => member(null, { role })))]) {
      assert.ok(!Object.hasOwn(await membership(token) ?? {}, "storedValue"));
    }
    for (const token of [null, admin, await member("foreign", { application: "wx0000000000000002" }),
      await member(null, { role: null, expired: true })]) status(await request(mini, token), 401);
    status(await request(mini + "?customerId=main", peer), 400);
    status(await write(main, profile.revision, { storedValue: { balanceFen: 1 } }), 400);
    status(await request(mini, main, { ...original, privacyVersion: "2026-12-15", storedValue: { balanceFen: 1 } }), 400);
    assert.deepEqual(await read(main), profile);
    assert.deepEqual((await data()).customers, before.customers);
    assert.deepEqual((await data()).orders, before.orders);
    ok(await write(main, profile.revision, { address: "收货地址修改" }));
    assert.deepEqual(await membership(main), { ...old, storedValue: { balanceFen: 50001 } });
    error(await save({}), 409, "STORED_VALUE_CONFLICT");
    status(await save({ expectedVersion: 1 }), 409);
    status(await save({ expectedVersion: 1, kind: "deduct", amountFen: 50002 }), 409);
    status(await save({ expectedVersion: 1, kind: "recharge", amountFen: 9999999999 }), 409);
    error(await save({ expectedVersion: 1, kind: "close", amountFen: 0 }), 409, "STORED_VALUE_NOT_EMPTY");
    assert.deepEqual(await entries("main"), [
      { version: 1, enabled: true, balance_fen: "50001", reason: opening.reason, changed_by_id: "pricing-admin" },
    ]);
  });

  await t.test("ordinary customer edits cannot inject a stored-value balance", async () => {
    const { customers } = (await management()).data;
    for (const token of [editor, admin]) {
      const forged = customers.map(row => row.id === "main" ? { ...row, storedValue: { balanceFen: 2 } } : row);
      const result = await request("/api/state/patch", token, { patch: { customers: forged }, basePatch: { customers } });
      status(result, 400);
      assert.equal(result.body.code, "STORED_VALUE_SEPARATE");
    }
    assert.deepEqual((await data()).customers, customers);
    assert.deepEqual((await membership(main)).storedValue, { balanceFen: 50001 });
  });

  await t.test("racing submissions and reviews yield one incremental recharge, balance stays put until approval", async () => {
    const attempts = await blocked([1, 10001].map(amountFen => () => save({
      kind: "recharge", expectedVersion: 1, amountFen, reason: "追加充值",
    })));
    assert.deepEqual(attempts.map(row => row.status).sort(), [200, 409]);
    error(attempts.find(row => row.status === 409), 409, "STORED_VALUE_CONFLICT");
    const pending = ok(attempts.find(row => row.status === 200)).request;
    const balanceFen = 50001 + (attempts[0].status === 200 ? 1 : 10001);
    assert.equal(pending.beforeFen, 50001);
    assert.equal(pending.afterFen, balanceFen);
    assert.equal((await list()).requests.filter(item => item.status === "pending").length, 1);
    assert.deepEqual((await membership(main)).storedValue, { balanceFen: 50001 });
    const reviews = await blocked([admin, reviewer].map(token => () => review(pending.id, token)));
    assert.deepEqual(reviews.map(row => row.status).sort(), [200, 409]);
    assert.deepEqual((await list()).accounts, [{ customerId: "main", enabled: true, balanceFen, version: 2 }]);
    assert.deepEqual((await membership(main)).storedValue, { balanceFen });
    const history = await entries("main");
    assert.equal(history.length, 2);
    assert.deepEqual(history[1], { version: 2, enabled: true, balance_fen: String(balanceFen), reason: "追加充值",
      changed_by_id: reviews[0].status === 200 ? "pricing-admin" : "reviewer" });
  });

  await t.test("deduction, deactivation and reactivation all require approval and retain the version history", async () => {
    const { balanceFen } = (await membership(main)).storedValue;
    const deduct = ok(await save({ kind: "deduct", expectedVersion: 2, amountFen: balanceFen })).request;
    assert.equal(deduct.beforeFen, balanceFen);
    assert.equal(deduct.afterFen, 0);
    assert.deepEqual((await membership(main)).storedValue, { balanceFen });
    ok(await review(deduct.id));
    assert.deepEqual((await membership(main)).storedValue, { balanceFen: 0 });
    const close = ok(await save({ kind: "close", expectedVersion: 3, amountFen: 0 })).request;
    assert.deepEqual((await membership(main)).storedValue, { balanceFen: 0 });
    ok(await review(close.id));
    assert.ok(!Object.hasOwn(await membership(main), "storedValue"));
    assert.deepEqual((await list()).accounts, [{ customerId: "main", enabled: false, balanceFen: 0, version: 4 }]);
    error(await save({}), 409, "STORED_VALUE_CONFLICT");
    status(await save({ kind: "recharge", expectedVersion: 4 }), 409);
    await approved({ expectedVersion: 4, amountFen: 9999999999, reason: "鱼".repeat(120) });
    assert.deepEqual((await membership(main)).storedValue, { balanceFen: 9999999999 });
    assert.equal((await entries("main")).length, 5);
  });

  await t.test("relink approval changes whose balance is displayed without moving the money", async () => {
    await approved({ customerId: "target", amountFen: 0 });
    const before = await list(), mutationId = randomUUID();
    ok(await request(`/api/customers/mini-memberships/${miniId}/relink-requests`, admin, {
      mutationId, expectedCustomerId: "main", targetCustomerId: "target", reason: "核实关联档案",
    }));
    assert.deepEqual((await membership(main)).storedValue, { balanceFen: 9999999999 });
    ok(await request(`/api/customers/mini-memberships/relink-requests/${mutationId}/review`, admin, { action: "approve" }));
    assert.deepEqual((await membership(main)).storedValue, { balanceFen: 0 });
    assert.equal((await membership(main)).points, 0);
    assert.deepEqual(await list(), before);
  });

  await t.test("an unbound archive with stored-value history is protected from deletion", async () => {
    const pending = ok(await save({ customerId: "delete", amountFen: 0 })).request;
    const before = (await management()).data.customers;
    const blockedDeletion = await request("/api/state/patch", admin, {
      patch: { customers: before.filter(customer => customer.id !== "delete") }, basePatch: { customers: before },
    });
    status(blockedDeletion, 409);
    assert.equal(blockedDeletion.body.code, "CUSTOMER_HAS_STORED_VALUE");
    ok(await review(pending.id));
    await approved({ customerId: "delete", amountFen: 0, kind: "close", expectedVersion: 1 });
    const { customers } = (await management()).data;
    const deletion = await request("/api/state/patch", admin, {
      patch: { customers: customers.filter(customer => customer.id !== "delete") }, basePatch: { customers },
    });
    status(deletion, 409);
    assert.equal(deletion.body.code, "CUSTOMER_HAS_STORED_VALUE");
    assert.deepEqual((await data()).customers, customers);
    assert.equal((await entries("delete")).length, 2);
  });

  await t.test("simultaneous first activations cannot create two entries for the same archive", async () => {
    const attempts = await blocked([admin, finance].map(token => () => save({ customerId: "peer", amountFen: 1 }, token)));
    assert.deepEqual(attempts.map(row => row.status).sort(), [200, 409]);
    assert.deepEqual(await entries("peer"), []);
    assert.ok(!Object.hasOwn(await membership(peer), "storedValue"));
    ok(await review(ok(attempts.find(row => row.status === 200)).request.id, reviewer));
    assert.equal((await entries("peer")).length, 1);
    assert.deepEqual((await membership(peer)).storedValue, { balanceFen: 1 });
  });

  await t.test("a relink or logout during the points read prevents a stale balance response", async () => {
    // Pause the points query between resolving the initial membership and
    // fetching its balance. All locks are local to the disposable fixture.
    const lock = "LOCK TABLE mini_customer_point_gifts IN ACCESS EXCLUSIVE MODE";
    const [moved] = await blocked([() => request(mini, main)], client =>
      client.query("UPDATE mini_memberships SET customer_id='main' WHERE mini_customer_id=$1", [miniId]), lock);
    status(moved, 409);
    assert.ok(!Object.hasOwn(moved.body, "membership"));
    assert.deepEqual((await membership(main)).storedValue, { balanceFen: 9999999999 });
    const [expired] = await blocked([() => request(mini, main)], async () =>
      ok(await request("/api/mini/logout", main, {})), lock);
    status(expired, 401);
    assert.ok(!Object.hasOwn(expired.body, "membership"));
  });

  await t.test("pre-approval ledger balances are retained and approval rechecks the latest account version", async () => {
    const legacy = await member("legacy");
    const record = (version, amount) => pool.query(`INSERT INTO customer_stored_value_entries
      (state_id,customer_id,version,enabled,balance_fen,reason,changed_by,changed_by_id)
      VALUES ('main','legacy',$1,true,$2,'历史录入','legacy','legacy')`, [version, amount]);
    await record(1, 100);
    const pending = ok(await save({ customerId: "legacy", kind: "recharge", expectedVersion: 1, amountFen: 25 })).request;
    assert.equal(pending.beforeFen, 100);
    assert.equal(pending.afterFen, 125);
    // Simulate a write from the previous server version during a rolling upgrade.
    await record(2, 150);
    error(await review(pending.id), 409, "STORED_VALUE_CONFLICT");
    assert.deepEqual((await membership(legacy)).storedValue, { balanceFen: 150 });
    ok(await review(pending.id, admin, { action: "reject", note: "已有新的入账" }));
    await approved({ customerId: "legacy", kind: "recharge", expectedVersion: 2, amountFen: 25 });
    assert.deepEqual((await membership(legacy)).storedValue, { balanceFen: 175 });
    assert.equal((await entries("legacy")).length, 3);
  });

  await t.test("finance role revoked while waiting for the state lock cannot write", async () => {
    const pending = ok(await save({ customerId: "logout" }, finance)).request;
    const [result] = await blocked([() => save({ customerId: "race" }, finance)], client =>
      client.query(`UPDATE app_state SET data=jsonb_set(data,'{personnel,3,accessRole}','"staff"') WHERE id='main'`));
    status(result, 403);
    assert.deepEqual(await entries("race"), []);
    error(await review(pending.id), 409, "STORED_VALUE_CONFLICT");
    assert.deepEqual(await entries("logout"), []);
    ok(await review(pending.id, admin, { action: "reject", note: "申请人权限已变化" }));
  });

  await t.test("approval rechecks the administrator role after obtaining the state lock", async () => {
    const pending = ok(await save({ customerId: "race" })).request;
    const [result] = await blocked([() => review(pending.id, reviewer)], client =>
      client.query("UPDATE app_state SET data=jsonb_set(data,'{personnel,4,accessRole}', '\"staff\"') WHERE id='main'"));
    status(result, 403);
    assert.deepEqual(await entries("race"), []);
    assert.equal((await list()).requests.find(item => item.id === pending.id).status, "pending");
  });

  await t.test("duplicate archive IDs fail closed on adjustment and member reads", async () => {
    await pool.query(`UPDATE app_state SET data=jsonb_set(data,'{customers}',(data->'customers') || (data->'customers'->0)) WHERE id='main'`);
    error(await save({ expectedVersion: 5 }), 409, "STORED_VALUE_CUSTOMER_AMBIGUOUS");
    status(await request(mini, await session(miniId)), 409);
    assert.equal((await entries("main")).length, 5);
  });
});

test("stored value: manual order payments and approvals are atomic on isolated PostgreSQL", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const { pool, admin, request, member, data, blocked } = await startFixture(t, fixture => {
    Object.assign(fixture, paymentProofFixture().state);
    fixture.customers.push({ id: "alternate", name: "另一个客户", wechat: "another_contact" });
    const order = fixture.orders[0];
    order.payments.push({
      id: "receipt", amount: 250, verificationStatus: "verified", type: "balance", time: "2026-11-26T10:00:00",
      channel: order.paymentChannel, account: order.paymentAccount, paymentMethodId: order.paymentMethodId,
      paymentMethodName: order.paymentMethodName, recordSource: "finance", proof: ["/uploads/original-proof.png"],
      recordedBy: "pricing-editor", verifiedBy: "finance-reviewer", verifiedAt: "2026-11-26T11:00:00",
    });
    fixture.stock.push({ ...fixture.stock[0], id: "second-fish", code: "SECOND" });
    fixture.orders.push({ ...order, id: "second", orderNo: "SO-SECOND", payments: [],
      items: [{ ...order.items[0], stockItemId: "second-fish", fishCode: "SECOND", price: 49.99 }] });
  });
  const { login, list, submit, review } = storedValueApi({ admin, request });
  const owner = await login("pricing-editor"), other = await login("other-owner"), finance = await login("finance-reviewer");
  const orderId = "proof-order", customerId = "proof-customer", mini = await member(customerId);
  const api = "/api/orders/stored-value";
  const getQuote = (token = owner, id = orderId) => request(api + "?orderId=" + id, token);
  const quote = async (id = orderId) => ok(await getQuote(owner, id));
  const balance = async () => ok(await request("/api/mini/membership", mini)).membership.storedValue;
  const payments = async () => (await data()).orders[0].payments;
  const debit = (q, amountFen) => ({
    mutationId: randomUUID(), customerId, amountFen, orderId: q.orderId, expectedVersion: q.account.version, snapshot: q.snapshot,
  });
  const change = (kind, amountFen, expectedVersion) => submit({ customerId, kind, amountFen, expectedVersion, reason: "测试" }, finance);
  const assertPayment = (payment, id, amount) => {
    const expected = {
      id: "sv_" + id, channel: "stored_value", type: "balance", amount, paymentMethodId: "stored_value",
      paymentMethodName: "储值抵扣", account: "会员储值余额", recordSource: "stored_value",
      storedValueRequestId: id, verificationStatus: "verified",
    };
    for (const [field, value] of Object.entries(expected)) assert.equal(payment[field], value, field);
  };

  await t.test("the owner and administrator see the outstanding amount; neither opening nor viewing debits the order", async () => {
    const before = await payments(), initial = await quote();
    assert.equal(initial.account, null);
    assert.equal(initial.outstandingFen, 75000);
    assert.equal(initial.maxFen, 0);
    const opening = ok(await change("open", 30001, 0)).request;
    assert.equal((await quote()).maxFen, 0);
    ok(await review(opening.id));
    const q = await quote();
    assert.equal(q.orderNo, "SO-PROOF-TEST");
    assert.equal(q.customerId, customerId);
    assert.equal(q.outstandingFen, 75000);
    assert.equal(q.maxFen, 30001);
    assert.deepEqual(q.account, { enabled: true, version: 1, balanceFen: 30001 });
    assert.deepEqual(ok(await getQuote(admin)), q);
    for (const [token, code] of [[null, 401], [mini, 401], [other, 403], [finance, 403]]) {
      status(await getQuote(token), code);
      status(await request(api, token, debit(q, 1)), code);
    }
    for (const invalid of [{ amountFen: 0 }, { amountFen: 1.1 }, { snapshot: "" }, { orderNo: q.orderNo },
      { action: "approve" }, { kind: "order" }, { expectedVersion: undefined }]) {
      status(await request(api, owner, { ...debit(q, 1), ...invalid }), 400);
    }
    for (const conflict of [{ amountFen: 30002 }, { expectedVersion: 0 }, { snapshot: "0".repeat(64) },
      { customerId: "another" }]) {
      status(await request(api, owner, { ...debit(q, 1), ...conflict }), 409);
    }
    assert.deepEqual(await payments(), before);
    assert.deepEqual(await balance(), { balanceFen: 30001 });
  });

  await t.test("platform payments, closed orders and unverified amounts cannot use stored value", async () => {
    const original = (await data()).orders[0];
    const setOrder = order => pool.query("UPDATE app_state SET data=jsonb_set(data,'{orders,0}',$1::jsonb) WHERE id='main'", [JSON.stringify(order)]);
    try {
      for (const change of [
        { source: "平台下单" }, { paymentChannel: "xianyu" }, { status: "completed" }, { status: "cancelled" },
        { paymentClaims: [{ id: "proof", status: "pending", amount: 10 }] },
        ...["balance", "refund"].map(type => ({ payments: [...original.payments, { id: "hold", type, amount: 1, verificationStatus: "pending" }] })),
      ]) {
        await setOrder({ ...original, ...change });
        const q = await quote();
        assert.equal(q.maxFen, 0);
        assert.ok(q.blockedReason);
        status(await request(api, owner, debit(q, 1)), 409);
      }
    } finally { await setOrder(original); }
    assert.equal((await quote()).pending, false);
    assert.deepEqual(await balance(), { balanceFen: 30001 });
  });

  await t.test("unapproved, rejected and stale orders never move funds; customer and order share the pending lock", async () => {
    const before = await payments(), q = await quote(), fields = debit(q, 30000);
    const pending = ok(await request(api, owner, fields)).request;
    assert.equal(pending.status, "pending");
    assert.equal(pending.kind, "order");
    assert.equal(pending.orderId, orderId);
    assert.equal(pending.orderNo, q.orderNo);
    assert.equal(pending.beforeFen, 30001);
    assert.equal(pending.afterFen, 1);
    assert.deepEqual(ok(await request(api, owner, fields)).request, pending);
    status(await request(api, owner, { ...fields, amountFen: 1 }), 409);
    status(await request(api, owner, debit(q, 1)), 409);
    status(await change("recharge", 1, 1), 409);
    assert.ok((await quote()).pending);
    assert.equal((await quote("second")).maxFen, 0);
    status(await review(pending.id, finance), 403);
    assert.deepEqual(await balance(), { balanceFen: 30001 });
    assert.deepEqual(await payments(), before);
    // A concurrent price change while the reviewer waits must invalidate their approval even if funds still suffice.
    const [stale] = await blocked([() => review(pending.id)], client =>
      client.query("UPDATE app_state SET data=jsonb_set(data, '{orders,0,discount}', '0.01') WHERE id='main'"));
    status(stale, 409);
    const rejected = ok(await review(pending.id, admin, { action: "reject", note: "应收已变更" })).request;
    assert.equal(rejected.status, "rejected");
    assert.equal(ok(await request(api, owner, fields)).request.status, "rejected");
    status(await request(api, owner, debit(q, 30000)), 409);
    assert.equal((await quote()).outstandingFen, 74999);
    assert.deepEqual(await payments(), before);
    assert.deepEqual(await balance(), { balanceFen: 30001 });
  });

  await t.test("order and balance commit together, retrying and racing approvals cannot double charge", async () => {
    const fields = debit(await quote(), 30000), pending = ok(await request(api, owner, fields)).request;
    // Fail each write in turn, including failure after both ledger and order have been written.
    for (const [table, check] of [
      ["app_state", "jsonb_array_length(data #> '{orders,0,payments}') <= 1"],
      ["customer_stored_value_entries", "version < 2"],
      ["customer_stored_value_requests", "kind <> 'order' OR status <> 'approved'"],
    ]) {
      await pool.query(`ALTER TABLE ${table} ADD CONSTRAINT fail_debit CHECK (${check})`);
      try {
        const result = await review(pending.id);
        status(result, 503);
        assert.equal(result.body.code, "STORED_VALUE_UNAVAILABLE");
        assert.equal((await list()).requests.find(item => item.id === pending.id).status, "pending");
        assert.deepEqual(await balance(), { balanceFen: 30001 });
        assert.equal((await payments()).length, 1);
      } finally {
        await pool.query(`ALTER TABLE ${table} DROP CONSTRAINT fail_debit`);
      }
    }
    const reviews = await blocked([() => review(pending.id), () => review(pending.id)]);
    assert.deepEqual(reviews.map(row => row.status).sort(), [200, 409]);
    assert.equal(ok(await request(api, owner, fields)).request.status, "approved");
    const rows = await payments();
    assert.equal(rows.length, 2);
    assertPayment(rows[1], pending.id, 300);
    assert.deepEqual(await balance(), { balanceFen: 1 });
    const q = await quote();
    assert.equal(q.outstandingFen, 44999);
    assert.equal(q.maxFen, 1);
    assert.equal(q.account.version, 2);
  });

  await t.test("only the unpaid remainder can be offset; a fully stored-value payment needs no second receipt", async () => {
    const topUp = ok(await change("recharge", 50000, 2)).request;
    assert.deepEqual(await balance(), { balanceFen: 1 });
    assert.equal((await quote()).maxFen, 0);
    ok(await review(topUp.id));
    const q = await quote();
    assert.equal(q.maxFen, 44999);
    status(await request(api, owner, debit(q, 45000)), 409);
    const remainder = ok(await request(api, owner, debit(q, q.maxFen))).request;
    ok(await review(remainder.id));
    assert.deepEqual(await balance(), { balanceFen: 5002 });
    assertPayment((await payments())[2], remainder.id, 449.99);
    assert.equal((await quote()).outstandingFen, 0);
    assert.equal((await quote()).maxFen, 0);
    assert.equal(orderCompletionFinancialCheck((await data()).orders[0], 999.99).canComplete, true);

    const second = await quote("second");
    assert.equal(second.maxFen, 4999);
    const full = ok(await request(api, owner, debit(second, second.maxFen))).request;
    assert.equal((await data()).orders[1].payments.length, 0);
    status(await request("/api/orders/delete", admin, { orderId: "second" }), 409);
    ok(await review(full.id));
    const settled = (await data()).orders[1];
    assert.equal(settled.payments.length, 1);
    assertPayment(settled.payments[0], full.id, 49.99);
    assert.equal(orderCompletionFinancialCheck(settled, 49.99).canComplete, true);
    assert.deepEqual(await balance(), { balanceFen: 3 });
    assert.deepEqual((await list()).accounts, [{ customerId, version: 5, enabled: true, balanceFen: 3 }]);
  });

  await t.test("ordinary finance, order deletion and state patch routes cannot create, edit or remove stored-value receipts", async () => {
    const { orders } = await data();
    const payment = orders[0].payments[1];
    const reject = async (route, body, expectedCode) => {
      const result = await request(route, admin, body);
      assert.ok(result.status >= 400 && result.status < 500, JSON.stringify(result.body));
      if (expectedCode) assert.equal(result.body.code, expectedCode, JSON.stringify(result.body));
    };
    await reject("/api/orders/payment", { orderId, action: "add", payment: { ...payment, id: "sv_" + randomUUID() } },
      "STORED_VALUE_APPROVAL_REQUIRED");
    await reject("/api/orders/payment", { orderId, action: "verify", paymentId: payment.id }, "STORED_VALUE_APPROVAL_REQUIRED");
    await reject("/api/orders/new-customer/customer", {
      orderId, expectedCustomerId: customerId, expectedApprovalVersion: 0, customerId: "alternate",
    }, "STORED_VALUE_ORDER_LOCKED");
    await reject("/api/orders/payment", { orderId, action: "update", payment: { ...payment, amount: 1 } });
    await reject("/api/orders/payment", { orderId, action: "delete", paymentId: payment.id });
    await reject("/api/orders/delete", { orderId: "second" });
    const overview = ok(await request("/api/finance/overview?siteId=nanjing", finance));
    const target = overview.orders.find(order => order.id === orderId).payments.find(item => item.id === payment.id);
    assert.equal(target.canVoid, false);
    assert.equal(target.canCorrect, false);
    assert.equal(target.channel, "stored_value");
    assert.equal(target.storedValueRequestId, payment.storedValueRequestId);
    await reject("/api/orders/payment-correction", {
      orderId, paymentId: payment.id, action: "void", mode: "retract", reason: "尝试撤销储值",
      clientMutationId: randomUUID(), expectedToken: target.correctionToken,
    }, "PAYMENT_CORRECTION_ACTION");
    const altered = structuredClone(orders);
    altered[0].payments.splice(1, 1);
    await reject("/api/state/patch", { patch: { orders: altered }, basePatch: { orders } });
    assert.deepEqual((await data()).orders, orders);
    assert.deepEqual(await balance(), { balanceFen: 3 });
  });
});

test("fish analysis: vision probe, private media, receipts, races and account isolation", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const { pool, admin, request, member, data } = await startFixture(t, null, true);
  const path = "/api/mini/fish-analysis", settings = "/api/fish-analysis/settings";
  const user = await member("main"), other = await member("peer"), guest = await member(null, { role: null });
  const staff = ok(await request("/api/auth/login", null, { username: "pricing-editor", password: PRICING_TEST_PASSWORD })).token;
  const get = async (suffix = "", token = user) => ok(await request(path + suffix, token));
  const set = async body => ok(await request(settings, admin, body)).settings;
  const initial = await set();
  assert.equal(initial.price, 50);
  assert.equal(initial.enabled, false);
  assert.equal((await get("/offer", null)).offer.enabled, false);
  status(await request(settings), 401);
  status(await request(settings, staff), 403);
  status(await request(settings, user), 401);
  status(await request(path, admin), 401);
  status(await request(path, guest), 403);
  status(await request(path, user, {}), 409);
  status(await request(settings, admin, { action: "save", enabled: true, price: 50, revision: 0 }), 409);
  status(await request(settings, admin, { action: "save", enabled: false, price: 0, revision: 0 }), 400);
  const apiKey = randomBytes(32).toString("hex");
  const linked = await set({ action: "connect", apiKey, revision: 0 });
  assert.equal(linked.configured, true);
  assert.equal(linked.enabled, false);
  const encrypted = (await pool.query("SELECT credential FROM fish_analysis_settings")).rows[0].credential;
  assert.ok(encrypted && !encrypted.includes(apiKey));
  assert.equal(JSON.stringify(await data()).includes(apiKey), false);
  const opened = await set({ action: "save", enabled: true, price: 50, revision: linked.revision });
  status(await request(settings, admin, { action: "remove", revision: linked.revision }), 409);
  assert.equal((await get("/offer", null)).offer.enabled, true);
  const deposit = async (customerId, points) => pool.query(`INSERT INTO mini_customer_point_gifts
    (state_id,mutation_id,customer_id,points,reason,granted_by,granted_by_id)
    VALUES ('main',$1,$2,$3,'fixture','test','test')`, [randomUUID(), customerId, points]);
  await deposit("main", 250);
  const screen = await get();
  assert.equal(screen.points, 250);
  const photo = (await run("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=480x320", "-frames:v", "1",
    "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1"], { encoding: "buffer" })).stdout.toString("base64");
  const clip = (await run("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=480x320:r=12",
    "-t", "3", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"],
  { encoding: "buffer" })).stdout.toString("base64");
  const { price, revision, consentVersion } = screen.offer;
  const build = (changes = {}) => ({ requestId: randomUUID(), bindingKey: screen.bindingKey, consentVersion, price,
    revision, consent: true, files: [photo], kind: "photo", species: "黄吊", symptoms: "尾鳍边缘缺口，偶尔急喘", ...changes });
  for (const [change, expected] of [
    [{ consent: false }, 409], [{ price: 1 }, 409], [{ revision: 0 }, 409], [{ customerId: "peer" }, 400],
    [{ bindingKey: "f".repeat(64) }, 409], [{ files: ["https://invalid.example/1"] }, 400],
    [{ files: [Buffer.alloc(72).toString("base64")] }, 415], [{ symptoms: "电话 13800000000" }, 400],
  ]) status(await request(path, user, build(change)), expected);
  status(await request(path, other, build({ bindingKey: (await get("", other)).bindingKey })), 409);
  const once = build({ symptoms: "等待，尾鳍有缺口，偶尔急喘" });
  const launched = request(path, user, once);
  const waitForStart = async id => {
    for (let i = 0; i < 80; i++) {
      if ((await pool.query("SELECT 1 FROM mini_fish_cases WHERE request_id=$1 AND status='pending'", [id])).rowCount) return;
      await sleep(25);
    }
    assert.fail("no pending analysis");
  };
  await waitForStart(once.requestId);
  assert.equal((await get()).points, 250);
  status(await request(path, user, once), 429);
  const first = ok(await launched);
  assert.equal(first.result.report.urgent, true);
  assert.equal(first.result.charged, 50);
  assert.equal(first.points, 200);
  const retry = ok(await request(path, user, once));
  assert.equal(retry.repeated, true);
  assert.equal(retry.points, 200);
  assert.equal(ok(await request(path, user, { ...once, requestId: randomUUID() })).result.id, once.requestId);
  status(await request(path, user, { ...once, symptoms: "变更内容" }), 409);
  const detail = "?id=" + once.requestId;
  assert.deepEqual((await get(detail)).result, first.result);
  status(await request(path + detail, other), 404);
  status(await request(path + "/delete", other, { bindingKey: (await get("", other)).bindingKey, requestId: once.requestId }), 404);
  assert.equal((await get("", other)).history.length, 0);
  assert.equal((await get()).history.length, 1);
  const history = () => request("/api/mini/points-history?direction=out", user).then(ok);
  assert.equal((await history()).entries[0].kind, "analysis");
  assert.equal((await history()).entries[0].points, -50);
  assert.equal(ok(await request("/api/mini/points-shop", user)).points, 200);
  assert.equal(ok(await request("/api/mini/membership", user)).membership.points, 200);
  const video = ok(await request(path, user, build({ kind: "video", files: [clip], symptoms: "视频中有蹭缸" })));
  assert.equal(video.result.status, "completed");
  assert.equal(video.points, 150);
  const unclear = ok(await request(path, user, build({ symptoms: "模糊不清" })));
  assert.equal(unclear.result.status, "insufficient");
  assert.equal(unclear.result.charged, 0);
  for (const symptoms of ["模型故障", "空白回答"]) status(await request(path, user, build({ symptoms })), 503);
  assert.equal((await get()).points, 150);
  const racing = build({ symptoms: "等待期间调价" });
  const repriced = request(path, user, racing);
  await waitForStart(racing.requestId);
  const changed = await set({ action: "save", enabled: true, price: 60, revision: opened.revision });
  status(await repriced, 409);
  assert.equal((await get()).points, 150);
  const quote = { price: 60, revision: changed.revision };
  const noMoney = build({ ...quote, symptoms: "等待期间余额变化" });
  const spent = request(path, user, noMoney);
  await waitForStart(noMoney.requestId);
  await pool.query("UPDATE mini_customer_point_gifts SET points=100 WHERE customer_id='main'");
  status(await spent, 409);
  assert.equal((await get()).points, 0);
  await deposit("main", 150);
  const deletion = { requestId: once.requestId, bindingKey: screen.bindingKey };
  assert.equal(ok(await request(path + "/delete", user, deletion)).deleted, true);
  status(await request(path + detail, user), 410);
  assert.equal((await get()).points, 150);
  assert.equal((await history()).entries.length, 2);
  await pool.query(`ALTER TABLE mini_fish_reports ADD CONSTRAINT fixture_failure CHECK(species <> 'fault')`);
  status(await request(path, user, build({ ...quote, species: "fault", symptoms: "写入异常" })), 503);
  assert.equal((await get()).points, 150);
  const switched = build({ ...quote, symptoms: "等待期间换绑" });
  const rebound = request(path, user, switched);
  await waitForStart(switched.requestId);
  await pool.query("UPDATE mini_memberships SET reviewed_at=clock_timestamp(),customer_id='target' WHERE customer_id='main'");
  status(await rebound, 409);
  assert.equal((await get()).history.length, 0);
  status(await request(path + "?id=" + video.result.id, user), 404);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM mini_fish_cases WHERE status='completed'")).rows[0].n, 2);
  const summary = (await pool.query("SELECT * FROM mini_fish_cases")).rows;
  assert.ok(!JSON.stringify(summary).includes(photo.slice(4, 90)));
  assert.ok(!JSON.stringify(summary).includes("等待期间"));
  const removed = await set({ action: "remove", revision: changed.revision });
  assert.equal(removed.enabled, false);
  assert.equal(removed.configured, false);
  ok(await request("/api/mini/account/delete", user, {}));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM mini_fish_reports")).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM mini_fish_cases WHERE status='completed'")).rows[0].n, 2);
});
