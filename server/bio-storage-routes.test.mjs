import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { detachedHistory } from "./bio-storage.mjs";
import { createMaintenanceWorkbenchHandler } from "./maintenance-workbench.mjs";
import { createMobileMaintenanceHistoryHandler } from "./mobile-maintenance-history.mjs";
import { createOffTankTreatmentHandler } from "./off-tank-treatment.mjs";
import { createStockLossService } from "./stock-loss-records.mjs";
import { maintenanceExpectedStockSnapshot, prepareMaintenanceMutation } from "./maintenance-save-rules.mjs";
import { createTreatmentBucketsHandler } from "./treatment-bucket-records.mjs";
import { createBatchReceivingHandler } from "./purchase-batch-receiving-api.mjs";
import { PURCHASE_BATCH_DETAIL_SQL } from "./purchase-batch-details.mjs";
import { PUBLIC_SPECIMEN_HISTORY_SQL } from "./public-specimen-groups.mjs";

const databaseUrl = process.env.FISHROOM_BIO_TEST_DATABASE_URL;
const siteId = "nanjing", date = "2026-11-23", now = date + "T10:00:00";
const account = { id: "u", username: "staff", accessRole: "admin", accountEnabled: true };
const observation = { id: "seen", stockItemId: "fish", siteId, date: now, text: "观察", bucketNo: "B",
  photos: ["/uploads/fish.jpg"], sourceType: "manual", operator: account.username };
const arrival = { id: "arrival", siteId, batchNo: "ARR", arrivalDate: date, costingRevision: 1, intakeMode: "direct",
  receiving: { schemaVersion: 1, revision: 0, receipts: [] },
  procurement: { schemaVersion: 1, status: "draft", currency: "CNY", lines: [], boxes: [],
    fees: { internationalFreight: 0, documentFee: 0, domesticFreight: 0, miscFee: 0, importTax: 0 } } };
const state = {
  sites: [{ id: siteId }], personnel: [account], orders: [], shipments: [], products: [{ id: "product", name: "鱼" }],
  tankGroups: [{ id: "group", siteId, subTanks: [{ id: "tank" }] }],
  stock: [{ id: "fish", siteId, subTankId: "tank", batchId: "batch", productId: "product", status: "healthy" }],
  batches: [{ id: "batch", siteId }, arrival],
  lossRecords: [{ id: "loss", siteId, stockItemId: "old", sourceBioRecordId: "reason", date, reason: "" }],
};

