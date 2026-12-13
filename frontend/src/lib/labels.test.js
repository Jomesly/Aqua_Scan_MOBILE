import assert from 'node:assert/strict';
import test from 'node:test';
import { HEALTH_LABELS, normalizeHealth } from './labels.js';

test('normalizeHealth maps the legacy severe status and preserves current and missing statuses', () => {
  assert.deepEqual(HEALTH_LABELS, ['Normal', 'Watch', 'Needs action']);
  assert.equal(normalizeHealth('Refer to technician'), 'Needs action');
  for (const value of ['Normal', 'Watch', 'Needs action', 'Not screened', null, undefined]) {
    assert.equal(normalizeHealth(value), value);
  }
});
