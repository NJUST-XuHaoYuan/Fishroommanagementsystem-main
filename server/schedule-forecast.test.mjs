import assert from "node:assert/strict";
import test from "node:test";
import { forecastBySite } from "./schedule-forecast.mjs";

const start = "2027-01-04", end = "2027-01-10";
const week = (orders, shipments = [], other = {}) => forecastBySite({ orders, shipments, ...other }, start, end);
const line = (stockItemId, attrs) => ({ stockItemId, ...attrs });
const order = (id, ...items) => ({ id, status: "pending", siteId: "nanjing", plannedShipDate: start, items });
const total = (orders, fish, siteId = "nanjing", date = start) => ({ orders, fish, siteId, date });
const shipment = (status, ...itemStockIds) => ({ orderId: "o", itemStockIds, status });

test("forecast counts distinct pending orders and fish, including outbound but not sent or removed items", () => {
  const items = [line("a"), line("a"), line("b"), line("c"), line("d", { inventoryRemovedAt: "2027-01-01" })];
  const orders = [order("o", ...items), order("p", line("e")), order("empty")];
  assert.deepEqual(week(orders, [shipment("shipped", "b"), shipment("outbound", "c")]), [total(2, 3)]);
  assert.deepEqual(week(orders, [shipment("delivered", "a", "b"), shipment("damaged", "c")]), [total(1, 1)]);
  assert.deepEqual(week(orders, [shipment("cancelled", "a"), shipment("preparing", "b")]), [total(2, 4)]);
  assert.deepEqual(week(orders, [shipment("delivered")]), [total(1, 1)]);
});

test("packing location takes precedence over order and sale sites, with an outbound snapshot preferred over current stock", () => {
  const n = "nanjing", j = "jiangyin";
  const orders = [order("o", line("a"), line("b"), line("c"), line("d", { saleSiteId: j }), line("e"))];
  const stock = [{ id: "a", siteId: n, subTankId: "tank" }, { id: "b", siteId: j },
    { id: "e", siteId: n, tankTransfer: { status: "dispatched", dispatchSiteId: j } }];
  const outbound = { ...shipment("outbound", "b"), pickingSlip: { items: [{ stockItemId: "b", siteId: n }] } };
  const tankGroups = [{ siteId: j, subTanks: [{ id: "tank" }] }];
  assert.deepEqual(week(orders, [outbound], { stock, tankGroups }), [total(1, 3, j), total(1, 2, n)]);
});

test("only active non-pickup orders count, using order date first, legacy item dates only when absent", () => {
  const base = order("o", line("a", { plannedShipDate: end }));
  for (const changed of [{ source: "线下" }, { source: "线下自提" }, { status: "cancelled" },
    { status: "completed" }, { plannedShipDate: "2027-01-03" }, { plannedShipDate: "2027-01-11" }]) {
    assert.deepEqual(week([{ ...base, ...changed }]), []);
  }
  assert.deepEqual(week([base]), [total(1, 1)]);
  assert.deepEqual(week([{ ...base, plannedShipDate: "" }]), [total(1, 1, "nanjing", end)]);
  assert.deepEqual(week([{ ...base, status: "shipped" }], [shipment("shipped", "other")]), [total(1, 1)]);
  assert.deepEqual(week([{ ...base, status: "damaged" }], [shipment("damaged", "a")]), []);
});
