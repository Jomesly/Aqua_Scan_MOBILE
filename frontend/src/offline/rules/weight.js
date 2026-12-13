/**
 * Weight estimation regression — JS port of backend/tilapiers/rules/weight.py.
 *
 * W = b0 + b1*L + b2*A                                  (linear baseline)
 * W = b0 + b1*L + b2*A + b3*L^2 + b4*A^2 + b5*L*A       (degree 2 at most)
 *
 * Uses pure JS symmetric Jacobi eigendecomposition for Moore-Penrose pseudoinverse
 * so OLS, t-values, backward elimination, and grouped CV match numpy.linalg cleanly.
 */

import { DEFAULT_THRESHOLDS } from './thresholds.js';

export const LINEAR_TERMS = Object.freeze(['L', 'A']);
export const POLY_TERMS = Object.freeze(['L', 'A', 'L2', 'A2', 'LA']);
export const CLEARLY_BETTER = 0.95;

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function provisionalModel(t = DEFAULT_THRESHOLDS) {
  return {
    kind: 'power',
    a: t.lw_a,
    b: t.lw_b,
    label: 'Provisional length\u2013weight curve (not fitted)',
  };
}

function evalTerm(name, L, A) {
  switch (name) {
    case 'L': return L;
    case 'A': return A;
    case 'L2': return L * L;
    case 'A2': return A * A;
    case 'LA': return L * A;
    default: throw new Error(`Unknown weight model term: ${name}`);
  }
}

export function predictWeight(model, L, A) {
  if (!model || L === null || L === undefined || L <= 0) return null;
  if (model.kind === 'power') {
    return Number(model.a) * (Number(L) ** Number(model.b));
  }
  if ((A === null || A === undefined) && model.terms.some((term) => term.includes('A'))) {
    return null;
  }
  let w = model.intercept;
  for (let i = 0; i < model.terms.length; i += 1) {
    w += model.coefs[i] * evalTerm(model.terms[i], L, A || 0.0);
  }
  return Math.max(w, 0.0);
}

/**
 * Jacobi eigendecomposition of a real symmetric p x p matrix A (p <= 6).
 * Returns `{ values: number[], vectors: number[][] }` where `vectors[row][col]` is eigenvector `col`.
 */
function jacobiSymmetricEigen(A) {
  const p = A.length;
  const M = A.map((row) => [...row]);
  const V = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (__, j) => (i === j ? 1.0 : 0.0)));

  for (let iter = 0; iter < 100; iter += 1) {
    let maxVal = 0;
    let r = 0;
    let c = 1;
    for (let i = 0; i < p; i += 1) {
      for (let j = i + 1; j < p; j += 1) {
        const av = Math.abs(M[i][j]);
        if (av > maxVal) {
          maxVal = av;
          r = i;
          c = j;
        }
      }
    }
    if (maxVal < 1e-13) break;

    const diff = M[c][c] - M[r][r];
    let t;
    if (Math.abs(M[r][c]) < Math.abs(diff) * 1e-36) {
      t = M[r][c] / diff;
    } else {
      const phi = diff / (2.0 * M[r][c]);
      t = 1.0 / (Math.abs(phi) + Math.sqrt(phi * phi + 1.0));
      if (phi < 0) t = -t;
    }
    const cos = 1.0 / Math.sqrt(1.0 + t * t);
    const sin = t * cos;
    const tau = sin / (1.0 + cos);
    const h = t * M[r][c];

    M[r][r] -= h;
    M[c][c] += h;
    M[r][c] = 0;
    M[c][r] = 0;

    for (let k = 0; k < p; k += 1) {
      if (k === r || k === c) continue;
      const g = M[k][r];
      const f = M[k][c];
      M[k][r] = g - sin * (f + g * tau);
      M[r][k] = M[k][r];
      M[k][c] = f + sin * (g - f * tau);
      M[c][k] = M[k][c];
    }
    for (let k = 0; k < p; k += 1) {
      const g = V[k][r];
      const f = V[k][c];
      V[k][r] = g - sin * (f + g * tau);
      V[k][c] = f + sin * (g - f * tau);
    }
  }

  return { values: M.map((row, i) => row[i]), vectors: V };
}

