import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = path => readFile(new URL("../wechat-miniprogram/" + path, import.meta.url), "utf8");
const authSource = await read("utils/customer-auth.js");
const pageSource = await read("pages/points-shop/index.js");
const accountSource = await read("pages/account/index.js");
const base = "https://shop.example";
const api = { getApiBaseUrl: () => base, buildUrl: path => base + path };
const id = n => "00000000-0000-4000-8000-00000000000" + n;
const product = { id: id(1), name: "鱼类手册", description: "随订单一起寄出。", points: 180, stock: 2, revision: 7, imageUrl: "/api/mini/points-shop/images/" + id(5) };
const exchanged = { id: id(3), itemId: product.id, itemName: product.name, points: 180, status: "pending", createdAt: "2026-12-01T23:01:30Z" };
const listing = { memberNo: "MF10000009", bindingKey: "a".repeat(64), points: 350, items: [product], redemptions: [] };
const eventFor = id => ({ currentTarget: { dataset: { id } } });

function harness(source = pageSource, storage = new Map()) {
  const requests = [], navigated = [], alerts = [];
  const wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    request: options => requests.push(options),
    navigateTo: options => navigated.push(options.url),
    showToast: options => alerts.push(options.title),
    stopPullDownRefresh() {}
  };
  const auth = { module: { exports: {} }, wx, require: () => api };
  vm.runInNewContext(authSource, auth);
  const pageContext = {
    wx, Page: value => { pageContext.page = value; },
    require: name => name.endsWith("/customer-auth") ? auth.module.exports : name.endsWith("/api") ? api : {}
  };
  vm.runInNewContext(source, pageContext);
  const { page } = pageContext;
  page.setData = patch => {
    for (const [key, value] of Object.entries(patch)) {
      const path = key.replace(/\[(\d+)\]/g, ".$1").split(".");
      const field = path.pop();
      const target = path.reduce((obj, prop) => obj[prop], page.data);
      target[field] = value;
    }
  };
  const login = (user = "A") => storage.set("marineforest.customer.v1:" + base, {
    token: "mfs_" + user.repeat(43), customer: { id: user }, expiresAt: Date.now() + 300000
  });
  const reply = (body, status = 200, request = requests.at(-1)) => request.success({ statusCode: status, data: { ok: status === 200, ...body } });
  const open = async (data = listing) => {
    login();
    const next = page.onShow();
    reply(data);
    await next;
  };
  return { page, requests, navigated, alerts, wx, login, reply, open, storage, auth: auth.module.exports, account: pageContext };
}

test("active memberships, with or without a stored balance, get one live shop route and signed entries", async () => {
  const { page, navigated, account } = harness(accountSource);
  assert.ok(JSON.parse(await read("app.json")).pages.includes("pages/points-shop/index"));
  const template = await read("pages/account/index.wxml");
  assert.match(template, /membership.status === 'active'[\s\S]+当前积分[\s\S]+bindtap="onPointsShopTap"[\s\S]+积分商城/);
  assert.match(template, /item\.points > 0 \? '\+' : ''/);
  const entries = ["redeem", "return"].map((kind, i) => ({ kind, reason: product.name, points: i ? 180 : -180, createdAt: exchanged.createdAt }));
  const membership = account.displayMembership({ status: "active", entries });
  assert.deepEqual(Array.from(membership.entries, e => [e.title, e.reason, e.points]), [
    ["积分兑换", product.name, -180], ["兑换取消退回", product.name, 180]
  ]);
  page.setData({ customer: {}, membership });
  page.onPointsShopTap(); // session still being checked
  page.setData({ checking: false, membership: { status: "pending" } });
  page.onPointsShopTap();
  page.setData({ membership });
  page.onPointsShopTap();
  page.onPointsShopTap();
  assert.deepEqual(navigated, ["/pages/points-shop/index"]);
});

