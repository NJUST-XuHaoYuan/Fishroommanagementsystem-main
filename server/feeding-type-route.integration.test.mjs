import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { stockFeeding, stockFeedingType } from "./stock-condition.mjs";
import { maintenanceExpectedStockSnapshot } from "./maintenance-save-rules.mjs";
import { buildStockMutationExpectation } from "./stock-mutation-relationships.mjs";

const ok = result => assert.equal(result.response.status, 200, JSON.stringify(result.body));
const conditionSnapshot = item => ({ status: item.status, feeding: stockFeeding(item), feedingType: stockFeedingType(item) });
async function setup(t, customize = () => {}) {
  const fixture = structuredClone(stockPricingFixture); customize(fixture.state);
  const server = await startMutableRouteServer(fixture); t.after(() => server.stop());
  const token = await server.login("pricing-editor", PRICING_TEST_PASSWORD);
  return { ...server, token,
    fish: async (id = "follower") => (await server.readPersistedState()).stock.find(item => item.id === id),
    condition: (details, expectedDetails, extra = {}) => server.request("/api/bio-records/save", { token, body: {
      action: "saveDetails", stockItemId: "follower", expectedSubTankId: "tank-n", details, expectedDetails, ...extra,
    } }),
    batch: (items, condition, clientMutationId) => server.request("/api/maintenance/save", { token, body: {
      mode: "status", itemIds: items.map(item => item.id), expectedItems: items.map(maintenanceExpectedStockSnapshot),
      ...condition, clientMutationId, operator: "forged",
    } }),
  };
}

test("feeding type is optional, persists independently from health, and type-only edits journal before/after with authenticated actor", async t => {
  const s = await setup(t, state => { Object.assign(state.stock.find(item => item.id === "follower"), { status: "sick", feeding: false }); });
  let before = conditionSnapshot(await s.fish());
  ok(await s.condition({ feeding: true }, before)); // type is not required
  assert.equal((await s.fish()).status, "sick"); assert.equal(stockFeedingType(await s.fish()), "");
  before = conditionSnapshot(await s.fish());
  const changed = { feedingType: "  虾肉 / 颗粒  " };
  ok(await s.condition(changed, before, { operator: "forged" }));
  ok(await s.condition(changed, before)); // retry does not append duplicate history
  assert.equal((await s.readPersistedState()).stockStatusHistory.length, 2);
  assert.equal((await s.fish()).feedingType, "虾肉 / 颗粒"); assert.equal((await s.fish()).status, "sick");
  ok(await s.condition({ healthStatus: "healthy" }, conditionSnapshot(await s.fish())));
  assert.equal((await s.fish()).feedingType, "虾肉 / 颗粒"); assert.equal((await s.fish()).status, "feeding");
  ok(await s.condition({ feeding: false }, conditionSnapshot(await s.fish())));
  assert.equal((await s.fish()).feedingType, ""); assert.equal((await s.fish()).feeding, false);
  const history = await s.request("/api/stock/status-history?stockItemId=follower", { token: s.token }); ok(history);
  const typeOnly = history.body.records.find(row => row.previousFeeding === true && row.previousFeedingType === "" && row.feedingType === "虾肉 / 颗粒");
  assert(typeOnly); assert.equal(typeOnly.previousStatus, "sick"); assert.equal(typeOnly.status, "sick");
  assert.equal(typeOnly.operator, "pricing-editor"); assert.equal(typeOnly.operatorName, "价格测试editor");
  assert(history.body.records.some(row => row.previousFeedingType === "虾肉 / 颗粒" && row.feedingType === "" && row.feeding === false));
  const mobile = await s.request("/api/mobile-maintenance/history?siteId=nanjing&stockItemId=follower", { token: s.token }); ok(mobile);
  assert.equal(mobile.body.statusRecords.length, 4);
  assert(mobile.body.statusRecords.some(row => row.id === typeOnly.id && row.feedingType === "虾肉 / 颗粒"));
});

test("feeding-type writes reject invalid values, missing/stale expectations, wrong tank and unauthorized actors without writing", async t => {
  const s = await setup(t);
  const initial = conditionSnapshot(await s.fish());
  for (const feedingType of [123, null, [], {}, "x".repeat(101)]) {
    const result = await s.condition({ feeding: true, feedingType }, initial);
    assert.equal(result.response.status, 400, JSON.stringify(result.body));
  }
  assert.equal((await s.condition({ feedingType: "虾肉" }, initial)).response.status, 400);
  assert.equal((await s.condition({ feeding: false, feedingType: "虾肉" }, initial)).response.status, 400);
  assert.equal((await s.condition({ feeding: true, feedingType: "虾肉" }, { status: "healthy", feeding: false })).response.status, 409);
  assert.equal((await s.condition({ feeding: true, feedingType: "虾肉" }, initial, { expectedSubTankId: "old-tank" })).response.status, 409);
  assert.equal((await s.condition({ feeding: true, feedingType: "虾肉" }, initial, { stockItemId: "PRIVATE_JY_FOLLOWER" })).response.status, 404);
  assert.equal((await s.readPersistedState()).stockStatusHistory, undefined);
  ok(await s.condition({ feeding: true, feedingType: "虾肉" }, initial));
  assert.equal((await s.condition({ feedingType: "海苔" }, { status: "feeding", feeding: true, feedingType: "颗粒" })).response.status, 409);
  await s.patchTestPersonnel("pricing-editor", { permissions: { daily: { create: true, update: false } } });
  assert.equal((await s.condition({ feedingType: "海苔" }, conditionSnapshot(await s.fish()))).response.status, 403);
  assert.equal((await s.fish()).feedingType, "虾肉");
});

