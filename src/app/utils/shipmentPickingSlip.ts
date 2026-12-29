/** Fish-level picking facts only; order contact details are projected separately. */
export type ShipmentPickingItem = {
  stockItemId: string;
  fishCode: string;
  productId: string;
  productName: string;
  size: string;
  origin: string;
  imageUrl: string;
  siteId: string;
  siteName: string;
  tankGroupId: string;
  tankGroupName: string;
  subTankId: string;
  subTankName: string;
  location: string;
  locationKind: "tank" | "transfer" | "treatment" | "unknown";
};

export type ShipmentPickingSlip = {
  version: 1;
  id: string;
  shipmentId: string;
  orderId: string;
  orderNo: string;
  createdAt: string;
  createdBy: string;
  createdByName: string;
  siteId: string;
  siteName: string;
  shipMethod: "express" | "pickup";
  carrier: string;
  notes: string;
  historicalFallback?: boolean;
  /** Current contact information returned only by the authorized picking API. */
  orderInfo?: {
    ownerName: string;
    customerName: string;
    customerPhone: string;
    shippingAddress: string;
    source: string;
    platformOrderNo: string;
  };
  items: ShipmentPickingItem[];
};

export type PickingSafeShipment = {
  id: string;
  orderId: string;
  orderNo?: string;
  siteId?: string;
  status: string;
  shipMethod?: "express" | "pickup";
  carrier?: string;
  trackingNo?: string;
  createdAt?: string;
  outboundDate?: string;
  shipDate?: string;
  shippedAt?: string;
  deliveredAt?: string;
  notes?: string;
  packingWorkflowVersion?: 1;
  packingProof?: string[];
  packingVideos?: string[];
  packingProofUpdatedAt?: string;
  packingProofUpdatedBy?: string;
  packingProofUpdatedByName?: string;
};

export type ShipmentPickingEntry = { shipment: PickingSafeShipment; pickingSlip: ShipmentPickingSlip };

export function isPickingEntryForShipment(value: unknown, shipmentId: string): value is ShipmentPickingEntry {
  if (!value || typeof value !== "object") return false;
  const { shipment, pickingSlip: slip } = value as Partial<ShipmentPickingEntry>;
  if (!shipment || !slip || shipment.id !== shipmentId || slip.shipmentId !== shipmentId
    || shipment.orderId !== slip.orderId || slip.version !== 1 || !Array.isArray(slip.items) || !slip.items.length) return false;
  const ids = new Set<string>();
  return slip.items.every(item => {
    if (!item || typeof item.stockItemId !== "string" || !item.stockItemId.trim() || ids.has(item.stockItemId)
      || typeof item.productName !== "string" || typeof item.location !== "string"
      || !["tank", "transfer", "treatment", "unknown"].includes(item.locationKind)) return false;
    ids.add(item.stockItemId);
    return true;
  });
}

/** Group only the fish on this shipment, keeping each fish independently identifiable. */
export function groupPickingItems(items: ShipmentPickingItem[]) {
  const groups = new Map<string, { key: string; location: string; kind: ShipmentPickingItem["locationKind"]; items: ShipmentPickingItem[] }>();
  for (const item of items) {
    const key = JSON.stringify([item.siteId, item.tankGroupId, item.subTankId, item.locationKind, item.location]);
    if (!groups.has(key)) groups.set(key, { key, location: item.location || "位置待核对", kind: item.locationKind, items: [] });
    groups.get(key)!.items.push(item);
  }
  return [...groups.values()].sort((a, b) => a.location.localeCompare(b.location, "zh-CN", { numeric: true }));
}

export function pickingRecordedTime(value?: string) {
  const raw = String(value || "").trim();
  if (!raw) return "未留存";
  if (/[zZ]|[+-]\d{2}:\d{2}$/.test(raw)) {
    const timestamp = Date.parse(raw);
    if (Number.isFinite(timestamp)) return new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 16).replace("T", " ");
  }
  return raw.replace("T", " ").slice(0, 16);
}

export function isPendingPickingPreview(value: unknown, orderId: string): value is ShipmentPickingEntry[] {
  if (!Array.isArray(value) || !value.length) return false;
  const shipments = new Set<string>(), fish = new Set<string>();
  return value.every(entry => {
    const id = entry?.shipment?.id;
    if (typeof id !== "string" || !id.trim() || shipments.has(id) || !isPickingEntryForShipment(entry, id)
      || entry.shipment.orderId !== orderId || entry.shipment.status !== "outbound"
      || entry.shipment.shippedAt || entry.shipment.deliveredAt) return false;
    shipments.add(id);
    return entry.pickingSlip.items.every(item => {
      if (fish.has(item.stockItemId)) return false;
      fish.add(item.stockItemId);
      return true;
    });
  });
}

// A cancelled fish can be picked again in another batch. Keep drafts tied to
// both identities so a refresh never reuses instructions for the old batch.
export const pickingItemKey = (shipmentId: string, stockItemId: string) => JSON.stringify([shipmentId, stockItemId]);

export function pickingPrintRequest(entries: ShipmentPickingEntry[], notes: ReadonlyMap<string, string>) {
  return { batches: entries.map(({ shipment, pickingSlip }) => ({
    shipmentId: shipment.id, status: shipment.status,
    items: pickingSlip.items.map(({ stockItemId }) => {
      const note = notes.get(pickingItemKey(shipment.id, stockItemId))?.trim();
      return note ? { stockItemId, note } : { stockItemId };
    }),
  })) };
}
