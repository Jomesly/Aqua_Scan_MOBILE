import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTO_DEFECT_CONF,
  AUTO_DEFECT_MAX_CONF,
  AUTO_HEALTHY_AREA_RATIO,
  AUTO_HEALTHY_CONF,
  AUTO_MAX_SEG_OVERRIDE,
  decideAutoMode,
  effectiveBatchCount,
  formatBatchAnswer,
  formatBatchAdjustment,
  formatSegConf,
  normalizeAutoResult,
  normalizeBatchResult,
  normalizeProcessAutoPhotoOptions,
  normalizeProcessBatchPhotoOptions,
} from './batchPostProcess.js';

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

test('batch adjustment helpers validate values and use the signed delta format', () => {
  assert.equal(effectiveBatchCount({ fish_count: 11 }), 11);
  assert.equal(effectiveBatchCount({ fish_count: 11, adjusted_count: 15 }), 15);
  assert.equal(effectiveBatchCount({ fish_count: 11, adjusted_count: 0 }), 0);
  assert.equal(effectiveBatchCount({ fish_count: 11, adjusted_count: '15' }), 11);
  assert.equal(formatBatchAdjustment({ fish_count: 11 }), null);
  assert.equal(formatBatchAdjustment({ fish_count: 11, adjusted_count: 11 }), null);
  assert.equal(formatBatchAdjustment({ fish_count: 11, adjusted_count: 15 }), 'AI counted 11 · Adjusted +4');
  assert.equal(formatBatchAdjustment({ fish_count: 11, adjusted_count: 9 }), 'AI counted 11 · Adjusted −2');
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

// ---- Automatic Single-vs-Batch decision rule (1:1 parity with Python decide_auto_mode and Kotlin AutoPipeline) ----

const healthyDet = (width = 300, conf = 0.45) => ({ cls: 'Healthy', conf, box: [0, 0, width, 100] });
const defectDet = (conf) => ({ cls: 'Red sores', conf, box: [0, 0, 50, 50] });
const segBoxes = (count) => Array.from({ length: count }, () => [0, 0, 24, 24]);

test('auto decision constants match the shared parity values', () => {
  assert.deepEqual(
    [AUTO_HEALTHY_CONF, AUTO_DEFECT_CONF, AUTO_DEFECT_MAX_CONF, AUTO_HEALTHY_AREA_RATIO, AUTO_MAX_SEG_OVERRIDE],
    [0.45, 0.45, 0.55, 0.30, 4],
  );
});

const autoCases = [
  [0, [], 'single'],
  [1, [healthyDet(), healthyDet()], 'single'],
  [2, [], 'batch'],
  [2, [healthyDet(299)], 'batch'],
  [2, [healthyDet(300)], 'single'],
  [2, [healthyDet(300, 0.449)], 'batch'],
  [2, [healthyDet(), healthyDet()], 'batch'],
  [2, [defectDet(0.549)], 'batch'],
  [2, [defectDet(0.55)], 'single'],
  [2, [healthyDet(299), defectDet(0.549)], 'batch'],
  [2, [healthyDet(299), defectDet(0.55)], 'batch'],
  [2, [healthyDet(300), defectDet(0.55)], 'single'],
  [2, [healthyDet(299, 0.449), defectDet(0.55)], 'single'],
  [2, [defectDet(0.449), defectDet(0.55)], 'single'],
  [4, [healthyDet()], 'single'],
  [4, [defectDet(0.55)], 'single'],
  [5, [healthyDet()], 'batch'],
  [5, [defectDet(0.55)], 'batch'],
];

for (const [count, dets, expected] of autoCases) {
  test(`decideAutoMode: ${count} segments + ${JSON.stringify(dets.map((d) => [d.cls, d.conf, d.box[2]]))} -> ${expected}`, () => {
    assert.equal(decideAutoMode(segBoxes(count), dets, 1000, 100), expected);
  });
}

test('decideAutoMode tolerates malformed inputs without throwing', () => {
  assert.equal(decideAutoMode(undefined, undefined, 1000, 100), 'single');
  assert.equal(decideAutoMode(null, [], 1000, 100), 'single');
  assert.equal(decideAutoMode(segBoxes(2), null, 1000, 100), 'batch');
  assert.equal(decideAutoMode(segBoxes(2), [null, undefined, {}], 1000, 100), 'batch');
  // Zero or missing dimensions clamp the image area to 1 so the healthy-area ratio cannot divide by zero.
  assert.equal(decideAutoMode(segBoxes(2), [healthyDet()], 0, 0), 'single');
  assert.equal(decideAutoMode(segBoxes(2), [{ cls: 'Healthy', conf: 0.9 }], 1000, 100), 'batch');
  assert.equal(decideAutoMode(segBoxes(2), [{ cls: 'Healthy', conf: 0.9, box: [0, 0, 5] }], 1000, 100), 'batch');
});

test('normalizeProcessAutoPhotoOptions trims paths and supplies detection and segmentation defaults', () => {
  assert.deepEqual(
    normalizeProcessAutoPhotoOptions({ photoPath: ` ${paths.photoPath}\n`, annotatedPath: `\t${paths.annotatedPath} ` }),
    { ...paths, detConf: 0.25, segConf: 0.45 },
  );
  assert.deepEqual(
    normalizeProcessAutoPhotoOptions({ ...paths, detConf: '0.3', segConf: '0.8' }),
    { ...paths, detConf: 0.3, segConf: 0.8 },
  );
});

test('normalizeProcessAutoPhotoOptions rejects bad options before they cross the native bridge', () => {
  assert.throws(() => normalizeProcessAutoPhotoOptions(), { name: 'TypeError', message: /options object/ });
  for (const key of Object.keys(paths)) {
    const error = { name: 'TypeError', message: new RegExp(key) };
    assert.throws(() => normalizeProcessAutoPhotoOptions({ ...paths, [key]: ' ' }), error);
    assert.throws(() => normalizeProcessAutoPhotoOptions({ ...paths, [key]: undefined }), error);
    assert.throws(() => normalizeProcessAutoPhotoOptions({ ...paths, [key]: '/cache/a\u0000.jpg' }), { name: 'TypeError', message: /NUL bytes/ });
  }
  for (const key of ['detConf', 'segConf']) {
    for (const value of [0, -1, NaN, 1.01, Infinity]) {
      assert.throws(() => normalizeProcessAutoPhotoOptions({ ...paths, [key]: value }),
        { name: 'RangeError', message: new RegExp(key) });
    }
  }
});

const batchPayload = {
  ok: true,
  annotated: true,
  fish_count: 2,
  reasons: [],
  quality: null,
  fish: [
    { index: 1, box: [0, 0, 24, 24], seg_conf: 0.95, cls: 'Tilapia', conf: 0.95, status: 'Counted' },
    { index: 2, box: [30, 0, 54, 24], seg_conf: 0.9, cls: 'Tilapia', conf: 0.9, status: 'Counted' },
  ],
};

test('normalizeAutoResult normalizes batch results through the count-only batch normalizer', () => {
  const result = normalizeAutoResult({ mode: 'batch', batch: batchPayload, single: { ok: false } });
  assert.equal(result.mode, 'batch');
  assert.equal('single' in result, false);
  assert.equal(result.batch.fish_count, 2);
  assert.deepEqual(result.batch.fish.map(({ status, cls }) => [status, cls]), [['Counted', 'Tilapia'], ['Counted', 'Tilapia']]);
});

test('normalizeAutoResult normalizes single results and drops measurement fields', () => {
  const top = { cls: 'Red sores', conf: 0.8 };
  const result = normalizeAutoResult({
    mode: 'single',
    single: {
      ok: true, annotated: true, top, reasons: ['Photo is dim.', 7, null], detections: [top],
      board: { x: 1 }, outline: [1], length_cm: 20, area_cm2: 5, quality: { brightness: 100 },
    },
    batch: batchPayload,
  });
  assert.equal(result.mode, 'single');
  assert.equal('batch' in result, false);
  assert.deepEqual(result.single, {
    ok: true, reasons: ['Photo is dim.'], quality: { brightness: 100 }, board: null, outline: null,
    detections: [top], top, length_cm: null, area_cm2: null, annotated: true,
  });
});

test('normalizeAutoResult defaults a sparse single result and rejects unknown modes', () => {
  assert.deepEqual(normalizeAutoResult({ mode: 'single' }).single, {
    ok: true, reasons: [], quality: null, board: null, outline: null,
    detections: [], top: null, length_cm: null, area_cm2: null, annotated: false,
  });
  assert.equal(normalizeAutoResult({ mode: 'single', single: { ok: false, annotated: 'yes' } }).single.ok, false);
  assert.equal(normalizeAutoResult({ mode: 'single', single: { annotated: 'yes' } }).single.annotated, false);
  for (const raw of [null, undefined, 'batch', {}, { mode: 'video' }, { mode: 'Batch' }]) {
    assert.throws(() => normalizeAutoResult(raw), { message: /Invalid auto vision result/ });
  }
});
