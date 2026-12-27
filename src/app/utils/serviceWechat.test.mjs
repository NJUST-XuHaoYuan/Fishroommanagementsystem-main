import assert from "node:assert/strict";
import { test } from "node:test";
import { saveAuthSession } from "./authSession.ts";
import { loadServiceContacts, requestServiceWechat, serviceWechatError, updateServiceContact } from "./serviceWechat.ts";

const storage = new Map();
globalThis.window = { localStorage: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
} };

test("service WeChat ID trims outer spaces, supports clearing and rejects unsafe identifiers before sending", async t => {
  for (const value of ["", "  ", " a ", "MF_12-3.4", "A".repeat(64)]) {
    assert.equal(serviceWechatError(value), "");
  }
  const fetch = t.mock.method(globalThis, "fetch");
  for (const value of ["客服", "wx name", "A\nB", "https://example.com", "---", "._-", "B".repeat(65)]) {
    const error = serviceWechatError(value);
    assert.ok(error);
    await assert.rejects(requestServiceWechat("mine", value), { message: error });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("all roles use only the current session to read, update and clear their service contact", async t => {
  let saved = "";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/personnel/service-wechat");
    assert.equal(init.headers.Authorization, "Bearer test-token");
    assert.equal(init.cache, "no-store");
    if (init.method === "POST") {
      assert.equal(init.headers["Content-Type"], "application/json");
      const body = JSON.parse(init.body);
      assert.deepEqual(Object.keys(body), ["serviceWechatId"]);
      saved = body.serviceWechatId;
    } else {
      assert.equal(init.method, "GET");
      assert.equal(init.body, undefined);
    }
    return Response.json({ ok: true, serviceWechatId: saved });
  });
  for (const role of ["staff", "finance", "admin"]) {
    saveAuthSession({ role, username: "mine" }, "test-token");
    assert.equal(await requestServiceWechat("mine"), "");
    assert.equal(await requestServiceWechat("mine", "  Service-A_1.2  "), "Service-A_1.2");
    assert.equal(await requestServiceWechat("mine"), "Service-A_1.2");
    assert.equal(await requestServiceWechat("mine", " "), "");
    assert.equal(await requestServiceWechat("mine"), "");
  }
});

test("a change of account blocks saving a previous user's draft and delivering stale responses", async t => {
  saveAuthSession({ role: "staff", username: "other" }, "other-token");
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    saveAuthSession({ role: "finance", username: "next" }, "next-token");
    return Response.json({ ok: true, serviceWechatId: "service-old" });
  });
  await assert.rejects(requestServiceWechat("mine", "old"), /登录状态已变更/);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(requestServiceWechat("other"), /登录状态已变更/);
});

test("missing or unexpected data never masquerades as saved service contact", async t => {
  saveAuthSession({ role: "staff", username: "mine" }, "test-token");
  const replies = [
    Response.json({ ok: false, error: "暂时不可用" }, { status: 503 }),
    Response.json({ ok: true }),
    Response.json({ ok: true, serviceWechatId: "old" }),
    Response.json({ ok: true, serviceWechatId: "new" }, { status: 401 }),
  ];
  t.mock.method(globalThis, "fetch", async () => replies.shift());
  await assert.rejects(requestServiceWechat("mine"), /暂时不可用/);
  await assert.rejects(requestServiceWechat("mine"), /加载失败/);
  await assert.rejects(requestServiceWechat("mine", "new"), /保存失败/);
  await assert.rejects(requestServiceWechat("mine", "new"), /登录状态已变更/);
});

test("the directory is admin-only and submits just the selected contact and its previous published ID", async t => {
  const row = { personnelId: "alice", name: "小海", serviceWechatId: "" };
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/customers/service-owners/contacts");
    assert.equal(init.headers.Authorization, "Bearer admin-contact");
    assert.equal(init.cache, "no-store");
    if (init.method === "GET") return Response.json({ ok: true, contacts: [row] });
    assert.deepEqual(JSON.parse(init.body), {
      personnelId: row.personnelId, expectedServiceWechatId: "", serviceWechatId: "support",
    });
    return Response.json({ ok: true, personnelId: row.personnelId, serviceWechatId: "support" });
  });
  saveAuthSession({ role: "staff", username: "alice" }, "sales");
  await assert.rejects(loadServiceContacts("alice"), /管理员/);
  await assert.rejects(updateServiceContact("alice", row, "support"), /管理员/);
  assert.equal(fetch.mock.callCount(), 0);
  saveAuthSession({ role: "admin", username: "admin" }, "admin-contact");
  assert.deepEqual(await loadServiceContacts("admin"), [row]);
  assert.equal(await updateServiceContact("admin", row, "  support  "), "support");
  await assert.rejects(updateServiceContact("admin", row, "bad ID"), /空格/);
  assert.equal(fetch.mock.callCount(), 2);
});

test("wrong directory responses, switched sessions and changed contacts cannot be shown as successful saves", async t => {
  saveAuthSession({ role: "admin", username: "admin" }, "admin-token");
  const row = { personnelId: "alice", name: "海星", serviceWechatId: "support" };
  const replies = [
    Response.json({ ok: true, contacts: [row, row] }),
    Response.json({ ok: true, personnelId: "bob", serviceWechatId: "new_id" }),
    Response.json({ ok: false, error: "客服微信号已变化" }, { status: 409 }),
  ];
  t.mock.method(globalThis, "fetch", async () => {
    if (replies.length) return replies.shift();
    saveAuthSession({ role: "staff", username: "alice" }, "other-token");
    return Response.json({ ok: true, contacts: [row] });
  });
  await assert.rejects(loadServiceContacts("admin"), /不完整/);
  await assert.rejects(updateServiceContact("admin", row, "new_id"), /已变化/);
  await assert.rejects(updateServiceContact("admin", row, "new_id"), /已变化/);
  await assert.rejects(loadServiceContacts("admin"), /登录状态已变更/);
});
