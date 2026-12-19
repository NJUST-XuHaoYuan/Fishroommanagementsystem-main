import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";

function fixture() {
  const data = structuredClone(stockPricingFixture);
  Object.assign(data.state, {
    _publicCatalogPolicySchemaVersion: 1, publicCatalogPolicy: {}, orders: [], shipments: [],
    stock: data.state.stock.slice(0, 3),
    logs: [{ id: "tank-log", siteId: "nanjing", tankGroupId: "group-n", date: "2026-11-01T10:00:00",
      action: "换水", notes: "保留原记录", operator: "original", syncedStockItemIds: ["follower", "follower-stale"] }],
    bioRecords: [
      { id: "old-photo", siteId: "nanjing", stockItemId: "follower", date: "2026-10-30T10:00:00", text: "原照片", photos: ["/uploads/visible-old.jpg"], videos: [], sourceType: "manual", operator: "original" },
      { id: "new-video", siteId: "nanjing", stockItemId: "follower", date: "2026-11-02T10:00:00", text: "HIDDEN_PRIVATE_CONTENT", photos: [], videos: ["/uploads/hidden-video.mp4"], sourceType: "manual", operator: "original" },
      ...["follower", "follower-stale"].map(stockItemId => ({ id: `copy-${stockItemId}`, siteId: "nanjing", stockItemId, date: "2026-11-01T10:00:00", text: "缸组养护：换水", photos: [], videos: [], sourceType: "dailyLog", sourceLogId: "tank-log", operator: "original" })),
      { id: "jy-record", siteId: "jiangyin", stockItemId: "PRIVATE_JY_FOLLOWER", date: "2026-11-02T10:00:00", text: "江阴记录", photos: [], videos: [] },
    ],
  });
  return data;
}

async function setup(t, data = fixture()) {
  const s = await startMutableRouteServer(data); t.after(() => s.stop());
  const admin = await s.login("pricing-admin", PRICING_TEST_PASSWORD);
  const staff = await s.login("pricing-editor", PRICING_TEST_PASSWORD);
  const viewer = await s.login("pricing-viewer", PRICING_TEST_PASSWORD);
  return { ...s, admin, staff, viewer,
    save: (body, token = staff) => s.request("/api/maintenance-records/public-visibility", { token, body }),
    catalog: () => s.request("/api/public/catalog?siteId=all"),
    history: id => s.request(`/api/public/bio-records?stockItemId=${id}&siteId=all`),
  };
}
const ok = r => assert.equal(r.response.status, 200, JSON.stringify(r.body));
const hide = (recordId, kind = "bio") => ({ kind, recordId, hidden: true, expectedHidden: false });
const show = (recordId, kind = "bio") => ({ kind, recordId, hidden: false, expectedHidden: true });

test("hide keeps internal record/media intact, excludes public detail, uses older visible catalog media and refreshes cache", async t => {
  const s = await setup(t); const before = await s.readPersistedState();
  assert.equal((await s.catalog()).body.catalog.bioRecords.find(row => row.stockItemId === "follower").id, "new-video");
  ok(await s.history("follower"));
  const saved = await s.save(hide("new-video")); ok(saved);
  assert.deepEqual(saved.body.bioRecordUpdates, [{ id: "new-video", publicHidden: true }]);
  const after = await s.readPersistedState();
  assert.deepEqual(after.bioRecords, before.bioRecords.map(row => row.id === "new-video" ? { ...row, publicHidden: true } : row));
  for (const key of ["stock", "orders", "logs", "waterQualityRecords"]) assert.deepEqual(after[key], before[key]);
  assert.match(after.operationLogs[0].detail, /小程序隐藏单鱼维护记录/);
  const internal = await s.request("/api/bio-records?stockItemId=follower", { token: s.staff }); ok(internal);
  assert.equal(internal.body.bioRecords.find(row => row.id === "new-video").publicHidden, true);
  const catalog = await s.catalog(); ok(catalog);
  assert.equal(catalog.body.catalog.bioRecords.find(row => row.stockItemId === "follower").id, "old-photo");
  const detail = await s.history("follower"); ok(detail);
  assert.doesNotMatch(JSON.stringify({ catalog: catalog.body, detail: detail.body }), /HIDDEN_PRIVATE_CONTENT|hidden-video|new-video|publicHidden/);
  ok(await s.save(show("new-video")));
  assert.equal((await s.catalog()).body.catalog.bioRecords.find(row => row.stockItemId === "follower").id, "new-video");
  assert.equal((await s.history("follower")).body.bioRecords.some(row => row.id === "new-video"), true);
});

