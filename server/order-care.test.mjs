import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createOrderCareHandler } from "./order-care.mjs";
import { resolveUniqueOrderMutationTarget } from "./order-shipment-mutation-targets.mjs";

const databaseUrl = process.env.ORDER_CARE_TEST_DATABASE_URL;
test("Care notes persist across refresh, edit independently and never change order state", { skip: !databaseUrl }, async t => {
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && /^\/order_care_test_[a-z0-9_]+$/.test(url.pathname));
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const stateId = randomUUID();
  t.after(async () => {
    try {
      await pool.query("DELETE FROM app_state WHERE id=$1", [stateId]);
      await pool.query("DELETE FROM order_care_memos WHERE state_id=$1", [stateId]);
    } finally { await pool.end(); }
  });
  const account = (id, accessRole = "staff") => ({ id, name: id, username: id, accessRole, accountEnabled: true });
  const owner = account("owner"), other = account("other"), admin = account("admin", "admin");
  const order = { id: "one", siteId: "nanjing", status: "completed", contactPersonnelId: owner.id,
    payments: [{ amount: 100 }], items: [{ stockItemId: "new", saleStockItemId: "original", price: 25, care: { fee: 999 } },
      { stockItemId: "second", price: 75 }] };
  const data = { orders: [order, { ...order, id: "elsewhere", siteId: "jiangyin" }, { ...order, id: "two", status: "pending" }],
    personnel: [owner, other, admin], stock: [{ id: "second", sold: true }], shipments: [], commissionLedgerV1: {} };
  await pool.query("CREATE TABLE IF NOT EXISTS app_state (id TEXT PRIMARY KEY, data JSONB NOT NULL)");
  await pool.query("INSERT INTO app_state VALUES ($1,$2::jsonb)", [stateId, JSON.stringify(data)]);
  const handler = createOrderCareHandler({ pool, stateId,
    readBody: req => JSON.stringify(req.body), sendJson: (_, res, status, json) => Object.assign(res, { status, ...json }),
    refreshAuth: (req, state) => { req.auth.account = state.personnel.find(p => p.id === req.user.id); },
    resolveOrder: (_, state, id) => {
      const target = resolveUniqueOrderMutationTarget(state, id);
      if (target.siteId !== "nanjing") throw Object.assign(new Error("wrong site"), { statusCode: 403 });
      return target;
    },
    hasPermission: (a, module, action) => module === "orders" && action === "update" && Boolean(a),
    nowInChina: () => "2026-12-24T12:33:00",
  });
  const call = async (body, user = owner, id = "one") => {
    const res = { setHeader() {} };
    const req = { auth: {}, user, method: body ? "POST" : "GET", body };
    await handler(req, res, new URL("https://example.test/api/orders/care" + (body ? "" : "?orderId=" + id)));
    return res;
  };
  const save = { action: "save", orderId: "one", stockItemId: "original", revision: "", clientMutationId: randomUUID(),
    expiresOn: "2021-01-01", used: 8, fee: 0, note: "仅备忘，可换 8 次", operator: "spoof" };
  assert.deepEqual((await call()).items, [{ stockItemId: "original", revision: "", fee: 999 }]);
  assert.equal((await call(undefined, owner, "elsewhere")).status, 403);
  assert.equal((await call(save, other)).status, 403);
  assert.equal((await call({ ...save, stockItemId: "absent" })).status, 400);
  const first = await call(save);
  assert.equal(first.status, 200);
  assert.equal(first.items[0].operator, "owner");
  assert.equal(first.items[0].used, 8);
  assert.equal(first.items[0].expiresOn, "2021-01-01");
  assert.equal(first.items[0].fee, 0);
  assert.deepEqual((await call(save)).items, first.items);
  assert.equal((await call({ ...save, note: "changed" })).status, 409);
  const revision = first.items[0].revision;
  const parallel = await Promise.all(["a","b"].map(note => call({ ...save, revision, note, clientMutationId: randomUUID() }, admin)));
  assert.deepEqual(parallel.map(res => res.status).sort(), [200, 409]);
  const latest = (await call()).items[0];
  assert.equal(latest.operator, "admin");
  const clear = await call({ ...save, action: "clear", revision: latest.revision, clientMutationId: randomUUID() });
  assert.equal(clear.items[0].cleared, true);
  assert.deepEqual((await call()).items, clear.items);
  assert.equal((await call({ ...save, clientMutationId: randomUUID() })).status, 409);
  assert.equal((await call({ action: "save", stockItemId: "second", orderId: "one", revision: "", clientMutationId: randomUUID() })).items.length, 2);
  assert.equal((await call({ ...save, orderId: "two", clientMutationId: randomUUID() })).status, 200);
  assert.deepEqual((await pool.query("SELECT data FROM app_state WHERE id=$1", [stateId])).rows[0].data, data);
});
