import { randomUUID } from 'node:crypto';
import { normalizeReceivingInput, planBatchReceiving, receivingDigest, receivingFail, receivingBlockedReason, receivingSources } from './purchase-batch-receiving-rules.mjs';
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
    if (!text(entry.productId) || text(entry.productId).length > 120 || !text(entry.boxNo) || text(entry.boxNo).length > 120) fail('请选择商品并填写来源箱号');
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
    let box = procurement.boxes.find(box => box.boxNo === entry.boxNo);
    if (!box) { box = {id:`box-${randomUUID()}`,boxNo:entry.boxNo,items:[]}; procurement.boxes.push(box); }
    let item = box.items.find(item => item.lineId === line.id);
    if (!item) { item = {id:`box-item-${randomUUID()}`,lineId:line.id,quantity:0,weightPercent:0};box.items.push(item); }
    const count = entry.stockedQuantity + entry.lostQuantity;
    line.quantity += count; item.quantity += count;
    return {boxId:box.id,itemId:item.id,stockedQuantity:entry.stockedQuantity,lostQuantity:entry.lostQuantity,subTankId:entry.subTankId};
  });
  const normalized = normalizePurchaseProcurement(procurement,{confirmed:false});
  const preparedBatch = {...batch,procurement:{...normalized,updatedAt:now,updatedBy:operator}};
  const planned = planBatchReceiving({state,batch:preparedBatch,input:{...input,entries},operator,operatorId,now,allowPendingCost:true});
  planned.receipt.requestDigest = receivingDigest(input);
  planned.receipt.mode = 'direct'; planned.receipt.disposition = input.disposition;
  planned.batch.costingRevision = Number(batch.costingRevision || 0) + 1;
  planned.operationLog.action = input.disposition === 'live' ? '活鱼直接入库' : '到货报损';
  planned.operationLog.detail += '；采购价格、箱重和费用待核算';
  return planned;
}
