import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

test("only the named administrator can use the service trial, with current and minimized order data", {timeout: 60000}, async t => {
  const dir = await mkdtemp("/tmp/trial-fixture-");
  const socket = dir + "/desk.sock";
  const calls = [];
  let during;
  const upstream = createServer(async (req, res) => {
    let data = "";
    for await (const c of req) data += c;
    calls.push({ headers: req.headers, path: req.url, data });
    if (during) await during();
    res.setHeader("Set-Cookie", "forbidden=true");
    const html = req.url === "/admin/";
    res.setHeader("Content-Type", html ? "text/html" : "application/json");
    res.end(html ? "<!DOCTYPE html><title>试聊</title>" : JSON.stringify({ view: JSON.parse(data || "{}").view, ready: true }));
  });
  t.after(async () => { await new Promise(r => upstream.close(r)); await rm(dir, { force: true, recursive: true }); });
  upstream.listen(socket); await once(upstream, "listening");
  const app = await startRosterFixture(t, state => {
    state.personnel[0].username = "admin";
    state.personnel[4].accessRole = "admin";
    Object.assign(state.personnel[3], { inventoryOnlySiteIds: ["nanjing"], visibleSiteIds: [] });
    state.customers = [{ id: "real-id-hidden", name: "甲客户", phone: "12345003141", notes: "PRIVATE_NOTES", customerType: "C" }];
    state.orders[0].customerId = "real-id-hidden";
  }, undefined, {trialSocket: socket});
  const root = app.base + "/api/dsh-trial";
  const login = await fetch(app.base + "/api/auth/login", {method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({username: "admin", password: PRICING_TEST_PASSWORD})});
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const auth = {cookie, "X-Haisen": "studio"};
  const bearer = { Authorization: "Bearer " + (await login.json()).token, "X-Haisen": "studio" };
  const call = async (path, headers, body, status = 200) => {
    const r = await fetch(root + path, {method: body ? "POST" : "GET",
      headers: {origin: app.base, "Content-Type": "application/json", ...headers},
      ...(body ? {body: JSON.stringify(body)} : {}) });
    const data = await r.text();
    assert.equal(r.status, status, path + " " + data.slice(0, 110));
    if (status === 200) {
      assert.match(r.headers.get("cache-control"), /no-store/);
      assert.equal(r.headers.get("set-cookie"), null);
      assert.equal(r.headers.get("access-control-allow-origin"), null);
      assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'self'/);
    }
    return path === "/admin/" ? data : JSON.parse(data);
  };
  await call("/admin/", {}, null, 401);
  await call("/session", {}, {}, 401);
  await call("/session", auth, {}, 403);
  await call("/session", { ...bearer, origin: "https://other.invalid" }, {}, 403);
  await call("/session", { ...bearer, "sec-fetch-site": "cross-site" }, {}, 403);
  await call("/session", { Authorization: bearer.Authorization }, {}, 403);
  await call("/session", bearer, null, 404);
  const restored = await fetch(root + "/session", {
    method: "POST", headers: { ...bearer, origin: app.base },
  });
  assert.equal(restored.status, 200);
  const restoredCookie = restored.headers.get("set-cookie");
  assert.ok(restoredCookie?.split(";")[0] === cookie, "reuse the existing signed session only");
  assert.match(restoredCookie, /HttpOnly; SameSite=Lax; Path=\//);
  assert.match(restored.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await restored.json(), { ok: true });
  assert.equal(calls.length, 0);
  for (const index of [1,2,3,4]) {
    const headers = {Authorization: "Bearer " + await app.login(index), "X-Haisen": "studio"};
    await call("/admin/", headers, null, 403);
    await call("/session", headers, {}, 403);
    await call("/admin/main.js", headers, null, 403);
    for (const op of ["answer","learn","replay","management/customers","change"]) {
      await call("/api/" + op, headers, { role:"admin", username:"admin" }, 403);
    }
  }
  await call("/api/state", {cookie}, null, 403);
  await call("/api/answer", {...auth, origin:"https://other.invalid"}, {}, 403);
  await call("/api/learn", {...auth, "sec-fetch-site":"cross-site"}, {}, 403);
  await call("/api/management/login",auth,{},404);
  await call("/api/model",auth,{action:"replace"},403);
  await call("/api/state?other=x",auth,null,404);
  assert.equal(calls.length, 0);
  assert.match(await call("/admin/",auth), /试聊/);
  const list = await call("/api/management/customers", auth,{ q:"3141" });
  assert.equal(list.total,1);
  const customer = list.customers[0].ref;
  const view = await call("/api/management/customer",auth,{customer});
  assert.equal(view.customer.tail, "3141");
  assert.equal(view.context.订单.length,1);
  await call("/api/answer",auth,{customer,focus:"not-my-order"},409);
  const question = {customer,focus:view.choices[0].ref,question:"多大",mode:"auto"};
  const a = await call("/api/answer",{...auth,"x-trial-owner":"forged"},{...question,view:{context:"bogus"}});
  assert.equal(a.view.customer.name,"甲客户");
  assert.equal(a.view.context.订单[0].商品[0].规格,"5-7cm");
  assert.equal(calls.length,2);
  assert.equal(calls[1].headers["x-trial-owner"],calls[0].headers["x-trial-owner"]);
  assert.notEqual(calls[1].headers["x-trial-owner"],"forged");
  assert.equal(calls[1].headers.authorization,undefined);
  assert.equal(calls[1].headers.cookie,undefined);
  assert.equal(JSON.parse(calls[1].data).view.context.订单[0].商品[0].品种,"黄金吊");
  assert.doesNotMatch(calls[1].data,/甲客户|1234500|3141|DO_NOT_EXPOSE|real-id-hidden|PRIVATE_|测试供应商/);
  await app.pool.query("UPDATE app_state SET revision=revision+1, data=jsonb_set(data,'{products,0,size}',to_jsonb('8-9cm'::text))");
  const b = await call("/api/replay",auth,question);
  assert.equal(b.view.context.订单[0].商品[0].规格,"8-9cm");
  during = () => app.pool.query("UPDATE app_state SET revision=revision+1,data=jsonb_set(data,'{personnel,0,accountEnabled}','false'::jsonb)");
  await call("/api/answer",auth,question,403);
  const logs = calls.length;
  await call("/api/state",auth,null,401);
  await call("/session",bearer,{},401);
  assert.equal(calls.length,logs);
});
