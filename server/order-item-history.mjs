import { isDeepStrictEqual } from "node:util";

const text = value => String(value ?? "").trim();

// Dedicated edits are partial. A generic state patch has already been merged
// against its baseline, so omitting a previously saved history is a deletion.
export function assertOrderItemHistoryUnchanged(before, after, { partial = false } = {}) {
  if (partial && !Object.hasOwn(after, "orderItemHistory")) return;
  if (!isDeepStrictEqual(before?.orderItemHistory, after?.orderItemHistory)) {
    throw Object.assign(new Error("订单商品处理记录由系统保存，不能手工修改"), {
      statusCode: 409, code: "ORDER_ITEM_HISTORY_IMMUTABLE",
    });
  }
}

// Read the locked, pre-operation order. Never retain the customer, personnel,
// shipping address, evidence or tank data from the full cancellation audit.
export function appendOrderItemHistory(state, order, { id, time, kind, stockItemIds, refundAmount }) {
  const selected = new Set(stockItemIds.map(text).filter(Boolean));
  const items = (order.items ?? []).filter(item => selected.has(text(item?.stockItemId))).map(item => {
    const stockItemId = text(item.stockItemId);
    const productId = text(item.productId);
    const product = (state.products ?? []).find(row => row?.id === productId);
    const fishCode = text(item.fishCode) || text((state.stock ?? []).find(row => row?.id === stockItemId)?.code);
    return {
      stockItemId,
      ...(productId && { productId }),
      name: text(product?.name) || "商品名称未留存",
      ...(text(product?.size) && { size: text(product.size) }),
      ...(fishCode && { fishCode }),
      ...(Number.isFinite(item.price) && { price: item.price }),
    };
  });
  const event = {
    id, time, kind, items,
    source: kind === "cancel_outbound" ? "audit" : "order",
    ...(selected.size > items.length && { itemCount: selected.size }),
    ...(kind === "return" && refundAmount > 0 && { refundAmount }),
  };
  return [...(order.orderItemHistory ?? []), event];
}
