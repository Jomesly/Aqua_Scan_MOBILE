/**
 * Evaluation metrics — JS port of backend/tilapiers/rules/evaluation.py.
 */

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Linear-weighted Cohen's kappa and confusion matrix for ordered statuses.
 */
export function agreement(rawPairs, labels) {
  const idx = new Map(labels.map((lab, i) => [lab, i]));
  const k = labels.length;
  const matrix = Array.from({ length: k }, () => new Array(k).fill(0));
  let n = 0;

  for (const [s, t] of rawPairs || []) {
    if (!idx.has(s) || !idx.has(t)) continue;
    matrix[idx.get(s)][idx.get(t)] += 1;
    n += 1;
  }

  if (n === 0) {
    return { n: 0, accuracy: null, kappa_w: null, matrix, labels: [...labels] };
  }

  const rowSums = matrix.map((row) => row.reduce((a, b) => a + b, 0) / n);
  const colSums = Array.from({ length: k }, (_, j) => matrix.reduce((acc, row) => acc + row[j], 0) / n);
  const denomScale = Math.max(k - 1, 1);

  let weightedObs = 0;
  let weightedExp = 0;
  let diag = 0;
  for (let i = 0; i < k; i += 1) {
    diag += matrix[i][i];
    for (let j = 0; j < k; j += 1) {
      const w = Math.abs(i - j) / denomScale;
      weightedObs += w * (matrix[i][j] / n);
      weightedExp += w * (rowSums[i] * colSums[j]);
    }
  }

  const kappa = weightedExp > 0 ? 1.0 - weightedObs / weightedExp : 1.0;
  return {
    n,
    accuracy: roundTo(diag / n, 4),
    kappa_w: roundTo(kappa, 4),
    matrix,
    labels: [...labels],
  };
}

export function referRecall(pairs, refer = 'Refer to technician') {
  const techRefer = (pairs || []).filter(([, t]) => t === refer);
  if (techRefer.length === 0) return null;
  const hits = techRefer.filter(([s]) => s === refer).length;
  return roundTo(hits / techRefer.length, 4);
}

export function errorStats(rawPairs) {
  const pairs = (rawPairs || [])
    .filter(([a, b]) => a !== null && a !== undefined && b !== null && b !== undefined)
    .map(([a, b]) => [Number(a), Number(b)]);
  if (pairs.length === 0) {
    return { n: 0, mae: null, rmse: null, mare: null };
  }
  const n = pairs.length;
  let sumAbs = 0;
  let sumSq = 0;
  let sumRel = 0;
  let countRel = 0;
  for (const [a, b] of pairs) {
    const err = a - b;
    sumAbs += Math.abs(err);
    sumSq += err * err;
    if (b) {
      sumRel += Math.abs(err) / b;
      countRel += 1;
    }
  }
  return {
    n,
    mae: roundTo(sumAbs / n, 3),
    rmse: roundTo(Math.sqrt(sumSq / n), 3),
    mare: countRel > 0 ? roundTo((100 * sumRel) / countRel, 2) : null,
  };
}
