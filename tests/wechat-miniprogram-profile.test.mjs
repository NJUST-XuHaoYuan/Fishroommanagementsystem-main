import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../wechat-miniprogram/" + path, import.meta.url), "utf8");
const script = await read("pages/account/index.js");
const profileScript = await read("pages/profile/index.js");
const profileTemplate = await read("pages/profile/index.wxml");
const template = await read("pages/account/index.wxml");
const fieldsModule = {};
vm.runInNewContext(await read("utils/profile-fields.js"), { module: fieldsModule });
const authSource = await read("utils/customer-auth.js");
const sample = { name: "小鱼", wechat: "sample_user", phone: "13800000000", address: "示例地址", revision: "v1" };
const active = { name: "申请昵称", points: 102, status: "active", entries: [] };
const responseError = status => Object.assign(new Error("保存失败"), { status });
const submit = (page, value) => page.onProfileSubmit({ detail: { value } });
const edit = (page, key, value) => page.onProfileInput({ currentTarget: { dataset: { key } }, detail: { value } });

function harness(extra = {}, source = script) {
  let page;
  const visits = [], calls = [], toasts = [], dialogs = [], copies = [], stops = [];
  const auth = {
    currentCustomer: async () => ({ id: "self" }),
    currentMembership: async () => active,
    currentProfile: async () => { calls.push("read"); return sample; },
    updateProfile: async (revision, changes) => {
      calls.push([revision, { ...changes }]);
      return { ...sample, ...changes, revision: "v2" };
    },
    ...extra
  };
  vm.runInNewContext(source, {
    require: id => id.endsWith("profile-fields") ? fieldsModule.exports : id.endsWith("customer-auth") ? auth :
      id.endsWith("service-contact") ? { refreshServiceContact() {} } :
      id.endsWith("navigation") ? { returnToParent: path => visits.push(path), getNavigationMetrics: () => ({}) } : {},
    Page: p => { page = p; },
    wx: { navigateTo: opts => visits.push(opts.url), showToast: opts => toasts.push(opts.title), showModal: opts => dialogs.push(opts),
      setClipboardData: opts => copies.push(opts), stopPullDownRefresh: () => stops.push(true) }
  });
  page.setData = obj => {
    for (const [key, value] of Object.entries(obj)) {
      const [field, prop] = key.split(".");
      if (prop) page.data[field][prop] = value;
      else page.data[field] = value;
    }
  };
  return { page, auth, calls, dialogs, toasts, copies, stops, visits };
}

const profileHarness = extra => harness(extra, profileScript);

test("active stored-value members see exact yuan, including zero, separately from points and outside the profile editor", async () => {
  const { page, auth, calls } = harness();
  assert.doesNotMatch(template, /account-plate|微信已登录|储值会员/);
  assert.match(template, /role="status">正在确认账号状态</);
  const summary = template.split('class="member-balance"')[1].split('membership.status === \'pending\'')[0];
  assert.match(summary, /会员编号[\s\S]*wx:if="\{\{membership\.storedBalanceText\}\}"[\s\S]*储值余额[\s\S]*\{\{membership\.storedBalanceText\}\}[\s\S]*当前积分/);
  for (const [balanceFen, expected] of [[0, "¥0.00"], [1, "¥0.01"], [805, "¥8.05"], [268050, "¥2,680.50"], [9999999999, "¥99,999,999.99"]]) {
    auth.currentMembership = async () => ({ ...active, memberNo: "MF10000123", storedValue: { balanceFen } });
    await page.refreshAccount();
    assert.equal(page.data.membership.storedBalanceText, expected);
    assert.equal(page.data.membership.memberNo, "MF10000123");
    assert.equal(page.data.membership.points, 102);
    assert.ok(!("storedValue" in page.data.membership));
  }
  assert.deepEqual(calls, []);
  const editor = profileHarness({ currentMembership: auth.currentMembership });
  await editor.page.refreshAccount();
  editor.page.onEditProfile();
  assert.deepEqual(Object.keys(editor.page.data.profileDraft).sort(), ["address", "name", "phone", "wechat"]);
  await submit(editor.page, { name: "小海", storedValue: { balanceFen: 100 }, balanceFen: 100, storedBalanceText: "¥1.00" });
  assert.deepEqual(editor.calls.at(-1), ["v1", { name: "小海" }]);
  assert.equal(page.data.membership.storedBalanceText, "¥99,999,999.99");
});

