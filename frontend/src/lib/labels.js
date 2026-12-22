// Health status labels shown in the app. Older records said "Refer to technician";
// the database migration renames them, and `normalizeHealth` covers anything still in flight.
export const NEEDS_ACTION = 'Needs action';
const LEGACY_NEEDS_ACTION = 'Refer to technician';

export const HEALTH_LABELS = Object.freeze(['Normal', 'Watch', NEEDS_ACTION]);

/** The single-fish answer in plain words, by detected class. Used by the verdict and its notification. */
export const VERDICT_TITLES = Object.freeze({
  Healthy: 'Healthy tilapia', 'Skin erosion': 'Skin erosion found', 'Red sores': 'Red sores found',
});

export function normalizeHealth(value) {
  return value === LEGACY_NEEDS_ACTION ? NEEDS_ACTION : value;
}
