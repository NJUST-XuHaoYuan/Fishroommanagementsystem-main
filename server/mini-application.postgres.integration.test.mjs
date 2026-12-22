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
import { MINI_AUTH_SCHEMA } from "./miniprogram-auth.mjs";
import { PRICING_TEST_PASSWORD, stockPricingFixture } from "./test-support/stock-pricing-fixture.mjs";

// FISHROOM_TEST_REAL_POSTGRES=1 node --test server/mini-application.postgres.integration.test.mjs
// Only the disposable database below is used. Simulate WeChat sessions locally.
const run = promisify(execFile);
const appId = "wx0000000000000001";
const mini = "/api/mini/membership";
const manage = "/api/customers/mini-memberships";
const detail = ref => `${manage}?reference=${ref}&detail=1`;
const form = { name: "鱼友", phone: "13800000000", wechat: "Test_Fish", address: "南京市测试路1号", privacyVersion: "2026-12-15" };
const original = { id: "original", name: "客户原名", phone: "+86 138-0000-0000", wechat: "test_fish", address: "原有地址", notes: "PRIVATE_NOTES" };
function expect(result, status = 200) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  assert.equal(result.body.ok, status === 200);
  return result.body;
}

async function startFixture(t) {
  const tag = `fishroom-application-qa-${randomUUID()}`, password = randomUUID();
  const uploads = await mkdtemp(join(tmpdir(), "fishroom-application-qa-"));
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
    "-e", `POSTGRES_PASSWORD=${password}`, "-e", "POSTGRES_USER=qa", "-e", "POSTGRES_DB=application_qa",
    "-p", "127.0.0.1::5432", "postgres:16-alpine"]);
  created = true;
  const published = (await run("docker", ["port", tag, "5432/tcp"])).stdout.trim();
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const db = `postgresql://qa:${password}@${published}/application_qa`;
  pool = new pg.Pool({ connectionString: db, connectionTimeoutMillis: 2000 });
  for (let n = 0; ; n++) {
    try { await pool.query("SELECT 1"); break; }
    catch (error) { if (n >= 100) throw error; await sleep(100); }
  }
  const fixture = structuredClone(stockPricingFixture.state);
  fixture.customers = [
    original,
    { id: "phone", name: "同一手机号", phone: form.phone },
    { id: "occupied", name: "已绑定微信", wechat: "TEST_FISH" },
    { id: "similar", name: form.name, phone: "13800000001", wechat: "test_fish2" },
  ];
  fixture.orders = []; fixture.shipments = []; fixture.operationLogs = [];
  await pool.query("CREATE TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("INSERT INTO app_state(id,data) VALUES ('main',$1::jsonb)", [JSON.stringify(fixture)]);
  const data = async () => (await pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data;

  // Start from the previous schema to exercise an upgrade with a real pending row.
  await pool.query(MINI_AUTH_SCHEMA);
  await pool.query(`CREATE TABLE mini_memberships (
    mini_customer_id uuid PRIMARY KEY REFERENCES mini_customers(id) ON DELETE CASCADE,
    state_id text NOT NULL, reference text NOT NULL UNIQUE, name text NOT NULL, existing_customer boolean,
    consent_version text NOT NULL, status text NOT NULL CHECK (status IN ('pending','active','rejected')),
    customer_id text, created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz, reviewed_by text,
    CHECK ((status = 'active') = (customer_id IS NOT NULL)))`);
  async function applicant(application = appId) {
    const id = randomUUID(), token = `mfs_${randomBytes(32).toString("base64url")}`;
    await pool.query("INSERT INTO mini_customers(id,app_id,identity_hash,consent_version) VALUES($1,$2,$3,'qa')", [id, application, randomUUID()]);
    await pool.query("INSERT INTO mini_customer_sessions(token_hash, customer_id, expires_at) VALUES ($1,$2,now()+interval '1 hour')",
      [createHash("sha256").update(token).digest("hex"), id]);
    return { id, token };
  }
  const legacy = await applicant(), foreign = await applicant("wx0000000000000002");
  await pool.query(`INSERT INTO mini_memberships(mini_customer_id,state_id,reference,name,consent_version,status,customer_id)
    VALUES ($1,'main','AAAAAAAAAAAAAAAA','历史申请','2026-12-11','pending',null),
           ($2,'main','BBBBBBBBBBBBBBBB','PRIVATE_FOREIGN','2026-12-11','pending',null),
           ($3,'main','CCCCCCCCCCCCCCCC','已绑定','2026-12-11','active','occupied'),
           ($4,'other','DDDDDDDDDDDDDDDD','PRIVATE_OTHER_STATE','2026-12-11','pending',null)`,
  [legacy.id, foreign.id, (await applicant()).id, (await applicant()).id]);

  const socket = createServer();
  await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  child = spawn(process.execPath, [fileURLToPath(new URL("./local-server.mjs", import.meta.url))], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "test",
      HOST: "127.0.0.1", PORT: String(port), DATABASE_URL: db, AUTH_SESSION_SECRET: randomUUID(),
      WECHAT_MINIPROGRAM_APP_ID: appId, UPLOAD_DIR: uploads, FISHROOM_DISABLE_BACKGROUND_TASKS: "true", TRANSCODE_VIDEO_UPLOADS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  for (let n = 0; n < 150 && !output.includes("Local Fishroom API/static server:"); n++) {
    assert.equal(child.exitCode, null, output);
    await sleep(50);
  }
  assert.match(output, /Local Fishroom API\/static server:/);

  async function request(path, token, body) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: body === undefined ? "GET" : "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    const result = { status: response.status, body: await response.json() };
    if (path.startsWith(manage) || path.startsWith(mini)) {
      if (response.ok) assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      assert.doesNotMatch(JSON.stringify(result.body), /PRIVATE_|mfs_|identity_hash|openid/i);
    }
    return result;
  }
  const login = async role => expect(await request("/api/auth/login", null, {
    username: `pricing-${role}`, password: PRICING_TEST_PASSWORD,
  })).token;
  const review = (id, token, body) => request(`${manage}/${id}/review`, token, body);
  async function assertContactsCleared(id) {
    const { rows } = await pool.query(`SELECT application_wechat, application_phone, application_address
      FROM mini_memberships WHERE mini_customer_id = $1`, [id]);
    assert.deepEqual(rows, [{ application_wechat: null, application_phone: null, application_address: null }]);
  }
  return { admin: await login("admin"), sales: await login("editor"), viewer: await login("viewer"),
    applicant, legacy, foreign, request, review, data, assertContactsCleared };
}

test("membership registration and candidate matching with isolated PostgreSQL and HTTP", {
  skip: process.env.FISHROOM_TEST_REAL_POSTGRES !== "1", timeout: 120000,
}, async t => {
  const { admin, sales, viewer, applicant, legacy, foreign, request, review, data, assertContactsCleared } = await startFixture(t);
  const lookup = async ref => expect(await request(detail(ref), sales)).applications;
  const apply = async (user, body = form) => {
    const { membership } = expect(await request(mini, user.token, body));
    assert.equal(membership.status, "pending");
    assert.match(membership.reference, /^[A-F0-9]{16}$/);
    assert.deepEqual(membership, { status: "pending", name: body.name, reference: membership.reference, points: 0, entries: [] });
    return membership.reference;
  };

  await t.test("unmodified clients and applications already pending before the migration remain reviewable", async () => {
    const [previous] = await lookup("AAAAAAAAAAAAAAAA");
    assert.equal(previous.id, legacy.id);
    assert.deepEqual([previous.phone, previous.wechat, previous.address, previous.matches], ["", "", "", []]);
    expect(await review(legacy.id, admin, { action: "reject" }));
    for (const body of [
      { name: "旧版", privacyVersion: "2026-12-11" },
      { name: "更早版本", privacyVersion: "2026-12-10", existingCustomer: true },
    ]) {
      const user = await applicant(), reference = await apply(user, body);
      const [item] = await lookup(reference);
      assert.equal(item.existingCustomer, body.existingCustomer ?? null);
      assert.equal(item.matches.length, 0);
      expect(await review(user.id, admin, { action: "reject", reference }));
    }
  });

  await t.test("the stored-value notice retains contact validation and the reference guard", async () => {
    const user = await applicant();
    const updated = { ...form, privacyVersion: "2026-12-22" };
    expect(await request(mini, user.token, { ...updated, phone: "" }), 400);
    const reference = await apply(user, updated);
    expect(await review(user.id, admin, { action: "reject" }), 409);
    expect(await review(user.id, admin, { action: "reject", reference }));
  });

  await t.test("a valid mini session, fresh consent, four bounded fields and valid contact formats are required", async () => {
    const user = await applicant();
    for (const token of [null, admin, foreign.token]) expect(await request(mini, token, form), 401);
    for (const invalid of [
      { name: "" }, { phone: " " }, { wechat: null }, { address: undefined }, { name: "鱼".repeat(61) },
      { wechat: "a".repeat(65) }, { address: "路".repeat(301) }, { address: "测试\u0000" },
      { phone: 13800000000 }, { phone: "1380000" }, { phone: "+86 1234567890" }, { wechat: "a b" },
      { privacyVersion: "2026-12-11" }, { privacyVersion: "2026-12-10", existingCustomer: false },
      { privacyVersion: undefined }, { customerId: original.id }, { status: "active" }, { matches: [] },
    ]) expect(await request(mini, user.token, { ...form, ...invalid }), 400);
    assert.equal(expect(await request(mini, user.token)).membership, null);
  });

  await t.test("contact details and candidate IDs are scoped to a single pending reference and authorized staff", async () => {
    const user = await applicant(), reference = await apply(user);
    for (const token of [null, user.token]) expect(await request(detail(reference), token), 401);
    expect(await request(detail(reference), viewer), 403);
    expect(await request(manage, viewer), 403);
    expect(await request(`${manage}?detail=1`, sales), 400);
    expect(await request(detail(reference) + "&reference=BBBBBBBBBBBBBBBB", sales), 400);
    for (const ref of ["BBBBBBBBBBBBBBBB", "CCCCCCCCCCCCCCCC", "DDDDDDDDDDDDDDDD"]) {
      assert.deepEqual(await lookup(ref), []);
    }
    for (const path of [manage, `${manage}?reference=${reference}`]) {
      const { applications } = expect(await request(path, sales));
      assert.equal(applications.length, 1);
      assert.equal(applications[0].matchCount, 3);
      assert.deepEqual(Object.keys(applications[0]).sort(), ["createdAt", "existingCustomer", "id", "matchCount", "name", "reference"]);
    }
    const [item] = await lookup(reference);
    assert.deepEqual([item.name, item.wechat, item.phone, item.address], [form.name, form.wechat, form.phone, form.address]);
    assert.equal(item.matches[0].customerId, original.id);
    assert.deepEqual(Object.fromEntries(item.matches.map(row => [row.customerId, row])), {
      original: { customerId: original.id, fields: ["phone", "wechat"], bound: false },
      phone: { customerId: "phone", fields: ["phone"], bound: false },
      occupied: { customerId: "occupied", fields: ["wechat"], bound: true },
    });
    const { membership } = expect(await request(mini, user.token));
    assert.equal(membership.status, "pending");
    assert.doesNotMatch(JSON.stringify(membership), /phone|wechat|address|match|customerId/i);
    expect(await request("/api/mini/profile", user.token), 403);
    assert.equal(expect(await request(mini, (await applicant()).token)).membership, null);
    expect(await review(user.id, viewer, { action: "link", reference, customerId: original.id }), 403);
    expect(await review(user.id, sales, { action: "create", reference }), 403);
    expect(await review(user.id, sales, { action: "reject", reference }), 403);
    expect(await review(user.id, sales, { action: "link", reference, customerId: "occupied" }), 409);
    expect(await review(user.id, admin, { action: "reject", reference }));
    await assertContactsCleared(user.id);
    assert.deepEqual(await lookup(reference), []);
  });

  await t.test("simultaneous applications persist exactly one complete submission with one reference", async () => {
    const user = await applicant();
    const other = { ...form, wechat: "other_fish", phone: "13900000000", address: "另一份申请地址" };
    const [first, second] = await Promise.all([apply(user), apply(user, other)]);
    assert.equal(first, second);
    const [item] = await lookup(first);
    const winner = item.wechat === form.wechat ? form : other;
    assert.deepEqual([item.wechat, item.phone, item.address], [winner.wechat, winner.phone, winner.address]);
    expect(await review(user.id, admin, { action: "reject", reference: first }));
    await assertContactsCleared(user.id);
  });

  await t.test("matching does not auto-link, duplicate submissions cannot change pending details, manual linking keeps an existing profile", async () => {
    const before = (await data()).customers;
    const user = await applicant(), reference = await apply(user);
    const duplicate = expect(await request(mini, user.token, { ...form, phone: "13900000000", address: "重复修改" })).membership;
    assert.equal(duplicate.reference, reference);
    assert.equal(duplicate.memberNo, undefined);
    const [record] = await lookup(reference);
    assert.equal(record.address, form.address);
    assert.equal(record.phone, form.phone);
    assert.deepEqual((await data()).customers, before);
    const link = { action: "link", customerId: original.id };
    expect(await review(user.id, sales, link), 409);
    expect(await review(user.id, sales, { ...link, reference }));
    await assertContactsCleared(user.id);
    assert.deepEqual((await data()).customers, before);
    const { profile } = expect(await request("/api/mini/profile", user.token));
    for (const key of ["name", "wechat", "phone", "address"]) assert.equal(profile[key], original[key]);
    const active = expect(await request(mini, user.token)).membership;
    assert.equal(active.status, "active");
    assert.match(active.memberNo, /^MF\d{8}$/);
    assert.equal(expect(await request(mini, user.token)).membership.memberNo, active.memberNo);
    assert.doesNotMatch(JSON.stringify(active), /customerId|openid|member_serial|miniCustomerId|identity_hash/i);
    assert.deepEqual(await lookup(reference), []);
    expect(await review(user.id, admin, { action: "create", reference }), 409);
  });

  await t.test("reapplication changes the reference and only the newly reviewed fields can create one customer", async () => {
    const user = await applicant(), stale = await apply(user);
    expect(await review(user.id, admin, { action: "reject", reference: stale }));
    const updated = { ...form, name: "新申请", phone: "+14155550123", wechat: "New_123", address: "江苏省江阴市新地址1号" };
    const reference = await apply(user, updated);
    assert.notEqual(reference, stale);
    assert.deepEqual(await lookup(stale), []);
    const [item] = await lookup(reference);
    assert.deepEqual(item.matches, []);
    const before = await data();
    for (const action of ["create", "link", "reject"]) {
      expect(await review(user.id, admin, { action, customerId: "phone", reference: stale }), 409);
    }
    assert.deepEqual((await data()).customers, before.customers);
    const { customer } = expect(await review(user.id, admin, { action: "create", reference }));
    await assertContactsCleared(user.id);
    const after = await data();
    assert.equal(after.customers.length, before.customers.length + 1);
    assert.deepEqual(after.customers.find(row => row.id === customer.id), customer);
    const { profile } = expect(await request("/api/mini/profile", user.token));
    for (const key of ["name", "wechat", "phone", "address"]) {
      assert.equal(customer[key], updated[key]);
      assert.equal(profile[key], updated[key]);
    }
    assert.doesNotMatch(JSON.stringify(after.operationLogs), /14155550123|New_123|新地址/);
    assert.deepEqual(await lookup(reference), []);
    expect(await review(user.id, admin, { action: "create", reference }), 409);
    assert.equal((await data()).customers.length, after.customers.length);
    const secondUser = await applicant(), repeated = await apply(secondUser, updated);
    const [second] = await lookup(repeated);
    assert.deepEqual(second.matches, [{ customerId: customer.id, fields: ["phone", "wechat", "name", "address"], bound: true }]);
    expect(await review(secondUser.id, admin, { action: "link", customerId: customer.id, reference: repeated }), 409);
  });
});
