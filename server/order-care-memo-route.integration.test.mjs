import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { paymentProofFixture, PRICING_TEST_PASSWORD, EVIDENCE_TEST_KEYRING, evidencePng } from "./test-support/payment-proof-fixture.mjs";

const ok = result => {
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  return result.body;
};
const denied = result => assert.ok(result.response.status >= 400 && result.response.status < 500, JSON.stringify(result.body));
const time = "2026-11-20T12:00:00+08:00";
const terms = { fee: 18.29, replacementFees: [null, 0, 200.88], expiresOn: "2028-11-20", used: 2, note: "已换过两次" };
const fish = { stockItemId: "proof-fish", price: 100, care: terms };
const plain = { stockItemId: "plain", price: 50 };
const draft = { id: "care-order", orderFormSchemaVersion: 4, siteId: "nanjing", source: "私域线上", customerId: "proof-customer",
  date: "2026-11-20", plannedShipDate: "2026-11-21", contactPersonnelId: "pricing-editor", items: [fish, plain],
  shippingSettlementVersion: 1, shippingFeeMode: "free" };

async function setup(t, persisted) {
  const fixture = paymentProofFixture();
  if (persisted) fixture.state = persisted;
  else {
    fixture.state.orders = [];
    fixture.state.systemSettings.orderPackagingFee = 0;
    const [old] = fixture.state.stock;
    fixture.state.stock = ["proof-fish", "plain", "new"].map(id => ({ ...old, id, code: id, sold: false }));
  }
  const server = await startMutableRouteServer(fixture, { env: { PERSONNEL_DATA_KEYRING_JSON: EVIDENCE_TEST_KEYRING } });
  t.after(server.stop);
  const editor = await server.login("pricing-editor", PRICING_TEST_PASSWORD);
  const reviewer = await server.login("finance-reviewer", PRICING_TEST_PASSWORD);
  const request = (path, body, token = editor) => server.request(path, { token, body });
  const overview = async () => ok(await request("/api/finance/overview?siteId=nanjing", undefined, reviewer)).orders.find(o => o.id === draft.id);
  return { ...server, request, overview, editor, reviewer };
}

test("Care is a per-fish memo. Missing, empty or invalid fields never block a valid sale", async t => {
  const s = await setup(t);
  const created = ok(await s.request("/api/orders/create", { ...draft, items: [
    { ...fish, care: { ...terms, productName: "ignored", originalStockItemId: "forged" } },
    { ...plain, care: {} },
    { stockItemId: "new", price: 30, care: { fee: -5, used: -1, expiresOn: "n/a", note: " only this " } },
  ] })).order;
  assert.deepEqual(created.items.map(item => item.care), [terms, {}, { note: "only this" }]);
  assert.equal(created.salesAmountSnapshot.amount, 180);
  assert.equal((await s.overview()).receivable, 180);
  const edited = ok(await s.request("/api/orders/update", { ...draft, orderId: draft.id,
    items: [plain, { stockItemId: fish.stockItemId, price: 111 }] })).order;
  assert.deepEqual(edited.items.map(item => item.care), [{}, terms]);
  assert.equal((await s.overview()).receivable, 161);
  ok(await s.request("/api/orders/return-item", { orderId: draft.id, stockItemId: fish.stockItemId }));
  assert.equal((await s.overview()).receivable, 50);
});

test("Care has no effect on the cashier, receipt limit, verified balance, refund limit or completion", async t => {
  const s = await setup(t);
  const created = ok(await s.request("/api/orders/create", draft)).order;
  assert.equal(created.items[0].price, 100);
  assert.equal(created.items[1].care, undefined);
  const row = await s.overview();
  assert.equal(row.careFee, undefined);
  assert.equal(row.receivable, 150);
  assert.equal(row.itemSubtotal, 150);
  const detail = ok(await s.request("/api/orders/payment-proof/detail?orderId=" + draft.id));
  assert.equal(detail.summary.amountDue, 150);
  assert.equal(detail.shippingSettlement.goodsDue, 150);
  const receive = amount => s.request("/api/orders/payment", {
    orderId: draft.id, action: "add", payment: { id: "receipt", amount, type: "balance", time, paymentMethodId: "pm-wechat",
      proof: ["data:image/png;base64," + evidencePng().toString("base64")] },
  }, s.reviewer);
  assert.equal((await receive(150.01)).body.code, "PAYMENT_PROOF_PAYMENT_OVERLAP");
  ok(await receive(150));
  ok(await s.request("/api/orders/payment", { orderId: draft.id, action: "verify", paymentId: "receipt" }, s.reviewer));
  assert.equal((await s.overview()).balance, 0);
  const state = await s.readPersistedState();
  const refund = amount => s.request("/api/orders/refund", { orderId: draft.id, amount, paymentMethodId: "pm-wechat", time });
  denied(await refund(150.01));
  ok(await refund(150));
  denied(await refund(0.01));

  state.orders[0].status = "shipped";
  state.shipments = [{ id: "shipment", orderId: draft.id, siteId: "nanjing", status: "delivered", shipMethod: "express",
    itemStockIds: ["proof-fish", "plain"], shipDate: draft.date, shippedAt: time, deliveredAt: time, actualShippingFee: 25, packingProof: ["one", "two"] }];
  const delivered = await setup(t, state);
  const completed = ok(await delivered.request("/api/orders/complete", { orderId: draft.id })).order;
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.items[0].care, terms);
});
