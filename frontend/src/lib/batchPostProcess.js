/**
 * Batch photo mode: pure helpers shared by the offline engine and the UI.
 * Batch mode identifies and COUNTS tilapia only; visual lesion screening stays in single-fish mode.
 * The native result comes from `BatchPipeline.kt` (Python mirror: `process_batch_photo()` in pipeline.py).
 * Native output is never trusted blindly: it is re-validated, capped, re-indexed and re-counted here.
 */

import { DEFAULT_DET_CONF, HEALTHY } from './visionPostProcess.js';

export const MAX_ADJUSTED_COUNT = 500;

function validAdjustedCount(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_ADJUSTED_COUNT
    ? value : null;
}

function validFishCount(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function effectiveBatchCount(batch) {
  const raw = batch && typeof batch === 'object' ? batch : {};
  const adjusted = validAdjustedCount(raw.adjusted_count);
  return adjusted === null ? validFishCount(raw.fish_count) : adjusted;
}

export function formatBatchAdjustment(batch) {
  const raw = batch && typeof batch === 'object' ? batch : {};
  const fishCount = validFishCount(raw.fish_count);
  const adjusted = validAdjustedCount(raw.adjusted_count);
  if (adjusted === null || adjusted === fishCount) return null;
  const delta = adjusted - fishCount;
  return `AI counted ${fishCount} · Adjusted ${delta < 0 ? `−${Math.abs(delta)}` : `+${delta}`}`;
}

export const DEFAULT_SEG_CONF = 0.45;
export const MAX_BATCH_FISH = 50;
export const BATCH_CLASS = 'Tilapia';
export const STATUS_COUNTED = 'Counted';
/** Shown wherever a batch round would otherwise carry a health verdict. */
export const BATCH_SCREENING_NOTE = 'Batch photos count tilapia only. Visual lesion screening runs automatically on single-fish photos.';

export const AUTO_HEALTHY_CONF = 0.45;
export const AUTO_DEFECT_CONF = 0.45;
export const AUTO_DEFECT_MAX_CONF = 0.55;
export const AUTO_HEALTHY_AREA_RATIO = 0.30;
export const AUTO_MAX_SEG_OVERRIDE = 4;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const unitConf = (v) => (finite(v) && v >= 0 && v <= 1 ? v : null);

// v1.1.0 batch results screened every fish; their screening notes no longer apply to a count.
const SCREENING_NOTE_RE = /not screened|screening model/i;

/** Batch notes worth showing: strings only, without the v1.1.0 per-fish screening notes. */
export function batchReasons(reasons) {
  return (Array.isArray(reasons) ? reasons : []).filter((x) => typeof x === 'string' && !SCREENING_NOTE_RE.test(x));
}

export function summarizeBatch(fish) {
  return { fish_count: Array.isArray(fish) ? fish.length : 0 };
}

/** "6 tilapia counted" (tilapia is its own plural). */
export function formatBatchAnswer(summary) {
  const n = Math.max(0, Math.trunc(Number(summary?.fish_count) || 0));
  return `${n} tilapia counted`;
}

/** Segmenter confidence as a whole percent ("87%"), or null when it is not a 0..1 number. */
export function formatSegConf(conf) {
  const c = unitConf(conf);
  return c === null ? null : `${Math.round(c * 100)}%`;
}

function normalizeFish(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const box = Array.isArray(raw.box) ? raw.box.map(Number) : [];
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= box[0] || box[3] <= box[1]) return null;
  const segConf = unitConf(raw.seg_conf);
  if (segConf === null) return null;
  return {
    index: Number.isInteger(raw.index) ? raw.index : Number.MAX_SAFE_INTEGER,
    box,
    seg_conf: segConf,
    // Identification comes from the segmenter alone, whatever an older native build sends.
    cls: BATCH_CLASS,
    conf: segConf,
    status: STATUS_COUNTED,
  };
}

/**
 * Validate a native batch result: drops malformed fish, keeps native order (by `index`), caps at 50,
 * re-indexes 1..N and recounts from the fish list.
 */
export function normalizeBatchResult(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const fish = (Array.isArray(r.fish) ? r.fish : [])
    .map(normalizeFish)
    .filter(Boolean)
    .sort((a, b) => a.index - b.index)
    .slice(0, MAX_BATCH_FISH)
    .map((f, i) => ({ ...f, index: i + 1 }));
  return {
    ok: r.ok !== false,
    ...summarizeBatch(fish),
    fish,
    annotated: r.annotated === true,
    reasons: batchReasons(r.reasons),
    quality: r.quality && typeof r.quality === 'object' ? r.quality : null,
  };
}

