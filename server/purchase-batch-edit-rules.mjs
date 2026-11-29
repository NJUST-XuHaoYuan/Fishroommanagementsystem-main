const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? '').trim();

// Browser-safe predicate. The server passes complete stock and historical
// evidence; browser callers can use the authoritative marker and batch counters.
export function hasBatchReceived(batch = {}, state = {}) {
  const batchId = text(batch.id);
  if (!batchId) return false;
  if (list(state.batchEditLocks).includes(batchId)) return true;
  if (batch.receivedEditAdminOnly === true || list(batch.receiving?.receipts).length > 0 || Number(batch.stockedCount || 0) > 0 || Number(batch.lossCount || 0) > 0 || Number(batch.arrivalLossCount || 0) > 0) return true;
  if (list(state.stock).some(item => text(item.batchId) === batchId)) return true;
  if (list(state.approvalRequests).some(request => request.status === 'approved' && list(request.stockDetails?.items).some(change => [change.before, change.after].some(item => text(item?.batchId) === batchId)))) return true;
  return list(state.orders).some(order => list(order.items).some(item => text(item.batchId) === batchId));
}
