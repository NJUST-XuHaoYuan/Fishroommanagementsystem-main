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
const voucher = { ...product, id: id(8), name: "抵扣券", category: "优惠券", points: 1000, voucherAmounts: [10, 50, 88, 100, 200, 500, 1000] };
const vouchers = { ...listing, points: 12750, items: [voucher] };
const face = amount => ({ currentTarget: { dataset: { amount } } });
const banknote = amount => base + "/assets/vouchers-v1/" + amount + ".jpg";
const picture = { ...product, id: id(2), name: "摄影画", category: "装饰品", points: 100, stock: 6,
  variants: [{ name: "迷你", points: 100, stock: 0 }, { name: "小幅", points: 800, stock: 2 }, { name: "大幅", points: 1800, stock: 4 }] };
const variant = name => ({ currentTarget: { dataset: { name } } });
const step = value => ({ currentTarget: { dataset: { step: value } } });
const input = value => ({ detail: { value } });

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

test("one voucher listing prices all seven faces and permits only amounts selected by the merchant", async () => {
  const { page, open, requests } = harness();
  await open(vouchers);
  assert.equal(page.data.items.length, 1);
  assert.equal(page.data.items[0].cost, "1,000");
  assert.equal(page.data.items[0].image, banknote(10));
  page.onItemTap(eventFor(voucher.id));
  for (const amount of voucher.voucherAmounts) {
    page.onVoucherTap(face(amount));
    const selected = page.data.selected;
    assert.equal(selected.voucherAmount, amount);
    assert.equal(selected.points, amount * 100);
    assert.equal(selected.image, banknote(amount));
    if (amount <= 100) assert.equal(selected.blocked, "");
    else {
      assert.match(selected.blocked, /还差/);
      await page.onRedeem();
    }
  }
  assert.equal(page.data.selected.blocked, "还差 87,250 积分");
  assert.equal(requests.length, 1);
  assert.equal(page.data.items[0].image, banknote(10));
  await open({ ...vouchers, items: [{ ...voucher, voucherAmounts: [88, 1000], points: 8800 }] });
  page.onItemTap(eventFor(voucher.id));
  page.onVoucherTap(face(10));
  assert.equal(page.data.selected.voucherAmount, 88);
  for (const voucherAmounts of [[], [10, 10], [0], [10, 1.5], [88], [10, "50"], [10, 999]]) {
    await open({ ...vouchers, items: [{ ...voucher, voucherAmounts }] });
    assert.match(page.data.error, /请下拉刷新/);
  }
});

test("voucher face, points and image stay aligned when switching or when images fail", async () => {
  const { page, open, reply, requests } = harness();
  await open(vouchers);
  page.onItemTap(eventFor(voucher.id));
  page.onVoucherTap(face(88));
  page.onImageError({ currentTarget: { dataset: { id: voucher.id, src: banknote(10) } } });
  assert.equal(page.data.selected.image, banknote(88));
  page.onImageError({ currentTarget: { dataset: { id: voucher.id, src: banknote(88) } } });
  assert.equal(page.data.selected.image, "");
  assert.equal(page.data.selected.cost, "8,800");
  assert.equal(page.data.selected.after, "3,950");
  const result = page.onRedeem();
  page.onVoucherTap(face(10));
  assert.equal(page.data.selected.voucherAmount, 88);
  const { data } = requests.at(-1);
  assert.deepEqual({ ...data }, { itemId: voucher.id, revision: voucher.revision, voucherAmount: 88,
    memberNo: listing.memberNo, bindingKey: listing.bindingKey, mutationId: data.mutationId });
  const redemption = { ...exchanged, itemId: voucher.id, voucherAmount: 88, itemName: "抵扣券 · 88 元", points: 8800 };
  reply({ redemption, points: 3950 });
  await new Promise(resolve => setImmediate(resolve));
  reply({ ...vouchers, items: [], points: 3950, redemptions: [redemption] });
  await result;
  assert.equal(page.data.records[0].image, banknote(88));
  page.onImageError({ currentTarget: { dataset: { id: redemption.id, record: true, src: banknote(88) } } });
  assert.equal(page.data.records[0].image, "");
  assert.equal(page.data.records[0].itemName, redemption.itemName);
  assert.equal(page.data.records[0].cost, "8,800");
  assert.equal(page.data.points, "3,950");
});

test("unconfirmed vouchers retry the same face and mutation, even across a reopen", async () => {
  const session = harness();
  await session.open(vouchers);
  session.page.onItemTap(eventFor(voucher.id));
  session.page.onVoucherTap(face(88));
  const pending = session.page.onRedeem();
  const payload = session.requests.at(-1).data;
  session.page.onUnload();
  session.requests.at(-1).fail();
  await pending;
  const { page, open, requests } = harness(pageSource, session.storage);
  await open(vouchers);
  assert.equal(page.data.items[0].retry, true);
  assert.equal(page.data.items[0].choose, false);
  assert.equal(page.data.items[0].image, banknote(88));
  page.onItemTap(eventFor(voucher.id));
  page.onVoucherTap(face(100));
  assert.equal(page.data.selected.voucherAmount, 88);
  const retry = page.onRedeem();
  assert.deepEqual({ ...requests[1].data }, { ...payload });
  page.onUnload();
  requests[1].fail();
  await retry;
  await open({ ...vouchers, items: [{ ...voucher, revision: 8, voucherAmounts: [10] }] });
  assert.equal(page.data.items[0].retry, false);
  assert.equal(page.data.items[0].choose, false);
  assert.equal(page.data.items[0].image, banknote(10));
});

