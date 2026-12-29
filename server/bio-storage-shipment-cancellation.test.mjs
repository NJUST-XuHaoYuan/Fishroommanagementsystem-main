import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { detachedHistory } from "./bio-storage.mjs";
import { readCancellationPanel, readCancellationHistory } from "./state-projection.mjs";
import { shipmentCancellationReview, applyShipmentCancellationReturns } from "./shipment-cancellation.mjs";
import { crossSiteFulfillmentFixture } from "./test-support/cross-site-fulfillment-fixture.mjs";

const databaseUrl = process.env.FISHROOM_BIO_TEST_DATABASE_URL;

test("a 54-fish cancellation preview reads a consistent snapshot without blocking a writer, then rejects a stale review", {
  skip: !databaseUrl || !detachedHistory,
}, async t => {
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname.includes("test") && !url.search);
  const schema = "cancel_test_" + process.pid + "_" + Date.now();
  const reader = new pg.Client({ connectionString: databaseUrl });
  const writer = new pg.Client({ connectionString: databaseUrl });
  await reader.connect();
  await writer.connect();
  t.after(async () => {
    await reader.end();
    await writer.query("ROLLBACK");
    await writer.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await writer.end();
  });
  await writer.query(`CREATE SCHEMA ${schema}; SET search_path=${schema}; SET lock_timeout='1s';
    CREATE TABLE app_state(id text PRIMARY KEY, data jsonb);
    CREATE TABLE app_bio_records(state_id text, position bigint, record jsonb, PRIMARY KEY(state_id,position))`);
  await reader.query(`SET search_path=${schema}`);
  const { state } = crossSiteFulfillmentFixture({ destination: "nanjing" });
  delete state.bioRecords;
  const order = state.orders[0];
  for (let i = 1; i < 54; i++) {
    state.stock.push({ ...state.stock[0], id: "fish-" + i });
    order.items.push({ ...order.items[0], stockItemId: "fish-" + i });
  }
  const shipment = { id: "out", orderId: order.id, status: "outbound", itemStockIds: order.items.map(i => i.stockItemId) };
  state.shipments = [shipment];
  state.stock.push({ ...state.stock[1], id: "transferred" }, { ...state.stock[1], id: "different", productId: "other-product" });
  state.stockStatusHistory = [{ stockItemId: "moved-fish", status: "healthy" }];
  state.publicCatalogPolicy = { hiddenStockIds: ["unrelated-fish"] };
  state.inventoryAdjustmentDrafts = [{ removeStockIds: ["moved-fish"] }];
  const history = [
    { stockItemId: "different", text: "unrelated" },
    { stockItemId: "  moved-fish\u3000", text: "first" },
    { stockItemId: "unrelated-fish", text: "candidate" },
    { stockItemId: "transferred", sourceType: "stockTransferIssued" },
    { stockItemId: "fish-53", text: "last" },
  ];
  await writer.query("INSERT INTO app_state VALUES ('main',$1)", [state]);
  await writer.query(`INSERT INTO app_bio_records SELECT 'main', i*3, r
    FROM jsonb_array_elements($1) WITH ORDINALITY AS records(r,i) ORDER BY i DESC`, [JSON.stringify(history)]);
  await writer.query("INSERT INTO app_bio_records VALUES ('other',2,$1)", [history[1]]);
  const options = { reviewer: "admin", visibleSiteIds: ["nanjing"] };
  await reader.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const snapshot = await readCancellationPanel(reader, "main");
  await writer.query("BEGIN");
  await writer.query("SELECT id FROM app_state WHERE id='main' FOR UPDATE");
  const added = { stockItemId: "unrelated-fish", sourceType: "stockTransferIssued" };
  await writer.query("INSERT INTO app_bio_records VALUES ('main',22,$1)", [added]);
  await writer.query("COMMIT");
  snapshot.bioRecords = await readCancellationHistory(reader, "main", snapshot, snapshot.shipments[0]);
  await reader.query("COMMIT");
  assert.deepEqual(snapshot.bioRecords, history.slice(1));
  const preview = shipmentCancellationReview(snapshot, snapshot.shipments[0], snapshot.orders[0], options);
  assert.deepEqual(preview, shipmentCancellationReview({ ...state, bioRecords: history }, shipment, order, options));
  assert.equal(preview.items.length, 54);
  assert.deepEqual(preview.items[0].candidates.map(row => row.stockItemId), ["unrelated-fish"]);
  const body = { reviewToken: preview.reviewToken, confirmedPhysicalReturn: true,
    returnItems: preview.items.map(({ stockItemId, subTankId }) => ({ stockItemId, subTankId })) };
  assert.throws(() => applyShipmentCancellationReturns({ ...state, bioRecords: [...history, added] },
    shipment, order, body, options), { code: "SHIPMENT_CANCEL_REVIEW_STALE" });
});
