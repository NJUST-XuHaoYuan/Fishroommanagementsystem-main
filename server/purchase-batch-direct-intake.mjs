import { randomUUID } from 'node:crypto';
import { normalizeReceivingInput, receivingDigest, receivingFail, receivingBlockedReason, receivingSources } from './purchase-batch-receiving-rules.mjs';
import { receiptSlots, packingSummary } from './purchase-batch-packing-rules.mjs';
import { preserveStockEntrySnapshot } from './purchase-batch-details.mjs';
import { normalizePurchaseProcurement } from './purchase-batch-costing.mjs';
const list = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' ? value.trim() : '';
const fail = receivingFail;

export function directIntakeBlockedReason(state, batch) {
  if (batch?.intakeMode !== 'direct') return '此批次按原采购清单接收，请从清单选择鱼只。';
  if (batch?.procurement?.status === 'confirmed') return '成本已确认；新增鱼只请由管理员补充采购清单和装箱、重新确认成本后，按清单接收。';
  const blocked = receivingBlockedReason(state, batch, { allowPendingCost: true });
  if (blocked) return blocked;
  const declared = list(batch.procurement?.lines).reduce((n,line)=>n+Number(line.quantity || 0),0);
  const received = list(batch.receiving?.receipts).reduce((n,receipt)=>n+list(receipt.entries).reduce((m,entry)=>m+Number(entry.stockedQuantity || 0)+Number(entry.lostQuantity || 0),0),0);
  if (declared !== received || receivingSources(batch).some(source=>source.pendingQuantity>0)) return '采购清单中已有预登记但未接收的鱼只，请先确认成本并按清单接收，避免重复增加采购数量。';
  return '';
}

export function normalizeDirectIntakeInput(raw, today) {
  if (!raw || Array.isArray(raw) || Object.keys(raw).some(k => !['siteId','batchId','expectedRevision','expectedCostingRevision','clientMutationId','date','entries','proofPhotos','reason','notes','mode','disposition'].includes(k))) fail('直接入库请求字段无效');
  if (raw.mode !== 'direct' || !['live','arrival_dead'].includes(raw.disposition)) fail('请选择活鱼入库或到货报损');
  if (!Array.isArray(raw.entries) || !raw.entries.length || raw.entries.length > 100) fail('每次请选择1至100个明细');
  const entries = raw.entries.map((entry, index) => {
    if (!entry || Array.isArray(entry) || Object.keys(entry).some(k => !['productId','boxNo','quantity','subTankId'].includes(k))) fail('直接入库明细字段无效');
    if (!text(entry.productId) || text(entry.productId).length > 120 || (entry.boxNo !== undefined && typeof entry.boxNo !== 'string') || text(entry.boxNo).length > 120) fail('请选择商品');
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity <= 0 || entry.quantity > 500) fail('数量须为1至500的整数');
    if (raw.disposition === 'live' && !text(entry.subTankId)) fail('活鱼入库请选择目标子缸');
    if (raw.disposition === 'arrival_dead' && text(entry.subTankId)) fail('到货死亡不能放入鱼缸');
    return { productId: text(entry.productId), boxNo: text(entry.boxNo), stockedQuantity: raw.disposition === 'live' ? entry.quantity : 0,
      lostQuantity: raw.disposition === 'arrival_dead' ? entry.quantity : 0, subTankId: text(entry.subTankId) };
  });
  const { mode, disposition, ...common } = raw;
  // Reuse the authoritative date, quantity and uploaded death-photo validation.
  const checked = normalizeReceivingInput({ ...common, entries: entries.map((entry,index) => ({ boxId: `direct-box-${index}`, itemId: `direct-item-${index}`, stockedQuantity: entry.stockedQuantity, lostQuantity: entry.lostQuantity, subTankId: entry.subTankId })) }, today);
  return { ...checked, mode, disposition, entries };
}

