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
const fields = { name: "兑换品", category: "", description: "门店领取", points: 100, stock: 0, sortOrder: 10, enabled: true };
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
  for (const [name, badValue] of [["category", "鱼".repeat(21)], ["points", "0"], ["stock", "-1"], ["points", "2.5"], ["stock", "1000001"],
    ["points", "2e2"], ["stock", ""], ["name", "   "], ["sortOrder", "10000"], ["description", "鱼".repeat(501)]]) {
    const old = data.get(name);
    data.set(name, badValue);
    assert.throws(() => productFields(data));
    data.set(name, old);
  }
});

test("variant forms enforce unique names and derive a minimum price and aggregate stock from the rows", () => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  form.set("category", "  饲料  ");
  form.set("variantMode", "multiple");
  const setRows = rows => {
    const columns = ["variantName", "variantPoints", "variantStock"];
    columns.forEach(key => form.delete(key));
    for (const row of rows) row.forEach((value, i) => form.append(columns[i], String(value)));
  };
  setRows([["大", 300, 11], [" 小 ", 110, 0], ["中", 200, 1]]);
  assert.deepEqual(productFields(form), {
    ...fields, category: "饲料", points: 110, stock: 12,
    variants: [{ name: "大", points: 300, stock: 11 }, { name: "小", points: 110, stock: 0 }, { name: "中", points: 200, stock: 1 }],
  });
  const many = Array.from({ length: 21 }, (_, i) => ["规格" + i, 5, 1]);
  for (const rows of [[], many, [["", 10, 1]], [["A", 10, 2], [" A ", 100, 3]],
    [["A", 10, 1_000_000], ["B", 10, 1]], [["A", 10]], [["A", "1e2", 0]], [["A", 0, 10]],
    [["A", 10, -1]], [["A", 10, 2.5]], [["字".repeat(31), 10, 2]]]) {
    setRows(rows);
    assert.throws(() => productFields(form));
  }
  setRows(many.slice(0, 20));
  assert.equal(productFields(form).stock, 20);
  form.set("variantMode", "single");
  assert.deepEqual(productFields(form), { ...fields, category: "饲料" });
});

test("inconsistent variant inventory and prices cannot be submitted from a stale list", async t => {
  const current = viewer();
  const signal = new AbortController().signal;
  const row = { ...item, variants: [{ name: "小", points: 100, stock: 0 }] };
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, canManage: true, items: [row], redemptions: [] }));
  assert.deepEqual((await requestShop(current, signal)).items, [row]);
  for (const patch of [{stock: 1}, {points: 101}, {variants: []}, {variants: null}, {category: "类".repeat(21)}]) {
    const saved = { ...row };
    Object.assign(row, patch);
    await assert.rejects(requestShop(current, signal), /商城数据不完整/);
    Object.assign(row, saved);
  }
});

test("editing the voucher product prices the lowest selected denomination at 100 points per yuan", () => {
  const voucher = { ...item, name: "抵扣券", points: 1000, voucherAmounts: [10, 50, 100] };
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  form.set("stock", "12");
  form.set("points", "1");
  assert.throws(() => productFields(form, voucher), /面额/);
  for (const value of ["0", "0.1", "20", "1001", "NaN"]) {
    form.set("voucherAmounts", value);
    assert.throws(() => productFields(form, voucher), /面额/);
  }
  form.delete("points");
  form.set("voucherAmounts", "1000");
  form.append("voucherAmounts", "50");
  assert.deepEqual(productFields(form, voucher), {
    ...fields, points: 5000, stock: 12, id: item.id, revision: item.revision, voucherAmounts: [50, 1000],
  });
  form.set("voucherAmounts", "88");
  assert.deepEqual(productFields(form, voucher, "photo"), {
    ...fields, imageData: "photo", points: 8800, stock: 12, id: item.id, revision: item.revision, voucherAmounts: [88],
  });
  form.append("voucherAmounts", "50");
  form.append("voucherAmounts", "50");
  assert.throws(() => productFields(form, voucher), /面额/);
  form.set("points", "90");
  assert.deepEqual(productFields(form), { ...fields, stock: 12, points: 90 });
});

