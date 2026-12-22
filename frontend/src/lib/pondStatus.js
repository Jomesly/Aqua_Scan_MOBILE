import { NEEDS_ACTION, normalizeHealth } from './labels.js';

const HEALTH_CHECKED = new Set(['Normal', 'Watch', NEEDS_ACTION]);
const COUNT_ONLY = 'Count only';

export const isCountOnly = (check) => normalizeHealth(check?.health) === COUNT_ONLY;

/**
 * The newest saved check that says something about health. `rounds` is newest first, as the API returns it.
 * A batch photo only counts fish, so it must never hide an earlier "Needs care".
 */
export function lastHealthCheck(rounds) {
  return (rounds || []).find((r) => r.status === 'completed' && HEALTH_CHECKED.has(normalizeHealth(r.health))) || null;
}

const URGENCY = { [NEEDS_ACTION]: 0, Watch: 1, Normal: 3 };

/** Lower comes first: needs care, watch, unknown, healthy. */
export const urgency = (health) => URGENCY[normalizeHealth(health)] ?? 2;

const MOODS = { [NEEDS_ACTION]: 'critical', Watch: 'moderate', Normal: 'good', [COUNT_ONLY]: 'good' };

/** The colour a status lends to the top of a page (docs/DESIGN.md, "Ambient wash"), or null when nothing is known yet. */
export const moodOf = (health) => MOODS[normalizeHealth(health)] || null;

/** The mood of one scan. `singles`: its single-fish records. A saved scan follows its result, an open one its worst fish. */
export function scanMood(round, singles = []) {
  if (singles.length && round?.status === 'completed') return moodOf(round.assessment?.health?.status);
  const worst = singles.map((f) => f.status).filter(moodOf).sort((a, b) => urgency(a) - urgency(b))[0];
  if (worst) return moodOf(worst);
  return (round?.batches || []).some((b) => b.fish_count > 0) ? 'good' : null;
}

/** The photo that best shows a scan: a fish that needs care, else any fish, else the counted batch. */
export function roundPhoto(round) {
  const withPhoto = (round?.fish || []).filter((f) => f.photos?.some((p) => p.url && !p.batch));
  const pick = [...withPhoto].sort((a, b) => urgency(a.status) - urgency(b.status))[0];
  return pick?.photos.find((p) => p.url && !p.batch)?.url || round?.batches?.at(-1)?.annotated_url || null;
}
