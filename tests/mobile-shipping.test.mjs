import test from 'node:test';
import assert from 'node:assert/strict';
import { distinctPackingMedia, packingMedia, packingReady, samePackingMedia } from '../src/app/utils/mobileShipping.mjs';

test('express shipment requires two distinct photos, not a video or duplicate URLs', () => {
  assert.equal(packingReady({ shipMethod: 'express', packingProof: ['a', 'a'], packingVideos: ['v'] }), false);
  assert.equal(packingReady({ shipMethod: 'express', packingProof: ['a', 'b'] }), true);
  assert.equal(packingReady({ packingProof: ['a'] }), false);
});
test('pickup requires video even when photos are sufficient for express', () => {
  assert.equal(packingReady({ shipMethod: 'pickup', packingProof: ['a', 'b'] }), false);
  assert.equal(packingReady({ shipMethod: 'pickup', packingVideos: ['v'] }), true);
});
test('media normalization excludes invalid and blank values without changing order', () => {
  assert.deepEqual(distinctPackingMedia([' a ', null, 'a', '', 1, 'b']), ['a', 'b']);
  assert.deepEqual(packingMedia(null), { photos: [], videos: [] });
  assert.equal(samePackingMedia({ photos: ['a'], videos: [] }, { photos: ['a'], videos: [] }), true);
  assert.equal(samePackingMedia({ photos: ['a'], videos: [] }, { photos: ['a'], videos: ['v'] }), false);
});