/**
 * Pseudoinverse of symmetric matrix A via Jacobi eigendecomposition.
 */
export function symmetricPinv(A, rcond = 1e-14) {
  const p = A.length;
  const { values, vectors } = jacobiSymmetricEigen(A);
  const maxEig = Math.max(...values.map(Math.abs), 0);
  const tol = maxEig * rcond;
  const inv = Array.from({ length: p }, () => new Array(p).fill(0));
  for (let k = 0; k < p; k += 1) {
    if (Math.abs(values[k]) <= tol) continue;
    const invLam = 1.0 / values[k];
    for (let i = 0; i < p; i += 1) {
      for (let j = 0; j < p; j += 1) {
        inv[i][j] += invLam * vectors[i][k] * vectors[j][k];
      }
    }
  }
  return inv;
}

/**
 * Compute Householder QR factorization of m x p matrix Z (m >= p) into
 * upper-triangular R (p x p) and Q^T y (length p), avoiding squaring the
 * condition number when columns span very different scales (e.g. 1 vs A^2).
 */
function householderQR(Z, y) {
  const m = Z.length;
  const p = Z[0].length;
  const R = Z.map((row) => [...row]);
  const qty = [...y];

  for (let k = 0; k < Math.min(m, p); k += 1) {
    let normSq = 0;
    for (let i = k; i < m; i += 1) normSq += R[i][k] * R[i][k];
    const norm = Math.sqrt(normSq);
    if (norm === 0) continue;

    const sign = R[k][k] >= 0 ? 1 : -1;
    const u0 = R[k][k] + sign * norm;
    const v = new Array(m - k);
    v[0] = 1.0;
    let vNormSq = 1.0;
    for (let i = k + 1; i < m; i += 1) {
      v[i - k] = R[i][k] / u0;
      vNormSq += v[i - k] * v[i - k];
    }
    const tau = 2.0 / vNormSq;

    for (let j = k; j < p; j += 1) {
      let dot = 0;
      for (let i = k; i < m; i += 1) dot += v[i - k] * R[i][j];
      const scale = tau * dot;
      for (let i = k; i < m; i += 1) R[i][j] -= scale * v[i - k];
    }
    let dotY = 0;
    for (let i = k; i < m; i += 1) dotY += v[i - k] * qty[i];
    const scaleY = tau * dotY;
    for (let i = k; i < m; i += 1) qty[i] -= scaleY * v[i - k];
  }

  const Rtop = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (__, j) => (j >= i && i < m ? R[i][j] : 0)));
  return { R: Rtop, qty: qty.slice(0, p) };
}

/**
 * Center & scale non-intercept columns + Householder QR for OLS matching
 * `numpy.linalg.lstsq` / `numpy.linalg.pinv` even on ill-conditioned polynomial
 * features (1, L, A, L^2, A^2, L*A).
 */