test("concurrent type-only edits cannot overwrite each other and explicit empty clears only type", async t => {
  const s = await setup(t, state => { Object.assign(state.stock.find(item => item.id === "follower"), { status: "sick", feeding: true, feedingType: "虾肉" }); });
  const before = conditionSnapshot(await s.fish());
  const results = await Promise.all([s.condition({ feedingType: "颗粒" }, before), s.condition({ feedingType: "海苔" }, before)]);
  assert.deepEqual(results.map(result => result.response.status).sort(), [200, 409]);
  assert.equal((await s.readPersistedState()).stockStatusHistory.length, 1);
  ok(await s.condition({ feedingType: "  " }, conditionSnapshot(await s.fish())));
  const fish = await s.fish(); assert.equal(fish.feeding, true); assert.equal(fish.status, "sick"); assert.equal(fish.feedingType, "");
});

test("batch independent health and appetite preserve individual types, can change only types, and replay safely", async t => {
  const s = await setup(t, state => {
    Object.assign(state.stock.find(item => item.id === "follower"), { status: "sick", feeding: true, feedingType: "虾肉" });
    Object.assign(state.stock.find(item => item.id === "follower-stale"), { status: "healthy", feeding: false });
  });
  const items = async () => (await s.readPersistedState()).stock.filter(item => ["follower", "follower-stale"].includes(item.id));
  let before = await items();
  ok(await s.batch(before, { feeding: true }, "types-feed"));
  assert.equal((await s.fish()).feedingType, "虾肉"); assert.equal((await s.fish()).status, "sick");
  assert.equal((await s.fish("follower-stale")).feedingType, "");
  assert.equal((await s.readPersistedState()).stockStatusHistory.length, 1);
  before = await items();
  ok(await s.batch(before, { feedingType: "  颗粒  " }, "types-change"));
  const replay = await s.batch(before, { feedingType: "颗粒" }, "types-change"); ok(replay); assert.equal(replay.body.idempotent, true);
  assert((await items()).every(item => item.feedingType === "颗粒"));
  assert.equal((await s.readPersistedState()).stockStatusHistory.length, 3);
  assert.equal((await s.batch(before, { feedingType: "海苔" }, "types-stale")).response.status, 409);
  ok(await s.batch(await items(), { healthStatus: "sick" }, "types-health"));
  assert((await items()).every(item => item.feedingType === "颗粒" && item.feeding && item.status === "sick"));
  ok(await s.batch(await items(), { feeding: false }, "types-close"));
  assert((await items()).every(item => item.feedingType === "" && item.feeding === false && item.status === "sick"));
  const state = await s.readPersistedState(); assert.equal(state.stockStatusHistory.length, 6);
  assert(state.stockStatusHistory.every(row => row.operator === "pricing-editor"));
  assert(state.bioRecords.some(row => /开口（虾肉） →.*开口（颗粒）/.test(row.text)));
});

test("batch rejects ambiguous or unguarded type intent and health-only preserves unknown appetite", async t => {
  const s = await setup(t, state => { state.stock.find(item => item.id === "follower").status = "sick"; });
  const item = await s.fish();
  for (const condition of [{ targetStatus: "feeding", feeding: true }, { feeding: "true" }, { feedingType: 12 }, { feeding: false, feedingType: "虾肉" }, { feedingType: "虾肉" }]) {
    assert.equal((await s.batch([item], condition, `invalid-${Math.random().toString(36).slice(2)}`)).response.status, 400);
  }
  const expected = maintenanceExpectedStockSnapshot(item); delete expected.feedingType;
  const missing = await s.request("/api/maintenance/save", { token: s.token, body: {
    mode: "status", itemIds: [item.id], expectedItems: [expected], feeding: true, feedingType: "虾肉", clientMutationId: "missing-type",
  } }); assert.equal(missing.response.status, 400);
  ok(await s.batch([item], { healthStatus: "healthy" }, "unknown-appetite"));
  assert.equal((await s.fish()).feeding, null); assert.equal((await s.fish()).feedingType, "");
});

test("legacy inventory saves and approvals cannot erase or inject feeding type", async t => {
  const s = await setup(t, state => { Object.assign(state.stock.find(item => item.id === "follower"), { status: "sick", feeding: true, feedingType: "虾肉" }); });
  const adminToken = await s.login("pricing-admin", PRICING_TEST_PASSWORD);
  const write = async (patch, token = adminToken) => {
    const state = await s.readPersistedState();
    const fish = { ...state.stock.find(item => item.id === "follower"), ...patch };
    const change = { upsert: [fish], deleteIds: [] };
    return s.request("/api/stock/save", { token, body: { ...change, ...buildStockMutationExpectation(state, change) } });
  };
  ok(await write({ feedingType: undefined, notes: "legacy form" }));
  assert.equal((await s.fish()).feedingType, "虾肉");
  ok(await write({ feedingType: "stale injection", feeding: false, notes: "new notes" }));
  assert.equal((await s.fish()).feedingType, "虾肉"); assert.equal((await s.fish()).feeding, true);
  const approval = await write({ feedingType: "stale", status: "feeding" }, s.token); ok(approval); assert.equal(approval.body.pendingApproval, true);
  ok(await s.request("/api/approvals/stock", { token: adminToken, body: { requestId: approval.body.approvalRequestId, decision: "approve" } }));
  assert.equal((await s.fish()).feedingType, "虾肉");
  ok(await write({ status: "healthy" }));
  assert.equal((await s.fish()).feedingType, "");
  const state = await s.readPersistedState(); assert.equal(state.stockStatusHistory.length, 2);
  assert.equal(state.stockStatusHistory.at(-1).previousFeedingType, "虾肉");
});
