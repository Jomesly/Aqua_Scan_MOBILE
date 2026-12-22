/**
 * Small interface sounds, made on the spot with the Web Audio API: no audio files and no network.
 * Rules (docs/DESIGN.md, "Sound"): 20 to 140 ms, never louder than MAX_GAIN, never more than one cue per action,
 * and never the only sign that something happened. Where audio is missing, blocked or switched off, every cue does nothing.
 */
export const SOUND_KEY = 'aquascan_sound_fx';
export const MAX_GAIN = 0.12;

let preference; // read once, then kept in step by setSoundOn
let context = null;
let noise = null;
const listeners = new Set();

/** Sounds are on until someone switches them off. */
export function getSoundOn() {
  if (preference === undefined) {
    try { preference = globalThis.localStorage?.getItem(SOUND_KEY) !== 'off'; } catch { preference = true; }
  }
  return preference;
}

export function setSoundOn(on) {
  preference = Boolean(on);
  try { globalThis.localStorage?.setItem(SOUND_KEY, preference ? 'on' : 'off'); } catch { /* private mode */ }
  listeners.forEach((fn) => fn());
}

export function subscribeSound(fn) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** The one audio context, made on the first cue after a tap or key press. Browsers log a warning if it is made earlier. */
function audio() {
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Ctor || globalThis.navigator?.userActivation?.hasBeenActive === false) return null;
  if (!context || context.state === 'closed') { context = new Ctor(); noise = null; }
  if (context.state !== 'running') context.resume?.()?.catch?.(() => {});
  return context;
}

/** Quick rise, then a fade to silence, so a cue never starts or ends with a click. */
function envelope(ctx, at, length, peak) {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(Math.min(peak, MAX_GAIN), at + Math.min(0.006, length / 4));
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  gain.connect(ctx.destination);
  return gain;
}

function filtered(ctx, type, frequency, q, out) {
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  filter.Q.value = q;
  filter.connect(out);
  return filter;
}

function tone(ctx, { at, length, from, to = from, peak, wave = 'sine', soften = 4200 }) {
  const osc = ctx.createOscillator();
  osc.type = wave;
  osc.frequency.setValueAtTime(from, at);
  if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, at + length);
  osc.connect(filtered(ctx, 'lowpass', soften, 0.5, envelope(ctx, at, length, peak)));
  osc.start(at);
  osc.stop(at + length);
}

function click(ctx, { at, length, frequency, peak }) {
  if (!noise) {
    noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.05), ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  }
  const source = ctx.createBufferSource();
  source.buffer = noise;
  source.connect(filtered(ctx, 'bandpass', frequency, 1.1, envelope(ctx, at, length, peak)));
  source.start(at);
  source.stop(at + length);
}

function cue(draw) {
  return (...args) => {
    if (!getSoundOn()) return;
    try {
      const ctx = audio();
      if (ctx) draw(ctx, ctx.currentTime + 0.005, ...args);
    } catch { /* sound is a nicety: it must never break the action it belongs to */ }
  };
}

/** 22 ms tick: steppers, switches, segmented controls, tabs. */
export const playTap = cue((ctx, at) => {
  click(ctx, { at, length: 0.022, frequency: 2400, peak: 0.07 });
  tone(ctx, { at, length: 0.022, from: 1500, to: 900, peak: 0.03 });
});

/** 45 ms camera click: two soft noise bursts, as a shutter opens and closes. */
export const playShutter = cue((ctx, at) => {
  click(ctx, { at, length: 0.016, frequency: 3200, peak: 0.1 });
  click(ctx, { at: at + 0.023, length: 0.022, frequency: 1900, peak: 0.08 });
});

/** 110 ms, two notes. `kind`: 'good' or 'batch' rise by a fifth; 'alert' steps down a little, calm and low. */
export const playScanSuccess = cue((ctx, at, kind = 'good') => {
  if (kind === 'alert') {
    tone(ctx, { at, length: 0.055, from: 440, peak: 0.055, wave: 'triangle', soften: 1600 });
    tone(ctx, { at: at + 0.045, length: 0.065, from: 370, peak: 0.055, wave: 'triangle', soften: 1600 });
    return;
  }
  tone(ctx, { at, length: 0.06, from: 880, peak: 0.055 });
  tone(ctx, { at: at + 0.04, length: 0.07, from: 1318.5, peak: 0.055 });
});

/** 140 ms rising C major triad: the scan is saved. */
export const playComplete = cue((ctx, at) => {
  tone(ctx, { at, length: 0.07, from: 523.25, peak: 0.035 });
  tone(ctx, { at: at + 0.035, length: 0.075, from: 659.25, peak: 0.035 });
  tone(ctx, { at: at + 0.07, length: 0.07, from: 783.99, peak: 0.045 });
});

/** 60 ms low thud: something was not saved or not accepted. */
export const playError = cue((ctx, at) => {
  tone(ctx, { at, length: 0.06, from: 170, to: 95, peak: 0.12, soften: 420 });
});