test("the shop tabs are sufficient to return from empty history without a second product button", async () => {
  const template = await read("pages/points-shop/index.wxml");
  assert.match(template, /还没有兑换记录/);
  assert.equal(template.match(/data-tab="items"/g)?.length, 1);
  assert.match(template, /class="shop-tab [^>]*data-tab="items" bindtap="onTabTap"/);
  assert.doesNotMatch(template, /查看兑换商品/);
  const { page, open, requests } = harness();
  await open();
  const switchTo = tab => page.onTabTap({ currentTarget: { dataset: { tab } } });
  switchTo("records");
  assert.equal(page.data.tab, "records");
  assert.equal(page.data.records.length, 0);
  switchTo("items");
  assert.equal(page.data.tab, "items");
  assert.equal(page.data.items[0].id, product.id);
  assert.equal(requests.length, 1);
});

test("the shop never silently logs in or displays an earlier session's response", async () => {
  const { page, requests, login, reply } = harness();
  await page.onShow();
  assert.equal(requests.length, 0);
  assert.match(page.data.error, /会员中心/);
  login();
  const loading = page.onRefresh();
  assert.equal(requests[0].url, base + "/api/mini/points-shop");
  assert.equal(requests[0].header.Authorization, "Bearer mfs_" + "A".repeat(43));
  login("B");
  reply(listing);
  await loading;
  assert.equal(page.data.points, null);
  assert.match(page.data.error, /登录/);
  const retry = page.onRefresh();
  reply({ ...listing, bindingKey: "" });
  await retry;
  assert.match(page.data.error, /刷新/);
  assert.equal(page.data.items.length, 0);
});

test("the latest request wins; stock, points and a separate confirmation prevent accidental spending", async () => {
  const { page, requests, open, reply } = harness();
  await open();
  assert.equal(page.data.items[0].image, base + product.imageUrl);
  page.onImageError(eventFor(product.id));
  assert.equal(page.data.items[0].image, "");
  const first = page.onPullDownRefresh();
  const next = page.onPullDownRefresh();
  reply({ ...listing, items: [{ ...product, stock: 0 }, { ...product, id: id(2), points: 1100, imageUrl: "https://external.example/test" }] });
  await next;
  reply(listing, 200, requests[1]);
  await first;
  assert.equal(page.data.items[1].image, "");
  for (const [number, blocked] of [[1, "已兑完"], [2, "还差 750 积分"]]) {
    page.onItemTap(eventFor(id(number)));
    assert.equal(page.data.selected.blocked, blocked);
    await page.onRedeem();
    page.onCloseItem();
  }
  assert.equal(requests.length, 3);
});

test("confirm spends once and sends no client price or customer details; history and points are fetched again", async () => {
  const { page, requests, open, reply, storage } = harness();
  await open();
  page.onItemTap(eventFor(product.id));
  assert.equal(page.data.selected.after, "170");
  assert.equal(requests.length, 1);
  const pending = page.onRedeem();
  await page.onRedeem();
  assert.equal(requests.length, 2);
  const { method, url, data } = requests[1];
  assert.equal(method, "POST");
  assert.equal(url, base + "/api/mini/points-shop/redeem");
  assert.match(data.mutationId, /^[a-z0-9-]{24,64}$/);
  assert.deepEqual({ ...data }, { itemId: product.id, revision: 7, memberNo: listing.memberNo, bindingKey: listing.bindingKey, mutationId: data.mutationId });
  reply({ redemption: exchanged, points: 170 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[2].method, "GET");
  reply({ ...listing, points: 170, redemptions: [exchanged], items: [{ ...product, revision: 8, stock: 1 }] });
  await pending;
  assert.equal(storage.size, 1);
  assert.equal(page.data.tab, "records");
  assert.equal(page.data.records[0].time, "2026-12-02 07:01");
  assert.equal(page.data.records[0].label, "待发放");
  assert.equal(page.data.points, "170");
  assert.equal(page.data.items[0].stock, 1);
  assert.equal(page.data.submitting, false);
});

test("unconfirmed exchanges survive reopening and retry only by explicit confirmation with the same mutation", async () => {
  const session = harness();
  await session.open();
  session.page.onItemTap(eventFor(product.id));
  const attempt = session.page.onRedeem();
  const payload = session.requests.at(-1).data;
  session.page.onUnload();
  session.requests.at(-1).fail();
  await attempt;
  const { page, open, requests, reply, storage } = harness(pageSource, session.storage);
  await open();
  assert.equal(requests.length, 1);
  assert.equal(page.data.items[0].retry, true);
  page.onItemTap(eventFor(product.id));
  const retry = page.onRedeem();
  assert.deepEqual({ ...requests[1].data }, { ...payload });
  requests[1].fail();
  await new Promise(resolve => setImmediate(resolve));
  reply({ ...listing, points: 350, redemptions: [{ ...exchanged, status: "cancelled", mutationId: payload.mutationId, note: "已退回积分" }] });
  await retry;
  assert.equal(storage.size, 1);
  assert.ok(!page.data.items[0].retry);
  assert.equal(page.data.records[0].label, "已取消");
  assert.equal(page.data.records[0].note, "已退回积分");
  assert.equal(page.data.tab, "records");
  assert.equal(requests.length, 3);
});

test("a different binding or revised product cannot reuse an unfinished request; conflicts require a new confirmation", async () => {
  const { page, open, requests, reply } = harness();
  await open();
  page.onItemTap(eventFor(product.id));
  const one = page.onRedeem();
  const previous = requests.at(-1).data;
  page.onHide();
  requests.at(-1).fail();
  await one;
  assert.equal(page.data.items.length, 0);
  const changed = { ...listing, bindingKey: "b".repeat(64) };
  await open(changed);
  assert.ok(!page.data.items[0].retry);
  page.onItemTap(eventFor(product.id));
  const two = page.onRedeem();
  assert.notEqual(requests.at(-1).data.mutationId, previous.mutationId);
  assert.equal(requests.at(-1).data.bindingKey, changed.bindingKey);
  reply({ error: "库存已变化" }, 409);
  await new Promise(resolve => setImmediate(resolve));
  reply({ ...changed, items: [{ ...product, revision: 8, stock: 1 }] });
  await two;
  assert.equal(page.data.items[0].revision, 8);
  assert.match(page.data.notice, /库存已变化/);
  assert.equal(page.data.selected, null);
  assert.equal(requests.filter(r => r.method === "POST").length, 2);
});

test("a login switch after viewing a product requires confirmation under the new account without any old POST", async () => {
  const { page, open, login, requests, reply } = harness();
  await open();
  page.onItemTap(eventFor(product.id));
  login("B");
  const submitting = page.onRedeem();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.map(request => request.method), ["GET", "GET"]);
  reply({ ...listing, bindingKey: "b".repeat(64), points: 0 });
  await submitting;
  assert.equal(page.data.points, "0");
  assert.equal(page.data.selected, null);
  assert.match(page.data.notice, /账号已变更/);
});

test("if a retry key cannot be persisted no redemption request leaves the device", async () => {
  const { page, wx, requests, alerts, open } = harness();
  await open();
  wx.setStorageSync = () => { throw new Error("quota"); };
  page.onItemTap(eventFor(product.id));
  await page.onRedeem();
  assert.equal(requests.length, 1);
  assert.match(alerts[0], /存储空间/);
  assert.equal(page.data.submitting, false);
});
