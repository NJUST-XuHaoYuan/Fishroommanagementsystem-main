import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const root = new URL("../wechat-miniprogram/", import.meta.url);
const settle = () => new Promise(resolve => setImmediate(resolve));
const fallback = "marineforest2024";
const session = id => ({ customer: { id }, token: "mfs_" + id.repeat(43), expiresAt: Date.now() + 60000 });

// Load the actual page, auth, clipboard and catalog code together. Only the
// WeChat host and HTTP responses are simulated, with controllable response order.
function harness() {
  const modules = new Map(), requests = [], pending = [], copied = [], toasts = [];
  const app = { globalData: { apiBaseUrl: "https://example.test" } };
  const authKey = "marineforest.customer.v1:" + app.globalData.apiBaseUrl;
  const storage = new Map();
  const wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    login: ({ success }) => success({ code: "wechat-code" }),
    showToast({ title }) { toasts.push(title); }, stopPullDownRefresh() {},
    setClipboardData({ data, success, complete }) { copied.push(data); success(); complete(); },
    request(opts) {
      const path = new URL(opts.url).pathname;
      requests.push(path);
      if (path === "/api/mini/service-contact") { pending.push(opts); return; }
      const body = {
        "/api/public/catalog": { catalog: { stock: [] } },
        "/api/mini/config": { loginEnabled: true, privacyVersion: "2026-09-09" },
        "/api/mini/login": session("a"),
        "/api/mini/session": { customer: storage.get(authKey)?.customer },
        "/api/mini/membership": { membership: { status: "active", memberNo: "MF10000123", points: 9, entries: [] } },
        "/api/mini/profile": { profile: { name: "小鱼", wechat: "my_id", phone: "", address: "", revision: "v1" } }
      }[path];
      assert.ok(body, path);
      opts.success({ statusCode: 200, data: { ok: true, ...body } });
    }
  };
  function load(url) {
    if (modules.has(url.href)) return modules.get(url.href);
    const module = {};
    vm.runInNewContext(readFileSync(url, "utf8"), {
      module, require: id => load(new URL(id + ".js", url)), wx, getApp: () => app,
      setInterval: () => 1, clearInterval() {},
      Page(page) {
        page.setData = patch => Object.assign(page.data, patch);
        module.exports = page;
      }
    }, { filename: url.pathname });
    modules.set(url.href, module.exports);
    return module.exports;
  }
  return {
    app, requests, pending, copied, storage, toasts,
    page: name => load(new URL("pages/" + name + "/index.js", root)),
    signIn: id => storage.set(authKey, session(id)),
    user: () => storage.get(authKey)?.customer.id,
    respond: (index, serviceWechatId, statusCode = 200, serviceName) =>
      pending[index].success({ statusCode, data: { ok: statusCode === 200, serviceWechatId, serviceName } })
  };
}

test("login shows the service name on account, home and privacy, copying only the WeChat ID and sharing neither", async () => {
  const h = harness();
  const home = h.page("catalog"), account = h.page("account"), privacy = h.page("privacy");
  home.onShow();
  assert.deepEqual(h.requests, []);
  assert.equal(home.data.serviceName, "");
  home.onCopyServiceWechat();
  assert.deepEqual(h.copied, [fallback]);
  home.onHide();
  await account.refreshAccount();
  account.onConsentChange({ detail: { value: ["privacy"] } });
  await account.onLoginTap();
  assert.equal(account.data.membership.points, 9);
  assert.ok(!h.requests.includes("/api/mini/profile"), "the member overview must not prefetch the customer's contact details");
  assert.equal(account.data.profile, undefined);
  assert.equal(account.data.serviceWechatId, "");
  account.onCopyServiceAccount();
  assert.deepEqual(h.copied, [fallback], "never copy a stale or temporary number");
  const id = "wx.sales_A-1", name = "小蓝";
  h.respond(0, id, 200, "  " + name + "  ");
  await settle();
  assert.equal(account.data.personalService, true);
  assert.equal(account.data.serviceName, name);
  account.onCopyServiceAccount();
  account.onHide();
  assert.equal(account.data.serviceName, "");
  home.onShow();
  h.respond(1, id, 200, name);
  await settle();
  home.onCopyServiceWechat();
  assert.equal(home.data.serviceWechatId, id);
  assert.equal(home.data.serviceName, name);
  const persistedOrShared = JSON.stringify([h.app, home.onShareAppMessage(), ...h.storage]);
  assert.ok(!persistedOrShared.includes(id));
  assert.ok(!persistedOrShared.includes(name));
  home.onHide();
  privacy.onShow();
  h.respond(2, id, 200, name);
  await settle();
  assert.equal(privacy.data.serviceName, name);
  privacy.onCopyServiceWechat();
  assert.deepEqual(h.copied, [fallback, id, id, id]);
  assert.equal(h.requests.filter(p => p.endsWith("/membership")).length, 1);
  for (const request of h.pending) {
    assert.equal(request.url, "https://example.test/api/mini/service-contact");
    assert.equal(request.method, "GET");
    assert.equal(request.data, undefined);
    assert.equal(request.header.Authorization, "Bearer " + session("a").token);
  }
});

