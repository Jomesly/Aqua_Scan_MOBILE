import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCountOnly, lastHealthCheck, roundPhoto, urgency } from './pondStatus.js';

test('a count-only check does not hide the last health result', () => {
  const rounds = [
    { id: 9, status: 'draft', health: 'Normal' },
    { id: 8, status: 'completed', health: 'Count only' },
    { id: 7, status: 'completed', health: 'Insufficient data' },
    { id: 6, status: 'completed', health: 'Needs action' },
    { id: 5, status: 'completed', health: 'Normal' },
  ];
  assert.equal(isCountOnly(rounds[1]), true);
  assert.equal(lastHealthCheck(rounds).id, 6);
  assert.equal(lastHealthCheck([{ id: 1, status: 'completed', health: 'Refer to technician' }]).id, 1);
  assert.equal(lastHealthCheck([rounds[1]]), null);
  assert.equal(lastHealthCheck(undefined), null);
});

test('ponds that need care sort first and healthy ponds last', () => {
  const sorted = ['Normal', 'Count only', 'Needs action', undefined, 'Watch'].sort((a, b) => urgency(a) - urgency(b));
  assert.equal(sorted[0], 'Needs action');
  assert.equal(sorted[1], 'Watch');
  assert.ok(sorted.indexOf('Normal') > sorted.indexOf('Count only'));
});

test('the round photo prefers a fish that needs care, then the batch photo', () => {
  const fish = (status, url) => ({ status, photos: [{ url }] });
  assert.equal(roundPhoto({ fish: [fish('Normal', 'a'), fish('Needs action', 'b')] }), 'b');
  assert.equal(roundPhoto({ fish: [{ photos: [{ url: 'x', batch: {} }] }], batches: [{ annotated_url: 'n' }] }), 'n');
  assert.equal(roundPhoto({ fish: [{ photos: [] }] }), null);
});
