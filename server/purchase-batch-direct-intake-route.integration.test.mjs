import test from 'node:test';
import assert from 'node:assert/strict';
import { startMutableRouteServer } from './test-support/mutable-route-server.mjs';
import { normalizeDirectIntakeInput, planBatchDirectIntake } from './purchase-batch-direct-intake.mjs';
import { stockPricingFixture, PRICING_TEST_PASSWORD } from './test-support/stock-pricing-fixture.mjs';
const ok = r => assert.equal(r.response.status,200,JSON.stringify(r.body));
const rejected = r => assert.ok(r.response.status>=400&&r.response.status<500,JSON.stringify(r.body));
async function setup(t) {
 const fixture=structuredClone(stockPricingFixture);
 fixture.state.personnel.find(p=>p.id==='pricing-editor').permissions.lossRecords={create:true,update:true,delete:false};
 const s=await startMutableRouteServer(fixture);t.after(s.stop);const tokens={};
 for(const role of ['admin','editor','viewer'])tokens[role]=await s.login(`pricing-${role}`,PRICING_TEST_PASSWORD);
 const create={siteId:'nanjing',batchId:'direct-new',expectedRevision:0,clientMutationId:'direct-create-one',mode:'draft',batch:{batchNo:'DIRECT-NEW',supplier:'到货现场',arrivalDate:'2026-09-01'},procurement:{schemaVersion:1,currency:'CNY',lines:[],boxes:[],fees:{internationalFreight:0,documentFee:0,domesticFreight:0,miscFee:0,importTax:0}}};
 const save=(body,role='admin')=>s.request('/api/batches/save',{body,token:tokens[role]});ok(await save(create,'editor'));
 const get=()=>s.request('/api/batches/receiving?siteId=nanjing&batchId=direct-new',{token:tokens.editor});
 const post=(body,role='editor')=>s.request('/api/batches/receive',{body,token:tokens[role]});
 const body=(overrides={})=>({siteId:'nanjing',batchId:'direct-new',mode:'direct',disposition:'live',expectedRevision:0,expectedCostingRevision:1,clientMutationId:'direct-intake-one',date:'2026-09-02',entries:[{productId:'price-product',boxNo:'A1',quantity:2,subTankId:'tank-n'}],proofPhotos:[],notes:'现场到货',...overrides});
 const costing=(batch,overrides={})=>({...create,batch:create.batch,expectedRevision:batch.costingRevision,expectedReceivingRevision:batch.receiving.revision,clientMutationId:'direct-confirm-one',mode:'confirm',procurement:{...batch.procurement,lines:batch.procurement.lines.map(l=>({...l,unitPrice:20,unitPricePending:false})),boxes:batch.procurement.boxes.map((b,i)=>({...b,weightKg:(i+1)*10,items:b.items.map(it=>({...it,weightPercent:100}))})),fees:{internationalFreight:90,documentFee:6,domesticFreight:0,miscFee:0,importTax:3}},...overrides});
 return {...s,tokens,save,get,post,body,create,costing};
}
test('create empty batch then directly receive living fish before prices, box weights or allocation',async t=>{
 const s=await setup(t);const before=await s.readPersistedState();const snapshot=await s.get();ok(snapshot);assert.equal(snapshot.body.directIntakeAllowed,true);assert.equal(snapshot.body.batch.intakeMode,'direct');
 const r=await s.post(s.body());ok(r);assert.equal(r.body.stockItems.length,2);assert.equal(r.body.summary.stockedQuantity,2);assert.equal(r.body.summary.pendingQuantity,0);
 for(const item of r.body.stockItems){assert.equal(item.lost,false);assert.equal(item.subTankId,'tank-n');assert.equal(item.procurementCostSnapshot,undefined);assert.equal(item.procurementSource.lineId,r.body.batch.procurement.lines[0].id);}
 assert.equal(r.body.batch.procurement.status,'draft');assert.equal(r.body.batch.procurement.lines[0].unitPricePending,true);assert.equal(r.body.batch.totalCost,undefined);assert.equal(r.body.batch.procurement.freightAllocationMode,'box_weight');
 assert.equal(r.body.costingRevision,2);assert.equal(r.body.revision,1);
 const state=await s.readPersistedState();assert.deepEqual(state.orders,before.orders);assert.deepEqual(state.products,before.products);
 const reopened=await s.get();ok(reopened);assert.equal(reopened.body.summary.stockedQuantity,2);assert.equal(reopened.body.directIntakeAllowed,true);
});
test('arrival deaths are recorded separately with mandatory photo and never enter tank; all costs assigned after confirmation',async t=>{
 const s=await setup(t);ok(await s.post(s.body()));
 const dead=s.body({clientMutationId:'direct-death-two',expectedRevision:1,expectedCostingRevision:2,disposition:'arrival_dead',entries:[{productId:'price-product',boxNo:'B2',quantity:1}],proofPhotos:['/uploads/death.jpg'],reason:''});
 const r=await s.post(dead);ok(r);assert.equal(r.body.stockItems[0].lost,true);assert.equal(r.body.stockItems[0].subTankId,'');assert.equal(r.body.stockItems[0].neverEnteredTank,true);assert.equal(r.body.stockItems[0].procurementCostSnapshot,undefined);assert.equal(r.body.lossRecords.length,1);assert.equal(r.body.bioRecords.length,1);
 assert.equal(r.body.batch.stockedCount,2);assert.equal(r.body.batch.arrivalLossCount,1);assert.equal(r.body.batch.procurement.lines[0].quantity,3);
 const before=await s.readPersistedState();const staff=await s.save(s.costing(r.body.batch),'editor');assert.equal(staff.response.status,403);assert.deepEqual(await s.readPersistedState(),before);
 const pending=s.costing(r.body.batch);pending.procurement.lines[0].unitPricePending=true;rejected(await s.save(pending));
 const saved=await s.save(s.costing(r.body.batch));ok(saved);assert.equal(saved.body.stockCostUpdates.length,3);assert.equal(saved.body.batch.totalCost,159);assert.equal(saved.body.recalculationSummary.status,'recalculated');
 const state=await s.readPersistedState(),fish=state.stock.filter(item=>item.batchId==='direct-new');assert.equal(fish.reduce((n,i)=>n+i.procurementCostSnapshot.totalCents,0),15900);
 assert.deepEqual(fish.map(({procurementCostSnapshot,...item})=>item),before.stock.filter(i=>i.batchId==='direct-new'));
 const live=fish.filter(i=>!i.lost);assert.equal(live.reduce((n,i)=>n+i.procurementCostSnapshot.internationalFreightCents,0),3000);assert.equal(fish.find(i=>i.lost).procurementCostSnapshot.internationalFreightCents,6000);
 assert.equal(saved.body.batch.costRevisions.at(-1).fishChanges.length,3);assert(saved.body.batch.costRevisions.at(-1).fishChanges.every(c=>c.before===null));
 const after=await s.get();assert.equal(after.body.directIntakeAllowed,false);assert.match(after.body.directIntakeBlockedReason,/成本已确认/);
 const confirmedState=await s.readPersistedState();const downgrade=await s.save(s.costing(saved.body.batch,{mode:'draft',clientMutationId:'cannot-downgrade-confirmed'}));assert.equal(downgrade.response.status,409);assert.equal(downgrade.body.code,'BATCH_COSTING_CONFIRMED_REQUIRED');assert.deepEqual(await s.readPersistedState(),confirmedState);
 rejected(await s.post(s.body({expectedRevision:2,expectedCostingRevision:saved.body.batch.costingRevision,clientMutationId:'after-confirm-direct'})));
});
test('direct receipt retry is idempotent; stale and concurrent registration cannot silently duplicate fish',async t=>{
 const s=await setup(t),body=s.body();ok(await s.post(body));const state=await s.readPersistedState();const retry=await s.post(body);ok(retry);assert.equal(retry.body.replayed,true);assert.deepEqual(await s.readPersistedState(),state);
 rejected(await s.post({...body,notes:'changed'}));rejected(await s.post({...body,clientMutationId:'stale-direct-other'}));assert.deepEqual(await s.readPersistedState(),state);
 const fresh=s.body({clientMutationId:'direct-concurrent-a',expectedRevision:1,expectedCostingRevision:2});const results=await Promise.all([s.post(fresh),s.post({...fresh,clientMutationId:'direct-concurrent-b'})]);assert.equal(results.filter(r=>r.response.status===200).length,1);assert.equal(results.filter(r=>r.response.status===409).length,1);
 assert.equal((await s.get()).body.summary.stockedQuantity,4);
});
test('direct input cannot forge costs or identifiers, mix alive and dead, cross sites, or bypass permission',async t=>{
 const s=await setup(t),state=await s.readPersistedState();assert.equal((await s.post(s.body(),'viewer')).response.status,403);
 for(const change of [{entries:[{productId:'missing',boxNo:'A1',quantity:1,subTankId:'tank-n'}]},{entries:[{productId:'price-product',boxNo:'A1',quantity:1,subTankId:'tank-j'}]},{entries:[{productId:'price-product',boxNo:'',quantity:1,subTankId:'tank-n'}]},{entries:[{productId:'price-product',boxNo:'A1',quantity:1,subTankId:'tank-n',procurementCostSnapshot:{totalCents:1}}]},{disposition:'arrival_dead',entries:[{productId:'price-product',boxNo:'A1',quantity:1}]},{disposition:'arrival_dead',entries:[{productId:'price-product',boxNo:'A1',quantity:1,subTankId:'tank-n'}],proofPhotos:['/uploads/death.jpg']},{date:'2026-08-31'},{batchId:'batch-n'}])rejected(await s.post(s.body(change)));
 assert.deepEqual(await s.readPersistedState(),state);
});
test('admin may save incomplete draft purchase data after intake without manufacturing per-fish costs',async t=>{
 const s=await setup(t);const receive=await s.post(s.body());ok(receive);const batch=receive.body.batch;
 const draft=s.costing(batch,{mode:'draft',clientMutationId:'direct-save-draft'});draft.procurement.boxes[0].weightKg=undefined;ok(await s.save(draft));
 const state=await s.readPersistedState();assert(state.stock.filter(i=>i.batchId==='direct-new').every(i=>i.procurementCostSnapshot===undefined));
 const latest=(await s.get()).body.batch;const confirmed=await s.save(s.costing(latest,{clientMutationId:'direct-cost-confirm'}));ok(confirmed);assert.equal(confirmed.body.stockCostUpdates.length,2);
});

