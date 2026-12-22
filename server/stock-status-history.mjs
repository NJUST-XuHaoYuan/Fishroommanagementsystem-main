import { stockFeeding, stockFeedingType, stockDiseaseNote } from "./stock-condition.mjs";
import { randomUUID } from "node:crypto";
import { treatmentRecordLocation } from "./off-tank-treatment.mjs";

const STATUSES = new Set(["healthy", "feeding", "sick"]);
const list = (value) => Array.isArray(value) ? value : [];
const idOf = (value) => String(value ?? "").trim();

// This ledger is separate from editable biological records and capped operation
// logs. Only the server calls this after validation, inside the mutation lock.
export function stockStatusChanges({ before = [], after = [], account, source,
  changedAt = new Date().toISOString(), requestedBy, requestedByName } = {}) {
  const operator = idOf(account?.username);
  if (!operator || !idOf(account?.id)) throw new Error("状态记录缺少已认证的操作人");
  const previous = new Map();
  const affectedIds = new Set(list(after).map((item) => idOf(item?.id)));
  for (const item of list(before)) {
    const id = idOf(item?.id);
    if (!affectedIds.has(id)) continue;
    if (previous.has(id)) throw new Error("库存鱼 ID 不唯一，不能记录状态变更");
    previous.set(id, item);
  }
  const seen = new Set();
  return list(after).flatMap((item) => {
    const stockItemId = idOf(item?.id);
    if (!stockItemId || seen.has(stockItemId)) throw new Error("库存鱼 ID 不唯一，不能记录状态变更");
    seen.add(stockItemId);
    const oldItem = previous.get(stockItemId);
    if (!STATUSES.has(item?.status) || oldItem?.status === item.status && stockFeeding(oldItem) === stockFeeding(item) && stockFeedingType(oldItem) === stockFeedingType(item) && stockDiseaseNote(oldItem) === stockDiseaseNote(item)) return [];
    return [{
      id: `status_${randomUUID()}`,
      stockItemId,
      ...treatmentRecordLocation(item),
      previousStatus: oldItem ? (idOf(oldItem.status) || null) : null,
      status: item.status,
      previousFeeding: oldItem ? stockFeeding(oldItem) : null,
      feeding: stockFeeding(item),
      previousFeedingType: oldItem ? stockFeedingType(oldItem) : "",
      feedingType: stockFeedingType(item),
      previousDiseaseNote: oldItem ? stockDiseaseNote(oldItem) : "",
      diseaseNote: stockDiseaseNote(item),
      changedAt,
      operator,
      operatorName: idOf(account?.name) || operator,
      operatorId: idOf(account?.id),
      siteId: idOf(item?.siteId),
      source,
      ...(requestedBy ? { requestedBy: idOf(requestedBy), requestedByName: idOf(requestedByName) || idOf(requestedBy) } : {}),
    }];
  });
}

// Sold is an order reservation flag, not one of the three health statuses.
// Record only an actual true -> false transition caused by removing the final
// active order reference. Refund-only writes, shipment cancellation and legacy
// inconsistent flags must not manufacture a sale-release event.
export function orderReleasedStockChanges({ before = {}, after = {}, account, source,
  changedAt = new Date().toISOString() } = {}) {
  const activeReferences = (orders) => {
    const references = new Map();
    for (const order of list(orders)) {
      if (!order || order.status === "cancelled") continue;
      for (const item of list(order.items)) {
        const stockItemId = idOf(item?.stockItemId);
        if (!stockItemId || idOf(item?.inventoryRemovedAt)) continue;
        const byOrder = references.get(stockItemId) ?? new Map();
        byOrder.set(idOf(order.id), order);
        references.set(stockItemId, byOrder);
      }
    }
    return references;
  };
  const previousReferences = activeReferences(before.orders);
  const nextReferences = activeReferences(after.orders);
  const previousStock = new Map(list(before.stock).map((item) => [idOf(item?.id), item]));
  const changes = list(after.stock).flatMap((item) => {
    const stockItemId = idOf(item?.id);
    if (!stockItemId || previousStock.get(stockItemId)?.sold !== true || item.sold !== false ||
        nextReferences.has(stockItemId) || !previousReferences.has(stockItemId)) return [];
    return [...previousReferences.get(stockItemId).values()].map((order) => ({
      id: `status_${randomUUID()}`,
      stockItemId,
      eventType: "order_release",
      previousSold: true,
      sold: false,
      orderId: idOf(order.id),
      orderNo: idOf(order.orderNo) || idOf(order.id),
      previousStatus: idOf(previousStock.get(stockItemId)?.status) || null,
      status: idOf(item.status),
      changedAt,
      operator: idOf(account?.username),
      operatorName: idOf(account?.name) || idOf(account?.username),
      operatorId: idOf(account?.id),
      siteId: idOf(item.siteId),
      source,
    }));
  });
  if (changes.length && (!idOf(account?.username) || !idOf(account?.id))) {
    throw new Error("状态记录缺少已认证的操作人");
  }
  return changes;
}

