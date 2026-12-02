import { normalizePurchaseProcurement } from './purchase-batch-costing.mjs';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
const list=value=>Array.isArray(value)?value:[];
const text=value=>typeof value==='string'?value.trim():'';
const fail=(message,code='BATCH_PACKING_INVALID',statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,code});};
const key=(boxId,itemId)=>JSON.stringify([boxId,itemId]);
export function receiptSlots(batch){
 const result=[],ids=new Set(),receiptIds=new Set(),ordinals=new Map(),sourceSlots=new Set();
 for(const receipt of list(batch.receiving?.receipts)){
  if(!receipt.id||receiptIds.has(receipt.id))fail('接收记录编号重复或缺失');receiptIds.add(receipt.id);
  for(const entry of list(receipt.entries)){
   if(!Number.isSafeInteger(entry.stockedQuantity)||!Number.isSafeInteger(entry.lostQuantity)||entry.stockedQuantity<0||entry.lostQuantity<0||list(entry.stockItemIds).length!==entry.stockedQuantity||list(entry.lossStockItemIds).length!==entry.lostQuantity)fail('接收数量与原始鱼只编号不一致');
   const sourceKey=entry.boxId&&entry.itemId?key(entry.boxId,entry.itemId):JSON.stringify(['unassigned',entry.lineId]);
   let ordinal=entry.ordinalStart===undefined?(ordinals.get(sourceKey)||0):entry.ordinalStart;
   if(!Number.isSafeInteger(ordinal)||ordinal<0)fail('接收鱼只顺序无效');
   for(const [disposition,stockIds] of [['stocked',list(entry.stockItemIds)],['arrival_dead',list(entry.lossStockItemIds)]])for(const stockItemId of stockIds){
    if(!stockItemId||ids.has(stockItemId))fail('接收鱼只编号重复或缺失');ids.add(stockItemId);ordinal++;
    const sourceSlotKey=JSON.stringify([sourceKey,ordinal]);if(sourceSlots.has(sourceSlotKey))fail('原接收鱼只顺序重复');sourceSlots.add(sourceSlotKey);
    result.push({stockItemId,receiptId:receipt.id,lineId:entry.lineId,productId:entry.productId,date:receipt.date,entryDisposition:disposition,originalSubTankId:disposition==='arrival_dead'?'':entry.subTankId||'',originalSource:{receiptId:receipt.id,lineId:entry.lineId,boxId:entry.boxId||'',itemId:entry.itemId||'',ordinal}});
   }
   ordinals.set(sourceKey,Math.max(ordinals.get(sourceKey)||0,ordinal));
  }
 }
 return result;
}
export function effectivePackingSlots(batch){
 const counts=new Map(),assignments=batch.receiving?.packingAssignments||{};
 const slots=receiptSlots(batch);const ids=new Set(slots.map(s=>s.stockItemId));
 if(Object.keys(assignments).some(id=>!ids.has(id)))fail('分箱记录包含不属于本批次的鱼只');
 return slots.map(slot=>{
  const assigned=Object.prototype.hasOwnProperty.call(assignments,slot.stockItemId)?assignments[slot.stockItemId]:slot.originalSource;
  const boxId=text(assigned?.boxId),itemId=text(assigned?.itemId);if(Boolean(boxId)!==Boolean(itemId))fail('鱼只分箱记录不完整');
  let ordinal=0;
  if(boxId){const k=key(boxId,itemId);ordinal=(counts.get(k)||0)+1;counts.set(k,ordinal);}
  return {...slot,boxId,itemId,ordinal};
 });
}
export function packingSummary(batch){const slots=effectivePackingSlots(batch);return {total:slots.length,assigned:slots.filter(s=>s.boxId).length,unassigned:slots.filter(s=>!s.boxId).length};}
export function assertPackingManifest(batch,procurement,{confirmed=false}={}){
 if(batch.receiving?.packingSchemaVersion!==1)return;
 const slots=effectivePackingSlots(batch),lines=new Map(list(procurement?.lines).map(l=>[l.id,l])),items=new Map();
 for(const box of list(procurement?.boxes))for(const item of list(box.items))items.set(key(box.id,item.id),{...item,boxId:box.id});
 const counts=new Map(),lineCounts=new Map();
 for(const slot of slots){
  const line=lines.get(slot.lineId);if(!line||line.productId!==slot.productId)fail('采购清单必须保留原接收鱼只的商品');
  lineCounts.set(slot.lineId,(lineCounts.get(slot.lineId)||0)+1);
  if(!slot.boxId){if(confirmed)fail('还有鱼只未分箱，请先在批次管理中按具体鱼只完成分箱','BATCH_PACKING_INCOMPLETE');continue;}
  const item=items.get(key(slot.boxId,slot.itemId));if(!item||item.lineId!==slot.lineId)fail('分箱来源不能直接删除或改换商品，请通过逐鱼分箱调整');
  counts.set(key(slot.boxId,slot.itemId),(counts.get(key(slot.boxId,slot.itemId))||0)+1);
 }
 // After confirmation, the established workflow may extend a manifest before receiving.
 if(batch.procurement?.status==='draft'){
  for(const line of lines.values())if(line.quantity!==(lineCounts.get(line.id)||0))fail('采购数量由实际入库和到货报损鱼只汇总，不能手工增加或减少');
  for(const [k,item] of items)if(item.quantity!==(counts.get(k)||0))fail('箱内数量须由选择具体鱼只分箱自动生成，不能手工填写');
 }
}
export function normalizePackingInput(raw){
 if(!raw||Array.isArray(raw)||Object.keys(raw).some(k=>!['siteId','batchId','stockItemIds','boxNo','expectedRevision','expectedCostingRevision','clientMutationId'].includes(k)))fail('分箱请求字段无效','BATCH_PACKING_INVALID',400);
 for(const k of ['siteId','batchId','clientMutationId'])if(!text(raw[k])||raw[k].length>120)fail('请选择场地和批次','BATCH_PACKING_INVALID',400);
 if(raw.siteId==='all'||!/^[A-Za-z0-9_-]{8,120}$/.test(raw.clientMutationId))fail('提交编号无效','BATCH_PACKING_INVALID',400);
 for(const k of ['expectedRevision','expectedCostingRevision'])if(!Number.isSafeInteger(raw[k])||raw[k]<0)fail('批次版本无效','BATCH_PACKING_INVALID',400);
 if(typeof raw.boxNo!=='string'||raw.boxNo.length>120)fail('箱号须为120字以内的文字','BATCH_PACKING_INVALID',400);
 if(!Array.isArray(raw.stockItemIds)||!raw.stockItemIds.length||raw.stockItemIds.length>500||raw.stockItemIds.some(id=>!text(id)||id.length>120)||new Set(raw.stockItemIds).size!==raw.stockItemIds.length)fail('请选择1至500条不重复的具体鱼只','BATCH_PACKING_INVALID',400);
 return {...raw,boxNo:raw.boxNo.trim()};
}
export function packingBlockedReason(batch){return batch.intakeMode!=='direct'?'历史批次保持原装箱来源，不支持此分箱操作。':batch.procurement?.status!=='draft'?'成本已确认，不能重新分箱；价格和费用仍可由管理员修改。':'';}
export function packingSnapshot(state,batch,canAssign=false){
 const slots=effectivePackingSlots(batch),stock=new Map(list(state.stock).map(s=>[s.id,s])),lines=new Map(list(batch.procurement?.lines).map(l=>[l.id,l])),boxes=new Map(list(batch.procurement?.boxes).map(b=>[b.id,b]));
 const location=id=>{const group=list(state.tankGroups).find(g=>list(g.subTanks).some(t=>t.id===id));const tank=list(group?.subTanks).find(t=>t.id===id);return {siteId:group?.siteId||'nanjing',label:[group?.name,tank?.name].filter(Boolean).join(' / ')||id};};
 const fish=slots.map(slot=>{const current=stock.get(slot.stockItemId),line=lines.get(slot.lineId),original=location(slot.originalSubTankId),present=location(current?.subTankId),sameSite=current&&((current.subTankId?present.siteId:current.siteId)===batch.siteId);return {stockItemId:slot.stockItemId,receiptId:slot.receiptId,lineId:slot.lineId,productId:slot.productId,productName:line?.productName||'',size:line?.size||'',origin:line?.origin||'',date:slot.date,code:current?.code||'',entryDisposition:slot.entryDisposition,retained:Boolean(current),sold:current?.sold===true,lost:current?.lost===true||slot.entryDisposition==='arrival_dead',subTankId:sameSite?current.subTankId:slot.originalSubTankId,tankLocation:slot.entryDisposition==='arrival_dead'?'到货死亡（未入缸）':!current?`原入库缸：${original.label}`:sameSite?present.label:`已转场（原缸：${original.label}）`,boxId:slot.boxId,boxNo:boxes.get(slot.boxId)?.boxNo||''};});
 const blockedReason=packingBlockedReason(batch);
 return {ok:true,batch,revision:Number(batch.receiving?.revision||0),costingRevision:Number(batch.costingRevision||0),canAssign:canAssign&&!blockedReason,blockedReason,boxes:[...boxes.values()].map(b=>({boxId:b.id,boxNo:b.boxNo,weightKg:b.weightKg,quantity:fish.filter(f=>f.boxId===b.id).length})),fish,summary:{...packingSummary(batch),deleted:fish.filter(f=>!f.retained).length}};
}
export function planPackingAssignment({state,batch,input,operator,now=new Date().toISOString()}){
 const blocked=packingBlockedReason(batch);if(blocked)fail(blocked,'BATCH_PACKING_BLOCKED');
 if(input.expectedRevision!==Number(batch.receiving?.revision||0)||input.expectedCostingRevision!==Number(batch.costingRevision||0))fail('采购、入库或分箱已变化，请刷新后重新选择','BATCH_RECEIVING_VERSION_CONFLICT');
 const slots=effectivePackingSlots(batch),byId=new Map(slots.map(s=>[s.stockItemId,s]));
 if(input.stockItemIds.some(id=>!byId.has(id)))fail('所选鱼只不属于该批次的原始接收记录');
 const stockById=new Map(list(state.stock).map(item=>[item.id,item]));
 for(const slot of slots){const current=stockById.get(slot.stockItemId);if(current&&(current.batchId!==batch.id||current.productId!==slot.productId||!isDeepStrictEqual(current.procurementSource,slot.originalSource)))fail('鱼只原接收身份已变化，不能安全修改分箱');}
 const next=structuredClone(batch),assignments={...(next.receiving.packingAssignments||{})};
 let box;
 if(input.boxNo){box=next.procurement.boxes.find(b=>b.boxNo===input.boxNo);if(!box){box={id:`box-${randomUUID()}`,boxNo:input.boxNo,items:[]};next.procurement.boxes.push(box);}}
 const changes=[];
 for(const id of input.stockItemIds){const slot=byId.get(id);let item;
  if(box){item=box.items.find(i=>i.lineId===slot.lineId);if(!item){item={id:`box-item-${randomUUID()}`,lineId:slot.lineId,quantity:0,weightPercent:0};box.items.push(item);}}
  const after={boxId:box?.id||'',itemId:item?.id||''};assignments[id]=after;changes.push({stockItemId:id,before:{boxId:slot.boxId,itemId:slot.itemId},after});
 }
 next.receiving={...next.receiving,packingSchemaVersion:1,packingAssignments:assignments,revision:Number(next.receiving.revision||0)+1};
 const counts=new Map();for(const slot of effectivePackingSlots(next))if(slot.boxId)counts.set(key(slot.boxId,slot.itemId),(counts.get(key(slot.boxId,slot.itemId))||0)+1);
 for(const b of next.procurement.boxes)b.items=b.items.map(i=>({...i,quantity:counts.get(key(b.id,i.id))||0})).filter(i=>i.quantity>0);
 next.procurement.boxes=next.procurement.boxes.filter(b=>b.items.length);
 next.receiving.packingSummary=packingSummary(next);next.costingRevision=Number(next.costingRevision||0)+1;
 next.procurement={...normalizePurchaseProcurement(next.procurement,{confirmed:false}),updatedAt:now,updatedBy:operator};
 assertPackingManifest(next,next.procurement);
 const operationLog={id:`log-${randomUUID()}`,time:now,operator,module:'采购批次',action:'逐鱼分箱',detail:`批次「${batch.batchNo}」${input.stockItemIds.length}条鱼${input.boxNo?`分配至箱「${input.boxNo}」`:'取消分箱'}；未修改入库、库存和订单状态`};
 return {batch:next,changes,operationLog};
}
