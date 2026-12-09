import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { paymentProofFixture, evidencePng, EVIDENCE_TEST_KEYRING, PRICING_TEST_PASSWORD } from "./test-support/payment-proof-fixture.mjs";

const ok = r => assert.equal(r.response.status, 200, JSON.stringify(r.body));
async function setup(t, customize = () => {}) {
  const fixture = paymentProofFixture(); customize(fixture.state);
  const server = await startMutableRouteServer(fixture, { env: { PERSONNEL_DATA_KEYRING_JSON: EVIDENCE_TEST_KEYRING } }); t.after(server.stop);
  const tokens = {};
  for (const name of ["pricing-admin", "pricing-editor", "finance-reviewer"]) tokens[name] = await server.login(name, PRICING_TEST_PASSWORD);
  const request = (path, body, actor = "pricing-editor") => server.request(path, { token: tokens[actor], ...(body === undefined ? {} : { body }) });
  const submit = async (actor = "pricing-editor") => {
    const uploaded = await fetch(`${server.baseUrl}/api/orders/payment-proof/evidence?orderId=proof-order`, { method: "POST",
      headers: { Authorization: `Bearer ${tokens[actor]}`, "Content-Type": "image/png", "x-file-name": encodeURIComponent("合成核验凭证.png") }, body: evidencePng() });
    const attachment = await uploaded.json(); assert.equal(uploaded.status, 200, JSON.stringify(attachment));
    const body = { orderId: "proof-order", amount: 300, time: "2026-11-18T12:00:00+08:00", paymentMethodId: "pm-wechat", evidenceIds: [attachment.attachment.id] };
    const result = await request("/api/orders/payment-proof/submit", body, actor); ok(result); return body;
  };
  const review = async (actor = "finance-reviewer") => {
    const detail = await request("/api/orders/payment-proof/detail?orderId=proof-order", undefined, actor); ok(detail);
    assert.equal(detail.body.canReview, true);
    const claim = (await server.readPersistedState()).orders[0].paymentClaims.at(-1);
    const result = await request("/api/orders/payment-proof/review", { orderId: "proof-order", claimId: claim.id,
      expectedVersion: claim.version, reviewToken: detail.body.reviewToken, decision: "reject", reason: "合成核验退回补图" }, actor);
    ok(result);
  };
  return { ...server, tokens, request, submit, review };
}
const notices = state => state.notifications.filter(n => n.type === "payment_proof");

test("new payment-proof work is assigned only to active same-site finance jobs, not admin or forged staff grants", async t => {
  const s = await setup(t, state => {
    const finance = state.personnel.find(p => p.id === "finance-reviewer");
    state.personnel.push({ ...finance, id: "foreign-finance", username: "foreign-finance", visibleSiteIds: ["jiangyin"] });
    state.personnel.push({ ...finance, id: "disabled-finance", username: "disabled-finance", accountEnabled: false });
    state.personnel.find(p => p.id === "pricing-editor").permissions.finance = { create: true, update: true, delete: true };
  });
  const body = await s.submit();
  const replay = await s.request("/api/orders/payment-proof/submit", body);
  assert.equal(replay.response.status, 409); assert.equal(replay.body.code, "PAYMENT_PROOF_DUPLICATE");
  let state = await s.readPersistedState();
  assert.deepEqual(notices(state).filter(n => n.notificationRole === "approver").map(n => n.recipientUsername), ["finance-reviewer"]);
  const admin = await s.request("/api/notifications", undefined, "pricing-admin"); ok(admin); assert.equal(admin.body.unreadCount, 0);
  const finance = await s.request("/api/notifications", undefined, "finance-reviewer"); ok(finance); assert.equal(finance.body.unreadCount, 1);
  // Administrator authority remains usable when they deliberately open finance.
  const queue = await s.request("/api/orders/payment-proof/queue", undefined, "pricing-admin"); ok(queue); assert.equal(queue.body.items.length, 1);
  await s.review("pricing-admin");
  state = await s.readPersistedState();
  assert.equal(state.orders[0].paymentClaims[0].reviewedBy, "pricing-admin");
  assert(notices(state).some(n => n.notificationRole === "requester" && n.recipientUsername === "pricing-editor"));
});