export function appendStockStatusHistorySql(dataExpression, records, bindValue) {
  if (!records.length) return dataExpression;
  const rowsParam = bindValue(JSON.stringify(records));
  return `jsonb_set(${dataExpression}, '{stockStatusHistory}',
    COALESCE(data -> 'stockStatusHistory', '[]'::jsonb) || ${rowsParam}::jsonb, true)`;
}

export function stockStatusHistoryPageQuery(searchParams) {
  const stockItemId = idOf(searchParams.get("stockItemId"));
  if (!stockItemId || stockItemId.length > 160) throw new Error("缺少或无效的库存鱼编号");
  const eventType = idOf(searchParams.get("eventType"));
  if (eventType && eventType !== "order_release") throw new Error("状态记录类型无效");
  const offset = Number(searchParams.get("offset") ?? 0);
  const limit = Number(searchParams.get("limit") ?? 20);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("状态记录分页参数无效");
  return { stockItemId, offset, limit, ...(eventType ? { eventType } : {}) };
}

export function stockStatusHistoryForResponse(records) {
  return list(records).map((record) => ({
    id: idOf(record.id), stockItemId: idOf(record.stockItemId),
    ...(record.bucketNo ? { bucketNo: idOf(record.bucketNo) } : {}),
    previousStatus: record.previousStatus == null ? null : idOf(record.previousStatus),
    status: idOf(record.status), previousFeeding: Object.prototype.hasOwnProperty.call(record,"previousFeeding") ? record.previousFeeding : stockFeeding({status:record.previousStatus}),
    feeding: Object.prototype.hasOwnProperty.call(record,"feeding") ? record.feeding : stockFeeding(record), changedAt: idOf(record.changedAt),
    previousFeedingType: typeof record.previousFeedingType === "string" ? record.previousFeedingType : "",
    feedingType: typeof record.feedingType === "string" ? record.feedingType : "",
    previousDiseaseNote: typeof record.previousDiseaseNote === "string" ? record.previousDiseaseNote : "",
    diseaseNote: typeof record.diseaseNote === "string" ? record.diseaseNote : "",
    operator: idOf(record.operator), operatorName: idOf(record.operatorName) || idOf(record.operator),
    source: idOf(record.source), siteId: idOf(record.siteId),
    ...(record.eventType === "order_release" ? {
      eventType: "order_release", previousSold: true, sold: false,
      orderId: idOf(record.orderId), orderNo: idOf(record.orderNo),
    } : {}),
    ...(record.requestedBy ? { requestedBy: idOf(record.requestedBy), requestedByName: idOf(record.requestedByName) || idOf(record.requestedBy) } : {}),
  }));
}

// One snapshot; only the requested fish and bounded journal page leave PostgreSQL.
// No FOR UPDATE on aggregate queries, and no read-triggered legacy backfill.
export const STOCK_STATUS_HISTORY_SQL = `WITH source AS MATERIALIZED (
  SELECT data FROM app_state WHERE id = $1
), target_stock AS MATERIALIZED (
  SELECT stock_item FROM source,
    LATERAL jsonb_array_elements(COALESCE(data -> 'stock', '[]'::jsonb)) AS s(stock_item)
  WHERE btrim(COALESCE(stock_item ->> 'id', '')) = $2
), status_history AS MATERIALIZED (
  SELECT history_item, ordinality FROM source,
    LATERAL jsonb_array_elements(COALESCE(data -> 'stockStatusHistory', '[]'::jsonb))
      WITH ORDINALITY AS h(history_item, ordinality)
  WHERE history_item ->> 'stockItemId' = $2
    AND ($5::text = '' OR history_item ->> 'eventType' = $5::text)
), status_page AS (
  SELECT history_item, ordinality FROM status_history
  ORDER BY history_item ->> 'changedAt' DESC, ordinality DESC LIMIT $3 OFFSET $4
)
SELECT data -> 'personnel' AS personnel, data -> 'sites' AS sites,
  data -> 'tankGroups' AS tank_groups,
  (SELECT count(*)::int FROM target_stock) AS stock_item_count,
  (SELECT stock_item FROM target_stock LIMIT 1) AS stock_item,
  (SELECT count(*)::int FROM status_history) AS history_total,
  COALESCE((SELECT jsonb_agg(history_item ORDER BY history_item ->> 'changedAt' DESC, ordinality DESC)
    FROM status_page), '[]'::jsonb) AS status_history_records
FROM source`;
