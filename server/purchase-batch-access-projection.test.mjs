import test from 'node:test';
import assert from 'node:assert/strict';
import { batchEditLocksForResponse } from './purchase-batch-access-projection.mjs';

test('batch edit locks include received fish outside the visible stock without changing batch objects', () => {
  const batch = { id: 'nanjing-batch', stockedCount: 0, lossCount: 0 };
  const before = structuredClone(batch);
  const state = { stock: [{ id: 'moved', batchId: batch.id, siteId: 'jiangyin', sold: true }] };
  assert.deepEqual(batchEditLocksForResponse(state, [batch]), [batch.id]);
  assert.deepEqual(batch, before, 'derived UI permissions must not alter persisted batch payloads');
});

test('deleted historical fish and order snapshots remain received evidence', () => {
  const batch = { id: 'historical', stockedCount: 0, lossCount: 0 };
  assert.deepEqual(batchEditLocksForResponse({ approvalRequests: [{ status: 'approved', stockDetails: { items: [{ before: { batchId: batch.id } }] } }] }, [batch]), [batch.id]);
  assert.deepEqual(batchEditLocksForResponse({ orders: [{ items: [{ batchId: batch.id }] }] }, [batch]), [batch.id]);
  assert.deepEqual(batchEditLocksForResponse({ approvalRequests: [{ status: 'pending', stockDetails: { items: [{ before: { batchId: batch.id } }] } }] }, [batch]), []);
});

test('projected evidence is intersected with authorized batches and never returned as raw private data', () => {
  const visible = [{ id: 'visible' }, { id: 'new' }];
  assert.deepEqual(batchEditLocksForResponse({}, visible, ['visible', 'other-site-secret']), ['visible']);
  assert.deepEqual(batchEditLocksForResponse({}, [], ['other-site-secret']), []);
});
