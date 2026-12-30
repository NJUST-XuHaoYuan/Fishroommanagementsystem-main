import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyReturnDraft, originalTankChoice, reviewShipmentReturns, shipmentCancellationPayload,
  shipmentCancelPreviewFromPayload, updateReturnDraft, validCancellationReceipt, mergeReturnHistory,
} from "./shipmentCancellation.ts";

function preview(count = 4) {
  const tanks = Array.from({ length: 5 }, (_, i) => ({ id: "t" + i, siteId: "a", name: "主缸" + i }));
  const candidates = [{ stockItemId: "extra", fishCode: "补录", subTankId: "t4", tankName: "主缸4" }];
  const items = Array.from({ length: count }, (_, i) => ({
    stockItemId: "f" + i, fishCode: "", productName: "合成商品", siteId: "a", batchNo: "QA",
    subTankId: tanks[i % 5].id, tankName: tanks[i % 5].name, candidates, restoreTransfer: false,
  }));
  return { ok: true, shipmentId: "shipment", orderNo: "QA", reviewToken: "snapshot", items, tanks };
}
const fill = (p, draft = emptyReturnDraft) => updateReturnDraft(draft, { type: "fill", preview: p });
const choose = (draft, stockItemId, choice) => updateReturnDraft(draft, { type: "choose", stockItemId, choice });
const merge = { mode: "merge", duplicateStockItemId: "extra", subTankId: "t4" };
const other = { mode: "restore", duplicateStockItemId: "", subTankId: "t3" };

test("a compact receipt matches exactly this batch, its merged duplicates and the affected history", () => {
  const p = preview(2);
  const body = shipmentCancellationPayload(p, choose(fill(p), "f0", merge).choices, true);
  const receipt = {
    ok: true, batchUpdates: [],
    returnHistory: { stockItemIds: ["extra","f1","f0"], records: [{ stockItemId: "f0", text: "补录时的状态" }] },
    orderDelta: { base: "22", version: "23", partial: true,
      orders: { updates: [], removed: [] }, stock: { updates: [], removed: ["extra"] },
      shipments: { updates: [], removed: [p.shipmentId] } },
  };
  assert.ok(validCancellationReceipt(receipt, p, body));
  assert.deepEqual(mergeReturnHistory([{ stockItemId:"extra" },{ stockItemId:"f0" },{ stockItemId:"other" }],
    receipt.returnHistory), [{ stockItemId:"other" }, ...receipt.returnHistory.records]);
  for (const corrupt of [
    r => { r.orderDelta.version = "22"; },
    r => { r.orderDelta.stock.removed = []; },
    r => { r.orderDelta.stock.removed.push("f1"); },
    r => { r.orderDelta.shipments.removed = ["wrong"]; },
    r => { r.orderDelta.shipments.removed.push("wrong"); },
    r => { r.returnHistory.stockItemIds = ["f0","f0","f1"]; },
    r => { r.returnHistory.records.push({ stockItemId:"other" }); },
    r => { r.returnHistory.records.push({ stockItemId:"extra" }); },
    r => { r.batchUpdates.push(null); },
  ]) {
    const invalid = structuredClone(receipt);
    corrupt(invalid);
    assert.equal(validCancellationReceipt(invalid, p, body),false,String(corrupt));
  }
  const legacy = {ok:true, orders:[], shipments:[{id:"unrelated"}], stock:[{id:"f0"},{id:"f1"}]};
  assert.ok(validCancellationReceipt(legacy,p,body));
  assert.ok(!validCancellationReceipt({...legacy, stock:[...legacy.stock,{id:"extra"}]},p,body));
  p.items[1].restoreTransfer = true;
  const direct = shipmentCancellationPayload(p,choose(fill(p), "f0", merge).choices,true);
  receipt.orderDelta.stock.removed.push("f1");
  assert.ok(validCancellationReceipt(receipt,p,direct));
});

test("54 unselected returns use their own original tanks and still require explicit confirmation", () => {
  const p = preview(54);
  assert.throws(() => shipmentCancellationPayload(p, {}, false), /第 1 条/);
  const draft = fill(p);
  assert.equal(draft.confirmation, "unchecked");
  assert.equal(draft.filledIds.length, 54);
  assert.equal(reviewShipmentReturns(p, draft.choices).original, 54);
  assert.throws(() => shipmentCancellationPayload(p, draft.choices, false), /勾选确认/);
  assert.deepEqual(shipmentCancellationPayload(p, draft.choices, true), {
    shipmentId: p.shipmentId, reviewToken: p.reviewToken, confirmedPhysicalReturn: true,
    returnItems: p.items.map(({ stockItemId, subTankId }) => ({ stockItemId, subTankId })),
  });
});

