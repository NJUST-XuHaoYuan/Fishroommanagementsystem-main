import test from 'node:test';
import assert from 'node:assert/strict';
import { startMutableRouteServer } from './test-support/mutable-route-server.mjs';
import { stockPricingFixture, PRICING_TEST_PASSWORD } from './test-support/stock-pricing-fixture.mjs';
import { preparePurchaseProcurement } from './purchase-batch-costing-rules.mjs';
import { normalizeReceivingInput, planBatchReceiving, allocatedFishCostSnapshot } from './purchase-batch-receiving-rules.mjs';
import { recalculateReceivedFishCosts } from './purchase-batch-cost-revisions.mjs';
import { assertPurchaseBatchCostingPatch } from './purchase-batch-api.mjs';
const clone=structuredClone;
const ok=r=>assert.equal(r.response.status,200,JSON.stringify(r.body));
const reject=(r,status)=>assert.equal(r.response.status,status,JSON.stringify(r.body));
const procurement=()=>({schemaVersion:1,currency:'CNY',lines:[{id:'line',productId:'price-product',quantity:5,unitPrice:20,taxWeightPercent:100}],boxes:[{id:'box-a',boxNo:'A',items:[{id:'item-a',lineId:'line',quantity:3,weightPercent:100}]},{id:'box-b',boxNo:'B',items:[{id:'item-b',lineId:'line',quantity:2,weightPercent:100}]}],fees:{internationalFreight:1.01,documentFee:.05,domesticFreight:.03,miscFee:.02,importTax:.07}});
async function setup(t,{deleted=true,customize=()=>{}}={}){
 const fixture=clone(stockPricingFixture);
 const initial={id:'received-cost-batch',siteId:'nanjing',batchNo:'RECEIVED-COST',supplier:'测试采购',arrivalDate:'2026-09-01',createdAt:'2026-09-01T00:00:00Z',stockedCount:0,lossCount:0,costingRevision:1,receiving:{schemaVersion:1,revision:0,receipts:[]},procurement:preparePurchaseProcurement(procurement(),{products:fixture.state.products,confirmed:true,operator:'pricing-admin',now:'2026-09-01T00:00:00Z'})};
 initial.totalCost=initial.procurement.allocation.totals.totalCents/100;initial.bioFee=100;initial.shippingFee=1.01;
 const received=planBatchReceiving({state:fixture.state,batch:initial,input:normalizeReceivingInput({siteId:'nanjing',batchId:initial.id,expectedRevision:0,expectedCostingRevision:1,clientMutationId:'seed-receipt',date:'2026-09-02',entries:[{boxId:'box-a',itemId:'item-a',stockedQuantity:2,lostQuantity:1,subTankId:'tank-n'},{boxId:'box-b',itemId:'item-b',stockedQuantity:2,lostQuantity:0,subTankId:'tank-n'}],proofPhotos:['/uploads/proof.jpg'],reason:'到货',notes:''},'2026-11-29'),operator:'pricing-editor',operatorId:'pricing-editor'});
 const fishes=clone(received.stockItems);fishes[0].sold=true;fishes[1].lost=true;Object.assign(fishes[3],{siteId:'jiangyin',subTankId:'tank-j'});
 const removed=fishes[4];fixture.state.batches.push({...received.batch,stockedCount:4,lossCount:2,arrivalLossCount:1});fixture.state.stock.push(...(deleted?fishes.slice(0,4):fishes));fixture.state.lossRecords.push(...received.lossRecords);fixture.state.bioRecords.push(...received.bioRecords);
 customize(fixture.state);
 const s=await startMutableRouteServer(fixture);t.after(s.stop);const tokens={};for(const role of ['admin','editor','viewer'])tokens[role]=await s.login(`pricing-${role}`,PRICING_TEST_PASSWORD);
 let seq=0;
 const body=async(overrides={})=>{const batch=(await s.readPersistedState()).batches.find(b=>b.id===initial.id);return{siteId:'nanjing',batchId:initial.id,expectedRevision:batch.costingRevision,expectedReceivingRevision:batch.receiving.revision,clientMutationId:`cost-revision-${++seq}`,mode:'confirm',batch:{batchNo:batch.batchNo,supplier:batch.supplier,arrivalDate:batch.arrivalDate,notes:batch.notes||''},procurement:clone(batch.procurement),...overrides};};
 const save=(request,role='admin')=>s.request('/api/batches/save',{token:tokens[role],body:request});
 const revise=async()=>{const request=await body();request.procurement.lines[0].quantity=6;request.procurement.lines[0].unitPrice=33.33;request.procurement.boxes[0].items[0].quantity=4;request.procurement.boxes[0].boxNo='A改名';request.procurement.fees={internationalFreight:1.03,documentFee:.09,domesticFreight:.05,miscFee:.07,importTax:.13};return request;};
 return {...s,tokens,body,save,revise,fishes,removed,batchId:initial.id};
}
test('all received batch editing including basic fields requires actual administrator, not ordinary batch permission or replay',async t=>{
 const s=await setup(t),before=await s.readPersistedState();const request=await s.body();request.batch.notes='普通修改';reject(await s.save(request,'editor'),403);reject(await s.save(request,'viewer'),403);assert.deepEqual(await s.readPersistedState(),before);
 const replayRequest=await s.body();const saved=await s.save(replayRequest);ok(saved);
 await s.patchTestPersonnel('pricing-admin',{accessRole:'staff',visibleSiteIds:['nanjing']});s.tokens.admin=await s.login('pricing-admin',PRICING_TEST_PASSWORD);reject(await s.save({...await s.body(),clientMutationId:'revoked-admin'},'admin'),403);reject(await s.save(replayRequest,'admin'),403);
});
test('administrator reprices all same-batch fish across sold, lost and other sites; deleted slots remain auditable without revival',async t=>{
 const s=await setup(t),before=await s.readPersistedState(),request=await s.revise();const result=await s.save(request);ok(result);
 assert.equal(result.body.recalculationSummary.updatedCount,4);assert.equal(result.body.recalculationSummary.deleted,1);assert.equal(result.body.recalculationSummary.unmappedLegacyCount,0);
 const after=await s.readPersistedState(),batch=after.batches.find(b=>b.id===s.batchId),previousBatch=before.batches.find(b=>b.id===s.batchId);
 assert.deepEqual(batch.receiving,previousBatch.receiving);assert.equal(after.stock.some(i=>i.id===s.removed.id),false);assert.equal(after.stock.length,before.stock.length);
 for(const old of before.stock){const fish=after.stock.find(i=>i.id===old.id);const restored={...fish};if(Object.hasOwn(old,'procurementCostSnapshot'))restored.procurementCostSnapshot=old.procurementCostSnapshot;else delete restored.procurementCostSnapshot;assert.deepEqual(restored,old);}
 for(const name of ['orders','shipments','products','lossRecords','bioRecords'])assert.deepEqual(after[name],before[name],name);
 assert.deepEqual(after.batches.filter(b=>b.id!==s.batchId),before.batches.filter(b=>b.id!==s.batchId));
 const audit=batch.costRevisions.at(-1);assert.equal(audit.fishChanges.length,5);assert.equal(audit.fishChanges.filter(c=>!c.retained).length,1);assert.ok(!JSON.stringify(audit).includes('/uploads/'));
 for(const change of audit.fishChanges){const item=batch.procurement.allocation.boxes.find(b=>b.boxId===change.source.boxId).items.find(i=>i.itemId===change.source.itemId);const expected=allocatedFishCostSnapshot(item,item.quantity,change.source.ordinal);assert.deepEqual(change.after,expected);if(change.retained)assert.deepEqual(after.stock.find(i=>i.id===change.stockItemId).procurementCostSnapshot,expected);}
 const received=await s.request('/api/batches/receiving?siteId=nanjing&batchId='+s.batchId,{token:s.tokens.admin});ok(received);assert.equal(received.body.summary.pendingQuantity,1);
 const future=await s.request('/api/batches/receive',{token:s.tokens.editor,body:{siteId:'nanjing',batchId:s.batchId,expectedRevision:1,expectedCostingRevision:2,clientMutationId:'future-after-reprice',date:'2026-09-03',entries:[{boxId:'box-a',itemId:'item-a',stockedQuantity:1,lostQuantity:0,subTankId:'tank-n'}],proofPhotos:[],reason:'',notes:''}});ok(future);assert.equal(future.body.stockItems[0].procurementSource.ordinal,4);
 for(const field of ['purchaseCents','internationalFreightCents','documentFeeCents','domesticFreightCents','miscFeeCents','importTaxCents','totalCents'])assert.equal(audit.fishChanges.reduce((sum,c)=>sum+c.after[field],0)+future.body.stockItems[0].procurementCostSnapshot[field],batch.procurement.allocation.totals[field],field);
});
test('cost retry and stale concurrent changes are atomic; receiving revision is also compared',async t=>{
 const s=await setup(t),request=await s.revise();ok(await s.save(request));const persisted=await s.readPersistedState();const replay=await s.save(request);ok(replay);assert.equal(replay.body.replayed,true);assert.deepEqual(await s.readPersistedState(),persisted);assert.equal(replay.body.stockCostUpdates.length,4);
 reject(await s.save({...request,clientMutationId:'stale-cost-save'}),409);
 const staleReceipt=await s.body({expectedReceivingRevision:0});reject(await s.save(staleReceipt),409);
 const first=await s.body(),second={...clone(first),clientMutationId:'concurrent-other'};first.procurement.fees.miscFee+=1;second.procurement.fees.miscFee+=2;
 const results=await Promise.all([s.save(first),s.save(second)]);assert.equal(results.filter(r=>r.response.status===200).length,1);assert.equal(results.filter(r=>r.response.status===409).length,1);
 assert.equal((await s.readPersistedState()).batches.find(b=>b.id===s.batchId).costRevisions.length,2);
});
test('consumed source identity and quantity are protected; generic audit forgery is rejected',async t=>{
 const s=await setup(t),before=await s.readPersistedState();
 for(const mutate of [p=>{p.boxes[0].items[0].id='renamed';},p=>{p.lines[0].productId='other-product';},p=>{p.boxes[0].items[0].quantity=2;p.boxes[1].items[0].quantity=3;}]){const request=await s.body();mutate(request.procurement);reject(await s.save(request),409);assert.deepEqual(await s.readPersistedState(),before);}
 const patch={...before.batches.find(b=>b.id===s.batchId),costRevisions:[{id:'forged'}]};reject(await s.request('/api/state/patch',{token:s.tokens.admin,body:{basePatch:{batches:before.batches},patch:{batches:before.batches.map(b=>b.id===s.batchId?patch:b)}}}),409);
});

