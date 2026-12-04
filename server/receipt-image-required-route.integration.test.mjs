import test from 'node:test';
import assert from 'node:assert/strict';
import { startMutableRouteServer } from './test-support/mutable-route-server.mjs';
import { paymentProofFixture, evidencePng, EVIDENCE_TEST_KEYRING, PRICING_TEST_PASSWORD } from './test-support/payment-proof-fixture.mjs';
const time='2026-11-20T12:00:00+08:00';
const ok=r=>assert.equal(r.response.status,200,JSON.stringify(r.body));
const fail=r=>assert.ok(r.response.status>=400&&r.response.status<500,JSON.stringify(r.body));
const png=()=>`data:image/png;base64,${evidencePng().toString('base64')}`;
async function setup(t,customize=()=>{}){
 const fixture=paymentProofFixture();fixture.state.orders[0].status='shipped';
 fixture.state.shipments=[{id:'delivered',orderId:'proof-order',siteId:'nanjing',status:'delivered',shipMethod:'express',itemStockIds:['proof-fish'],shipDate:'2026-11-20',deliveredAt:time,actualShippingFee:0,packingProof:['one','two']}];
 customize(fixture.state);const s=await startMutableRouteServer(fixture,{env:{PERSONNEL_DATA_KEYRING_JSON:EVIDENCE_TEST_KEYRING}});t.after(s.stop);
 const tokens={};for(const who of ['pricing-editor','pricing-admin','finance-reviewer','other-owner'])tokens[who]=await s.login(who,PRICING_TEST_PASSWORD);
 const request=(path,body,who='pricing-editor')=>s.request(path,{token:tokens[who],...(body===undefined?{}:{body})});
 const upload=async n=>{const response=await fetch(`${s.baseUrl}/api/orders/payment-proof/evidence?orderId=proof-order`,{method:'POST',headers:{Authorization:`Bearer ${tokens['pricing-editor']}`,'Content-Type':'image/png','x-file-name':'receipt.png'},body:evidencePng({width:n})});const body=await response.json();assert.equal(response.status,200,JSON.stringify(body));return body.attachment.id;};
 return {...s,request,upload,complete:()=>request('/api/orders/complete',{orderId:'proof-order'})};
}
test('manual receipts require a real uploaded raster image; no-image, fabricated URL and metadata cannot bypass',async t=>{
 const s=await setup(t),before=await s.readPersistedState();
 const body={orderId:'proof-order',action:'add',payment:{id:'manual',amount:1000,type:'balance',time,paymentMethodId:'pm-wechat'}};
 for(const proof of [[],[''],['bank statement row'],['/uploads/proof.csv'],['/uploads/fake.png'],['https://example.com/fake.png'],['data:text/plain;base64,aGVsbG8=']]){fail(await s.request('/api/orders/payment',{...body,payment:{...body.payment,proof,paymentProofClaimId:'fake',evidenceAttachments:[{id:'ppe_'+'a'.repeat(32),mime:'image/png',size:10}]}},'finance-reviewer'));assert.deepEqual(await s.readPersistedState(),before);}
 ok(await s.request('/api/orders/payment',{...body,payment:{...body.payment,proof:[png()]}},'finance-reviewer'));
 fail(await s.complete());ok(await s.request('/api/orders/payment',{orderId:'proof-order',action:'verify',paymentId:'manual'},'finance-reviewer'));ok(await s.complete());
});
test('legacy cash registration cannot bypass images, while an unpaid existing order remains usable',async t=>{
 const s=await setup(t,state=>{Object.assign(state.orders[0],{paymentChannel:'cash',paymentAccount:'合成现金账户',paymentMethodId:'pm-cash'});});
 const before=await s.readPersistedState();const cash=await s.request('/api/orders/payment-claim',{orderId:'proof-order',amount:1000,time});fail(cash);assert.equal(cash.body.code,'PAYMENT_PROOF_EVIDENCE_REQUIRED');assert.deepEqual(await s.readPersistedState(),before);fail(await s.complete());
});
test('verified legacy receipts without images cannot complete, and pending receipts cannot be directly verified without evidence',async t=>{
 const s=await setup(t,state=>{state.orders[0].payments=[{id:'legacy',type:'balance',amount:1000,time,channel:'wechat',account:'合成微信收款账户',verificationStatus:'pending',recordSource:'statement',statementId:'statement-old'}];});
 const before=await s.readPersistedState();const verified=await s.request('/api/orders/payment',{orderId:'proof-order',action:'verify',paymentId:'legacy'},'finance-reviewer');fail(verified);assert.equal(verified.body.code,'PAYMENT_PROOF_EVIDENCE_REQUIRED');const completed=await s.complete();fail(completed);assert.ok(completed.body.completionFinancial.reasons.some(r=>r.code==='RECEIPT_PROOF_MISSING'));assert.deepEqual(await s.readPersistedState(),before);
});
test('explicit historical receipt supplementation resolves identical amounts and a disabled account without recording money twice',async t=>{
 const s=await setup(t,state=>{state.systemSettings.paymentMethods.find(m=>m.id==='pm-wechat').enabled=false;state.orders[0].payments=['old-one','old-two'].map(id=>({id,type:'balance',amount:500,time,channel:'wechat',account:'合成微信收款账户',paymentMethodId:'pm-wechat',verificationStatus:'verified',verifiedAt:time,verifiedBy:'old-finance',recordSource:'statement',statementId:`statement-${id}`}));});
 const before=await s.readPersistedState();fail(await s.complete());
 for(const [i,id] of ['old-one','old-two'].entries()){
  const evidenceId=await s.upload(8+i);const body={orderId:'proof-order',amount:500,time,matchingPaymentId:id,paymentMethodId:'disabled-or-mismatched-input-is-not-trusted',evidenceIds:[evidenceId]};
  fail(await s.request('/api/orders/payment-proof/submit',{...body,matchingPaymentId:'foreign-payment'}));
  fail(await s.request('/api/orders/payment-proof/submit',{...body,amount:499}));
  const submitted=await s.request('/api/orders/payment-proof/submit',body);ok(submitted);let current=(await s.readPersistedState()).orders[0];assert.equal(current.payments.length,2);assert.equal(current.payments.reduce((n,p)=>n+p.amount,0),1000);
  const claim=current.paymentClaims.at(-1);assert.equal(claim.matchingPaymentId,id);assert.equal(claim.account,'合成微信收款账户');fail(await s.complete());
  const detail=await s.request('/api/orders/payment-proof/detail?orderId=proof-order',undefined,'finance-reviewer');ok(detail);
  ok(await s.request('/api/orders/payment-proof/review',{orderId:'proof-order',claimId:claim.id,expectedVersion:claim.version,reviewToken:detail.body.reviewToken,decision:'approve',existingPaymentId:id},'finance-reviewer'));
 }
 ok(await s.complete());const after=(await s.readPersistedState()).orders[0];assert.equal(after.payments.length,2);
 for(const payment of after.payments){const {paymentProofClaimId,...unchanged}=payment;assert.ok(paymentProofClaimId);assert.deepEqual(unchanged,before.orders[0].payments.find(p=>p.id===payment.id));}
});
