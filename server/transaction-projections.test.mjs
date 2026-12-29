import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { detachedHistory } from "./bio-storage.mjs";
import { lockOrderEdit, readInboxCounts, readPersonalOrderTasks, readShippingPanel, saveFulfillmentEdit, saveOrderEdit } from "./state-projection.mjs";
import { joinInFlight, readDetachedCatalog } from "./public-catalog-read.mjs";
import { PUBLIC_SPECIMEN_HISTORY_SQL } from "./public-specimen-groups.mjs";
import { workbenchOrderLookup } from "./order-shipment-mutation-targets.mjs";
import { readDailyTarget, saveDailyCore } from "./daily-log-storage.mjs";
import { initializeOnce, migrateCoreUploads, readStartupSection, updateStartupSection } from "./startup-state.mjs";
import { readLossTargets, readTreatmentState, saveLockedMaintenance, treatmentReplayLog } from "./maintenance-stock-storage.mjs";
import { createStockLossService } from "./stock-loss-records.mjs";
import { maintenanceExpectedStockSnapshot, prepareMaintenanceMutation } from "./maintenance-save-rules.mjs";
import { refreshBatchStockCounts } from "./batch-stock-counts.mjs";
import { projectedShippedOutStockIds } from "./shipment-inventory-integrity.mjs";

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

test("treatment lookup preserves ambiguous IDs, shipping exclusions, bucket occupancy and absolute inventory positions", { skip }, async t => {
  const pool = await isolated(t);
  const state = {
    stock: [{ id: "other" }, { id: "taken", offTankTreatment: { id: "a", bucketNo: "5" } },
      { id: " \u3000target " }, { id: "target" }, { id: "other-again" }, { id: "ship" }],
    personnel: [{ id: "staff" }], sites: [], products: [], tankGroups: [],
    orders: [{ id: "hidden", customerId: "private", status: "completed", items: [
      { stockItemId: "taken" }, { stockItemId: "target", inventoryRemovedAt: "earlier" }] },
      { status: "pending", items: [{ stockItemId: "target" }] }],
    shipments: [{ status: "preparing", itemStockIds: ["target"] }, { status: "shipped", itemStockIds: ["ship"], notes: "private" }],
    operationLogs: [{ id: "prior" }], unrelated: { keep: true },
  };
  await pool.query("INSERT INTO app_state(id,data) VALUES('main',$1)", [state]);
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const got = await readTreatmentState(db, "main", "target", false);
    assert.deepEqual(got.state.stock, state.stock.slice(1, 4));
    assert.deepEqual(got.state.stock.map(got.indexOf), [1, 2, 3]);
    assert.deepEqual(projectedShippedOutStockIds(got.state), projectedShippedOutStockIds(state));
    assert.equal(got.state.operationLogs, undefined);
    assert.ok(!JSON.stringify(got.state).includes("private"));
    await db.query("COMMIT");
    await db.query("BEGIN");
    const write = await readTreatmentState(db, "main", "ship", true);
    const current = write.state.stock.at(-1);
    assert.equal(write.indexOf(current), 5);
    const record = { ...current, notes: "位置确认" };
    const config = { kind: "treatment", version: write.version, operationLog: { id: "change" }, maxOperationLogs: 2 };
    await assert.rejects(saveLockedMaintenance(db, "main", { ...config, correction: { stock: { index: 1, record } } }),
      { code: "OFF_TANK_STALE" });
    await saveLockedMaintenance(db, "main", { ...config, correction: { stock: { index: 5, record } } });
    assert.deepEqual(await treatmentReplayLog(db, "main", "change"), config.operationLog);
    assert.equal(await treatmentReplayLog(db, "main", "missing"), null);
    await db.query("COMMIT");
    const { rows: [row] } = await pool.query("SELECT revision::int, data FROM app_state");
    assert.equal(row.revision, 2);
    assert.deepEqual(row.data, { ...state, stock: [...state.stock.slice(0, 5), record],
      operationLogs: [config.operationLog, ...state.operationLogs] });
  } finally {
    await db.query("ROLLBACK");
    db.release();
  }
});

