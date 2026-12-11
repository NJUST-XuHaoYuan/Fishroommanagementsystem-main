import assert from "node:assert/strict";
import test from "node:test";
import { calculateMembershipOrderPoints, membershipOrderCredit } from "./mini-membership-points.mjs";

const completed = { id: "order", customerId: "customer", status: "completed", loyaltyCompletedAt: "2026-12-11T10:00:00Z" };
const calculate = (paid, customerShippingFee = 0) => (order, shipments) =>
  calculateMembershipOrderPoints(order, shipments, { paid, customerShippingFee });

test("automatic credits deduct customer freight in cents and ignore orders without a completion marker", () => {
  assert.equal(membershipOrderCredit(completed, [], null, calculate(121.49, 20.50)).award.points, 100);
  assert.equal(membershipOrderCredit(completed, [], null, calculate(20.99, 20)).award, null);
  assert.equal(membershipOrderCredit(completed, [], null, calculate(21, 20)).award.points, 1);
  assert.equal(membershipOrderCredit({ ...completed, loyaltyCompletedAt: undefined }, [], null, calculate(98)).award, null);
});

test("verified refunds and recorded damage disqualify the whole order, including after reshipment", () => {
  const order = { ...completed, payments: [{ type: "refund", amount: 1, verificationStatus: "pending" }] };
  assert.equal(membershipOrderCredit(order, [], null, calculate(99)).award.points, 99);
  order.payments[0].verificationStatus = "verified";
  assert.equal(membershipOrderCredit(order, [], null, calculate(98)).award, null);
  assert.equal(membershipOrderCredit(completed, [{ status: "delivered", damageEvents: [{}] }], null, calculate(99)).award, null);
});

test("previous awards keep their amount on eligible orders and never stack with automatic points", () => {
  const legacy = { customer_id: "customer", points: 11, created_at: "2026-12-10T10:00:00Z" };
  const credit = membershipOrderCredit(completed, [], legacy, calculate(0.99));
  assert.deepEqual(credit.award, { points: 11, kind: "legacy", createdAt: legacy.created_at, applied: true });
  assert.equal(membershipOrderCredit(completed, [], legacy, calculate(200)).award.points, 11);
  assert.equal(membershipOrderCredit(completed, [{ status: "damaged" }], legacy, calculate(200)).award.applied, false);
});
