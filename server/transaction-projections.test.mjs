import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { detachedHistory } from "./bio-storage.mjs";
import { lockOrderEdit, readInboxCounts, readShippingPanel, saveFulfillmentEdit, saveOrderEdit } from "./state-projection.mjs";
import { joinInFlight, readDetachedCatalog } from "./public-catalog-read.mjs";
import { PUBLIC_SPECIMEN_HISTORY_SQL } from "./public-specimen-groups.mjs";
import { workbenchOrderLookup } from "./order-shipment-mutation-targets.mjs";
import { readDailyTarget, saveDailyCore } from "./daily-log-storage.mjs";
import { initializeOnce, migrateCoreUploads, readStartupSection, updateStartupSection } from "./startup-state.mjs";

test("database initialization coalesces concurrent callers, limits retries and recovers from transient failure", async () => {
  let clock = 0, calls = 0;
  const initialize = initializeOnce(async () => {
    if (++calls === 1) throw new Error("temporary");
    return "ready";
  }, { now: () => clock, cooldown: 500 });
  const first = initialize();
  assert.equal(first, initialize());
  await assert.rejects(first, /temporary/);
  clock = 499;
  await assert.rejects(initialize(), /temporary/);
  assert.equal(calls, 1);
  clock = 500;
  assert.deepEqual(await Promise.all([initialize(), initialize()]), ["ready", "ready"]);
  clock = 9000;
  assert.equal(await initialize(), "ready");
  assert.equal(calls, 2);
});

test("public concurrent reads coalesce only within one scope and clean up after rejection", async () => {
  const join = joinInFlight();
  let calls = 0;
  const read = async () => ++calls;
  const a = join("site-a.1", read);
  assert.equal(join("site-a.1", read), a);
  assert.deepEqual(await Promise.all([a, join("site-b.1", read), join("site-a.2", read)]), [1,2,3]);
  await assert.rejects(join("site-a.1", async () => { throw new Error("busy"); }));
  assert.equal(await join("site-a.1", read), 4);
});

test("bulk workbench lookup keeps ambiguous IDs and resolves authoritative order site", () => {
  const shipment = { id: "s", orderId: "a", siteId: "jiangyin" };
  const order = { id: " a", siteId: "nanjing" };
  const state = { orders: [order], shipments: [shipment] };
  assert.equal(workbenchOrderLookup(state)(shipment), order);
  assert.throws(() => workbenchOrderLookup({ ...state, orders: [order, { id: "a" }] })(shipment), { statusCode: 409 });
  assert.throws(() => workbenchOrderLookup({ ...state, shipments: [shipment, { id: " s" }] })(shipment), { statusCode: 409 });
  assert.throws(() => workbenchOrderLookup({ ...state, orders: [] })(shipment), { statusCode: 404 });
});

const connectionString = process.env.FISHROOM_BIO_TEST_DATABASE_URL;
const skip = !detachedHistory || !connectionString;
async function isolated(t) {
  const url = new URL(connectionString);
  assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.includes("test") && !url.search);
  const schema = "perf_test_" + randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema + " -c statement_timeout=10000", max: 4 });
  await pool.query("CREATE SCHEMA " + schema);
  t.after(async () => {
    try { await pool.query("DROP SCHEMA " + schema + " CASCADE"); }
    finally { await pool.end(); }
  });
  await pool.query(`CREATE TABLE app_state (id text PRIMARY KEY, revision bigint NOT NULL DEFAULT 1, data jsonb, updated_at timestamptz);
    CREATE TABLE app_bio_records (state_id text, position bigint, record jsonb, PRIMARY KEY(state_id,position));
    CREATE FUNCTION inc() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN NEW.revision = OLD.revision+1; RETURN NEW; END; $$;
    CREATE TRIGGER rev BEFORE UPDATE ON app_state FOR EACH ROW EXECUTE FUNCTION inc()`);
  return pool;
}

test("startup projects only declared fields and updates the registry without replacing unrelated data", { skip }, async t => {
  const pool = await isolated(t);
  const db = await pool.connect();
  const original = {
    stock: [{ id: "stock" }], orders: [{ id: "sale" }], products: [{ id: "p", publicVisible: false }],
    personnel: [{ id: "user" }], personnelPrivateAttachments: [], _personnelSchemaVersion: 3,
    _publicCatalogPolicySchemaVersion: 1, _siteSchemaVersion: 4, sites: [{ id: "nanjing" }],
    tankGroups: [{ id: "g" }], logs: [{ id: "l", tankGroupId: "g" }],
  };
  try {
    await db.query("INSERT INTO app_state (id,data) VALUES ('main',$1)", [original]);
    await db.query("BEGIN");
    assert.equal(await readStartupSection(db, "missing", "sites"), null);
    for (const [section, keys] of Object.entries({
      sites: ["sites", "_siteSchemaVersion"], catalog: ["_publicCatalogPolicySchemaVersion", "products", "publicCatalogPolicy"],
      profiles: ["_personnelSchemaVersion"], daily: ["logs", "tankGroups"],
      sensitive: ["personnel", "personnelProfileRequests", "_personnelSensitiveEncryptionKid"],
      attachments: ["personnel", "personnelProfileRequests", "personnelPrivateAttachments", "_personnelPrivateAttachmentEncryptionKid"],
    })) {
      const part = await readStartupSection(db, "main", section);
      assert.deepEqual(part, Object.fromEntries(keys.map(key => [key, original[key] ?? null])));
    }
    await assert.rejects(readStartupSection(db, "main", "orders"), /Unknown/);
    await assert.rejects(updateStartupSection(db, "main", "attachments", { orders: [] }), /Invalid/);
    const patch = { personnelPrivateAttachments: [{ id: "a" }], _personnelPrivateAttachmentEncryptionKid: "example" };
    await updateStartupSection(db, "main", "attachments", patch);
    await updateStartupSection(db, "main", "sensitive", { personnel: [] });
    await db.query("COMMIT");
    const { rows: [row] } = await db.query("SELECT data FROM app_state");
    assert.deepEqual(row.data, { ...original, ...patch, personnel: [] });
  } finally {
    await db.query("ROLLBACK").catch(() => {});
    db.release();
  }
});