test("catalog search and filters combine against available prices and never hide the reset controls", async () => {
  const { page, open } = harness();
  await open(vouchers);
  assert.equal(page.data.hasFilters, false);
  await open({ ...listing, items: [voucher, picture, product, { ...product, stock: 0, id: id(4) }] });
  assert.equal(page.data.hasFilters, true);
  const ids = () => Array.from(page.data.items, item => item.id);
  assert.equal(page.data.items[1].cost, "800");
  page.onSearch(input("摄影 大幅"));
  assert.deepEqual(ids(), [picture.id]);
  page.onChangeCategory(input("1"));
  assert.equal(page.data.items.length, 0);
  assert.equal(page.data.hasFilters, true);
  page.onClearSearch();
  assert.deepEqual(ids(), [voucher.id]);
  page.onSearch(input("88元"));
  assert.deepEqual(ids(), [voucher.id]);
  page.onResetFilters();
  page.onPointsFilter();
  assert.deepEqual(ids(), [product.id, id(4)]);
  page.onStockFilter();
  assert.deepEqual(ids(), [product.id]);
  page.onPointsFilter();
  assert.deepEqual(ids(), [voucher.id, picture.id, product.id]);
});

test("specification and quantity use the selected stock, calculated total and a separate confirmation", async () => {
  const { page, open, requests, reply } = harness();
  await open({ ...vouchers, items: [picture] });
  page.onItemTap(eventFor(picture.id));
  assert.equal(page.data.selected.variantName, "小幅");
  page.onVariantTap(variant("迷你"));
  assert.equal(page.data.selected.variantName, "小幅");
  page.onQuantityInput(input("3"));
  assert.match(page.data.selected.blocked, /最多兑换 2 件/);
  await page.onRedeem();
  assert.equal(requests.length, 1);
  page.onVariantTap(variant("大幅"));
  assert.equal(page.data.selected.quantity, 1);
  page.onQuantityStep(step(1));
  assert.equal(page.data.selected.cost, "3,600");
  assert.equal(page.data.selected.after, "9,150");
  const submit = page.onRedeem();
  const payload = requests[1].data;
  assert.deepEqual({ ...payload }, { itemId: picture.id, revision: 7, variantName: "大幅", quantity: 2,
    memberNo: listing.memberNo, bindingKey: listing.bindingKey, mutationId: payload.mutationId });
  const redemption = { ...exchanged, itemId: picture.id, quantity: 2, variantName: "大幅", itemName: "摄影画 · 大幅 × 2", points: 3600 };
  reply({ redemption, points: 9150 });
  await new Promise(resolve => setImmediate(resolve));
  reply({ ...listing, items: [], redemptions: [redemption], points: 9150 });
  await submit;
  assert.equal(page.data.records[0].itemName, redemption.itemName);
  assert.equal(page.data.records[0].cost, "3,600");
  assert.equal(page.data.points, "9,150");
});

test("ordinary quantities cannot exceed stock, balance, 99 units or the per-exchange limit, and vouchers are always single", async () => {
  const { page, open, requests } = harness();
  await open({ ...listing, items: [{ ...product, stock: 200 }] });
  page.onItemTap(eventFor(product.id));
  page.onQuantityInput(input("99"));
  page.onQuantityStep(step(1));
  assert.equal(page.data.selected.quantity, 99);
  assert.equal(page.data.selected.blocked, "还差 17,470 积分");
  page.onQuantityInput(input(""));
  assert.equal(page.data.selected.blocked, "请输入兑换数量");
  await page.onRedeem();
  assert.equal(requests.length, 1);
  await open({ ...listing, points: 10000000, items: [{ ...product, points: 500001 }] });
  page.onItemTap(eventFor(product.id));
  page.onQuantityInput(input("2"));
  assert.match(page.data.selected.blocked, /最多兑换 1 件/);
  await open(vouchers);
  page.onItemTap(eventFor(voucher.id));
  page.onQuantityInput(input("3"));
  assert.equal(page.data.selected.quantity, 1);
});

test("an interrupted exchange retains the exact variant and quantity across reopens", async () => {
  const session = harness();
  const catalog = { ...vouchers, items: [picture] };
  await session.open(catalog);
  session.page.onItemTap(eventFor(picture.id));
  session.page.onVariantTap(variant("大幅"));
  session.page.onQuantityStep(step(1));
  const pending = session.page.onRedeem();
  const payload = session.requests.at(-1).data;
  session.page.onUnload();
  session.requests.at(-1).fail();
  await pending;
  const { page, open, requests } = harness(pageSource, session.storage);
  await open(catalog);
  page.onItemTap(eventFor(picture.id));
  page.onVariantTap(variant("小幅"));
  page.onQuantityStep(step(-1));
  assert.equal(page.data.selected.variantName, "大幅");
  assert.equal(page.data.selected.quantity, 2);
  const retry = page.onRedeem();
  assert.deepEqual({ ...requests[1].data }, { ...payload });
  page.onUnload();
  requests[1].fail();
  await retry;
});
