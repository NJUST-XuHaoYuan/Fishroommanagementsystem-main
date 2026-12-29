import { shipmentHasActuallyShipped } from "./order-refund-rules.mjs";
import { workbenchOrderLookup } from "./order-shipment-mutation-targets.mjs";
import { shippingWorkbenchEntry } from "./shipment-picking.mjs";

const text = value => String(value ?? "").trim();
const list = value => Array.isArray(value) ? value : [];
const invalid = message => Object.assign(new Error(message), { statusCode: 400, code: "PICKING_INPUT_INVALID" });
const changed = () => Object.assign(new Error("待发商品已变化，请刷新出库单后再核对。"),
  { statusCode: 409, code: "PICKING_LIST_CHANGED" });
const ambiguous = () => Object.assign(new Error("出库单与商品明细不一致，请核对出库记录。"),
  { statusCode: 409, code: "PICKING_ITEMS_CONFLICT" });

// The caller authorizes the stored order first. Retain separate dispatches,
// including their immutable locations, even for identical fish and carriers.
export function pendingOrderShipments(state, order, onlyShipmentId = null) {
  const lookup = workbenchOrderLookup(state);
  const live = new Set(list(order.items).filter(item => !text(item?.inventoryRemovedAt))
    .map(item => text(item?.stockItemId)).filter(Boolean));
  const seen = new Set(), pending = [];
  const related = list(state.shipments).filter(sh => text(sh?.orderId) === text(order.id));
  for (const sh of related) {
    if (shipmentHasActuallyShipped(sh) || text(sh.deliveredAt)) {
      for (const id of list(sh.itemStockIds)) live.delete(text(id));
    }
  }
  for (const sh of related) {
    if (sh.status !== "outbound" || shipmentHasActuallyShipped(sh) || text(sh.deliveredAt)
      || ["cancelled", "completed"].includes(order.status)) continue;
    if (lookup(sh) !== order) throw ambiguous();
    const ids = list(sh.itemStockIds).map(text).filter(id => live.has(id));
    if (!ids.length) continue;
    for (const id of ids) {
      if (seen.has(id)) throw ambiguous();
      seen.add(id);
    }
    const shipment = { ...sh, itemStockIds: ids };
    if (sh.pickingSlip?.version === 1) {
      const slip = sh.pickingSlip;
      if (text(slip.orderId) !== text(order.id) || text(slip.shipmentId) !== text(sh.id)) throw ambiguous();
      const needed = new Set(ids);
      const items = list(slip.items).filter(item => needed.has(text(item?.stockItemId)));
      if (items.length !== ids.length || new Set(items.map(item => text(item.stockItemId))).size !== ids.length) throw ambiguous();
      shipment.pickingSlip = { ...slip, items };
    }
    if (onlyShipmentId === null || text(sh.id) === onlyShipmentId) pending.push(shipment);
  }
  if (!pending.length) throw Object.assign(new Error("暂无待发货或待自提的出库商品，请核对物流记录。"),
    { statusCode: 409, code: "PICKING_LIST_EMPTY" });
  return pending;
}

export function pendingPickingPreview(state, order, shipments, visibleSiteIds) {
  return shipments.map(shipment => {
    const { pickingSlip } = shippingWorkbenchEntry(state, order, shipment, visibleSiteIds);
    const { id, orderId, status, carrier, shipMethod, createdAt, trackingNo } = shipment;
    return { shipment: { id, orderId, status, carrier, shipMethod, createdAt, trackingNo }, pickingSlip };
  });
}

// The submitted identities are an optimistic check, never the source of the
// products, locations, order contacts or permissions used for printing.
export function pickingNotesForPreview(shipments, body) {
  if (!Array.isArray(body?.batches)) throw invalid("请先核对待导出的出库单。");
  if (shipments.length !== body.batches.length) throw changed();
  const expected = new Map(shipments.map(shipment => [shipment.id, shipment]));
  const notes = new Map();
  for (const batch of body.batches) {
    const shipment = expected.get(batch?.shipmentId);
    if (!shipment || !Array.isArray(batch.items) || batch.status !== shipment.status) throw changed();
    expected.delete(shipment.id);
    const ids = shipment.pickingSlip?.version === 1
      ? list(shipment.pickingSlip.items).map(item => item.stockItemId) : list(shipment.itemStockIds).map(text);
    const remaining = new Set(ids);
    if (!ids.length || ids.length !== remaining.size || batch.items.length !== ids.length) throw changed();
    const itemNotes = new Map();
    for (const item of batch.items) {
      if (!remaining.delete(item?.stockItemId)) throw changed();
      if (item.note === undefined) continue;
      if (typeof item.note !== "string" || item.note.length > 200) throw invalid("每件商品的出库备注最多 200 字。");
      const note = item.note.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
      if (note) itemNotes.set(item.stockItemId, note);
    }
    notes.set(batch.shipmentId, itemNotes);
  }
  return notes;
}
