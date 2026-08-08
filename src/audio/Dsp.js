/**
 * Pure-math DSP for the audio system.
 *
 * Nothing in here touches WebAudio. Every function returns plain Float32Arrays
 * so the expensive work (noise beds, impulse responses) happens once, is cached
 * per sample rate, and can be cheaply wrapped into an AudioBuffer on *any*
 * BaseAudioContext — including the OfflineAudioContext the test harness uses.
 */
import { makeRng } from '../engine/Assets.js';

export const dbToGain = (db) => 10 ** (db / 20);
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;

/** Deterministic 2D hash in [0,1) — used to pick surfaces from world position. */
export function hash2(x, y) {
  const h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1)) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/* ------------------------------------------------------------------ */
/* Noise generators                                                     */
/* ------------------------------------------------------------------ */

function fillWhite(out, rng) {
  for (let i = 0; i < out.length; i++) out[i] = rng() * 2 - 1;
}

/** Paul Kellet's refined pink filter — ~-3 dB/octave, cheap and stable. */
function fillPink(out, rng) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < out.length; i++) {
    const w = rng() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
}

/** Leaky integrator over white — -6 dB/octave. The bed under every rumble. */
function fillBrown(out, rng) {
  let last = 0;
  for (let i = 0; i < out.length; i++) {
    const w = rng() * 2 - 1;
    last = (last + 0.02 * w) / 1.02;
    out[i] = last * 3.4;
  }
}

/**
 * Velvet noise: sparse signed impulses. Sounds like rain on a hard surface and
 * makes a far better "grit" source than white noise for debris and gravel.
 */
function fillVelvet(out, rng, density = 0.03) {
  out.fill(0);
  for (let i = 0; i < out.length; i++) {
    if (rng() < density) out[i] = rng() < 0.5 ? -1 : 1;
  }
}

function normalizePeak(buf, target = 0.98) {
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = buf[i] < 0 ? -buf[i] : buf[i];
    if (a > peak) peak = a;
  }
  if (peak < 1e-9) return buf;
  const k = target / peak;
  for (let i = 0; i < buf.length; i++) buf[i] *= k;
  return buf;
}

/**
 * Makes a buffer loop without a discontinuity by crossfading the tail into the
 * head and dropping the overlap. Essential for brown noise, where a step at the
 * loop point is an audible thump.
 */
function crossfadeLoop(buf, fadeN) {
  const n = buf.length;
  if (fadeN <= 0 || fadeN * 2 >= n) return buf;
  const out = new Float32Array(n - fadeN);
  out.set(buf.subarray(0, n - fadeN));
  for (let i = 0; i < fadeN; i++) {
    const t = i / fadeN;
    out[i] = buf[i] * t + buf[n - fadeN + i] * (1 - t);
  }
  return out;
}

const NOISE_SECONDS = 4.0;

/** @returns {Float32Array} a seamlessly loopable noise bed. */
export function makeNoise(kind, sampleRate, seed) {
  const n = Math.round(NOISE_SECONDS * sampleRate);
  const buf = new Float32Array(n);
  const rng = makeRng(seed);
  if (kind === 'pink') fillPink(buf, rng);
  else if (kind === 'brown') fillBrown(buf, rng);
  else if (kind === 'velvet') fillVelvet(buf, rng, 0.02);
  else fillWhite(buf, rng);
  normalizePeak(buf, kind === 'velvet' ? 1.0 : 0.9);
  return crossfadeLoop(buf, Math.round(0.06 * sampleRate));
}

/* ------------------------------------------------------------------ */
/* Convolution reverb — procedural impulse responses                    */
/* ------------------------------------------------------------------ */

/**
 * Each space is a different physical story, not just a different decay time:
 *
 *  alley  — six metres of wet brick either side. Very short predelay, dense
 *           early reflections, narrow stereo image and a hard flutter comb at
 *           ~60 Hz repetition rate. That comb is what makes an alley *ring*.
 *  street — a canyon with one open end. Medium decay, wide but not enveloping.
 *  plaza  — long sparse tail, big predelay (walls are far away), fully wide.
 *  indoor — small, dark and dead: short decay, heavy HF damping.
 *  open   — barely any space at all; a touch of air so dry sounds don't sit
 *           glued to the listener's face.
 */
