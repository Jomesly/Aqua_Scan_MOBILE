import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AquaVisionUnavailableError,
  createAquaVision,
  normalizeProcessPhotoOptions,
} from './aquaVision.js';

const paths = {
  photoPath: '/cache/photo.jpg',
  annotatedPath: '/cache/annotated.jpg',
};
const paddedPaths = {
  photoPath: `  ${paths.photoPath}\n`,
  annotatedPath: `\t${paths.annotatedPath}  `,
};

test('batch photo processing rejects a web caller', async () => {
  const vision = createAquaVision({ isNative: () => false, plugin: {} });
  await assert.rejects(vision.processBatchPhoto(paths), AquaVisionUnavailableError);
});

test('batch photo processing dispatches normalized options on native and returns the plugin result', async () => {
  const result = { ok: true, fish_count: 0, fish: [] };
  const vision = createAquaVision({
    isNative: () => true,
    plugin: {
      async processBatchPhoto(options) {
        assert.deepEqual(options, { ...paths, segConf: 0.8 });
        return result;
      },
    },
  });
  assert.equal(await vision.processBatchPhoto({ ...paddedPaths, segConf: '0.8', detConf: 0.25 }), result);
});

test('normalizeProcessPhotoOptions trims paths and supplies defaults', () => {
  assert.deepEqual(normalizeProcessPhotoOptions(paddedPaths), {
    ...paths,
    detConf: 0.25,
  });
});

test('normalizeProcessPhotoOptions rejects missing, blank and NUL-containing paths', () => {
  assert.throws(() => normalizeProcessPhotoOptions(), { name: 'TypeError', message: /options object/ });
  for (const key of Object.keys(paths)) {
    const missingPath = { ...paths };
    delete missingPath[key];
    const error = { name: 'TypeError', message: new RegExp(key) };
    assert.throws(() => normalizeProcessPhotoOptions(missingPath), error);
    assert.throws(() => normalizeProcessPhotoOptions({ ...paths, [key]: ' \t' }), error);
    assert.throws(() => normalizeProcessPhotoOptions({ ...paths, [key]: '/cache/photo\u0000.jpg' }), {
      name: 'TypeError',
      message: /NUL bytes/,
    });
  }
});

test('normalizeProcessPhotoOptions rejects invalid detection confidence', () => {
  for (const detConf of [0, -1, NaN, 1.01, Infinity]) {
    assert.throws(() => normalizeProcessPhotoOptions({ ...paths, detConf }), {
      name: 'RangeError',
      message: /detConf/,
    });
  }
});

test('normalizeProcessPhotoOptions drops legacy board options without validating them', () => {
  assert.deepEqual(normalizeProcessPhotoOptions({
    ...paddedPaths, boardMode: true, boardWidthCm: -1, boardHeightCm: 'invalid', detConf: '0.6',
  }), { ...paths, detConf: 0.6 });
});

test('createAquaVision reports web unavailability and validates options before rejecting processing', async () => {
  const vision = createAquaVision({ isNative: () => false, plugin: {} });
  const message = 'On-device vision is only available in the native Android app.';

  assert.equal(vision.isAvailable(), false);
  assert.deepEqual(await vision.getModelInfo(), {
    name: 'yolov8s_best',
    available: false,
    error: message,
    classes: ['Healthy', 'Red sores', 'Skin erosion'],
  });
  await assert.rejects(vision.processPhoto(paths), (error) => {
    assert.ok(error instanceof AquaVisionUnavailableError);
    assert.equal(error.code, 'UNAVAILABLE');
    assert.equal(error.message, message);
    return true;
  });
  await assert.rejects(vision.processPhoto({ ...paths, photoPath: ' ' }), {
    name: 'TypeError',
    message: /photoPath/,
  });
});

test('createAquaVision delegates native calls and returns the exact plugin results', async () => {
  const modelInfo = { name: 'yolov8s_best', available: true };
  const result = { annotatedPath: paths.annotatedPath, detections: [] };
  const vision = createAquaVision({
    isNative: () => true,
    plugin: {
      getModelInfo: async () => modelInfo,
      processPhoto: async (options) => {
        assert.deepEqual(options, {
          ...paths,
          detConf: 1,
        });
        return result;
      },
    },
  });

  assert.equal(vision.isAvailable(), true);
  assert.equal(await vision.getModelInfo(), modelInfo);
  assert.equal(await vision.processPhoto({
    ...paddedPaths,
    boardMode: false,
    boardWidthCm: '35.5',
    boardHeightCm: '21',
    detConf: '1',
  }), result);
});

test('auto photo processing rejects a web caller', async () => {
  const vision = createAquaVision({ isNative: () => false, plugin: {} });
  await assert.rejects(vision.processAutoPhoto(paths), AquaVisionUnavailableError);
});

test('auto photo processing validates options before the web check', async () => {
  const vision = createAquaVision({ isNative: () => false, plugin: {} });
  await assert.rejects(vision.processAutoPhoto({ photoPath: '' , annotatedPath: paths.annotatedPath }), { name: 'TypeError' });
  await assert.rejects(vision.processAutoPhoto({ ...paths, segConf: 2 }), { name: 'RangeError' });
});

test('auto photo processing dispatches normalized options on native and returns the plugin result', async () => {
  const result = { mode: 'single', single: { ok: true } };
  const calls = [];
  const vision = createAquaVision({
    isNative: () => true,
    plugin: {
      async processAutoPhoto(options) {
        calls.push(options);
        return result;
      },
    },
  });
  assert.equal(await vision.processAutoPhoto({ ...paddedPaths, detConf: '0.3', segConf: '0.8' }), result);
  assert.equal(await vision.processAutoPhoto(paths), result);
  assert.deepEqual(calls, [
    { ...paths, detConf: 0.3, segConf: 0.8 },
    { ...paths, detConf: 0.25, segConf: 0.45 },
  ]);
});

test('auto photo processing never reaches the plugin with invalid native options', async () => {
  const vision = createAquaVision({
    isNative: () => true,
    plugin: { processAutoPhoto: () => assert.fail('Invalid options must not cross the native bridge') },
  });
  await assert.rejects(vision.processAutoPhoto({ ...paths, detConf: 0 }), { name: 'RangeError' });
  await assert.rejects(vision.processAutoPhoto(), { name: 'TypeError' });
});
