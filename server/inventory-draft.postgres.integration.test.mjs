import test from "node:test";
import assert from "node:assert/strict";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";

const route = "/api/stock/adjustment-draft";
const addition = { id: "line-qa", subTankId: "tank-n", productId: "price-product", batchId: "batch-n",
  quantity: 1, status: "healthy", priceMode: "product", inDate: "2027-01-01", basePrice: 100 };
const edit = (prior, notes, line = addition) => ({
  action: "save", expectedVersion: prior?.version ?? null, draft: {
    id: prior?.id, siteId: "nanjing", activeSubTankId: "tank-n", notes,
    removeStockIds: [], additions: [line],
  },
});
const submit = draft => ({ upsert: [{ ...addition, id: "record-qa", siteId: "nanjing", code: "QA" }],
  expectedOperations: { "record-qa": "create" }, expectedBefore: {},
  adjustmentContext: { kind: "inventory_adjustment", siteId: "nanjing", draftId: draft.id,
    draftVersion: draft.version, removeStockIds: [], additionStockIds: ["record-qa"] } });
const discard = draft => ({ action: "delete", expectedVersion: draft.version, draft: { id: draft.id, siteId: draft.siteId } });
const success = res => { assert.equal(res.status,200,res.body.error);return res.body.draft; };

test("stocktake drafts use Beijing days, survive concurrent windows and are consumed exactly once", async t => {
  const app = await startRosterFixture(t, undefined, Date.parse("2026-12-31T17:25:00Z"));
  const admin = await app.login(0), staff = await app.login(1);
  const request = body => app.request(route,admin,body);
  const core = async () => (await app.pool.query("SELECT md5((data - 'inventoryAdjustmentDrafts')::text) AS id FROM app_state WHERE id='main'")).rows[0].id;
  const before = await core();
  const first = success(await request(edit(null,"首次盘点")));
  assert.ok(first.version);
  assert.equal(success(await app.request(route,staff)),null);
  for (const inDate of ["2027-01-02", "2026-11-31"]) {
    assert.equal((await request(edit(first,"错日",{...addition,inDate}))).status,400);
  }
  const writes = await Promise.all(["窗口 A","窗口 B"].map(note=>request(edit(first,note))));
  assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
  const winner = success(writes.find(r=>r.status===200));
  assert.notEqual(winner.version, first.version);
  assert.equal((await request(discard(first))).status,409);
  assert.equal((await request(edit(null,"迟到的首次保存"))).status,409);
  assert.equal((await app.request("/api/stock/save",admin,submit(first))).status,409);
  assert.deepEqual(success(await request()),winner);
  assert.equal(await core(),before);
  const done = await app.request("/api/stock/save",admin,submit(winner));
  assert.equal(done.status,200,done.body.error);
  assert.equal(success(await request()),null);
  assert.equal((await request(edit(winner,"迟到的自动保存"))).status,409);
  assert.equal((await app.request("/api/stock/save",admin,submit(winner))).status,409);
  assert.equal(success(await request()),null);
  const {rows} = await app.pool.query("SELECT count(*)::int AS n FROM app_state, jsonb_array_elements(data->'stock') s WHERE s->>'id'='record-qa'");
  assert.equal(rows[0].n,1);
});

test("stocktake saves reject changed site access and stale deletes without modifying another draft", async t=>{
  const app=await startRosterFixture(t, undefined, Date.parse("2026-12-31T17:25:00Z"));
  const staff=await app.login(1), admin=await app.login(0);
  const saved=success(await app.request(route,staff,edit(null,"员工草稿")));
  const other=success(await app.request(route,admin,edit(null,"管理员草稿")));
  assert.equal((await app.request(route,admin,discard(saved))).status,409);
  assert.deepEqual(success(await app.request(route,admin)),other);
  await app.pool.query("UPDATE app_state SET data=jsonb_set(data,'{personnel,1,visibleSiteIds}', '[\"jiangyin\"]'::jsonb) WHERE id='main'");
  for (const body of [undefined, edit(saved,"修改"), discard(saved)]) {
    const res=await app.request(route,staff,body);
    assert.equal(res.status,403);
    assert.equal(res.body.draft,undefined);
  }
  assert.equal(success(await app.request(route,admin,discard(other))),null);
  assert.equal((await app.request(route,admin,edit(other,"误恢复"))).status,409);
  const {rows}=await app.pool.query("SELECT data->'inventoryAdjustmentDrafts' AS drafts FROM app_state WHERE id='main'");
  assert.deepEqual(rows[0].drafts,[saved]);
});

