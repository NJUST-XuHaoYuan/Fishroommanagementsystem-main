import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { digest } from "./fish-gallery-core.mjs";

const path = "/api/fish-gallery";
const tags = { stage:"subadult",sex:"female",view:"side",lighting:"white" };
const generated = color => execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i",
  "color=c="+color+":s=320x240","-frames:v","1","-threads","1","-c:v","mjpeg","-f","image2pipe","pipe:1"]);
const img = "https://cdn.aquaml.com/core/creatures_wm/header/gallery-001.jpg";
const speciesId = "reef-1";
const raw = { id:speciesId, name:"蓝吊", scientificName:"Paracanthurus hepatus", commonNames:["蓝倒吊"],
  category:"刺尾鱼科", imageUrl:img, description:"绝不外露" };
const list = { action:"list", speciesId, includeImages:true };
const runtime = process.env.FISHROOM_GALLERY_TEST_RUNTIME;

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(),"gallery-test-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,digest(img)+".jpg"),generated("blue"));
  const app = await startRosterFixture(t, state => {
    state.species = [raw,{...raw,id:"reef-2",name:"另一种",imageUrl:"",scientificName:"Acanthurus sohal"},
      {...raw,id:"coral",imageUrl:"",category:"硬骨珊瑚"}];
    state.speciesCategoryMajorMap = { 刺尾鱼科:"marineFish",硬骨珊瑚:"coral" };
    state.personnel[1].permissions = { species:{ update:false } };
    Object.assign(state.personnel[3],{inventoryOnlySiteIds:["nanjing"],visibleSiteIds:[]});
  },undefined,{ galleryRuntime:runtime, galleryMirror:dir });
  const admin = await app.login(0);
  // This separate feature creates its own tables lazily on first access.
  assert.equal((await app.request("/api/fish-analysis/settings",admin)).status,200);
  const post = async (data,token=admin,headers={}) => {
    const r = await fetch(app.base+path,{ method:"POST",headers:{ origin:app.base,"content-type":"application/json",
      ...(token ? {authorization:"Bearer "+token}:{}), ...headers },body:JSON.stringify(data) });
    const body = await r.json();
    assert.doesNotMatch(JSON.stringify(body),/绝不外露|https:|PRIVATE_|DO_NOT_EXPOSE|embedding|image_hash|actor_id|pic":/);
    return { status:r.status,cache:r.headers.get("cache-control"), ...body };
  };
  const business = async () => (await app.pool.query(`SELECT revision,md5(data::text) AS digest,
    (SELECT count(*) FROM mini_fish_cases) AS cases,
    (SELECT count(*) FROM fish_analysis_events) AS charges FROM app_state`)).rows;
  return { app,post,business,admin };
}

test("gallery HTTP guards, cover labels, concurrent revision, idempotency, no catalogue or member mutations", {timeout:60000},async t => {
  const {app,post,business,admin} = await setup(t);
  const before = await business();
  assert.equal((await post(list,"")).status,401);
  for (const n of [1,3]) assert.equal((await post(list,await app.login(n))).status,403);
  assert.equal((await post(list,admin,{origin:"https://other.invalid"})).status,403);
  assert.equal((await post(list,admin,{"sec-fetch-site":"cross-site"})).status,403);
  assert.equal((await post({...list,speciesId:"coral"})).status,404);
  assert.equal((await post({ ...list,url:"https://other.invalid" })).status,400);
  assert.equal((await post({ action:"match",files:["bad"] })).status,400);
  assert.equal((await post({ action:"match",files:[] })).status,400);
  assert.equal((await post({ action:"find",query:"hepa" })).items[0].id,speciesId);
  const first = await post(list);
  assert.equal(first.status,200);
  assert.match(first.cache,/no-store/);
  assert.ok(first.items[0].primary && first.items[0].frame.startsWith("/9j/"));
  assert.equal((await post({action:"list",speciesId})).items[0].frame,undefined);
  assert.equal((await post({action:"preview",speciesId,photoId:first.items[0].photoId})).frame,first.items[0].frame);
  assert.equal((await post({action:"preview",speciesId:"reef-2",photoId:first.items[0].photoId})).status,404);
  assert.equal(first.items[0].revision,0);
  const base = { speciesId,binding:first.species.binding,photoId:first.items[0].photoId };
  const edit = { ...base,action:"edit",requestId:randomUUID(),revision:0,tags };
  assert.equal((await post({...edit,tags:{...tags,stage:"male"}})).status,400);
  assert.equal((await post({...edit,tags:{...tags,sex:"subadult"}})).status,400);
  const saved = await post(edit);
  assert.equal(saved.revision,1);
  assert.equal((await post(edit)).replayed,true);
  assert.equal((await post({...edit,tags:{...tags,sex:"male"}})).status,409);
  const tagged = await post({...list,filter:{stage:"subadult",sex:"female"}});
  assert.equal(tagged.total,1);
  assert.equal(tagged.counts.sex.female,1);
  assert.deepEqual(tagged.items[0].tags,tags);
  assert.equal((await post({...list,filter:{sex:"male"}})).total,0);
  const parallel = await Promise.all([0,1].map(() => post({...edit,revision:1,requestId:randomUUID()})));
  assert.deepEqual(parallel.map(r=>r.status).sort(),[200,409]);
  assert.equal((await post({...base,action:"remove",requestId:randomUUID(),revision:2})).status,400);
  assert.equal((await app.pool.query("SELECT count(*) FROM fish_gallery_events")).rows[0].count,"2");
  assert.deepEqual(await business(),before);
  await app.pool.query("UPDATE app_state SET data=jsonb_set(data,'{species,0,scientificName}',to_jsonb('Other species'::text))");
  assert.equal((await post({...edit,requestId:randomUUID(),revision:2})).status,409);
  const changed = await post(list);
  assert.equal(changed.items[0].revision,0);
  assert.notEqual(changed.items[0].photoId,edit.photoId);
  assert.equal((await post({...edit,requestId:randomUUID(),binding:changed.species.binding,
    photoId:changed.items[0].photoId})).revision,1);
  const gate = await app.pool.connect();
  try {
    await gate.query("BEGIN");
    await gate.query("SELECT id FROM app_state FOR UPDATE");
    const waiting = post({...edit,requestId:randomUUID(),binding:changed.species.binding,
      photoId:changed.items[0].photoId,revision:1});
    let blocked = false;
    for (let i=0; i<100; i++) {
      const { rows } = await gate.query("SELECT pid FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE OF app_state%'");
      if (rows.length) { blocked=true; break; }
      await gate.query("SELECT pg_stat_clear_snapshot()");
      await delay(25);
    }
    const {rows:[person]} = await gate.query("UPDATE app_state SET data=jsonb_set(data,'{personnel,0,accountEnabled}','false') RETURNING data->'personnel'->0->>'username' AS username");
    await gate.query("COMMIT");
    const denied = await waiting;
    assert.equal(person.username,"member0");
    assert.ok(blocked,"the request had passed initial authorization and was waiting for the state lock");
    assert.equal(denied.status,403);
    assert.equal((await app.pool.query("SELECT count(*) FROM fish_gallery_events")).rows[0].count,"3");
  } finally {await gate.query("ROLLBACK").catch(()=>{});gate.release();}
});

