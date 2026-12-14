import test from "node:test";
import assert from "node:assert/strict";
import { originalOrderSalesAmount, captureOrderSalesAmount, preserveOrderSalesSnapshots,
  refundMetadataForOrder, assertOrderSalesMetadataUnchanged, effectiveOrderSalesAmount,
  applyOrderSalesAmountRevision, repairOrderSalesAmount } from "./order-sales-snapshots.mjs";
import { appendShipmentDamageEvent, snapshotDamageReplacements } from "./shipment-damage-utils.mjs";

test("original agreement uses declared prepaid fee and remains intact after return or cancellation", () => {
  const original = { id: "o", items: [{ price: 100 }, { price: 80 }], shippingFeeMode: "prepaid", shippingFee: 30, packagingFee: 15, discount: 5 };
  assert.equal(originalOrderSalesAmount(original), 220);
  const next = preserveOrderSalesSnapshots({ orders: [original] }, { orders: [{ ...original, status: "cancelled", items: [] }] }, "2026-11-19T12:00:00");
  assert.deepEqual(next.orders[0].salesAmountSnapshot, { amount: 220, source: "legacy", capturedAt: "2026-11-19T12:00:00" });
  assert.equal(captureOrderSalesAmount(next.orders[0], "later").salesAmountSnapshot.amount, 220);
  assert.equal(originalOrderSalesAmount({ ...original, shippingFeeMode: "free" }), 190);
  assert.equal(originalOrderSalesAmount({ ...original, source: "线下自提" }), 190);
});

test("server metadata cannot be forged, dropped or changed through a general order write", () => {
  const order = captureOrderSalesAmount({ items: [{ price: 100 }], payments: [{ id: "p", type: "refund", refundStage: "before_shipment" }] }, "now", "created");
  assert.doesNotThrow(() => assertOrderSalesMetadataUnchanged(order, { notes: "ordinary edit" }));
  assert.throws(() => assertOrderSalesMetadataUnchanged(order, { ...order, salesAmountSnapshot: { ...order.salesAmountSnapshot, amount: 1 } }), error => error.code === "ORDER_SALES_SNAPSHOT_IMMUTABLE");
  assert.throws(() => assertOrderSalesMetadataUnchanged(order, { payments: [{ ...order.payments[0], refundStage: "after_shipment" }] }), error => error.code === "ORDER_SALES_SNAPSHOT_IMMUTABLE");
  assert.throws(() => assertOrderSalesMetadataUnchanged(order, { items: [] }, { partial: false }));
  assert.throws(() => assertOrderSalesMetadataUnchanged(order, { salesAmountCurrent: { ...order.salesAmountCurrent, amount: 1 } }));
  assert.throws(() => assertOrderSalesMetadataUnchanged(order, { salesAmountRevisions: [{ amount: 1 }] }));
  assert.throws(() => assertOrderSalesMetadataUnchanged(undefined, { salesAmountCurrent: order.salesAmountCurrent }));
});

test("ordinary edits revise effective sales with a server audit while original agreement is immutable", () => {
  const original = captureOrderSalesAmount({ id: "o", items: [{ stockItemId: "a", price: 3000 }], shippingFeeMode: "prepaid", shippingFee: 20, packagingFee: 15, discount: 0 }, "created", "created");
  const edited = applyOrderSalesAmountRevision(original, { ...original, items: [{ stockItemId: "a", price: 3200 }, { stockItemId: "b", price: 1000 }], shippingFee: 30, discount: 100 }, { time: "edited", operator: "tester" });
  assert.deepEqual(effectiveOrderSalesAmount(edited), { amount: 4145, legacy: false });
  assert.deepEqual(edited.salesAmountSnapshot, original.salesAmountSnapshot);
  assert.equal(edited.salesAmountRevisions.length, 1);
  assert.equal(edited.salesAmountRevisions[0].beforeAmount, 3035);
  assert.equal(edited.salesAmountRevisions[0].delta, 1110);
  assert.equal(edited.salesAmountRevisions[0].operator, "tester");
  const persisted = preserveOrderSalesSnapshots({ orders: [original] }, { orders: [edited] }, "persisted").orders[0];
  assert.deepEqual(persisted.salesAmountCurrent, edited.salesAmountCurrent);
  assert.deepEqual(persisted.salesAmountRevisions, edited.salesAmountRevisions);
});

