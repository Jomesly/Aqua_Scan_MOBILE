import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCountOnly, lastHealthCheck, moodOf, roundPhoto, scanMood, urgency } from './pondStatus.js';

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

test('the page takes its colour from the status that is written on it', () => {
  assert.deepEqual(['Normal', 'Count only', 'Watch', 'Needs action', 'Refer to technician'].map(moodOf), ['good', 'good', 'moderate', 'critical', 'critical']);
  assert.equal(moodOf('Insufficient data'), null);
  assert.equal(moodOf(undefined), null);

  const batches = [{ fish_count: 11 }];
  const open = (...statuses) => scanMood({ status: 'draft', batches }, statuses.map((status) => ({ status })));
  assert.equal(open(), 'good', 'a counted batch');
  assert.equal(open('Normal', 'Needs action', 'Watch'), 'critical', 'the worst fish wins');
  assert.equal(open('Not screened'), 'good');
  assert.equal(scanMood({ status: 'draft', batches: [{ fish_count: 0 }] }, []), null);
  assert.equal(scanMood({ status: 'draft' }, []), null);

  const saved = { status: 'completed', assessment: { health: { status: 'Watch' } } };
  assert.equal(scanMood(saved, [{ status: 'Needs action' }]), 'moderate', 'a saved scan follows its result');
  assert.equal(scanMood({ ...saved, batches }, []), 'good', 'a count-only scan');
});
