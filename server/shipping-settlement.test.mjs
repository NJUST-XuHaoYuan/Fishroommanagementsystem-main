import test from 'node:test';
import assert from 'node:assert/strict';
import { afterSalesRefundAdjustment, orderReceivable, shippingSettlementSummary, registeredOrderCashSummary, allocateShippingProof, validateShippingReceipt, planShippingRefund } from './shipping-settlement.mjs';
import { paymentProofDetail, planPaymentProofSubmission, planPaymentProofReview, paymentProofReviewToken } from './payment-proof-rules.mjs';

const now = '2026-11-25T12:00:00+08:00';
const order = extra => ({ id:'o', source:'私域线上', status:'pending', shippingFeeMode:'prepaid', shippingSettlementTiming:'before_shipping', shippingFee:50, items:[{stockItemId:'fish',price:1000}], discount:0,packagingFee:0,payments:[],paymentClaims:[],...extra });
const shipment = extra => ({id:'s',orderId:'o',status:'shipped',itemStockIds:['fish'],actualShippingFee:40,...extra});
const receipt = (id, amount, shippingAmount, extra={})=>({id,type:'balance',amount,shippingAmount,verificationStatus:'verified',...extra});

test('prepay and deferred charge different receivables, unknown and real zero are distinct',()=>{
  assert.equal(shippingSettlementSummary(order(),[]).shippingDue,50);
  assert.equal(shippingSettlementSummary(order({shippingSettlementTiming:'after_shipping',shippingFee:0}),[]).shippingDue,0);
  assert.equal(shippingSettlementSummary(order(),[shipment({actualShippingFee:0})]).finalized,false);
  const zero=shippingSettlementSummary(order(),[shipment({actualShippingFee:0,actualShippingFeeRecordedAt:now})]);
  assert.equal(zero.finalized,true);assert.equal(zero.shippingDue,0);
});
test('split shipment confirmed subtotals never imply final refund before remaining fish are dispatched',()=>{
  const o=order({items:[{stockItemId:'fish',price:500},{stockItemId:'fish2',price:500}],payments:[receipt('p',1050,50)]});
  assert.equal(shippingSettlementSummary(o,[shipment()]).shippingDue,50);
  assert.equal(shippingSettlementSummary(o,[shipment()]).toRefund,0);
  const deferred={...o,shippingSettlementTiming:'after_shipping',shippingFee:0};
  assert.equal(shippingSettlementSummary(deferred,[shipment()]).shippingDue,40);
  assert.equal(shippingSettlementSummary(deferred,[shipment()]).finalized,false);
  const done=shippingSettlementSummary(o,[shipment(),shipment({id:'s2',itemStockIds:['fish2'],actualShippingFee:0,actualShippingFeeRecordedAt:now})]);
  assert.equal(done.toRefund,10);
});
test('registered pending freight reserves collection but cannot refund while merchandise remains unpaid',()=>{
  const o=order({shippingSettlementTiming:'after_shipping',shippingFee:0,paymentClaims:[{id:'c',status:'pending',purpose:'shipping_fee',amount:40,shippingAmount:40}]});
  const summary=shippingSettlementSummary(o,[shipment()]);
  assert.equal(summary.toCollect,0);assert.equal(summary.verifiedShippingReceived,0);assert.equal(summary.status,'proof_pending');assert.equal(summary.toRefund,0);
  o.paymentClaims[0].status='rejected';assert.equal(shippingSettlementSummary(o,[shipment()]).toCollect,40);
});
test('receipts allocate merchandise first and later freight never duplicates earlier declarations',()=>{
  const o=order();assert.deepEqual(allocateShippingProof(o,[],1050),{purpose:'order',shippingAmount:50,goodsAmount:1000});
  o.paymentClaims=[{id:'c',status:'pending',amount:1000,shippingAmount:0,purpose:'order'}];
  assert.equal(validateShippingReceipt(o,[],50,'shipping_fee').shippingAmount,50);
  assert.throws(()=>validateShippingReceipt(o,[],51,'shipping_fee'),error=>error.code==='PAYMENT_PROOF_SHIPPING_OVERPAID');
});
test('refunds reserve the confirmed excess exactly once without reducing merchandise receivable',()=>{
  const o=order({payments:[receipt('p',1050,50)]});
  const planned=planShippingRefund(o,[shipment()],{amount:10,time:now,reason:'运费差额'},{now,account:{username:'owner'},createId:()=> 'r'});
  assert.equal(planned.payment.refundCategory,'shipping_fee');assert.equal(planned.payment.verificationStatus,'pending');
  assert.equal(shippingSettlementSummary(planned.order,[shipment()]).toRefund,0);
  assert.equal(shippingSettlementSummary(planned.order,[shipment()]).pendingRefundAmount,10);
  assert.throws(()=>planShippingRefund(planned.order,[shipment()],{amount:10,time:now},{now,account:{username:'owner'},createId:()=> 'r2'}));
});

