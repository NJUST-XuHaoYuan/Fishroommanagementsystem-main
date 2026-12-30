import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";
import { maintenanceExpectedStockSnapshot } from "./maintenance-save-rules.mjs";
import { fishExitReasons, stopExitedFishWork } from "./maintenance-fish-exit.mjs";
import { applyMaintenanceWorkbenchAction, materializeMaintenancePlans } from "./maintenance-workbench.mjs";

const siteId="nanjing", now="2026-12-30T09:00:00";
const target={ targetType:"fish", stockItemId:"follower", siteId, title:"单鱼观察", type:"inspection" };
const nextDay="2026-12-31T09:00:00";
test("only confirmed exits affect the exact fish, never a reservation, bucket, temporary transfer or ambiguous identity",()=>{
  const stock=["sold","bucket","transfer","gone","sent","duplicate","duplicate","another","waiting","returned"].map(id=>({id,siteId}));
  stock[0].sold=true; stock[1].offTankTreatment={bucketNo:"A"}; stock[2].tankTransfer={status:"in_transit"};
  stock[3].lost=true;stock[6].lost=true; Object.assign(stock[7], {lost:true,siteId:"jiangyin"});
  const reasons=fishExitReasons({stock,shipments:[{status:"outbound",itemStockIds:["sent"]},{status:"preparing",itemStockIds:["waiting"]}],
    orders:[{status:"completed",items:[{stockItemId:"returned",inventoryRemovedAt:now}]}]},siteId);
  assert.deepEqual([...reasons],[["gone","loss"],["sent","outbound"]]);
});
test("pause and cancellation keep started, completed, edited, unrelated and historical records and never revive on return",()=>{
  const plans=[{...target,id:"repeat",enabled:true,startDate:now.slice(0,10),frequency:"daily"}];
  const tasks=["pending","in_progress","completed","cancelled"].map((status,i)=>({...target,id:"t"+i,planId:"repeat",status}));
  tasks.push({...tasks[0],id:"rescheduled",stockItemId:"other"}, {...tasks[0],id:"another",siteId:"jiangyin"},
    {...tasks[0],id:"already",startedAt:now},{...tasks[0],id:"group",targetType:"group"});
  const initial={plans,tasks,handoffs:[{taskId:"t0"}],history:[{action:"create_task"}]};
  const reasons=new Map([["follower","loss"]]);
  const data=stopExitedFishWork(initial,siteId,reasons,now);
  assert.equal(initial.plans[0].enabled,true);
  assert.equal(data.plans[0].enabled,false);
  assert.equal(data.tasks[0].status,"cancelled");
  assert.match(data.tasks[0].reason,/报损/);
  assert.deepEqual(data.tasks.slice(1),tasks.slice(1));
  assert.equal(data.history.length,3);
  assert.deepEqual(data.history.at(-1),initial.history[0]);
  assert.deepEqual(data.handoffs, initial.handoffs);
  assert.equal(stopExitedFishWork(data,siteId,reasons,now),data);
  assert.equal(materializeMaintenancePlans(data,siteId,nextDay).data.tasks.length,tasks.length);
  const state={stock:[{id:"follower",siteId,lost:true,subTankId:"a"}],tankGroups:[{id:"g",siteId,subTanks:[{id:"a"}]}]};
  const enable=()=>applyMaintenanceWorkbenchAction(data,{action:"set_plan_enabled",planId:"repeat",enabled:true},{siteId,now:nextDay,state,account:{username:"operator"}});
  assert.throws(enable,/损耗/);
  state.stock[0].lost=false;
  const edited=applyMaintenanceWorkbenchAction(data,{action:"update_plan",planId:"repeat",plan:{type:"inspection",title:"观察",targetType:"fish",stockItemId:"follower",frequency:"daily"}},{siteId,now:nextDay,state,account:{username:"operator"}});
  assert.equal(edited.plans[0].enabled,false);
  assert.equal(materializeMaintenancePlans(enable(),siteId,nextDay).data.tasks.length,tasks.length+1);
});