test("after-sale removal and finance operations do not erase sales, including subsequent normal edits", () => {
  const original = captureOrderSalesAmount({ id: "o", items: [{ stockItemId: "a", price: 50 }, { stockItemId: "b", price: 50 }] }, "created", "created");
  const returned = preserveOrderSalesSnapshots({ orders: [original] }, { orders: [{ ...original, items: [original.items[1]], payments: [{ type: "refund", amount: 50 }], status: "damaged" }] }, "return").orders[0];
  assert.equal(effectiveOrderSalesAmount(returned).amount, 100);
  const edited = applyOrderSalesAmountRevision(returned, { ...returned, items: [{ stockItemId: "b", price: 80 }] }, { time: "edit", operator: "tester" });
  assert.equal(effectiveOrderSalesAmount(edited).amount, 130);
  const restored = applyOrderSalesAmountRevision(edited, { ...edited, items: [...edited.items, { stockItemId: "a", price: 50 }] }, { time: "restore", operator: "tester" });
  assert.equal(effectiveOrderSalesAmount(restored).amount, 130, "same fish restored to same order must not double the original sale");
  const removedDuringEdit = applyOrderSalesAmountRevision(restored, { ...restored, items: [restored.items[0]] }, { time: "remove", operator: "tester" });
  assert.equal(effectiveOrderSalesAmount(removedDuringEdit).amount, 130);
  assert.equal(removedDuringEdit.salesAmountRevisions.at(-1).itemChanges[0].change, "removed_preserved");
});

test("actual freight reconciliation and receipts cannot enter sales through common preservation", () => {
  const original = captureOrderSalesAmount({ id: "o", items: [{ stockItemId: "a", price: 100 }], shippingFee: 20, shippingFeeMode: "prepaid" }, "created", "created");
  const result = preserveOrderSalesSnapshots({ orders: [original], shipments: [] }, { orders: [{ ...original, payments: [{ amount: 999 }], status: "shipped" }], shipments: [{ orderId: "o", actualShippingFee: 40 }] }, "later");
  assert.equal(effectiveOrderSalesAmount(result.orders[0]).amount, 120);
  assert.equal(result.orders[0].salesAmountRevisions.length, 0);
  const notesOnly = applyOrderSalesAmountRevision(result.orders[0], { ...result.orders[0], notes: "some note" }, { time: "notes", operator: "tester" });
  assert.deepEqual(notesOnly.salesAmountCurrent, original.salesAmountCurrent);
  assert.equal(notesOnly.salesAmountRevisions.length, 0);
});

test("legacy drift is never guessed; explicit repair preserves the original and documents evidence", () => {
  const legacy = { id: "o", items: [{ stockItemId: "a", price: 3000 }, { stockItemId: "b", price: 43810 }], salesAmountSnapshot: { amount: 3000, source: "created", capturedAt: "old" } };
  assert.equal(effectiveOrderSalesAmount(legacy).amount, 3000);
  const untouched = preserveOrderSalesSnapshots({ orders: [legacy] }, { orders: [legacy] }, "now").orders[0];
  assert.equal(untouched.salesAmountCurrent, undefined);
  const repaired = repairOrderSalesAmount(legacy, { amount: 46810, time: "repair", operator: "system", reason: "审计确认普通追加商品，未退款未报损", evidence: { orderNo: "SO-2026-3399" } });
  assert.deepEqual(effectiveOrderSalesAmount(repaired), { amount: 46810, legacy: false });
  assert.deepEqual(repaired.salesAmountSnapshot, legacy.salesAmountSnapshot);
  assert.equal(repaired.salesAmountRevisions[0].delta, 43810);
  assert.equal(repaired.salesAmountRevisions[0].source, "historical_repair");
  assert.throws(() => repairOrderSalesAmount(legacy, { amount: 1 }));
  const edited = applyOrderSalesAmountRevision(repaired, { ...repaired, items: [legacy.items[0], { ...legacy.items[1], price: 43820 }] }, { time: "edit", operator: "tester" });
  assert.equal(effectiveOrderSalesAmount(edited).amount, 46820);
  assert.equal(edited.salesAmountCurrent.revision, 2);
});