test('freight refund snapshots distinguish outbound from shipped and do not include fish returns', () => {
  const o = order({ payments: [receipt('p', 1050, 50)] });
  for (const [status, expected] of [['outbound', 'before_shipment'], ['shipped', 'after_shipment'], ['delivered', 'after_shipment']]) {
    const { payment } = planShippingRefund(o, [shipment({ status })], { amount: 10, time: now },
      { now, account: { username: 'owner' }, createId: () => 'refund' });
    assert.equal(payment.refundStage, expected);
    assert.equal(payment.refundOccurredAt, now);
    assert.deepEqual(payment.refundItems, []);
  }
});

function proofFixture(o=order()){
 const account={id:'admin',username:'admin',accessRole:'admin'};
 const evidence={id:'ppe_'+'a'.repeat(32),orderId:'o',uploaderPersonnelId:'admin',uploaderUsername:'admin',createdAt:new Date().toISOString(),size:100,mime:'image/jpeg',sha256:'a'};
 const state={orders:[o],personnel:[account],shipments:[],paymentEvidenceAttachments:[evidence],systemSettings:{paymentMethods:[{id:'cash',name:'现金',channel:'cash',account:'现金',enabled:true}]}};
 Object.assign(o,{paymentChannel:'cash',paymentAccount:'现金'});
 return {o,account,state,body:{amount:1050,time:now,paymentMethodId:'cash',evidenceIds:[evidence.id],purpose:'order',shippingAmount:50}};
}
test('valid prepay proof survives later carrier cost decrease; settled freight allocation is retained',()=>{
 const f=proofFixture();
 const submitted=planPaymentProofSubmission(f.state,f.o,f.account,f.body,{amountDue:1050,now,createId:()=> 'c'});
 assert.equal(submitted.claim.shippingDueAtSubmission,50);
 const o=submitted.order;f.state.shipments=[shipment()];f.state.orders=[o];
 const reviewed=planPaymentProofReview(o,f.account,{claimId:'c',expectedVersion:1,reviewToken:paymentProofReviewToken(o),decision:'approve'},{amountDue:1040,now,createPaymentId:()=> 'p',state:f.state});
 assert.equal(reviewed.order.payments[0].shippingAmount,50);
 assert.equal(shippingSettlementSummary(reviewed.order,f.state.shipments).toRefund,10);
});
test('new freight claims cannot overbook pending claims, spoof allocation, or become ordinary receipts',()=>{
 const f=proofFixture(order({shippingSettlementTiming:'after_shipping',shippingFee:0,payments:[receipt('g',1000,0,{channel:'cash',account:'现金'})]}));
 f.state.shipments=[shipment({actualShippingFee:60})];
 assert.throws(()=>planPaymentProofSubmission(f.state,f.o,f.account,{...f.body,amount:61,purpose:'shipping_fee',shippingAmount:61},{amountDue:1060,now,createId:()=> 'c'}));
 assert.throws(()=>planPaymentProofSubmission(f.state,f.o,f.account,{...f.body,amount:60,purpose:'shipping_fee',shippingAmount:0},{amountDue:1060,now,createId:()=> 'c'}));
 const submitted=planPaymentProofSubmission(f.state,f.o,f.account,{...f.body,amount:60,purpose:'shipping_fee',shippingAmount:60},{amountDue:1060,now,createId:()=> 'c'});
 const o=submitted.order;
 const reviewed=planPaymentProofReview(o,f.account,{claimId:'c',expectedVersion:1,reviewToken:paymentProofReviewToken(o),decision:'approve'},{amountDue:1060,now,createPaymentId:()=> 'p',state:f.state});
 assert.equal(reviewed.order.payments[1].type,'shipping_fee');assert.equal(reviewed.order.payments[1].shippingAmount,60);
 assert.equal(paymentProofDetail({...f.state,orders:[o]},o,f.account,1060,true).shippingSettlement.toCollect,0);
});
test('bank-first receipt proof links the existing record and never invents a duplicate',()=>{
 const f=proofFixture(order({payments:[receipt('bank',1050,50,{channel:'cash',account:'现金'})]}));
 const submitted=planPaymentProofSubmission(f.state,f.o,f.account,f.body,{amountDue:1050,now,createId:()=> 'c'});
 assert.equal(submitted.claim.matchingPaymentId,'bank');
 const o=submitted.order;
 const review={claimId:'c',expectedVersion:1,reviewToken:paymentProofReviewToken(o),decision:'approve'};
 assert.throws(()=>planPaymentProofReview(o,f.account,review,{amountDue:1050,now,createPaymentId:()=> 'new',state:f.state}));
 const done=planPaymentProofReview(o,f.account,{...review,existingPaymentId:'bank'},{amountDue:1050,now,createPaymentId:()=> 'new',state:f.state});
 assert.equal(done.order.payments.length,1);assert.equal(done.order.payments[0].shippingAmount,50);
});

