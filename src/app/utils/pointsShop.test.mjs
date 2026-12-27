import assert from "node:assert/strict";
import { test } from "node:test";
import { saveAuthSession } from "./authSession.ts";
import { captureNewCustomerSession } from "./newCustomerEvidence.ts";
import { loadShopImage, productFields, requestShop } from "./pointsShop.ts";

const store = new Map();
globalThis.window = { localStorage: {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, value),
  removeItem: key => store.delete(key),
} };
const user = { role: "admin", username: "tester" };
const viewer = () => {
  saveAuthSession(user, "test-token");
  return { user, session: captureNewCustomerSession() };
};
const path = "/api/customers/points-shop";
const fields = { name: "兑换品", description: "门店领取", points: 100, stock: 0, sortOrder: 10, enabled: true };
const item = { ...fields, id: "sample", revision: 3, imageUrl: "" };

test("product forms submit only editable fields, preserve version and distinguish leaving a photo alone from removal", () => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, " " + value + " ");
  data.set("revision", "20");
  data.set("private", "ignore");
  assert.deepEqual(productFields(data), fields);
  assert.deepEqual(productFields(data, item), { ...fields, revision: 3, id: "sample" });
  data.delete("enabled");
  assert.deepEqual(productFields(data, item, ""), { ...fields, enabled: false, revision: 3, id: "sample", imageData: "" });
  for (const [name, badValue] of [["points", "0"], ["stock", "-1"], ["points", "2.5"], ["stock", "1000001"],
    ["points", "2e2"], ["stock", ""], ["name", "   "], ["sortOrder", "10000"], ["description", "鱼".repeat(501)]]) {
    const old = data.get(name);
    data.set(name, badValue);
    assert.throws(() => productFields(data));
    data.set(name, old);
  }
});

test("staff API reads current stock, uses the same key on retry and routes fulfillment decisions to the original redemption", async t => {
  const current = viewer();
  const signal = new AbortController().signal;
  const calls = [];
  const shop = { items: [item], redemptions: [], canManage: true };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer test-token");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    calls.push([url, init.method, init.body && JSON.parse(init.body)]);
    return Response.json(init.method === "GET" ? { ok: true, ...shop } : { ok: true });
  });
  assert.deepEqual(await requestShop(current, signal), shop);
  const change = { kind: "item", body: { ...fields, mutationId: "012345678901234567890123" } };
  await requestShop(current, signal, change);
  await requestShop(current, signal, change);
  const review = { kind: "review", id: "redemption", body: { action: "cancelled", note: "客户申请取消" } };
  await requestShop(current, signal, review);
  assert.deepEqual(calls, [[path, "GET", undefined], [path + "/items", "POST", change.body],
    [path + "/items", "POST", change.body], [path + "/redemptions/redemption/review", "POST", review.body]]);
});

test("account changes invalidate responses and prevent posting old forms under a new token", async t => {
  const current = viewer();
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    saveAuthSession(user, "new-token");
    return Response.json({ ok: true, items: [], redemptions: [], canManage: true });
  });
  await assert.rejects(requestShop(current, signal), /登录状态/);
  await assert.rejects(requestShop(current, signal, { kind: "item", body: fields }), /登录状态/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("only local shop image IDs may receive credentials and out-of-date edits report conflict", async t => {
  const current = viewer();
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: false, error: "库存已变化" }, { status: 409 }));
  for (const target of ["https://other.invalid/example.jpg", path + "/images/../../other", "//other.invalid", "/api/mini/points-shop/images/123"]) {
    await assert.rejects(loadShopImage(target, current, signal), /图片地址/);
  }
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(requestShop(current, signal, { kind: "item", body: fields }), { status: 409, message: "库存已变化" });
});

test("pending orders preserve delivery blocks while invalid block data cannot turn into a deliverable order", async t => {
  const current = viewer();
  const signal = new AbortController().signal;
  const order = { id: "id", itemId: item.id, itemName: item.name, points: 100, status: "pending",
    createdAt: "2026-12-13T00:00:00Z", completedAt: null, note: "", handledBy: "", customerId: "customer",
    customerName: "测试会员", memberNo: "MF12345678", blockReason: "会员已换绑" };
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, items: [], redemptions: [order], canManage: false }));
  assert.equal((await requestShop(current, signal)).redemptions[0].blockReason, "会员已换绑");
  order.blockReason = 0;
  await assert.rejects(requestShop(current, signal), /商城数据不完整/);
});
