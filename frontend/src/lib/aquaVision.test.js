import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AquaVisionUnavailableError,
  createAquaVision,
  normalizeProcessPhotoOptions,
} from './aquaVision.js';
import { MAX_BOARD_CM } from './visionPostProcess.js';

const paths = {
  photoPath: '/cache/photo.jpg',
  annotatedPath: '/cache/annotated.jpg',
};
const paddedPaths = {
  photoPath: `  ${paths.photoPath}\n`,
  annotatedPath: `\t${paths.annotatedPath}  `,
};

test('normalizeProcessPhotoOptions trims paths and supplies defaults', () => {
  assert.deepEqual(normalizeProcessPhotoOptions(paddedPaths), {
    ...paths,
    boardMode: true,
    boardWidthCm: 32,
    boardHeightCm: 20,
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

test('normalizeProcessPhotoOptions rejects invalid board dimensions and confidence', () => {
  for (const key of ['boardWidthCm', 'boardHeightCm', 'detConf']) {
    for (const value of [0, -1, NaN]) {
      assert.throws(() => normalizeProcessPhotoOptions({ ...paths, [key]: value }), {
        name: 'RangeError',
        message: new RegExp(key),
      }, `${key} = ${value}`);
    }
  }
  assert.throws(() => normalizeProcessPhotoOptions({ ...paths, detConf: 1.01 }), {
    name: 'RangeError',
    message: /detConf/,
  });
});

test('normalizeProcessPhotoOptions accepts both board dimensions at the maximum', () => {
  const options = normalizeProcessPhotoOptions({
    ...paths,
    boardWidthCm: MAX_BOARD_CM,
    boardHeightCm: MAX_BOARD_CM,
  });

  assert.equal(options.boardWidthCm, MAX_BOARD_CM);
  assert.equal(options.boardHeightCm, MAX_BOARD_CM);
});

test('normalizeProcessPhotoOptions rejects board dimensions above the maximum or infinite', () => {
  for (const key of ['boardWidthCm', 'boardHeightCm']) {
    for (const value of [MAX_BOARD_CM + 1, Infinity]) {
      assert.throws(() => normalizeProcessPhotoOptions({ ...paths, [key]: value }),
        RangeError, `${key} = ${value}`);
    }
  }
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
          boardMode: false,
          boardWidthCm: 35.5,
          boardHeightCm: 21,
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
