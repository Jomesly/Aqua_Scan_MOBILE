/**
 * Fish Health Monitoring rules — JS port of backend/tilapiers/rules/health.py
 * plus `mergeSides` from backend/tilapiers/vision/pipeline.py.
 */

import { DEFAULT_THRESHOLDS } from './thresholds.js';

export const NORMAL = 'Normal';
export const WATCH = 'Watch';
export const REFER = 'Needs action';
/** Label stored by older versions; migrated on open (see schema.js `migrateLegacy`). */
export const LEGACY_REFER = 'Refer to technician';
export const UNSCREENED = 'Not screened';
export const INSUFFICIENT = 'Insufficient data';
/** Batch photo rounds identify and count tilapia only: no lesion screening, so no pond health verdict. */
export const COUNT_ONLY = 'Count only';
export const COUNTED = 'Counted';
export const BATCH_NOTE = 'Counted in a batch photo. Visual lesion screening runs automatically on single-fish photos.';

export const HEALTHY = 'Healthy';
export const EROSION = 'Skin erosion';
export const RED_SORES = 'Red sores';

export const DEFECT_CLASSES = Object.freeze([EROSION, RED_SORES]);
export const CLASSES = Object.freeze([HEALTHY, EROSION, RED_SORES]);

export const DEFECT_DESCRIPTIONS = Object.freeze({
  [EROSION]: 'worn or eroded skin, missing scales or pale patches',
  [RED_SORES]: 'red, bleeding sores, ulcers or reddened fins',
});

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function fmtPct0(v) {
  return `${Math.round(v * 100)}%`;
}

function fmtCompact(v) {
  return String(Number(v));
}

/**
 * Fulton's condition factor K = 100 * W(g) / L(cm)^3.
 */
export function conditionFactor(weightG, lengthCm) {
  if (weightG === null || weightG === undefined || !lengthCm || lengthCm <= 0) {
    return null;
  }
  const w = Number(weightG);
  const l = Number(lengthCm);
  if (!Number.isFinite(w) || !Number.isFinite(l) || l <= 0) return null;
  return (100.0 * w) / (l ** 3);
}

/**
 * Determine per-fish health status and explanation reasons.
 * Mirrors `health.fish_status()` in Python.
 */
export function fishStatus(cls, conf, k, t = DEFAULT_THRESHOLDS) {
  if (cls === null || cls === undefined) {
    return {
      status: UNSCREENED,
      reasons: ['No fish detected above the confidence threshold.'],
    };
  }

  const reasons = [];
  let status;
  if (DEFECT_CLASSES.includes(cls)) {
    const seen = `${cls} (${DEFECT_DESCRIPTIONS[cls]})`;
    if (conf !== null && conf !== undefined && conf >= t.referral_conf) {
      status = REFER;
      reasons.push(
        `${seen} flagged at ${fmtPct0(conf)} confidence (referral cutoff ${fmtPct0(t.referral_conf)}). `
        + 'Set the fish apart and check it closely.',
      );
    } else {
      status = WATCH;
      reasons.push(`Possible ${seen}, below the referral cutoff.`);
    }
  } else {
    status = NORMAL;
    reasons.push('No visible defect flagged.');
  }

  if (k === null || k === undefined) {
    reasons.push('K not measured (enter the scale weight and ruler length).');
  } else if (k < t.k_min || k > t.k_max) {
    if (status === NORMAL) status = WATCH;
    reasons.push(`Condition factor K ${k.toFixed(2)} outside the accepted range ${fmtCompact(t.k_min)} to ${fmtCompact(t.k_max)}.`);
  }

  return { status, reasons };
}

/**
 * Aggregate per-fish health statuses into pond-level status.
 * Mirrors `health.pond_status()` in Python.
 */
export function pondStatus(statuses, t = DEFAULT_THRESHOLDS) {
  const list = Array.isArray(statuses) ? statuses : [];
  const total = list.length;
  const screened = list.filter((s) => s === NORMAL || s === WATCH || s === REFER);
  const n = screened.length;
  const shareScreened = total > 0 ? roundTo(n / total, 4) : 0.0;

  if (n === 0 || shareScreened < t.min_screened_share) {
    return {
      status: INSUFFICIENT,
      n,
      watch_share: null,
      refer_count: 0,
      screened_share: shareScreened,
    };
  }

  const refer = screened.filter((s) => s === REFER).length;
  const flagged = screened.filter((s) => s === WATCH || s === REFER).length;
  const share = flagged / n;

  let status;
  if (refer >= 1 || share >= t.pond_refer_share) {
    status = REFER;
  } else if (share >= t.pond_watch_share) {
    status = WATCH;
  } else {
    status = NORMAL;
  }

  return {
    status,
    n,
    watch_share: roundTo(share, 4),
    refer_count: refer,
    screened_share: shareScreened,
  };
}

/**
 * A batch (count-only) round's assessment: tilapia count, no health verdict, nothing screened.
 * Idempotent, and applied on read too, so v1.1.0 batch rounds (which screened each fish) never raise a
 * health alert either. Readiness and weights are kept as computed. Mirrors `count_only_assessment()`.
 */
export function countOnlyAssessment(assessment, captureMode = 'batch') {
  const a = { ...(assessment || {}) };
  const s = { ...(a.summary || {}) };
  const n = Math.trunc(Number(
    s.tilapia_count !== undefined && s.tilapia_count !== null && captureMode === 'auto'
      ? s.tilapia_count
      : s.n_fish,
  ) || 0);
  a.health = { status: COUNT_ONLY, n: 0, watch_share: null, refer_count: 0, screened_share: 0.0 };
  s.n_screened = 0;
  s.tilapia_count = n;
  s.single_fish_count = 0;
  s.classes = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  s.status_counts = { [COUNTED]: n };
  a.summary = s;
  a.capture_mode = captureMode;
  return a;
}

/**
 * Combine Side A and Side B photo results for a single fish.
 * Mirrors `pipeline.merge_sides()` in Python: any defect beats Healthy,
 * length and area are averaged across valid sides.
 */
export function mergeSides(results) {
  const good = (Array.isArray(results) ? results : []).filter((r) => r && r.ok);
  const tops = good.map((r) => r.top).filter(Boolean);
  const disease = tops.filter((x) => x.cls !== HEALTHY);
  const pool = disease.length > 0 ? disease : tops;
  let pick = null;
  for (const item of pool) {
    if (!pick || item.conf > pick.conf) pick = item;
  }

  const lengths = good.map((r) => r.length_cm).filter((v) => v !== null && v !== undefined);
  const areas = good.map((r) => r.area_cm2).filter((v) => v !== null && v !== undefined);

  return {
    cls: pick ? pick.cls : null,
    conf: pick ? pick.conf : null,
    length_cm: lengths.length > 0 ? roundTo(lengths.reduce((a, b) => a + b, 0) / lengths.length, 2) : null,
    area_cm2: areas.length > 0 ? roundTo(areas.reduce((a, b) => a + b, 0) / areas.length, 2) : null,
    sides: good.length,
  };
}
