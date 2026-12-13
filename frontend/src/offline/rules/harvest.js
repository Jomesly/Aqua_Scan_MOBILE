/**
 * Harvest Readiness rules — JS port of backend/tilapiers/rules/harvest.py.
 */

import { DEFAULT_THRESHOLDS } from './thresholds.js';
import { solveOLS } from './weight.js';

export const READY = 'Ready';
export const SIZE_REVIEW = 'Size reached - health review needed';
export const APPROACHING = 'Approaching';
export const NOT_READY = 'Not Ready';
export const INSUFFICIENT = 'Insufficient data';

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
 * Specific growth rate (%/day) = 100 * (ln W2 - ln W1) / days.
 */
export function sgr(w1, w2, days) {
  if (!w1 || !w2 || !days || days <= 0 || w1 <= 0 || w2 <= 0) return null;
  return (100.0 * (Math.log(w2) - Math.log(w1))) / days;
}

export function sizeStats(weightsG, t = DEFAULT_THRESHOLDS) {
  const w = (Array.isArray(weightsG) ? weightsG : [])
    .filter((x) => x !== null && x !== undefined)
    .map((x) => Number(x));
  if (w.length === 0) {
    return { n: 0, mean_weight_g: null, share_at_target: null, cv: null };
  }
  const n = w.length;
  const mean = w.reduce((a, b) => a + b, 0) / n;
  let cv = null;
  if (n > 1 && mean > 0) {
    const variance = w.reduce((acc, x) => acc + ((x - mean) ** 2), 0) / (n - 1);
    cv = Math.sqrt(variance) / mean;
  }
  const atTarget = w.filter((x) => x >= t.target_weight_g).length / n;
  return {
    n,
    mean_weight_g: roundTo(mean, 2),
    share_at_target: roundTo(atTarget, 4),
    cv: cv !== null ? roundTo(cv, 4) : null,
  };
}

/**
 * Fit degree-2 polynomial y = c0*x^2 + c1*x + c2 using centered x for numerical stability,
 * returning coefficients `[c0, c1, c2]` matching `np.polyfit(x, y, 2)`.
 */
function polyfitDeg2(xs, ys) {
  const xMean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const X = xs.map((x) => {
    const u = x - xMean;
    return [1.0, u, u * u];
  });
  const { beta } = solveOLS(X, ys);
  // beta[0] + beta[1]*(x - m) + beta[2]*(x - m)^2
  const a2 = beta[2];
  const a1 = beta[1] - 2 * beta[2] * xMean;
  const a0 = beta[0] - beta[1] * xMean + beta[2] * xMean * xMean;
  return [a2, a1, a0];
}

function polyvalDeg2(coef, x) {
  return coef[0] * x * x + coef[1] * x + coef[2];
}

export function growthTrend(points, t = DEFAULT_THRESHOLDS) {
  const pts = (Array.isArray(points) ? points : [])
    .filter(([d, w]) => d !== null && d !== undefined && w)
    .map(([d, w]) => [Number(d), Number(w)])
    .sort((a, b) => a[0] - b[0]);

  const intervals = [];
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [d0, w0] = pts[i];
    const [d1, w1] = pts[i + 1];
    intervals.push({ from_day: d0, to_day: d1, sgr: sgr(w0, w1, d1 - d0) });
  }

  const overall = pts.length >= 2
    ? sgr(pts[0][1], pts[pts.length - 1][1], pts[pts.length - 1][0] - pts[0][0])
    : null;

  let poly = null;
  if (pts.length >= t.growth_poly_min_rounds) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const coef = polyfitDeg2(xs, ys);
    const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
    let ssRes = 0;
    let ssTot = 0;
    for (let i = 0; i < xs.length; i += 1) {
      const pred = polyvalDeg2(coef, xs[i]);
      ssRes += (ys[i] - pred) ** 2;
      ssTot += (ys[i] - meanY) ** 2;
    }
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    const slopeEnd = 2 * coef[0] * xMax + coef[1];
    const curve = [];
    for (let i = 0; i < 25; i += 1) {
      const d = xMin + ((xMax - xMin) * i) / 24;
      curve.push([roundTo(d, 1), roundTo(polyvalDeg2(coef, d), 2)]);
    }
    poly = {
      degree: 2,
      coefficients: coef.map((c) => roundTo(c, 6)),
      r2: ssTot > 0 ? roundTo(1 - ssRes / ssTot, 4) : null,
      slope_g_per_day: roundTo(slopeEnd, 3),
      curve,
    };
  }

  return {
    method: poly ? 'polynomial' : 'sgr',
    latest_sgr: overall !== null ? roundTo(overall, 4) : null,
    intervals,
    poly,
    n_rounds: pts.length,
    points: pts,
  };
}