test("media conversion cannot overwrite a concurrent sale and skips rows with no convertible media", { skip }, async t => {
  const pool = await isolated(t);
  const initial = { stock: [{ id: "a" }], orders: [], local: "/uploads/legacy.jpg", note: "data without media" };
  await pool.query("INSERT INTO app_state (id,data) VALUES ('main',$1)", [initial]);
  let calls = 0;
  assert.equal(await migrateCoreUploads(pool, "main", false, () => assert.fail("unexpected conversion")), false);
  assert.equal(await migrateCoreUploads(pool, "main", true, async value => {
    if (++calls === 1) {
      await pool.query(`UPDATE app_state SET data=data||'{"orders":[{"id":"new"}]}'::jsonb WHERE id='main'`);
    }
    return { ...value, local: "converted" };
  }), true);
  assert.equal(calls, 2);
  const read = async () => (await pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data;
  assert.deepEqual(await read(), { ...initial, orders: [{ id: "new" }], local: "converted" });
  await pool.query("UPDATE app_state SET data=data||$1::jsonb", [{ nested: ["data:image/png;base64,AA=="] }]);
  assert.equal(await migrateCoreUploads(pool, "main", false, async value => ({ ...value, nested: ["ready"] })), true);
  assert.deepEqual((await read()).nested, ["ready"]);
  await pool.query("UPDATE app_state SET data=data||$1::jsonb", [{ local: "/uploads/other.jpg" }]);
  const before = await read();
  await assert.rejects(migrateCoreUploads(pool, "main", true, async () => {
    await pool.query("UPDATE app_state SET updated_at=now() WHERE id='main'");
    return { orders: [] };
  }), /数据已变化/);
  assert.deepEqual(await read(), before);
});

test("the badge reads only this recipient, preserving ties and every site but no order details", { skip }, async t => {
  const pool = await isolated(t);
  const notifications = ["\tqa ", "OTHER", "ｑａ", "qa", "QA", "qa\u3000"].map((recipientUsername, i) => ({ recipientUsername, id: i }));
  const state = { personnel: [{ id: "operator" }], sites: [{ id: "north" }], notifications,
    orders: [{ id: "123", siteId: "north", payments: [{ amount: 123 }] }, { id: "123", siteId: "south" }],
    customers: [{ id: "private" }] };
  await pool.query("INSERT INTO app_state (id,data) VALUES ('main',$1)", [state]);
  const badge = await readInboxCounts(pool, "main", " qa ");
  assert.deepEqual(badge, { personnel: state.personnel, sites: state.sites,
    notifications: [notifications[0],notifications[3],notifications[5]],
    orders: [{ id: "123", siteId: "north" }, { id: "123", siteId: "south" }] });
  assert.deepEqual((await readInboxCounts(pool, "main", "missing")).notifications, []);
});

test("daily create, edit and delete preserve order and unrelated arrays; a rollback restores log and bounded audit", { skip }, async t => {
  const pool = await isolated(t);
  const db = await pool.connect();
  try {
    await db.query("INSERT INTO app_state (id,data) VALUES ('main',$1)", [{ logs: [{ id: "first" }],
      operationLogs: [1,2,3,4,5], privateData: "untouched" }]);
    const read = async () => (await db.query("SELECT data FROM app_state")).rows[0].data;
    for (const [mode, item, logs, audit] of [
      ["create", { id: "target" }, [{ id: "first" }, { id: "target" }], ["create", 1, 2]],
      ["update", { id: "target", text: "edit" }, [{ id: "first" }, { id: "target", text: "edit" }], ["update", "create", 1]],
      ["delete", null, [{ id: "first" }], ["delete", "update", "create"]]
    ]) {
      const previous = await read();
      for (const end of ["ROLLBACK", "COMMIT"]) {
        await db.query("BEGIN");
        const target = await readDailyTarget(db, "main", "target");
        assert.deepEqual(target.rows[0].matching_logs, previous.logs.filter(row => row.id === "target"));
        await saveDailyCore(db, "main", "target", item, mode, mode, 3);
        assert.deepEqual(await read(), { logs, operationLogs: audit, privateData: "untouched" });
        await db.query(end);
        if (end === "ROLLBACK") assert.deepEqual(await read(), previous);
      }
    }
  } finally {
    await db.query("ROLLBACK").catch(() => {});
    db.release();
  }
});

test("projected public metadata, grouping hash, and PDF histories preserve their distinct scopes", { skip }, async t => {
  const pool = await isolated(t);
  const state = {
    orders: [{ id: "o", items: [], shippingAddress: "private-address" }],
    shipments: [{ id: "sh", orderId: "o", itemStockIds: ["f1"], pickingSlip: { version: 1, items: [{ stockItemId: "f2" }] } }],
    stock: [{ id: "f1", productId: "p" }, { id: "f2", sold: true, notes: "private-note" },
      { id: "other", lost: true }, { id: "f1", status: "sick" }],
    batches: [{ id: "b", supplier: "private-vendor", arrivalDate: "2026-01-02" }],
    logs: [], unrelated: "retained"
  };
  const history = [
    { id: "r1", stockItemId: "f1", photos: ["x"] },
    { id: "r2", stockItemId: "f1", publicHidden: true, photos: ["h"] },
    { id: "r3", stockItemId: "f1" },
    { id: "r4", stockItemId: "f2", photos: ["z"] },
    { id: "r5", stockItemId: "other", videos: ["y"] },
    { id: "r6", stockItemId: "　f1\n", videos: ["v"] }
  ];
  await pool.query("INSERT INTO app_state (id,data) VALUES ('main',$1)", [state]);
  await pool.query("INSERT INTO app_bio_records SELECT 'main',i,row FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS r(row,i)", [JSON.stringify(history)]);
  const projected = await readDetachedCatalog(pool, "main");
  assert.equal(projected.stock.filter(item => item.id === "f1").length, 2);
  assert.doesNotMatch(JSON.stringify(projected), /private-/);
  assert.deepEqual(projected.bio_records.map(row => row.id), ["r1", "r6"]);
  const full = (await pool.query("SELECT " + PUBLIC_SPECIMEN_HISTORY_SQL + " AS d", ["main"])).rows[0].d;
  assert.deepEqual(projected.specimen_history_digests, { f1: full.f1 });
  const work = await readShippingPanel(pool, "main", "sh", false);
  assert(!Object.hasOwn(work, "bioRecords"));
  assert(!Object.hasOwn(work, "unrelated"));
  const slip = await readShippingPanel(pool, "main", "sh", true);
  assert.deepEqual(slip.bioRecords.map(row => row.id), ["r1","r2","r3","r4","r6"]);
  assert.deepEqual((await readShippingPanel(pool, "main", "absent", true)).bioRecords, []);
});

test("two real clients serialize on the parent row, observe new permissions, and roll back both history and fulfillment", { skip }, async t => {
  const pool = await isolated(t);
  await pool.query("INSERT INTO app_state (id,data) VALUES ('main',$1)", [{ shipments: [], orders: [{ id: "old" }], personnel: [{ id: "active" }], unselected: "untouched" }]);
  const a = await pool.connect(), b = await pool.connect();
  try {
    await a.query("BEGIN");
    const raw = (await lockOrderEdit(a, "main")).rows[0].data;
    await b.query("BEGIN");
    const pending = lockOrderEdit(b, "main", "fulfillment");
    let blocked = false;
    for (let i = 0; i < 40 && !blocked; i++) {
      blocked = (await pool.query("SELECT $1::int = ANY(pg_blocking_pids($2)) AS blocked", [a.processID, b.processID])).rows[0].blocked;
      if (!blocked) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert(blocked);
    await saveOrderEdit(a, "main", { ...raw, orders: [...raw.orders, { id: "new" }] }, raw);
    await a.query("UPDATE app_state SET data=data || '{\"personnel\":[]}'::jsonb");
    await a.query("COMMIT");
    const latest = (await pending).rows[0];
    assert.equal(latest.version, "3");
    assert.deepEqual(latest.data.personnel, []);
    assert.deepEqual(latest.data.orders.map(row => row.id), ["old", "new"]);
    const dispatch = { ...latest.data, shipments: [{ id: "s" }], bioRecords: [{ id: "transfer" }] };
    await saveFulfillmentEdit(b, "main", dispatch, latest.data);
    assert.equal((await b.query("SELECT * FROM app_bio_records")).rowCount, 1);
    await b.query("ROLLBACK");
    assert.equal((await a.query("SELECT * FROM app_bio_records")).rowCount, 0);
    const saved = (await a.query("SELECT data FROM app_state")).rows[0].data;
    assert.deepEqual(saved.shipments, []);
    assert.equal(saved.unselected, "untouched");
  } finally {
    await a.query("ROLLBACK").catch(() => {});
    await b.query("ROLLBACK").catch(() => {});
    a.release(); b.release();
  }
});