test("stocktake progress is isolated by employee and site through save, submit and clear; one legacy draft is preserved",async t=>{
  const prior={id:"legacy",siteId:"nanjing",createdBy:"member0",notes:"旧版南京",additions:[addition],removeStockIds:[],updatedAt:"2026-12-30T01:00:00Z"};
  const app=await startRosterFixture(t,f=>{ f.inventoryAdjustmentDrafts=[prior]; },Date.parse("2026-12-31T17:25:00Z"));
  const admin=await app.login(0), staff=await app.login(1);
  const read=(site,user=admin)=>app.request(route+"?siteId="+site,user);
  const write=body=>app.request(route,admin,body);
  assert.deepEqual(success(await read("nanjing")),prior);
  assert.equal(success(await read("jiangyin")),null);
  const otherSite=edit(null,"江阴进度",{...addition,batchId:"batch-j",subTankId:"tank-j"});
  Object.assign(otherSite.draft,{siteId:"jiangyin",activeSubTankId:"tank-j"});
  const jy=success(await write(otherSite));
  assert.equal((await read("jiangyin",staff)).status,403);
  assert.equal((await app.request(route,admin)).status,409);
  assert.equal((await write({action:"delete"})).status,409);
  assert.equal((await write({action:"save",draft:false})).status,400);
  const nj=success(await write({...edit(prior,"南京继续"),expectedVersion:prior.updatedAt}));
  assert.deepEqual(success(await read("jiangyin")),jy);
  assert.deepEqual(success(await read("nanjing")),nj);
  const employee=success(await app.request(route,staff,edit(null,"员工南京")));
  assert.equal((await app.request("/api/stock/save",admin,submit(nj))).status,200);
  assert.equal(success(await read("nanjing")),null);
  assert.deepEqual(success(await read("jiangyin")),jy);
  assert.equal(success(await write(discard(jy))),null);
  assert.deepEqual(success(await read("nanjing",staff)),employee);
  assert.equal(success(await read("jiangyin")),null);
});

test("reductions verify reviewed fish and clear only the submitting employee's site when sent for approval", async t => {
  const app = await startRosterFixture(t, f => {
    f.personnel[1].visibleSiteIds = ["nanjing", "jiangyin"];
    f.personnel[1].siteIds = ["nanjing", "jiangyin"];
  }, Date.parse("2026-12-31T17:25:00Z"));
  const staff = await app.login(1);
  const save = body => app.request(route, staff, body);
  const read = async site => success(await app.request(route + "?siteId=" + site, staff));
  const state = async () => (await app.pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data;
  const fish = (await state()).stock.find(item => item.id === "manual-equal");
  const jy = success(await save({action:"save", expectedVersion:null, draft:{
    siteId:"jiangyin", notes:"江阴待续", additions:[], removeStockIds:["PRIVATE_JY_FOLLOWER"],
  }}));
  const changes = {action:"save", expectedVersion:null, draft:{
    siteId:"nanjing", additions:[], removeStockIds:[fish.id], notes:"南京清点",
  }};
  for (const id of ["PRIVATE_JY_FOLLOWER","lost","no-such-item"]) {
    const invalid = await save({...changes,draft:{...changes.draft,removeStockIds:[id]}});
    assert.equal(invalid.status,400);
    assert.equal(await read("nanjing"),null);
  }
  const nj = success(await save(changes));
  const remove = (draft, ids) => ({
    expectedBefore: { [fish.id]: fish }, expectedOperations: { [fish.id]: "delete" },
    deleteIds: [fish.id], adjustmentContext: {kind:"inventory_adjustment", siteId:"nanjing",
      draftId:draft.id, draftVersion:draft.version, ...ids},
  });
  const submitStock = payload => app.request("/api/stock/save",staff,payload);
  const exact = {removeStockIds:[fish.id],additionStockIds:[]};
  const legacy = remove(nj, {});
  delete legacy.adjustmentContext.draftVersion;
  assert.equal((await submitStock(legacy)).status,409);
  const mixed = success(await save({ ...changes, expectedVersion: nj.version,
    draft: {...changes.draft,id:nj.id,additions:[addition]} }));
  assert.equal((await submitStock(remove(mixed,exact))).status,409);
  assert.deepEqual(await read("nanjing"),mixed);
  const current = success(await save({ ...changes, expectedVersion: mixed.version,
    draft:{ ...changes.draft, id:nj.id } }));
  assert.equal((await submitStock(remove(nj,exact))).status,409);
  const response = await submitStock(remove(current,exact));
  assert.equal(response.status,200,response.body.error);
  assert.equal(response.body.pendingApproval,true);
  assert.equal(await read("nanjing"),null);
  assert.deepEqual(await read("jiangyin"),jy);
  assert.equal((await submitStock(remove(current,exact))).status,409);
  const final = await state();
  assert.equal(final.approvalRequests.length,1);
  assert.ok(final.stock.some(item=>item.id===fish.id));
});