export function planBatchDirectIntake({state,batch,input,operator,operatorId,now=new Date().toISOString()}) {
  const blocked = directIntakeBlockedReason(state,batch); if (blocked) fail(blocked,409,'BATCH_DIRECT_INTAKE_BLOCKED');
  if (input.expectedRevision !== Number(batch.receiving?.revision || 0) || input.expectedCostingRevision !== Number(batch.costingRevision || 0)) fail('批次资料或入库记录已变化，请刷新后重试',409,'BATCH_RECEIVING_VERSION_CONFLICT');
  const products = new Map(list(state.products).map(product => [product.id,product]));
  if (products.size !== list(state.products).length) fail('商品编号重复，请先核对商品档案',409);
  const procurement = structuredClone(batch.procurement);
  if (!procurement || procurement.status !== 'draft') fail('请先创建待核算采购批次',409);
  const receiptId=`receipt-${randomUUID()}`,stockItems=[],lossRecords=[],bioRecords=[],storedEntries=[],originalOrdinals=new Map();
  for(const slot of receiptSlots(batch)){const k=slot.originalSource.boxId?JSON.stringify([slot.originalSource.boxId,slot.originalSource.itemId]):JSON.stringify(['unassigned',slot.lineId]);originalOrdinals.set(k,Math.max(originalOrdinals.get(k)||0,slot.originalSource.ordinal));}
  const entries = input.entries.map(entry => {
    const product = products.get(entry.productId);
    if (!product || product.archivedAt) fail('商品不存在或已归档，请重新选择',409);
    // A duplicate purchase-price line must not receive an arbitrary assignment.
    const candidates = procurement.lines.filter(line => line.productId === entry.productId);
    let line = candidates.length === 1 ? candidates[0] : null;
    if (!line) {
      line = { id: `line-${randomUUID()}`, productId:product.id, productName:product.name || '', size:product.size || '', origin:product.origin || '',
        ...(product.speciesId ? {speciesId:product.speciesId} : {}), quantity:0, unitPrice:0, unitPricePending:true, taxWeightPercent:100 };
      procurement.lines.push(line);
    }
    let box, item;
    if(entry.boxNo){
      box = procurement.boxes.find(box => box.boxNo === entry.boxNo);
      if (!box) { box = {id:`box-${randomUUID()}`,boxNo:entry.boxNo,items:[]}; procurement.boxes.push(box); }
      item = box.items.find(item => item.lineId === line.id);
      if (!item) { item = {id:`box-item-${randomUUID()}`,lineId:line.id,quantity:0,weightPercent:0};box.items.push(item); }
    }
    const count = entry.stockedQuantity + entry.lostQuantity;
    line.quantity += count;if(item)item.quantity += count;
    if(input.date<batch.arrivalDate)fail('接收日期不能早于批次到货日期');
    const groups=list(state.tankGroups).filter(g=>(g.siteId||'nanjing')===input.siteId).flatMap(g=>list(g.subTanks).filter(t=>t.id===entry.subTankId));
    if(entry.stockedQuantity&&groups.length!==1)fail('入缸目标不存在、重复或不属于当前场地',409);
    const sourceKey=box?JSON.stringify([box.id,item.id]):JSON.stringify(['unassigned',line.id]);
    const stored={boxId:box?.id||'',itemId:item?.id||'',lineId:line.id,productId:product.id,stockedQuantity:entry.stockedQuantity,lostQuantity:entry.lostQuantity,subTankId:entry.subTankId,stockItemIds:[],lossStockItemIds:[],ordinalStart:originalOrdinals.get(sourceKey)||0};
    for(let index=0;index<count;index++){
      const dead=index>=entry.stockedQuantity,stockId=`stock-${randomUUID()}`,ordinal=(originalOrdinals.get(sourceKey)||0)+1;originalOrdinals.set(sourceKey,ordinal);
      let fish={id:stockId,siteId:input.siteId,batchId:batch.id,productId:product.id,subTankId:dead?'':entry.subTankId,inDate:input.date,status:'healthy',sold:false,lost:dead,basePrice:Math.max(0,Number(product.defaultPrice)||0),priceMode:'product',priceOverridden:false,commissionRate:0,code:'',notes:input.notes,entryDisposition:dead?'arrival_dead':'stocked',neverEnteredTank:dead,procurementSource:{receiptId,lineId:line.id,boxId:box?.id||'',itemId:item?.id||'',ordinal},...(dead?{lossDate:input.date,lossReason:input.reason,lossProof:input.proofPhotos}:{})};
      if(!dead)fish=preserveStockEntrySnapshot({item:fish,tankGroups:state.tankGroups,sites:state.sites,operator,recordedAt:now});
      stockItems.push(fish);stored[dead?'lossStockItemIds':'stockItemIds'].push(stockId);
      if(dead){const lossId=`loss-${randomUUID()}`,bioId=`bio-${randomUUID()}`;lossRecords.push({id:lossId,siteId:input.siteId,stockItemId:stockId,date:input.date,reason:input.reason,proofPhotos:input.proofPhotos,operator,createdAt:now,sourceBioRecordId:bioId,productName:product.name,fishCode:'',subTankId:'',tankGroupId:'',tankGroupName:'',subTankName:'',tankLocation:'到货死亡（未入缸）',tankName:'到货死亡（未入缸）',entryDisposition:'arrival_dead',receiptId});bioRecords.push({id:bioId,siteId:input.siteId,stockItemId:stockId,date:input.date,text:`到货死亡（未入缸）${input.reason?`：${input.reason}`:''}`,photos:input.proofPhotos,videos:[],sourceType:'stockLoss',sourceLossRecordId:lossId,operator,entryDisposition:'arrival_dead',receiptId});}
    }
    storedEntries.push(stored);return stored;
  });
  const normalized = normalizePurchaseProcurement(procurement,{confirmed:false});
  const receipt={id:receiptId,clientMutationId:input.clientMutationId,requestDigest:receivingDigest(input),operatorId,operator,date:input.date,createdAt:now,entries:storedEntries,proofPhotos:input.proofPhotos,reason:input.reason,notes:input.notes,mode:'direct',disposition:input.disposition};
  const next={...batch,procurement:{...normalized,updatedAt:now,updatedBy:operator},receivedEditAdminOnly:true,costingRevision:Number(batch.costingRevision||0)+1,receiving:{...batch.receiving,schemaVersion:1,revision:Number(batch.receiving?.revision||0)+1,receipts:[...list(batch.receiving?.receipts),receipt],...(!input.entries.every(e=>e.boxNo)?{packingSchemaVersion:1}:{})}};
  if(next.receiving.packingSchemaVersion===1)next.receiving.packingSummary=packingSummary(next);
  const operationLog={id:`log-${randomUUID()}`,time:now,operator,module:'采购批次',action:input.disposition==='live'?'活鱼直接入库':'到货报损',detail:`批次「${batch.batchNo}」入缸${entries.reduce((n,e)=>n+e.stockedQuantity,0)}条，到货死亡${entries.reduce((n,e)=>n+e.lostQuantity,0)}条；采购价格、分箱和费用待核算；接收记录${receiptId}`};
  return {batch:next,receipt,stockItems,lossRecords,bioRecords,operationLog};
}
