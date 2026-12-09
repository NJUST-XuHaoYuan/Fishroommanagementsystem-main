import test from "node:test";
import assert from "node:assert/strict";
import { soldFishConditionNotifications } from "./sold-fish-condition-notifications.mjs";
import { notificationsForRecipient } from "./station-notifications.mjs";

const actor = { id: "staff", username: "keeper", name: "维护员", accountEnabled: true };
const owner = { id: "owner", username: "sales", name: "订单负责人", accountEnabled: true };
const fish = { id: "fish", productId: "product", code: "F001", status: "healthy", feeding: false, lost: false };
const order = { id: "order", orderNo: "SO-TEST", siteId: "nanjing", status: "confirmed", contactPersonnelId: "owner", items: [{ stockItemId: "fish" }] };
const fixture = () => ({ stock: [fish], products: [{ id: "product", name: "黄金吊" }], orders: [order], personnel: [owner, actor], notifications: [] });
const changedAt = "2026-12-09T01:02:03.000Z";
const plan = (state, after, extra = {}) => soldFishConditionNotifications({ state, after, account: actor, eventId: "operation-1", changedAt, ...extra });

test("one unread informational notice combines health, feeding and loss for each actual order owner", () => {
  const state = fixture(); state.orders[0] = { ...order, items: [...order.items, ...order.items], ownerAssignment: { status: "pending", toPersonnelId: "staff" } };
  const result = plan(state, [{ ...fish, status: "sick", feeding: true, lost: true }]);
  assert.equal(result.added.length, 1);
  const notice = result.added[0];
  assert.equal(notice.recipientUsername, "sales"); assert.equal(notice.type, "sold_fish_condition"); assert.equal(notice.status, "completed");
  assert.equal(notice.stockItemId, fish.id); assert.equal(notice.orderId, order.id); assert.equal(notice.siteId, order.siteId);
  for (const fragment of ["黄金吊", "F001", "健康 → 疾病", "不开口 → 开口", "未报损 → 已报损", "维护员", "keeper", "2026/12/9", "09:02:03"]) assert(notice.message.includes(fragment), fragment);
  assert.equal(notificationsForRecipient(result.notifications, "sales")[0].readAt, "");
  assert.equal(plan({ ...state, notifications: result.notifications }, [{ ...fish, status: "sick", feeding: true, lost: true }]).added.length, 0);
});

test("cancelled and removed relations do not notify; completed relations and same-person actions do", () => {
  const state = fixture();
  state.orders = [{ ...order, status: "cancelled" }, { ...order, id: "removed", items: [{ stockItemId: "fish", inventoryRemovedAt: "2026-12-01" }] }];
  assert.equal(plan(state, [{ ...fish, sold: true, status: "sick" }]).added.length, 0);
  state.orders = [{ ...order, status: "completed", contactPersonnelId: actor.id }];
  assert.equal(plan(state, [{ ...fish, sold: false, status: "sick" }]).added[0].recipientUsername, "keeper");
  state.orders = []; assert.equal(plan(state, [{ ...fish, sold: true, status: "sick" }]).added.length, 0);
});

test("do not invent health/appetite transitions, creation, death restoration or notes-only changes", () => {
  const state = fixture();
  assert.equal(plan(state, [{ ...fish, feedingType: "虾肉", notes: "观察", diseaseNote: "白点" }]).added.length, 0);
  assert.equal(plan(state, [{ ...fish, id: "new-fish", status: "sick", lost: true }]).added.length, 0);
  state.stock = [{ ...fish, status: "sick", feeding: null, lost: true }];
  assert.equal(plan(state, [{ ...state.stock[0], lost: false, diseaseNote: "补充" }]).added.length, 0);
  const known = plan(state, [{ ...state.stock[0], feeding: false }]);
  assert(known.added[0].message.includes("未标注 → 不开口"));
  assert(!known.added[0].message.includes("开口 → 不开口"));
  state.stock = [{ ...fish, status: "feeding", feeding: true }];
  const recovery = plan(state, [{ ...fish, status: "healthy", feeding: false }]).added[0];
  assert(recovery.message.includes("开口 → 不开口")); assert(!recovery.message.includes("健康 →"));
});

test("disabled, ambiguous or invalid owners never fall back to creator or pending successor", () => {
  for (const state of [
    { ...fixture(), personnel: [{ ...owner, accountEnabled: false }, actor] },
    { ...fixture(), personnel: [owner, { ...owner, username: "duplicate" }, actor] },
    { ...fixture(), orders: [{ ...order, contactPersonnelId: "missing", contactPerson: "sales", createdBy: "keeper" }] },
  ]) assert.equal(plan(state, [{ ...fish, status: "sick" }]).added.length, 0);
});