test("loss, linked fish, batch, notifications and capped audit share one revision and reject a stale correction", { skip }, async t => {
  const pool = await isolated(t);
  const stock = Array.from({ length: 14 }, (_, i) => ({ id: "s" + i }));
  const state = { stock, batches: [{ id: "b" }], notifications: [{ id: "old" }], orders: [{ id: "keep" }],
    lossRecords: [{ id: "earlier" }], operationLogs: [{ id: "a" }, { id: "b" }, { id: "drop" }, { id: "drop-2" }] };
  await pool.query("INSERT INTO app_state(id,data) VALUES('main',$1)", [state]);
  const client = await pool.connect();
  const other = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM app_state WHERE id='main' FOR UPDATE");
    await other.query("BEGIN");
    const waiting = readTreatmentState(other, "main", "s11", true);
    const patch = { stock: stock.map((item, i) => i >= 11 ? { ...item, lost: true } : item),
      notifications: [...state.notifications, { id: "notify" }], batches: [{ id: "b", lossCount: 3 }] };
    const additions = stock.slice(11).map(item => ({ id: "loss-" + item.id, stockItemId: item.id }));
    const config = { kind: "loss", version: "1", operationLog: { id: "change" }, maxOperationLogs: 3 };
    await assert.rejects(saveLockedMaintenance(client, "main", { ...config, before: state, additions, patch: { orders: [] } }), /未声明/);
    await saveLockedMaintenance(client, "main", { ...config, before: state, additions, patch });
    await client.query("COMMIT");
    const fresh = await waiting;
    assert.equal(fresh.version, "2");
    assert.equal(fresh.state.stock[0].lost, true);
    const expected = { ...state, ...patch, lossRecords: [...state.lossRecords, ...additions],
      operationLogs: [config.operationLog, ...state.operationLogs.slice(0, 2)] };
    assert.deepEqual((await other.query("SELECT data FROM app_state")).rows[0].data, expected);
    await other.query("INSERT INTO app_bio_records VALUES ('main',1,'{}')");
    const correction = { lossRecords: { index: 2, record: { ...additions[1], reason: "新原因" } } };
    await assert.rejects(saveLockedMaintenance(other, "main", { ...config, kind: "reason", correction }),
      { code: "LOSS_REASON_STALE" });
    await other.query("ROLLBACK");
    assert.equal((await pool.query("SELECT * FROM app_bio_records")).rowCount, 0);
    const { rows: [row] } = await pool.query("SELECT revision::int, data FROM app_state");
    assert.deepEqual(row, { revision: 2, data: expected });
  } finally {
    await client.query("ROLLBACK");
    await other.query("ROLLBACK");
    client.release();
    other.release();
  }
});

