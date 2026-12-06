import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { paymentProofFixture, EVIDENCE_TEST_KEYRING, PRICING_TEST_PASSWORD } from "./test-support/payment-proof-fixture.mjs";

test("finance can inspect private freight refund evidence and verify it without order-edit permission", async t => {
  const fixture = paymentProofFixture();
  const evidence = { id: "private-refund-image", originalName: "refund-proof.jpg", mime: "image/jpeg", size: 100, createdAt: "2026-11-25T01:00:00Z" };
  fixture.state.orders[0].payments = [{
    id: "shipping-refund-test", type: "refund", refundCategory: "shipping_fee", amount: 16,
    time: "2026-11-25T01:00:00Z", channel: "wechat", account: "合成微信收款账户",
    verificationStatus: "pending", proof: [], evidenceAttachments: [evidence],
  }];
  fixture.state.orders.push({ ...structuredClone(fixture.state.orders[0]), id: "other-site-order", siteId: "jiangyin" });
  const s = await startMutableRouteServer(fixture, { env: { PERSONNEL_DATA_KEYRING_JSON: EVIDENCE_TEST_KEYRING } });
  t.after(s.stop);
  const financeToken = await s.login("finance-reviewer", PRICING_TEST_PASSWORD);
  const staffToken = await s.login("other-owner", PRICING_TEST_PASSWORD);
  const financeDetail = await s.request("/api/orders/shipping-settlement?orderId=proof-order", { token: financeToken });
  assert.equal(financeDetail.response.status, 200, JSON.stringify(financeDetail.body));
  assert.equal(financeDetail.body.orderId, "proof-order");
  assert.equal(financeDetail.body.canRefund, false);
  assert.deepEqual(financeDetail.body.refunds[0].proof, []);
  assert.deepEqual(financeDetail.body.refunds[0].evidenceAttachments, [evidence]);

  const unrelatedStaff = await s.request("/api/orders/shipping-settlement?orderId=proof-order", { token: staffToken });
  assert.equal(unrelatedStaff.response.status, 200, JSON.stringify(unrelatedStaff.body));
  assert.deepEqual(unrelatedStaff.body.refunds[0].evidenceAttachments, []);
  const forbiddenSite = await s.request("/api/orders/shipping-settlement?orderId=other-site-order", { token: financeToken });
  assert.equal(forbiddenSite.response.status, 403);
  const staffReview = await s.request("/api/orders/payment", { token: staffToken, body: { orderId: "proof-order", action: "verify", paymentId: "shipping-refund-test" } });
  assert.equal(staffReview.response.status, 403);

  const reviewed = await s.request("/api/orders/payment", { token: financeToken, body: { orderId: "proof-order", action: "verify", paymentId: "shipping-refund-test" } });
  assert.equal(reviewed.response.status, 200, JSON.stringify(reviewed.body));
  const payment = (await s.readPersistedState()).orders[0].payments[0];
  assert.equal(payment.verificationStatus, "verified");
  assert.equal(payment.verifiedBy, "finance-reviewer");
  assert.deepEqual(payment.evidenceAttachments, [evidence]);
});
