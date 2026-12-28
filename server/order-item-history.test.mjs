import assert from "node:assert/strict";
import test from "node:test";
import { appendOrderItemHistory, assertOrderItemHistoryUnchanged } from "./order-item-history.mjs";

test("cancellation snapshots retain only scoped item details and distinguish unknown from zero price", () => {
  const state = {
    products: [{ id: "p", name: "蓝吊", size: "4–6 cm", notes: "hidden" }],
    stock: [{ id: "b", code: "code-b", notes: "hidden" }],
  };
  const order = { items: [
    { stockItemId: "a", productId: "p", price: 10 },
    { stockItemId: "b", productId: "p", price: 0, care: { notes: "hidden" } },
    { stockItemId: "c", productId: "missing", fishCode: "code-c" },
  ] };
  const history = appendOrderItemHistory(state, order, {
    kind: "cancel_outbound", stockItemIds: ["b", "c", "legacy"], time: "2026-12-01", id: "audit",
  });
  state.products[0].name = "renamed";
  assert.deepEqual(history, [{
    kind: "cancel_outbound", time: "2026-12-01", id: "audit", source: "audit", itemCount: 3,
    items: [
      { stockItemId: "b", productId: "p", name: "蓝吊", size: "4–6 cm", fishCode: "code-b", price: 0 },
      { stockItemId: "c", productId: "missing", name: "商品名称未留存", fishCode: "code-c" },
    ],
  }]);
  assert.equal(order.orderItemHistory, undefined);
});

test("clients cannot create, modify or remove history even when editing an old order", () => {
  const row = { id: "e1", time: "2026-12-01", kind: "return", items: [{ name: "蓝吊" }] };
  const current = { orderItemHistory: [row] };
  const immutable = { code: "ORDER_ITEM_HISTORY_IMMUTABLE", statusCode: 409 };
  assert.throws(() => assertOrderItemHistoryUnchanged(null, current, { partial: true }), immutable);
  assert.throws(() => assertOrderItemHistoryUnchanged(current, {}), immutable);
  assert.throws(() => assertOrderItemHistoryUnchanged(current, { orderItemHistory: [{ ...row, refundAmount: 10 }] }), immutable);
  assert.doesNotThrow(() => assertOrderItemHistoryUnchanged(current, { notes: "edit" }, { partial: true }));
  assert.doesNotThrow(() => assertOrderItemHistoryUnchanged(current, structuredClone(current)));
});