test('first costing confirmation includes sold, later-lost and deleted original receipt slots without changing their state',async t=>{
 const fixture=structuredClone(stockPricingFixture);
 const batch={id:'direct-historical-states',siteId:'nanjing',batchNo:'DIRECT-STATES',supplier:'到货',arrivalDate:'2026-09-01',intakeMode:'direct',costingRevision:1,receiving:{schemaVersion:1,revision:0,receipts:[]},procurement:{schemaVersion:1,currency:'CNY',status:'draft',freightAllocationMode:'box_weight',lines:[],boxes:[],fees:{internationalFreight:0,documentFee:0,domesticFreight:0,miscFee:0,importTax:0}}};
 const input=normalizeDirectIntakeInput({siteId:'nanjing',batchId:batch.id,mode:'direct',disposition:'live',expectedRevision:0,expectedCostingRevision:1,clientMutationId:'direct-seed-states',date:'2026-09-02',entries:[{productId:'price-product',boxNo:'1',quantity:4,subTankId:'tank-n'}],proofPhotos:[]},'2026-12-02');
 const plan=planBatchDirectIntake({state:fixture.state,batch,input,operator:'pricing-editor',operatorId:'pricing-editor'});
 fixture.state.batches.push(plan.batch);fixture.state.stock.push({...plan.stockItems[0],sold:true},{...plan.stockItems[1],lost:true,lossReason:'随后损耗'},plan.stockItems[2]);
 const before=structuredClone(fixture.state);const s=await startMutableRouteServer(fixture);t.after(s.stop);const token=await s.login('pricing-admin',PRICING_TEST_PASSWORD);
 const procurement={...plan.batch.procurement,lines:plan.batch.procurement.lines.map(l=>({...l,unitPrice:20,unitPricePending:false})),boxes:plan.batch.procurement.boxes.map(b=>({...b,weightKg:10,items:b.items.map(i=>({...i,weightPercent:100}))})),fees:{internationalFreight:10,documentFee:0,domesticFreight:0,miscFee:0,importTax:0}};
 const result=await s.request('/api/batches/save',{token,body:{siteId:'nanjing',batchId:batch.id,expectedRevision:2,expectedReceivingRevision:1,clientMutationId:'direct-states-confirm',mode:'confirm',batch:{batchNo:batch.batchNo,supplier:batch.supplier,arrivalDate:batch.arrivalDate},procurement}});ok(result);
 assert.equal(result.body.recalculationSummary.received,4);assert.equal(result.body.recalculationSummary.updatedCount,3);assert.equal(result.body.recalculationSummary.deleted,1);
 const current=await s.readPersistedState();const items=current.stock.filter(i=>i.batchId===batch.id);assert.deepEqual(items.map(({procurementCostSnapshot,...item})=>item),before.stock.filter(i=>i.batchId===batch.id));
 assert(items.every(i=>i.procurementCostSnapshot.totalCents===2250));assert.equal(result.body.batch.costRevisions.at(-1).fishChanges.reduce((n,c)=>n+c.after.totalCents,0),9000);assert.deepEqual(current.orders,before.orders);
});
test('pre-entered legacy draft remains manifest mode and direct drafts with manual pending quantities cannot be double-counted',async t=>{
 const s=await setup(t);
 const manifest={schemaVersion:1,currency:'CNY',lines:[{id:'line-old',productId:'price-product',quantity:10,unitPrice:20,taxWeightPercent:100}],boxes:[{id:'box-old',boxNo:'OLD',items:[{id:'item-old',lineId:'line-old',quantity:10,weightPercent:100}]}],fees:{internationalFreight:0,documentFee:0,domesticFreight:0,miscFee:0,importTax:0}};
 const legacy=await s.save({...s.create,batchId:'legacy-preplanned',clientMutationId:'legacy-preplanned-create',batch:{...s.create.batch,batchNo:'LEGACY-PLANNED'},procurement:manifest},'editor');ok(legacy);assert.equal(legacy.body.batch.intakeMode,undefined);assert.equal(legacy.body.batch.procurement.freightAllocationMode,undefined);
 rejected(await s.post(s.body({batchId:'legacy-preplanned'})));
 const r=await s.post(s.body());ok(r);const draft=s.costing(r.body.batch,{mode:'draft',clientMutationId:'preplanned-after-intake'});draft.procurement.lines[0].quantity++;draft.procurement.boxes[0].items[0].quantity++;
 const saved=await s.save(draft);ok(saved);const before=await s.readPersistedState();const snapshot=await s.get();assert.equal(snapshot.body.directIntakeAllowed,false);assert.match(snapshot.body.directIntakeBlockedReason,/预登记/);
 rejected(await s.post(s.body({clientMutationId:'must-not-double-count',expectedRevision:saved.body.batch.receiving.revision,expectedCostingRevision:saved.body.batch.costingRevision})));assert.deepEqual(await s.readPersistedState(),before);
 const confirmed=await s.save(s.costing(saved.body.batch,{clientMutationId:'preplanned-confirm'}));ok(confirmed);
 const source=confirmed.body.batch.procurement.boxes[0];const received=await s.post({siteId:'nanjing',batchId:'direct-new',expectedRevision:1,expectedCostingRevision:confirmed.body.batch.costingRevision,clientMutationId:'preplanned-manifest-receive',date:'2026-09-02',entries:[{boxId:source.id,itemId:source.items[0].id,stockedQuantity:1,lostQuantity:0,subTankId:'tank-n'}],proofPhotos:[]});ok(received);assert.equal(received.body.summary.orderedQuantity,3);assert.equal(received.body.summary.stockedQuantity,3);assert.equal(received.body.summary.pendingQuantity,0);
});