test("hiding a tank log hides all synced fish copies; legacy content edit retains flag and original author", async t => {
  const s = await setup(t); ok(await s.save(hide("tank-log", "daily")));
  let state = await s.readPersistedState();
  assert.equal(state.logs[0].publicHidden, true);
  assert.ok(state.bioRecords.filter(row => row.sourceLogId === "tank-log").every(row => row.publicHidden));
  assert.ok((await s.history("follower")).body.bioRecords.every(row => row.id !== "copy-follower"));
  const edited = { ...state.logs[0], notes: "后来补充的备注", publicHidden: false };
  ok(await s.request("/api/daily-logs/save", { token: s.staff, body: { log: edited } }));
  state = await s.readPersistedState();
  assert.equal(state.logs[0].publicHidden, true, "ordinary content save cannot unhide it");
  assert.ok(state.bioRecords.filter(row => row.sourceLogId === "tank-log").every(row => row.publicHidden));
  const fromFish = await s.save(show("copy-follower")); ok(fromFish);
  assert.equal(fromFish.body.kind, "daily"); assert.equal(fromFish.body.recordId, "tank-log");
  state = await s.readPersistedState();
  assert.equal(state.logs[0].publicHidden, false);
  assert.ok(state.bioRecords.filter(row => row.sourceLogId === "tank-log").every(row => row.publicHidden === false));
});

test("auth, update permission, site scope, malformed changes and duplicate identities cannot change visibility", async t => {
  const s = await setup(t); const before = await s.readPersistedState();
  assert.equal((await s.save(hide("new-video"), "")).response.status, 401);
  assert.equal((await s.save(hide("new-video"), s.viewer)).response.status, 403);
  assert.equal((await s.save(hide("jy-record"))).response.status, 403);
  for (const body of [{ ...hide("new-video"), hidden: "true" }, { ...hide("new-video"), expectedHidden: undefined },
    { ...hide("new-video"), kind: "water" }, { ...hide("new-video"), text: "changed" }, hide("missing")]) {
    assert.ok((await s.save(body)).response.status >= 400);
  }
  assert.deepEqual(await s.readPersistedState(), before);
  ok(await s.save(hide("jy-record"), s.admin));
});

test("visibility retries are idempotent, stale comparison fails, and ordinary timestamp edits keep hiding", async t => {
  const s = await setup(t); ok(await s.save(hide("new-video")));
  const before = await s.readPersistedState();
  const retry = await s.save(hide("new-video")); ok(retry); assert.equal(retry.body.idempotent, true);
  assert.deepEqual(await s.readPersistedState(), before);
  const stale = await s.save({ ...show("new-video"), expectedHidden: false });
  assert.equal(stale.response.status, 409); assert.equal(stale.body.code, "MAINTENANCE_VISIBILITY_STALE");
  const record = before.bioRecords.find(row => row.id === "new-video");
  ok(await s.request("/api/bio-records/save", { token: s.staff, body: { action: "updateTime", stockItemId: "follower", recordId: record.id,
    expectedRecord: record, record: { date: "2026-11-03T10:00:00" } } }));
  assert.equal((await s.readPersistedState()).bioRecords.find(row => row.id === record.id).publicHidden, true);
});

test("public newest-photo fallback cannot leak an individually hidden photo when latest visible record is video-only", async t => {
  const s = await setup(t); ok(await s.save(hide("old-photo")));
  const publicRecord = (await s.catalog()).body.catalog.bioRecords.find(row => row.stockItemId === "follower");
  assert.equal(publicRecord.id, "new-video"); assert.deepEqual(publicRecord.photos, []);
});

test("duplicate record IDs fail closed without overwriting either record", async t => {
  const data = fixture(); data.state.bioRecords.push({ ...data.state.bioRecords[0] });
  const s = await setup(t, data); const before = await s.readPersistedState();
  assert.equal((await s.save(hide("old-photo"))).response.status, 409);
  assert.deepEqual(await s.readPersistedState(), before);
});