test("PostgreSQL: departure and loss commit their own plan changes atomically, even without reopening the workbench", async t=>{
  const app=await startRosterFixture(t, f=>{
    f.shipments=[]; f.orders[0].items=f.orders[0].items.slice(0,1);
    f.orders[0].shippingFeeMode="collect";
  });
  const token=await app.login(0);
  const board=body=>app.request("/api/maintenance-workbench?siteId=nanjing",token,body);
  const read=async()=> (await app.pool.query("SELECT data,revision::int FROM maintenance_workbench_sites WHERE state_id='main' AND site_id='nanjing'")).rows[0];
  const response=await board({siteId,expectedRevision:0,clientMutationId:randomUUID(),action:"create_plan",
    plan:{title:"观察",type:"inspection",frequency:"daily"},
    targets:[{targetType:"fish",stockItemId:"follower"},{targetType:"fish",stockItemId:"follower-stale"},{targetType:"group",tankId:"group-n"}]});
  assert.equal(response.status,200,response.body.error);
  const initial=await read();assert.equal(initial.data.tasks.length,3);
  const outbound=()=> app.request("/api/shipments/outbound",token,{orderId:"o",selectedItemIds:["follower"],carrier:"顺丰",shipMethod:"express",shipDate:"2026-09-15"});
  await app.pool.query("ALTER TABLE maintenance_workbench_sites ADD CONSTRAINT reject_qa CHECK (revision <= 1)");
  const rejected=await outbound();assert.ok(rejected.status>=400);
  assert.deepEqual(await read(),initial);
  const core=async()=> (await app.pool.query("SELECT data FROM app_state WHERE id='main'")).rows[0].data;
  assert.equal((await core()).shipments.length,0);
  await app.pool.query("ALTER TABLE maintenance_workbench_sites DROP CONSTRAINT reject_qa");
  const sent=await outbound();assert.equal(sent.status,200,sent.body.error);
  const current=await read();assert.equal(current.revision,2);
  const task=current.data.tasks.find(item=>item.stockItemId==="follower");
  assert.equal(task.status,"cancelled");assert.match(task.reason,/出库/);
  assert.equal(current.data.plans.filter(item=>item.enabled).length,2);
  const old=await board({siteId,expectedRevision:1,clientMutationId:randomUUID(),action:"start_task",taskId:task.id});
  assert.equal(old.status,409);
  const fish=(await core()).stock.find(row=>row.id==="follower-stale");
  const mutation={mode:"loss",itemIds:[fish.id],expectedItems:[maintenanceExpectedStockSnapshot(fish)],lossProof:["/uploads/qa.jpg"],
    lossDate:"2026-09-15",lossReason:"测试",clientMutationId:randomUUID()};
  const loss=()=>app.request("/api/maintenance/save",token,mutation);
  await app.pool.query("ALTER TABLE maintenance_workbench_sites ADD CONSTRAINT reject_qa CHECK (revision <= 2)");
  assert.ok((await loss()).status>=400);
  assert.deepEqual(await read(),current);
  assert.equal((await core()).stock.find(item=>item.id===fish.id).lost,false);
  await app.pool.query("ALTER TABLE maintenance_workbench_sites DROP CONSTRAINT reject_qa");
  const lost=await loss(); assert.equal(lost.status,200,lost.body.error);
  assert.equal((await loss()).body.idempotent,true);
  const final=await read(); assert.equal(final.revision,3);
  assert.equal(final.data.plans.filter(row=>row.enabled).length,1);
  assert.equal(final.data.tasks.filter(row=>row.status==="cancelled").length,2);
  assert.match(final.data.tasks.find(row=>row.stockItemId===fish.id).reason,/报损/);
  assert.equal(final.data.history.filter(e=>e.action==="auto_pause_plan").length,2);
  assert.equal((await board()).body.revision,3);
});

test("upgrading a site reconciles past fish exits once, before generating today's tasks", async t => {
  const app = await startRosterFixture(t, f => { f.stock.push({ ...f.stock[0], id:"sent", sold:true }); });
  const admin = await app.login(0);
  const route = "/api/maintenance-workbench?siteId=nanjing";
  const load = async () => {
    const res = await app.request(route, admin);
    assert.equal(res.status,200,res.body.error);
    return res.body;
  };
  await load();
  const plans = ["lost","sent"].map((stockItemId,i) => ({
    ...target, stockItemId, enabled:true, id:"p"+i, startDate:"2026-01-01", frequency:"daily", dueTime:"08:00",
  }));
  const tasks = plans.map(plan=>({...target, stockItemId: plan.stockItemId, planId: plan.id,
    id:"task-"+plan.id, status:"pending", dueDate:"2026-01-01"}));
  const prior = { plans, tasks, history:[{id:"initial",action:"create_plan"}],handoffs:[],mutations:[] };
  await app.pool.query("UPDATE maintenance_workbench_sites SET data=$1::jsonb,revision=5 WHERE state_id='main' AND site_id='nanjing'", [JSON.stringify(prior)]);
  const first = await load();
  assert.equal(first.revision,6);
  assert.equal(first.plans.length,2);
  assert.equal(first.tasks.length,2);
  assert.equal(first.history.length,5);
  assert.equal(first.history.at(-1).id,"initial");
  assert.ok(first.plans.every(plan => !plan.enabled && plan.targetUnavailable));
  assert.ok(first.tasks.every(task => task.status==="cancelled" && task.cancelledBy==="system"));
  assert.match(first.plans[0].autoPauseReason,/报损/);
  assert.match(first.plans[1].autoPauseReason,/出库/);
  const second = await load();
  assert.deepEqual(second,first);
});