test('mixed ordinary refunds reserve their freight portion against any second difference refund',async()=>{
 const {validateOrderRefundAllocation}=await import('./shipping-settlement.mjs');
 const o=order({payments:[receipt('p',1050,50)]});
 assert.deepEqual(validateOrderRefundAllocation(o,1050),{shippingAmount:50,goodsAmount:1000});
 o.payments.push({id:'r',type:'refund',amount:1050,shippingAmount:50,verificationStatus:'pending'});
 assert.equal(shippingSettlementSummary(o,[shipment()]).toRefund,0);
 assert.throws(()=>validateOrderRefundAllocation(o,1));
});

test('bank-first prepayment receipt may receive its proof after carrier fee falls',()=>{
 const f=proofFixture(order({payments:[receipt('bank',1050,50,{channel:'cash',account:'现金'})]}));f.state.shipments=[shipment()];
 const submitted=planPaymentProofSubmission(f.state,f.o,f.account,f.body,{amountDue:1040,now,createId:()=> 'c'});
 assert.equal(submitted.claim.shippingAmount,50);assert.equal(submitted.claim.matchingPaymentId,'bank');
 assert.equal(shippingSettlementSummary(submitted.order,f.state.shipments).recordedShippingReceived,50);
});
test('refund evidence cannot be reused as income proof, including re-uploaded identical bytes',()=>{
 const f=proofFixture();f.state.paymentEvidenceAttachments[0].boundClaimIds=['shipping-refund:r'];
 assert.throws(()=>planPaymentProofSubmission(f.state,f.o,f.account,f.body,{amountDue:1050,now,createId:()=> 'c'}),error=>error.code==='PAYMENT_PROOF_DUPLICATE');
 const copied={...f.state.paymentEvidenceAttachments[0],id:'ppe_'+'b'.repeat(32),boundClaimIds:[]};f.state.paymentEvidenceAttachments.push(copied);
 assert.throws(()=>planPaymentProofSubmission(f.state,f.o,f.account,{...f.body,evidenceIds:[copied.id]},{amountDue:1050,now,createId:()=> 'c'}),error=>error.code==='PAYMENT_PROOF_DUPLICATE');
});
test('cancelled orders do not re-open freight collection after refunds',()=>{
 const o=order({status:'cancelled',payments:[receipt('p',1050,50),{id:'r',type:'refund',amount:1050,shippingAmount:50}]});
 const summary=shippingSettlementSummary(o,[shipment()]);assert.equal(summary.toCollect,0);assert.equal(summary.status,'not_applicable');
});

