import test from "node:test";
import assert from "node:assert/strict";
import { buildFishArchiveRelations, fishArchiveLabels, matchesFishArchiveQuery, matchesFishArchiveScope } from "./fishArchive.ts";
import { isPhysicallyInTank } from "./inventory.ts";

const out = new Set(["shipped"]);
const fish = { id: "stock-A1", code: "F-001", status: "healthy", sold: false, lost: false };

test("sold fish remain physically maintainable while excluded from available archive scope", () => {
  const sold = { ...fish, sold: true };
  assert.equal(isPhysicallyInTank(sold, out), true);
  assert.equal(matchesFishArchiveScope(sold, "available", out), false);
  assert.equal(matchesFishArchiveScope(sold, "sold", out), true);
  assert.deepEqual(fishArchiveLabels(sold, out), ["已售", "仍在缸"]);
});

test("lost fish keep both sales and loss labels and never count as available", () => {
  const lost = { ...fish, sold: true, lost: true, lossReason: "盘库差异" };
  assert.equal(isPhysicallyInTank(lost, out), false);
  assert.equal(matchesFishArchiveScope(lost, "available", out), false);
  assert.equal(matchesFishArchiveScope(lost, "lost", out), true);
  assert.deepEqual(fishArchiveLabels(lost, out), ["已售", "已报损"]);
});

test("available scope excludes fulfilled and in-transit fish without falsely labelling them deaths", () => {
  for (const item of [{ ...fish, id: "shipped" }, { ...fish, tankTransfer: { status: "in_transit" } }]) {
    assert.equal(matchesFishArchiveScope(item, "available", out), false);
    assert.equal(matchesFishArchiveScope(item, "lost", out), false);
    assert.equal(matchesFishArchiveScope(item, "all", out), true);
  }
  assert.deepEqual(fishArchiveLabels({ ...fish, id: "shipped" }, out), ["已出库"]);
});

test("ID, current fish code, old order code, owner and order number all find lost fish", () => {
  const lost = { ...fish, lost: true };
  const order = { id: "o", orderNo: "SO-2026-3510", contactPerson: "测试负责人", items: [{ stockItemId: fish.id, fishCode: "OLD-003" }] };
  for (const query of ["stocka1", "f001", "old003", "测试负责人", "SO-2026-3510", "粉蓝"]) {
    assert.equal(matchesFishArchiveQuery(lost, query, "粉蓝 A1", [order]), true, query);
  }
  assert.equal(matchesFishArchiveQuery(lost, "不存在", "粉蓝 A1", [order]), false);
});

test("reshipped original fish retain order links and historical codes after order.items replacement", () => {
  const order = { id: "o", orderNo: "SO-1", items: [{ stockItemId: "replacement" }], date: "2026-12-01" };
  const shipments = [{ orderId: "o", itemStockIds: [fish.id], damageEvents: [{ replacements: [{ originalStockItemId: fish.id, originalFishCode: "ORIGINAL-9", replacementStockItemId: "replacement" }] }] }];
  const relations = buildFishArchiveRelations([order], shipments);
  assert.deepEqual(relations.get(fish.id).orders, [order]);
  assert.equal(matchesFishArchiveQuery({ ...fish, lost: true }, "original9", "", [], relations.get(fish.id).historicalCodes), true);
  assert.equal(relations.get("replacement").orders.length, 1);
});

test("archive retains cancelled and removed-item history, but never exposes invisible order links", () => {
  const cancelled = { id: "old", status: "cancelled", date: "2026-11-01", items: [{ stockItemId: fish.id, inventoryRemovedAt: "2026-11-02" }] };
  const relations = buildFishArchiveRelations([cancelled], [{ orderId: "not-authorised", itemStockIds: [fish.id] }]);
  assert.deepEqual(relations.get(fish.id).orders, [cancelled]);
});