export const REVERB_SPACES = {
  open: {
    predelay: 0.010, decay: 0.85, hfStart: 11000, hfEnd: 1800, damping: 3.2,
    build: 0.02, taps: 5, spread: 0.10, width: 1.0, lowCut: 90, seed: 101,
  },
  street: {
    predelay: 0.019, decay: 1.75, hfStart: 8200, hfEnd: 900, damping: 1.7,
    build: 0.035, taps: 14, spread: 0.062, width: 0.9, lowCut: 60, seed: 202,
  },
  alley: {
    predelay: 0.005, decay: 1.25, hfStart: 6800, hfEnd: 620, damping: 1.15,
    build: 0.006, taps: 24, spread: 0.030, width: 0.42, lowCut: 70, seed: 303,
    flutter: { delay: 0.0166, feedback: 0.60 },
    slaps: [[0.0082, 0.62], [0.0171, -0.48], [0.0263, 0.34]],
  },
  indoor: {
    predelay: 0.004, decay: 0.55, hfStart: 5200, hfEnd: 430, damping: 3.4,
    build: 0.004, taps: 20, spread: 0.017, width: 0.62, lowCut: 80, seed: 404,
  },
  plaza: {
    predelay: 0.036, decay: 2.95, hfStart: 9600, hfEnd: 1450, damping: 0.95,
    build: 0.095, taps: 9, spread: 0.16, width: 1.0, lowCut: 45, seed: 505,
  },
};

/**
 * Builds a stereo impulse response: exponentially decaying noise with a
 * time-varying lowpass (air + wall absorption eat the highs first), a build-up
 * so the tail swells instead of slamming in, discrete early reflections, and
 * optionally a feedback comb for flutter echo.
 *
 * The result is energy-normalised (sum of squares == 1) so the convolver can
 * run with `normalize = false` and the wet level stays predictable across
 * spaces — otherwise the plaza would be ten times louder than the closet.
 *
 * @returns {{ left: Float32Array, right: Float32Array, seconds: number }}
 */
