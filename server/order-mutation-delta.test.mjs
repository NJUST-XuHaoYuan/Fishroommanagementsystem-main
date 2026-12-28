import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { paymentProofFixture, PRICING_TEST_PASSWORD } from "./test-support/payment-proof-fixture.mjs";
import { orderMutationResponse } from "./order-mutation-delta.mjs";
import { protectOrderReply, rememberOrderVersion, scopedOrderSnapshot, orderSnapshotVersion, mergeOrderDelta } from "../src/app/utils/orderMutationDelta.ts";

test("compact order writes round trip insertion, deletion, movement into/out of scope, and ordering", () => {
  const before = { stock: [{ id: "a" }, { id: "b" }, { id: "c" }], orders: [{ id: "old" }], shipments: [] };
  const after = { stock: [{ id: "x" }, { id: "b", sold: true }, { id: "c" }, { id: "d" }], orders: [], shipments: [{ id: "s" }] };
  const { orderDelta } = orderMutationResponse("1", "1", "2", () => before, after, after);
  assert.deepEqual(orderDelta.stock.removed, ["a"]);
  assert.deepEqual(orderDelta.orders.removed, ["old"]);
  rememberOrderVersion(before, "1");
  assert.equal(orderSnapshotVersion(scopedOrderSnapshot(before, { ...before })), "1");
  const patched = mergeOrderDelta(before, orderDelta);
  assert.deepEqual(patched, after);
  assert.equal(patched.stock[2], before.stock[2]);
  assert.equal(orderSnapshotVersion({ ...before, orders: [] }), undefined);
  rememberOrderVersion(patched, "3");
  assert.equal(mergeOrderDelta(patched, orderDelta), null);
});

test("old clients, stale revisions and ambiguous record identities use original authorized payloads", () => {
  const data = { stock: [{ id: "a" }, { id: "b" }], orders: [], shipments: [] };
  const noRead = () => { throw Error("Should skip diff"); };
  assert.equal(orderMutationResponse(undefined, "1", "2", noRead, data, data), data);
  assert.deepEqual(orderMutationResponse("0", "1", "2", noRead, data, data), { ...data, orderReplyVersion: "2" });
  for (const stock of [[{ id: "a" }, { id: "a" }], [{}], [...data.stock].reverse()]) {
    assert.equal(orderMutationResponse("1", "1", "2", () => ({ ...data, stock }), data, data), data);
  }
});