export function readiness(weightsG, meanK, daysOfCulture, growth, pondHealth, t = DEFAULT_THRESHOLDS) {
  const size = sizeStats(weightsG, t);
  if (size.n === 0) {
    return {
      status: INSUFFICIENT,
      criteria: [],
      met: 0,
      size,
      notes: ['No fish with an estimated weight in this round.'],
    };
  }

  const share = size.share_at_target;
  const { cv } = size;
  const doc = daysOfCulture;
  const gSgr = growth ? growth.latest_sgr : null;
  const poly = growth ? growth.poly : null;

  let growthOk;
  let growthVal;
  if (poly) {
    growthOk = poly.slope_g_per_day > 0;
    growthVal = `curve slope ${poly.slope_g_per_day.toFixed(2)} g/day`;
  } else if (gSgr !== null && gSgr !== undefined) {
    growthOk = gSgr >= t.min_sgr;
    growthVal = `${gSgr.toFixed(2)} %/day`;
  } else {
    growthOk = false;
    growthVal = 'needs 2 rounds';
  }

  const criteria = [
    {
      key: 'share',
      label: `Fish at or above ${fmtCompact(t.target_weight_g)} g`,
      value: fmtPct0(share),
      target: `>= ${fmtPct0(t.ready_share)}`,
      passed: share >= t.ready_share,
    },
    {
      key: 'cv',
      label: 'Weight uniformity (CV)',
      value: cv !== null ? fmtPct0(cv) : 'needs 2+ fish',
      target: `<= ${fmtPct0(t.max_cv)}`,
      passed: cv !== null && cv <= t.max_cv,
    },
    {
      key: 'growth',
      label: 'Growth',
      value: growthVal,
      target: poly ? 'curve rising' : `SGR >= ${fmtCompact(t.min_sgr)} %/day`,
      passed: growthOk,
    },
    {
      key: 'k',
      label: 'Mean condition factor K',
      value: meanK !== null && meanK !== undefined ? meanK.toFixed(2) : 'not measured',
      target: `${fmtCompact(t.k_min)} to ${fmtCompact(t.k_max)}`,
      passed: meanK !== null && meanK !== undefined && t.k_min <= meanK && meanK <= t.k_max,
    },
    {
      key: 'doc',
      label: 'Days of culture',
      value: doc !== null && doc !== undefined ? Math.round(doc).toString() : '-',
      target: `>= ${Math.round(t.culture_days_min)} (usual ${Math.round(t.culture_days_min)}-${Math.round(t.culture_days_max)})`,
      passed: doc !== null && doc !== undefined && doc >= t.culture_days_min,
    },
  ];

  const met = criteria.filter((c) => c.passed).length;
  let status;
  if (met === criteria.length) {
    status = pondHealth === 'Normal' ? READY : SIZE_REVIEW;
  } else if (share >= t.approaching_share && met >= 3) {
    status = APPROACHING;
  } else {
    status = NOT_READY;
  }

  const notes = [];
  if (status === SIZE_REVIEW) {
    notes.push(`Readiness cutoffs met, but pond health is ${pondHealth}: health review needed before harvest.`);
  }
  if (doc !== null && doc !== undefined && doc > t.culture_days_max) {
    notes.push('Days of culture exceed the usual culture period.');
  }
  notes.push(
    'The status describes the pond at this round. It is not a harvest-date forecast; '
    + 'the harvest decision stays with the caretaker and the technician.',
  );

  return { status, criteria, met, size, notes };
}