/** Validate `processBatchPhoto` options before crossing the native bridge. */
export function normalizeProcessBatchPhotoOptions(options) {
  if (!options || typeof options !== 'object') {
    throw new TypeError('processBatchPhoto requires an options object.');
  }
  const photoPath = typeof options.photoPath === 'string' ? options.photoPath.trim() : '';
  const annotatedPath = typeof options.annotatedPath === 'string' ? options.annotatedPath.trim() : '';
  if (!photoPath) throw new TypeError('photoPath must be a non-empty string.');
  if (!annotatedPath) throw new TypeError('annotatedPath must be a non-empty string.');
  if (photoPath.includes('\u0000') || annotatedPath.includes('\u0000')) {
    throw new TypeError('File paths must not contain NUL bytes.');
  }
  const segConf = options.segConf === undefined ? DEFAULT_SEG_CONF : Number(options.segConf);
  if (!Number.isFinite(segConf) || segConf <= 0 || segConf > 1) {
    throw new RangeError('segConf must be a finite number in (0, 1].');
  }
  return { photoPath, annotatedPath, segConf };
}

function boxAreaRatio(det, imgArea) {
  const box = det && Array.isArray(det.box) ? det.box : null;
  if (!box || box.length < 4) return 0;
  const w = Math.max(0, Number(box[2]) - Number(box[0]));
  const h = Math.max(0, Number(box[3]) - Number(box[1]));
  if (!Number.isFinite(w) || !Number.isFinite(h)) return 0;
  return (w * h) / imgArea;
}

/**
 * Deterministic Single-Fish vs. Batch-Photo decision rule.
 * Mirrors `AutoPipeline.decideAutoMode()` in Kotlin and `decide_auto_mode()` in Python.
 */
export function decideAutoMode(segBoxes, scrDets, imgWidth, imgHeight) {
  const segCount = Array.isArray(segBoxes) ? segBoxes.length : 0;
  if (segCount <= 1) return 'single';

  const w = Number(imgWidth) || 0;
  const h = Number(imgHeight) || 0;
  const imgArea = Math.max(1.0, w * h);
  const dets = Array.isArray(scrDets) ? scrDets : [];
  const healthyDets = dets.filter((d) => d && d.cls === HEALTHY && Number(d.conf) >= AUTO_HEALTHY_CONF);
  const defectDets = dets.filter((d) => d && d.cls !== HEALTHY && Number(d.conf) >= AUTO_DEFECT_CONF);

  if (
    healthyDets.length === 1
    && boxAreaRatio(healthyDets[0], imgArea) >= AUTO_HEALTHY_AREA_RATIO
    && segCount <= AUTO_MAX_SEG_OVERRIDE
  ) {
    return 'single';
  }

  if (
    defectDets.length >= 1
    && Math.max(...defectDets.map((d) => Number(d.conf) || 0)) >= AUTO_DEFECT_MAX_CONF
    && healthyDets.length === 0
    && segCount <= AUTO_MAX_SEG_OVERRIDE
  ) {
    return 'single';
  }

  return 'batch';
}

/** Validate `processAutoPhoto` options before crossing the native bridge. */
export function normalizeProcessAutoPhotoOptions(options) {
  if (!options || typeof options !== 'object') {
    throw new TypeError('processAutoPhoto requires an options object.');
  }
  const photoPath = typeof options.photoPath === 'string' ? options.photoPath.trim() : '';
  const annotatedPath = typeof options.annotatedPath === 'string' ? options.annotatedPath.trim() : '';
  if (!photoPath) throw new TypeError('photoPath must be a non-empty string.');
  if (!annotatedPath) throw new TypeError('annotatedPath must be a non-empty string.');
  if (photoPath.includes('\u0000') || annotatedPath.includes('\u0000')) {
    throw new TypeError('File paths must not contain NUL bytes.');
  }
  const detConf = options.detConf === undefined ? DEFAULT_DET_CONF : Number(options.detConf);
  if (!Number.isFinite(detConf) || detConf <= 0 || detConf > 1) {
    throw new RangeError('detConf must be a finite number in (0, 1].');
  }
  const segConf = options.segConf === undefined ? DEFAULT_SEG_CONF : Number(options.segConf);
  if (!Number.isFinite(segConf) || segConf <= 0 || segConf > 1) {
    throw new RangeError('segConf must be a finite number in (0, 1].');
  }
  return { photoPath, annotatedPath, detConf, segConf };
}

/** Validate a native `processAutoPhoto` result. */
export function normalizeAutoResult(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  if (r.mode === 'batch') {
    return { mode: 'batch', batch: normalizeBatchResult(r.batch) };
  }
  if (r.mode === 'single') {
    const s = r.single && typeof r.single === 'object' ? r.single : {};
    return {
      mode: 'single',
      single: {
        ok: s.ok !== false,
        reasons: Array.isArray(s.reasons) ? s.reasons.filter((x) => typeof x === 'string') : [],
        quality: s.quality && typeof s.quality === 'object' ? s.quality : null,
        board: null,
        outline: null,
        detections: Array.isArray(s.detections) ? s.detections : [],
        top: s.top && typeof s.top === 'object' ? s.top : null,
        length_cm: null,
        area_cm2: null,
        annotated: s.annotated === true,
      },
    };
  }
  throw new Error('Invalid auto vision result.');
}