test("uncertain historical sale remains reviewable and protected until evidence-backed repair resolves it", () => {
  const original = { id: "review-order", items: [{ stockItemId: "a", price: 2000 }],
    salesAmountSnapshot: { amount: 1800, source: "created", capturedAt: "old" },
    salesAmountReview: { status: "pending", reason: "历史退鱼后换鱼，不能由现值反推成交额" } };
  assert.deepEqual(effectiveOrderSalesAmount(original), { amount: 1800, legacy: true });
  const captured = captureOrderSalesAmount(original, "now");
  assert.deepEqual(effectiveOrderSalesAmount({ ...captured, salesAmountCurrent: { ...captured.salesAmountCurrent, legacy: false } }), { amount: 1800, legacy: true });
  const preserved = preserveOrderSalesSnapshots({ orders: [captured] }, { orders: [{ ...captured, notes: "receipt" }] }, "later").orders[0];
  assert.deepEqual(preserved.salesAmountReview, original.salesAmountReview);
  assert.throws(() => assertOrderSalesMetadataUnchanged(captured, { salesAmountReview: { status: "resolved" } }));
  const { salesAmountReview: removed, ...dropped } = captured;
  assert.throws(() => assertOrderSalesMetadataUnchanged(captured, dropped, { partial: false }));
  assert.deepEqual(preserveOrderSalesSnapshots({ orders: [captured] }, { orders: [{ ...dropped, notes: "server operation" }] }, "later").orders[0].salesAmountReview, original.salesAmountReview);
  const repaired = repairOrderSalesAmount(captured, { amount: 2000, time: "resolved", operator: "auditor", reason: "原单和追加交易凭据已核对" });
  assert.deepEqual(effectiveOrderSalesAmount(repaired), { amount: 2000, legacy: false });
  assert.equal(repaired.salesAmountReview.status, "resolved");
  assert.equal(repaired.salesAmountReview.resolvedBy, "auditor");
  assert.equal(repaired.salesAmountReview.resolutionRevision, repaired.salesAmountCurrent.revision);
});

test("refund business facts survive partial shipment and missing completed shipment history", () => {
  const order = { id: "o", status: "completed", items: [{ stockItemId: "a", productId: "p", price: 60 }] };
  assert.equal(refundMetadataForOrder(order, [], { time: "now" }).refundStage, "after_shipment");
  const before = refundMetadataForOrder({ ...order, status: "shipped" }, [{ orderId: "o", status: "shipped" }], { time: "now", stage: "before_shipment", stockItemIds: ["a"] });
  assert.equal(before.refundStage, "before_shipment"); assert.deepEqual(before.refundItems.map(item => item.stockItemId), ["a"]);
});

test("backfilled refunds use actual dispatch or pickup time even if recorded after completion", () => {
  const order = { id: "o", status: "completed" };
  const shipped = { orderId: "o", status: "shipped", shippedAt: "2026-12-12T05:00:00Z" };
  const pickedUp = { orderId: "o", status: "delivered", shipMethod: "pickup", deliveredAt: "2026-12-12T13:00:00+08:00" };
  for (const fulfillment of [shipped, pickedUp]) {
    assert.equal(refundMetadataForOrder(order, [fulfillment], { time: "2026-12-12T12:59" }).refundStage, "before_shipment");
    assert.equal(refundMetadataForOrder(order, [fulfillment], { time: "2026-12-12T13:00" }).refundStage, "after_shipment");
  }
});

test("replacement snapshots use effective current sale price and preserve legacy unknown prices as unknown", () => {
  const result = snapshotDamageReplacements({ replacements: [{ originalStockItemId: "a", replacementStockItemId: "b" }],
    stock: [{ id: "b", productId: "p", basePrice: 90, priceMode: "product" }], products: [{ id: "p", defaultPrice: 150 }] });
  assert.equal(result[0].replacementSalePrice, 150);
  const legacy = { id: "s", status: "damaged", damageResolution: "reship", shippedAt: "2026-10-10T10:00:00", damageAmount: 500,
    damageReplacements: [{ originalStockItemId: "old", replacementStockItemId: "old-new" }] };
  const events = appendShipmentDamageEvent(legacy, { id: "new", time: "2026-11-19", resolution: "reship", replacements: result, replacementSaleAmount: 150 });
  assert.equal(events.length, 2); assert.equal(events[0].legacy, true); assert.equal(events[0].time, legacy.shippedAt);
  assert.equal(events[0].replacementSaleAmount, undefined); assert.equal(events[0].replacements[0].replacementSalePrice, undefined);
});

test("an explicit free replacement is priced at zero while missing, null and blank prices stay unknown", () => {
  for (const price of [0, null, undefined, "", " "]) {
    const replacements = snapshotDamageReplacements({ replacements: [{ originalStockItemId: "a", replacementStockItemId: "b" }],
      stock: [{ id: "b", productId: "p", priceMode: "manual", basePrice: price }], products: [{ id: "p", defaultPrice: 150 }] });
    assert.equal(replacements[0].replacementSalePrice, price === 0 ? 0 : undefined);
  }
});