test("a sold fish loss keeps order precedence, appends one notice and rolls history back if the core write fails", { skip }, async t => {
  const pool = await isolated(t);
  const siteId = "nanjing";
  const fish = { id: "sold", subTankId: "t", siteId, batchId: "batch", sold: true, lost: false };
  const actor = { id: "u", username: "staff", accountEnabled: true };
  const owner = { id: "owner", username: "service", accountEnabled: true };
  const order = { status: "confirmed", id: "original", orderNo: "o1", siteId, contactPersonnelId: owner.id, items: [{ stockItemId: fish.id }] };
  const other = { status: "completed", id: "other", items: [{ stockItemId: "else" }] };
  const state = { personnel: [actor, owner], sites: [{ id: siteId }], stock: [fish], batches: [{ id: "batch" }],
    orders: [other, { ...order, id: "void", status: "cancelled" }, order,
      { ...order, id: "removed", status: "completed", items: [{ stockItemId: "\u3000sold ", inventoryRemovedAt: "earlier" }] }],
    shipments: [{ status: "preparing", itemStockIds: [fish.id], notes: "private" }], operationLogs: [],
    notifications: [{ id: "existing", createdAt: "2026-01-01" }], lossRecords: [] };
  await pool.query("INSERT INTO app_state(id,data) VALUES ('main',$1)", [state]);
  const client = await pool.connect();
  const day = "2026-12-01";
  const service = createStockLossService({ stateId: "main", operatorFor: () => actor.username, refreshAuth() {},
    requirePermission() {}, requireSite(_req, _state, site) { assert.equal(site, siteId); }, createId: () => randomUUID(),
    normalizeSite: id => id, findTank: () => null, shippedIdsFor: projectedShippedOutStockIds,
    isInTank: (item, shipped) => !shipped.has(item.id) && !item.lost, refreshBatches: refreshBatchStockCounts,
    today: () => day, nowLocal: () => day, findOrder: s => s.orders.find(o => o.status !== "cancelled"),
    sanitizeDelta: (_state, delta) => delta });
  const preparedMutation = prepareMaintenanceMutation({ mode: "loss", itemIds: [fish.id],
    expectedItems: [maintenanceExpectedStockSnapshot(fish)], clientMutationId: "sale-loss", lossDate: day,
    lossReason: "测试", lossProof: ["/uploads/proof.jpg"] });
  const save = async () => {
    await client.query("BEGIN");
    try {
      const result = await service.saveLoss({ client, req: { auth: { account: actor } }, preparedMutation });
      await client.query("COMMIT");
      return result;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  };
  try {
    const projected = await readLossTargets(client, "main", actor.username, "sale-loss", [fish.id]);
    assert.deepEqual(projected.orders, state.orders.slice(1));
    assert.equal(projected.shipments[0].notes, undefined);
    await pool.query("ALTER TABLE app_state ADD CONSTRAINT blocked CHECK (revision < 2)");
    await assert.rejects(save(), { code: "23514" });
    assert.deepEqual((await pool.query("SELECT data FROM app_state")).rows[0].data, state);
    assert.equal((await pool.query("SELECT 1 FROM app_bio_records")).rowCount, 0);
    await pool.query("ALTER TABLE app_state DROP CONSTRAINT blocked");
    const result = await save();
    assert.equal(result.lossRecordUpdates[0].relatedOrderNo, order.orderNo);
    assert.ok((await save()).idempotent);
    const { rows: [row] } = await pool.query("SELECT revision::int, data FROM app_state");
    assert.equal(row.revision, 2);
    assert.equal(row.data.batches[0].lossCount, 1);
    assert.deepEqual(row.data.orders, state.orders);
    assert.equal(row.data.notifications.length, 2);
    assert.equal(row.data.notifications[0].recipientUsername, owner.username);
    assert.equal(row.data.notifications[0].orderId, order.id);
    assert.deepEqual(row.data.notifications[1], state.notifications[0]);
    assert.equal((await pool.query("SELECT 1 FROM app_bio_records")).rowCount, 1);
  } finally { client.release(); }
});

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

test("the home snapshot selects open candidates with their own shipment and minimal customer columns", { skip }, async t => {
  const pool = await isolated(t);
  const state = {
    sites: [{ id: "nanjing" }], personnel: [{ id: "me", username: "staff", name: "陈" }],
    orders: [
      { id: "first", contactPersonnelId: " me　", customerId: "c1" },
      { id: "legacy", contactPerson: "陈", customerId: "c1" },
      { id: "legacy-login", contactPerson: " staff　" },
      { id: "different-person", contactPerson: "张" },
      { id: "unassigned" },
      { id: "second", contactPersonnelId: "other", contactPerson: "陈" },
      { id: "old", contactPersonnelId: "me", status: "completed" },
      { id: "cancel", contactPersonnelId: "me", status: "cancelled" },
    ],
    shipments: [{ orderId: "first", packingProof: ["secret"], pickingSlip: { name: "private" } }, { orderId: "second" }],
    customers: [{ id: "c1", name: "客户", phone: "private" }, { id: "c2", name: "other" }],
  };
  await pool.query("INSERT INTO app_state (id,data) VALUES ('main',$1)", [state]);
  const snapshot = await readPersonalOrderTasks(pool, "main", "me");
  assert.deepEqual(snapshot.orders.map(o => o.id).sort(), ["first", "legacy", "legacy-login"]);
  assert.deepEqual(snapshot.shipments, [{ orderId: "first" }]);
  assert.deepEqual(snapshot.customers, [{ id: "c1", name: "客户" }]);
  assert.deepEqual(snapshot.personnel, state.personnel);
  await pool.query("UPDATE app_state SET data = jsonb_set(data, '{orders,0,status}', '\"completed\"')");
  assert.deepEqual((await readPersonalOrderTasks(pool, "main", "me")).shipments, []);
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
  const shipments = [
    { id: "a", orderId: "bundle", status: "outbound", itemStockIds: ["f1"] },
    { id: "b", orderId: " bundle ", status: "outbound", pickingSlip: { items: [{ stockItemId: "f2" }] } },
    { id: "c", orderId: "bundle", status: "shipped", itemStockIds: ["other"] },
    { id: "d", orderId: "different", status: "outbound", itemStockIds: ["other"] },
  ];
  await pool.query("UPDATE app_state SET data=jsonb_set(data,'{shipments}',$1) WHERE id='main'", [JSON.stringify(shipments)]);
  const bundle = await readShippingPanel(pool, "main", null, true, "bundle");
  assert.deepEqual(bundle.bioRecords.map(row => row.id), ["r1","r2","r3","r4","r6"]);
  assert.deepEqual((await readShippingPanel(pool, "main", null, true, "absent")).bioRecords, []);
  assert.deepEqual((await readShippingPanel(pool, "main", "a", true)).bioRecords.map(row => row.id), ["r1","r2","r3","r6"]);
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