test('ordinary refunds reserve the whole-order excess without being reclassified as freight',()=>{
 for(const verificationStatus of ['pending','verified']){
  const ordinary={id:'ordinary',type:'refund',amount:10,shippingAmount:0,verificationStatus};
  const o=order({payments:[receipt('p',1050,50),ordinary]});
  const summary=shippingSettlementSummary(o,[shipment()]);
  assert.equal(summary.finalAmountDue,1040);assert.equal(summary.registeredOrderRefunded,10);
  assert.equal(summary.shippingRefunded,0);assert.equal(summary.orderRefundableAmount,0);assert.equal(summary.toRefund,0);
  assert.throws(()=>planShippingRefund(o,[shipment()],{amount:10,time:now},{now,account:{username:'owner'},createId:()=> 'again'}),error=>error.code==='SHIPPING_REFUND_EXCEEDS_AVAILABLE');
  assert.equal(ordinary.shippingAmount,0);
 }
});

test('freight refund cap is the smaller of freight excess and all verified money remaining above final due',()=>{
 const o=order({payments:[receipt('p',1050,50),{id:'ordinary',type:'refund',amount:4,shippingAmount:0,verificationStatus:'pending'}]});
 assert.equal(shippingSettlementSummary(o,[shipment()]).toRefund,6);
 assert.equal(shippingSettlementSummary(o,[shipment()],1044).toRefund,2);
 assert.equal(shippingSettlementSummary(o,[shipment()],NaN).toRefund,0);
 const onlyFreight=order({payments:[receipt('shipping-only',50,50)]});
 assert.equal(shippingSettlementSummary(onlyFreight,[shipment()]).toRefund,0);
});

test('final refund cap includes discount packaging and explicit or legacy damage adjustments',()=>{
 const ordinary={id:'goods-refund',type:'refund',amount:100,shippingAmount:0,verificationStatus:'verified'};
 const o=order({discount:50,packagingFee:15,payments:[receipt('p',1015,50),ordinary]});
 for(const ship of [shipment({status:'damaged',damageResolution:'refund',damageRefundAmount:100}),shipment({status:'damaged',damageResolution:'refund'})]){
  const summary=shippingSettlementSummary(o,[ship]);assert.equal(summary.finalAmountDue,905);
  assert.equal(summary.orderRefundableAmount,10);assert.equal(summary.toRefund,10);
 }
 const unchangedFreight=shippingSettlementSummary(o,[shipment({status:'damaged',damageResolution:'refund',damageRefundAmount:100,actualShippingFee:50})]);
 assert.equal(unchangedFreight.toRefund,0,'merchandise damage refunds must not create extra freight refunds');
});

test('a zero receivable does not cancel cash entries or authorize an extra refund', () => {
  const refund = { id: 'refund', type: 'refund', amount: 240, verificationStatus: 'verified' };
  const damaged = order({ status: 'completed', items: [{ price: 240 }], discount: 1, shippingFeeMode: 'free',
    payments: [receipt('paid', 239, 0), refund] });
  const shipments = [shipment({ status: 'damaged', damageResolution: 'refund', damageRefundAmount: 240 })];
  const summary = shippingSettlementSummary(damaged, shipments);
  assert.equal(summary.finalAmountDue, 0);
  assert.equal(summary.orderRefundableAmount, 0);
  assert.equal(registeredOrderCashSummary(damaged).netRecorded, -1);
  assert.equal(registeredOrderCashSummary(damaged).verifiedRefunded, 240);
  const noItems = order({ items: [], discount: 80, packagingFee: 15 });
  const empty = shippingSettlementSummary(noItems);
  assert.equal(empty.finalAmountDue, 0);
  assert.equal(empty.shippingDue, 50);
  assert.equal(empty.toCollect, 0);
  assert.equal(shippingSettlementSummary({ ...noItems, discount: 45 }).toCollect, 20);
});

