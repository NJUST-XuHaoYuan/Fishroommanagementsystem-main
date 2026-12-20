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
  const modules = new Map(), requests = [], pending = [], copied = [];
  const app = { globalData: { apiBaseUrl: "https://example.test" } };
  const authKey = "marineforest.customer.v1:" + app.globalData.apiBaseUrl;
  const storage = new Map();
  const wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    login: ({ success }) => success({ code: "wechat-code" }),
    showToast() {}, stopPullDownRefresh() {},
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
        "/api/mini/membership": { membership: { status: "active", points: 9, entries: [] } },
        "/api/mini/profile": { profile: { revision: "v1", name: "A", wechat: "own_wechat", phone: "", address: "" } }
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
    app, requests, pending, copied, storage,
    page: name => load(new URL("pages/" + name + "/index.js", root)),
    signIn: id => storage.set(authKey, session(id)),
    user: () => storage.get(authKey)?.customer.id,
    respond: (index, serviceWechatId, statusCode = 200) =>
      pending[index].success({ statusCode, data: { ok: statusCode === 200, serviceWechatId } })
  };
}

test("guest fallback needs no login, a new login personalizes account, home and privacy without exposing the number in shares", async () => {
  const h = harness();
  const home = h.page("catalog"), account = h.page("account"), privacy = h.page("privacy");
  home.onShow();
  assert.deepEqual(h.requests, []);
  home.onCopyServiceWechat();
  assert.deepEqual(h.copied, [fallback]);
  home.onHide();
  await account.refreshAccount();
  account.onConsentChange({ detail: { value: ["privacy"] } });
  await account.onLoginTap();
  assert.equal(account.data.membership.points, 9);
  assert.equal(account.data.profile.wechat, "own_wechat");
  assert.equal(account.data.serviceWechatId, "");
  account.onCopyServiceAccount();
  assert.deepEqual(h.copied, [fallback], "never copy a stale or temporary number");
  const id = "wx.sales_A-1";
  h.respond(0, id);
  await settle();
  assert.equal(account.data.personalService, true);
  account.onCopyServiceAccount();
  account.onHide();
  home.onShow();
  h.respond(1, id);
  await settle();
  home.onCopyServiceWechat();
  assert.equal(home.data.serviceWechatId, id);
  assert.ok(!JSON.stringify([h.app, home.onShareAppMessage(), ...h.storage.values()]).includes(id));
  home.onHide();
  privacy.onShow();
  h.respond(2, id);
  await settle();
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
  h.respond(1, longId);
  h.respond(0, "previous");
  await settle();
  home.onCopyServiceWechat();
  assert.deepEqual(h.copied, [longId]);
  home.onHide();
  assert.equal(home.data.serviceWechatId, "");
  home.onShow();
  h.respond(2, "new_owner");
  await settle();
  assert.equal(home.data.serviceWechatId, "new_owner");
  assert.ok(!h.requests.some(p => p.endsWith("/membership") || p.endsWith("/profile")));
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
    assert.equal(h.user(), id === "expired" ? undefined : "a");
  }
});

test("a late contact or unauthorized response never crosses between accounts, hidden or disposed pages", async () => {
  const h = harness(), page = h.page("privacy");
  h.signIn("a");
  page.onShow();
  h.signIn("b");
  h.respond(0, "old_account");
  await settle();
  assert.equal(page.data.serviceWechatId, fallback);
  page.onShow();
  page.onHide();
  h.signIn("c");
  page.onShow();
  h.respond(2, "new_account");
  h.respond(1, "", 401);
  await settle();
  assert.equal(h.user(), "c");
  assert.equal(page.data.serviceWechatId, "new_account");
  page.onShow();
  page.onUnload();
  h.respond(3, "disposed");
  await settle();
  assert.equal(page.data.serviceWechatId, "");
});

test("all contact pages bind the displayed and copied value, including active members", () => {
  for (const name of ["catalog", "account", "privacy"]) {
    const template = readFileSync(new URL("pages/" + name + "/index.wxml", root), "utf8");
    assert.ok(!template.includes(fallback));
    assert.match(template, /专属客服微信/);
    assert.match(template, /user-select="\{\{true\}\}">\{\{serviceWechatId\}\}/);
    assert.match(template, /bindtap="onCopyService(Wechat|Account)"/);
    if (name === "account") {
      const guard = template.match(/<view wx:if="\{\{(.+?)\}\}" class="account-row service-account">/)[1];
      assert.equal(Boolean(vm.runInNewContext(guard, { serviceWechatId: "sales_1", customer: { id: "self" },
        showCustomerTools: false, membership: { status: "active" } })), true);
    }
  }
});
