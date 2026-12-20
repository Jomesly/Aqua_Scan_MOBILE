import { Capacitor, registerPlugin } from '@capacitor/core';
import { DEFAULT_DET_CONF, MODEL_CLASSES } from './visionPostProcess.js';
import { normalizeProcessAutoPhotoOptions, normalizeProcessBatchPhotoOptions } from './batchPostProcess.js';

export const AQUA_VISION_MODEL_NAME = 'yolov8s_best';

const WEB_UNAVAILABLE_MESSAGE = 'On-device vision is only available in the native Android app.';

export class AquaVisionUnavailableError extends Error {
  constructor(message = WEB_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'AquaVisionUnavailableError';
    this.code = 'UNAVAILABLE';
  }
}

const NativeAquaVision = registerPlugin('AquaVision');

function defaultIsNative() {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Validate and normalize `processPhoto` arguments before crossing the native bridge.
 * Every photo is screened directly (there is no sampling board); unknown options are dropped.
 */
export function normalizeProcessPhotoOptions(options) {
  if (!options || typeof options !== 'object') {
    throw new TypeError('processPhoto requires an options object.');
  }
  const photoPath = typeof options.photoPath === 'string' ? options.photoPath.trim() : '';
  const annotatedPath = typeof options.annotatedPath === 'string' ? options.annotatedPath.trim() : '';
  if (!photoPath) {
    throw new TypeError('photoPath must be a non-empty string.');
  }
  if (!annotatedPath) {
    throw new TypeError('annotatedPath must be a non-empty string.');
  }
  if (photoPath.includes('\u0000') || annotatedPath.includes('\u0000')) {
    throw new TypeError('File paths must not contain NUL bytes.');
  }

  const detConf = options.detConf === undefined ? DEFAULT_DET_CONF : Number(options.detConf);

  if (!Number.isFinite(detConf) || detConf <= 0 || detConf > 1) {
    throw new RangeError('detConf must be a finite number in (0, 1].');
  }

  return { photoPath, annotatedPath, detConf };
}

/**
 * Factory allowing deterministic testing of both native dispatch and web fallback.
 */
export function createAquaVision({ isNative = defaultIsNative, plugin = NativeAquaVision } = {}) {
  return {
    isAvailable() {
      return Boolean(isNative());
    },

    async getModelInfo() {
      if (!isNative()) {
        return {
          name: AQUA_VISION_MODEL_NAME,
          available: false,
          error: WEB_UNAVAILABLE_MESSAGE,
          classes: [...MODEL_CLASSES],
        };
      }
      return plugin.getModelInfo();
    },

    async processPhoto(options) {
      const normalized = normalizeProcessPhotoOptions(options);
      if (!isNative()) {
        throw new AquaVisionUnavailableError();
      }
      return plugin.processPhoto(normalized);
    },

    async processBatchPhoto(options) {
      const normalized = normalizeProcessBatchPhotoOptions(options);
      if (!isNative()) {
        throw new AquaVisionUnavailableError();
      }
      return plugin.processBatchPhoto(normalized);
    },

    async processAutoPhoto(options) {
      const normalized = normalizeProcessAutoPhotoOptions(options);
      if (!isNative()) {
        throw new AquaVisionUnavailableError();
      }
      return plugin.processAutoPhoto(normalized);
    },
  };
}

export const aquaVision = createAquaVision();
export default aquaVision;
