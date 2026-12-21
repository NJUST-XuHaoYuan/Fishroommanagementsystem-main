import { effectiveOrderSalesAmount } from "./order-sales-snapshots.mjs";

const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? "").trim();
const hasPrice = value => text(value) !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;
const cents = value => hasPrice(value) ? Math.round(Number(value).toFixed(2) * 100) : 0;
const originalId = item => text(item?.saleStockItemId) || text(item?.stockItemId);

// Allocate by the agreed prices, or by fish count when the entire lot was free.
function weights(rows) {
  const amounts = new Map();
  const usePrices = rows.some(row => cents(row.price) > 0);
  for (const { siteId, price } of rows) {
    amounts.set(siteId, (amounts.get(siteId) || 0) + (usePrices ? cents(price) : 1));
  }
  return amounts;
}

// Largest remainder in integer cents. Tie-breaking must agree across independent
// requests for different sites, even when the order's item sequence changes.
function share(amount, amounts, siteId) {
  if (!amounts.has(siteId)) return 0;
  const total = cents(amount);
  if (!total || amounts.size === 1) return total / 100;
  const denominator = [...amounts.values()].reduce((sum, value) => sum + BigInt(value), 0n);
  const parts = [...amounts].map(([site, value]) => {
    const exact = BigInt(total) * BigInt(value);
    return { site, base: Number(exact / denominator), remainder: exact % denominator };
  });
  parts.sort((a, b) => Number(b.remainder - a.remainder) || a.site.localeCompare(b.site, "en"));
  const extra = total - parts.reduce((sum, part) => sum + part.base, 0);
  const index = parts.findIndex(part => part.site === siteId);
  return (parts[index].base + Number(index < extra)) / 100;
}

// The sale ledger also has returned/removed fish. A replacement represents the
// original sale and its new inventory ID is only an alias, never a second sale.
function saleBreakdown(order) {
  const fallback = text(order.siteId) || "nanjing";
  const active = list(order.items);
  const recorded = list(order.salesAmountCurrent?.itemPrices);
  // Old orders have no sale-site snapshots. Avoid reconstructing thousands
  // of unneeded per-fish rows on every dashboard request.
  if (!recorded.some(row => text(row?.saleSiteId)) && !active.some(row => text(row?.saleSiteId))) {
    return { amounts: new Map([[fallback, 1]]) };
  }
  const current = new Map(active.map(item => [originalId(item), item]));
  const byId = new Map();
  const prices = [];
  for (const entry of recorded) {
    const id = text(entry.stockItemId);
    if (!id || byId.has(id)) continue;
    const item = current.get(id);
    const row = { ...entry, price: entry.price ?? item?.price, saleSiteId: text(entry.saleSiteId) || text(item?.saleSiteId) || fallback };
    prices.push(row);
    byId.set(id, row);
  }
  const items = active.map(item => {
    const id = originalId(item);
    let row = byId.get(id);
    if (!row) {
      row = { stockItemId: id, price: item.price, saleSiteId: text(item.saleSiteId) || fallback };
      prices.push(row);
      if (id) byId.set(id, row);
    }
    if (text(item.stockItemId)) byId.set(text(item.stockItemId), row);
    return { item, siteId: row.saleSiteId };
  });
  const amounts = weights(prices.map(row => ({ siteId: row.saleSiteId, price: row.price })));
  if (!amounts.size) amounts.set(fallback, 1);
  return { amounts, byId, prices, items };
}

function itemWeights(items, sale) {
  const rows = items.map(item => {
    const entry = sale.byId.get(text(item.stockItemId));
    return { siteId: entry?.saleSiteId || text(item.saleSiteId), price: item.salePrice ?? entry?.price };
  });
  // A partial reference must not give one site all of a shared refund.
  return rows.length && rows.every(row => row.siteId && sale.amounts.has(row.siteId)) ? weights(rows) : sale.amounts;
}

