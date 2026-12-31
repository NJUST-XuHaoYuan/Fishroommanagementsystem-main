import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const read = path => readFile(new URL("../wechat-miniprogram/" + path, import.meta.url), "utf8");
const pageSource = await read("pages/account/index.js");
const fieldsModule = {};
vm.runInNewContext(await read("utils/profile-fields.js"), { module: fieldsModule });
const authSource = await read("utils/customer-auth.js");
const sample = { name: "小鱼", wechat: "xiaoyu_demo", phone: "138 0000 0000", address: "南京市示例路 18 号" };
const pending = { status: "pending", reference: "1234567890ABCDEF" };
const submit = (page, value = sample) => page.onApplySubmit({ detail: { value } });
const consent = page => page.onApplicationConsentChange({ detail: { value: ["membership-privacy"] } });
const edit = (page, key, value) => page.onApplicationInput({ currentTarget: { dataset: { key } }, detail: { value } });

function harness() {
  let page;
  const requests = [];
  const session = { token: "mfs_" + "b".repeat(43), customer: { id: "self" }, expiresAt: Date.now() + 360000 };
  const server = { status: 200, membership: null, submission: pending };
  const wx = {
    getStorageSync: () => session,
    setStorageSync: () => assert.fail("The application must not be stored locally"),
    removeStorageSync() {},
    request(opts) {
      const post = opts.method === "POST";
      if (post) requests.push(opts);
      opts.success({
        statusCode: post ? server.status : 200,
        data: { ok: true, customer: session.customer, membership: post ? server.submission : server.membership, error: "提交失败" }
      });
    }
  };
  const context = { wx, module: { exports: {} }, require: () => ({ buildUrl: path => path, getApiBaseUrl: () => "local" }) };
  vm.runInNewContext(authSource, context);
  const auth = context.module.exports;
  vm.runInNewContext(pageSource, {
    wx, require: id => id.endsWith("profile-fields") ? fieldsModule.exports : id.endsWith("customer-auth") ? auth :
      id.endsWith("service-contact") ? { refreshServiceContact() {} } : {},
    Page: definition => { page = definition; }
  });
  page.setData = patch => {
    for (const [key, value] of Object.entries(patch)) {
      const [field, prop] = key.split(".");
      if (prop) page.data[field][prop] = value;
      else page.data[field] = value;
    }
  };
  return { auth, page, requests, server, session };
}

test("registration and reapplication share a four-field form and a separate privacy agreement", async () => {
  const form = (await read("pages/account/index.wxml")).split('bindsubmit="onApplySubmit"')[1].split("</form>")[0];
  for (const key of Object.keys(sample)) {
    assert.ok(form.includes('name="' + key + '" data-key="' + key + '"'));
    assert.ok(form.includes('value="{{applicationDraft.' + key + '}}"'));
  }
  assert.match(form, /type="nickname"/);
  assert.match(form, /<textarea [^>]*name="address"/);
  assert.match(form, /onApplicationConsentChange/);
  assert.match(form, /bindtap="onPrivacyTap"/);
  assert.match(form, /disabled="[^"]*!applicationAccepted/);
  const privacy = await read("pages/privacy/index.wxml");
  assert.match(privacy, /昵称、微信号、手机号和收货地址/);
  assert.match(privacy, /推荐.*客服核实后.*不会自动覆盖原档案/);
});

test("a signed-in applicant must consent, complete each field and use a valid contact format", async () => {
  const { page, auth, requests } = harness();
  await page.refreshAccount();
  await submit(page);
  assert.match(page.data.applicationError, /隐私/);
  await assert.rejects(auth.applyForMembership(sample, false), /隐私/);
  consent(page);
  for (const [key, value] of [
    ...Object.keys(sample).map(key => [key, "  "]),
    ["name", "鱼".repeat(61)], ["name", "小\u200b鱼"], ["wechat", "x".repeat(65)], ["wechat", "微信昵称"], ["wechat", "-__-"],
    ["phone", "+86 12345678"], ["phone", "+012345678"], ["phone", "+65 123"], ["phone", "1380000000x"],
    ["phone", "138" + " ".repeat(22) + "00000000"], ["phone", "(+65)81234567"], ["phone", "8613800000000"],
    ["address", "路".repeat(301)], ["address", "小区\t楼栋"]
  ]) {
    await submit(page, { ...sample, [key]: value });
    assert.equal(page.data.applicationInvalid, key);
    assert.ok(page.data.applicationError);
  }
  assert.equal(requests.length, 0);
});

test("only new or rejected applicants submit once, forwarding the four fields and current consent version", async () => {
  for (const [status, phone] of [[null, sample.phone], ["rejected", "+86 (138) 0000-0000"], [null, "008613800000000"], [null, "+65 8123 4567"]]) {
    const { page, requests, server, session } = harness();
    server.membership = status && { status };
    await page.refreshAccount();
    consent(page);
    const values = { ...sample, phone, name: " 小鱼 ", address: " 南京市示例路\r\n18 号 ", customerId: "other", points: 10 };
    await Promise.all([submit(page, values), submit(page, values)]);
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request.url, "/api/mini/membership");
    assert.equal(request.header.Authorization, "Bearer " + session.token);
    assert.deepEqual({ ...request.data }, { ...sample, phone, privacyVersion: "2026-12-22" });
    assert.equal(page.data.membership.reference, pending.reference);
    assert.ok(Object.values(page.data.applicationDraft).every(value => value === ""));
    assert.equal(page.data.applicationAccepted, false);
    assert.deepEqual(session.customer, { id: "self" });
    consent(page);
    await submit(page);
    assert.equal(requests.length, 1);
  }
});

test("returning from privacy and temporary failures keep the draft only for the same account", async () => {
  const { page, requests, server, session } = harness();
  await page.refreshAccount();
  for (const [key, value] of Object.entries(sample)) edit(page, key, value);
  await page.refreshAccount();
  consent(page);
  server.status = 503;
  await submit(page, {});
  assert.equal(requests.length, 1);
  assert.match(page.data.applicationError, /提交失败/);
  assert.equal(page.data.applying, false);
  assert.deepEqual({ ...page.data.applicationDraft }, sample);
  session.customer = { id: "other" };
  await page.refreshAccount();
  assert.equal(page.data.applicationAccepted, false);
  assert.ok(Object.values(page.data.applicationDraft).every(value => value === ""));
});

test("an expired login, a pending conflict or an invalid response never yields a false success", async () => {
  for (const status of [401, 409, 200]) {
    const { page, server, requests } = harness();
    await page.refreshAccount();
    consent(page);
    server.status = status;
    server.membership = pending;
    server.submission = { status: "pending" };
    await submit(page);
    assert.equal(requests.length, 1);
    if (status === 200) {
      assert.match(page.data.applicationError, /未能确认/);
      assert.equal(page.data.membership, null);
      continue;
    }
    if (status === 409) assert.equal(page.data.membership.reference, pending.reference);
    else assert.equal(page.data.customer, null);
    assert.ok(Object.values(page.data.applicationDraft).every(value => value === ""));
  }
});
