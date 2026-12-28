import type { Order, Shipment, ShippingFeeMode } from "../store";
import { orderReceivable, shippingSettlementSummary } from "../../../server/shipping-settlement.mjs";

export const SHIPPING_FEE_MODE_OPTIONS: Array<{ value: ShippingFeeMode; label: string; hint: string }> = [
  { value: "collect", label: "到付", hint: "客户向承运方支付，不计订单应收" },
  { value: "prepaid", label: "寄付", hint: "运费计入订单应收" },
  { value: "free", label: "包邮", hint: "实际运费计入包邮折扣" },
];

export function orderShippingFeeMode(order?: Pick<Order, "shippingFeeMode" | "source"> | null): ShippingFeeMode {
  if (["线下", "线下自提"].includes(String(order?.source ?? "").trim())) return "collect";
  return order?.shippingFeeMode === "collect" || order?.shippingFeeMode === "free"
    ? order.shippingFeeMode
    : "prepaid";
}

export function shippingFeeModeLabel(mode?: ShippingFeeMode | string): string {
  return SHIPPING_FEE_MODE_OPTIONS.find((option) => option.value === mode)?.label ?? "寄付";
}

export function shipmentCountsForFees(shipment: Shipment): boolean {
  return shipment.status !== "preparing";
}

export function shipmentHasPendingActualShippingFee(order: Order, shipment: Shipment): boolean {
  const mode = orderShippingFeeMode(order);
  if (mode === "collect" || shipment.shipMethod === "pickup" || !shipmentCountsForFees(shipment)) return false;
  return Number(shipment.actualShippingFee ?? 0) <= 0 && !((order.shippingSettlementTiming || order.shippingSettlementVersion === 1) && shipment.actualShippingFeeRecordedAt);
}

export function orderHasPendingActualShippingFee(order: Order, shipments: Shipment[]): boolean {
  return shipments.some((shipment) =>
    shipment.orderId === order.id && shipmentHasPendingActualShippingFee(order, shipment)
  );
}

export function getBillableShippingFee(order: Order, shipments: Shipment[]): number {
  if (order.shippingSettlementTiming && orderShippingFeeMode(order) === "prepaid") return shippingSettlementSummary(order, shipments).shippingDue;
  if (orderShippingFeeMode(order) === "collect") return 0;
  const active = shipments.filter((shipment) => shipment.orderId === order.id && shipmentCountsForFees(shipment));
  if (active.length === 0) return Number(order.shippingFee ?? 0);
  if (active.some((shipment) => shipmentHasPendingActualShippingFee(order, shipment))) {
    return Number(order.shippingFee ?? 0);
  }
  return active.reduce((sum, shipment) => sum + Number(shipment.actualShippingFee ?? 0), 0);
}

export function getOrderReceivable(order: Order, shipments: Shipment[]) {
  return orderReceivable(order, shipments, { billableShippingFee: getBillableShippingFee(order, shipments) });
}

export function hasActualShippingFee(order: Order, shipments: Shipment[]): boolean {
  if (order.shippingSettlementTiming && orderShippingFeeMode(order) === "prepaid") return shippingSettlementSummary(order, shipments).finalized;
  if (orderShippingFeeMode(order) === "collect") return false;
  const active = shipments.filter((shipment) => shipment.orderId === order.id && shipmentCountsForFees(shipment));
  return active.length > 0 && !active.some((shipment) => shipmentHasPendingActualShippingFee(order, shipment));
}

export function shippingFeeAdjustmentForOrder(order: Order, shipments: Shipment[]): number {
  if (orderShippingFeeMode(order) !== "prepaid" || !hasActualShippingFee(order, shipments)) return 0;
  return getBillableShippingFee(order, shipments) - Number(order.shippingFee ?? 0);
}

export function shippingDiscountForOrder(order: Order, shipments: Shipment[]): number {
  return orderShippingFeeMode(order) === "free" ? getBillableShippingFee(order, shipments) : 0;
}

export function customerShippingCharge(order: Order, shipments: Shipment[]): number {
  return orderShippingFeeMode(order) === "prepaid" ? getBillableShippingFee(order, shipments) : 0;
}
