import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";
import { commissionOrderCreatedAtMs, resolveNewCustomerOrderOwner } from "./new-customer-approval.mjs";

const text = value => typeof value === "string" ? value.trim() : "";
const list = value => Array.isArray(value) ? value : [];

function uniqueIds(rows) {
  const seen = new Set(), duplicates = new Set();
  for (const row of list(rows)) {
    const id = text(row?.id);
    if (seen.has(id)) duplicates.add(id);
    if (id) seen.add(id);
  }
  for (const id of duplicates) seen.delete(id);
  return seen;
}

function orderTime(order) {
  const created = commissionOrderCreatedAtMs(order);
  const date = text(order.date);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(commissionOrderCreatedAtMs({ createdAt: date + "T00:00:00" }))
    ? date : Number.isFinite(created) ? new Date(created + 8 * 3600000).toISOString().slice(0, 10) : "";
  const number = text(order.orderNo);
  return { day, created, number: /^SO-\d{4}-\d+$/.test(number) ? number : "" };
}

// Compare only the leaders. If one legacy row lacks a timestamp, use the
// system order sequence for that day, never array position or a random ID.
function pickByTime(rows, first) {
  if (rows.length === 1) return rows[0];
  let candidates = rows.map(row => ({ ...row, ...orderTime(row.order) }));
  const direction = first ? 1 : -1;
  for (const key of ["day", "created", "number"]) {
    if (!candidates.every(row => key === "created" ? Number.isFinite(row.created) : row[key])) continue;
    const compare = (a, b) => key === "created" ? a.created - b.created : a[key].localeCompare(b[key], "en", { numeric: true });
    const winner = candidates.reduce((a, b) => direction * compare(a, b) <= 0 ? a : b);
    candidates = candidates.filter(row => compare(row, winner) === 0);
    if (candidates.length === 1) return winner;
  }
  if (new Set(candidates.map(row => row.ownerId)).size > 1) return null;
  return candidates.reduce((a, b) => a.orderId < b.orderId ? a : b);
}

/** Select from all sites. Resolve the historical identity before checking
 * account status, so a former employee's namesake cannot inherit their orders. */
export function selectCustomerServiceOwners({ customers, orders, personnel } = {}, mode = "history") {
  if (mode !== "history" && mode !== "first_order") throw new TypeError("未知的客户负责人分配方式");
  const customerIds = uniqueIds(customers), orderIds = uniqueIds(orders), personnelIds = uniqueIds(personnel);
  const grouped = new Map();
  for (const order of list(orders)) {
    const customerId = text(order?.customerId);
    if (!customerIds.has(customerId) || text(order.status) === "cancelled") continue;
    const orderId = text(order.id);
    const owner = resolveNewCustomerOrderOwner(personnel, order);
    if (owner && !isPersonnelAccountEnabled(owner)) continue;
    const ownerId = text(owner?.id);
    if (!grouped.has(customerId)) grouped.set(customerId, []);
    grouped.get(customerId).push({ order, orderId, ownerId: orderIds.has(orderId) && personnelIds.has(ownerId) ? ownerId : "", owner });
  }

  const result = [];
  for (const [customerId, rows] of grouped) {
    let candidates = rows, orderCount = 1, tied = false;
    if (mode === "history") {
      // Dropping an ambiguous order could promote the runner-up.
      if (rows.some(row => !row.ownerId)) continue;
      const counts = new Map();
      for (const { ownerId } of rows) counts.set(ownerId, (counts.get(ownerId) || 0) + 1);
      orderCount = Math.max(...counts.values());
      candidates = rows.filter(row => counts.get(row.ownerId) === orderCount);
      tied = candidates.length > orderCount;
    }
    const winner = pickByTime(candidates, mode === "first_order");
    if (!winner?.ownerId) continue;
    const { ownerId, owner, order, orderId } = winner;
    const ownerName = text(owner.name) || text(order.contactPerson) || ownerId;
    result.push({ customerId, ownerId, ownerName, orderId, orderCount, tied });
  }
  return result.sort((a, b) => a.customerId.localeCompare(b.customerId));
}
