import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  DEFAULT_BOARD_HEIGHT_CM,
  DEFAULT_BOARD_WIDTH_CM,
  DEFAULT_DET_CONF,
  MAX_BOARD_CM,
  MODEL_CLASSES,
} from './visionPostProcess.js';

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

  const boardMode = options.boardMode === undefined ? true : Boolean(options.boardMode);
  const boardWidthCm = options.boardWidthCm === undefined ? DEFAULT_BOARD_WIDTH_CM : Number(options.boardWidthCm);
  const boardHeightCm = options.boardHeightCm === undefined ? DEFAULT_BOARD_HEIGHT_CM : Number(options.boardHeightCm);
  const detConf = options.detConf === undefined ? DEFAULT_DET_CONF : Number(options.detConf);

  if (!Number.isFinite(boardWidthCm) || boardWidthCm <= 0 || boardWidthCm > MAX_BOARD_CM) {
    throw new RangeError(`boardWidthCm must be a finite number in (0, ${MAX_BOARD_CM}].`);
  }
  if (!Number.isFinite(boardHeightCm) || boardHeightCm <= 0 || boardHeightCm > MAX_BOARD_CM) {
    throw new RangeError(`boardHeightCm must be a finite number in (0, ${MAX_BOARD_CM}].`);
  }
  if (!Number.isFinite(detConf) || detConf <= 0 || detConf > 1) {
    throw new RangeError('detConf must be a finite number in (0, 1].');
  }

  return {
    photoPath,
    annotatedPath,
    boardMode,
    boardWidthCm,
    boardHeightCm,
    detConf,
  };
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
  };
}

export const aquaVision = createAquaVision();
export default aquaVision;
