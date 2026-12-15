import assert from 'node:assert/strict';
import test from 'node:test';
import { formatBatchAnswer, normalizeBatchResult, normalizeProcessBatchPhotoOptions } from './batchPostProcess.js';

const paths = { photoPath: '/cache/batch.jpg', annotatedPath: '/cache/annotated.jpg' };
const healthy = { index: 12, box: [10, 20, 30, 40], seg_conf: 0.95, cls: 'Healthy', conf: 0.8 };

test('batch normalization drops malformed detections and derives status and counts after sorting', () => {
  const result = normalizeBatchResult({
    fish_count: 900,
    healthy_count: 900,
    flagged_count: 900,
    fish: [
      healthy,
      null,
      { ...healthy, box: [0, 0, 0, 4] },
      { ...healthy, box: [0, 0, 3] },
      { ...healthy, box: [0, 0, 3, Infinity] },
      { ...healthy, seg_conf: '0.95' },
      { ...healthy, seg_conf: -0.1 },
      { ...healthy, seg_conf: 1.1 },
      { ...healthy, index: 8, cls: 'Unknown class', status: 'Healthy' },
      { ...healthy, index: 3, cls: 'Red sores', status: 'Not screened' },
      { ...healthy, index: 17, conf: NaN },
    ],
  });
  assert.deepEqual(result.fish.map(({ index, status, cls, conf }) => [index, status, cls, conf]), [
    [1, 'Flagged', 'Red sores', 0.8],
    [2, 'Not screened', null, null],
    [3, 'Healthy', 'Healthy', 0.8],
    [4, 'Not screened', null, null],
  ]);
  assert.deepEqual([result.fish_count, result.healthy_count, result.flagged_count], [4, 1, 1]);
});

test('batch normalization keeps the first fifty by native index and recounts the retained fish', () => {
  const fish = Array.from({ length: 55 }, (_, offset) => ({
    ...healthy,
    index: 65 - offset,
    box: [offset, 0, offset + 20, 40],
    cls: offset < 5 ? 'Skin erosion' : 'Healthy',
  }));
  const result = normalizeBatchResult({ fish });
  assert.deepEqual([result.fish_count, result.healthy_count, result.flagged_count], [50, 50, 0]);
  assert.deepEqual(result.fish.map(({ index }) => index), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.deepEqual(result.fish[0].box, [54, 0, 74, 40]);
  assert.deepEqual(result.fish.at(-1).box, [5, 0, 25, 40]);
});

test('batch answer uses singular fish and appends the unscreened count only when present', () => {
  assert.equal(formatBatchAnswer({ fish_count: 1, healthy_count: 1, flagged_count: 0, unscreened_count: 0 }),
    '1 fish counted · 1 Healthy · 0 Flagged');
  assert.equal(formatBatchAnswer({ fish_count: 3, healthy_count: 0, flagged_count: 2, unscreened_count: 1 }),
    '3 fish counted · 0 Healthy · 2 Flagged · 1 not screened');
});

test('batch options trim paths and apply confidence defaults', () => {
  assert.deepEqual(normalizeProcessBatchPhotoOptions({
    photoPath: `  ${paths.photoPath}\n`,
    annotatedPath: `\t${paths.annotatedPath} `,
  }), { ...paths, segConf: 0.65, detConf: 0.25 });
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

test('batch options require both confidence thresholds in (0, 1]', () => {
  for (const field of ['segConf', 'detConf']) {
    for (const value of [0, -0.1, 1.01, NaN, Infinity]) {
      assert.throws(() => normalizeProcessBatchPhotoOptions({ ...paths, [field]: value }),
        { name: 'RangeError', message: new RegExp(field) });
    }
  }
  assert.deepEqual(normalizeProcessBatchPhotoOptions({ ...paths, segConf: 1, detConf: '1' }),
    { ...paths, segConf: 1, detConf: 1 });
});
