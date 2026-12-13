/**
 * Pure post-processing helpers mirroring the Python (`screening.py` / `pipeline.py`)
 * and Android Kotlin (`OnnxScreener.kt` / `VisionPipeline.kt`) vision logic.
 */

export const HEALTHY = 'Healthy';
export const EROSION = 'Skin erosion';
export const RED_SORES = 'Red sores';

export const DEFECT_OF_LABEL = Object.freeze({
  Healthy: HEALTHY,
  TiLV: EROSION,
  Aeromonas: RED_SORES,
});

// Class index order in backend/models/yolov8s_best.pt: {0: 'Healthy', 1: 'Aeromonas', 2: 'TiLV'}
export const MODEL_CLASSES = Object.freeze([HEALTHY, RED_SORES, EROSION]);

export const IMGSZ = 640;
export const DEFAULT_DET_CONF = 0.25;
export const DEFAULT_NMS_IOU = 0.45;
export const DEFAULT_BOARD_WIDTH_CM = 32.0;
export const DEFAULT_BOARD_HEIGHT_CM = 20.0;
export const MAX_BOARD_CM = 100.0;

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function mapTrainingLabel(label) {
  if (typeof label !== 'string' || !label) return null;
  return Object.hasOwn(DEFECT_OF_LABEL, label) ? DEFECT_OF_LABEL[label] : null;
}

export function iouXyxy(a, b) {
  const ix1 = Math.max(a[0], b[0]);
  const iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(a[2], b[2]);
  const iy2 = Math.min(a[3], b[3]);
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
  const areaA = Math.max(0, a[2] - a[0]) * Math.max(0, a[3] - a[1]);
  const areaB = Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Class-aware greedy NMS sorted descending by confidence.
 */
export function nmsClassAware(detections, iouThreshold = DEFAULT_NMS_IOU) {
  if (!Array.isArray(detections) || detections.length === 0) return [];
  const groups = new Map();
  for (const det of detections) {
    const list = groups.get(det.cls);
    if (list) list.push(det);
    else groups.set(det.cls, [det]);
  }

  const kept = [];
  for (const group of groups.values()) {
    const remaining = [...group].sort((a, b) => b.conf - a.conf);
    while (remaining.length > 0) {
      const best = remaining.shift();
      kept.push(best);
      for (let i = remaining.length - 1; i >= 0; i -= 1) {
        if (iouXyxy(best.box, remaining[i].box) >= iouThreshold) {
          remaining.splice(i, 1);
        }
      }
    }
  }
  return kept.sort((a, b) => b.conf - a.conf);
}

/**
 * Decode a flattened YOLOv8 ONNX output tensor (`[1, 4 + C, N]` or `[1, N, 4 + C]`)
 * into crop-scaled, class-mapped, NMS-filtered detections.
 */
export function decodeYoloOutput(
  data,
  dims,
  imgWidth,
  imgHeight,
  {
    confThreshold = DEFAULT_DET_CONF,
    iouThreshold = DEFAULT_NMS_IOU,
    classes = MODEL_CLASSES,
    imgsz = IMGSZ,
  } = {},
) {
  if (!data || !Array.isArray(dims) || dims.length !== 3 || dims[0] !== 1) return [];
  if (!Number.isFinite(imgWidth) || imgWidth <= 0 || !Number.isFinite(imgHeight) || imgHeight <= 0) {
    return [];
  }
  if (!Number.isFinite(confThreshold) || confThreshold <= 0 || confThreshold > 1) {
    return [];
  }
  if (!Number.isFinite(iouThreshold) || iouThreshold < 0 || iouThreshold > 1) {
    return [];
  }
  if (!Number.isFinite(imgsz) || imgsz <= 0) {
    return [];
  }

  const numClasses = classes.length;
  const expectedChannels = 4 + numClasses;
  const [, d1, d2] = dims;
  const channelsFirst = d1 === expectedChannels;
  const channelsLast = d2 === expectedChannels;
  if (!channelsFirst && !channelsLast) return [];

  const numAnchors = channelsFirst ? d2 : d1;
  if (!Number.isInteger(numAnchors) || numAnchors <= 0) return [];
  const stride = channelsFirst ? numAnchors : expectedChannels;
  if (data.length < expectedChannels * numAnchors) return [];

  const sx = imgWidth / imgsz;
  const sy = imgHeight / imgsz;
  const candidates = [];

  for (let a = 0; a < numAnchors; a += 1) {
    let bestCls = -1;
    let bestScore = -Infinity;
    for (let c = 0; c < numClasses; c += 1) {
      const score = channelsFirst
        ? data[(4 + c) * stride + a]
        : data[a * stride + 4 + c];
      if (score > bestScore) {
        bestScore = score;
        bestCls = c;
      }
    }
    if (bestCls < 0 || bestScore < confThreshold) continue;

    let cx;
    let cy;
    let bw;
    let bh;
    if (channelsFirst) {
      cx = data[0 * stride + a];
      cy = data[1 * stride + a];
      bw = data[2 * stride + a];
      bh = data[3 * stride + a];
    } else {
      const base = a * stride;
      cx = data[base];
      cy = data[base + 1];
      bw = data[base + 2];
      bh = data[base + 3];
    }

    const x1 = Math.max(0, Math.min(imgsz, cx - bw / 2)) * sx;
    const y1 = Math.max(0, Math.min(imgsz, cy - bh / 2)) * sy;
    const x2 = Math.max(0, Math.min(imgsz, cx + bw / 2)) * sx;
    const y2 = Math.max(0, Math.min(imgsz, cy + bh / 2)) * sy;

    candidates.push({
      cls: classes[bestCls],
      conf: roundTo(bestScore, 4),
      box: [roundTo(x1, 1), roundTo(y1, 1), roundTo(x2, 1), roundTo(y2, 1)],
    });
  }

  return nmsClassAware(candidates, iouThreshold);
}

/**
 * Select the headline detection for a photo: any visible defect beats Healthy (paper Step 10).
 */
export function selectTopDetection(detections) {
  if (!Array.isArray(detections) || detections.length === 0) return null;
  const defects = detections.filter((d) => d.cls !== HEALTHY);
  const pool = defects.length > 0 ? defects : detections;
  let best = pool[0];
  for (let i = 1; i < pool.length; i += 1) {
    if (pool[i].conf > best.conf) best = pool[i];
  }
  return { cls: best.cls, conf: best.conf };
}
