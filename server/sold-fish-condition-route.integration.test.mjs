import test from "node:test";
import assert from "node:assert/strict";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { stockFeeding, stockFeedingType, stockDiseaseNote } from "./stock-condition.mjs";
import { maintenanceExpectedStockSnapshot } from "./maintenance-save-rules.mjs";
import { buildStockMutationExpectation } from "./stock-mutation-relationships.mjs";

const ok = r => assert.equal(r.response.status, 200, JSON.stringify(r.body));
const snapshot = item => ({ status: item.status, feeding: stockFeeding(item), feedingType: stockFeedingType(item), diseaseNote: stockDiseaseNote(item) });
async function setup(t, customize = () => {}) {
  const fixture = structuredClone(stockPricingFixture);
  fixture.state.notifications = [{ id: "existing-notice", type: "payment_proof", status: "completed", readAt: "", recipientUsername: "pricing-admin", createdAt: "2026-01-01T00:00:00Z" }];
  fixture.state.orders.push({ id: "condition-order", orderNo: "SO-CONDITION", siteId: "nanjing", date: "2026-09-01", status: "confirmed", source: "私域线上", customerName: "合成客户",
    contactPersonnelId: "pricing-editor", contactPerson: "pricing-editor", items: [{ stockItemId: "follower", productId: "price-product", price: 100 }],
    payments: [], discount: 0, packagingFee: 0, shippingFee: 0,
    ownerAssignment: { status: "pending", toPersonnelId: "pricing-admin" },
  });
  fixture.state.personnel.find(p => p.id === "pricing-editor").permissions.lossRecords = { create: true, update: true };
  customize(fixture);
  const server = await startMutableRouteServer(fixture); t.after(server.stop);
  const token = await server.login("pricing-editor", PRICING_TEST_PASSWORD), admin = await server.login("pricing-admin", PRICING_TEST_PASSWORD);
  const state = server.readPersistedState;
  const fish = async () => (await state()).stock.find(item => item.id === "follower");
  return { ...server, token, admin, state, fish,
    notices: async () => (await state()).notifications.filter(item => item.type === "sold_fish_condition"),
    condition: async (details, expectedDetails = null, extra = {}) => server.request("/api/bio-records/save", { token, body: {
      action: "saveDetails", stockItemId: "follower", expectedSubTankId: "tank-n", details,
      expectedDetails: expectedDetails ?? snapshot(await fish()), operator: "forged", ...extra,
    } }),
    inventory: async (patch, auth = admin) => {
      const current = await state(), change = { upsert: [{ ...current.stock.find(item => item.id === "follower"), ...patch }], deleteIds: [] };
      return server.request("/api/stock/save", { token: auth, body: { ...change, ...buildStockMutationExpectation(current, change) } });
    },
  };
}

test("single-fish commit sends current owner one unread message; stale and replay writes send none", async t => {
  const s = await setup(t), before = snapshot(await s.fish());
  const details = { healthStatus: "sick", feeding: true, diseaseNote: "白点" };
  ok(await s.condition(details, before)); ok(await s.condition(details, before));
  assert.equal((await s.notices()).length, 1);
  assert.equal((await s.notices())[0].createdBy, "pricing-editor");
  assert.equal((await s.notices())[0].recipientUsername, "pricing-editor");
  assert.equal((await s.condition({ healthStatus: "healthy" }, before)).response.status, 409);
  ok(await s.condition({ diseaseNote: "尾鳍白点" })); ok(await s.condition({ feedingType: "颗粒" }));
  assert.equal((await s.notices()).length, 1);
  const own = await s.request("/api/notifications", { token: s.token }); ok(own);
  assert.equal(own.body.unreadCount, 1); assert.equal(own.body.notifications[0].stockItemId, "follower");
  const other = await s.request("/api/notifications", { token: s.admin }); ok(other);
  assert(!other.body.notifications.some(n => n.type === "sold_fish_condition"));
  const detail = await s.request(`/api/notifications/detail?id=${own.body.notifications[0].id}`, { token: s.admin }); assert.equal(detail.response.status, 404);
  assert((await s.state()).notifications.some(n => n.id === "existing-notice"));
});

