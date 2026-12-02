import test from 'node:test';
import assert from 'node:assert/strict';
import { filterPackingFish, packingFishStatus, packingSelectionError } from './batchPacking.ts';
const rows = [
 {stockItemId:'fish001',productId:'p',productName:'黄金吊',size:'5cm',origin:'海',code:'AA',date:'2026-12-02',entryDisposition:'live',retained:true,sold:false,lost:false,tankLocation:'南京 / A1',boxId:'',boxNo:''},
 {stockItemId:'fish002',productId:'p',productName:'黄金吊',code:'BB',date:'2026-12-01',entryDisposition:'live',retained:true,sold:true,lost:false,tankLocation:'江阴 / B1',boxId:'box',boxNo:'A01'},
 {stockItemId:'fish003',productId:'p2',productName:'蓝吊',code:'',entryDisposition:'arrival_dead',retained:false,sold:false,lost:true,tankLocation:'',boxId:'',boxNo:''},
];
const filter={query:'',productId:'',location:'',assignment:'all'};
test('packing filters retain individual identity, sold and arrival-dead records',()=>{
 assert.deepEqual(filterPackingFish(rows,filter).map(r=>r.stockItemId),['fish001','fish002','fish003']);
 assert.deepEqual(filterPackingFish(rows,{...filter,assignment:'unassigned'}).map(r=>r.stockItemId),['fish001','fish003']);
 assert.deepEqual(filterPackingFish(rows,{...filter,productId:'p',location:'江阴 / B1'}).map(r=>r.stockItemId),['fish002']);
 assert.equal(filterPackingFish(rows,{...filter,query:'bb'})[0].stockItemId,'fish002');
 assert.equal(filterPackingFish(rows,{...filter,query:'A01'})[0].stockItemId,'fish002');
 assert.equal(packingFishStatus(rows[1]),'已售'); assert.equal(packingFishStatus(rows[2]),'到货死亡');
 assert.equal(packingFishStatus({...rows[0],lost:true}),'已损耗');
});
test('packing save requires explicit identities, authority, valid box and bounded batch size',()=>{
 const snapshot={canAssign:true,fish:rows};
 assert.equal(packingSelectionError(snapshot,['fish003'],'A01'),'');
 assert.match(packingSelectionError(snapshot,[],'A01'),/具体鱼只/);
 assert.match(packingSelectionError(snapshot,['unknown'],'A01'),/清单已变化/);
 assert.match(packingSelectionError(snapshot,['fish001'],' '),/箱号/);
 assert.equal(packingSelectionError(snapshot,['fish002'],'',true),'');
 assert.match(packingSelectionError({...snapshot,canAssign:false,blockedReason:'仅管理员可修改'},['fish001'],'A01'),/管理员/);
 assert.match(packingSelectionError(snapshot,Array(501).fill('fish001'),'A01'),/500/);
});

test('cost confirmation sees unassigned identities without locking historical batches',async()=>{
 const { batchUnassignedFishCount }=await import('./batchPacking.ts');
 assert.equal(batchUnassignedFishCount({receiving:{receipts:[{entries:[{stockItemIds:['x'],boxId:''}]}]}}),0);
 const batch={receiving:{packingSchemaVersion:1,receipts:[{entries:[{stockItemIds:['x','y'],lossStockItemIds:['z'],boxId:''}]}],packingAssignments:{x:{boxId:'A',itemId:'a'}}}};
 assert.equal(batchUnassignedFishCount(batch),2);
 assert.equal(batchUnassignedFishCount({...batch,receiving:{...batch.receiving,packingSummary:{total:3,assigned:3,unassigned:0}}}),0);
});
