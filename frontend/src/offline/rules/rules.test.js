import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_BOARD_CM } from '../../lib/visionPostProcess.js';
import { agreement, errorStats, referRecall } from './evaluation.js';
import { growthTrend, readiness, sgr, sizeStats } from './harvest.js';
import { conditionFactor, fishStatus, mergeSides, pondStatus } from './health.js';
import { createThresholds, validateThresholds } from './thresholds.js';
import { fitModels, predictWeight, provisionalModel, weightMetrics } from './weight.js';

test('createThresholds returns independent defaults and applies recognized numeric overrides', () => {
  const defaults = {
    det_conf: 0.25, referral_conf: 0.5, k_min: 0.9, k_max: 2,
    pond_watch_share: 0.1, pond_refer_share: 0.3, min_screened_share: 0.7,
    target_weight_g: 300, approaching_share: 0.5, ready_share: 0.8,
    max_cv: 0.25, min_sgr: 0.5, culture_days_min: 120, culture_days_max: 180,
    growth_poly_min_rounds: 5, lw_a: 0.0141, lw_b: 3, weight_fit_min_fish: 10,
    board_width_cm: 32, board_height_cm: 20,
  };
  const result = createThresholds();
  assert.deepEqual(result, defaults);
  result.det_conf = 0;
  assert.deepEqual(createThresholds({
    referral_conf: '0.65', growth_poly_min_rounds: '6', weight_fit_min_fish: 12,
    target_weight_g: '', board_width_cm: null, board_height_cm: undefined, unknown: 'ignored',
  }), { ...defaults, referral_conf: 0.65, growth_poly_min_rounds: 6, weight_fit_min_fish: 12 });
});

test('createThresholds rejects non-numeric, non-finite, and non-integer cutoffs', () => {
  for (const overrides of [
    { det_conf: 'invalid' }, { lw_a: Infinity }, { k_max: NaN },
    { growth_poly_min_rounds: 3.5 }, { weight_fit_min_fish: '10.5' },
  ]) {
    assert.throws(() => createThresholds(overrides), { name: 'TypeError', message: /Every cutoff must be a number/ });
  }
});

test('validateThresholds enforces cutoff bounds and ordering', () => {
  const defaults = createThresholds();
  assert.equal(validateThresholds(defaults), null);
  assert.equal(validateThresholds({
    ...defaults, det_conf: 0, referral_conf: 1, culture_days_min: 180,
    approaching_share: 0.8, pond_watch_share: 0.3,
    growth_poly_min_rounds: 3, weight_fit_min_fish: 3,
    board_width_cm: MAX_BOARD_CM, board_height_cm: MAX_BOARD_CM,
  }), null);

  for (const [overrides, error] of [
    [{ det_conf: -0.01 }, /between 0 and 1/],
    [{ ready_share: 1.01 }, /between 0 and 1/],
    [{ max_cv: NaN }, /between 0 and 1/],
    [{ target_weight_g: 0 }, /above 0/],
    [{ lw_a: -1 }, /above 0/],
    [{ min_sgr: Infinity }, /above 0/],
    [{ growth_poly_min_rounds: 2 }, /at least 3/],
    [{ weight_fit_min_fish: 2 }, /at least 3/],
    [{ weight_fit_min_fish: 3.5 }, /at least 3/],
    [{ k_min: 2 }, /K lower limit/],
    [{ k_min: 2.1 }, /K lower limit/],
    [{ culture_days_min: 181 }, /culture period/],
    [{ approaching_share: 0.81 }, /Approaching share/],
    [{ pond_watch_share: 0.31 }, /pond Watch share/],
    [{ board_width_cm: MAX_BOARD_CM + 0.01 }, /Board size cannot exceed/],
    [{ board_height_cm: MAX_BOARD_CM + 0.01 }, /Board size cannot exceed/],
  ]) {
    assert.match(validateThresholds({ ...defaults, ...overrides }) ?? '', error, JSON.stringify(overrides));
  }
});

