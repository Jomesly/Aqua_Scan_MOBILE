import assert from 'node:assert/strict';
import test from 'node:test';
import { countsSaved, saveCount } from './countSaver.js';

test('saveCount coalesces rapid values and ends on the latest value', async () => {
  const pending = [];
  const sent = [];
  const send = (value) => new Promise((resolve) => {
    sent.push(value);
    pending.push(resolve);
  });
  const first = saveCount('batch-1', 1, send);
  const second = saveCount('batch-1', 2, send);
  const third = saveCount('batch-1', 3, send);
  assert.strictEqual(first, second);
  assert.strictEqual(second, third);
  assert.deepEqual(sent, [1]);
  pending.shift()();
  await Promise.resolve();
  assert.deepEqual(sent, [1, 3]);
  pending.shift()();
  await first;
  assert.equal(await countsSaved(), true);
});

test('saveCount waits for a slow first request and never lets an older response win', async () => {
  const resolvers = new Map();
  const sent = [];
  const send = (value) => {
    sent.push(value);
    return new Promise((resolve) => resolvers.set(value, resolve));
  };
  const done = saveCount('batch-2', 4, send);
  saveCount('batch-2', 5, send);
  resolvers.get(4)();
  await Promise.resolve();
  assert.deepEqual(sent, [4, 5]);
  resolvers.get(5)();
  assert.equal(await done, undefined);
  assert.equal(await countsSaved(), true);
});

test('countsSaved reports a rejected save', async () => {
  const done = saveCount('batch-error', 6, async () => { throw new Error('offline'); });
  await assert.rejects(done, /offline/);
  assert.equal(await countsSaved(), true);
});