test("legacy admin reviewer notices are hidden consistently without deleting audit or hiding the administrator's own result", async t => {
  const s = await setup(t, state => {
    state.notifications = ["pending", "completed"].map(status => ({ id: `old-admin-${status}`, type: "payment_proof", notificationRole: "approver", status,
      recipientUsername: "pricing-admin", orderId: "proof-order", siteId: "nanjing", readAt: "", createdAt: "2026-11-25T01:00:00Z" }));
    state.notifications.push({ ...state.notifications[0], id: "old-admin-missing-role", notificationRole: undefined });
    state.notifications.push({ id: "own-result", type: "payment_proof", notificationRole: "requester", status: "completed", resolution: "approved",
      recipientUsername: "pricing-admin", orderId: "proof-order", readAt: "", createdAt: "2026-11-25T02:00:00Z" });
  });
  const list = await s.request("/api/notifications", undefined, "pricing-admin"); ok(list);
  assert.deepEqual(list.body.notifications.map(n => n.id), ["own-result"]); assert.equal(list.body.unreadCount, 1);
  for (const id of ["old-admin-pending", "old-admin-completed", "old-admin-missing-role"]) {
    const hidden = await s.request(`/api/notifications/detail?id=${id}`, undefined, "pricing-admin"); assert.equal(hidden.response.status, 404);
    const read = await s.request("/api/notifications/read", { id }, "pricing-admin"); ok(read); assert.equal(read.body.unreadCount, 1);
  }
  ok(await s.request("/api/notifications/detail?id=own-result", undefined, "pricing-admin"));
  const all = await s.request("/api/notifications/read", { all: true }, "pricing-admin"); ok(all); assert.equal(all.body.unreadCount, 0);
  const state = await s.readPersistedState();
  assert.equal(state.notifications.length, 4);
  assert(state.notifications.filter(n => n.id.startsWith("old-admin-")).every(n => n.readAt === ""));
  assert(state.notifications.find(n => n.id === "own-result").readAt);
});

test("administrator-owned orders still receive finance review results, and finance losing site scope loses legacy tasks", async t => {
  const s = await setup(t, state => { state.orders[0].contactPersonnelId = "pricing-admin"; state.orders[0].contactPerson = "价格测试admin"; });
  await s.submit("pricing-admin");
  const notice = notices(await s.readPersistedState()).find(n => n.notificationRole === "approver");
  await s.patchTestPersonnel("finance-reviewer", { visibleSiteIds: ["jiangyin"] });
  const hidden = await s.request("/api/notifications", undefined, "finance-reviewer"); ok(hidden); assert.equal(hidden.body.unreadCount, 0);
  assert.equal((await s.request(`/api/notifications/detail?id=${notice.id}`, undefined, "finance-reviewer")).response.status, 404);
  const read = await s.request("/api/notifications/read", { all: true }, "finance-reviewer"); ok(read); assert.equal(read.body.unreadCount, 0);
  assert.equal((await s.readPersistedState()).notifications.find(n => n.id === notice.id).readAt, "");
  await s.patchTestPersonnel("finance-reviewer", { visibleSiteIds: ["nanjing"] });
  await s.review();
  const admin = await s.request("/api/notifications", undefined, "pricing-admin"); ok(admin);
  assert.equal(admin.body.notifications.length, 1); assert.equal(admin.body.notifications[0].notificationRole, "requester"); assert.equal(admin.body.unreadCount, 1);
});

test("actual refund registration adds no administrator review push and keeps finance refund verification available", async t => {
  const s = await setup(t, state => {
    state.orders[0].payments = [{ id: "receipt", type: "balance", amount: 1000, verificationStatus: "verified", channel: "wechat", account: "合成微信收款账户", proof: ["/uploads/synthetic-receipt.png"] }];
  });
  ok(await s.request("/api/orders/refund", { orderId: "proof-order", id: "refund-notify-test", amount: 100,
    time: "2026-11-18T12:05:00+08:00", paymentMethodId: "pm-wechat", notes: "合成实际退款" }));
  assert.equal(notices(await s.readPersistedState()).filter(n => n.recipientUsername === "pricing-admin" && n.notificationRole === "approver").length, 0);
  ok(await s.request("/api/orders/payment", { orderId: "proof-order", action: "verify", paymentId: "refund-notify-test" }, "finance-reviewer"));
  assert.equal((await s.readPersistedState()).orders[0].payments.find(p => p.id === "refund-notify-test").verificationStatus, "verified");
});


test("reassigned finance staff lose old review notices after a fresh login while the stored audit remains", async t => {
  const s = await setup(t, state => {
    state.notifications = [{ id: "old-finance-review", type: "payment_proof", notificationRole: "approver", status: "pending",
      recipientUsername: "finance-reviewer", orderId: "proof-order", readAt: "", createdAt: "2026-11-25T01:00:00Z" }];
  });
  await s.patchTestPersonnel("finance-reviewer", { accessRole: "staff", permissions: { finance: { update: true } } });
  s.tokens["finance-reviewer"] = await s.login("finance-reviewer", PRICING_TEST_PASSWORD);
  const list = await s.request("/api/notifications", undefined, "finance-reviewer"); ok(list); assert.equal(list.body.unreadCount, 0); assert.equal(list.body.totalCount, 0);
  assert.equal((await s.request("/api/notifications/detail?id=old-finance-review", undefined, "finance-reviewer")).response.status, 404);
  const read = await s.request("/api/notifications/read", { all: true }, "finance-reviewer"); ok(read); assert.equal(read.body.unreadCount, 0);
  assert.equal((await s.readPersistedState()).notifications[0].readAt, "");
});
