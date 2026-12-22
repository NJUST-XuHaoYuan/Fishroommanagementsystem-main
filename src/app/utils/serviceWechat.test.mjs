import assert from "node:assert/strict";
import { test } from "node:test";
import { clearAuthSession, saveAuthSession } from "./authSession.ts";
import { requestServiceWechat, serviceNicknameError, serviceWechatError } from "./serviceWechat.ts";

const storage = new Map();
globalThis.window = { localStorage: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
} };
const contact = (serviceWechatId = "", serviceNickname = "") => ({ serviceWechatId, serviceNickname });

test("service WeChat ID trims outer spaces, supports clearing and rejects unsafe identifiers before sending", async t => {
  for (const value of ["", "  ", " a ", "MF_12-3.4", "A".repeat(64)]) {
    assert.equal(serviceWechatError(value), "");
  }
  const fetch = t.mock.method(globalThis, "fetch");
  for (const value of ["客服", "wx name", "A\nB", "https://example.com", "---", "._-", "B".repeat(65)]) {
    const error = serviceWechatError(value);
    assert.ok(error);
    await assert.rejects(requestServiceWechat("mine", contact(value)), { message: error });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("public nickname is optional and bounded in code points, excludes control characters and requires an ID", async t => {
  const fetch = t.mock.method(globalThis, "fetch");
  for (const value of ["", "  ", " 小满 ", "🐟".repeat(16)]) assert.equal(serviceNicknameError(value), "");
  for (const value of ["🐟".repeat(17), "客服\u200b", "小\n满", "小满\t", "A\u0085", "\ud800", "\u2028", "\u2029", "小\u202e满"]) {
    const error = serviceNicknameError(value);
    assert.ok(error);
    await assert.rejects(requestServiceWechat("mine", contact("valid", value)), { message: error });
  }
  await assert.rejects(requestServiceWechat("mine", contact(" ", "小满")), /请先填写客服微信号/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("all roles use only the current session to read, update and clear their service contact", async t => {
  let saved = contact();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/personnel/service-wechat");
    assert.equal(init.headers.Authorization, "Bearer test-token");
    assert.equal(init.cache, "no-store");
    if (init.method === "POST") {
      assert.equal(init.headers["Content-Type"], "application/json");
      const body = JSON.parse(init.body);
      assert.deepEqual(Object.keys(body), ["serviceWechatId", "serviceNickname"]);
      saved = body;
    } else {
      assert.equal(init.method, "GET");
      assert.equal(init.body, undefined);
    }
    return Response.json({ ok: true, ...saved });
  });
  for (const role of ["staff", "finance", "admin"]) {
    saveAuthSession({ role, username: "mine" }, "test-token");
    assert.deepEqual(await requestServiceWechat("mine"), contact());
    const expected = contact("Service-A_1.2", "小满");
    assert.deepEqual(await requestServiceWechat("mine", contact("  Service-A_1.2  ", " 小满 ")), expected);
    assert.deepEqual(await requestServiceWechat("mine"), expected);
    assert.deepEqual(await requestServiceWechat("mine", contact(expected.serviceWechatId, " ")), contact(expected.serviceWechatId));
    assert.deepEqual(await requestServiceWechat("mine", contact(" ")), contact());
    assert.deepEqual(await requestServiceWechat("mine"), contact());
  }
});

test("missing sessions and account changes block saving another user's draft and delivering stale responses", async t => {
  clearAuthSession();
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    saveAuthSession({ role: "finance", username: "next" }, "next-token");
    return Response.json({ ok: true, ...contact("service-old", "小满") });
  });
  await assert.rejects(requestServiceWechat("mine"), /登录状态已变更/);
  await assert.rejects(requestServiceWechat("mine", contact("old", "小满")), /登录状态已变更/);
  saveAuthSession({ role: "staff", username: "other" }, "other-token");
  await assert.rejects(requestServiceWechat("mine", contact("old", "小满")), /登录状态已变更/);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(requestServiceWechat("other"), /登录状态已变更/);
});

test("old responses without a nickname are read-only and never use the personnel name or account", async t => {
  saveAuthSession({ role: "staff", username: "mine" }, "test-token");
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ ok: true, serviceWechatId: "old", name: "员工姓名", username: "mine" }));
  assert.deepEqual(await requestServiceWechat("mine"), contact("old"));
  await assert.rejects(requestServiceWechat("mine", contact("old", "小满")), /保存失败/);
  await assert.rejects(requestServiceWechat("mine", contact("old")), /保存失败/);
});

test("missing, unexpected and mismatched data never masquerade as the saved contact", async t => {
  saveAuthSession({ role: "staff", username: "mine" }, "test-token");
  const replies = [
    Response.json({ ok: false, error: "暂时不可用" }, { status: 503 }),
    Response.json({ ok: true }),
    Response.json({ ok: true, ...contact("new", null) }),
    Response.json({ ok: true, ...contact("new", "x\u200b") }),
    Response.json({ ok: true, ...contact("", "小满") }),
    Response.json({ ok: true, ...contact("old", "小满") }),
    Response.json({ ok: true, ...contact("new", "小鱼") }),
    Response.json({ ok: true, ...contact("new", "小满") }, { status: 401 }),
  ];
  t.mock.method(globalThis, "fetch", async () => replies.shift());
  await assert.rejects(requestServiceWechat("mine"), /暂时不可用/);
  for (let i = 0; i < 4; i++) await assert.rejects(requestServiceWechat("mine"), /加载失败/);
  for (let i = 0; i < 2; i++) await assert.rejects(requestServiceWechat("mine", contact("new", "小满")), /保存失败/);
  await assert.rejects(requestServiceWechat("mine", contact("new", "小满")), /登录状态已变更/);
});