test("a contact lookup never blocks the catalog and a new owner wins over a late refresh", async () => {
  const h = harness(), home = h.page("catalog");
  h.signIn("a");
  home.onLoad();
  home.onShow();
  await settle();
  assert.equal(home.data.loading, false);
  assert.equal(home.data.error, "");
  home.onPullDownRefresh();
  const longId = "a".repeat(64);
  const longName = "海洋森林".repeat(5);
  h.respond(1, longId, 200, longName);
  h.respond(0, "previous", 200, "原客服");
  await settle();
  assert.equal(home.data.serviceName, longName);
  home.onCopyServiceWechat();
  assert.deepEqual(h.copied, [longId]);
  assert.equal(h.toasts.at(-1), "已复制专属客服微信号");
  home.onHide();
  assert.equal(home.data.serviceWechatId, "");
  assert.equal(home.data.serviceName, "");
  home.onShow();
  h.respond(2, "new_owner");
  await settle();
  assert.equal(home.data.serviceWechatId, "new_owner");
  assert.equal(home.data.serviceName, "");
  assert.ok(!h.requests.some(p => p.endsWith("/membership") || p.endsWith("/profile")));
});

test("old responses and invalid names retain the dedicated WeChat ID without using a login or unrelated field", async () => {
  const h = harness(), home = h.page("catalog");
  h.signIn("a");
  for (const name of [undefined, null, "  ", {}, "甲\n乙", "甲\n", "甲\u2028乙", "甲\u200b乙", "\ud800"]) {
    home.onShow();
    const data = { ok: true, serviceWechatId: "wx_staff", name: "其他字段", username: "staff_login" };
    if (name !== undefined) data.serviceName = name;
    h.pending.at(-1).success({ statusCode: 200, data });
    await settle();
    assert.equal(home.data.personalService, true);
    assert.equal(home.data.serviceWechatId, "wx_staff");
    assert.equal(home.data.serviceName, "");
  }
});

test("an assigned owner without a usable WeChat ID keeps their name and only the public number is copied", async () => {
  const h = harness();
  h.signIn("a");
  for (const [route, id] of [["catalog", ""], ["privacy", "invalid value"], ["account", null]]) {
    const page = h.page(route);
    page.onShow();
    await settle();
    h.respond(h.pending.length - 1, id, 200, "小蓝");
    await settle();
    assert.equal(page.data.serviceName, "小蓝");
    assert.equal(page.data.personalService, false);
    assert.equal(page.data.serviceWechatId, fallback);
    if (route === "account") page.onCopyServiceAccount();
    else page.onCopyServiceWechat();
    page.onHide();
  }
  assert.deepEqual(h.copied, [fallback, fallback, fallback]);
  assert.equal(h.toasts.at(-1), "已复制公共微信号");
});

test("a missing owner, invalid contact, failed request and expired session all fall back to the public number", async () => {
  const h = harness(), privacy = h.page("privacy");
  h.signIn("a");
  for (const id of ["", null, ".._", "a".repeat(65), "invalid value", {}, "network", "server", "expired"]) {
    privacy.onShow();
    const index = h.pending.length - 1;
    if (id === "network") h.pending[index].fail();
    else h.respond(index, id, id === "server" ? 503 : id === "expired" ? 401 : 200);
    await settle();
    assert.equal(privacy.data.personalService, false);
    assert.equal(privacy.data.serviceWechatId, fallback);
    assert.equal(privacy.data.serviceName, "");
    assert.equal(h.user(), id === "expired" ? undefined : "a");
  }
});