test('conditionFactor computes Fulton K and rejects missing or invalid measurements', () => {
  assert.equal(conditionFactor(112, 20), 1.4);
  for (const [weight, length] of [[null, 20], [112, null], [112, 0], [112, -1], [Infinity, 20]]) {
    assert.equal(conditionFactor(weight, length), null);
  }
});

test('fishStatus distinguishes screening, low confidence, out-of-range K, and referral', () => {
  const thresholds = createThresholds({ referral_conf: 0.7 });
  for (const [cls, confidence, k, expected, reason] of [
    ['Healthy', 0.95, 0.9, 'Normal', /No visible defect/],
    ['Healthy', 0.95, 2, 'Normal', /No visible defect/],
    ['Healthy', 0.95, 0.89, 'Watch', /outside the accepted range/],
    ['Healthy', 0.95, 2.01, 'Watch', /outside the accepted range/],
    ['Healthy', 0.95, null, 'Normal', /K not measured/],
    ['Skin erosion', 0.69, 1.4, 'Watch', /below the referral cutoff/],
    ['Skin erosion', 0.7, 1.4, 'Refer to technician', /referral cutoff 70%/],
    ['Red sores', 0.8, 0.8, 'Refer to technician', /outside the accepted range/],
    [null, null, null, 'Not screened', /No fish detected/],
  ]) {
    const { status, reasons } = fishStatus(cls, confidence, k, thresholds);
    assert.equal(status, expected, `${cls}, confidence ${confidence}, K ${k}`);
    assert.match(reasons.join(' '), reason);
  }
});

test('pondStatus uses screened fish at the share cutoffs and refers for any referred fish', () => {
  const normal = (n) => Array(n).fill('Normal');
  const unscreened = Array(3).fill('Not screened');
  for (const [statuses, status, n, watchShare, referCount, screenedShare] of [
    [[], 'Insufficient data', 0, null, 0, 0],
    [[...normal(6), ...unscreened], 'Insufficient data', 6, null, 0, 0.6667],
    [[...normal(7), ...unscreened], 'Normal', 7, 0, 0, 0.7],
    [['Watch', ...normal(9), ...unscreened], 'Watch', 10, 0.1, 0, 0.7692],
    [['Watch', 'Watch', 'Watch', ...normal(7)], 'Refer to technician', 10, 0.3, 0, 1],
    [['Refer to technician', ...normal(10)], 'Refer to technician', 11, 0.0909, 1, 1],
  ]) {
    assert.deepEqual(pondStatus(statuses), {
      status, n, watch_share: watchShare, refer_count: referCount, screened_share: screenedShare,
    });
  }
});

test('mergeSides prefers a defect, averages valid measurements, and skips failed sides', () => {
  const healthy = { ok: true, top: { cls: 'Healthy', conf: 0.99 }, length_cm: 24, area_cm2: 120 };
  const defect = { ok: true, top: { cls: 'Skin erosion', conf: 0.78 }, length_cm: 24.4, area_cm2: 124 };
  const failed = { ok: false, top: { cls: 'Red sores', conf: 0.99 }, length_cm: 40, area_cm2: 200 };
  assert.deepEqual(mergeSides([healthy, defect, failed]), {
    cls: 'Skin erosion', conf: 0.78, length_cm: 24.2, area_cm2: 122, sides: 2,
  });
  assert.deepEqual(mergeSides([healthy, { ...defect, length_cm: null, area_cm2: null }]), {
    cls: 'Skin erosion', conf: 0.78, length_cm: 24, area_cm2: 120, sides: 2,
  });
  assert.deepEqual(mergeSides([failed]), { cls: null, conf: null, length_cm: null, area_cm2: null, sides: 0 });
});