test('completed order refunds lower outstanding receivables without changing original sale or freight', () => {
  const paid = receipt('paid', 405, 0);
  const refund = { id: 'refund', type: 'refund', amount: 405, recordSource: 'order', refundStage: 'after_shipment',
    verificationStatus: 'verified', refundOccurredAt: '2026-12-15T17:14:02' };
  const completed = order({ status: 'completed', loyaltyCompletedAt: '2026-12-15T03:29:33.433Z', shippingFeeMode: 'free',
    items: [{ price: 450 }], discount: 45, payments: [paid, refund] });
  const withRefund = extra => ({ ...completed, payments: [paid, { ...refund, ...extra }] });
  const pending = withRefund({ verificationStatus: 'pending' });
  assert.equal(orderReceivable(pending, [], { includePending: false }).calculatedReceivable, 405);
  assert.equal(orderReceivable(pending).calculatedReceivable, 0);
  assert.equal(orderReceivable(completed, [], { hasPlatformSettlement: true }).calculatedReceivable, 405);
  const adjusted = orderReceivable(completed, [shipment({ status: 'damaged', damageResolution: 'refund', damageRefundAmount: 45 })]);
  assert.equal(adjusted.damageRefundAdjustment, 45);
  assert.equal(adjusted.afterSalesRefundAdjustment, 360);
  assert.equal(adjusted.calculatedReceivable, 0);
  assert.equal(afterSalesRefundAdjustment(completed, 405), 405);
  assert.equal(shippingSettlementSummary(completed).finalAmountDue, 0);
  assert.equal(afterSalesRefundAdjustment(withRefund({ amount: 10.21 }), 405), 10.21);
  assert.equal(afterSalesRefundAdjustment(withRefund({ amount: 10.21 }), 400), 5.21);
  assert.equal(afterSalesRefundAdjustment(withRefund({ amount: 10.21 }), 394.79), 0);
  assert.equal(afterSalesRefundAdjustment(withRefund({ verificationStatus: 'pending' }), 405), 0);
  assert.equal(afterSalesRefundAdjustment(withRefund({ verificationStatus: 'pending' }), 405, true), 405);
  assert.equal(afterSalesRefundAdjustment(withRefund({ refundOccurredAt: '2026-12-15T11:29:32' }), 405), 0);
  for (const extra of [{ refundStage: undefined }, { refundStage: 'before_shipment' }, { recordSource: 'statement' },
    { refundCategory: 'shipping_fee' }, { verificationStatus: 'rejected' }, { amount: 406 }]) {
    assert.equal(afterSalesRefundAdjustment(withRefund(extra), 405, true), 0);
  }
  for (const status of ['pending', 'shipped', 'cancelled']) assert.equal(afterSalesRefundAdjustment({ ...completed, status }, 405), 0);
  assert.equal(afterSalesRefundAdjustment({ ...completed, payments: [{ ...paid, verificationStatus: 'pending' }, refund] }, 405, true), 0);
  assert.equal(afterSalesRefundAdjustment({ ...completed, payments: [paid, refund, refund] }, 405), 405);
  assert.equal(afterSalesRefundAdjustment({ ...completed, payments: [paid, refund, { ...refund, amount: 1 }] }, 405), 0);
  assert.equal(afterSalesRefundAdjustment({ ...completed, payments: [paid, { ...refund, amount: 100 },
    { ...refund, id: 'second', amount: 305 }] }, 405), 405);
  assert.equal(afterSalesRefundAdjustment(withRefund({ amount: 10 }), 410), 0);
});