// One connection and only temporary tables. No persistent application schema is read or written.
test("detached maintenance routes preserve history scope, audit and order", {
  skip: !databaseUrl || !detachedHistory,
}, async t => {
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname.includes("test") && !url.search);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  t.after(() => client.end());
  await client.query(`SET search_path=pg_temp;
    CREATE TEMP TABLE app_state(id text PRIMARY KEY, revision bigint DEFAULT 1, updated_at timestamptz,
      data jsonb CHECK (NOT (data ? 'bioRecords')));
    CREATE TEMP TABLE app_bio_records(state_id text, position bigint, record jsonb, PRIMARY KEY(state_id,position));`);
  await client.query("INSERT INTO app_state(id,data) VALUES('main',$1)", [state]);
  const linked = { id: "reason", siteId, stockItemId: "old", sourceLossRecordId: "loss", text: "损耗" };
  await client.query(`INSERT INTO app_bio_records VALUES ('main',9,$1), ('main',17,$2), ('main',2,$3),
    ('foreign',9,$4), ('foreign',17,$2)`, [observation, linked, { ...observation, id: "older", date: "2026-11-22" },
    { ...observation, text: "foreign" }]);
  const query = client.query.bind(client);
  let serial = 0;
  const deps = {
    pool: { query, connect: async () => ({ query, release() {} }) }, stateId: "main",
    nowLocal: () => now, nowInChina: () => now, todayInChina: () => date,
    refreshAuth() {}, requirePermission() {}, hasPermission: () => true,
    requireSite: (_req, _state, site) => assert.equal(site, siteId),
    operatorFor: () => account.username, findTank: () => ({ group: state.tankGroups[0] }), normalizeSite: id => id,
    normalizeSiteId: id => id, shippedIdsFor: () => new Set(), isInTank: () => true, sanitizeDelta: (_state, delta) => delta,
    createId: prefix => prefix + "-" + ++serial, readBody: async req => JSON.stringify(req.body),
    sendJson: (_req, res, status, payload) => Object.assign(res, { status, payload }),
  };
  const call = async (handler, path, body, expected = 200) => {
    const res = { setHeader() {} };
    await handler({ method: body ? "POST" : "GET", auth: { account, user: account }, body }, res, new URL(path, "http://localhost"));
    assert.equal(res.status, expected, JSON.stringify(res.payload));
    return res.payload;
  };
  await t.test("mobile pages, treatment buckets, batch media and specimen digests stay in scope", async () => {
    const history = createMobileMaintenanceHistoryHandler(deps);
    const path = "/api/mobile-maintenance/history?siteId=nanjing&stockItemId=fish&limit=1";
    const page = await call(history, path);
    assert.equal(page.total, 2);
    assert.deepEqual(page.bioRecords, [observation]);
    assert.equal((await call(history, path + "&offset=1")).bioRecords[0].id, "older");
    const bucket = await call(createTreatmentBucketsHandler(deps), "/api/maintenance/treatment-buckets?siteId=nanjing&bucketNo=B");
    assert.deepEqual(bucket.records.map(row => row.id), ["seen", "older"]);
    const batch = async id => (await query(PURCHASE_BATCH_DETAIL_SQL, ["main", "batch", id])).rows[0].bio_records;
    assert.deepEqual((await batch("")).map(row => row.id), ["older", "seen"]);
    assert.equal((await batch(""))[1].photos, undefined);
    assert.deepEqual((await batch("fish"))[1], observation);
    const { rows } = await query(`SELECT ${PUBLIC_SPECIMEN_HISTORY_SQL} AS hashes`, ["main"]);
    assert.match(rows[0].hashes.fish, /^[a-f0-9]{64}$/);
  });
  await t.test("workbench finds a unique fish record in this state", async () => {
    const handler = createMaintenanceWorkbenchHandler(deps), path = "/api/maintenance-workbench";
    const pending = await call(handler, path, { siteId, action: "create_task", expectedRevision: 0, clientMutationId: "task-new",
      task: { title: "拍摄", type: "media", targetType: "fish", stockItemId: "fish" } });
    const result = await call(handler, path, { siteId, action: "complete_task", taskId: pending.tasks[0].id,
      expectedRevision: pending.revision, clientMutationId: "task-done", completion: { kind: "bioRecord", recordId: "seen" } });
    assert.equal(result.tasks[0].completion.record.text, "观察");
  });
  await t.test("loss reason correction updates the actual sparse position and rejects duplicate links", async () => {
    const save = createStockLossService(deps).handleReason, path = "/api/stock-loss-records/reason";
    const body = { recordId: "loss", expectedReason: "", reason: "已核对" };
    await query("INSERT INTO app_bio_records VALUES ('main',25,$1)", [linked]);
    await call(save, path, body, 409);
    await query("DELETE FROM app_bio_records WHERE state_id='main' AND position=25");
    const saved = await call(save, path, body);
    assert.equal(saved.bioRecordUpdates[0].text, "损耗：已核对");
    assert.equal((await call(save, path, body)).idempotent, true);
    const { rows } = await query("SELECT record FROM app_bio_records WHERE position=17 ORDER BY state_id");
    assert.deepEqual(rows[0].record, linked);
    assert.deepEqual(rows[1].record, saved.bioRecordUpdates[0]);
  });
  await t.test("treatment and arrival losses append once and retries preserve inventory", async () => {
    const start = createOffTankTreatmentHandler(deps), path = "/api/stock/off-tank-treatment";
    const input = { stockItemId: "fish", action: "start", clientMutationId: "start-care", bucketNo: "B", expectedRevision: "", expectedSubTankId: "tank" };
    const first = await call(start, path, input);
    assert.equal((await call(start, path, input)).idempotent, true);
    await call(start, path, { ...input, bucketNo: "C" }, 409);
    const receipt = createBatchReceivingHandler(deps), receivePath = "/api/batches/receive";
    const dead = { siteId, batchId: "arrival", mode: "direct", disposition: "arrival_dead", date,
      clientMutationId: "received-dead", expectedRevision: 0, expectedCostingRevision: 1,
      entries: [{ productId: "product", boxNo: "A", quantity: 1 }], proofPhotos: ["/uploads/dead.jpg"] };
    // Fail the inline loss write after the stock and detached history writes.
    await query("ALTER TABLE app_state ADD CONSTRAINT fail_loss CHECK (jsonb_array_length(data->'lossRecords')=1)");
    await call(receipt, receivePath, dead, 500);
    assert.equal((await query("SELECT count(*)::int n FROM app_bio_records WHERE state_id='main' AND position>17")).rows[0].n, 1);
    assert.equal((await query("SELECT data->'stock' AS stock FROM app_state")).rows[0].stock.length, 1);
    await query("ALTER TABLE app_state DROP CONSTRAINT fail_loss");
    const result = await call(receipt, receivePath, dead);
    assert.equal((await call(receipt, receivePath, dead)).replayed, true);
    const { rows } = await query("SELECT record FROM app_bio_records WHERE state_id='main' AND position>17 ORDER BY position");
    assert.deepEqual(rows.map(row => row.record), [first.bioRecord, ...result.bioRecords]);
    assert.equal(result.bioRecords[0].id, result.lossRecords[0].sourceBioRecordId);
  });
  await t.test("stock loss and automatic treatment end replay both linked records", async () => {
    const fish = (await query("SELECT data->'stock'->0 AS fish FROM app_state")).rows[0].fish;
    const preparedMutation = prepareMaintenanceMutation({ mode: "loss", clientMutationId: "stock-loss-1", itemIds: [fish.id],
      expectedItems: [maintenanceExpectedStockSnapshot(fish)], lossDate: date, lossProof: ["/uploads/loss.jpg"], lossReason: "" });
    const service = createStockLossService({ ...deps, today: () => date, findOrder: () => null, refreshBatches: batches => batches });
    const save = async () => {
      await query("BEGIN");
      try {
        const result = await service.saveLoss({ client, req: { auth: { account } }, preparedMutation });
        await query("COMMIT");
        return result;
      } catch (error) { await query("ROLLBACK"); throw error; }
    };
    const first = await save(), replay = await save();
    assert.deepEqual(first.bioRecordUpdates.map(record => record.sourceType), ["stockLoss", "offTankTreatment"]);
    assert.equal(replay.idempotent, true);
    assert.deepEqual(replay.bioRecordUpdates.map(record => record.id).sort(), first.bioRecordUpdates.map(record => record.id).sort());
  });
});