export function solveOLS(X, y) {
  const n = X.length;
  const p = X[0].length;
  // Detect whether col 0 is an all-ones intercept column; center & scale other columns.
  const hasIntercept = X.every((row) => row[0] === 1.0);
  const means = new Array(p).fill(0);
  const scales = new Array(p).fill(1);

  for (let j = hasIntercept ? 1 : 0; j < p; j += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += X[i][j];
    const mean = hasIntercept ? sum / n : 0;
    means[j] = mean;
    let ss = 0;
    for (let i = 0; i < n; i += 1) {
      const d = X[i][j] - mean;
      ss += d * d;
    }
    const s = Math.sqrt(ss / Math.max(n, 1));
    scales[j] = s > 0 ? s : 1.0;
  }

  // Z = X * T where T maps standardized coords back to original:
  // x_j = mean_j + scale_j * z_j => beta_orig = T * beta_std
  const Z = X.map((row) => row.map((v, j) => (v - means[j]) / scales[j]));
  const { R, qty } = householderQR(Z, y);

  // Check if R is full rank (well-conditioned); use direct back-substitution, else symmetric pinv on R^T R.
  const diagAbs = R.map((row, i) => Math.abs(row[i]));
  const maxDiag = Math.max(...diagAbs, 0);
  const fullRank = maxDiag > 0 && diagAbs.every((d) => d > maxDiag * 1e-12);

  let betaStd;
  let pinvStd;
  if (fullRank) {
    betaStd = new Array(p).fill(0);
    for (let i = p - 1; i >= 0; i -= 1) {
      let s = qty[i];
      for (let j = i + 1; j < p; j += 1) s -= R[i][j] * betaStd[j];
      betaStd[i] = s / R[i][i];
    }
    // Invert upper-triangular R -> R^-1, then (Z^T Z)^-1 = R^-1 (R^-1)^T.
    const Rinv = Array.from({ length: p }, () => new Array(p).fill(0));
    for (let j = p - 1; j >= 0; j -= 1) {
      Rinv[j][j] = 1.0 / R[j][j];
      for (let i = j - 1; i >= 0; i -= 1) {
        let s = 0;
        for (let k = i + 1; k <= j; k += 1) s -= R[i][k] * Rinv[k][j];
        Rinv[i][j] = s / R[i][i];
      }
    }
    pinvStd = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (__, j) => {
      let s = 0;
      for (let k = Math.max(i, j); k < p; k += 1) s += Rinv[i][k] * Rinv[j][k];
      return s;
    }));
  } else {
    const RtR = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (__, j) => {
      let s = 0;
      for (let k = 0; k < p; k += 1) s += R[k][i] * R[k][j];
      return s;
    }));
    const Rty = Array.from({ length: p }, (_, j) => {
      let s = 0;
      for (let k = 0; k < p; k += 1) s += R[k][j] * qty[k];
      return s;
    });
    pinvStd = symmetricPinv(RtR, 1e-15);
    betaStd = Array.from({ length: p }, (_, i) => {
      let s = 0;
      for (let k = 0; k < p; k += 1) s += pinvStd[i][k] * Rty[k];
      return s;
    });
  }

  // Transform back to original coordinates via U: Z = X * U => beta = U * betaStd, (X^T X)^+ = U * pinvStd * U^T.
  const U = Array.from({ length: p }, () => new Array(p).fill(0));
  for (let j = 0; j < p; j += 1) {
    U[j][j] = 1.0 / scales[j];
    if (hasIntercept && j > 0) {
      U[0][j] = -means[j] / scales[j];
    }
  }

  const beta = new Array(p).fill(0);
  for (let i = 0; i < p; i += 1) {
    let s = 0;
    for (let k = 0; k < p; k += 1) s += U[i][k] * betaStd[k];
    beta[i] = s;
  }

  const UP = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (__, j) => {
    let s = 0;
    for (let k = 0; k < p; k += 1) s += U[i][k] * pinvStd[k][j];
    return s;
  }));
  const pinv = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (__, j) => {
    let s = 0;
    for (let k = 0; k < p; k += 1) s += UP[i][k] * U[j][k];
    return s;
  }));

  return { beta, pinv };
}

function buildDesign(rows, terms) {
  return rows.map((r) => [1.0, ...terms.map((name) => evalTerm(name, r.L, r.A))]);
}

function tValues(X, y, beta, pinv) {
  const n = X.length;
  const p = X[0].length;
  let rss = 0;
  for (let i = 0; i < n; i += 1) {
    let pred = 0;
    for (let j = 0; j < p; j += 1) pred += X[i][j] * beta[j];
    const resid = y[i] - pred;
    rss += resid * resid;
  }
  const dof = Math.max(n - p, 1);
  const sigma2 = rss / dof;
  return beta.map((b, j) => {
    const variance = Math.max(sigma2 * pinv[j][j], 1e-18);
    return Math.abs(b / Math.sqrt(variance));
  });
}

export function backwardEliminate(rows, terms, tCrit = 2.0) {
  const kept = [...terms];
  const y = rows.map((r) => Number(r.W));
  while (kept.length > 1) {
    const X = buildDesign(rows, kept);
    const { beta, pinv } = solveOLS(X, y);
    const tv = tValues(X, y, beta, pinv).slice(1);
    let worstIdx = 0;
    for (let i = 1; i < tv.length; i += 1) {
      if (tv[i] < tv[worstIdx]) worstIdx = i;
    }
    if (tv[worstIdx] >= tCrit) break;
    kept.splice(worstIdx, 1);
  }
  return kept;
}