test("ordinary, pending and rejected accounts and malformed amounts never show a stored-value badge or a fictitious zero balance", async () => {
  const { page, auth } = harness();
  for (const membership of [
    active,
    ...["pending", "rejected"].map(status => ({ status, storedValue: { balanceFen: 1 } })),
    ...[null, {}, ...[null, "0", true, 1.5, -1, Number.MAX_SAFE_INTEGER + 1].map(balanceFen => ({ balanceFen }))]
      .map(storedValue => ({ ...active, storedValue }))
  ]) {
    auth.currentMembership = async () => membership;
    await page.refreshAccount();
    assert.equal(page.data.membership.storedBalanceText, "");
    assert.ok(!("storedValue" in page.data.membership));
  }
});

test("pull refresh replaces a linked balance and clears stale amounts on binding errors, account changes or failed reads", async () => {
  assert.equal(JSON.parse(await read("pages/account/index.json")).enablePullDownRefresh, true);
  const { page, auth, stops } = harness({ currentMembership: async () => ({ ...active, storedValue: { balanceFen: 500 } }) });
  await page.refreshAccount();
  assert.equal(page.data.membership.storedBalanceText, "¥5.00");
  auth.currentMembership = async () => ({ ...active, storedValue: { balanceFen: 0 } });
  const refreshing = page.onPullDownRefresh();
  assert.equal(page.data.checking, true);
  await refreshing;
  assert.equal(page.data.membership.storedBalanceText, "¥0.00");
  for (const status of [403, 409]) {
    auth.currentMembership = async () => { throw responseError(status); };
    await page.onPullDownRefresh();
    assert.equal(page.data.membership, null);
  }
  auth.currentMembership = async () => ({ ...active, storedValue: { balanceFen: 0 } });
  await page.onPullDownRefresh();
  assert.equal(page.data.membership.storedBalanceText, "¥0.00");
  auth.currentCustomer = async () => ({ id: "different" });
  auth.currentMembership = async () => active;
  await page.onPullDownRefresh();
  assert.equal(page.data.membership.storedBalanceText, "");
  auth.currentMembership = async () => { throw responseError(503); };
  await page.onPullDownRefresh();
  assert.equal(page.data.membership, null);
  assert.equal(stops.length, 6);
});

test("active member number is selectable above the balance and copies independently of the application reference", async () => {
  const area = template.split(`<block wx:elif="{{membership && membership.status === 'active'}}">`)[1].split("当前积分")[0];
  assert.match(area, /wx:if="\{\{membership\.memberNo\}\}"/);
  assert.match(area, /会员编号[\s\S]*<text user-select="\{\{true\}\}">\{\{membership\.memberNo\}\}<\/text>/);
  assert.match(area, /bindtap="onCopyMemberNo"/);
  const { page, auth, copies, toasts } = harness({ currentMembership: async () =>
    ({ ...active, memberNo: "MF00001234", reference: "ABC123" }) });
  await page.refreshAccount();
  assert.equal(page.data.membership.memberNo, "MF00001234");
  assert.equal(page.data.membership.points, active.points);
  page.onCopyMembershipReference();
  page.onCopyMemberNo();
  page.onCopyMemberNo();
  assert.deepEqual(copies.map(c => c.data), ["MF00001234"]);
  copies[0].fail();
  copies[0].complete();
  assert.match(toasts.at(-1), /长按/);
  page.onCopyMemberNo();
  copies[1].success();
  copies[1].complete();
  assert.equal(toasts.at(-1), "已复制会员编号");
  assert.ok(!("profileDraft" in page.data));
  auth.currentCustomer = async () => ({ id: "second" });
  auth.currentMembership = async () => ({ status: "pending", reference: "DEF456" });
  await page.refreshAccount();
  page.onCopyMemberNo();
  page.onCopyMembershipReference();
  assert.deepEqual(copies.map(c => c.data), ["MF00001234", "MF00001234", "DEF456"]);
});

test("account changes, sign-out, unavailable or invalid member numbers never expose the previous number", async () => {
  const { page, auth, copies } = harness({ currentMembership: async () => ({ ...active, memberNo: "MF00000012" }) });
  await page.refreshAccount();
  auth.currentCustomer = async () => ({ id: "different" });
  auth.currentMembership = async () => ({ ...active, memberNo: "MF00000025" });
  const refresh = page.refreshAccount();
  page.onCopyMemberNo();
  await refresh;
  page.onCopyMemberNo();
  copies[0].complete();
  for (const memberNo of [undefined, "", "12345678", "MF123A5678", "private-id"]) {
    auth.currentMembership = async () => ({ ...active, memberNo });
    await page.refreshAccount();
    assert.equal(page.data.membership.memberNo, "");
    assert.equal(page.data.membership.points, active.points);
    page.onCopyMemberNo();
  }
  auth.currentCustomer = async () => null;
  await page.refreshAccount();
  assert.equal(page.data.membership, null);
  page.onCopyMemberNo();
  assert.deepEqual(copies.map(c => c.data), ["MF00000025"]);
});