test('predictWeight handles provisional power curves and floors OLS predictions at zero', () => {
  const defaults = provisionalModel();
  assert.equal(defaults.kind, 'power');
  assert.equal(defaults.a, 0.0141);
  assert.equal(defaults.b, 3);
  assert.match(defaults.label, /Provisional/);
  const power = provisionalModel(createThresholds({ lw_a: 0.02, lw_b: 2 }));
  assert.equal(predictWeight(power, 20, null), 8);
  assert.equal(predictWeight(power, 0, 10), null);
  const ols = { kind: 'ols', intercept: -20, terms: ['L', 'A', 'L2', 'A2', 'LA'], coefs: [1, 2, 3, 4, 5] };
  assert.equal(predictWeight(ols, 2, 3), 66);
  assert.equal(predictWeight(ols, 1, 1), 0);
  assert.equal(predictWeight(ols, 2, null), null);
  assert.equal(predictWeight({ ...ols, terms: ['L2'], coefs: [3] }, 3, null), 7);
});

test('weightMetrics calculates absolute, squared, and relative errors', () => {
  assert.deepEqual(weightMetrics([0, 100, 200], [10, 90, 240]), {
    n: 3, r2: 0.91, rmse: 24.495, mae: 20, mare: 15, mxae: 40, mxre: 20,
  });
  assert.deepEqual(weightMetrics([], []), {
    n: 0, r2: null, rmse: null, mae: null, mare: null, mxae: null, mxre: null,
  });
  assert.equal(weightMetrics([0], [10]).mare, null);
});

test('fitModels requires enough fish with length, area, and a scale weight', () => {
  const complete = Array(9).fill({ L: 20, A: 100, W: 150, group: 1 });
  const incomplete = [{ L: 20, W: 150 }, { A: 100, W: 150 }, { L: 20, A: 100 }];
  assert.throws(() => fitModels([...complete, ...incomplete]), /Need at least 10 fish.*have 9/);
});

test('fitModels eliminates unsupported terms and selects by held-out group RMSE', () => {
  // Each group shares a weight offset and covers the same predictor grid. Leaving a
  // whole group out makes its offset affect CV more than it affects training error.
  for (const [offset, linearRmse, polyRmse, selected] of [
    [20, 25.884, 24.495, 'poly'],
    [20.7882, 26.8, 25.46, 'poly'], // Exactly 95% at the reported RMSE precision.
    [21, 27.046, 25.72, 'linear'],
  ]) {
    const rows = [-offset, 0, offset].flatMap((bias, group) => [1, 2, 3, 4, 5].flatMap((L) => (
      [1, 2, 3].map((A) => ({ L, A, W: 100 + 30 * L + 20 * A + 5 * L ** 2 + bias, group }))
    )));
    const fit = fitModels(rows);
    assert.equal(fit.n, 45);
    assert.equal(fit.groups, 3);
    assert.deepEqual(fit.linear.terms, ['L', 'A']);
    assert.deepEqual(fit.poly.terms, ['L', 'A', 'L2']);
    assert.ok(Math.abs(predictWeight(fit.poly, 3, 2) - 275) < 1e-6);
    assert.equal(fit.linear.cv.n, 45);
    assert.equal(fit.poly.cv.n, 45);
    assert.equal(fit.linear.cv.rmse, linearRmse);
    assert.equal(fit.poly.cv.rmse, polyRmse);
    assert.equal(fit.selected, selected);
  }
});

test('sgr uses log weight gain per day and handles invalid intervals', () => {
  assert.ok(Math.abs(sgr(100, 200, 10) - 10 * Math.log(2)) < 1e-12);
  assert.equal(sgr(100, 100, 10), 0);
  for (const args of [[0, 200, 10], [100, -1, 10], [100, 200, 0]]) {
    assert.equal(sgr(...args), null);
  }
});

test('sizeStats uses sample variation and counts fish at the target', () => {
  assert.deepEqual(sizeStats([200, null, 300, 400]), {
    n: 3, mean_weight_g: 300, share_at_target: 0.6667, cv: 0.3333,
  });
  assert.deepEqual(sizeStats([300]), { n: 1, mean_weight_g: 300, share_at_target: 1, cv: null });
  assert.deepEqual(sizeStats([]), { n: 0, mean_weight_g: null, share_at_target: null, cv: null });
});

