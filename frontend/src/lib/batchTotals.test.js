import assert from 'node:assert/strict';
import test from 'node:test';
import { batchTotal } from './batchTotals.js';

test('batchTotal uses effective corrected counts', () => {
  assert.equal(batchTotal({ capture_mode: 'batch', fish: [], batches: [
    { fish_count: 11 }, { fish_count: 4, adjusted_count: 7 }, { fish_count: 5, adjusted_count: 0 },
  ] }), 18);
});

test('batchTotal preserves v1.1 batch fallback and mixed auto fallback', () => {
  assert.equal(batchTotal({ capture_mode: 'batch', fish: [{ id: 1 }, { id: 2 }], batches: [] }), 2);
  assert.equal(batchTotal({ capture_mode: 'auto', fish: [
    { photos: [{ batch: { id: 'a' } }] }, { photos: [{ batch: null }] }, { photos: [] },
  ], batches: [] }), 1);
});

test('batchTotal is safe for sparse and invalid restored batch data', () => {
  assert.equal(batchTotal({ capture_mode: 'batch', fish: [{ id: 1 }], batches: [{ fish_count: '9', adjusted_count: '2' }] }), 0);
  assert.equal(batchTotal({ capture_mode: 'single', fish: [], batches: undefined }), 0);
});