test("a delayed membership response cannot return the previous account's number to a new session", async () => {
  let request;
  const session = { token: "mfs_" + "a".repeat(43), expiresAt: Date.now() + 360000, customer: { id: "first" } };
  let current = session;
  const context = { module: { exports: {} }, require: () => ({ buildUrl: path => path, getApiBaseUrl: () => "local" }),
    wx: { getStorageSync: () => current, request: opts => { request = opts; } } };
  vm.runInNewContext(authSource, context);
  const pending = context.module.exports.currentMembership();
  assert.equal(request.url, "/api/mini/membership");
  assert.equal(request.header.Authorization, "Bearer " + session.token);
  current = { ...session, token: "mfs_" + "b".repeat(43), customer: { id: "second" } };
  request.success({ statusCode: 200, data: { ok: true, membership: { ...active, memberNo: "MF00000012" } } });
  await assert.rejects(pending, { status: 401 });
});

test("account hides logout and deletion actions, with working privacy access and explicit profile submit", async () => {
  assert.doesNotMatch(template, /退出登[录陆]|注销账号|onLogoutTap|onDeleteTap/);
  assert.match(template, /bindtap="onPrivacyTap"/);
  assert.match(profileTemplate, /bindtap="onProfileAction"/);
  assert.equal(profileTemplate.match(/<(textarea|input)\b/g)?.length, 1);
  assert.match(profileTemplate, /bindtap="onSelectField"/);
  assert.match(profileTemplate, /<form hidden="{{!profileDraft}}"/);
  assert.doesNotMatch(profileTemplate, /<textarea[^>]+wx:if/);
  assert.match(profileTemplate, /bindsubmit="onProfileSubmit"/);
  assert.match(profileTemplate, /form-type="submit"[\s\S]*保存修改/);
  const privacy = await read("pages/privacy/index.wxml");
  assert.match(privacy, /微信号、联系电话和地址/);
  assert.doesNotMatch(privacy, /可在会员中心注销/);
});

