import test from 'node:test';
import assert from 'node:assert/strict';
import {startMutableRouteServer} from './test-support/mutable-route-server.mjs';
import {stockPricingFixture,PRICING_TEST_PASSWORD} from './test-support/stock-pricing-fixture.mjs';
const ok=r=>assert.equal(r.response.status,200,JSON.stringify(r.body));
const reject=r=>assert.ok(r.response.status>=400&&r.response.status<500,JSON.stringify(r.body));
async function setup(t){
 const fixture=structuredClone(stockPricingFixture);fixture.state.personnel.find(p=>p.id==='pricing-editor').permissions.lossRecords={create:true,update:true,delete:false};
 const s=await startMutableRouteServer(fixture);t.after(s.stop);const tokens={};for(const role of ['admin','editor','viewer'])tokens[role]=await s.login(`pricing-${role}`,PRICING_TEST_PASSWORD);
 const request=(path,body,role='admin')=>s.request(path,{body,token:tokens[role]});
 const basic={batchNo:'PACK-LATER',supplier:'到货',arrivalDate:'2026-09-01'};
 ok(await request('/api/batches/save',{siteId:'nanjing',batchId:'packing',expectedRevision:0,clientMutationId:'create-packing-1',mode:'draft',batch:basic,procurement:{schemaVersion:1,currency:'CNY',lines:[],boxes:[],fees:{}}}));
 const get=()=>request('/api/batches/packing?siteId=nanjing&batchId=packing');
 const receive=async(disposition='live',quantity=4)=>{const current=(await get()).body;return request('/api/batches/receive',{siteId:'nanjing',batchId:'packing',expectedRevision:current.revision,expectedCostingRevision:current.costingRevision,clientMutationId:`intake-${disposition}-${current.revision}`,mode:'direct',disposition,date:'2026-09-02',entries:[{productId:'price-product',quantity,...(disposition==='live'?{subTankId:'tank-n'}:{})}],proofPhotos:disposition==='arrival_dead'?['/uploads/death.jpg']:[]},'editor');};
 const assign=async(ids,boxNo,extra={},role='admin')=>{const current=(await get()).body;return request('/api/batches/packing',{siteId:'nanjing',batchId:'packing',stockItemIds:ids,boxNo,expectedRevision:current.revision,expectedCostingRevision:current.costingRevision,clientMutationId:`packing-${current.revision}-${boxNo||'none'}`,...extra},role);};
 const confirm=async(extra={})=>{const current=(await get()).body;return request('/api/batches/save',{siteId:'nanjing',batchId:'packing',expectedRevision:current.costingRevision,expectedReceivingRevision:current.revision,clientMutationId:`confirm-${current.revision}`,mode:'confirm',batch:basic,procurement:{...current.batch.procurement,lines:current.batch.procurement.lines.map(l=>({...l,unitPrice:100,unitPricePending:false})),boxes:current.batch.procurement.boxes.map((b,i)=>({...b,weightKg:i===0?10:30,items:b.items.map(it=>({...it,weightPercent:100}))})),fees:{internationalFreight:40,documentFee:20,domesticFreight:0,miscFee:0,importTax:0}},...extra});};
 return {...s,request,tokens,get,receive,assign,confirm,basic};
}
test('no-box intake keeps actual counts and no fake boxes; individually pack and confirm all costs later',async t=>{
 const s=await setup(t);const live=await s.receive();ok(live);const dead=await s.receive('arrival_dead',1);ok(dead);assert.deepEqual(dead.body.summary,{orderedQuantity:5,stockedQuantity:4,lostQuantity:1,pendingQuantity:0});assert.equal(dead.body.directIntakeAllowed,true);assert.deepEqual(dead.body.batch.procurement.boxes,[]);
 const unassigned=(await s.get()).body;assert.deepEqual(unassigned.summary,{total:5,assigned:0,unassigned:5,deleted:0});assert(unassigned.fish.every(f=>f.boxId===''));reject(await s.confirm());
 const before=await s.readPersistedState();const ids=unassigned.fish.map(f=>f.stockItemId);assert.equal((await s.assign(ids,'A01',{},'editor')).response.status,403);
 const a=await s.assign(ids.slice(0,2),'A01');ok(a);const b=await s.assign(ids.slice(2),'B02');ok(b);assert.equal(b.body.summary.unassigned,0);assert.deepEqual((await s.readPersistedState()).stock,before.stock);assert.deepEqual(b.body.batch.receiving.receipts,unassigned.batch.receiving.receipts);
 const cancelled=await s.assign([ids[1]],'');ok(cancelled);assert.equal(cancelled.body.summary.unassigned,1);reject(await s.confirm());ok(await s.assign([ids[1]],'A01'));
 const confirmed=await s.confirm();ok(confirmed);assert.equal(confirmed.body.batch.totalCost,560);assert.equal(confirmed.body.stockCostUpdates.reduce((n,u)=>n+u.procurementCostSnapshot.totalCents,0),56000);
 assert.equal((await s.get()).body.canAssign,false);reject(await s.assign([ids[0]],'B02'));assert.deepEqual((await s.readPersistedState()).orders,before.orders);
});
test('packing retries, stale writes, duplicate selection and generic overrides cannot corrupt assignments or receipt identities',async t=>{
 const s=await setup(t);ok(await s.receive());const snap=(await s.get()).body,ids=snap.fish.map(f=>f.stockItemId);
 const body={siteId:'nanjing',batchId:'packing',stockItemIds:[ids[0]],boxNo:'A',expectedRevision:snap.revision,expectedCostingRevision:snap.costingRevision,clientMutationId:'packing-retry-id'};
 ok(await s.request('/api/batches/packing',body));const state=await s.readPersistedState();const retry=await s.request('/api/batches/packing',body);ok(retry);assert.equal(retry.body.replayed,true);assert.deepEqual(await s.readPersistedState(),state);
 reject(await s.request('/api/batches/packing',{...body,boxNo:'OTHER'}));reject(await s.request('/api/batches/packing',{...body,clientMutationId:'packing-stale-other'}));reject(await s.assign([ids[0],ids[0]],'A'));reject(await s.assign(['foreign-id'],'A'));
 const batch=state.batches.find(b=>b.id==='packing');const forged={...batch,receiving:{...batch.receiving,packingAssignments:{}}};reject(await s.request('/api/state/patch',{basePatch:{batches:state.batches},patch:{batches:state.batches.map(b=>b.id===batch.id?forged:b)}}));assert.deepEqual(await s.readPersistedState(),state);
 ok(await s.receive('live',1));const current=(await s.get()).body;assert.equal(current.summary.total,5);assert.equal(current.summary.unassigned,4);assert.equal(current.summary.assigned,1);
 const versions={expectedRevision:current.revision,expectedCostingRevision:current.costingRevision};const results=await Promise.all([s.assign([ids[1]],'A',{...versions,clientMutationId:'concurrent-pack-one'}),s.assign([ids[2]],'A',{...versions,clientMutationId:'concurrent-pack-two'})]);assert.equal(results.filter(r=>r.response.status===200).length,1);assert.equal(results.filter(r=>r.response.status===409).length,1);
});
test('hand-entered packing counts cannot bypass per-fish allocation',async t=>{
 const s=await setup(t);const result=await s.receive();ok(result);const current=(await s.get()).body,ids=current.fish.map(f=>f.stockItemId);
 const fakeBoxes=[{id:'fake-box',boxNo:'F',weightKg:1,items:[{id:'fake-item',lineId:current.batch.procurement.lines[0].id,quantity:4,weightPercent:100}]}];
 const spoof=await s.confirm({procurement:{...current.batch.procurement,lines:current.batch.procurement.lines.map(l=>({...l,unitPrice:10,unitPricePending:false})),boxes:fakeBoxes}});reject(spoof);assert.equal(spoof.body.code,'BATCH_PACKING_INCOMPLETE');
 ok(await s.assign(ids,'real'));const state=await s.readPersistedState(),snap=(await s.get()).body;
 reject(await s.confirm({mode:'draft',clientMutationId:'spoof-draft-quantity',procurement:{...snap.batch.procurement,boxes:snap.batch.procurement.boxes.map(b=>({...b,items:b.items.map(i=>({...i,quantity:i.quantity+1}))}))}}));assert.deepEqual(await s.readPersistedState(),state);
});
test('legacy actual-box receipt keeps its original identity after repacking and a later confirmed manifest intake',async t=>{
 const s=await setup(t);
 for(const [boxNo,quantity] of [['A',2],['B',1]]){const cur=(await s.get()).body;ok(await s.request('/api/batches/receive',{siteId:'nanjing',batchId:'packing',expectedRevision:cur.revision,expectedCostingRevision:cur.costingRevision,clientMutationId:`legacy-intake-${boxNo}`,mode:'direct',disposition:'live',date:'2026-09-02',entries:[{productId:'price-product',quantity,boxNo,subTankId:'tank-n'}],proofPhotos:[]}));}
 let cur=(await s.get()).body;const original=structuredClone(cur.batch.receiving.receipts);const fromA=cur.fish.filter(f=>f.boxNo==='A');ok(await s.assign([fromA[1].stockItemId],'B'));ok(await s.confirm());
 cur=(await s.get()).body;const p=structuredClone(cur.batch.procurement);p.lines[0].quantity++;const a=p.boxes.find(b=>b.boxNo==='A');a.items[0].quantity++;
 ok(await s.confirm({procurement:p,clientMutationId:'extend-confirmed-real-box'}));cur=(await s.get()).body;
 const received=await s.request('/api/batches/receive',{siteId:'nanjing',batchId:'packing',expectedRevision:cur.revision,expectedCostingRevision:cur.costingRevision,clientMutationId:'receive-later-real-box',date:'2026-09-03',entries:[{boxId:a.id,itemId:a.items[0].id,stockedQuantity:1,lostQuantity:0,subTankId:'tank-n'}],proofPhotos:[]});ok(received);assert.equal(received.body.stockItems[0].procurementSource.ordinal,3);
 cur=(await s.get()).body;assert.deepEqual(cur.batch.receiving.receipts.slice(0,2),original);const changed=structuredClone(cur.batch.procurement);changed.fees.documentFee++;
 const repriced=await s.confirm({procurement:changed,clientMutationId:'reprice-after-repacked-intake'});ok(repriced);assert.equal(repriced.body.stockCostUpdates.length,4);assert.equal(repriced.body.stockCostUpdates.reduce((sum,item)=>sum+item.procurementCostSnapshot.totalCents,0),Math.round(repriced.body.batch.totalCost*100));
 const audit=repriced.body.batch.costRevisions.at(-1);assert.ok(audit.fishChanges.every(change=>change.effectivePackingSource.boxId));
});
