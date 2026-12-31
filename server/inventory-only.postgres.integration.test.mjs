import test from "node:test";
import assert from "node:assert/strict";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

test("inventory-only account sees live stock only, never general reads or writes", async t => {
  const { request, pool, login } = await startRosterFixture(t, f => {
    const sample = f.stock[0];
    f.stock = [
      { ...sample, notes: "PRIVATE_NOTE", sold: true, procurementSource: { receiptId: "PRIVATE_SOURCE" } },
      f.stock[2],
      { ...sample, id: "sent" },
      { ...sample, id: "lost", lost: true },
      { ...sample, id: "dead", entryDisposition: "arrival_dead" },
      { ...sample, id: "moving", tankTransfer: { status: "in_transit" } },
      { ...sample, id: "completed" },
      { ...sample, id: "ambiguous", subTankId: "duplicate" },
    ];
    for (const g of f.tankGroups) g.subTanks.push({ id: "duplicate", name: "PRIVATE_DUPLICATE" });
    f.orders.push({ id: "done", status: "completed", items: [{ stockItemId: "completed" }] });
    f.products[0].minReturnPrice = 91;
    f.products[0].notes = "PRIVATE_COST";
  }, undefined, { records: true });
  const admin = await login(0);
  const oldToken = await login(1);
  const state = "/api/state/slice?keys=stock,personnel,customers,orders";
  const endpoint = "/api/inventory/readonly";
  assert.equal((await request(state, oldToken)).status, 200);
  // Keep the fixture's previous write permissions to prove the scope wins.
  const scope = async patch => pool.query(
    "UPDATE app_state SET data=jsonb_set(data,'{personnel,1}',(data#>'{personnel,1}') || $1::jsonb) WHERE id='main'",
    [JSON.stringify(patch)]);
  await scope({ visibleSiteIds: [], inventoryOnlySiteIds: ["nanjing"], sessionVersion: 9 });
  assert.equal((await request(state, oldToken)).status, 401);
  assert.equal((await request(endpoint, "")).status, 401);
  const token = await login(1);
  const me = await request("/api/auth/me", token);
  assert.equal(me.body.account.inventoryOnly, true);
  assert.deepEqual(me.body.user.visibleSiteIds, ["nanjing"]);
  assert.ok(Object.values(me.body.account.permissions).every(p => Object.values(p).every(v => v === false)));
  const view = await request(endpoint + "?keys=customers,orders&siteId=jiangyin", token);
  assert.equal(view.status, 200);
  assert.match(view.cache, /no-store/);
  const { inventory } = view.body;
  assert.deepEqual(Object.keys(inventory).sort(), ["products", "sites", "species", "stock", "tankGroups"]);
  assert.deepEqual(inventory.stock.map(s => s.id), ["follower"]);
  assert.equal(inventory.stock[0].sold, true);
  assert.deepEqual(inventory.products.map(p => p.id), ["price-product"]);
  assert.doesNotMatch(JSON.stringify(view.body), /PRIVATE|cost|notes|batchId|DO_NOT_EXPOSE|minReturnPrice|procurementSource|customer|orderId|password/i);
  for (const path of [state, "/api/state", "/api/state/version", "/api/orders/my-tasks", "/api/schedule",
    "/api/notifications", "/api/stock/status-history", "/api/stock/transfer-slips/pdf", "/api/personnel/self-profile",
    "/api/customers/stored-value", "/api/finance", "/api/dashboard/summary", "/api/fish-analysis/settings",
    "/api/customers/mini-memberships/active", "/api/new-unregistered-module"]) {
    assert.equal((await request(path, token)).status, 403, path);
  }
  for (const path of [endpoint, "/api/auth/me", "/api/personnel/password", "/api/personnel/save", "/api/stock/change",
    "/api/maintenance/save", "/api/orders/create", "/api/state/patch", "/api/stock/adjustment-draft", "/api/personnel/permissions"]) {
    assert.equal((await request(path, token, {})).status, 403, path);
  }
  const adminState = await request(state, admin);
  assert.equal(adminState.status, 200);
  assert.match(JSON.stringify(adminState.body), /"inventoryOnly":true/);
  assert.doesNotMatch(JSON.stringify(adminState.body), /inventoryOnlySiteIds/);
  const override = await request("/api/personnel/permissions", admin, { id: "p1", permissions: {} });
  assert.equal(override.status, 400);
  assert.match(override.body.error, /仅查看库存/);
  await scope({ inventoryOnlySiteIds: [], visibleSiteIds: ["nanjing"] });
  assert.equal((await request(endpoint, token)).status, 401);
  const attempt = () => request("/api/auth/login", "", { username: "member1", password: PRICING_TEST_PASSWORD });
  assert.equal((await attempt()).status, 401);
  await scope({ inventoryOnlySiteIds: ["nanjing"], accessRole: "admin" });
  assert.equal((await attempt()).status, 401);
});
