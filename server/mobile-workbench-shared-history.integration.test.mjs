import assert from "node:assert/strict";
import test from "node:test";
import { startMutableRouteServer } from "./test-support/mutable-route-server.mjs";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./test-support/stock-pricing-fixture.mjs";
const ok = result => assert.equal(result.response.status,200,JSON.stringify(result.body));
async function setup(t, customize = () => {}) {
  const fixture=structuredClone(stockPricingFixture);customize(fixture.state);
  const server=await startMutableRouteServer(fixture);t.after(()=>server.stop());
  const token=await server.login("pricing-editor",PRICING_TEST_PASSWORD);
  return {...server,token,history:query=>server.request(`/api/mobile-maintenance/history?siteId=nanjing${query}`,{token}),
    condition:(details,expectedDetails,extra={})=>server.request("/api/bio-records/save",{token,body:{action:"saveDetails",stockItemId:"follower",details,expectedDetails,expectedSubTankId:"tank-n",...extra}})};
}

test("history pages expose all operators, no unauthorized site, and traverse every mixed record exactly once",async t=>{
 const s=await setup(t,state=>{
  state.logs=Array.from({length:45},(_,i)=>({id:`log-${String(i).padStart(3,"0")}`,siteId:"nanjing",tankGroupId:"group-n",date:`2026-11-${String(i%28+1).padStart(2,"0")}T10:00:00`,createdAt:"2099-01-01",operator:i%2?"other":"pricing-editor",action:"喂食",notes:`record-${i}`}));
  state.logs.push({...state.logs[0],id:"private-log",siteId:"jiangyin"});
  state.bioRecords=Array.from({length:21},(_,i)=>({id:`fish-${i}`,stockItemId:"follower",siteId:"nanjing",date:`2026-11-${String(i+1).padStart(2,"0")}T11:00:00`,operator:"other",text:"观察",photos:[],videos:[]}));
  state.waterQualityRecords=[{id:"water",siteId:"nanjing",tankGroupId:"group-n",measuredAt:"2026-11-28T12:00:00",operator:"other",values:[]}];
 });
 const ids=[];let offset=0;
 for(let i=0;i<15;i++){
  const r=await s.history(`&limit=7&offset=${offset}`);ok(r);assert.equal(r.body.total,67);
  const rows=[...r.body.logs,...r.body.bioRecords,...r.body.waterQualityRecords];assert(rows.length<=7);ids.push(...rows.map(r=>r.id));
  assert(!JSON.stringify(r.body).includes("private-log"));
  if(!r.body.hasMore){assert.equal(r.body.nextOffset,null);break;}
  assert.equal(r.body.nextOffset,offset+7);offset=r.body.nextOffset;
 }
 assert.equal(ids.length,67);assert.equal(new Set(ids).size,67);
 const empty=await s.history("&offset=100&limit=7");ok(empty);assert.equal(empty.body.total,67);assert.equal(empty.body.hasMore,false);
 for(const query of ["&offset=-1","&offset=Infinity","&stockItemId=follower&subTankId=tank-n","&stockItemId=PRIVATE_JY_FOLLOWER"])assert.notEqual((await s.history(query)).response.status,200);
});

test("single-fish history follows the authorized fish across prior sites and includes group treatment and immutable status changes",async t=>{
 const s=await setup(t,state=>{
  state.bioRecords=[
   {id:"old-fish",stockItemId:"follower",siteId:"jiangyin",date:"2026-10-01T10:00:00",operator:"retired",text:"转场前观察",photos:[],videos:[]},
   {id:"group-treatment",stockItemId:"follower",siteId:"nanjing",sourceType:"dailyLog",sourceLogId:"old-group",date:"2026-11-01T11:00:00",operator:"another",text:"缸组养护：下药",photos:[],videos:[]},
   {id:"private-fish",stockItemId:"PRIVATE_JY_FOLLOWER",siteId:"jiangyin",date:"2026-11-02T10:00:00",text:"PRIVATE"}];
  state.stockStatusHistory=[{id:"status-old",stockItemId:"follower",previousStatus:"feeding",status:"sick",changedAt:"2026-11-01T04:00:00Z",operator:"admin",siteId:"jiangyin"},
   {id:"order-private",stockItemId:"follower",eventType:"order_release",orderNo:"PRIVATE-FINANCE"}];
 });
 const r=await s.history("&stockItemId=follower&limit=2");ok(r);assert.equal(r.body.total,3);assert.equal(r.body.statusRecords.length,1);assert.equal(r.body.bioRecords[0].id,"group-treatment");
 assert.equal(r.body.statusRecords[0].previousFeeding,true);assert.equal(r.body.statusRecords[0].feeding,null);
 const older=await s.history("&stockItemId=follower&offset=2&limit=2");ok(older);assert.equal(older.body.bioRecords[0].id,"old-fish");assert.equal(older.body.bioRecords[0].operator,"retired");
 assert.doesNotMatch(JSON.stringify(r.body)+JSON.stringify(older.body),/PRIVATE-FINANCE|private-fish/);
});