test('corrupt sources and costs reject the entire admin save without a partial batch or stock write',async t=>{
 const s=await setup(t,{customize:state=>{state.stock.find(i=>i.batchId==='received-cost-batch').procurementSource.ordinal=99;}}),before=await s.readPersistedState();
 const rejected=await s.save(await s.revise());reject(rejected,409);assert.equal(rejected.body.code,'BATCH_COST_SOURCE_CONFLICT');assert.deepEqual(await s.readPersistedState(),before);
});
test('legacy received batches retain administrator batch-level costing without inventing individual sources or costs',async t=>{
 const s=await setup(t),before=await s.readPersistedState(),legacy=before.batches.find(b=>b.id==='batch-n');
 const request={siteId:'nanjing',batchId:legacy.id,expectedRevision:0,expectedReceivingRevision:0,clientMutationId:'legacy-cost-review',mode:'confirm',batch:{batchNo:legacy.batchNo,supplier:legacy.supplier,arrivalDate:legacy.arrivalDate},procurement:procurement()};
 reject(await s.save(request,'editor'),403);const result=await s.save(request);ok(result);
 assert.equal(result.body.recalculationSummary.status,'unmapped_legacy');assert.equal(result.body.recalculationSummary.updatedCount,0);
 assert.equal(result.body.recalculationSummary.unmappedLegacyCount,before.stock.filter(i=>i.batchId===legacy.id).length);
 assert.deepEqual(result.body.stockCostUpdates,[]);const after=await s.readPersistedState();assert.deepEqual(after.stock,before.stock);assert.deepEqual(after.orders,before.orders);
 const saved=after.batches.find(b=>b.id===legacy.id);assert.equal(saved.totalCost,saved.procurement.allocation.totals.totalCents/100);assert.equal(saved.receiving,undefined);assert.deepEqual(saved.costRevisions[0].fishChanges,[]);
});
test('source validation covers duplicate identity, count mismatch, changed ordinal, cost mismatch and unmapped fish',async t=>{
 const s=await setup(t),state=await s.readPersistedState(),current=state.batches.find(b=>b.id===s.batchId),next=clone(current),request=await s.revise();
 next.procurement=preparePurchaseProcurement(request.procurement,{current:current.procurement,products:state.products,confirmed:true,operator:'admin',now:'2026-11-29'});
 const cases=[
  (b,items)=>{b.receiving.receipts.push(clone(b.receiving.receipts[0]));},
  (b,items)=>{b.receiving.receipts[0].entries[0].stockedQuantity++;},
  (b,items)=>{b.receiving.receipts[0].entries[1].stockItemIds[0]=b.receiving.receipts[0].entries[0].stockItemIds[0];},
  (b,items)=>{items.find(i=>i.batchId===b.id).procurementSource.ordinal=2;},
  (b,items)=>{items.find(i=>i.batchId===b.id).procurementCostSnapshot.purchaseCents++;},
  (b,items)=>{items.push({...clone(items.find(i=>i.batchId===b.id)),id:'unmapped-fish',procurementSource:undefined});},
 ];
 for(const change of cases){const batch=clone(current),items=clone(state.stock);change(batch,items);assert.throws(()=>recalculateReceivedFishCosts(batch,next,items),error=>error.statusCode===409,error=>error.message);}
 const noFish=state.stock.filter(i=>i.batchId!==current.id),result=recalculateReceivedFishCosts(current,next,noFish);
 assert.equal(result.summary.received,5);assert.equal(result.summary.deleted,5);assert.deepEqual(result.updates,[]);assert.equal(result.changes.length,5);
});
test('ordinary generic edits and deletion respect historical authoritative locks while inventory-derived counters remain writable',()=>{
 const batch={id:'history-only',siteId:'nanjing',batchNo:'HISTORY',stockedCount:0,lossCount:0};const state={batches:[batch],batchEditLocks:[batch.id]};
 for(const next of [{batches:[]},{batches:[{...batch,notes:'forged'}]},{batches:[{...batch,costRevisions:[]}]}])assert.throws(()=>assertPurchaseBatchCostingPatch(state,next,['batches'],{accessRole:'staff'}),error=>error.statusCode===403);
 assert.doesNotThrow(()=>assertPurchaseBatchCostingPatch(state,{batches:[{...batch,stockedCount:1}]},['batches','stock'],{accessRole:'staff'}));
});
test('no-op saves do not add cost audits and note-only corrections store a small exact change',async t=>{
 const s=await setup(t);ok(await s.save(await s.body()));let state=await s.readPersistedState(),batch=state.batches.find(b=>b.id===s.batchId);
 assert.equal(batch.costRevisions?.length||0,0);
 const request=await s.body();request.batch.notes='验收备注更正';const result=await s.save(request);ok(result);const audit=result.body.batch.costRevisions.at(-1);
 assert.deepEqual(audit.before.basic,{notes:''});assert.deepEqual(audit.after.basic,{notes:'验收备注更正'});assert.equal(audit.before.procurement,undefined);assert.equal(audit.after.procurement,undefined);assert.deepEqual(audit.fishChanges,[]);assert.ok(JSON.stringify(audit).length<1200);
});
