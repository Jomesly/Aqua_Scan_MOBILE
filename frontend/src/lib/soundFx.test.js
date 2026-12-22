import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

const CUES = ['playTap', 'playShutter', 'playScanSuccess', 'playComplete', 'playError'];
const NAMES = ['localStorage', 'AudioContext', 'webkitAudioContext', 'navigator'];
const original = Object.fromEntries(NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));

const stub = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
let copies = 0;
// A fresh copy each time: the module keeps its preference and its context for the life of the page.
const load = () => import(`./soundFx.js?copy=${copies += 1}`);

function storage(initial = {}) {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = String(v); } };
}

/** Records what a cue schedules: loudest gain, first start and last stop. */
function fakeAudio({ state = 'running' } = {}) {
  const log = { contexts: 0, resumed: 0, gains: [], starts: [], stops: [] };
  const param = (seen) => ({
    value: 0, setValueAtTime: (v) => seen?.push(v), exponentialRampToValueAtTime: (v) => { assert.ok(v > 0); seen?.push(v); },
  });
  const node = (extra) => ({ connect() {}, ...extra });
  const source = (extra) => node({ start: (t) => log.starts.push(t), stop: (t) => log.stops.push(t), ...extra });
  class AudioContext {
    constructor() { log.contexts += 1; this.state = state; this.currentTime = 1; this.sampleRate = 48000; this.destination = {}; }
    resume() { log.resumed += 1; return Promise.reject(new Error('blocked')); }
    createGain() { return node({ gain: param(log.gains) }); }
    createBiquadFilter() { return node({ frequency: param(), Q: param() }); }
    createOscillator() { return source({ frequency: param() }); }
    createBufferSource() { return source({}); }
    createBuffer(_, length) { return { getChannelData: () => new Float32Array(length) }; }
  }
  return { log, AudioContext };
}

afterEach(() => {
  for (const name of NAMES) {
    if (original[name]) Object.defineProperty(globalThis, name, original[name]);
    else delete globalThis[name];
  }
});

test('sounds are on by default and the choice is kept', async () => {
  const store = storage();
  stub('localStorage', store);
  const fx = await load();
  assert.equal(fx.getSoundOn(), true);
  let told = 0;
  const stop = fx.subscribeSound(() => { told += 1; });
  fx.setSoundOn(false);
  assert.equal(store.data.aquascan_sound_fx, 'off');
  assert.equal((await load()).getSoundOn(), false, 'a new page load reads it back');
  stop();
  fx.setSoundOn(true);
  assert.equal(store.data.aquascan_sound_fx, 'on');
  assert.equal(told, 1);
});

test('blocked storage leaves sounds on and never throws', async () => {
  stub('localStorage', { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } });
  const fx = await load();
  assert.equal(fx.getSoundOn(), true);
  fx.setSoundOn(false);
  assert.equal(fx.getSoundOn(), false, 'the choice still holds for this visit');
});

test('switched off, no cue touches the audio device', async () => {
  const { log, AudioContext } = fakeAudio();
  stub('localStorage', storage({ aquascan_sound_fx: 'off' }));
  stub('AudioContext', AudioContext);
  const fx = await load();
  for (const name of CUES) fx[name]();
  assert.equal(log.contexts, 0);
});

test('without AudioContext, or when it throws, every cue is a silent no-op', async () => {
  stub('localStorage', storage());
  stub('AudioContext', undefined);
  let fx = await load();
  for (const name of CUES) assert.doesNotThrow(() => fx[name]());
  stub('AudioContext', class { constructor() { throw new Error('no device'); } });
  fx = await load();
  for (const name of CUES) assert.doesNotThrow(() => fx[name]());
});

test('no audio context is made before the first tap', async () => {
  const { log, AudioContext } = fakeAudio();
  stub('localStorage', storage());
  stub('AudioContext', AudioContext);
  stub('navigator', { userActivation: { hasBeenActive: false } });
  const fx = await load();
  fx.playTap();
  assert.equal(log.contexts, 0);
  stub('navigator', { userActivation: { hasBeenActive: true } });
  fx.playTap();
  fx.playTap();
  assert.equal(log.contexts, 1, 'one shared context');
});

test('a suspended context is resumed, and a refused resume stays quiet', async () => {
  const { log, AudioContext } = fakeAudio({ state: 'suspended' });
  stub('localStorage', storage());
  stub('AudioContext', AudioContext);
  const fx = await load();
  fx.playTap();
  await new Promise((resolve) => { setImmediate(resolve); }); // an unhandled rejection would fail the run
  assert.equal(log.resumed, 1);
});

const LENGTHS = [
  ['playTap', [], 22], ['playShutter', [], 45], ['playScanSuccess', ['good'], 110], ['playScanSuccess', ['batch'], 110],
  ['playScanSuccess', ['alert'], 110], ['playComplete', [], 140], ['playError', [], 60],
];
for (const [name, args, ms] of LENGTHS) {
  test(`${name}(${args}) lasts ${ms} ms and stays quiet`, async () => {
    const { log, AudioContext } = fakeAudio();
    stub('localStorage', storage());
    stub('AudioContext', AudioContext);
    const fx = await load();
    fx[name](...args);
    assert.equal(Math.round((Math.max(...log.stops) - Math.min(...log.starts)) * 1000), ms);
    assert.ok(Math.max(...log.gains) <= fx.MAX_GAIN);
    assert.ok(log.gains.length > 0);
  });
}