test("a session check finishing after the account page hides cannot reload staff details", async () => {
  const h = harness(), page = h.page("account");
  h.signIn("a");
  page.onShow();
  page.onHide();
  await settle();
  assert.equal(h.pending.length, 0);
  assert.equal(page.data.serviceName, "");
  assert.equal(page.data.serviceWechatId, "");
  h.signIn("b");
  page.onShow();
  await settle();
  h.respond(0, "wx_new", 200, "新客服");
  await settle();
  assert.equal(page.data.serviceName, "新客服");
  assert.equal(page.data.serviceWechatId, "wx_new");
});

test("a late contact or unauthorized response never crosses between accounts, hidden or disposed pages", async () => {
  const h = harness(), page = h.page("privacy");
  h.signIn("a");
  page.onShow();
  h.signIn("b");
  h.respond(0, "old_account", 200, "旧客服");
  await settle();
  assert.equal(page.data.serviceWechatId, fallback);
  assert.equal(page.data.serviceName, "");
  page.onShow();
  page.onHide();
  h.signIn("c");
  page.onShow();
  h.respond(2, "new_account", 200, "新客服");
  h.respond(1, "", 401);
  await settle();
  assert.equal(h.user(), "c");
  assert.equal(page.data.serviceWechatId, "new_account");
  assert.equal(page.data.serviceName, "新客服");
  page.onShow();
  assert.equal(page.data.serviceName, "");
  page.onUnload();
  h.respond(3, "disposed", 200, "不应显示");
  await settle();
  assert.equal(page.data.serviceWechatId, "");
  assert.equal(page.data.serviceName, "");
});

test("the profile copies the validated membership number and only the current service contact", async () => {
  const h = harness();
  h.signIn("a");
  const profile = h.page("profile");
  await profile.onShow();
  profile.onCopyMemberNo();
  profile.onCopyServiceAccount();
  assert.deepEqual(h.copied, ["MF10000123"]);
  h.respond(0, "wx_current", 200, "小蓝");
  await settle();
  assert.equal(profile.data.serviceName, "小蓝");
  profile.onCopyServiceAccount();
  assert.deepEqual(h.copied, ["MF10000123", "wx_current"]);
  profile.onHide();
  profile.onCopyServiceAccount();
  profile.onCopyMemberNo();
  assert.equal(h.copied.length, 2);
  assert.equal(profile.data.serviceWechatId, "");
  await profile.onShow();
  profile.onUnload();
  h.respond(1, "wx_previous", 200, "旧客服");
  await settle();
  assert.equal(profile.data.serviceWechatId, "");
});

test("all contact pages bind the displayed and copied value, including active members", () => {
  for (const name of ["catalog", "account", "privacy", "profile"]) {
    const template = readFileSync(new URL("pages/" + name + "/index.wxml", root), "utf8");
    assert.ok(!template.includes(fallback));
    assert.match(template, /专属客服微信/);
    if (name === "catalog") {
      assert.match(template, /wx:if="{{serviceName && personalService}}"[^>]*aria-label="专属客服{{serviceName}}">{{serviceName}}/);
      assert.match(template, /wx:elif="{{serviceName}}"[\s\S]*?{{serviceName}}<\/text> · 微信未设置[\s\S]*?>公共微信<\/text>/);
    } else {
      assert.match(template, /wx:if="\{\{serviceName\}\}"[^>]*>专属客服<text[^>]*>\{\{serviceName\}\}/);
      assert.match(template, /\{\{personalService \? '微信号' : '公共微信'\}\}/);
      assert.match(template, /\{\{serviceName\}\}<\/text><text wx:if="\{\{!personalService\}\}"> · 微信未设置<\/text>/);
    }
    assert.match(template, /aria-label="复制\{\{personalService \? '专属客服' : '公共'\}\}微信号 \{\{serviceWechatId\}\}"/);
    assert.match(template, /user-select="\{\{true\}\}">\{\{serviceWechatId\}\}/);
    assert.match(template, /bindtap="onCopyService(Wechat|Account)"/);
    if (name === "account") {
      const guard = template.match(/<view wx:if="\{\{(.+?)\}\}" class="account-row service-account">/)[1];
      assert.equal(Boolean(vm.runInNewContext(guard, { serviceWechatId: "sales_1", customer: { id: "self" },
        showCustomerTools: false, membership: { status: "active" } })), true);
    }
  }
});