function orderForSite(order, sale, siteId) {
  if (!sale.amounts.has(siteId)) return null;
  if (sale.amounts.size === 1) return order;
  const { amount, legacy } = effectiveOrderSalesAmount(order);
  const projectCash = entry => {
    const amounts = entry.type === "refund"
      ? itemWeights(list(entry.refundItems ?? entry.statementOriginal?.refundItems), sale)
      : sale.amounts;
    const result = { ...entry, amount: share(entry.amount, amounts, siteId) };
    if (entry.shippingAmount != null) result.shippingAmount = share(entry.shippingAmount, amounts, siteId);
    return result;
  };
  return {
    ...order,
    items: sale.items.filter(row => row.siteId === siteId).map(row => row.item),
    // Use a synthetic current amount even when the source order only has a
    // historical snapshot. Otherwise the dashboard reads the full amount.
    salesAmountCurrent: {
      amount: share(amount, sale.amounts, siteId), source: legacy ? "legacy" : "created", legacy,
      itemPrices: sale.prices.filter(entry => entry.saleSiteId === siteId),
    },
    payments: list(order.payments).map(projectCash),
    paymentClaims: list(order.paymentClaims).map(projectCash),
  };
}

function shipmentForSite(shipment, sale, siteId) {
  const shipmentWeights = itemWeights(list(shipment.itemStockIds).map(stockItemId => ({ stockItemId })), sale);
  function replacementsForSite(replacements, total) {
    const rows = list(replacements).map(item => {
      const sold = sale.byId.get(text(item.originalStockItemId)) ?? sale.byId.get(text(item.replacementStockItemId));
      const siteId = text(item.originalSaleSiteId) || sold?.saleSiteId;
      return { item, siteId: sale.amounts.has(siteId) ? siteId : "", price: item.replacementSalePrice ?? sold?.price };
    });
    const amounts = rows.length && rows.every(row => row.siteId) ? weights(rows) : shipmentWeights;
    const local = rows.flatMap(row => {
      if (row.siteId) return row.siteId === siteId ? [row.item] : [];
      if (!shipmentWeights.has(siteId)) return [];
      if (!hasPrice(row.item.replacementSalePrice)) return [row.item];
      return [{ ...row.item, replacementSalePrice: share(row.item.replacementSalePrice, shipmentWeights, siteId) }];
    });
    // Preserve the explicit event total when supplied. Otherwise let the
    // existing calculator sum prices and report missing historical prices.
    if (hasPrice(total)) return { replacements: local, replacementSaleAmount: share(total, amounts, siteId) };
    return local.length || !rows.length && amounts.has(siteId)
      ? { replacements: local } : { replacements: [], replacementSaleAmount: 0 };
  }

  // Keep the whole shipment timeline for before/after-shipment classification,
  // and the original event IDs for duplicate detection in dashboard metrics.
  if (list(shipment.damageEvents).length) {
    return { ...shipment, damageEvents: shipment.damageEvents.map(event => event.resolution === "reship"
      ? { ...event, ...replacementsForSite(event.replacements, event.replacementSaleAmount) }
      : event) };
  }
  if (shipment.damageResolution !== "reship") return shipment;
  const projected = replacementsForSite(shipment.damageReplacements);
  return { ...shipment, damageReplacements: projected.replacements,
    damageResolution: projected.replacementSaleAmount === 0 ? "" : "reship" };
}

/** Sales-only projection. Never persist these rows or use them for fulfillment. */
export function salesForSite(orders = [], shipments = [], siteId = "all") {
  if (siteId === "all") return { orders, shipments };
  const sales = new Map();
  const scopedOrders = [];
  for (const order of list(orders)) {
    const sale = saleBreakdown(order);
    sales.set(text(order.id), sale);
    const scoped = orderForSite(order, sale, siteId);
    if (scoped) scopedOrders.push(scoped);
  }
  const scopedShipments = [];
  for (const shipment of list(shipments)) {
    const sale = sales.get(text(shipment.orderId)) ?? saleBreakdown({ siteId: shipment.siteId });
    if (!sale.amounts.has(siteId)) continue;
    scopedShipments.push(sale.amounts.size === 1 ? shipment : shipmentForSite(shipment, sale, siteId));
  }
  return { orders: scopedOrders, shipments: scopedShipments };
}

export function ordersForSalesSite(orders, siteId) {
  return salesForSite(orders, [], siteId).orders;
}
