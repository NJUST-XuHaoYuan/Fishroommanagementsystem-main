import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
import { stockFeeding, stockFeedingType, stockDiseaseNote } from "./stock-condition.mjs";
import { maintenanceExpectedStockSnapshot } from "./maintenance-save-rules.mjs";
import { buildStockMutationExpectation } from "./stock-mutation-relationships.mjs";

const ok = result => assert.equal(result.response.status, 200, JSON.stringify(result.body));
const conditionSnapshot = item => ({ status: item.status, feeding: stockFeeding(item), feedingType: stockFeedingType(item), diseaseNote: stockDiseaseNote(item) });
async function setup(t, customize = () => {}) {
  const fixture = structuredClone(stockPricingFixture); customize(fixture.state);
  const server = await startMutableRouteServer(fixture); t.after(server.stop);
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

test("disease note is optional; note-only writes persist with health, appetite and authenticated history", async t => {
  const s = await setup(t);
  ok(await s.condition({ healthStatus: "sick" }, conditionSnapshot(await s.fish())));
  assert.equal((await s.fish()).status, "sick"); assert.equal(stockDiseaseNote(await s.fish()), "");
  const before = conditionSnapshot(await s.fish());
  ok(await s.condition({ diseaseNote: "  尾鳍有白点，观察中  " }, before, { operator: "forged" }));
  ok(await s.condition({ diseaseNote: "尾鳍有白点，观察中" }, before));
  assert.equal((await s.readPersistedState()).stockStatusHistory.length, 2);
  assert.equal((await s.fish()).diseaseNote, "尾鳍有白点，观察中");
  ok(await s.condition({ feeding: true, feedingType: "虾肉" }, conditionSnapshot(await s.fish())));
  assert.equal((await s.fish()).diseaseNote, "尾鳍有白点，观察中"); assert.equal((await s.fish()).status, "sick");
  ok(await s.condition({ healthStatus: "healthy", diseaseNote: "" }, conditionSnapshot(await s.fish())));
  assert.equal((await s.fish()).diseaseNote, ""); assert.equal((await s.fish()).status, "feeding"); assert.equal((await s.fish()).feedingType, "虾肉");
  const history = await s.request("/api/stock/status-history?stockItemId=follower", { token: s.token }); ok(history);
  const edited = history.body.records.find(row => row.previousDiseaseNote === "" && row.diseaseNote === "尾鳍有白点，观察中");
  assert(edited); assert.equal(edited.previousStatus, "sick"); assert.equal(edited.status, "sick");
  assert.equal(edited.operator, "pricing-editor"); assert(edited.changedAt);
  assert(history.body.records.some(row => row.previousDiseaseNote === "尾鳍有白点，观察中" && row.diseaseNote === "" && row.status === "feeding"));
  const mobile = await s.request("/api/mobile-maintenance/history?siteId=nanjing&stockItemId=follower", { token: s.token }); ok(mobile);
  assert(mobile.body.statusRecords.some(row => row.id === edited.id && row.diseaseNote === "尾鳍有白点，观察中"));
});

test("disease note validation, expectations, tank and role checks reject writes without side effects", async t => {
  const s = await setup(t), before = conditionSnapshot(await s.fish());
  for (const diseaseNote of [null, 123, [], {}, "x".repeat(301)]) {
    assert.equal((await s.condition({ healthStatus: "sick", diseaseNote }, before)).response.status, 400);
  }
  assert.equal((await s.condition({ diseaseNote: "白点" }, before)).response.status, 400);
  assert.equal((await s.condition({ healthStatus: "healthy", diseaseNote: "白点" }, before)).response.status, 400);
  const { diseaseNote: _old, ...missing } = before;
  assert.equal((await s.condition({ healthStatus: "sick", diseaseNote: "白点" }, missing)).response.status, 409);
  assert.equal((await s.condition({ healthStatus: "sick", diseaseNote: "白点" }, before, { expectedSubTankId: "old" })).response.status, 409);
  assert.equal((await s.condition({ healthStatus: "sick", diseaseNote: "白点" }, before, { stockItemId: "PRIVATE_JY_FOLLOWER" })).response.status, 404);
  assert.equal((await s.readPersistedState()).stockStatusHistory, undefined);
  ok(await s.condition({ healthStatus: "sick", diseaseNote: "白点" }, before));
  await s.patchTestPersonnel("pricing-editor", { permissions: { daily: { update: false } } });
  assert.equal((await s.condition({ diseaseNote: "擦伤" }, conditionSnapshot(await s.fish()))).response.status, 403);
  assert.equal((await s.fish()).diseaseNote, "白点");
});

test("concurrent disease-note changes conflict and explicit empty clears annotation while retaining illness", async t => {
  const s = await setup(t, state => Object.assign(state.stock.find(item => item.id === "follower"), { status: "sick", diseaseNote: "白点", feeding: true, feedingType: "颗粒" }));
  const before = conditionSnapshot(await s.fish());
  const attempts = await Promise.all([s.condition({ diseaseNote: "尾鳍白点" }, before), s.condition({ diseaseNote: "体表白点" }, before)]);
  assert.deepEqual(attempts.map(r => r.response.status).sort(), [200, 409]);
  assert.equal((await s.readPersistedState()).stockStatusHistory.length, 1);
  ok(await s.condition({ diseaseNote: "   " }, conditionSnapshot(await s.fish())));
  assert.equal((await s.fish()).diseaseNote, ""); assert.equal((await s.fish()).status, "sick"); assert.equal((await s.fish()).feedingType, "颗粒");
});

test("batch preserves individual notes when omitted, applies shared notes atomically and clears on recovery", async t => {
  const s = await setup(t, state => {
    Object.assign(state.stock.find(item => item.id === "follower"), { status: "sick", diseaseNote: "白点", feeding: true, feedingType: "虾肉" });
    Object.assign(state.stock.find(item => item.id === "follower-stale"), { status: "healthy", feeding: false });
  });
  const items = async () => (await s.readPersistedState()).stock.filter(item => ["follower", "follower-stale"].includes(item.id));
  ok(await s.batch(await items(), { healthStatus: "sick" }, "disease-no-note"));
  assert.equal((await s.fish()).diseaseNote, "白点"); assert.equal((await s.fish("follower-stale")).diseaseNote, "");
  let before = await items();
  ok(await s.batch(before, { diseaseNote: "  观察体表  " }, "disease-note-batch"));
  const replay = await s.batch(before, { diseaseNote: "观察体表" }, "disease-note-batch"); ok(replay); assert.equal(replay.body.idempotent, true);
  assert((await items()).every(item => item.diseaseNote === "观察体表"));
  assert.equal((await s.batch(before, { diseaseNote: "不同备注" }, "disease-stale")).response.status, 409);
  ok(await s.batch(await items(), { feeding: true }, "disease-feeding"));
  assert((await items()).every(item => item.diseaseNote === "观察体表"));
  ok(await s.batch(await items(), { healthStatus: "healthy" }, "disease-recovered"));
  assert((await items()).every(item => item.diseaseNote === "" && item.status === "feeding"));
  const state = await s.readPersistedState();
  assert(state.stockStatusHistory.every(row => row.operator === "pricing-editor"));
  assert(state.bioRecords.some(row => row.text.includes("疾病（白点）") && row.text.includes("疾病（观察体表）")));
});

test("batch disease notes require current note snapshots and reject non-sick selections atomically", async t => {
  const s = await setup(t), item = await s.fish();
  for (const condition of [{ diseaseNote: "白点" }, { healthStatus: "healthy", diseaseNote: "白点" }, { diseaseNote: 1 }, { diseaseNote: "x".repeat(301) }]) {
    assert.equal((await s.batch([item], condition, `invalid-${Math.random().toString(36).slice(2)}`)).response.status, 400);
  }
  const expected = maintenanceExpectedStockSnapshot(item); delete expected.diseaseNote;
  const missing = await s.request("/api/maintenance/save", { token: s.token, body: {
    mode: "status", itemIds: [item.id], expectedItems: [expected], healthStatus: "sick", diseaseNote: "白点", clientMutationId: "missing-disease-note",
  } }); assert.equal(missing.response.status, 400);
  assert.equal((await s.readPersistedState()).stockStatusHistory, undefined);
});

test("legacy inventory saves and approvals preserve disease annotation and do not accept injected notes", async t => {
  const s = await setup(t, state => Object.assign(state.stock.find(item => item.id === "follower"), { status: "sick", diseaseNote: "白点", feeding: true, feedingType: "虾肉" }));
  const adminToken = await s.login("pricing-admin", PRICING_TEST_PASSWORD);
  const write = async (patch, token = adminToken) => {
    const state = await s.readPersistedState(), fish = { ...state.stock.find(item => item.id === "follower"), ...patch };
    const change = { upsert: [fish], deleteIds: [] };
    return s.request("/api/stock/save", { token, body: { ...change, ...buildStockMutationExpectation(state, change) } });
  };
  ok(await write({ diseaseNote: undefined, notes: "旧表单" })); assert.equal((await s.fish()).diseaseNote, "白点");
  ok(await write({ diseaseNote: "注入", notes: "更新其他字段" })); assert.equal((await s.fish()).diseaseNote, "白点");
  const approval = await write({ diseaseNote: "审批注入", status: "healthy" }, s.token); ok(approval); assert.equal(approval.body.pendingApproval, true);
  ok(await s.request("/api/approvals/stock", { token: adminToken, body: { requestId: approval.body.approvalRequestId, decision: "approve" } }));
  assert.equal((await s.fish()).diseaseNote, "");
  ok(await write({ status: "sick", diseaseNote: "旧界面注入新病例" })); assert.equal((await s.fish()).diseaseNote, "");
  assert((await s.readPersistedState()).stockStatusHistory.some(row => row.previousDiseaseNote === "白点" && row.diseaseNote === ""));
});

test("loss and inventory restoration retain the illness note and its prior history", async t => {
  const s = await setup(t, state => {
    state.personnel.find(p => p.username === "pricing-editor").permissions.lossRecords = { create: true };
  });
  ok(await s.condition({ healthStatus: "sick", diseaseNote: "体表白点" }, conditionSnapshot(await s.fish())));
  const fish = await s.fish();
  ok(await s.request("/api/maintenance/save", { token: s.token, body: {
    mode: "loss", itemIds: [fish.id], expectedItems: [maintenanceExpectedStockSnapshot(fish)],
    clientMutationId: "disease-loss", lossDate: "2026-11-01", lossReason: "待核实", lossProof: ["/uploads/loss.jpg"],
  } }));
  assert.equal((await s.fish()).lost, true); assert.equal((await s.fish()).diseaseNote, "体表白点");
  const history = await s.request("/api/mobile-maintenance/history?siteId=nanjing&stockItemId=follower", { token: s.token }); ok(history);
  assert(history.body.statusRecords.some(row => row.diseaseNote === "体表白点"));
  const adminToken = await s.login("pricing-admin", PRICING_TEST_PASSWORD), state = await s.readPersistedState();
  const change = { upsert: [{ ...state.stock.find(item => item.id === fish.id), lost: false }], deleteIds: [] };
  ok(await s.request("/api/stock/save", { token: adminToken, body: { ...change, ...buildStockMutationExpectation(state, change) } }));
  assert.equal((await s.fish()).lost, false); assert.equal((await s.fish()).diseaseNote, "体表白点");
});