test("the four member actions use aligned pairs and open personal details on a separate page", async () => {
  const area = template.split('class="member-links"')[1].split('membership.status === \'pending\'')[0];
  const links = Array.from(area.matchAll(/<button class="shop-link"[^>]*bindtap="(\w+)"[^>]*>[\s\S]*?<text>([^<]+)<\/text>[\s\S]*?<\/button>/g));
  assert.deepEqual(links.map(([, action, label]) => [action, label]), [
    ["onPointsShopTap", "积分商城"], ["onVouchersTap", "我的券包"],
    ["onProfileTap", "个人资料"], ["onFishAnalysisTap", "鱼病分析"]
  ]);
  for (const [markup] of links) {
    assert.match(markup, /class="shop-link-icon"/);
    assert.match(markup, /class="row-arrow/);
  }
  assert.doesNotMatch(template, /profileOpen|profileDraft|profile-section|onEditProfile/);
  assert.doesNotMatch(script, /currentProfile|updateProfile/);
  assert.match(profileTemplate, /class="points-banner"[\s\S]*?profile-159\.jpg[\s\S]*?会员编号/);
  assert.equal(JSON.parse(await read("sitemap.json")).rules.find(r => r.page === "pages/profile/index").action, "disallow");
  const styles = await read("pages/account/index.wxss");
  assert.match(styles, /\.member-links\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
  assert.match(styles, /\.shop-link:nth-child\(even\)::before/);
});

test("profile route carries no details and protects unsaved edits when returning", async () => {
  const home = harness();
  await home.page.refreshAccount();
  home.page.onProfileTap();
  assert.deepEqual(home.calls, []);
  assert.deepEqual(home.visits, ["/pages/profile/index"]);
  const { page, dialogs, visits, stops } = profileHarness({
    currentMembership: async () => ({ ...active, memberNo: "MF10000123" })
  });
  await page.onShow();
  assert.equal(page.data.memberNo, "MF10000123");
  page.onEditProfile();
  assert.ok(!("memberNo" in page.data.profileDraft));
  edit(page, "name", "新昵称");
  await page.onPullDownRefresh();
  assert.equal(stops.length, 1);
  page.onBackTap();
  dialogs.at(-1).success({ confirm: false });
  assert.deepEqual(visits, []);
  assert.equal(page.data.profileDraft.name, "新昵称");
  page.onBackTap();
  dialogs.at(-1).success({ confirm: true });
  assert.deepEqual(visits, ["pages/account/index"]);
});

test("late profile responses after backgrounding cannot restore another member’s data", async () => {
  let finish, started;
  const ready = new Promise(resolve => { started = resolve; });
  const { page, auth } = profileHarness({
    currentProfile: () => new Promise(resolve => { finish = resolve; started(); })
  });
  const loading = page.onShow();
  await ready;
  page.onHide();
  auth.currentCustomer = async () => ({ id: "second" });
  auth.currentProfile = async () => ({ ...sample, name: "第二人" });
  await page.onShow();
  finish(sample);
  await loading;
  assert.equal(page.data.profile.name, "第二人");
  page.onEditProfile();
  edit(page, "wechat", "draft");
  page.onHide();
  auth.currentCustomer = async () => ({ id: "third" });
  await page.onShow();
  assert.equal(page.data.profileDraft, null);
  assert.equal(page.data.customer.id, "third");
});

test("guests, unbound, pending, rejected users and failed membership lookups never request contact details", async () => {
  for (const state of ["guest", null, "pending", "rejected", "error"]) {
    const { page, calls } = profileHarness({
      currentCustomer: async () => state === "guest" ? null : { id: "self" },
      currentMembership: async () => {
        if (state === "error") throw responseError(503);
        return state && { status: state };
      }
    });
    await page.refreshAccount();
    page.onEditProfile();
    await submit(page, { name: "x" });
    assert.equal(page.data.profile, null);
    assert.equal(page.data.profileDraft, null);
    assert.deepEqual(calls, []);
  }
});

test("active member sees four customer fields independent of the original nickname, edits only changed fields and clears optionals", async () => {
  const { page, calls, toasts } = profileHarness();
  await page.refreshAccount();
  assert.equal(page.data.profile.name, sample.name);
  assert.notEqual(page.data.profile.name, active.name);
  page.onEditProfile();
  const { revision, ...fields } = sample;
  assert.deepEqual({ ...page.data.profileDraft }, fields);
  edit(page, "name", "小海");
  assert.equal(page.data.profile.name, sample.name);
  await submit(page, { ...fields, name: " 小海 ", address: "示例路\n101 室", wechat: " ", points: 9999, customerId: "another" });
  assert.deepEqual(calls, ["read", [revision, { name: "小海", address: "示例路 101 室", wechat: "" }]]);
  assert.equal(page.data.profile.revision, "v2");
  assert.equal(page.data.profile.name, "小海");
  assert.equal(page.data.profile.phone, sample.phone);
  assert.equal(page.data.profileDraft, null);
  assert.deepEqual(toasts, ["资料已更新"]);
});

test("empty or long names and unchanged drafts are blocked, cancel protects unsaved input", async () => {
  const { page, calls, dialogs } = profileHarness();
  await page.refreshAccount();
  page.onProfileAction();
  for (const name of [" ", "鱼".repeat(61), sample.name]) {
    await submit(page, { name });
    assert.ok(page.data.profileError);
  }
  edit(page, "phone", "123456");
  page.onProfileAction();
  const dialog = dialogs.at(-1);
  dialog.success({ confirm: false });
  assert.equal(page.data.profileDraft.phone, "123456");
  dialog.success({ confirm: true });
  assert.equal(page.data.profileDraft, null);
  assert.deepEqual(calls, ["read"]);
});

test("temporary saving error retains input, duplicate submission is ignored and success uses server response", async () => {
  let count = 0;
  const { page, toasts } = profileHarness({ updateProfile: async () => {
    if (++count === 1) throw responseError(503);
    return { ...sample, phone: "123456", revision: "v3" };
  } });
  await page.refreshAccount();
  page.onEditProfile();
  edit(page, "phone", "123456");
  await Promise.all([submit(page, {}), submit(page, {})]);
  assert.equal(count, 1);
  assert.equal(page.data.profileDraft.phone, "123456");
  assert.equal(page.data.profile.phone, sample.phone);
  assert.equal(page.data.savingProfile, false);
  assert.ok(page.data.profileError);
  assert.equal(toasts.length, 0);
  await submit(page, {});
  assert.equal(page.data.profile.revision, "v3");
  assert.equal(page.data.profileError, "");
});

test("one editor can switch between all four rows without losing edits or posting unrelated fields", async () => {
  const { page, calls } = profileHarness();
  await page.onShow();
  page.onProfileAction();
  const select = key => page.onSelectField({ currentTarget: { dataset: { key } } });
  assert.equal(page.data.activeField.key, "name");
  edit(page, "name", "小海");
  for (const [key, value] of [["wechat", "test"], ["phone", "123"], ["address", "示例地址 2"]]) {
    select(key);
    assert.equal(page.data.activeField.key, key);
    assert.equal(page.data.profileFields[page.data.activeIndex].key, key);
    edit(page, key, value);
    page.onFieldBlur();
  }
  select("memberNo");
  assert.equal(page.data.activeField.key, "address");
  select("name");
  assert.equal(page.data.profileDraft.name, "小海");
  await submit(page, { name: "小海", memberNo: "MF00000000" });
  assert.deepEqual(calls, ["read", ["v1", { name: "小海", wechat: "test", phone: "123", address: "示例地址 2" }]]);
});

test("foreground refresh preserves drafts only for the same binding and profile revision", async () => {
  const { page, auth } = profileHarness();
  await page.refreshAccount();
  page.onEditProfile();
  edit(page, "name", "草稿");
  await page.refreshAccount();
  assert.equal(page.data.profileDraft.name, "草稿");
  auth.currentProfile = async () => ({ ...sample, name: "已变更", revision: "v3" });
  await page.refreshAccount();
  assert.equal(page.data.profileDraft, null);
  assert.equal(page.data.profile.name, "已变更");
  assert.match(page.data.profileNotice, /更新/);
  page.onEditProfile();
  auth.currentMembership = async () => null;
  await page.refreshAccount();
  assert.equal(page.data.profileDraft, null);
  assert.equal(page.data.profile, null);
});

test("expired, unlinked and conflicting saves clear stale data and never retry the write", async () => {
  for (const status of [401, 403, 409]) {
    const { page, auth, toasts } = profileHarness({ updateProfile: async () => { throw responseError(status); } });
    await page.refreshAccount();
    page.onEditProfile();
    auth.currentProfile = async () => ({ ...sample, name: "客服已更新", revision: "v4" });
    if (status === 403) auth.currentMembership = async () => ({ status: "pending" });
    await submit(page, { name: "我的修改" });
    assert.equal(page.data.profileDraft, null);
    assert.equal(page.data.checking, false);
    if (status === 409) {
      assert.equal(page.data.profile.name, "客服已更新");
      assert.match(page.data.profileNotice, /未保存/);
    } else assert.equal(page.data.profile, null);
    if (status === 401) assert.equal(page.data.customer, null);
    assert.equal(toasts.length, 0);
  }
});

test("failed profile reads show a retry, expired credentials clear all details", async () => {
  const { page, auth } = profileHarness({ currentProfile: async () => { throw responseError(503); } });
  await page.refreshAccount();
  assert.equal(page.data.profile, null);
  assert.ok(page.data.error);
  auth.currentProfile = async () => { throw responseError(401); };
  await page.refreshAccount();
  assert.equal(page.data.memberNo, "");
  assert.equal(page.data.customer, null);
  assert.match(page.data.error, /过期/);
});

test("authenticated profile client sends revision and changes only, rejects malformed responses, never caches contacts", async () => {
  const session = { token: "mfs_" + "a".repeat(43), expiresAt: Date.now() + 360000, customer: { id: "self" } };
  const requests = [];
  let profile = { ...sample, notes: "internal", id: "internal" };
  const context = {
    module: { exports: {} },
    require: () => ({ buildUrl: path => path, getApiBaseUrl: () => "local" }),
    wx: {
      getStorageSync: () => session,
      setStorageSync: () => assert.fail("profile must stay in memory"),
      request: opts => {
        requests.push(opts);
        opts.success({ statusCode: 200, data: { ok: true, profile } });
      }
    }
  };
  vm.runInNewContext(authSource, context);
  const auth = context.module.exports;
  assert.deepEqual({ ...await auth.currentProfile() }, sample);
  await auth.updateProfile("v1", { phone: "" });
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[1].method, "POST");
  for (const req of requests) {
    assert.equal(req.url, "/api/mini/profile");
    assert.equal(req.header.Authorization, "Bearer " + session.token);
  }
  assert.deepEqual({ ...requests[1].data }, { revision: "v1", changes: { phone: "" } });
  profile = { name: "资料不完整" };
  await assert.rejects(auth.currentProfile(), /读取/);
  assert.deepEqual(Object.keys(session).sort(), ["customer", "expiresAt", "token"]);
});
