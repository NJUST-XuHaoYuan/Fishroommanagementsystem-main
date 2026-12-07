import test from 'node:test';
import assert from 'node:assert/strict';
import { startMutableRouteServer } from './test-support/mutable-route-server.mjs';
import { paymentProofFixture, PRICING_TEST_PASSWORD } from './test-support/payment-proof-fixture.mjs';
import { registeredOrderCashSummary } from './shipping-settlement.mjs';

const ok = r => assert.equal(r.response.status, 200, JSON.stringify(r.body));
const receipt = (id, amount, extra = {}) => ({ id, type: 'balance', amount, time: '2026-11-18T12:00:00', channel: 'wechat',
  account: '合成微信收款账户', verificationStatus: 'verified', ...extra });
const claim = (id, amount, extra = {}) => ({ id, status: 'pending', version: 1, amount, channel: 'wechat', account: '合成微信收款账户', ...extra });
async function setup(t, mutate = () => {}) {
  const fixture = paymentProofFixture(); mutate(fixture.state);
  const s = await startMutableRouteServer(fixture); t.after(s.stop);
  const token = await s.login('finance-reviewer', PRICING_TEST_PASSWORD);
  const request = (path, body) => s.request(path, { token, ...(body === undefined ? {} : { body }) });
  const overview = async () => { const r = await request('/api/finance/overview?siteId=nanjing'); ok(r); return r.body; };
  await overview();
  const importStatement = async (amount, id, notes = '', direction = '收入') => {
    const csvText = ['交易时间,交易单号,收支类型,交易金额,付款方,备注',
      `2026-11-18 12:00:00,${id},${direction},${amount},未核对付款方,${notes}`].join('\n');
    const r = await request('/api/finance/statements/import', { siteId: 'nanjing', paymentMethodId: 'pm-wechat', fileName: `${id}.csv`, csvText }); ok(r);
    const statement = (await overview()).statements.find(row => row.externalTransactionNo === id); assert(statement);
    return { result: r.body, statement };
  };
  const link = (statement, extra = {}) => request('/api/finance/statements/link', { action: 'link', orderId: 'proof-order', statementId: statement.id, ...extra });
  return { ...s, request, overview, importStatement, link };
}

test('legacy split pending evidence blocks duplicate bank imports and explicit new-receipt links', async t => {
  const s = await setup(t, state => { state.orders[0].items[0].price = 1700; state.orders[0].paymentClaims = [claim('split-a', 1699.97), claim('split-b', 0.03)]; });
  const { result, statement } = await s.importStatement(1700, 'BANK-DUPLICATE-SPLIT', 'SO-PROOF-TEST 鱼款');
  assert.equal(result.matchedCount, 0); assert.equal(statement.matchStatus, 'unmatched');
  assert(!statement.candidates.some(row => row.orderId === 'proof-order'));
  const before = await s.readPersistedState();
  const rejected = await s.link(statement); assert.equal(rejected.response.status, 400, JSON.stringify(rejected.body));
  assert.match(rejected.body.error, /超过剩余应收/);
  assert.deepEqual(await s.readPersistedState(), before);
  assert.deepEqual((await s.overview()).statements.find(row => row.id === statement.id), statement);
  assert.equal(registeredOrderCashSummary(before.orders[0]).recordedReceived, 1700);
});

test('legacy manual receipts without claims also reserve money against bank duplication', async t => {
  const s = await setup(t, state => { state.orders[0].payments = [receipt('legacy-manual', 1000)]; });
  const { result, statement } = await s.importStatement(1000, 'BANK-DUPLICATE-MANUAL', 'SO-PROOF-TEST 鱼款');
  assert.equal(result.matchedCount, 0);
  const before = await s.readPersistedState();
  assert.equal((await s.link(statement)).response.status, 400);
  assert.deepEqual(await s.readPersistedState(), before);
});

test('partial pending receipts allow only the true remainder; existing linked supplements count once', async t => {
  const s = await setup(t, state => {
    state.orders[0].payments = [receipt('existing', 200)];
    state.orders[0].paymentClaims = [claim('supplement', 200, { matchingPaymentId: 'existing' }), claim('new-pending', 400)];
  });
  const { result, statement } = await s.importStatement(400, 'BANK-ACTUAL-REMAINDER');
  assert.equal(result.matchedCount, 0);
  assert.equal(statement.candidates.find(row => row.orderId === 'proof-order').outstanding, 400);
  ok(await s.link(statement));
  const after = await s.readPersistedState(); assert.equal(after.orders[0].payments.length, 2);
  assert.equal(registeredOrderCashSummary(after.orders[0]).recordedReceived, 1000);
});

test('bank statement explicitly reuses an approved proof receipt without adding cash', async t => {
  const s = await setup(t, state => {
    state.orders[0].payments = [receipt('approved-receipt', 1000, { paymentProofClaimId: 'approved-claim' })];
    state.orders[0].paymentClaims = [claim('approved-claim', 1000, { status: 'approved', paymentId: 'approved-receipt' })];
  });
  const { result, statement } = await s.importStatement(1000, 'BANK-EXPLICIT-REUSE', 'SO-PROOF-TEST 鱼款');
  assert.equal(result.matchedCount, 0); assert.equal(statement.candidates[0].requiresPaymentSelection, true);
  assert.equal((await s.link(statement)).response.status, 400);
  ok(await s.link(statement, { existingPaymentId: 'approved-receipt' }));
  const after = await s.readPersistedState(); assert.equal(after.orders[0].payments.length, 1);
  assert.equal(after.orders[0].payments[0].statementId, statement.id);
  assert.equal(registeredOrderCashSummary(after.orders[0]).recordedReceived, 1000);
});

test('actual registered refunds allow recollection and expense statements reuse the refund', async t => {
  const s = await setup(t, state => {
    state.orders[0].payments = [receipt('original', 1000), receipt('refund', 100, { type: 'refund', verificationStatus: 'pending' })];
  });
  const income = await s.importStatement(100, 'BANK-RECOLLECT-AFTER-REFUND'); ok(await s.link(income.statement));
  const expense = await s.importStatement(100, 'BANK-ACTUAL-REFUND', 'SO-PROOF-TEST 退款', '支出');
  if (expense.statement.matchStatus === 'unmatched') ok(await s.link(expense.statement));
  const after = await s.readPersistedState();
  assert.equal(after.orders[0].payments.length, 3);
  assert.equal(after.orders[0].payments.find(p => p.id === 'refund').statementId, expense.statement.id);
  const cash = registeredOrderCashSummary(after.orders[0]); assert.equal(cash.netRecorded, 1000); assert.equal(cash.recordedRefunded, 100);
});
