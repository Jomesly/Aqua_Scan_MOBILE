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

/** The photo that best shows a scan: a fish that needs care, else any fish, else the counted batch. */
export function roundPhoto(round) {
  const withPhoto = (round?.fish || []).filter((f) => f.photos?.some((p) => p.url && !p.batch));
  const pick = [...withPhoto].sort((a, b) => urgency(a.status) - urgency(b.status))[0];
  return pick?.photos.find((p) => p.url && !p.batch)?.url || round?.batches?.at(-1)?.annotated_url || null;
}
