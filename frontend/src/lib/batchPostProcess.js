/**
 * Batch photo mode: pure helpers shared by the offline engine and the UI.
 * The native result comes from `BatchPipeline.kt` (Python mirror: `process_batch_photo()` in pipeline.py).
 * Native output is never trusted blindly: it is re-validated, capped, re-indexed and re-counted here.
 */
import { DEFAULT_DET_CONF, MODEL_CLASSES } from './visionPostProcess.js';

export const DEFAULT_SEG_CONF = 0.65;
export const MAX_BATCH_FISH = 50;
export const STATUS_HEALTHY = 'Healthy';
export const STATUS_FLAGGED = 'Flagged';
export const STATUS_NOT_SCREENED = 'Not screened';
export const BATCH_STATUSES = Object.freeze([STATUS_HEALTHY, STATUS_FLAGGED, STATUS_NOT_SCREENED]);

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const unitConf = (v) => (finite(v) && v >= 0 && v <= 1 ? v : null);

/** Status of one screened fish from its defect class: unknown or missing classes are "Not screened". */
export function batchStatusOf(cls) {
  if (!MODEL_CLASSES.includes(cls)) return STATUS_NOT_SCREENED;
  return cls === STATUS_HEALTHY ? STATUS_HEALTHY : STATUS_FLAGGED;
}

export function summarizeBatch(fish) {
  const list = Array.isArray(fish) ? fish : [];
  const count = (status) => list.filter((f) => f?.status === status).length;
  return {
    fish_count: list.length,
    healthy_count: count(STATUS_HEALTHY),
    flagged_count: count(STATUS_FLAGGED),
    unscreened_count: count(STATUS_NOT_SCREENED),
  };
}

/** "6 fish counted · 4 Healthy · 2 Flagged" (+ " · 1 not screened" only when some were not screened). */
export function formatBatchAnswer(summary) {
  const s = summary || {};
  const n = Number(s.fish_count) || 0;
  const parts = [`${n} fish counted`, `${Number(s.healthy_count) || 0} Healthy`, `${Number(s.flagged_count) || 0} Flagged`];
  const unscreened = Number(s.unscreened_count) || 0;
  if (unscreened > 0) parts.push(`${unscreened} not screened`);
  return parts.join(' · ');
}

function normalizeFish(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const box = Array.isArray(raw.box) ? raw.box.map(Number) : [];
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= box[0] || box[3] <= box[1]) return null;
  const segConf = unitConf(raw.seg_conf);
  if (segConf === null) return null;
  const known = MODEL_CLASSES.includes(raw.cls);
  const conf = known ? unitConf(raw.conf) : null;
  const cls = known && conf !== null ? raw.cls : null;
  return {
    index: Number.isInteger(raw.index) ? raw.index : Number.MAX_SAFE_INTEGER,
    box,
    seg_conf: segConf,
    cls,
    conf: cls ? conf : null,
    status: batchStatusOf(cls),
  };
}

/**
 * Validate a native batch result: drops malformed fish, keeps native order (by `index`), caps at 50,
 * re-indexes 1..N and recomputes every count from the fish list.
 */
export function normalizeBatchResult(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const fish = (Array.isArray(r.fish) ? r.fish : [])
    .map(normalizeFish)
    .filter(Boolean)
    .sort((a, b) => a.index - b.index)
    .slice(0, MAX_BATCH_FISH)
    .map((f, i) => ({ ...f, index: i + 1 }));
  const { fish_count, healthy_count, flagged_count } = summarizeBatch(fish);
  return {
    ok: r.ok !== false,
    fish_count,
    healthy_count,
    flagged_count,
    fish,
    annotated: r.annotated === true,
    reasons: Array.isArray(r.reasons) ? r.reasons.filter((x) => typeof x === 'string') : [],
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
  const detConf = options.detConf === undefined ? DEFAULT_DET_CONF : Number(options.detConf);
  if (!Number.isFinite(segConf) || segConf <= 0 || segConf > 1) {
    throw new RangeError('segConf must be a finite number in (0, 1].');
  }
  if (!Number.isFinite(detConf) || detConf <= 0 || detConf > 1) {
    throw new RangeError('detConf must be a finite number in (0, 1].');
  }
  return { photoPath, annotatedPath, segConf, detConf };
}
