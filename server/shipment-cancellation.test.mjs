import assert from "node:assert/strict";
import test from "node:test";
import { applyShipmentCancellationReturns, shipmentCancellationReview } from "./shipment-cancellation.mjs";

const options = { visibleSiteIds: ["site"], reviewer: "owner", operator: "owner",
  now: "2026-12-10T12:00:00Z", date: "2026-12-10", createId: () => "audit" };

function fixture(count = 2) {
  const fish = (id, extra = {}) => ({ id, siteId: "site", subTankId: "tank", status: "healthy",
    productId: "p", batchId: "batch", ...extra });
  const ids = Array.from({ length: count }, (_, i) => "original" + i);
  const order = { id: "order", orderNo: "TEST", status: "shipped", items: ids.map(stockItemId => ({ stockItemId })) };
  const shipment = { id: "shipment", orderId: order.id, status: "outbound", itemStockIds: ids };
  const state = {
    orders: [order], shipments: [shipment], products: [{ id: "p", name: "鱼" }], batches: [{ id: "batch" }],
    sites: [{ id: "site" }], tankGroups: [{ siteId: "site", name: "缸组", subTanks: [{ id: "tank", name: "主缸" }] }],
    stock: [...ids.map(id => fish(id, { sold: true })), fish("b"), fish("a"), fish("c", {
      notes: "盘点增加", entrySnapshot: { recordedAt: "2026-12-09" },
    }), fish("pending"), fish("draft"), fish("transfer"), fish("dup"), fish(" dup "), fish("other", { productId: "q" })],
    approvalRequests: [
      { status: "pending", stockDetails: [{ nested: ["original0", "pending"] }] },
      { status: "pending", payload: { a: " b " }, stockDetails: ["c"] },
      { status: "approved", payload: { ids: ["c"] } },
    ],
    inventoryAdjustmentDrafts: [{ nested: { ids: ["draft", "original1"] } }],
    bioRecords: [{ stockItemId: " transfer ", sourceType: "stockTransferReceive" },
      { id: "orig", stockItemId: "original0" }, { id: "dupe", stockItemId: "c" },
      { id: "second", stockItemId: "original1" }, { id: "again", stockItemId: "original0" }],
    stockStatusHistory: [{ id: "s1", stockItemId: "c" }, { id: "s2", stockItemId: "original0" }],
  };
  const preview = () => shipmentCancellationReview(state, shipment, order, options);
  const submit = (reviewToken) => applyShipmentCancellationReturns(state, shipment, order, {
    reviewToken, confirmedPhysicalReturn: true, returnItems: ids.map((stockItemId, i) =>
      ({ stockItemId, subTankId: "tank", duplicateStockItemId: i === 0 ? "c" : undefined })).reverse(),
  }, options);
  return { state, ids, preview, submit };
}

test("merging a counted fish takes its current illness and feeding together, including explicit false and legacy unknown", () => {
  for (const [condition, expected] of [
    [{ status: "sick", diseaseNote: "补录时观察", feeding: true, feedingType: "颗粒" }, ["sick", "补录时观察", true, "颗粒"]],
    [{ status: "healthy", feeding: false }, ["healthy", "", false, ""]],
    [{ status: "sick" }, ["sick", "", null, ""]],
    [{ status: "feeding" }, ["feeding", "", true, ""]],
  ]) {
    const { state, preview, submit } = fixture(1);
    Object.assign(state.stock[0], { status: "sick", diseaseNote: "原鱼旧备注", feeding: true, feedingType: "旧类型" });
    Object.assign(state.stock.find(item => item.id === "c"), condition);
    const { stock, auditItems } = submit(preview().reviewToken);
    const returned = stock.find(item => item.id === "original0");
    assert.deepEqual([returned.status, returned.diseaseNote, returned.feeding, returned.feedingType], expected);
    assert.equal(returned.sold, true);
    assert.equal(auditItems[0].originalBefore.diseaseNote, "原鱼旧备注");
    assert.equal(auditItems[0].duplicateBefore.diseaseNote, condition.diseaseNote);
    assert.ok(!stock.some(item => item.id === "c"));
  }
});

test("54-fish shipment checks history and nested draft references a bounded number of times", () => {
  const { state, ids, preview } = fixture(54);
  let historyReads = 0, draftReads = 0;
  state.bioRecords.push({ get stockItemId() { historyReads++; return "irrelevant"; } });
  state.inventoryAdjustmentDrafts.push({ get items() { draftReads++; return [{ id: "irrelevant" }]; } });
  const review = preview();
  assert.deepEqual(review.items.map(item => item.stockItemId), ids);
  for (const item of review.items) assert.deepEqual(item.candidates.map(candidate => candidate.stockItemId), ["c", "a", "b"]);
  assert.equal(review.hasStocktakeHints, true);
  assert.ok(historyReads <= 3, String(historyReads));
  assert.ok(draftReads <= 2, String(draftReads));
});

test("review binds original approvals, drafts and candidate history while ignoring unrelated records", () => {
  const { state, preview, submit } = fixture();
  const { reviewToken } = preview();
  // Original full-scan snapshot at 58ca8b3; a review in flight must remain valid.
  assert.equal(reviewToken, "a0bd32e0ac129271696dae92a9eab10fe15ae8d900d53e8bce3dd7e5bcfe3e52");
  state.bioRecords.push({ stockItemId: "other", text: "unrelated" });
  state.inventoryAdjustmentDrafts.push({ ids: ["other"] });
  assert.equal(preview().reviewToken, reviewToken);
  for (const entry of [state.approvalRequests[0], state.inventoryAdjustmentDrafts[0], state.bioRecords[2]]) {
    entry.note = "changed";
    assert.throws(() => submit(reviewToken), { code: "SHIPMENT_CANCEL_REVIEW_STALE" });
    delete entry.note;
  }
  state.inventoryAdjustmentDrafts.push({ changed: ["c"] });
  assert.throws(() => submit(reviewToken), { code: "SHIPMENT_CANCEL_REVIEW_STALE" });
});

test("audit retains interleaved histories for each original and its selected duplicate", () => {
  const { state, preview, submit } = fixture();
  state.bioRecords.splice(1, 0, { id: "legacy" });
  const before = structuredClone(state);
  const { auditItems, bioRecords, mergedCount } = submit(preview().reviewToken);
  assert.deepEqual(state, before);
  assert.equal(mergedCount, 1);
  assert.deepEqual(auditItems.map(item => item.bioRecordsBefore.map(record => record.id)),
    [["orig", "dupe", "again"], ["legacy", "second"]]);
  assert.deepEqual(auditItems.map(item => item.statusHistoryBefore.map(record => record.id)), [["s1", "s2"], []]);
  assert.equal(bioRecords.find(record => record.id === "dupe").stockItemId, "original0");
});

test("duplicate original, product or batch identifiers and a second active shipment remain blocking", () => {
  for (const collection of ["stock", "products", "batches"]) {
    const { state, preview } = fixture();
    state[collection].push({ ...state[collection][0], id: " " + state[collection][0].id });
    assert.throws(preview, /编号不唯一/);
  }
  const { state, preview } = fixture();
  state.shipments.push({ id: "another", status: "preparing", itemStockIds: [" original0 "] });
  assert.equal(preview().items.length, 2);
  state.shipments[1].status = "delivered";
  assert.throws(preview, /关联其他出库/);
});
