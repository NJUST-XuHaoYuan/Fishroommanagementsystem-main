import { effectivePackingSlots } from './purchase-batch-packing-rules.mjs';
import { isDeepStrictEqual } from 'node:util';
import { allocatedFishCostSnapshot, receivingSources, receivingFail } from './purchase-batch-receiving-rules.mjs';
const list = value => Array.isArray(value) ? value : [];
const text = value => String(value ?? '').trim();
const key = (boxId, itemId) => JSON.stringify([boxId,itemId]);
const fail = message => receivingFail(message,409,'BATCH_COST_SOURCE_CONFLICT');
export const procurementFinancialSnapshot = procurement => procurement ? Object.fromEntries(['schemaVersion','currency','status','freightAllocationMode','lines','boxes','fees','allocation'].map(field=>[field,procurement[field]])) : null;
export const procurementCostsChanged = (before,after) => !isDeepStrictEqual(procurementFinancialSnapshot(before?.procurement),procurementFinancialSnapshot(after?.procurement));
const findAllocation = (batch, source) => list(list(batch.procurement?.allocation?.boxes).find(box=>box.boxId===source.boxId)?.items).find(item=>item.itemId===source.itemId);

/** Each original received identity keeps its slot even after deletion or sale. */
export function recalculateReceivedFishCosts(current,next,stock=[]) {
  const sources = new Map(receivingSources(current).map(source=>[key(source.boxId,source.itemId),source]));
  const nextSources = new Map(receivingSources(next).map(source=>[key(source.boxId,source.itemId),source]));
  const stockById = new Map();
  for(const item of list(stock)) { if(stockById.has(item.id))fail('库存编号重复，无法安全重算采购成本');stockById.set(item.id,item); }
  const ids=new Set(),changes=[],updates=[];
  const beforeSlots=effectivePackingSlots(current),nextSlots=new Map(effectivePackingSlots(next).map(slot=>[slot.stockItemId,slot]));
  for(const slot of beforeSlots){
    const stockItemId=slot.stockItemId;ids.add(stockItemId);const following=nextSlots.get(stockItemId);
    const source=sources.get(key(slot.boxId,slot.itemId)),nextSource=following&&nextSources.get(key(following.boxId,following.itemId));
    if(!following||!nextSource||nextSource.lineId!==slot.lineId||nextSource.productId!==slot.productId)fail('鱼只尚未正确分箱，无法确认采购成本');
    const existing=stockById.get(stockItemId),expectedSource=slot.originalSource;
    if(existing&&(existing.batchId!==current.id||existing.productId!==slot.productId||!isDeepStrictEqual(existing.procurementSource,expectedSource)))fail('鱼只的批次、商品或接收顺序与原始接收记录不一致，无法安全重算成本');
    const pendingBefore=current.intakeMode==='direct'&&current.procurement?.status==='draft'&&!current.procurement?.allocation;
    if(!pendingBefore&&(!source||source.lineId!==slot.lineId||source.productId!==slot.productId))fail('原始分摊来源无效');
    const calculatedBefore=pendingBefore?null:allocatedFishCostSnapshot(findAllocation(current,slot),source.orderedQuantity,slot.ordinal);
    const after=allocatedFishCostSnapshot(findAllocation(next,following),nextSource.orderedQuantity,following.ordinal);
    const before=existing?.procurementCostSnapshot??calculatedBefore;
    if(existing&&!isDeepStrictEqual(before,calculatedBefore))fail('现存鱼只的采购成本与原始分摊不一致，请先核对后再调整');
    changes.push({stockItemId,source:expectedSource,effectivePackingSource:{boxId:following.boxId,itemId:following.itemId,ordinal:following.ordinal},retained:Boolean(existing),before,after});
    if(existing)updates.push({id:stockItemId,batchId:existing.batchId,siteId:existing.siteId,expectedProcurementCostSnapshot:existing.procurementCostSnapshot,procurementCostSnapshot:after});
  }
  if(list(stock).some(item=>item.batchId===current.id&&!ids.has(item.id)))fail('该批次存在未关联装箱来源的鱼只，不能只重算部分库存；请先核对来源');
  return {changes,updates,summary:{received:ids.size,updated:updates.length,deleted:ids.size-updates.length}};
}