test("authorized create and outbound match fresh order slices without returning unrelated fish; stale editor gets full refresh", async t => {
  const fixture = paymentProofFixture();
  fixture.state.orders = [];
  const fish = fixture.state.stock[0];
  fish.sold = false;
  fixture.state.stock.push({ ...fish, id: "private-fish", code: "private-fish", siteId: "jiangyin", subTankId: "tank-j", batchId: "batch-j" });
  for (let i = 0; i < 200; i++) fixture.state.stock.push({ ...fish, id: "unrelated-" + i, code: "other-" + i });
  const server = await startMutableRouteServer(fixture);
  t.after(server.stop);
  const token = await server.login("pricing-editor", PRICING_TEST_PASSWORD);
  const read = async () => (await server.request("/api/state/slice?keys=orders,stock,shipments", { token })).body;
  const write = async (path, base, body) => {
    const response = await fetch(server.baseUrl + "/api/" + path, {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "X-Fishroom-Order-Base": base },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert.ok(!JSON.stringify(result).includes("private-fish"));
    return result;
  };
  const applyAndCheck = async (base, reply) => {
    assert.ok(reply.orderDelta);
    assert.equal(reply.orderDelta.base, base.version);
    for (const key of ["orders", "shipments", "stock"]) assert.equal(reply[key], undefined);
    assert.ok(!JSON.stringify(reply).includes("unrelated-"));
    const next = await read();
    assert.equal(reply.orderDelta.version, next.version);
    rememberOrderVersion(base.data, base.version);
    assert.deepEqual({ ...mergeOrderDelta(base.data, reply.orderDelta), inventoryProjection: reply.inventoryProjection }, next.data);
    t.diagnostic("compact bytes " + Buffer.byteLength(JSON.stringify(reply)) + ", fresh data bytes " + Buffer.byteLength(JSON.stringify(next.data)));
    return next;
  };
  const start = await read();
  assert.equal(start.data.stock.length, 201);
  const input = { id: "delta-order", orderFormSchemaVersion: 4, siteId: "nanjing", source: "私域线上", customerId: "proof-customer",
    date: "2026-11-20", plannedShipDate: "2026-11-21", plannedCarrier: "顺丰", contactPersonnelId: "pricing-editor",
    items: [{ stockItemId: "proof-fish", price: 1000 }], shippingSettlementVersion: 1, shippingFeeMode: "prepaid",
    shippingSettlementTiming: "after_shipping", shippingFee: 0, discount: 0 };
  const created = await write("orders/create", start.version, input);
  const ready = await applyAndCheck(start, created);
  const shipped = await write("shipments/outbound", ready.version, { orderId: created.order.id, selectedItemIds: ["proof-fish"],
    carrier: "顺丰", shipMethod: "express", shipDate: "2026-11-20" });
  await applyAndCheck(ready, shipped);
  const concurrent = await write("orders/create", ready.version, { ...input, id: "another-order", items: [{ stockItemId: "unrelated-1", price: 1000 }] });
  assert.equal(concurrent.orderDelta, undefined);
  assert.equal(concurrent.orders.length, 2);
  assert.equal(concurrent.stock.length, 201);
});

test("a late outbound delta cannot revert a newer fallback, but still adds the missing shipment", () => {
  const base = { stock: [{ id: "a" }], orders: [], shipments: [] };
  const sent = { stock: [], orders: [{ id: "b" }], shipments: [{ id: "s" }] };
  const earlier = orderMutationResponse("1", "1", "2", () => base, sent, sent);
  const later = { orders: [{ id: "b", refunded: true }], orderReplyVersion: "3" };
  const current = protectOrderReply(base, { ...base, orders: later.orders }, later);
  const final = protectOrderReply(current, mergeOrderDelta(current, earlier.orderDelta), earlier);
  assert.deepEqual(final.orders, later.orders);
  assert.deepEqual(final.shipments, sent.shipments);
  assert.deepEqual(final.stock, []);
  assert.equal(orderSnapshotVersion(final), undefined);
});

test("a missing/stale base receives only this authorized write on opt-in, without an unchanged inventory projection", () => {
  const projection = { outStockIds: ["x"] };
  const before = { stock: [{ id: "a" }], orders: [], shipments: [], inventoryProjection: projection };
  const after = { ...before, stock: [{ id: "a", sold: true }], orders: [{ id: "new" }] };
  for (const base of [undefined, "2", "3"]) {
    const reply = orderMutationResponse(base, "3", "4", () => before, after, { ok: true, ...after }, true);
    assert.equal(Boolean(reply.orderDelta.partial), base !== "3");
    for (const k of Object.keys(before)) assert(!Object.hasOwn(reply, k));
    const current = protectOrderReply(before, { ...before, ...mergeOrderDelta(before, reply.orderDelta) }, reply);
    assert.deepEqual(current, after);
  }
});

test("reversed partial replies merge independent IDs, ignoring older updates or reinstatements on the same IDs", () => {
  const original = { stock: [], orders: [{ id: "a" }, { id: "b" }, { id: "c" }], shipments: [] };
  const first = { ...original, orders: [{ id: "a", paid: 10 }, { id: "b", paid: 20 }, { id: "c", paid: 5 }] };
  const final = { ...original, orders: [{ id: "a", paid: 15 }, first.orders[1]] };
  const early = orderMutationResponse("", "1", "2", () => original, first, {}, true);
  const late = orderMutationResponse("", "2", "3", () => first, final, {}, true);
  let current = original;
  for (const reply of [late, early, early]) {
    const changed = mergeOrderDelta(current, reply.orderDelta);
    current = protectOrderReply(current, { ...changed, orders: [...changed.orders] }, reply);
  }
  assert.deepEqual(current, final);
  assert.equal(orderSnapshotVersion(current), undefined);
});
