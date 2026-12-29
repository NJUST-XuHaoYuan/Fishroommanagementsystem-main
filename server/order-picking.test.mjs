import test from "node:test";
import assert from "node:assert/strict";
import { pendingOrderShipments, pendingPickingPreview, pickingNotesForPreview } from "./order-picking.mjs";

const batch = (id, ids, overrides = {}) => ({
  id, orderId: "o", itemStockIds: ids, status: "outbound", shipMethod: "express", ...overrides,
});
const makeState = () => {
  const order = { id: "o", siteId: "nj", status: "shipped", items: [
    ...["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"].map(stockItemId => ({ stockItemId })),
    { stockItemId: "removed", inventoryRemovedAt: "2026-12-29" },
  ] };
  const state = { orders: [order], shipments: [
    batch("first", ["one", "two", "removed", "missing"], { pickingSlip: {
      version: 1, orderId: "o", shipmentId: "first", siteId: "nj", items: [
        { stockItemId: "one", siteId: "other", location: "私密缸" },
        { stockItemId: "two", siteId: "nj" }, { stockItemId: "removed" }, { stockItemId: "missing" },
      ],
    } }),
    batch("picked-up", ["two"], { shipMethod: "pickup" }),
    batch("picking-up", ["three"], { shipMethod: "pickup", packingWorkflowVersion: 1 }),
    batch("cancelled", ["four"], { status: "preparing" }),
    batch("dispatched", ["five"], { shippedAt: "2026-12-29" }),
    batch("signed", ["six"], { deliveredAt: "2026-12-29" }),
    batch("other", ["seven"], { orderId: "other-order" }),
    batch("lost", ["eight"], { status: "damaged" }),
  ] };
  return { state, order };
};

test("order picking uses live inventory, snapshot positions and real shipping history, without altering archived slips", () => {
  const { state, order } = makeState();
  const before = structuredClone(state);
  const active = pendingOrderShipments(state, order);
  assert.deepEqual(active.map(sh => sh.itemStockIds), [["one"], ["three"]]);
  assert.deepEqual(active[0].pickingSlip.items.map(item => item.stockItemId), ["one"]);
  const preview = pendingPickingPreview(state, order, active, ["nj"]);
  assert.doesNotMatch(JSON.stringify(preview), /私密缸|removed|missing|picked-up/);
  assert.match(preview[0].pickingSlip.items[0].location, /无缸位查看权限/);
  assert.equal(preview[1].pickingSlip.historicalFallback, true);
  assert.deepEqual(pendingOrderShipments(state, order, "first"), [active[0]]);
  assert.deepEqual(state, before);
  for (const status of ["completed", "cancelled"]) {
    order.status = status;
    assert.throws(() => pendingOrderShipments(state, order), { code: "PICKING_LIST_EMPTY" });
  }
});

test("ambiguous stock, snapshot or shipment identity never produces a picking list", () => {
  for (const invalidate of [
    state => state.shipments.push(batch("double", ["one"])),
    state => state.shipments.push(batch("first", ["nine"])),
    state => { state.shipments[0].pickingSlip.orderId = "elsewhere"; },
    state => { state.shipments[0].pickingSlip.items = []; },
    state => { state.shipments[0].pickingSlip.items.push({ stockItemId: "one" }); },
  ]) {
    const { state, order } = makeState();
    invalidate(state);
    assert.throws(() => pendingOrderShipments(state, order), { statusCode: 409 });
  }
});

test("print request requires a one-to-one match even with reordered items and accepts blank notes", () => {
  const shipments = [batch("a", ["one", "two"])];
  const read = items => pickingNotesForPreview(shipments, { batches: [{ shipmentId: "a", status: "outbound", items }] });
  const valid = [{ stockItemId: "two", note: "  " }, { stockItemId: "one", note: "单独\n装袋" }];
  assert.deepEqual(read(valid), new Map([["a", new Map([["one", "单独 装袋"]])]]));
  for (const invalid of [[valid[0], valid[0]], [valid[0]], [], [null, valid[1]]]) {
    assert.throws(() => read(invalid), { code: "PICKING_LIST_CHANGED" });
  }
  assert.throws(() => read([valid[0], { stockItemId: "one", note: {} }]), { statusCode: 400 });
  assert.throws(() => pickingNotesForPreview(shipments, {}), { statusCode: 400 });
});
