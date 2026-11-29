import test from "node:test";
import assert from "node:assert/strict";
import { applyBatchApiResult } from "./purchaseBatchApi.ts";
import { captureNewCustomerSession } from "./newCustomerEvidence.ts";

test("batch response applies costs with revision, identity, and view-context guards", () => {
  const auth = { username: "qa", role: "admin", token: "isolated", expiresAt: Date.now() + 60000, visibleSiteIds: ["nanjing"] };
  let stored = JSON.stringify(auth);
  globalThis.window = { localStorage: { getItem: () => stored, removeItem: () => { stored = null; } } };
  try {
    const session = captureNewCustomerSession();
    const batch = { id: "batch", siteId: "nanjing", costingRevision: 2 };
    const fish = { id: "fish", batchId: "batch", siteId: "nanjing", basePrice: 300, procurementCostSnapshot: { totalCents: 100 } };
    const initial = { user: auth, batches: [batch], stock: [fish], operationLogs: [] };
    let state = initial;
    const setState = update => { state = update(state); };
    const result = { batch: { ...batch, costingRevision: 3 }, operationLog: { id: "log" }, stockCostUpdates: [{
      id: "fish", batchId: "batch", siteId: "nanjing", expectedProcurementCostSnapshot: { totalCents: 100 }, procurementCostSnapshot: { totalCents: 200 },
    }] };
    applyBatchApiResult(setState, result, { session, shouldApply: () => false });
    assert.equal(state, initial);
    applyBatchApiResult(setState, { ...result, batch: { ...batch, costingRevision: 1 } }, { session });
    assert.equal(state, initial);
    stored = JSON.stringify({ ...auth, token: "other-login" });
    applyBatchApiResult(setState, result, { session });
    assert.equal(state, initial);
    stored = JSON.stringify(auth);
    applyBatchApiResult(setState, result, { session });
    assert.equal(state.stock[0].procurementCostSnapshot.totalCents, 200);
    assert.equal(state.stock[0].basePrice, 300);
    assert.equal(state.operationLogs.length, 1);
    assert.equal(state.batches[0].costingRevision, 3);
    applyBatchApiResult(setState, result, { session });
    assert.equal(state.operationLogs.length, 1);
    const newerReceipt = { ...result.batch, stockedCount: 2, receiving: { revision: 2, receipts: [{ id: "later-receipt" }] } };
    state = { ...initial, batches: [newerReceipt] };
    applyBatchApiResult(setState, { ...result, batch: { ...result.batch, stockedCount: 1, receiving: { revision: 1, receipts: [] } } }, { session });
    assert.equal(state.batches[0], newerReceipt, "late save response must not roll back a later receipt");
    assert.equal(state.stock[0].procurementCostSnapshot.totalCents, 200, "cost delta still applies with its own snapshot guard");
  } finally { delete globalThis.window; }
});