// Models are mounted off-repository. Run the real decoder + CPU worker when
// the pinned local assets are provided. The HTTP and SQL guards above always run.
if (runtime) test("gallery CPU retrieval, duplicate uploads, independent tags and immediate deletion", {timeout:120000},async t => {
  const {app,post,business} = await setup(t);
  const before = await business();
  const binding = (await post(list)).species.binding;
  const add = {action:"add",requestId:randomUUID(),speciesId,binding,tags,file:generated("cyan").toString("base64")};
  const r = await post(add);
  assert.equal(r.status,200,JSON.stringify(r));
  assert.equal((await post(add)).replayed,true);
  assert.equal((await post({...add,requestId:randomUUID()})).status,409);
  const other = (await post({...list,speciesId:"reef-2"})).species;
  assert.equal((await post({...add,speciesId:other.id,binding:other.binding,requestId:randomUUID()})).status,409);
  const second = await post({...add,file:generated("olive").toString("base64"),requestId:randomUUID()});
  assert.equal(second.status,200);
  assert.equal((await post({...list,filter:{stage:"subadult",sex:"female"}})).total,2);
  const match = { action:"match",files:[add.file,add.file],filter:{sex:"female"},includeImages:true };
  const compact = await post({...match,includeImages:false});
  assert.equal(compact.items[0].speciesId,speciesId);
  assert.equal("frame" in compact.items[0],false);
  assert.equal("families" in compact,false);
  assert.equal((await post({action:"preview",speciesId,photoId:compact.items[0].photoId})).status,200);
  const answer = await post(match);
  assert.equal(answer.frameCount,1);
  assert.equal(answer.compared,2);
  assert.equal(answer.items.length,1);
  assert.equal(answer.items[0].species.id,speciesId);
  assert.equal(answer.items[0].count,2);
  assert.deepEqual(answer.items[0].tags,tags);
  const id = { speciesId,binding,photoId:r.photoId,revision:1 };
  const edit = {action:"edit",...id,requestId:randomUUID(),tags:{...tags,sex:"male",stage:"adult"}};
  await app.pool.query("ALTER TABLE fish_gallery_events ADD CONSTRAINT rollback_check CHECK (action<>'edit')");
  assert.equal((await post(edit)).status,500);
  assert.equal((await post({...list,filter:{sex:"female"}})).total,2);
  await app.pool.query("ALTER TABLE fish_gallery_events DROP CONSTRAINT rollback_check");
  assert.equal((await post(edit)).revision,2);
  const remove = {action:"remove",...id,requestId:randomUUID()};
  assert.equal((await post(remove)).status,409);
  const current = {...remove,revision:2};
  assert.equal((await post(current)).status,200);
  assert.equal((await post(current)).replayed,true);
  assert.equal((await post({...match,filter:{sex:"male"}})).compared,0);
  assert.equal((await post(match)).compared,1);
  assert.deepEqual(await business(),before);
  assert.equal((await app.pool.query("SELECT count(*) FROM fish_gallery_events")).rows[0].count,"4");
  await app.pool.query("UPDATE app_state SET data=jsonb_set(data,'{species,0,scientificName}',to_jsonb('Other species'::text))");
  assert.equal((await post(match)).compared,0);
});
