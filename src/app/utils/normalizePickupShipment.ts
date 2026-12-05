/** Old pickups were completed at outbound; new pickups wait for video and confirmation. */
export function normalizePickupShipment<T extends Record<string, unknown>>(shipment: T): T {
  if (shipment.shipMethod !== "pickup") return shipment;
  return {
    ...shipment,
    ...(shipment.packingWorkflowVersion === 1 ? {} : { status: "delivered" }),
    actualShippingFee: 0,
  };
}
