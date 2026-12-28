// Browser-safe fee calculation shared by orders, shipping and finance.
export const SHIPPING_FEE_MODES = new Set(["collect", "prepaid", "free"]);

export function normalizeShippingFeeMode(value, source = "") {
  if (["线下", "线下自提"].includes(String(source ?? "").trim())) return "collect";
  return SHIPPING_FEE_MODES.has(String(value ?? "")) ? String(value) : "prepaid";
}

function roundMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

export function calculateOrderFeeBreakdown(order = {}, adjustments = {}) {
  const items = Array.isArray(order?.items) ? order.items : [];
  const itemSubtotal = roundMoney(items.reduce(
    (sum, item) => sum + Number(item?.price ?? 0),
    0
  ));
  const recordedDiscount = roundMoney(Math.max(0, Number(order?.discount ?? 0)));
  const orderShippingFee = roundMoney(Math.max(0, Number(order?.shippingFee ?? 0)));
  const billableShippingFee = roundMoney(Math.max(
    0,
    Number(adjustments?.billableShippingFee ?? orderShippingFee)
  ));
  const shippingFeeAdjustment = roundMoney(billableShippingFee - orderShippingFee);
  const shippingFeeMode = normalizeShippingFeeMode(order?.shippingFeeMode, order?.source);
  const shippingDiscount = shippingFeeMode === "free" ? billableShippingFee : 0;
  const customerShippingFee = shippingFeeMode === "prepaid" ? billableShippingFee : 0;
  const packagingFee = roundMoney(Math.max(0, Number(order?.packagingFee ?? 0)));
  const recordedDamageRefundAdjustment = roundMoney(Math.max(
    0,
    Number(adjustments?.damageRefundAdjustment ?? 0)
  ));
  // A returned item leaves its original discount on the order. Preserve the
  // original fee-inclusive agreement, even if only freight or packaging remain.
  // Cap each reduction at the remaining bill, never the cash/refund ledger.
  const gross = Math.max(0, roundMoney(itemSubtotal + customerShippingFee + packagingFee));
  // After a partial return the face value can only reduce remaining goods.
  // Preserve the treatment of any separate manual discount, including legacy fees.
  const voucherFace = Math.min(recordedDiscount, Math.max(0, Number(order?.voucher?.amount) || 0));
  const manualDiscount = roundMoney(recordedDiscount - voucherFace);
  const discount = Math.min(recordedDiscount, gross, Math.max(itemSubtotal, manualDiscount));
  const totalDiscount = roundMoney(discount + shippingDiscount);
  const goodsNetTotal = Math.max(0, roundMoney(itemSubtotal - discount));
  const beforeDamage = roundMoney(gross - discount);
  const damageRefundAdjustment = Math.min(recordedDamageRefundAdjustment, beforeDamage);
  const calculatedReceivable = roundMoney(beforeDamage - damageRefundAdjustment);

  return {
    itemSubtotal,
    discount,
    ...(discount < recordedDiscount ? { recordedDiscount } : {}),
    goodsNetTotal,
    orderShippingFee,
    billableShippingFee,
    shippingFeeAdjustment,
    shippingFeeMode,
    shippingDiscount,
    customerShippingFee,
    totalDiscount,
    packagingFee,
    damageRefundAdjustment,
    ...(damageRefundAdjustment < recordedDamageRefundAdjustment ? { recordedDamageRefundAdjustment } : {}),
    calculatedReceivable,
  };
}
