import assert from "node:assert/strict";
import test from "node:test";
import { createMembershipPointReader } from "./mini-membership-points.mjs";
import { normalizePointRequestReview, pointRequestView } from "./mini-point-requests.mjs";

const badRequest = error => error?.statusCode === 400;

test("rejection requires a reason while approval allows an empty explanation", () => {
  assert.deepEqual(normalizePointRequestReview({ action: "approve" }), { action: "approve", note: "" });
  assert.deepEqual(normalizePointRequestReview({ action: "reject", note: "  重复申请  " }), { action: "reject", note: "重复申请" });
  for (const note of [undefined, "", "   "]) {
    assert.throws(() => normalizePointRequestReview({ action: "reject", note }), badRequest);
  }
});

test("review notes have a 500 character limit and reject malformed actions and input", () => {
  const note = "鱼".repeat(500);
  assert.equal(normalizePointRequestReview({ action: "reject", note }).note, note);
  assert.equal(normalizePointRequestReview({ action: "approve", note: "🐟".repeat(500) }).note.length, 1000);
  for (const body of [{ action: "approve", note: `${note}鱼` }, { action: "pending" },
    { action: "reject", note: 12 }, { action: "approve", note: "不可见\u200b字符" }]) {
    assert.throws(() => normalizePointRequestReview(body), badRequest);
  }
});

test("request responses retain audit names without exposing private mini-account identity", () => {
  const row = { mutation_id: "request", customer_id: "customer", customer_name: "客户",
    mini_customer_id: "private-mini-account", member_name: "会员", points: 15, reason: "补偿",
    status: "pending", requested_by: "申请员工", requested_by_id: "private-staff-id", requested_at: "2026-12-11T00:00:00Z" };
  assert.deepEqual(pointRequestView(row), { id: "request", customerId: "customer", customerName: "客户",
    memberName: "会员", points: 15, reason: "补偿", status: "pending", requestedBy: "申请员工",
    requestedAt: row.requested_at, reviewedBy: null, reviewedAt: null, reviewNote: "" });
});

test("pending and rejected applications do not enter the point balance or customer gift history", async () => {
  const source = { orders: [], shipments: [], legacy: [], gifts: [], requests: [
    { customer_id: "customer", points: 900, status: "pending" },
    { customer_id: "customer", points: 700, status: "rejected" },
  ] };
  const client = { query: async () => ({ rows: [source] }) };
  const readPoints = createMembershipPointReader("state", () => { throw new Error("No orders expected"); });
  const before = (await readPoints(client, ["customer"])).get("customer");
  assert.deepEqual(before, { points: 0, entries: [], giftEntries: [] });
  source.gifts.push({ mutation_id: "approved", customer_id: "customer", points: 30, reason: "已通过申请",
    granted_by: "管理员", created_at: "2026-12-11T01:00:00Z" });
  const after = (await readPoints(client, ["customer"])).get("customer");
  assert.equal(after.points, 30);
  assert.equal(after.entries.length, 1);
  assert.equal(after.giftEntries.length, 1);
  assert.equal(after.giftEntries[0].id, "approved");
});

test("approved gifts remain additive to automatic order points without changing the original order rules", async () => {
  const source = { orders: [{ id: "order", customerId: "customer", status: "completed", loyaltyCompletedAt: "2026-12-11T00:00:00Z" }],
    shipments: [], legacy: [], gifts: [{ mutation_id: "approved", customer_id: "customer", points: 30,
      reason: "补偿", granted_by: "管理员", created_at: "2026-12-11T01:00:00Z" }],
    requests: [{ customer_id: "customer", points: 30, status: "approved" }] };
  const reader = createMembershipPointReader("state", () => ({ points: 100, reason: "" }));
  const summary = (await reader({ query: async () => ({ rows: [source] }) }, ["customer"])).get("customer");
  assert.equal(summary.points, 130);
  assert.deepEqual(summary.entries.map(entry => entry.kind), ["gift", "order"]);
});
