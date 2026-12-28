import { isDeepStrictEqual } from "node:util";

function indexRows(items) {
  if (!Array.isArray(items)) return null;
  const records = new Map();
  for (const item of items) {
    if (typeof item?.id !== "string" || !item.id.trim() || records.has(item.id)) return null;
    records.set(item.id, item);
  }
  return records;
}

// Both snapshots must already be filtered for the same viewer. In particular,
// never expose an invisible stock ID by diffing raw state with visible state.
function changedRows(before, after) {
  const old = indexRows(before);
  const next = indexRows(after);
  if (!old || !next) return null;
  const updates = [];
  let index = 0;
  const survivors = before.filter(row => next.has(row.id));
  for (const [position, record] of after.entries()) {
    const previous = old.get(record.id);
    if (previous && survivors[index++] !== previous) return null; // Unexpected reordering.
    if (previous !== record && !isDeepStrictEqual(previous, record)) updates.push({ position, record });
  }
  return { updates, removed: before.filter(row => !next.has(row.id)).map(row => row.id) };
}

/** This is response negotiation only. Never use the client's version to choose what to save. */
export function orderMutationResponse(requested, base, version, previousVisible, visible, payload, compact = false) {
  if ((!requested && !compact) || !version || !base) return payload;
  // The old response can cover only some collections. Mark those as newer
  // than a compact reply still in flight without claiming a complete baseline.
  if (requested !== base && !compact) return { ...payload, orderReplyVersion: version };
  const before = previousVisible();
  const orders = changedRows(before.orders, visible.orders);
  const stock = changedRows(before.stock, visible.stock);
  const shipments = changedRows(before.shipments, visible.shipments);
  if (!orders || !stock || !shipments) return compact ? { ...payload, orderReplyVersion: version } : payload;
  const result = { ...payload, inventoryProjection: visible.inventoryProjection,
    orderDelta: { base, version, orders, stock, shipments } };
  delete result.orders;
  delete result.stock;
  delete result.shipments;
  // A receipt describes THIS committed write. On a stale/missing baseline it
  // is useful immediately, but cannot certify unrelated rows as up to date.
  if (requested !== base) result.orderDelta.partial = true;
  if (compact && isDeepStrictEqual(before.inventoryProjection, visible.inventoryProjection)) delete result.inventoryProjection;
  return result;
}
