import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeYoloOutput,
  iouXyxy,
  mapTrainingLabel,
  nmsClassAware,
  selectTopDetection,
} from './visionPostProcess.js';

test('mapTrainingLabel maps known labels and returns null for unknown or empty labels', () => {
  for (const [label, expected] of [
    ['Healthy', 'Healthy'],
    ['TiLV', 'Skin erosion'],
    ['Aeromonas', 'Red sores'],
    ['Unknown', null],
    ['', null],
  ]) {
    assert.equal(mapTrainingLabel(label), expected, label);
  }
});

test('mapTrainingLabel treats inherited object keys as unknown labels', () => {
  assert.equal(mapTrainingLabel('constructor'), null);
});

test('iouXyxy handles identical, disjoint, partially overlapping and zero-area boxes', () => {
  const box = [0, 0, 10, 10];
  const zeroArea = [0, 0, 0, 10];
  assert.equal(iouXyxy(box, box), 1);
  assert.equal(iouXyxy(box, [11, 0, 20, 10]), 0);
  assert.equal(iouXyxy(box, [5, 0, 15, 10]), 1 / 3);
  assert.equal(iouXyxy(zeroArea, zeroArea), 0);
});

test('nmsClassAware suppresses within a class at or above the threshold and sorts survivors', () => {
  const best = { cls: 'Red sores', conf: 0.9, box: [0, 0, 10, 10] };
  const atThreshold = { cls: best.cls, conf: 0.7, box: [0, 0, 5, 10] };
  const aboveThreshold = { ...best, conf: 0.8 };
  const belowThreshold = { cls: best.cls, conf: 0.6, box: [0, 0, 4, 10] };
  const otherClass = { ...best, cls: 'Skin erosion', conf: 0.95 };

  assert.deepEqual(
    nmsClassAware([belowThreshold, atThreshold, aboveThreshold, best, otherClass], 0.5),
    [otherClass, best, belowThreshold],
  );
});

const anchors = [
  // cx, cy, width, height, Healthy, Aeromonas, TiLV
  [20.35, 620.72, 81.7, 90.6, 0.1, 0.61, 0.22],
  [20.35, 620.72, 81.7, 90.6, 0.1, 0.87654, 0.22],
  [20.35, 620.72, 81.7, 90.6, 0.71234, 0.1, 0.15],
  [610.72, 20.32, 86.2, 81.4, 0.12, 0.18, 0.25],
  [300, 300, 20, 20, 0.24999, 0.1, 0.1],
];

for (const [layout, dims, values] of [
  ['channels-first', [1, 7, anchors.length], anchors[0].flatMap((_, channel) => anchors.map((row) => row[channel]))],
  ['channels-last', [1, anchors.length, 7], anchors.flat()],
]) {
  test(`decodeYoloOutput filters, clamps, scales, rounds and suppresses ${layout} detections`, () => {
    assert.deepEqual(decodeYoloOutput(Float32Array.from(values), dims, 320, 960), [
      { cls: 'Red sores', conf: 0.8765, box: [0, 863.1, 30.6, 960] },
      { cls: 'Healthy', conf: 0.7123, box: [0, 863.1, 30.6, 960] },
      { cls: 'Skin erosion', conf: 0.25, box: [283.8, 0, 320, 91.5] },
    ]);
  });
}

const singleAnchor = Float32Array.of(320, 320, 100, 100, 0.9, 0.1, 0.1);
const singleAnchorDims = [1, 1, 7];

test('decodeYoloOutput returns an empty array for invalid shapes, short buffers and invalid crop sizes', () => {
  for (const dims of [[1, 7], [2, 1, 7], [1, 1, 6]]) {
    assert.deepEqual(decodeYoloOutput(singleAnchor, dims, 320, 960), [], String(dims));
  }
  assert.deepEqual(decodeYoloOutput(singleAnchor.subarray(0, 6), singleAnchorDims, 320, 960), []);
  for (const [width, height] of [[0, 960], [320, -1], [NaN, 960], [320, Infinity]]) {
    assert.deepEqual(decodeYoloOutput(singleAnchor, singleAnchorDims, width, height), [], `${width} × ${height}`);
  }
});

test('decodeYoloOutput returns an empty array for invalid confidence thresholds', () => {
  for (const confThreshold of [0, -0.1, NaN, 1.01]) {
    assert.deepEqual(decodeYoloOutput(singleAnchor, singleAnchorDims, 320, 960, { confThreshold }), [], String(confThreshold));
  }
});

test('decodeYoloOutput returns an empty array for non-integer anchor dimensions', () => {
  const data = Float32Array.from([...singleAnchor, ...singleAnchor]);
  assert.deepEqual(decodeYoloOutput(data, [1, 1.5, 7], 320, 960), []);
});

test('decodeYoloOutput returns an empty array for invalid model input sizes', () => {
  for (const imgsz of [0, -1, NaN, Infinity]) {
    assert.deepEqual(decodeYoloOutput(singleAnchor, singleAnchorDims, 320, 960, { imgsz }), [], String(imgsz));
  }
});

test('decodeYoloOutput returns an empty array for invalid IoU thresholds', () => {
  for (const iouThreshold of [NaN, -0.01, 1.01]) {
    assert.deepEqual(decodeYoloOutput(singleAnchor, singleAnchorDims, 320, 960, { iouThreshold }), [], String(iouThreshold));
  }
});

test('selectTopDetection prefers the highest-confidence defect, then falls back to Healthy', () => {
  const healthy = { cls: 'Healthy', conf: 0.99 };
  const erosion = { cls: 'Skin erosion', conf: 0.5 };
  const redSores = { cls: 'Red sores', conf: 0.8 };

  assert.deepEqual(selectTopDetection([healthy, erosion]), erosion);
  assert.deepEqual(selectTopDetection([erosion, healthy, redSores]), redSores);
  assert.deepEqual(selectTopDetection([{ ...healthy, conf: 0.4 }, healthy]), healthy);
  assert.equal(selectTopDetection([]), null);
});