test("fill and undo preserve complete and incomplete overrides, including changes after filling", () => {
  const p = preview(6);
  const partial = { ...other, subTankId: "" };
  const started = { ...emptyReturnDraft, choices: { f0: merge, f1: partial, f2: { ...merge, duplicateStockItemId: "" } } };
  const filled = fill(p, started);
  assert.deepEqual(filled.filledIds, ["f3", "f4", "f5"]);
  const review = reviewShipmentReturns(p, filled.choices);
  assert.deepEqual(review.issues.map(i => [i.index, i.field]), [[1, "tank"], [2, "duplicate"]]);
  assert.equal(review.usedDuplicates.size, 1);
  assert.throws(() => shipmentCancellationPayload(p, filled.choices, true), /第 2 条/);
  const edited = choose(filled, "f5", other);
  const undone = updateReturnDraft(edited, { type: "undo" });
  assert.deepEqual(undone.choices, { ...started.choices, f5: other });
  assert.deepEqual(undone.filledIds, []);
});

test("edits invalidate approval, returning to original never retains a former merge location", () => {
  const p = preview(2);
  const initial = choose(fill(p), "f0", merge);
  const checked = updateReturnDraft(initial, { type: "confirm", checked: true });
  assert.equal(checked.confirmation, "confirmed");
  assert.equal(choose(checked, "f0", merge), checked);
  const changed = choose(checked, "f0", originalTankChoice(p.items[0]));
  assert.equal(changed.confirmation, "changed");
  assert.equal(updateReturnDraft(checked, { type: "undo" }).confirmation, "changed");
  assert.deepEqual(shipmentCancellationPayload(p, changed.choices, true).returnItems[0], { stockItemId: "f0", subTankId: "t0" });
  assert.equal(updateReturnDraft(checked, { type: "reset" }), emptyReturnDraft);
});

test("duplicate stock, changed location, hidden tank and missing candidate cannot count as completed", () => {
  const p = preview(2);
  const reused = { f0: merge, f1: merge };
  assert.throws(() => shipmentCancellationPayload(p, reused, true), /第 2 条.*已被选用/);
  for (const wrong of [{ ...merge, subTankId: "t0" }, { ...merge, duplicateStockItemId: "missing" },
    { ...other, subTankId: "deleted" }, { ...other, mode: "unknown" }]) {
    const choices = { f0: wrong, f1: merge };
    assert.equal(reviewShipmentReturns(p, choices).issues[0].index, 0);
    assert.throws(() => shipmentCancellationPayload(p, choices, true), /第 1 条/);
  }
  assert.deepEqual(shipmentCancellationPayload(p, { f0: other, f1: merge }, true).returnItems[1],
    { stockItemId: "f1", subTankId: "t4", duplicateStockItemId: "extra" });
});

test("transfers never become returns, missing original tanks require an explicit new destination", () => {
  const p = preview(3);
  p.items[0].restoreTransfer = true;
  p.items[1].subTankId = "removed";
  const draft = fill(p);
  assert.deepEqual(draft.filledIds, ["f2"]);
  const review = reviewShipmentReturns(p, draft.choices);
  assert.equal(review.transfers, 1);
  assert.deepEqual(review.issues.map(i => i.index), [1]);
  assert.deepEqual(shipmentCancellationPayload(p, { ...draft.choices, f1: other }, true).returnItems.map(i => i.stockItemId), ["f1","f2"]);
  for (const item of p.items) item.restoreTransfer = true;
  assert.equal(fill(p), emptyReturnDraft);
  assert.throws(() => shipmentCancellationPayload(p, {}, false), /勾选确认/);
  assert.deepEqual(shipmentCancellationPayload(p, {}, true).returnItems, []);
});

test("malformed and cross-shipment previews fail closed", () => {
  const p = preview();
  assert.equal(shipmentCancelPreviewFromPayload(p, "another"), null);
  assert.equal(shipmentCancelPreviewFromPayload(p, p.shipmentId).items.length, 4);
  for (const patch of [{ reviewToken: "" }, { items: [] }, { items: [p.items[0],p.items[0]] }, { tanks: [null] }]) {
    assert.equal(shipmentCancelPreviewFromPayload({ ...p, ...patch }, p.shipmentId), null);
  }
});
