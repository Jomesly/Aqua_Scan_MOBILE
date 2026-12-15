/**
 * Native Android camera capture wrapper backed by `@capacitor/camera`.
 * On desktop web, `isAvailable()` returns `false` so pages fall back cleanly to
 * `<input type="file" accept="image/*" capture="environment">`.
 */

import { Camera, CameraDirection, CameraResultType, CameraSource } from '@capacitor/camera';
import { isNativePlatform } from './mobile.js';

const CANCEL_RE = /cancel/i;

const MIME_BY_FORMAT = Object.freeze({
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
});

export class CameraUnavailableError extends Error {
  constructor(message = 'Native camera capture is only available in the native mobile app.') {
    super(message);
    this.name = 'CameraUnavailableError';
    this.code = 'UNAVAILABLE';
  }
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function makePhotoFile(base64String, format, side) {
  const cleanFormat = String(format || 'jpeg').toLowerCase().replace(/[^a-z0-9]/g, '');
  const mime = Object.hasOwn(MIME_BY_FORMAT, cleanFormat) ? MIME_BY_FORMAT[cleanFormat] : 'image/jpeg';
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const safeSide = String(side || 'A').toUpperCase().replace(/[^AB]/g, '') || 'A';
  const filename = `fish_side_${safeSide}.${ext}`;
  const bytes = base64ToUint8Array(base64String);

  if (typeof File === 'function') {
    return new File([bytes], filename, { type: mime });
  }
  const blob = new Blob([bytes], { type: mime });
  blob.name = filename;
  return blob;
}

/**
 * Factory allowing deterministic testing of native camera capture and web fallback.
 */
export function createFishCamera({ isNative = isNativePlatform, cameraPlugin = Camera } = {}) {
  return {
    isAvailable() {
      return Boolean(isNative());
    },

    /**
     * Launch native camera/gallery prompt with rear camera default, quality 90,
     * and EXIF orientation correction. Returns a `File`/`Blob`, or `null` if the
     * user cancels the picker.
     */
    async captureFishPhoto({ side = 'A', quality = 90, header = null } = {}) {
      if (!isNative()) {
        throw new CameraUnavailableError();
      }
      const cleanQuality = Number.isFinite(Number(quality))
        ? Math.min(100, Math.max(10, Math.round(Number(quality))))
        : 90;

      let photo;
      try {
        photo = await cameraPlugin.getPhoto({
          quality: cleanQuality,
          allowEditing: false,
          resultType: CameraResultType.Base64,
          source: CameraSource.Prompt,
          direction: CameraDirection.Rear,
          correctOrientation: true,
          saveToGallery: false,
          promptLabelHeader: typeof header === 'string' && header
            ? header
            : `Fish photo (Side ${String(side || 'A').toUpperCase()})`,
          promptLabelPhoto: 'Choose from Gallery',
          promptLabelPicture: 'Take Photo',
        });
      } catch (err) {
        const msg = String(err?.message || err || '');
        if (CANCEL_RE.test(msg)) return null;
        throw err;
      }

      if (!photo?.base64String) {
        return null;
      }
      return makePhotoFile(photo.base64String, photo.format, side);
    },
  };
}

export const fishCamera = createFishCamera();
export default fishCamera;
