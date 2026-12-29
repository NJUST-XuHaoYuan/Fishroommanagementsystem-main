import { shipmentHasActuallyShipped } from "./order-refund-rules.mjs";
import { requiredShipMethodForOrderSource, shipmentLookup } from "./shipment-rules.mjs";
import { stateProjection } from "./state-projection.mjs";

const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();

// The board is an operations forecast. Count each remaining fish where it
// will be packed. An outbound slip freezes the location even after a transfer.
export function forecastBySite(state, start, end) {
  const byOrder = shipmentLookup(state.shipments);
  const tanks = new Map();
  for (const group of list(state.tankGroups)) {
    for (const tank of list(group.subTanks)) tanks.set(text(tank.id), text(group.siteId));
  }
  const locations = new Map();
  for (const fish of list(state.stock)) {
    const transfer = fish.tankTransfer;
    const site = ["in_transit", "dispatched"].includes(transfer?.status)
      ? text(transfer.dispatchSiteId) : tanks.get(text(fish.subTankId));
    locations.set(text(fish.id), site || text(fish.siteId));
  }
  const totals = new Map();
  for (const order of list(state.orders)) {
    const id = text(order?.id);
    if (!id || ["completed", "cancelled"].includes(order.status)
      || requiredShipMethodForOrderSource(order.source) === "pickup") continue;
    const sent = new Set(), outbound = new Map();
    let legacySent = false;
    for (const shipment of byOrder(id)) {
      if (["preparing", "cancelled"].includes(shipment.status)) continue;
      const ids = list(shipment.itemStockIds).map(text).filter(Boolean);
      if (shipmentHasActuallyShipped(shipment) || text(shipment.deliveredAt)) {
        if (!ids.length) legacySent = true;
        for (const fish of ids) sent.add(fish);
      } else if (shipment.status === "outbound") {
        const slip = new Map(list(shipment.pickingSlip?.items).map(row => [text(row.stockItemId), text(row.siteId)]));
        for (const fish of ids) outbound.set(fish, slip.get(fish));
      }
    }
    for (const line of list(order.items)) {
      const fish = text(line?.stockItemId);
      const date = text(order.plannedShipDate) || text(line?.plannedShipDate);
      if (!fish || !date || date < start || date > end || text(line.inventoryRemovedAt)
        || sent.has(fish) || (legacySent && !sent.size && !outbound.has(fish))) continue;
      const siteId = outbound.get(fish) || locations.get(fish) || text(line.saleSiteId) || text(order.siteId) || "nanjing";
      if (!["nanjing", "jiangyin"].includes(siteId)) continue;
      const key = siteId + date;
      if (!totals.has(key)) totals.set(key, { siteId, date, orders: new Set(), fish: new Set() });
      const row = totals.get(key);
      row.orders.add(id);
      row.fish.add(fish);
    }
  }
  return [...totals.values()].map(({ siteId, date, orders, fish }) =>
    ({ siteId, date, orders: orders.size, fish: fish.size }));
}

// Project only scheduled work for the requested date range. Neither customer nor
// financial information is part of this endpoint. Read all inputs at one MVCC snapshot.
export async function readScheduleForecast(client, stateId, start, end) {
  const { rows } = await client.query(`
    WITH snapshot AS MATERIALIZED (
      SELECT fields.* ${stateProjection(["orders", "shipments", "stock", "tankGroups"])}
    ), candidates AS MATERIALIZED (
      SELECT o->>'id' AS id, o FROM snapshot, jsonb_array_elements(orders) AS src(o)
      WHERE COALESCE(o->>'status','') NOT IN ('cancelled','completed')
        AND (o->>'plannedShipDate' BETWEEN $2 AND $3
          OR (COALESCE(o->>'plannedShipDate','') = '' AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(o->'items') AS lines(item)
            WHERE item->>'plannedShipDate' BETWEEN $2 AND $3
          )))
    ), fish AS (
      SELECT item->>'stockItemId' AS id FROM candidates, jsonb_array_elements(o->'items') AS lines(item)
    )
    SELECT (SELECT jsonb_agg(jsonb_build_object(
      'id',id,'source',o->'source','status',o->'status','siteId',o->'siteId',
      'plannedShipDate',o->'plannedShipDate','items',o->'items')) FROM candidates) AS orders,
      (SELECT jsonb_agg(jsonb_build_object(
        'orderId',s->'orderId','status',s->'status','deliveredAt',s->'deliveredAt','shippedAt',s->'shippedAt',
        'shipMethod',s->'shipMethod','packingWorkflowVersion',s->'packingWorkflowVersion',
        'itemStockIds',s->'itemStockIds','pickingSlip',CASE WHEN s->>'status'='outbound' THEN s->'pickingSlip' END))
        FROM jsonb_array_elements(shipments) AS d(s) WHERE s->>'orderId' IN (SELECT id FROM candidates)) AS shipments,
      (SELECT jsonb_agg(jsonb_build_object('id',f->'id','siteId',f->'siteId','subTankId',f->'subTankId',
        'tankTransfer',f->'tankTransfer')) FROM jsonb_array_elements(stock) AS inventory(f)
        WHERE f->>'id' IN (SELECT id FROM fish)) AS stock,
      "tankGroups"
    FROM snapshot WHERE EXISTS (SELECT 1 FROM candidates)`, [stateId, start, end]);
  return forecastBySite(rows[0] ?? {}, start, end);
}
