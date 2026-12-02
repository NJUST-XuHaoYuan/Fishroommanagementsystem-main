import test from 'node:test';
import assert from 'node:assert/strict';
import { directIntakeEntries, validateDirectIntake } from './directBatchIntake.ts';
const row={key:'1',productId:'p',quantity:'2',boxNo:' A01 ',groupId:'g',subTankId:'s'};
const permissions={canStock:true,canLoss:true};
test('live intake carries location and source box, arrival death never submits tank location',()=>{
 assert.deepEqual(directIntakeEntries([row],'live'),[{productId:'p',quantity:2,boxNo:'A01',subTankId:'s'}]);
 assert.deepEqual(directIntakeEntries([row],'arrival_dead'),[{productId:'p',quantity:2,boxNo:'A01'}]);
 assert.equal(validateDirectIntake([row],'live',[],permissions),'');
 assert.match(validateDirectIntake([{...row,subTankId:''}],'live',[],permissions),/缸位/);
 assert.match(validateDirectIntake([row],'arrival_dead',[],permissions),/照片/);
 assert.equal(validateDirectIntake([{...row,subTankId:''}],'arrival_dead',['/uploads/dead.jpg'],permissions),'');
});
test('direct intake validates integral quantity, total cap, source and action permission',()=>{
 for(const quantity of ['','0','-1','1.5','a'])assert.match(validateDirectIntake([{...row,quantity}],'live',[],permissions),/数量/);
 assert.match(validateDirectIntake([{...row,quantity:'501'}],'live',[],permissions),/500/);
 assert.match(validateDirectIntake([{...row,boxNo:' '}],'live',[],permissions),/箱号/);
 assert.match(validateDirectIntake([{...row,productId:''}],'live',[],permissions),/商品/);
 assert.match(validateDirectIntake([row],'arrival_dead',['proof'],{...permissions,canLoss:false}),/权限/);
 assert.match(validateDirectIntake([row],'live',[],{...permissions,canStock:false}),/权限/);
});

import { batchPurchaseTotal, purchaseLineStepError } from './purchaseBatchDisplay.ts';
test('pending direct-intake costs cannot be displayed as zero or confirmed without an explicit purchase price',()=>{
 assert.equal(batchPurchaseTotal({costPending:true,bioFee:0,shippingFee:0}),null);
 assert.match(purchaseLineStepError([{productName:'黄金吊',quantity:1,unitPrice:0,unitPricePending:true}]),/单价/);
 assert.equal(purchaseLineStepError([{productName:'黄金吊',quantity:1,unitPrice:0}]),'');
});
