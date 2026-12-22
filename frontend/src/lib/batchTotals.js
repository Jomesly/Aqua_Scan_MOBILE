import { effectiveBatchCount } from './batchPostProcess.js';

const isBatchFish = (fish) => (fish.photos || []).some((p) => Boolean(p.batch));

/** Tilapia counted in a round's batch photos, with the farmer's corrections. */
export function batchTotal(round) {
  const batches = round.batches || [];
  if (batches.length) return batches.reduce((sum, b) => sum + effectiveBatchCount(b), 0);
  // The first batch rounds (v1.1.0) kept no batch list, only the fish.
  return round.capture_mode === 'batch' ? round.fish.length : round.fish.filter(isBatchFish).length;
}
