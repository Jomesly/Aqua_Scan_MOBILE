import assert from 'node:assert/strict';
import test from 'node:test';
import { formatBatchAnswer, formatSegConf, normalizeBatchResult, normalizeProcessBatchPhotoOptions } from './batchPostProcess.js';

const paths = { photoPath: '/cache/batch.jpg', annotatedPath: '/cache/annotated.jpg' };
const legacyFish = { index: 12, box: [10, 20, 30, 40], seg_conf: 0.95, cls: 'Healthy', conf: 0.8 };

test('batch normalization drops malformed detections and replaces legacy classifications with counts', () => {
  const result = normalizeBatchResult({
    fish_count: 900,
    healthy_count: 900,
    flagged_count: 900,
    fish: [
      legacyFish,
      null,
      { ...legacyFish, box: [0, 0, 0, 4] },
      { ...legacyFish, box: [0, 0, 3] },
      { ...legacyFish, box: [0, 0, 3, Infinity] },
      { ...legacyFish, seg_conf: '0.95' },
      { ...legacyFish, seg_conf: -0.1 },
      { ...legacyFish, seg_conf: 1.1 },
      { ...legacyFish, index: 8, seg_conf: 0.81, cls: 'Unknown class', status: 'Healthy' },
      { ...legacyFish, index: 3, seg_conf: 0.72, cls: 'Red sores', status: 'Not screened' },
      { ...legacyFish, index: 17, seg_conf: 0.99, conf: NaN },
    ],
    reasons: ['Screening model unavailable.', '1 fish not screened.', 'Quality note: Photo is too dark.'],
  });
  assert.deepEqual(result.fish.map(({ index, status, cls, conf }) => [index, status, cls, conf]), [
    [1, 'Counted', 'Tilapia', 0.72],
    [2, 'Counted', 'Tilapia', 0.81],
    [3, 'Counted', 'Tilapia', 0.95],
    [4, 'Counted', 'Tilapia', 0.99],
  ]);
  assert.equal(result.fish_count, 4);
  assert.ok(!('healthy_count' in result) && !('flagged_count' in result));
  assert.deepEqual(result.reasons, ['Quality note: Photo is too dark.']);
});

test('batch normalization keeps the first fifty by native index and recounts the retained fish', () => {
  const fish = Array.from({ length: 55 }, (_, offset) => ({
    ...legacyFish,
    index: 65 - offset,
    box: [offset, 0, offset + 20, 40],
  }));
  const result = normalizeBatchResult({ fish });
  assert.equal(result.fish_count, 50);
  assert.deepEqual(result.fish.map(({ index }) => index), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.deepEqual(result.fish[0].box, [54, 0, 74, 40]);
  assert.deepEqual(result.fish.at(-1).box, [5, 0, 25, 40]);
});

test('batch answer reports only tilapia counted and formats segmentation confidence as a percent', () => {
  for (const fish_count of [0, 1, 3]) {
    assert.equal(formatBatchAnswer({ fish_count, healthy_count: 1, flagged_count: 2 }), `${fish_count} tilapia counted`);
  }
  assert.equal(formatSegConf(0.876), '88%');
  assert.equal(formatSegConf(1), '100%');
  assert.equal(formatSegConf(null), null);
});

test('batch options trim paths and apply confidence defaults', () => {
  assert.deepEqual(normalizeProcessBatchPhotoOptions({
    photoPath: `  ${paths.photoPath}\n`,
    annotatedPath: `\t${paths.annotatedPath} `,
  }), { ...paths, segConf: 0.45 });
});

test('batch options require nonblank paths without NUL bytes', () => {
  assert.throws(() => normalizeProcessBatchPhotoOptions(), { name: 'TypeError', message: /options object/ });
  for (const field of Object.keys(paths)) {
    for (const value of [undefined, ' \t']) {
      assert.throws(() => normalizeProcessBatchPhotoOptions({ ...paths, [field]: value }),
        { name: 'TypeError', message: new RegExp(field) });
    }
    assert.throws(() => normalizeProcessBatchPhotoOptions({ ...paths, [field]: 'photo\u0000.jpg' }),
      { name: 'TypeError', message: /NUL/ });
  }
});

test('batch options validate segmentation confidence and discard the legacy detection threshold', () => {
  for (const segConf of [0, -0.1, 1.01, NaN, Infinity]) {
    assert.throws(() => normalizeProcessBatchPhotoOptions({ ...paths, segConf }),
      { name: 'RangeError', message: /segConf/ });
  }
  assert.deepEqual(normalizeProcessBatchPhotoOptions({ ...paths, segConf: '1', detConf: -1 }), { ...paths, segConf: 1 });
});