test("a missing or inconsistent voucher price fails closed", async t => {
  const current = viewer();
  const signal = new AbortController().signal;
  const voucher = { ...item, points: 1000, voucherAmounts: [10, 50, 88, 100, 200, 500, 1000] };
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true, canManage: true, items: [voucher], redemptions: [] }));
  assert.deepEqual((await requestShop(current, signal)).items, [voucher]);
  const wallet = { ...current, wallet: true };
  assert.deepEqual((await requestShop(wallet, signal)).items, [voucher]);
  for (const value of [[], [10, 10], [50], [10, 20], ["10"], null]) {
    voucher.voucherAmounts = value;
    await assert.rejects(requestShop(wallet, signal), /商城数据不完整/);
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
  order.voucherAmount = 88;
  const wallet = { ...current, wallet: true };
  await assert.rejects(requestShop(wallet, signal), /商城数据不完整/);
  order.points = 8800;
  await assert.rejects(requestShop(current, signal), /商城数据不完整/);
  assert.equal((await requestShop(wallet, signal)).redemptions[0].voucherAmount, 88);
  order.status = "fulfilled";
  order.completedAt = order.createdAt;
  delete order.blockReason;
  assert.equal((await requestShop(current, signal)).redemptions[0].voucherAmount, 88);
  order.usedAt = order.createdAt;
  order.orderNo = "TEST";
  await assert.rejects(requestShop(current, signal), /商城数据不完整/);
  delete order.usedAt;
  delete order.orderNo;
  order.blockReason = 0;
  await assert.rejects(requestShop(wallet, signal), /商城数据不完整/);
});

test("editing ordered details sends only retained image ids and new JPEG data", () => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  form.set("description", "鱼类图鉴\n随包裹寄送");
  const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  const galleryUrls = ids.map(id => path + "/images/" + id);
  const original = { ...item, galleryUrls };
  const jpeg = "data:image/jpeg;base64,example";
  const edited = productFields(form, original, undefined, [galleryUrls[1], jpeg, galleryUrls[0]]);
  assert.deepEqual(edited.gallery, [ids[1], jpeg, ids[0]]);
  assert.equal(edited.description, "鱼类图鉴\n随包裹寄送");
  assert.equal("imageData" in edited, false);
  assert.equal("gallery" in productFields(form, original), false);
  assert.deepEqual(productFields(form, original, undefined, []).gallery, []);
  for (const bad of [[galleryUrls[0], galleryUrls[0]], ["https://example.org/a.jpg"], [path + "/images/" + ids[0].replace(/1$/, "9")],
    Array.from({ length: 9 }, (_, i) => jpeg + i)]) {
    assert.throws(() => productFields(form, original, undefined, bad), /配图/);
  }
});

test("combined catalog reads one voucher, limits artwork URLs and saves to the shared wallet product", async t => {
  const current = viewer(), signal = new AbortController().signal, calls = [];
  const voucher = { ...item, id: "voucher", points: 1000, voucherAmounts: [10, 88], imageUrl: "/assets/vouchers-v1/88.jpg",
    galleryUrls: ["/assets/vouchers-v1/10.jpg"] };
  const data = { ok: true, canManage: true, items: [item, voucher], redemptions: [] };
  t.mock.method(globalThis, "fetch", async (url, init) => { calls.push({ url, init }); return Response.json(data); });
  assert.deepEqual((await requestShop(current, signal)).items, data.items);
  assert.equal(calls[0].init.headers["X-Fishroom-Shop"], "catalog-v3");
  await requestShop(current, signal, { kind: "item", body: { ...fields, voucherAmounts: [10, 88], mutationId: "x" } });
  assert.equal(calls[1].url, "/api/customers/vouchers/items");
  assert.equal(calls[1].init.method, "POST");
  await assert.rejects(requestShop({ ...current, wallet: true }, signal), /商城数据不完整/);
  for (const items of [[voucher, voucher], [{ ...voucher, imageUrl: "/assets/vouchers-v1/1000.jpg" }],
    [{ ...item, galleryUrls: [voucher.imageUrl] }], [{ ...voucher, galleryUrls: ["https://example.org/a.jpg"] }]]) {
    data.items = items;
    await assert.rejects(requestShop(current, signal), /商城数据不完整/);
  }
});
