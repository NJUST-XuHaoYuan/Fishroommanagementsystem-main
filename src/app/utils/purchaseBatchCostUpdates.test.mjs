import test from "node:test";
import assert from "node:assert/strict";
import { applyBatchStockCostUpdates } from "./purchaseBatchCostUpdates.ts";

const batch = { id: "batch", siteId: "nanjing" };
const original = { id: "fish", batchId: "batch", siteId: "nanjing", sold: true, lost: true, basePrice: 300,
  procurementCostSnapshot: { totalCents: 100, purchaseCents: 80 } };
const update = { id: "fish", batchId: "batch", siteId: "nanjing", expectedProcurementCostSnapshot: { purchaseCents: 80, totalCents: 100 },
  procurementCostSnapshot: { purchaseCents: 90, totalCents: 120 } };
test("cost update changes only the existing fish cost and tolerates key ordering", () => {
  const result = applyBatchStockCostUpdates([original], batch, [{ ...update, basePrice: 900, sold: false }]);
  assert.deepEqual(result, [{ ...original, procurementCostSnapshot: update.procurementCostSnapshot }]);
  assert.equal(original.procurementCostSnapshot.totalCents, 100);
});
test("outdated snapshots, different batch/site, and absent fish are not overwritten", () => {
  for (const row of [{ ...update, expectedProcurementCostSnapshot: { totalCents: 99 } }, { ...update, batchId: "other" },
    { ...update, siteId: "jiangyin" }, { ...update, id: "new-fish" }]) {
    const stock = [original];
    assert.equal(applyBatchStockCostUpdates(stock, batch, [row]), stock);
  }
  const otherSiteStock = [{ ...original, siteId: "jiangyin" }];
  assert.equal(applyBatchStockCostUpdates(otherSiteStock, batch, [update]), otherSiteStock);
});
test("replay with authoritative cost applies once without inventing stock", () => {
  const { expectedProcurementCostSnapshot, ...replay } = update;
  const current = applyBatchStockCostUpdates([original], batch, [replay]);
  assert.equal(applyBatchStockCostUpdates(current, batch, [replay]), current);
  assert.deepEqual(applyBatchStockCostUpdates([], batch, [replay]), []);
});
test("cost follows the fish after transfer while retaining its current site and tank", () => {
  const transferred = { ...original, siteId: "jiangyin", subTankId: "jiangyin-tank" };
  const result = applyBatchStockCostUpdates([transferred], batch, [{ ...update, siteId: "jiangyin" }]);
  assert.deepEqual(result, [{ ...transferred, procurementCostSnapshot: update.procurementCostSnapshot }]);
  assert.equal(applyBatchStockCostUpdates([transferred], batch, [update])[0], transferred);
});
