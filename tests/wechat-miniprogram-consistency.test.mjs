import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const load = async name => readFile(new URL("../wechat-miniprogram/utils/" + name + ".js", import.meta.url), "utf8");
const apiCode = await load("api");
const authCode = await load("customer-auth");
const catalogCode = await load("catalog");

function client() {
  const app = { globalData: { siteId: "all", apiBaseUrl: "https://example.test" } };
  const store = new Map();
  const requests = [];
  const wx = {
    request: opts => requests.push(opts),
    getStorageSync: key => store.get(key),
    setStorageSync: (key, value) => store.set(key, value),
    removeStorageSync: key => store.delete(key),
    login: ({ success }) => success({ code: "temporary" }),
  };
  function run(code, require) {
    const module = { exports: {} };
    vm.runInNewContext(code, { wx, module, getApp: () => app, require });
    return module.exports;
  }
  const api = run(apiCode, () => ({}));
  const auth = run(authCode, () => api);
  const catalog = run(catalogCode, () => api);
  const response = (data, statusCode = 200) => requests.shift().success({ data, statusCode });
  return { app, api, auth, catalog, requests, store, response };
}
const tag = "c".repeat(43);
const full = () => ({ ok: true, catalogTag: tag, catalog: { stock: [{ id: "fish", siteId: "nanjing" }] } });
const same = { ok: true, catalogTag: tag, unchanged: true };

test("public refresh always checks live visibility; no mutated, stale, cross-site or cross-origin response is reused", async () => {
  const { api, requests, response, app, store } = client();
  let p = api.fetchCatalog();
  assert.equal(requests[0].header["X-Fishroom-Catalog"], "check");
  response(full());
  (await p).stock[0].id = "page mutation";
  p = api.fetchCatalog();
  assert.equal(requests[0].header["X-Fishroom-Catalog"], tag);
  response(same);
  assert.equal((await p).stock[0].id, "fish");
  p = api.fetchCatalog();
  requests.shift().fail({ errMsg: "offline" });
  await assert.rejects(p, /offline/);
  p = api.fetchCatalog();
  assert.equal(requests[0].header["X-Fishroom-Catalog"], "check");
  response(same);
  await assert.rejects(p, /所在地/);
  p = api.fetchCatalog();
  response(full());
  await p;
  app.globalData.siteId = "jiangyin";
  p = api.fetchCatalog();
  assert.equal(requests[0].header["X-Fishroom-Catalog"], "check");
  response(full());
  await assert.rejects(p, /所在地/);
  app.globalData.siteId = "all";
  p = api.fetchCatalog();
  app.globalData.apiBaseUrl = "https://different.example.test";
  response(full());
  await assert.rejects(p, /所在地/);
  p = api.fetchCatalog();
  response({ ...full(), catalog: { stock: [] } });
  assert.equal((await p).stock.length, 0);
  p = api.fetchCatalog();
  response({ ...same, catalogTag: "other" });
  await assert.rejects(p, /所在地/);
  assert.equal(store.size, 0);
});

test("only the newest full refresh can supply the next tag, even when an older page resolves last", async () => {
  const { api, requests } = client();
  const old = api.fetchCatalog(), recent = api.fetchCatalog();
  const nextTag = "b".repeat(43);
  requests[1].success({ data: { ...full(), catalogTag: nextTag, catalog: { stock: [] } }, statusCode: 200 });
  await recent;
  requests[0].success({ data: full(), statusCode: 200 });
  await old;
  const p = api.fetchCatalog();
  assert.equal(requests[2].header["X-Fishroom-Catalog"], nextTag);
  requests[2].success({ data: { ...same, catalogTag: nextTag }, statusCode: 200 });
  assert.equal((await p).stock.length, 0);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const config = { ok: true, loginEnabled: true, privacyVersion: "2026-09-09" };
const identity = id => ({ ok: true, customer: { id }, token: "mfs_" + id.repeat(43), expiresAt: Date.now() + 60_000 });

test("a delayed logout, unauthorized response or account deletion cannot clear a newer login", async () => {
  for (const [deleted, statusCode] of [[false,200], [false,401], [true,200], [true,401]]) {
    const { auth, store, requests, response } = client();
    const signIn = async id => {
      const pending = auth.login(true);
      response(config);
      await tick();
      response(identity(id));
      await pending;
    };
    await signIn("a");
    const pending = auth.endSession(deleted);
    const previous = requests.shift();
    await signIn("b");
    previous.success({ statusCode, data: { ok: statusCode === 200 } });
    if (statusCode === 401 && deleted) await assert.rejects(pending);
    else await pending;
    assert.equal(Array.from(store.values())[0].customer.id, "b");
    const read = auth.currentCustomer();
    assert.equal(requests[0].header.Authorization, "Bearer " + identity("b").token);
    response(identity("b"));
    assert.equal((await read).id, "b");
  }
});

test("late login is not accepted for a different API base", async () => {
  const { auth, response, app, store } = client();
  const pending = auth.login(true);
  response(config);
  await tick();
  app.globalData.apiBaseUrl = "https://different.example.test";
  response(identity("a"));
  await assert.rejects(pending, /环境/);
  assert.equal(store.size, 0);
});

test("public grouping preserves row order and counts for nonstandard IDs and unknown major categories", () => {
  const { catalog } = client();
  const result = catalog.buildViewModel({
    species: [{ id: "constructor", category: "海水鱼", name: "鱼" }],
    speciesCategoryMajorMap: { 海水鱼: "removed-category" },
    products: [{ id: "__proto__", speciesId: "constructor", name: "鱼" }],
    stock: ["toString", "a", "b"].map(id => ({ id, productId: "__proto__", siteId: "nanjing" }))
  });
  assert.equal(result.productCards[0].specimenCount, 3);
  assert.equal(result.productCards[0].majorKey, "marineFish");
  assert.deepEqual(Array.from(result.specimens, row => row.id), ["toString", "a", "b"]);
});
