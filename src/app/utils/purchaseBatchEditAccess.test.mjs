import test from "node:test";
import assert from "node:assert/strict";
import { hasBatchReceived } from "./purchaseBatchEditAccess.ts";

const batch = { id: "batch", stockedCount: 0, lossCount: 0 };
test("received batch edit restriction covers receipt and persisted historical markers", () => {
  assert.equal(hasBatchReceived(batch), false);
  assert.equal(hasBatchReceived(batch, { batchEditLocks: ["batch"] }), true);
  assert.equal(hasBatchReceived(batch, { batchEditLocks: ["other"] }), false);
  for (const evidence of [{ receivedEditAdminOnly: true }, { stockedCount: 1 }, { lossCount: 1 }, { arrivalLossCount: 1 }, { receiving: { receipts: [{ id: "receipt" }] } }]) {
    assert.equal(hasBatchReceived({ ...batch, ...evidence }), true);
  }
  assert.equal(hasBatchReceived({ ...batch, receivedEditAdminOnly: false, lossCount: 1 }), true);
});
test("currently loaded stock and approved deleted-stock history are receipt evidence", () => {
  assert.equal(hasBatchReceived(batch, { stock: [{ batchId: "batch", sold: true, lost: true }] }), true);
  for (const key of ["before", "after"]) {
    const approval = { status: "approved", stockDetails: { items: [{ [key]: { batchId: "batch" } }] } };
    assert.equal(hasBatchReceived(batch, { approvalRequests: [approval] }), true);
    assert.equal(hasBatchReceived(batch, { approvalRequests: [{ ...approval, status: "pending" }] }), false);
  }
  assert.equal(hasBatchReceived(batch, { stock: [{ batchId: "other" }] }), false);
  assert.equal(hasBatchReceived({ ...batch, id: "" }), false);
});