export function makeImpulseResponse(sampleRate, spec) {
  const {
    predelay = 0.01, decay = 1.2, hfStart = 8000, hfEnd = 900, damping = 1.6,
    build = 0.02, taps = 10, spread = 0.06, width = 1, lowCut = 60,
    flutter = null, slaps = null, seed = 1,
  } = spec;

  const len = Math.max(256, Math.ceil((predelay + decay * 1.15 + 0.02) * sampleRate));
  const preN = Math.floor(predelay * sampleRate);
  const chans = [new Float32Array(len), new Float32Array(len)];

  // -60 dB exactly at `decay` seconds.
  const decayK = Math.exp(-6.907755 / Math.max(1e-4, decay * sampleRate));
  const buildK = build > 0 ? Math.exp(-1 / (build * sampleRate)) : 0;
  const nyq = sampleRate * 0.5;

  for (let ch = 0; ch < 2; ch++) {
    const buf = chans[ch];
    const rng = makeRng(seed + ch * 7919);
    let env = 1, bld = 1, lp1 = 0, lp2 = 0, a = 0.5;
    for (let i = preN; i < len; i++) {
      if (((i - preN) & 63) === 0) {
        const tt = (i - preN) / sampleRate;
        const fc = hfEnd + (hfStart - hfEnd) * Math.exp(-tt * damping);
        a = clamp(1 - Math.exp((-2 * Math.PI * fc) / sampleRate), 0.0005, 0.999);
      }
      const w = rng() * 2 - 1;
      lp1 += a * (w - lp1);
      lp2 += a * (lp1 - lp2);
      buf[i] = lp2 * env * (1 - bld);
      env *= decayK;
      bld *= buildK;
    }

    // Early reflections. Per-ear jitter on arrival time is what creates width.
    const jitter = (ch === 0 ? -1 : 1) * spread * 0.14;
    for (let k = 0; k < taps; k++) {
      const u = (k + rng() * 0.8) / taps;
      const t = predelay + spread * Math.pow(u, 1.55) * (0.55 + rng() * 0.9) + jitter * rng();
      const idx = Math.round(t * sampleRate);
      if (idx < 1 || idx >= len) continue;
      const g = (0.95 - 0.72 * u) * (rng() < 0.5 ? -1 : 1) * (0.45 + rng() * 0.55);
      buf[idx] += g;
      buf[idx + 1] += g * 0.4;
    }
    if (slaps) {
      for (const [t, g] of slaps) {
        const idx = Math.round((t + jitter * 0.5) * sampleRate);
        if (idx > 0 && idx < len) buf[idx] += g * (0.8 + rng() * 0.4);
      }
    }

    // Flutter echo: a feedback comb makes the alley ring metallically.
    if (flutter) {
      const D = Math.max(2, Math.round(flutter.delay * (1 + (ch ? 0.031 : -0.027)) * sampleRate));
      const fb = flutter.feedback;
      for (let i = D; i < len; i++) buf[i] += fb * buf[i - D];
    }

    // One-pole highpass: kills DC and the mud a decaying-noise tail accumulates.
    const hc = clamp((2 * Math.PI * lowCut) / sampleRate, 0.0001, 0.5);
    let hp = 0;
    for (let i = 0; i < len; i++) {
      hp += hc * (buf[i] - hp);
      buf[i] -= hp;
    }
    if (nyq < 1) buf.fill(0);
  }

  // Mid/side width control.
  if (width !== 1) {
    const L = chans[0], R = chans[1];
    for (let i = 0; i < len; i++) {
      const m = (L[i] + R[i]) * 0.5;
      const s = (L[i] - R[i]) * 0.5 * width;
      L[i] = m + s;
      R[i] = m - s;
    }
  }

  // Energy normalise so wet level is comparable between spaces.
  let energy = 0;
  for (let i = 0; i < len; i++) energy += chans[0][i] * chans[0][i] + chans[1][i] * chans[1][i];
  const k = energy > 1e-12 ? 1 / Math.sqrt(energy * 0.5) : 1;
  for (let i = 0; i < len; i++) { chans[0][i] *= k; chans[1][i] *= k; }

  return { left: chans[0], right: chans[1], seconds: len / sampleRate };
}

/* ------------------------------------------------------------------ */
/* Cache                                                                */
/* ------------------------------------------------------------------ */

/**
 * Holds every generated Float32Array, keyed by sample rate so the same data can
 * back a live AudioContext and an OfflineAudioContext at once.
 */
export class DspCache {
  constructor(seed = 7717) {
    this.seed = seed;
    this._noise = new Map();
    this._ir = new Map();
  }

  noise(kind, sampleRate) {
    const key = `${kind}@${sampleRate}`;
    let b = this._noise.get(key);
    if (!b) {
      const salt = { white: 11, pink: 23, brown: 37, velvet: 53 }[kind] ?? 5;
      b = makeNoise(kind, sampleRate, this.seed + salt * 977);
      this._noise.set(key, b);
    }
    return b;
  }

  ir(space, sampleRate) {
    const key = `${space}@${sampleRate}`;
    let b = this._ir.get(key);
    if (!b) {
      const spec = REVERB_SPACES[space] ?? REVERB_SPACES.street;
      b = makeImpulseResponse(sampleRate, spec);
      this._ir.set(key, b);
    }
    return b;
  }

  /** Warms every buffer for one sample rate. ~35 ms; run it once, on unlock. */
  warm(sampleRate) {
    for (const k of ['white', 'pink', 'brown', 'velvet']) this.noise(k, sampleRate);
    for (const s of Object.keys(REVERB_SPACES)) this.ir(s, sampleRate);
  }

  clear() {
    this._noise.clear();
    this._ir.clear();
  }
}