test("batch changes merge transitions and preserve idempotency, no notice after rejected transaction", async t => {
  const s = await setup(t), fish = await s.fish();
  const body = { mode: "status", itemIds: [fish.id], expectedItems: [maintenanceExpectedStockSnapshot(fish)], healthStatus: "sick", feeding: true, clientMutationId: "condition-batch" };
  ok(await s.request("/api/maintenance/save", { token: s.token, body }));
  const replay = await s.request("/api/maintenance/save", { token: s.token, body }); ok(replay); assert.equal(replay.body.idempotent, true);
  assert.equal((await s.notices()).length, 1);
  assert((await s.notices())[0].message.includes("健康 → 疾病；不开口 → 开口"));
  const conflict = await s.request("/api/maintenance/save", { token: s.token, body: { ...body, healthStatus: "healthy", clientMutationId: "condition-stale" } });
  assert.equal(conflict.response.status, 409); assert.equal((await s.notices()).length, 1);
});

test("inventory direct and approved changes notify only after execution, with verified operator", async t => {
  const s = await setup(t);
  ok(await s.inventory({ status: "sick" })); assert.equal((await s.notices()).length, 1);
  const request = await s.inventory({ status: "healthy" }, s.token); ok(request); assert.equal(request.body.pendingApproval, true);
  assert.equal((await s.notices()).length, 1);
  ok(await s.request("/api/approvals/stock", { token: s.admin, body: { requestId: request.body.approvalRequestId, decision: "approve" } }));
  const notices = await s.notices(); assert.equal(notices.length, 2); assert(notices.every(n => n.createdBy === "pricing-admin"));
  assert(notices.some(n => n.message.includes("疾病 → 健康")));
});

test("loss sends one atomic notice; replay, reason supplementation and restoration do not send another", async t => {
  const s = await setup(t), fish = await s.fish();
  const body = { mode: "loss", itemIds: [fish.id], expectedItems: [maintenanceExpectedStockSnapshot(fish)], clientMutationId: "condition-loss", lossDate: "2026-11-01", lossReason: "", lossProof: ["/uploads/loss.jpg"] };
  ok(await s.request("/api/maintenance/save", { token: s.token, body }));
  ok(await s.request("/api/maintenance/save", { token: s.token, body }));
  const loss = (await s.state()).lossRecords.find(item => item.stockItemId === fish.id);
  assert.equal((await s.notices()).length, 1); assert((await s.notices())[0].message.includes("未报损 → 已报损"));
  ok(await s.request("/api/stock-loss-records/reason", { token: s.token, body: { recordId: loss.id, reason: "到缸后死亡", expectedReason: "" } }));
  assert.equal((await s.notices()).length, 1);
  ok(await s.inventory({ lost: false })); assert.equal((await s.notices()).length, 1);
});

test("recipient losing site scope cannot list, read detail or mark a previously visible notice read", async t => {
  const s = await setup(t); ok(await s.condition({ healthStatus: "sick" }));
  const notice = (await s.notices())[0];
  await s.patchTestPersonnel("pricing-editor", { visibleSiteIds: ["jiangyin"] });
  const list = await s.request("/api/notifications", { token: s.token }); ok(list);
  assert.equal(list.body.notifications.length, 0); assert.equal(list.body.unreadCount, 0);
  const detail = await s.request(`/api/notifications/detail?id=${notice.id}`, { token: s.token }); assert.equal(detail.response.status, 404);
  const read = await s.request("/api/notifications/read", { token: s.token, body: { all: true } }); ok(read); assert.equal(read.body.unreadCount, 0);
  assert.equal((await s.notices())[0].readAt, "");
});


test("failed commit rolls back condition and notification together; a later retry sends exactly once", async t => {
  const s = await setup(t, fixture => { fixture.failStatusHistoryWrite = true; });
  const before = await s.state();
  const failed = await s.condition({ healthStatus: "sick" }); assert.equal(failed.response.status, 500);
  const rolledBack = await s.state(); assert.deepEqual(rolledBack.stock, before.stock); assert.deepEqual(rolledBack.notifications, before.notifications);
  ok(await s.condition({ healthStatus: "sick" })); assert.equal((await s.notices()).length, 1);
});
