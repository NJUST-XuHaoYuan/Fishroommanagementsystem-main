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
  const ids = new Set(), receiptIds = new Set(), ordinals = new Map(), changes=[], updates=[];
  for(const receipt of list(current.receiving?.receipts)) {
    if(!text(receipt.id)||receiptIds.has(receipt.id))fail('接收记录编号不完整或重复，请先核对接收记录');receiptIds.add(receipt.id);
    for(const entry of list(receipt.entries)) {
      const sourceKey=key(entry.boxId,entry.itemId),source=sources.get(sourceKey),nextSource=nextSources.get(sourceKey);
      if(!source||!nextSource||source.lineId!==entry.lineId||source.productId!==entry.productId||nextSource.lineId!==entry.lineId||nextSource.productId!==entry.productId)fail('接收明细与采购来源不一致，无法安全重算成本');
      if(!Number.isSafeInteger(entry.stockedQuantity)||entry.stockedQuantity<0||!Number.isSafeInteger(entry.lostQuantity)||entry.lostQuantity<0 || list(entry.stockItemIds).length!==entry.stockedQuantity || list(entry.lossStockItemIds).length!==entry.lostQuantity)fail('接收数量与单鱼编号数量不一致，无法安全重算成本');
      for(const stockItemId of [...list(entry.stockItemIds),...list(entry.lossStockItemIds)]) {
        if(!text(stockItemId)||ids.has(stockItemId))fail('接收记录中的鱼只编号重复或缺失');ids.add(stockItemId);
        const ordinal=(ordinals.get(sourceKey)||0)+1;ordinals.set(sourceKey,ordinal);
        const expectedSource={receiptId:receipt.id,lineId:entry.lineId,boxId:entry.boxId,itemId:entry.itemId,ordinal};
        const existing=stockById.get(stockItemId);
        if(existing && (existing.batchId!==current.id || existing.productId!==entry.productId || !isDeepStrictEqual(existing.procurementSource,expectedSource))) fail('鱼只的批次、商品或接收顺序与原始接收记录不一致，无法安全重算成本');
        const pendingBefore=current.intakeMode==='direct' && current.procurement?.status==='draft' && !current.procurement?.allocation;
        const calculatedBefore=pendingBefore ? null : allocatedFishCostSnapshot(findAllocation(current,source),source.orderedQuantity,ordinal);
        const after=allocatedFishCostSnapshot(findAllocation(next,nextSource),nextSource.orderedQuantity,ordinal);
        const before=existing?.procurementCostSnapshot ?? calculatedBefore;
        if(existing && !isDeepStrictEqual(before,calculatedBefore))fail('现存鱼只的采购成本与原始分摊不一致，请先核对后再调整');
        changes.push({stockItemId,source:expectedSource,retained:Boolean(existing),before,after});
        if(existing)updates.push({id:stockItemId,batchId:existing.batchId,siteId:existing.siteId,expectedProcurementCostSnapshot:existing.procurementCostSnapshot,procurementCostSnapshot:after});
      }
    }
  }
  if(list(stock).some(item=>item.batchId===current.id&&!ids.has(item.id)))fail('该批次存在未关联装箱来源的鱼只，不能只重算部分库存；请先核对来源');
  return {changes,updates,summary:{received:ids.size,updated:updates.length,deleted:ids.size-updates.length}};
}
