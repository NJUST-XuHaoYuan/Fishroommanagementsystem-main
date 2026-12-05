import assert from "node:assert/strict";
import test from "node:test";
import { stockFeeding, applyStockCondition, preserveLegacyStockCondition } from "./stock-condition.mjs";
test("legacy readings distinguish known appetite from sick or explicitly unknown appetite",()=>{
 assert.equal(stockFeeding({status:"feeding"}),true);assert.equal(stockFeeding({status:"healthy"}),false);assert.equal(stockFeeding({status:"sick"}),null);
 assert.equal(stockFeeding({status:"healthy",feeding:null}),null);assert.equal(stockFeeding({status:"sick",feeding:true}),true);
});
test("independent switches retain disease and appetite, including unknown legacy appetite",()=>{
 const sick=applyStockCondition({id:"fish",status:"sick"},{feeding:true});assert.equal(sick.status,"sick");assert.equal(sick.feeding,true);
 const recovered=applyStockCondition(sick,{healthStatus:"healthy"});assert.equal(recovered.status,"feeding");assert.equal(recovered.feeding,true);
 const unknown=applyStockCondition({status:"sick"},{healthStatus:"healthy"});assert.equal(unknown.status,"healthy");assert.equal(unknown.feeding,null);
});
test("legacy stock edits cannot silently erase or inject appetite; explicit legacy status changes synchronize it",()=>{
 const existing={id:"fish",status:"sick",feeding:true,notes:"old"};
 assert.equal(preserveLegacyStockCondition({id:"fish",status:"sick",notes:"edited"},existing).feeding,true);
 assert.equal(preserveLegacyStockCondition({...existing,feeding:false},existing).feeding,true);
 const untouched=preserveLegacyStockCondition({status:"sick",feeding:true},{status:"sick"});assert.equal(Object.hasOwn(untouched,"feeding"),false);
 assert.equal(preserveLegacyStockCondition({...existing,status:"healthy"},existing).feeding,false);
 assert.equal(preserveLegacyStockCondition({status:"sick"},{status:"feeding"}).feeding,true);
 assert.equal(preserveLegacyStockCondition({status:"healthy",feeding:true}).feeding,false);
});
