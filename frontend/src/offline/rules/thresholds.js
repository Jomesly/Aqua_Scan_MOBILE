/**
 * Single source of truth for rule cutoffs — JS port of backend/tilapiers/rules/thresholds.py.
 */

import { MAX_BOARD_CM } from '../../lib/visionPostProcess.js';

export const DEFAULT_THRESHOLDS = Object.freeze({
  // Disease screening / Health status
  det_conf: 0.25,
  referral_conf: 0.50,
  k_min: 0.9,
  k_max: 2.0,
  pond_watch_share: 0.10,
  pond_refer_share: 0.30,
  min_screened_share: 0.70,

  // Harvest readiness
  target_weight_g: 300.0,
  approaching_share: 0.50,
  ready_share: 0.80,
  max_cv: 0.25,
  min_sgr: 0.5,
  culture_days_min: 120.0,
  culture_days_max: 180.0,
  growth_poly_min_rounds: 5,

  // Weight estimation
  lw_a: 0.0141,
  lw_b: 3.0,
  weight_fit_min_fish: 10,

  // Sampling board (inner rectangle between marker corners)
  board_width_cm: 32.0,
  board_height_cm: 20.0,
});

export const INT_FIELDS = new Set(['growth_poly_min_rounds', 'weight_fit_min_fish']);

export const FRACTIONS = Object.freeze([
  'det_conf',
  'referral_conf',
  'pond_watch_share',
  'pond_refer_share',
  'min_screened_share',
  'approaching_share',
  'ready_share',
  'max_cv',
]);

export const POSITIVE = Object.freeze([
  'k_min',
  'k_max',
  'target_weight_g',
  'min_sgr',
  'culture_days_min',
  'culture_days_max',
  'lw_a',
  'lw_b',
  'board_width_cm',
  'board_height_cm',
]);

export const MIN_INT = Object.freeze({
  growth_poly_min_rounds: 3,
  weight_fit_min_fish: 3,
});

export const GROUPS = Object.freeze({
  health: [
    'det_conf',
    'referral_conf',
    'k_min',
    'k_max',
    'pond_watch_share',
    'pond_refer_share',
    'min_screened_share',
  ],
  harvest: [
    'target_weight_g',
    'approaching_share',
    'ready_share',
    'max_cv',
    'min_sgr',
    'culture_days_min',
    'culture_days_max',
    'growth_poly_min_rounds',
  ],
  weight: ['lw_a', 'lw_b', 'weight_fit_min_fish'],
  board: ['board_width_cm', 'board_height_cm'],
});

export const LABELS = Object.freeze({
  det_conf: 'Detection confidence (minimum)',
  referral_conf: 'Referral confidence (skin erosion / red sores)',
  k_min: 'Condition factor K, lower limit',
  k_max: 'Condition factor K, upper limit',
  pond_watch_share: 'Pond Watch: share of fish Watch/Refer',
  pond_refer_share: 'Pond Refer: share of fish Watch/Refer',
  min_screened_share: 'Minimum share of sampled fish screened',
  target_weight_g: 'Target market size (g)',
  approaching_share: 'Share at target for Approaching',
  ready_share: 'Share at target for Ready',
  max_cv: 'Maximum weight CV',
  min_sgr: 'Minimum specific growth rate (%/day)',
  culture_days_min: 'Usual culture period, from (days)',
  culture_days_max: 'Usual culture period, to (days)',
  growth_poly_min_rounds: 'Rounds needed for the growth curve',
  lw_a: 'Provisional length-weight a',
  lw_b: 'Provisional length-weight b',
  weight_fit_min_fish: 'Fish needed to fit the weight model',
  board_width_cm: 'Board inner width (cm)',
  board_height_cm: 'Board inner height (cm)',
});

/**
 * Parse a partial threshold dictionary into a full Thresholds object.
 * Mirrors `Thresholds.from_dict()` in Python.
 */
export function createThresholds(data = {}) {
  const out = { ...DEFAULT_THRESHOLDS };
  if (!data || typeof data !== 'object') return out;
  for (const key of Object.keys(DEFAULT_THRESHOLDS)) {
    if (!Object.hasOwn(data, key)) continue;
    const raw = data[key];
    if (raw === null || raw === undefined || raw === '') continue;
    if (typeof raw !== 'number' && typeof raw !== 'string') {
      throw new TypeError('Every cutoff must be a number (whole numbers for round and fish counts).');
    }
    if (typeof raw === 'string' && raw.trim() === '') {
      throw new TypeError('Every cutoff must be a number (whole numbers for round and fish counts).');
    }
    const num = Number(raw);
    if (!Number.isFinite(num)) {
      throw new TypeError('Every cutoff must be a number (whole numbers for round and fish counts).');
    }
    if (INT_FIELDS.has(key)) {
      if (!Number.isInteger(num)) {
        throw new TypeError('Every cutoff must be a number (whole numbers for round and fish counts).');
      }
      out[key] = num;
    } else {
      out[key] = num;
    }
  }
  return out;
}

/**
 * Validate threshold invariants matching `Services.update_thresholds()` in Python,
 * plus the native safe upper bound on board dimensions (`MAX_BOARD_CM`).
 * Returns an error message string if invalid, or `null` if valid.
 */
export function validateThresholds(t) {
  for (const k of FRACTIONS) {
    if (!Number.isFinite(t[k]) || t[k] < 0 || t[k] > 1) {
      return `${LABELS[k]} must be between 0 and 1.`;
    }
  }
  for (const k of POSITIVE) {
    if (!Number.isFinite(t[k]) || t[k] <= 0) {
      return `${LABELS[k]} must be above 0.`;
    }
  }
  for (const [k, low] of Object.entries(MIN_INT)) {
    if (!Number.isInteger(t[k]) || t[k] < low) {
      return `${LABELS[k]} must be at least ${low}.`;
    }
  }
  if (t.culture_days_min > t.culture_days_max) {
    return 'The usual culture period must start before it ends.';
  }
  if (t.k_min >= t.k_max) {
    return 'K lower limit must be below the upper limit.';
  }
  if (t.approaching_share > t.ready_share) {
    return 'The Approaching share cannot be above the Ready share.';
  }
  if (t.pond_watch_share > t.pond_refer_share) {
    return 'The pond Watch share cannot be above the pond Refer share.';
  }
  if (Math.min(t.board_width_cm, t.board_height_cm) <= 0) {
    return 'Board size must be positive.';
  }
  if (t.board_width_cm > MAX_BOARD_CM || t.board_height_cm > MAX_BOARD_CM) {
    return `Board size cannot exceed ${MAX_BOARD_CM} cm.`;
  }
  return null;
}
