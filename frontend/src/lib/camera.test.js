import assert from 'node:assert/strict';
import test from 'node:test';
import { CameraDirection, CameraResultType, CameraSource } from '@capacitor/camera';
import { CameraUnavailableError, createFishCamera } from './camera.js';

test('fish camera is unavailable on the web', async (t) => {
  const getPhoto = t.mock.fn();
  const camera = createFishCamera({ isNative: () => false, cameraPlugin: { getPhoto } });

  assert.equal(camera.isAvailable(), false);
  await assert.rejects(camera.captureFishPhoto(), CameraUnavailableError);
  assert.equal(getPhoto.mock.callCount(), 0);
});

test('fish camera requests a rear camera or gallery photo and decodes it for the requested side', async (t) => {
  const getPhoto = t.mock.fn(async () => ({ base64String: 'AH//', format: 'png' }));
  const camera = createFishCamera({ isNative: () => true, cameraPlugin: { getPhoto } });

  assert.equal(camera.isAvailable(), true);
  const photo = await camera.captureFishPhoto({ side: 'B' });
  const [{ quality, source, direction, resultType, correctOrientation, saveToGallery }] = (
    getPhoto.mock.calls[0].arguments
  );
  assert.deepEqual({ quality, source, direction, resultType, correctOrientation, saveToGallery }, {
    quality: 90,
    source: CameraSource.Prompt,
    direction: CameraDirection.Rear,
    resultType: CameraResultType.Base64,
    correctOrientation: true,
    saveToGallery: false,
  });
  assert.ok(photo instanceof Blob);
  assert.equal(photo.name, 'fish_side_B.png');
  assert.equal(photo.type, 'image/png');
  assert.deepEqual(new Uint8Array(await photo.arrayBuffer()), new Uint8Array([0, 127, 255]));
});

test('fish camera clamps quality to the supported range', async (t) => {
  const getPhoto = t.mock.fn(async () => ({ base64String: '' }));
  const camera = createFishCamera({ isNative: () => true, cameraPlugin: { getPhoto } });

  await camera.captureFishPhoto({ quality: 5 });
  await camera.captureFishPhoto({ quality: 105 });

  assert.deepEqual(getPhoto.mock.calls.map(({ arguments: [options] }) => options.quality), [10, 100]);
});

test('fish camera returns null for cancellation or missing photo data and propagates other errors', async (t) => {
  const failure = new Error('Camera permission denied');
  const getPhoto = t.mock.fn(async () => ({ base64String: '' }));
  getPhoto.mock.mockImplementationOnce(async () => { throw new Error('User cancelled photos app'); });
  getPhoto.mock.mockImplementationOnce(async () => { throw failure; }, 2);
  const camera = createFishCamera({ isNative: () => true, cameraPlugin: { getPhoto } });

  assert.equal(await camera.captureFishPhoto(), null);
  assert.equal(await camera.captureFishPhoto(), null);
  await assert.rejects(camera.captureFishPhoto(), (error) => error === failure);
});
