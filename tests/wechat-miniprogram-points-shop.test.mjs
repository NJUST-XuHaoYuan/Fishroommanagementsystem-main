import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = path => readFile(new URL("../wechat-miniprogram/" + path, import.meta.url), "utf8");
const authSource = await read("utils/customer-auth.js");
const ticketSource = await read("utils/exchange-tickets.js");
const cartSource = await read("utils/points-cart.js");
const walletSource = await read("pages/vouchers/index.js");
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
const issued = { ...exchanged, itemId: voucher.id, voucherAmount: 88, points: 8800, status: "fulfilled", completedAt: exchanged.createdAt };
const face = (amount, id = voucher.id) => ({ currentTarget: { dataset: { id, amount } } });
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
  const tickets = { module: { exports: {} }, wx };
  vm.runInNewContext(ticketSource, tickets);
  const cart = { module: { exports: {} }, wx, require: () => tickets.module.exports };
  vm.runInNewContext(cartSource, cart);
  const pageContext = {
    wx, Page: value => { pageContext.page = value; },
    require: name => name.endsWith("/customer-auth") ? auth.module.exports : name.endsWith("/api") ? api : name.endsWith("/exchange-tickets") ? tickets.module.exports : name.endsWith("/points-cart") ? cart.module.exports : {}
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
  assert.doesNotMatch(template, /membership\.entries/);
  const history = harness(await read("pages/points-history/index.js")).account;
  assert.match(await read("pages/points-history/index.wxml"), /item\.points > 0 \? '\+' : '−'/);
  const entries = ["redeem", "return"].map((kind, i) => ({ kind, reason: product.name, points: i ? 180 : -180, createdAt: exchanged.createdAt }));
  const membership = account.displayMembership({ status: "active", entries });
  assert.equal(membership.entries, undefined);
  const rows = history.historyPage({ entries, points: 0, nextCursor: "" }).rows;
  assert.deepEqual(Array.from(rows, e => [e.title, e.reason, e.points]), [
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
  for (const [number, blocked] of [[1, "暂无库存"], [2, "还差 750 积分"]]) {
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
  page.onBuyNow();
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
  session.page.onBuyNow();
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
  page.onBuyNow();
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
  page.onBuyNow();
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
  page.onBuyNow();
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
  page.onBuyNow();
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
  page.onBuyNow();
  await page.onRedeem();
  assert.equal(requests.length, 1);
  assert.match(alerts[0], /存储空间/);
  assert.equal(page.data.submitting, false);
});

test("wallet has its own member entry and preserves wallet-only receipts, with one shared seven-face catalog product", async () => {
  const { page: member, navigated } = harness(accountSource);
  assert.ok(JSON.parse(await read("app.json")).pages.includes("pages/vouchers/index"));
  assert.match(await read("pages/account/index.wxml"), /bindtap="onVouchersTap"[\s\S]*我的券包/);
  member.setData({ checking: false, customer: {}, membership: { status: "pending" } });
  member.onVouchersTap();
  assert.equal(navigated.length, 0);
  member.setData({ membership: { status: "active" } });
  member.onVouchersTap(); member.onVouchersTap();
  assert.deepEqual(navigated, ["/pages/vouchers/index"]);
  const store = harness();
  await store.open({ ...vouchers, items: [voucher, product], redemptions: [issued, exchanged] });
  assert.deepEqual(Array.from(store.page.data.items, i => i.id), [voucher.id, product.id]);
  assert.deepEqual(Array.from(store.page.data.records, i => i.itemName), [product.name]);
  const { page, open, requests } = harness(walletSource);
  await open(vouchers);
  assert.equal(requests[0].url, base + "/api/mini/vouchers");
  assert.equal(page.data.tab, "offers");
  assert.deepEqual(Array.from(page.data.offers, r => r.voucherAmount), [1000, 500, 200, 100, 88, 50, 10]);
  for (const n of voucher.voucherAmounts) {
    page.onNoteTap(face(n));
    const selected = page.data.selected;
    assert.equal(selected.voucherAmount, n);
    assert.equal(selected.cost, (n * 100).toLocaleString("en-US"));
    assert.equal(selected.image, banknote(n));
    assert.equal(!selected.blocked, n <= 100);
    if (selected.blocked) await page.onRedeem();
    page.onCloseNote();
  }
  assert.equal(requests.length, 1);
  await open({ ...vouchers, items: [{ ...voucher, voucherAmounts: [88, 1000], points: 8800 }] });
  page.onNoteTap(face(10));
  assert.equal(page.data.selected, null);
  for (const voucherAmounts of [[], [10, 10], [0], [10, 1.5], [88], [10, "50"], [10, 999]]) {
    await open({ ...vouchers, items: [{ ...voucher, voucherAmounts }] });
    assert.match(page.data.error, /读取券包/);
  }
});

test("wallet issues immediately, never retries a used voucher and cannot self-apply at checkout", async () => {
  const { page, open, requests, reply } = harness(walletSource);
  await open(vouchers);
  page.onNoteTap(face(88));
  page.onImageError({ currentTarget: { dataset: { src: banknote(10) } } });
  assert.equal(page.data.selected.image, banknote(88));
  page.onImageError({ currentTarget: { dataset: { src: banknote(88) } } });
  assert.equal(page.data.selected.image, "");
  assert.equal(page.data.selected.cost, "8,800");
  const sent = page.onRedeem();
  page.onNoteTap(face(50)); await page.onRedeem();
  assert.equal(requests.length, 2);
  const { data, url } = requests.at(-1);
  assert.equal(url, base + "/api/mini/vouchers/redeem");
  assert.deepEqual({ ...data }, { itemId: voucher.id, revision: voucher.revision, voucherAmount: 88,
    memberNo: listing.memberNo, bindingKey: listing.bindingKey, mutationId: data.mutationId });
  reply({ points: 3950, redemption: issued });
  await new Promise(resolve => setImmediate(resolve));
  reply({ ...vouchers, items: [], points: 3950, redemptions: [issued] });
  await sent;
  assert.equal(page.data.tab, "available");
  assert.equal(page.data.points, "3,950");
  assert.equal(page.data.count, 1);
  assert.equal(page.data.total, "88");
  assert.equal(page.data.available[0].image, banknote(88));
  assert.match(page.data.notice, /已到账/);
  page.onNoteTap(face(88, issued.id)); await page.onRedeem();
  assert.equal(requests.length, 3);
  page.onCloseNote();
  const records = [
    { ...issued, usedAt: issued.completedAt, orderNo: "TEST-110" },
    { ...issued, id: id(4), status: "pending", completedAt: null },
    { ...issued, id: id(5), status: "cancelled" },
    { ...issued, id: id(6), voucherAmount: 10, points: 1000 },
  ];
  await open({ ...vouchers, items: [], redemptions: records });
  assert.equal(page.data.count, 1);
  assert.equal(page.data.total, "10");
  assert.deepEqual(Array.from(page.data.history, r => r.label).sort(), ["已取消", "已使用", "待发放"].sort());
  page.onTabTap({ currentTarget: { dataset: { tab: "history" } } });
  page.onNoteTap(face(88, issued.id));
  assert.equal(page.data.selected.orderNo, "TEST-110");
  await page.onRedeem();
  assert.equal(requests.length, 4);
  page.onHide();
  assert.equal(page.data.history.length, 0);
  assert.equal(page.data.available.length, 0);
  assert.equal(page.data.selected, null);
});

test("lost voucher response survives a trip through the shop and can only retry the original request", async () => {
  const session = harness(walletSource);
  await session.open(vouchers);
  session.page.onNoteTap(face(88));
  const attempt = session.page.onRedeem();
  const data = session.requests.at(-1).data;
  session.page.onUnload(); session.requests.at(-1).fail(); await attempt;
  const store = harness(pageSource, session.storage);
  await store.open();
  assert.equal(store.page.data.notice, "");
  const { page, open, requests, reply } = harness(walletSource, session.storage);
  await open(vouchers);
  assert.equal(page.data.offers.find(r => r.voucherAmount === 88).retry, true);
  page.onNoteTap(face(100)); await page.onRedeem();
  assert.equal(requests.length, 1);
  page.onCloseNote();
  page.onNoteTap(face(88));
  const retry = page.onRedeem();
  assert.deepEqual({ ...requests.at(-1).data }, { ...data });
  requests.at(-1).fail();
  await new Promise(resolve => setImmediate(resolve));
  reply({ ...vouchers, redemptions: [{ ...issued, mutationId: data.mutationId }] });
  await retry;
  assert.equal(page.data.tab, "available");
  assert.equal(page.data.available.length, 1);
  assert.equal(session.storage.size, 1);
});

test("voucher confirmation is tied to the current session and the returned price", async () => {
  const { page, open, login, requests } = harness(walletSource);
  await open(vouchers);
  page.onNoteTap(face(88));
  login("B");
  const attempt = page.onRedeem();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(requests.every(r => r.method === "GET"));
  requests.at(-1).fail(); await attempt;
  assert.equal(page.data.selected, null);
  await open({ ...vouchers, redemptions: [{ ...issued, points: 1 }] });
  assert.equal(page.data.count, 0);
  assert.match(page.data.error, /券包/);
});

test("catalog search and filters combine against available prices and never hide the reset controls", async () => {
  const { page, open } = harness();
  await open(vouchers);
  assert.equal(page.data.hasFilters, false);
  await open({ ...listing, items: [voucher, picture, product, { ...product, stock: 0, id: id(4) }] });
  assert.equal(page.data.hasFilters, true);
  const ids = () => Array.from(page.data.items, item => item.id);
  assert.equal(page.data.items[1].cost, "800");
  page.onSearch(input("88元"));
  assert.deepEqual(ids(), [voucher.id]);
  page.onSearch(input("摄影 大幅"));
  assert.deepEqual(ids(), [picture.id]);
  page.onChangeCategory(input("3"));
  assert.equal(page.data.items.length, 0);
  assert.equal(page.data.hasFilters, true);
  page.onClearSearch();
  assert.deepEqual(ids(), [product.id, id(4)]);
  page.onSearch(input("88元"));
  assert.deepEqual(ids(), []);
  page.onResetFilters();
  page.onPointsFilter();
  assert.deepEqual(ids(), [product.id, id(4)]);
  page.onStockFilter();
  assert.deepEqual(ids(), [product.id]);
  page.onPointsFilter();
  assert.deepEqual(ids(), [voucher.id, picture.id, product.id]);
});

test("the shop filter sheet combines explicit sorting with stock and balance, without spending or changing tabs", async () => {
  const template = await read("pages/points-shop/index.wxml");
  assert.equal((template.match(/<page-container\b/g) || []).length, 1);
  assert.match(template, /show="{{filterOpen \|\| !!selected \|\| !!review}}"/);
  assert.match(template, /data-direction="1" bindtap="onSort"/);
  assert.match(template, /data-direction="-1" bindtap="onSort"/);
  const { page, open, requests, wx } = harness();
  let hidden = 0;
  wx.hideKeyboard = () => { hidden++; };
  await open();
  page.onOpenFilters();
  assert.equal(page.data.filterOpen, false);
  await open({ ...listing, cartLimit: 20, items: [product, picture, { ...product, id: id(4), stock: 0, points: 250 }] });
  page.onOpenFilters();
  assert.equal(hidden, 1);
  assert.equal(page.data.filterOpen, true);
  const ids = () => Array.from(page.data.items, row => row.id);
  page.onSort(event({ direction: "-1" }));
  page.onSort(event({ direction: "-1" }));
  assert.deepEqual(ids(), [picture.id, id(4), product.id]);
  page.onSort(event({ direction: 1 }));
  assert.deepEqual(ids(), [product.id, id(4), picture.id]);
  page.onPointsFilter();
  assert.deepEqual(ids(), [product.id, id(4)]);
  page.onStockFilter();
  assert.deepEqual(ids(), [product.id]);
  page.onQuickAdd(eventFor(product.id));
  page.onItemTap(eventFor(product.id));
  page.onTabTap(event({ tab: "cart" }));
  assert.equal(page.data.selected, null);
  assert.equal(page.data.tab, "items");
  assert.equal(page.data.cart.count, 0);
  page.onCloseItem();
  assert.equal(page.data.filterOpen, false);
  assert.deepEqual(ids(), [product.id]);
  page.onItemTap(eventFor(product.id));
  page.onOpenFilters();
  assert.equal(page.data.filterOpen, false);
  page.onCloseItem();
  page.onOpenFilters();
  page.onHide();
  assert.equal(page.data.filterOpen, false);
  assert.equal(page.data.items.length, 0);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(row => row.method !== "POST"));
});

test("specification and quantity use the selected stock, calculated total and a separate confirmation", async () => {
  const { page, open, requests, reply } = harness();
  await open({ ...vouchers, items: [picture] });
  page.onItemTap(eventFor(picture.id));
  assert.equal(page.data.selected.variantName, "小幅");
  page.onVariantTap(variant("迷你"));
  assert.equal(page.data.selected.variantName, "小幅");
  assert.deepEqual([...page.data.selected.quantities], ["1", "2"]);
  page.onQuantityPick(input(2)); // An out-of-range picker index cannot change stock.
  assert.equal(page.data.selected.quantity, 1);
  page.onQuantityPick(input("1"));
  assert.equal(page.data.selected.quantity, 2);
  assert.equal(page.data.selected.cost, "1,600");
  await page.onRedeem();
  assert.equal(requests.length, 1);
  page.onVariantTap(variant("大幅"));
  assert.equal(page.data.selected.quantity, 1);
  assert.deepEqual([...page.data.selected.quantities], ["1", "2", "3", "4"]);
  page.onQuantityStep(step(1));
  assert.equal(page.data.selected.cost, "3,600");
  assert.equal(page.data.selected.after, "9,150");
  page.onBuyNow();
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

test("ordinary quantities cannot exceed stock, balance, 99 units or the per-exchange limit", async () => {
  const { page, open, requests } = harness();
  await open({ ...listing, items: [{ ...product, stock: 200 }] });
  page.onItemTap(eventFor(product.id));
  assert.equal(page.data.items[0].quantities, undefined);
  assert.equal(page.data.selected.quantities.length, 99);
  page.onQuantityPick(input("98"));
  page.onQuantityStep(step(1));
  assert.equal(page.data.selected.quantity, 99);
  assert.equal(page.data.selected.blocked, "还差 17,470 积分");
  for (const index of ["", "01", 99, -1, 0.5, NaN, null, undefined, "0x1", "1e1", true, [1]]) {
    page.onQuantityPick(input(index));
    assert.equal(page.data.selected.quantity, 99);
  }
  page.onBuyNow();
  assert.equal(page.data.review, null);
  await page.onRedeem();
  assert.equal(requests.length, 1);
  await open({ ...listing, points: 10000000, items: [{ ...product, points: 500001 }] });
  page.onItemTap(eventFor(product.id));
  assert.deepEqual([...page.data.selected.quantities], ["1"]);
  page.onQuantityPick(input("1"));
  page.onQuantityStep(step(1));
  assert.equal(page.data.selected.quantity, 1);
  assert.equal(page.data.selected.cost, "500,001");
});

test("a single mounted search input and a bounded quantity picker cover voucher details, sheets and retries", async () => {
  const wxml = await read("pages/points-shop/index.wxml");
  assert.equal((wxml.match(/<(?:input|textarea)\b/g) || []).length, 1);
  assert.match(wxml, /<picker[^>]*?\{\{selected\.quantities\.length > 1\}\}[^>]*bindchange="onQuantityPick"/);
  const { page, open, requests } = harness();
  const item = { ...voucher, stock: 125 };
  await open({ ...vouchers, items: [item], points: 1500000, cartLimit: 20 });
  page.onItemTap(eventFor(item.id));
  page.onQuantityPick(input(3));
  assert.equal(page.data.selected.quantity, 1);
  assert.equal(page.data.selected.quantities.length, 0);
  page.onFaceTap(face(1000));
  assert.equal(page.data.selected.quantities.length, 10);
  page.onQuantityPick(input(9));
  assert.equal(page.data.selected.cost, "1,000,000");
  page.onQuantityPick(input(10));
  assert.equal(page.data.selected.quantity, 10);
  page.onFaceTap(face(88));
  assert.equal(page.data.selected.quantity, 1);
  assert.equal(page.data.selected.quantities.length, 99);
  page.onQuantityPick(input("1"));
  page.onBuyNow();
  page.onQuantityPick(input(0));
  assert.equal(page.data.review.total, "17,600");
  assert.equal(page.data.selected.quantity, 2);
  page.onCloseReview();
  page.onQuantityPick(input(0));
  assert.equal(page.data.selected.cost, "8,800");
  page.onCloseItem();
  page.onQuantityPick(input(5));
  assert.equal(page.data.selected, null);
  assert.deepEqual(requests.map(r => r.method), ["GET"]);
});

test("an interrupted exchange retains the exact variant and quantity across reopens", async () => {
  const session = harness();
  const catalog = { ...vouchers, items: [picture] };
  await session.open(catalog);
  session.page.onItemTap(eventFor(picture.id));
  session.page.onVariantTap(variant("大幅"));
  session.page.onQuantityStep(step(1));
  session.page.onBuyNow();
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
  page.onBuyNow();
  const retry = page.onRedeem();
  assert.deepEqual({ ...requests[1].data }, { ...payload });
  page.onUnload();
  requests[1].fail();
  await retry;
});

const mall = { ...listing, cartLimit: 20, points: 7200, items: [picture, product] };
const event = dataset => ({ currentTarget: { dataset } });
const edit = (page, action, index = 0) => page.onEditCart(event({ action, index }));
const tick = () => new Promise(resolve => setImmediate(resolve));
const postCount = h => h.requests.filter(request => request.method === "POST").length;

test("cart supports mixed products and variants, explicit review, and one scoped checkout", async () => {
  const h = harness();
  await h.open(mall);
  const { page, reply, requests } = h;
  page.onQuickAdd(eventFor(picture.id));
  assert.equal(page.data.selected.variantName, "小幅");
  page.onAddCart();
  assert.equal(page.data.selected, null);
  page.onItemTap(eventFor(picture.id));
  page.onVariantTap(variant("大幅"));
  page.onQuantityStep(step(1));
  page.onAddCart();
  page.onQuickAdd(eventFor(product.id));
  page.onQuickAdd(eventFor(product.id));
  page.onQuickAdd(eventFor(product.id));
  assert.match(h.alerts.at(-1), /最多可加 2/);
  assert.equal(page.data.cart.count, 5);
  assert.equal(page.data.cart.rows.length, 3);
  assert.equal(page.data.cart.total, "4,760");
  assert.equal(postCount(h), 0);
  page.onTabTap(event({ tab: "cart" }));
  edit(page, "minus", 2);
  assert.equal(page.data.cart.quantity, 4);
  edit(page, "all");
  assert.equal(page.data.cart.quantity, 0);
  page.onCartCheckout();
  assert.equal(page.data.review, null);
  edit(page, "all");
  edit(page, "check", 0);
  page.onCartCheckout();
  assert.equal(page.data.review.quantity, 3);
  assert.equal(page.data.review.total, "3,780");
  assert.equal(page.data.review.after, "3,420");
  page.onCloseReview();
  await page.onRedeem();
  assert.equal(postCount(h), 0);
  page.onCartCheckout();
  edit(page, "remove", 2);
  page.onTabTap(event({ tab: "records" }));
  assert.equal(page.data.tab, "cart");
  const done = page.onRedeem();
  await page.onRedeem();
  assert.equal(postCount(h), 1);
  const body = structuredClone(requests.at(-1).data);
  assert.match(body.mutationId, /^[a-z0-9-]{24,64}$/);
  assert.deepEqual(body, { mutationId: body.mutationId, memberNo: mall.memberNo, bindingKey: mall.bindingKey,
    lines: [
      { itemId: picture.id, quantity: 2, variantName: "大幅", revision: picture.revision },
      { itemId: product.id, quantity: 1, revision: product.revision }
    ] });
  const redemptions = [
    { ...exchanged, itemId: picture.id, itemName: "摄影画 · 大幅 × 2", quantity: 2, variantName: "大幅", points: 3600 },
    { ...exchanged, id: id(9), quantity: 1 }
  ];
  reply({ redemptions, points: 3420 });
  await tick();
  reply({ ...mall, points: 3420, redemptions, items: [{ ...picture, revision: 8 }, product] });
  await done;
  assert.equal(page.data.points, "3,420");
  assert.equal(page.data.tab, "records");
  assert.equal(page.data.records.length, 2);
  assert.equal(page.data.cart.count, 1);
  assert.equal(page.data.cart.rows[0].variantName, "小幅");
  assert.equal(page.data.cart.quantity, 0);
  page.onStatus(event({ status: "fulfilled" }));
  assert.equal(page.data.records.length, 0);
  page.onStatus(event({ status: "pending" }));
  assert.equal(page.data.records.length, 2);
});

test("the cart persists references only, clears stale selections, isolates bindings and clears removed SKUs", async () => {
  const h = harness();
  await h.open(mall);
  const { page, storage } = h;
  page.onQuickAdd(eventFor(product.id));
  page.onQuickAdd(eventFor(picture.id));
  page.onAddCart();
  const key = page.context.cartKey;
  assert.deepEqual(storage.get(key).rows, [
    { itemId: product.id, quantity: 1, checked: true, revision: product.revision },
    { itemId: picture.id, quantity: 1, checked: true, revision: picture.revision, variantName: "小幅" }
  ]);
  page.onHide();
  assert.equal(page.data.cart, null);
  await h.open({ ...mall, bindingKey: "b".repeat(64) });
  assert.equal(page.data.cart.count, 0);
  await h.open({ ...mall, items: [voucher, { ...product, revision: 9, points: 400 }] });
  assert.equal(page.data.items.length, 2);
  assert.equal(page.data.cart.quantity, 0);
  assert.equal(page.data.cart.rows[0].changed, true);
  assert.equal(page.data.cart.rows[0].unitCost, "400");
  assert.equal(page.data.cart.rows[1].reason, "已下架");
  edit(page, "all");
  assert.equal(page.data.cart.total, "400");
  edit(page, "remove", 1);
  edit(page, "remove", 0);
  assert.equal(storage.has(key), false);
  assert.equal(postCount(h), 0);
});

test("stale stock, insufficient points and a combined total over the cap cannot reach confirmation", async () => {
  const h = harness();
  const { page } = h;
  await h.open({ ...mall, points: 10, cartLimit: 1 });
  page.onQuickAdd(eventFor(product.id));
  page.onQuickAdd(eventFor(picture.id));
  page.onAddCart();
  assert.match(h.alerts.at(-1), /已满/);
  page.onCloseItem();
  assert.equal(page.data.cart.blocked, "还差 170 积分");
  page.onCartCheckout();
  assert.equal(page.data.review, null);
  edit(page, "plus");
  await h.open({ ...mall, items: [{ ...product, stock: 1, revision: 8 }] });
  assert.match(page.data.cart.rows[0].reason, /最多可兑 1/);
  assert.equal(page.data.cart.quantity, 0);
  edit(page, "minus");
  edit(page, "check");
  assert.equal(page.data.cart.quantity, 1);
  await h.open({ ...mall, points: 2000000, items: [{ ...product, revision: 9, points: 999999 }, picture] });
  page.onQuickAdd(eventFor(picture.id));
  page.onAddCart();
  edit(page, "all");
  page.onCartCheckout();
  assert.match(page.data.cart.blocked, /100 万积分/);
  assert.equal(page.data.review, null);
  assert.equal(postCount(h), 0);
});

test("a lost response restores the exact cart intent and reconciles it once, including after leaving the app", async () => {
  const h = harness();
  await h.open(mall);
  h.page.onQuickAdd(eventFor(product.id));
  h.page.onCartCheckout();
  const first = h.page.onRedeem();
  const original = structuredClone(h.requests.at(-1).data);
  h.page.onUnload();
  h.requests.at(-1).fail();
  await first;
  const second = harness(pageSource, h.storage);
  await second.open(mall);
  const { page, requests } = second;
  assert.equal(page.data.cart.retry, true);
  edit(page, "remove");
  assert.equal(page.data.cart.count, 1);
  page.onItemTap(eventFor(product.id));
  page.onBuyNow();
  assert.equal(page.data.review, null);
  page.onViewCart();
  assert.equal(postCount(second), 0);
  page.onCartCheckout();
  const again = page.onRedeem();
  assert.deepEqual(structuredClone(requests.at(-1).data), original);
  second.reply({ redemptions: [] });
  await tick();
  second.reply({ ...mall, redemptions: [{ ...exchanged, quantity: 1, mutationId: original.mutationId + ":0" }] });
  await again;
  assert.equal(page.data.cart.retry, false);
  assert.equal(page.data.cart.count, 0);
  assert.equal(page.data.tab, "records");
  assert.equal(postCount(second), 1);
  assert.match(page.data.notice, /上次/);
});

test("definitive conflicts keep products and re-check revisions, session swaps never submit the old cart", async () => {
  const h = harness();
  await h.open(mall);
  const { page, reply } = h;
  page.onQuickAdd(eventFor(product.id));
  page.onCartCheckout();
  const rejected = page.onRedeem();
  reply({ error: "库存已变化" }, 409);
  await tick();
  reply({ ...mall, items: [{ ...product, revision: 8, stock: 1 }] });
  await rejected;
  assert.match(page.data.notice, /更新|库存/);
  assert.equal(page.data.cart.retry, false);
  assert.equal(page.data.cart.count, 1);
  assert.equal(page.data.cart.quantity, 0);
  edit(page, "check");
  page.onCartCheckout();
  h.login("B");
  const changed = page.onRedeem();
  await tick();
  assert.equal(postCount(h), 1);
  reply({ ...mall, bindingKey: "b".repeat(64) });
  await changed;
  assert.equal(page.data.cart.count, 0);
  assert.match(page.data.notice, /账号已变更/);
});

test("no cart requests on failed local writes, changed checkout rows, corrupt storage, or an older server", async () => {
  const h = harness();
  await h.open(listing);
  const { page, storage, wx } = h;
  assert.equal(page.data.cart, null);
  page.onCartCheckout();
  assert.equal(page.data.review, null);
  page.onItemTap(eventFor(product.id));
  await page.onRedeem();
  assert.equal(postCount(h), 0);
  page.onBuyNow();
  assert.equal(page.data.review.total, "180");
  await h.open(mall);
  const key = page.context.cartKey;
  page.onQuickAdd(eventFor(product.id));
  page.onCartCheckout();
  storage.get(key).rows[0].quantity = 2;
  const out = page.onRedeem();
  h.reply(mall);
  await out;
  assert.equal(page.data.cart.quantity, 2);
  assert.equal(postCount(h), 0);
  page.onCartCheckout();
  wx.setStorageSync = () => { throw Error("storage full"); };
  const failure = page.onRedeem();
  h.reply(mall);
  await failure;
  assert.equal(postCount(h), 0);
  storage.set(key, { rows: [{ itemId: product.id, revision: 1, quantity: -10 }], pending: null });
  await h.open({ ...mall, redemptions: [exchanged] });
  assert.match(page.data.cartError, /读取异常/);
  assert.equal(page.data.cart, null);
  assert.equal(page.data.records.length, 1);
  page.onItemTap(eventFor(product.id));
  page.onBuyNow();
  assert.equal(page.data.review, null);
  assert.equal(postCount(h), 0);
});

test("in-stock prices determine sort order, search remains active and image fallback is shared by all views", async () => {
  const h = harness();
  const { page } = h;
  await h.open(mall);
  page.onSort();
  assert.equal(page.data.items[0].id, product.id);
  page.onSort();
  assert.equal(page.data.items[0].id, picture.id);
  page.onSearch(input("手册"));
  page.onDefaultSort();
  assert.equal(page.data.items.length, 1);
  page.onQuickAdd(eventFor(product.id));
  page.onCartCheckout();
  page.onImageError(eventFor(product.id));
  assert.equal(page.data.cart.rows[0].image, "");
  assert.equal(page.data.review.rows[0].image, "");
  page.onCloseReview();
  page.onResetFilters();
  assert.equal(page.data.items[1].image, "");
  assert.equal(postCount(h), 0);
});

test("an interrupted order with a now-insufficient balance never blocks future cart edits", async () => {
  const h = harness();
  await h.open(mall);
  h.page.onQuickAdd(eventFor(product.id));
  h.page.onCartCheckout();
  const first = h.page.onRedeem();
  h.page.onUnload();
  h.requests.at(-1).fail();
  await first;
  const next = harness(pageSource, h.storage);
  await next.open({ ...mall, points: 0 });
  assert.equal(next.page.data.cart.retry, false);
  assert.equal(next.page.data.cart.quantity, 0);
  assert.match(next.page.data.notice, /核对/);
  edit(next.page, "remove");
  assert.equal(next.page.data.cart.count, 0);
  assert.equal(postCount(next), 0);
});

test("product gallery keeps cover first, loads only local shop image paths, skips failures and preserves copy", async () => {
  const { open, page, requests } = harness();
  const two = product.imageUrl.replace(id(5), id(6)), three = two.replace(id(6), id(7));
  const galleryUrls = [two, "https://outside.invalid/", "/assets/vouchers-v1/10.jpg", three, two, product.imageUrl];
  await open({ ...listing, items: [{ ...product, galleryUrls, description: "精装\n随单寄送" }] });
  assert.equal(requests[0].header["X-Fishroom-Shop"], "catalog-v3");
  page.onItemTap(eventFor(product.id));
  const { selected } = page.data;
  assert.deepEqual([...selected.photos], [product.imageUrl, two, three].map(path => base + path));
  assert.equal(selected.description, "精装\n随单寄送");
  page.onPhotoChange({ ...eventFor(product.id), detail: { source: "touch", current: 2 } });
  assert.equal(selected.photoIndex, 2);
  page.onImageError({ currentTarget: { dataset: { id: product.id, src: base + two } } });
  assert.deepEqual([...selected.photos], [base + product.imageUrl, base + three]);
  assert.equal(selected.photoIndex, 1);
  assert.equal(selected.image, base + product.imageUrl);
  await open({ ...listing, items: [{ ...product, imageUrl: "", galleryUrls: [two] }] });
  assert.equal(page.data.items[0].image, base + two);
});

test("a direct shop voucher buy needs a face and explicit confirmation, with no jump or wallet-only spend", async () => {
  const h = harness(), { page } = h;
  const art = [...voucher.voucherAmounts].reverse().map(amount => "/assets/vouchers-v1/" + amount + ".jpg");
  const paper = { ...voucher, imageUrl: art[0], galleryUrls: art.slice(1) };
  const data = { ...vouchers, cartLimit: 20, items: [paper, picture] };
  await h.open(data);
  assert.equal(page.data.items[0].fromPrice, true);
  page.onQuickAdd(eventFor(voucher.id));
  assert.deepEqual([...page.data.selected.photos], art.map(s => base + s));
  page.onBuyNow(); page.onAddCart();
  assert.equal(page.data.cart.count, 0);
  assert.equal(page.data.review, null);
  page.onFaceTap(face(1000));
  assert.match(page.data.selected.blocked, /还差/);
  page.onBuyNow();
  assert.equal(page.data.review, null);
  page.onFaceTap(face(88));
  page.onFaceTap(face(12));
  assert.equal(page.data.selected.photoIndex, 4);
  assert.equal(page.data.selected.cost, "8,800");
  assert.equal(page.data.selected.after, "3,950");
  page.onPhotoChange({ ...eventFor(voucher.id), detail: { source: "touch", current: 5 } });
  assert.equal(page.data.selected.voucherAmount, 50);
  page.onQuantityStep(step(1));
  assert.equal(page.data.selected.cost, "10,000");
  page.onBuyNow();
  assert.equal(page.data.review.delivery, "digital");
  assert.equal(page.data.review.rows[0].image, banknote(50));
  assert.equal(page.data.review.quantity, 2);
  page.onFaceTap(face(10));
  page.onPhotoChange({ ...eventFor(voucher.id), detail: { source: "touch", current: 1 } });
  assert.equal(page.data.selected.voucherAmount, 50);
  assert.equal(page.data.review.after, "2,750");
  assert.equal(h.navigated.length, 0);
  assert.equal(postCount(h), 0);
  const submitted = page.onRedeem();
  await page.onRedeem();
  const request = h.requests.at(-1);
  assert.equal(postCount(h), 1);
  assert.equal(request.url, base + "/api/mini/points-shop/redeem");
  assert.equal(request.header["X-Fishroom-Shop"], "catalog-v3");
  assert.deepEqual(structuredClone(request.data.lines), [{ itemId: voucher.id, revision: 7, quantity: 2, voucherAmount: 50 }]);
  const redemptions = [1, 2].map((n, index) => ({ ...issued, id: id(n), quantity: 1, voucherAmount: 50,
    points: 5000, itemName: "代金券 · 50 元", mutationId: request.data.mutationId + ":" + index }));
  h.reply({ redemptions, points: 2750 });
  await tick();
  h.reply({ ...data, redemptions, points: 2750 });
  await submitted;
  assert.equal(page.data.tab, "records");
  assert.equal(page.data.records.length, 2);
  assert.equal(page.data.records[0].label, "已发至券包");
  assert.match(page.data.notice, /我的券包/);
  assert.equal(h.storage.size, 1);
  page.onViewWallet(); page.onViewWallet();
  assert.deepEqual(h.navigated, ["/pages/vouchers/index?from=shop"]);
});

test("mixed cart keeps face and physical variant distinct, checks shared stock and requires every individual receipt", async () => {
  const h = harness(), { page } = h;
  const data = { ...mall, items: [{ ...voucher, imageUrl: "" }, picture], points: 19000 };
  await h.open(data);
  for (const n of [10, 88, 10]) {
    page.onQuickAdd(eventFor(voucher.id));
    page.onFaceTap(face(n));
    page.onAddCart();
  }
  page.onQuickAdd(eventFor(picture.id));
  page.onAddCart();
  assert.deepEqual(h.storage.get(page.context.cartKey).rows, [
    { itemId: voucher.id, revision: 7, voucherAmount: 10, quantity: 2, checked: true },
    { itemId: voucher.id, revision: 7, voucherAmount: 88, quantity: 1, checked: true },
    { itemId: picture.id, revision: 7, variantName: "小幅", quantity: 1, checked: true }
  ]);
  page.onCartCheckout();
  assert.equal(page.data.review, null);
  assert.match(page.data.cart.blocked, /合计最多可兑 2 张/);
  edit(page, "minus");
  page.onCartCheckout();
  assert.equal(page.data.review.delivery, "mixed");
  assert.equal(page.data.review.total, "10,600");
  assert.equal(page.data.review.rows[0].image, banknote(10));
  assert.equal(page.data.review.rows[1].image, banknote(88));
  assert.equal(postCount(h), 0);
  const submission = page.onRedeem();
  const request = structuredClone(h.requests.at(-1).data);
  assert.deepEqual(request.lines, [
    { itemId: voucher.id, revision: 7, voucherAmount: 10, quantity: 1 },
    { itemId: voucher.id, revision: 7, voucherAmount: 88, quantity: 1 },
    { itemId: picture.id, revision: 7, variantName: "小幅", quantity: 1 }
  ]);
  const redemptions = [
    { ...issued, id: id(4), voucherAmount: 10, points: 1000, quantity: 1 },
    { ...issued, id: id(5), quantity: 1 },
    { ...exchanged, itemId: picture.id, variantName: "小幅", quantity: 1, points: 800 }
  ];
  h.reply({ redemptions: [redemptions[0], redemptions[0], redemptions[2]] });
  await tick(); h.reply(data); await submission;
  assert.equal(page.data.cart.retry, true);
  page.onCartCheckout();
  const retry = page.onRedeem();
  assert.deepEqual(structuredClone(h.requests.at(-1).data), request);
  h.reply({ redemptions, points: 8400 });
  await tick();
  h.reply({ ...data, points: 8400, redemptions: redemptions.map((r, i) => ({ ...r, mutationId: request.mutationId + ":" + i })) });
  await retry;
  assert.equal(page.data.records.length, 3);
  assert.equal(page.data.cart.count, 0);
  assert.match(page.data.notice, /代金券已到账/);
});

test("a legacy deep link can still open its original wallet confirmation", async () => {
  const options = { from: "shop", itemId: voucher.id, revision: "7", amount: "88" };
  for (const [patch, warning] of [[{}, null], [{ items: [] }, /已更新/], [{ points: 8 }, /还差/],
    [{ items: [{ ...voucher, revision: 8 }] }, /已更新/], [{ items: [{ ...voucher, stock: 0 }] }, /已兑完/]]) {
    const next = harness(walletSource);
    next.page.onLoad(options);
    await next.open({ ...vouchers, ...patch });
    assert.equal(next.page.data.tab, "offers");
    assert.equal(next.page.data.fromShop, true);
    if (warning) {
      assert.match(next.page.data.notice, warning);
      assert.equal(next.page.data.selected, null);
    } else {
      assert.equal(next.page.data.selected.voucherAmount, 88);
      assert.equal(next.page.data.selected.cost, "8,800");
    }
    assert.deepEqual(next.requests.map(r => r.method), ["GET"]);
  }
});

test("tab switching and returning from the wallet keep search mounted but clears the previous member and refreshes merchandise", async () => {
  const wxml = await read("pages/points-shop/index.wxml");
  const filters = wxml.indexOf('hidden="{{loading || !!error || !hasFilters}}" class="shop-filters"');
  const inputAt = wxml.indexOf('class="search-input"', filters);
  assert.match(wxml.slice(0, inputAt), /<view hidden="{{tab !== 'items'}}">/);
  assert.doesNotMatch(wxml.slice(0, inputAt), /wx:if="{{tab === 'items'}}"/);
  assert.doesNotMatch(wxml, /去券包确认兑换|onOpenWallet|face-link/);
  assert.ok(filters > 0 && inputAt > filters && inputAt < wxml.indexOf('wx:if="{{loading}}"'));
  const { page, open, reply, requests } = harness();
  await open({ ...vouchers, items: [voucher, picture], cartLimit: 20 });
  page.onSearch({ detail: { value: voucher.name } });
  for (const tab of ["cart", "records", "items"]) page.onTabTap(event({ tab }));
  assert.equal(page.data.query, voucher.name);
  page.onViewWallet();
  page.onHide();
  for (const key of ["selected", "cart", "points"]) assert.equal(page.data[key], null);
  assert.equal(page.data.query, "");
  assert.equal(page.data.loading, true);
  assert.equal(page.data.items.length, 0);
  assert.equal(page.data.records.length, 0);
  const refresh = page.onShow();
  assert.equal(page.data.loading, true);
  reply({ ...vouchers, points: 10, items: [{ ...voucher, stock: 0 }], bindingKey: "b".repeat(64) });
  await refresh;
  assert.equal(page.data.loading, false);
  assert.equal(page.data.points, "10");
  assert.equal(page.data.hasFilters, false);
  assert.equal(page.data.items[0].stock, 0);
  assert.deepEqual(requests.map(request => request.method), ["GET", "GET"]);
});

test("wallet uses one native back arrow on normal stacks and keeps route-specific fallback on direct entry", async () => {
  assert.notEqual(JSON.parse(await read("pages/vouchers/index.json")).navigationStyle, "custom");
  assert.match(await read("pages/vouchers/index.wxml"), /wx:if="{{!nativeBack}}" class="page-back-row"/);
  for (const [from, parent, expected] of [
    ["shop", "pages/points-shop/index", true], ["shop", "pages/account/index", false],
    [undefined, "pages/account/index", true], ["shop", "", false], [undefined, "", false]
  ]) {
    const h = harness(walletSource);
    h.account.getCurrentPages = () => [...(parent ? [{ route: parent }] : []), { route: "pages/vouchers/index" }];
    h.page.onLoad({ from });
    await h.open(vouchers);
    assert.equal(h.page.data.nativeBack, expected);
    assert.equal(h.page.data.fromShop, from === "shop");
    assert.equal(h.page.data.selected, null);
  }
});

test("a lost direct coupon response keeps the exact intent, separate from the one-coupon wallet", async () => {
  const h = harness(), { page } = h;
  const data = { ...vouchers, cartLimit: 20 };
  await h.open(data);
  page.onItemTap(eventFor(voucher.id));
  page.onFaceTap(face(10));
  page.onQuantityStep(step(1));
  page.onBuyNow();
  const send = page.onRedeem();
  const order = structuredClone(h.requests.at(-1).data);
  page.onHide(); h.requests.at(-1).fail(); await send;
  const wallet = harness(walletSource, h.storage);
  await wallet.open(vouchers);
  assert.equal(wallet.page.data.offers.some(o => o.retry), false);
  await h.open(data);
  page.onItemTap(eventFor(voucher.id));
  assert.equal(page.data.selected.retry, true);
  page.onFaceTap(face(1000));
  page.onQuantityPick(input(0));
  page.onQuantityStep(step(-1));
  page.onBuyNow();
  const retry = page.onRedeem();
  assert.deepEqual(structuredClone(h.requests.at(-1).data), order);
  h.requests.at(-1).fail(); await tick();
  h.reply({ ...data, redemptions: [
    { ...issued, mutationId: order.mutationId + ":0", quantity: 1, voucherAmount: 10, points: 1000 }
  ] });
  await retry;
  assert.equal(page.data.tab, "records");
  assert.equal(h.storage.size, 1);
  assert.match(page.data.notice, /已查到/);
});

test("zero stock stays visible, can be inspected, and cannot be bought or added", async () => {
  const h = harness(), { page } = h;
  const calendar = { ...product, name: "2027 海水鱼纪念钞台历", stock: 0, points: 2000, description: "含底座" };
  await h.open({ ...mall, items: [voucher, calendar] });
  page.onSearch(input("台历"));
  assert.equal(page.data.items.length, 1);
  page.onQuickAdd(eventFor(calendar.id)); page.onItemTap(eventFor(calendar.id));
  assert.equal(page.data.selected.unitCost, "2,000");
  assert.equal(page.data.selected.blocked, "暂无库存");
  page.onBuyNow(); page.onAddCart(); await page.onRedeem();
  assert.equal(page.data.cart.count, 0);
  assert.equal(page.data.review, null);
  page.onCloseItem(); page.onStockFilter();
  assert.equal(page.data.items.length, 0);
  assert.equal(postCount(h), 0);
});

test("unrecognized or duplicate voucher merchandise fails closed, a single price can be selected directly", async () => {
  const { open, page } = harness();
  for (const items of [[voucher, { ...voucher, id: id(9) }], [{ ...voucher, voucherAmounts: [10, 10] }],
    [{ ...voucher, voucherAmounts: [10, 12] }], [{ ...voucher, points: 1 }], [{ ...voucher, variants: [] }]]) {
    await open({ ...vouchers, items });
    assert.ok(page.data.error);
  }
  await open({ ...vouchers, items: [{ ...voucher, voucherAmounts: [88], points: 8800 }] });
  page.onItemTap(eventFor(voucher.id));
  assert.equal(page.data.selected.voucherAmount, 88);
  assert.equal(page.data.selected.fromPrice, false);
});