test("independent health and feeding survive each other, journal authenticated actor, and reject stale same-health appetite writes",async t=>{
 const s=await setup(t);ok(await s.condition({healthStatus:"sick"},{status:"healthy",feeding:false}));
 let state=await s.readPersistedState();let fish=state.stock.find(r=>r.id==="follower");assert.equal(fish.status,"sick");assert.equal(fish.feeding,false);
 ok(await s.condition({feeding:true},{status:"sick",feeding:false},{operator:"forged"}));
 state=await s.readPersistedState();fish=state.stock.find(r=>r.id==="follower");assert.equal(fish.status,"sick");assert.equal(fish.feeding,true);
 assert.equal((await s.condition({feeding:false},{status:"sick",feeding:false})).response.status,409);
 ok(await s.condition({feeding:true},{status:"sick",feeding:false})); // safe retry, already applied
 assert.equal((await s.readPersistedState()).stockStatusHistory.length,2);
 ok(await s.condition({healthStatus:"healthy"},{status:"sick",feeding:true}));
 state=await s.readPersistedState();fish=state.stock.find(r=>r.id==="follower");assert.equal(fish.status,"feeding");assert.equal(fish.feeding,true);
 const history=await s.history("&stockItemId=follower");ok(history);assert.equal(history.body.statusRecords.length,3);
 assert(history.body.statusRecords.every(r=>r.operator==="pricing-editor" && Number.isFinite(Date.parse(r.changedAt))));
 const appetite=history.body.statusRecords.find(r=>r.previousStatus==="sick"&&r.status==="sick");assert.equal(appetite.previousFeeding,false);assert.equal(appetite.feeding,true);
});

test("unknown appetite remains unknown across health switch; legacy three-state edits stay consistent",async t=>{
 const s=await setup(t,state=>{state.stock=state.stock.map(r=>r.id==="follower"?{...r,status:"sick"}:r)});
 ok(await s.condition({healthStatus:"healthy"},{status:"sick",feeding:null}));
 let fish=(await s.readPersistedState()).stock.find(r=>r.id==="follower");assert.equal(fish.status,"healthy");assert.equal(fish.feeding,null);
 ok(await s.condition({feeding:false},{status:"healthy",feeding:null}));
 fish=(await s.readPersistedState()).stock.find(r=>r.id==="follower");assert.equal(fish.feeding,false);
 ok(await s.condition({status:"feeding"},{status:"healthy"}));fish=(await s.readPersistedState()).stock.find(r=>r.id==="follower");assert.equal(fish.feeding,true);
 ok(await s.condition({status:"sick"},{status:"feeding"}));fish=(await s.readPersistedState()).stock.find(r=>r.id==="follower");assert.equal(fish.feeding,true);
 ok(await s.condition({status:"healthy"},{status:"sick"}));fish=(await s.readPersistedState()).stock.find(r=>r.id==="follower");assert.equal(fish.feeding,false);
});

test("status changes enforce current tank, current edit permission, unavailable fish, typed values and complete expected state",async t=>{
 const s=await setup(t);
 assert.equal((await s.condition({feeding:true},{status:"healthy",feeding:false},{expectedSubTankId:"old-tank"})).response.status,409);
 assert.equal((await s.condition({feeding:true},{status:"healthy",feeding:false},{expectedSubTankId:undefined})).response.status,409);
 for(const details of [{feeding:"false"},{feeding:null},{healthStatus:"feeding"},{status:"feeding",feeding:true},{healthStatus:"sick",basePrice:123},{feeding:true,notes:"must-not-bypass"},{healthStatus:"healthy",code:"must-not-bypass"}])assert.equal((await s.condition(details,{status:"healthy",feeding:false})).response.status,400);
 assert.equal((await s.condition({feeding:true},{status:"healthy"})).response.status,409);
 for(const stockItemId of ["lost","shipment-shipped","PRIVATE_JY_FOLLOWER"])assert.notEqual((await s.condition({feeding:true},{status:"healthy",feeding:false},{stockItemId})).response.status,200);
 await s.patchTestPersonnel("pricing-editor",{permissions:{daily:{create:true,update:false,delete:false}}});
 assert.equal((await s.condition({feeding:true},{status:"healthy",feeding:false})).response.status,403);ok(await s.history(""));
 const state=await s.readPersistedState();assert.equal(state.stockStatusHistory,undefined);
});

test("text-only observation and treatment persist without media, and empty records are rejected",async t=>{
 const s=await setup(t);
 for(const [i,text] of ["【观察】摄食正常","【治疗】实际药物与剂量记录"].entries()){
  const body={action:"create",stockItemId:"follower",expectedSubTankId:"tank-n",record:{id:`text-${i}`,stockItemId:"follower",date:"2026-11-01T10:00:00",text,photos:[],videos:[]}};
  ok(await s.request("/api/bio-records/save",{token:s.token,body}));ok(await s.request("/api/bio-records/save",{token:s.token,body}));
 }
 const r=await s.history("&stockItemId=follower");ok(r);assert.equal(r.body.bioRecords.filter(r=>r.id.startsWith("text-")).length,2);
 const empty=await s.request("/api/bio-records/save",{token:s.token,body:{action:"create",stockItemId:"follower",expectedSubTankId:"tank-n",record:{id:"empty",date:"2026-11-01T10:00:00",text:" ",photos:[],videos:[]}}});assert.equal(empty.response.status,400);
});
