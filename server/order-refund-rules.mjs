const ACTUALLY_SHIPPED_STATUSES = new Set(["shipped", "delivered", "damaged"]);

export function shipmentHasActuallyShipped(shipment = {}) {
  if (!shipment || typeof shipment !== "object") return false;
  const status = String(shipment.status ?? "").trim();
  if (shipment.shipMethod === "pickup" && shipment.packingWorkflowVersion !== 1 && status !== "preparing") return true;
  return ACTUALLY_SHIPPED_STATUSES.has(status) || Boolean(String(shipment.shippedAt ?? "").trim());
}

export function orderHasActuallyShipped(shipments = [], orderId = "") {
  const normalizedOrderId = String(orderId ?? "").trim();
  if (!normalizedOrderId) return false;
  return (Array.isArray(shipments) ? shipments : []).some((shipment) =>
    String(shipment?.orderId ?? "") === normalizedOrderId && shipmentHasActuallyShipped(shipment)
  );
}

// A backfilled refund can predate a shipment that is already complete when entered.
// Zone-less form values are China local time, independent of the API host's timezone.
export function businessTime(value) {
  const iso = String(value ?? "").trim().replace(" ", "T");
  if (!iso) return NaN;
  const stamp = iso.length === 10 ? iso + "T00:00:00" : iso;
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp) ? stamp : stamp + "+08:00");
}

export function refundPrecedesShipment(refundAt, shippedAt) {
  return businessTime(refundAt) < businessTime(shippedAt);
}

export function refundStageForOrder(order, shipments, refundAt) {
  const fulfilled = (Array.isArray(shipments) ? shipments : []).filter(shipment =>
    order.id && String(shipment?.orderId ?? "").trim() === String(order.id).trim() && shipmentHasActuallyShipped(shipment));
  if (!fulfilled.length) return order.status === "completed" ? "after_shipment" : "before_shipment";
  const shippedByRefund = fulfilled.some(shipment => {
    const actual = shipment.shipMethod === "pickup" ? shipment.deliveredAt || shipment.shippedAt : shipment.shippedAt;
    // If only a status survived, retain that evidence instead of treating a planned date as actual.
    return !refundPrecedesShipment(refundAt, actual);
  });
  return shippedByRefund ? "after_shipment" : "before_shipment";
}
