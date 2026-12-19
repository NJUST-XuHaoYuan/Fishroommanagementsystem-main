import test from "node:test";
import assert from "node:assert/strict";
import { batchPublicArrivalSavePayload } from "./batchPublicArrival.ts";
import { purchaseBasicError } from "./purchaseBatchDisplay.ts";
import { batchPublicArrivalDate } from "../../../server/batch-public-arrival.mjs";

const batch = { id: "batch", supplier: "供应商", arrivalDate: "2026-12-01", publicArrivalDate: "2026-12-05", costingRevision: 7,
  receiving: { schemaVersion: 1, revision: 3, receipts: [] }, procurement: { status: "confirmed" }, bioFee: 123, shippingFee: 45 };
test("display-only save carries concurrency versions and never forwards actual dates, inventory or costs", () => {
  const payload = batchPublicArrivalSavePayload(batch, "nanjing", " 2027-01-01 ", "mutation");
  assert.deepEqual(payload, { siteId: "nanjing", batchId: "batch", expectedRevision: 7, expectedReceivingRevision: 3,
    clientMutationId: "mutation", mode: "publicArrivalDate", batch: { publicArrivalDate: "2027-01-01" } });
  assert.equal(batch.arrivalDate, "2026-12-01"); assert.equal(batch.bioFee, 123);
  assert.deepEqual(batchPublicArrivalSavePayload(batch, "nanjing", "", "reset").batch, { publicArrivalDate: "" });
});
test("unset dates follow actual dates, while explicit overrides remain independent", () => {
  assert.equal(batchPublicArrivalDate({ arrivalDate: "2026-12-01" }), "2026-12-01");
  assert.equal(batchPublicArrivalDate({ arrivalDate: "2026-12-02", publicArrivalDate: "" }), "2026-12-02");
  assert.equal(batchPublicArrivalDate({ ...batch, arrivalDate: "2026-12-02" }), "2026-12-05");
});
test("display date validates strictly without inheriting actual-arrival today or stock-date limits", () => {
  assert.equal(purchaseBasicError({ ...batch, publicArrivalDate: "2027-01-01" }, "2026-12-07", "2026-12-02"), "");
  assert.equal(purchaseBasicError({ ...batch, publicArrivalDate: "" }, "2026-12-07"), "");
  for (const date of ["2026-02-30", "not-a-date", "2026-12-01T00:00:00"]) {
    assert.match(purchaseBasicError({ ...batch, publicArrivalDate: date }, "2026-12-07"), /小程序展示到货日期/);
    assert.throws(() => batchPublicArrivalSavePayload(batch, "nanjing", date, "invalid"));
  }
  assert.match(purchaseBasicError({ ...batch, arrivalDate: "2026-12-09", publicArrivalDate: "2026-12-01" }, "2026-12-07"), /不能晚于今天/);
});

test("a scoped change sends only its identity and preserves both version checks", () => {
  const target = { scope: "fish", id: "fish-1", value: "2026-02-01", name: "鱼只" };
  const request = batchPublicArrivalSavePayload(batch, "nanjing", "", "clear-fish", target);
  assert.deepEqual(request.target, { scope: "fish", id: "fish-1" });
  assert.deepEqual(request.batch, { publicArrivalDate: "" });
  assert.equal(request.expectedRevision, 7);
  assert.equal(request.expectedReceivingRevision, 3);
});
