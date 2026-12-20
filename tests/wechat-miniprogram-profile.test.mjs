import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../wechat-miniprogram/" + path, import.meta.url), "utf8");
const script = await read("pages/account/index.js");
const template = await read("pages/account/index.wxml");
const authSource = await read("utils/customer-auth.js");
const sample = { name: "小鱼", wechat: "sample_user", phone: "13800000000", address: "示例地址", revision: "v1" };
const active = { name: "申请昵称", points: 102, status: "active", entries: [] };
const responseError = status => Object.assign(new Error("保存失败"), { status });
const submit = (page, value) => page.onProfileSubmit({ detail: { value } });
const edit = (page, key, value) => page.onProfileInput({ currentTarget: { dataset: { key } }, detail: { value } });

function harness(extra = {}) {
  let page;
  const calls = [], toasts = [], dialogs = [];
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
  vm.runInNewContext(script, {
    require: id => id.endsWith("customer-auth") ? auth : id.endsWith("service-contact") ? { refreshServiceContact() {} } : {},
    Page: p => { page = p; },
    wx: { showToast: opts => toasts.push(opts.title), showModal: opts => dialogs.push(opts) }
  });
  page.setData = obj => {
    for (const [key, value] of Object.entries(obj)) {
      const [field, prop] = key.split(".");
      if (prop) page.data[field][prop] = value;
      else page.data[field] = value;
    }
  };
  return { page, auth, calls, dialogs, toasts };
}

test("account hides logout and deletion actions, with working privacy access and explicit profile submit", async () => {
  assert.doesNotMatch(template, /退出登[录陆]|注销账号|onLogoutTap|onDeleteTap/);
  assert.match(template, /bindtap="onPrivacyTap"/);
  assert.match(template, /bindtap="onEditProfile"/);
  assert.match(template, /bindsubmit="onProfileSubmit"/);
  assert.match(template, /form-type="submit"[\s\S]*保存修改/);
  const privacy = await read("pages/privacy/index.wxml");
  assert.match(privacy, /微信号、联系电话和地址/);
  assert.doesNotMatch(privacy, /可在会员中心注销/);
});

test("guests, unbound, pending, rejected users and failed membership lookups never request contact details", async () => {
  for (const state of ["guest", null, "pending", "rejected", "error"]) {
    const { page, calls } = harness({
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
  const { page, calls, toasts } = harness();
  await page.refreshAccount();
  assert.equal(page.data.profile.name, sample.name);
  assert.equal(page.data.membership.name, active.name);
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
  assert.equal(page.data.membership.points, 102);
  assert.deepEqual(toasts, ["资料已更新"]);
});

test("empty or long names and unchanged drafts are blocked, cancel protects unsaved input", async () => {
  const { page, calls, dialogs } = harness();
  await page.refreshAccount();
  page.onEditProfile();
  for (const name of [" ", "鱼".repeat(61), sample.name]) {
    await submit(page, { name });
    assert.ok(page.data.profileError);
  }
  edit(page, "phone", "123456");
  page.onCancelProfile();
  const dialog = dialogs.at(-1);
  dialog.success({ confirm: false });
  assert.equal(page.data.profileDraft.phone, "123456");
  dialog.success({ confirm: true });
  assert.equal(page.data.profileDraft, null);
  assert.deepEqual(calls, ["read"]);
});

test("temporary saving error retains input, duplicate submission is ignored and success uses server response", async () => {
  let count = 0;
  const { page, toasts } = harness({ updateProfile: async () => {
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

test("foreground refresh preserves drafts only for the same binding and profile revision", async () => {
  const { page, auth } = harness();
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
    const { page, auth, toasts } = harness({ updateProfile: async () => { throw responseError(status); } });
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

test("failed profile loads do not hide points, expired credentials clear the whole page", async () => {
  const { page, auth } = harness({ currentProfile: async () => { throw responseError(503); } });
  await page.refreshAccount();
  assert.equal(page.data.membership.points, 102);
  assert.equal(page.data.profile, null);
  assert.ok(page.data.profileError);
  auth.currentProfile = async () => { throw responseError(401); };
  await page.refreshAccount();
  assert.equal(page.data.membership, null);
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