test("generic legacy saves cannot erase hidden flags or edit hidden record content", async t => {
  const s = await setup(t); ok(await s.save(hide("tank-log", "daily")));
  const before = await s.readPersistedState();
  assert.equal((await s.request("/api/state", { token: s.admin, body: { data: { ...before, logs: [] } } })).response.status, 410);
  const legacyLogs = before.logs.map(({ publicHidden, ...rest }) => rest);
  ok(await s.request("/api/state/patch", { token: s.admin, body: { patch: { logs: legacyLogs }, basePatch: { logs: before.logs } } }));
  assert.deepEqual((await s.readPersistedState()).logs, before.logs);
  assert.equal((await s.request("/api/state/patch", { token: s.admin,
    body: { patch: { bioRecords: before.bioRecords.map(({ publicHidden, ...rest }) => rest) }, basePatch: { bioRecords: before.bioRecords } } })).response.status, 400);
  assert.deepEqual((await s.readPersistedState()).bioRecords, before.bioRecords);
});

test("a revoked account cannot use a previous login token to change public visibility", async t => {
  const s = await setup(t);
  await s.patchTestPersonnel("pricing-editor", { permissions: {} });
  const before = await s.readPersistedState();
  assert.equal((await s.save(hide("new-video"))).response.status, 403);
  assert.deepEqual(await s.readPersistedState(), before);
});

test("public catalog and history omit private fields, including cached media and legacy text, without changing staff records", async t => {
  const data = fixture();
  const snapshot = {
    tankGroupName: "PRIVATE_GROUP", subTankName: "PRIVATE_SUB", tankLocation: "PRIVATE_ROOM",
    tankGroupId: "group-n", subTankId: "tank-n", operator: "PRIVATE_STAFF",
  };
  data.state.stock[0].notes = "已开口；养护缸位：PRIVATE_SUB；操作人：PRIVATE_STAFF";
  Object.assign(data.state.bioRecords[1], snapshot, {
    text: "正常摄食；操作人：PRIVATE_STAFF；记录缸位：PRIVATE_ROOM / PRIVATE_GROUP / PRIVATE_SUB",
  });
  data.state.bioRecords.push({
    id: "legacy-move", siteId: "nanjing", stockItemId: "follower", date: "2026-11-01T12:30:00",
    text: "移缸：PRIVATE_ORIGIN → PRIVATE_DESTINATION", photos: [], videos: [],
  });
  const s = await setup(t, data);
  for (let i = 0; i < 2; i++) {
    const catalog = await s.catalog(); ok(catalog);
    const history = await s.history("follower"); ok(history);
    const fish = catalog.body.catalog.stock.find(row => row.id === "follower");
    assert.equal(fish.notes, "已开口");
    assert.equal(fish.siteId, "nanjing");
    const latest = catalog.body.catalog.bioRecords.find(row => row.stockItemId === fish.id);
    assert.equal(latest.text, "正常摄食");
    assert.equal(latest.videoCount, 1);
    assert.ok(latest.videos.length);
    assert.equal(history.body.bioRecords.find(row => row.id === latest.id).text, latest.text);
    assert.equal(history.body.bioRecords.find(row => row.id === "legacy-move").text, "养护环境调整");
    const care = history.body.bioRecords.find(row => row.id === "copy-follower");
    assert.equal(care.sourceType, "dailyCare");
    assert.equal(care.text, "换水");
    assert.doesNotMatch(JSON.stringify([catalog.body, history.body]), /PRIVATE_(?:SUB|GROUP|ROOM|STAFF|ORIGIN|DESTINATION|JY_TANK)|tankGroup|tankLocation|subTank|operator|操作人|缸位|缸组|移缸/);
  }
  const internal = await s.request("/api/bio-records?stockItemId=follower", { token: s.staff }); ok(internal);
  const record = internal.body.bioRecords.find(row => row.id === "new-video");
  for (const [key, value] of Object.entries(snapshot)) assert.equal(record[key], value, key);
  assert.equal(record.text, data.state.bioRecords[1].text);
});