export function weightMetrics(yTrue, yPred) {
  const n = yTrue.length;
  if (n === 0) {
    return { n: 0, r2: null, rmse: null, mae: null, mare: null, mxae: null, mxre: null };
  }
  const meanY = yTrue.reduce((a, b) => a + b, 0) / n;
  let ssRes = 0;
  let ssTot = 0;
  let sumAbs = 0;
  let maxAbs = 0;
  let sumRel = 0;
  let countRel = 0;
  let maxRel = 0;

  for (let i = 0; i < n; i += 1) {
    const err = yPred[i] - yTrue[i];
    const absErr = Math.abs(err);
    ssRes += err * err;
    const dy = yTrue[i] - meanY;
    ssTot += dy * dy;
    sumAbs += absErr;
    if (absErr > maxAbs) maxAbs = absErr;
    if (yTrue[i] !== 0) {
      const rel = absErr / Math.abs(yTrue[i]);
      sumRel += rel;
      countRel += 1;
      if (rel > maxRel) maxRel = rel;
    }
  }

  return {
    n,
    r2: ssTot > 0 ? roundTo(1 - ssRes / ssTot, 4) : null,
    rmse: roundTo(Math.sqrt(ssRes / n), 3),
    mae: roundTo(sumAbs / n, 3),
    mare: countRel > 0 ? roundTo((sumRel / countRel) * 100, 2) : null,
    mxae: roundTo(maxAbs, 3),
    mxre: countRel > 0 ? roundTo(maxRel * 100, 2) : null,
  };
}

function fitOLSModel(rows, terms) {
  const y = rows.map((r) => Number(r.W));
  const { beta } = solveOLS(buildDesign(rows, terms), y);
  return {
    kind: 'ols',
    terms: [...terms],
    intercept: beta[0],
    coefs: beta.slice(1),
  };
}

export function groupedCV(rows, terms) {
  let working = rows;
  let groups = [...new Set(working.map((r) => r.group))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (groups.length < 2) {
    groups = [0, 1, 2, 3, 4];
    working = rows.map((r, i) => ({ ...r, group: i % 5 }));
  }

  const yTrue = [];
  const yPred = [];
  for (const g of groups) {
    const train = working.filter((r) => r.group !== g);
    const test = working.filter((r) => r.group === g);
    if (test.length === 0 || train.length <= terms.length + 1) continue;
    const m = fitOLSModel(train, terms);
    for (const r of test) {
      yTrue.push(Number(r.W));
      yPred.push(predictWeight(m, r.L, r.A));
    }
  }
  return weightMetrics(yTrue, yPred);
}

export function fitModels(rawRows, t = DEFAULT_THRESHOLDS) {
  const rows = (Array.isArray(rawRows) ? rawRows : []).filter((r) => r && r.L && r.A && r.W);
  if (rows.length < t.weight_fit_min_fish) {
    throw new Error(
      `Need at least ${t.weight_fit_min_fish} fish with scale weight and image length/area (have ${rows.length}).`,
    );
  }

  const out = {};
  for (const [name, terms] of [['linear', LINEAR_TERMS], ['poly', POLY_TERMS]]) {
    const kept = backwardEliminate(rows, terms);
    const model = fitOLSModel(rows, kept);
    const y = rows.map((r) => Number(r.W));
    const ls = rows.map((r) => Number(r.L));
    out[name] = {
      ...model,
      label: name === 'linear' ? 'Linear regression (baseline)' : 'Polynomial regression (degree 2)',
      train: weightMetrics(y, rows.map((r) => predictWeight(model, r.L, r.A))),
      cv: groupedCV(rows, kept),
      range_L: [roundTo(Math.min(...ls), 2), roundTo(Math.max(...ls), 2)],
    };
  }

  const linRmse = out.linear.cv.rmse;
  const polRmse = out.poly.cv.rmse;
  out.selected = (polRmse !== null && linRmse !== null && polRmse <= CLEARLY_BETTER * linRmse)
    ? 'poly'
    : 'linear';
  out.n = rows.length;
  out.groups = new Set(rows.map((r) => r.group)).size;
  return out;
}