test('growthTrend uses SGR below five valid rounds and fits a rising quadratic at five', () => {
  const points = [[0, 100], [6, 148], [12, 268], [18, 460], [24, 724]];
  const short = growthTrend([points[3], points[1], [null, 999], points[0], points[2]]);
  assert.equal(short.method, 'sgr');
  assert.equal(short.poly, null);
  assert.equal(short.n_rounds, 4);
  assert.deepEqual(short.points, points.slice(0, 4));
  assert.equal(short.intervals.length, 3);
  const [first] = short.intervals;
  assert.deepEqual([first.from_day, first.to_day], [0, 6]);
  assert.ok(Math.abs(first.sgr - 100 * Math.log(1.48) / 6) < 1e-12);
  assert.equal(short.latest_sgr, 8.4781);

  const long = growthTrend(points);
  assert.equal(long.method, 'polynomial');
  assert.equal(long.n_rounds, 5);
  assert.deepEqual(long.poly, {
    degree: 2, coefficients: [1, 2, 100], r2: 1, slope_g_per_day: 50,
    curve: Array.from({ length: 25 }, (_, day) => [day, 100 + 2 * day + day ** 2]),
  });
});

test('readiness combines size, uniformity, growth, K, culture days, and pond health', () => {
  const atTarget = [300, 310, 320, 330, 290];
  const approaching = [300, 310, 290, 285];
  const growth = { latest_sgr: 0.5, poly: null };
  for (const [weights, k, days, trend, health, status, met] of [
    [[], 0.9, 120, growth, 'Normal', 'Insufficient data', 0],
    [[300, 290, 280], 0.9, 120, growth, 'Normal', 'Not Ready', 4],
    [approaching, null, 119, null, 'Normal', 'Not Ready', 1],
    [approaching, 0.9, 120, growth, 'Normal', 'Approaching', 4],
    [atTarget, 0.9, 120, growth, 'Normal', 'Ready', 5],
    [atTarget, 0.9, 120, growth, 'Watch', 'Size reached - health review needed', 5],
    [atTarget, 0.9, 120, { ...growth, poly: { slope_g_per_day: 0 } }, 'Normal', 'Approaching', 4],
    [atTarget, 0.9, 120, { latest_sgr: 0, poly: { slope_g_per_day: 1 } }, 'Normal', 'Ready', 5],
  ]) {
    const result = readiness(weights, k, days, trend, health);
    assert.equal(result.status, status);
    assert.equal(result.met, met);
  }
});

test('agreement reports a system-by-technician confusion matrix and linear-weighted kappa', () => {
  const labels = ['Normal', 'Watch', 'Refer to technician'];
  const [normal, watch, refer] = labels;
  const pairs = [
    [normal, normal], [normal, normal], [normal, watch], [watch, watch],
    [refer, normal], [refer, refer], ['Not screened', normal], [normal, 'Other'],
  ];
  assert.deepEqual(agreement(pairs, labels), {
    n: 6, accuracy: 0.6667, kappa_w: 0.4375,
    matrix: [[2, 1, 0], [0, 1, 0], [1, 0, 1]], labels,
  });
  assert.deepEqual(agreement([], labels), {
    n: 0, accuracy: null, kappa_w: null, matrix: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], labels,
  });
});

test('referRecall measures hits among technician referrals', () => {
  const refer = 'Refer to technician';
  assert.equal(referRecall([[refer, refer], ['Watch', refer], [refer, 'Normal']]), 0.5);
  assert.equal(referRecall([[refer, 'Normal']]), null);
});

test('errorStats excludes missing pairs and omits zero references from relative error', () => {
  assert.deepEqual(errorStats([[90, 100], [240, 200], [10, 0], [null, 20], [20, undefined]]), {
    n: 3, mae: 20, rmse: 24.495, mare: 15,
  });
  assert.deepEqual(errorStats([]), { n: 0, mae: null, rmse: null, mare: null });
  assert.deepEqual(errorStats([[10, 0]]), { n: 1, mae: 10, rmse: 10, mare: null });
});
