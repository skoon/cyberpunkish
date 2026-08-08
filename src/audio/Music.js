/**
 * Adaptive generative score — synthwave chassis, darkwave attitude.
 *
 * Tempo never changes; intensity does. Layers arm and disarm on bar
 * boundaries, pad and bass filters open continuously, and the arpeggio goes
 * double-time in combat. That combination lets the track go from "walking home
 * in the rain" to "someone is shooting at me" without a single hard cut.
 *
 * Intensity sources: `setIntensity()` for explicit state, `bump()` for
 * transient heat (a gunshot, taking a hit). Heat decays over ~14 seconds.
 */
import { makeRng } from '../engine/Assets.js';
import { clamp, lerp } from './Dsp.js';

const BPM = 108;
const STEPS_PER_BAR = 16;

/** Semitone offsets from A, plus triad quality. Natural minor + a Phrygian bII. */
const CHORDS = {
  i: { r: 0, iv: [0, 3, 7, 10] },
  iv: { r: 5, iv: [0, 3, 7, 10] },
  v: { r: 7, iv: [0, 3, 7, 10] },
  VI: { r: -4, iv: [0, 4, 7, 11] },
  III: { r: 3, iv: [0, 4, 7, 11] },
  VII: { r: -2, iv: [0, 4, 7, 10] },
  bII: { r: 1, iv: [0, 4, 7, 11] },
};

const PROGRESSIONS = [
  ['i', 'VI', 'III', 'VII'],
  ['i', 'VII', 'VI', 'VII'],
  ['i', 'iv', 'VI', 'v'],
  ['i', 'bII', 'VI', 'VII'],
  ['i', 'III', 'VII', 'VI'],
];

// -1 means "no note"; numbers are semitone offsets from the chord root.
const BASS_PATTERNS = [
  [0, -1, -1, -1, -1, -1, -1, -1, 0, -1, -1, -1, -1, -1, -1, -1],
  [0, -1, -1, -1, 0, -1, -1, -1, 0, -1, -1, -1, 7, -1, -1, -1],
  [0, -1, 0, -1, 0, -1, 12, -1, 0, -1, 0, -1, 7, -1, 12, -1],
  [0, 0, 12, 0, 0, 0, 12, 0, 0, 0, 12, 0, 7, 7, 12, 0],
];

const ARP_SHAPES = [
  [0, 1, 2, 1],
  [0, 1, 2, 3, 2, 1],
  [0, 2, 1, 3],
  [0, 1, 2, 3, 2, 3, 1, 2],
];

const freqOf = (semi) => 55 * 2 ** (semi / 12);

export class Music {
  /** @param {import('./Graph.js').AudioGraph} graph */
  constructor(graph, { seed = 4242 } = {}) {
    this.g = graph;
    this.rng = makeRng(seed);
    this.started = false;
    this.enabled = true;

    this.stepDur = 60 / BPM / 4;
    this.step = 0;
    this.nextStepTime = 0;

    this.intensity = 0.12;
    this.target = 0.12;
    this.heat = 0;
    this.barIntensity = 0.12;

    this.progression = PROGRESSIONS[(this.rng() * PROGRESSIONS.length) | 0];
    this.chordIndex = 0;
    this.arpShape = ARP_SHAPES[(this.rng() * ARP_SHAPES.length) | 0];
    this.arpPos = 0;

    this._nodes = [];
    this._sources = [];
  }

  _track(n) { this._nodes.push(n); return n; }
  _gain(v) { const n = this.g.ac.createGain(); n.gain.value = v; return this._track(n); }
  _filter(t, f, q = 1) {
    const n = this.g.ac.createBiquadFilter();
    n.type = t; n.frequency.value = f; n.Q.value = q;
    return this._track(n);
  }

  start(t0 = this.g.now()) {
    if (this.started) return;
    this.started = true;
    const ac = this.g.ac;
    const bus = this.g.buses.music.input;
    const t = t0 + 0.05;

    // --- sidechain: everything sustained pumps under the kick ---
    this.duck = this._gain(1);
    this.duck.connect(bus);

    // --- dotted-eighth delay for the arp and lead ---
    this.delayIn = this._gain(1);
    this.delayWet = this._gain(0.32);
    const d = ac.createDelay(1.5);
    d.delayTime.value = (60 / BPM) * 0.75;
    const fb = this._gain(0.36);
    const damp = this._filter('lowpass', 2600, 0.7);
    this._track(d);
    this.delayIn.connect(this.duck);
    this.delayIn.connect(d);
    d.connect(damp); damp.connect(fb); fb.connect(d);
    d.connect(this.delayWet); this.delayWet.connect(this.duck);

    // --- pad: six detuned oscillators retuned on every chord change ---
    this.padFilter = this._filter('lowpass', 500, 1.6);
    this.padGain = this._gain(0.0001);
    this.padFilter.connect(this.padGain);
    this.padGain.connect(this.duck);
    this.padOscs = [];
    for (let i = 0; i < 6; i++) {
      const o = ac.createOscillator();
      o.setPeriodicWave(this.g.wave('softsaw'));
      o.frequency.value = freqOf(24 + i * 4);
      const gv = this._gain(0.17);
      o.connect(gv); gv.connect(this.padFilter);
      o.start(t);
      this._sources.push(o); this._track(o);
      this.padOscs.push(o);
    }
    // slow chorus on the pad filter keeps it from sounding static
    const lfo = ac.createOscillator();
    lfo.frequency.value = 0.053;
    const lg = this._gain(180);
    lfo.connect(lg); lg.connect(this.padFilter.frequency);
    lfo.start(t);
    this._sources.push(lfo); this._track(lfo); this._track(lg);

    this.nextStepTime = t + 0.1;
    this.step = 0;
    this._applyChord(this.nextStepTime, 0.4);
  }

  /* ---------------------------------------------------------------- */

  setIntensity(v) { this.target = clamp(v, 0, 1); }
  /** Transient excitement — gunfire, damage, an alarm tripping. */
  bump(v = 0.35) { this.heat = clamp(this.heat + v, 0, 1); }

  /** Smooths intensity toward target + heat. Call once a frame. */
  tick(dt) {
    this.heat = Math.max(0, this.heat - dt / 14);
    const want = clamp(Math.max(this.target, this.heat), 0, 1);
    const rate = want > this.intensity ? 0.55 : 0.16; // rise fast, fall slow
    this.intensity += (want - this.intensity) * clamp(rate * dt, 0, 1);
  }

  _chord() { return CHORDS[this.progression[this.chordIndex]] ?? CHORDS.i; }

  /** Two stacked triads, each oscillator gliding to its new note. */
  _applyChord(t, glide = 0.18) {
    const c = this._chord();
    const voicing = [
      c.iv[0] + 24, c.iv[1] + 24, c.iv[2] + 24,
      c.iv[0] + 36, c.iv[2] + 36, c.iv[3] + 36,
    ];
    for (let i = 0; i < this.padOscs.length; i++) {
      const f = freqOf(c.r + voicing[i]);
      this.padOscs[i].frequency.setTargetAtTime(f * (1 + (i % 2 ? 0.004 : -0.004)), t, glide);
    }
  }

  /* ---------------------------------------------------------------- */

  advance(now, lookahead) {
    if (!this.started || !this.enabled) return;
    if (this.nextStepTime < now - 1.5) this.nextStepTime = now + 0.05;
    let guard = 0;
    while (this.nextStepTime < now + lookahead && guard++ < 64) {
      this._emitStep(this.step, this.nextStepTime);
      this.step++;
      this.nextStepTime += this.stepDur;
    }
  }

  _emitStep(i, t) {
    const g = this.g;
    const rng = this.rng;
    const bar = Math.floor(i / STEPS_PER_BAR);
    const s = i % STEPS_PER_BAR;

    if (s === 0) {
      // Layer arming is quantised to the bar — that is what makes intensity
      // changes sound like arrangement rather than like a fader move.
      this.barIntensity = this.intensity;
      if (bar % 2 === 0) {
        this.chordIndex = (this.chordIndex + (bar === 0 ? 0 : 1)) % this.progression.length;
        this._applyChord(t);
        if (this.chordIndex === 0 && rng() < 0.3) {
          this.arpShape = ARP_SHAPES[(rng() * ARP_SHAPES.length) | 0];
        }
      }
    }

    const I = this.barIntensity;
    const c = this._chord();
    const jitter = () => (rng() - 0.5) * 0.006;
    const tt = t + jitter();

    // ---- pad ----
    if (s === 0) {
      this.padGain.gain.setTargetAtTime(lerp(0.16, 0.10, I), t, 1.2);
      this.padFilter.frequency.setTargetAtTime(lerp(420, 2800, I), t, 1.5);
      this.delayWet.gain.setTargetAtTime(lerp(0.34, 0.2, I), t, 1.2);
    }

    // ---- bass ----
    const bp = BASS_PATTERNS[I > 0.72 ? 3 : I > 0.42 ? 2 : I > 0.18 ? 1 : 0];
    const bn = bp[s];
    if (bn >= 0) {
      const dur = this.stepDur * (I > 0.42 ? 1.7 : 3.4);
      g.play('mus.bass', {
        time: tt,
        volume: 0.85 + rng() * 0.15,
        out: this.duck,
        params: { freq: freqOf(c.r + bn), dur, cutoff: lerp(420, 1500, I) },
      });
    }

    // ---- arpeggio ----
    const arpOn = I > 0.22 && (I > 0.55 ? true : s % 2 === 0);
    if (arpOn) {
      const shape = this.arpShape;
      const deg = shape[this.arpPos % shape.length];
      this.arpPos++;
      const oct = deg >= c.iv.length ? 12 : 0;
      const semi = c.r + c.iv[deg % c.iv.length] + 36 + oct;
      g.play('mus.arp', {
        time: tt,
        volume: (0.5 + I * 0.5) * (s % 4 === 0 ? 1 : 0.7) * (0.85 + rng() * 0.3),
        out: this.delayIn,
        params: { freq: freqOf(semi), dur: this.stepDur * 1.6 },
      });
    }

    // ---- drums ----
    const kick = I > 0.6
      ? (s === 0 || s === 4 || s === 8 || s === 12)
      : I > 0.3 ? (s === 0 || s === 8 || s === 14) : (s === 0 || s === 8);
    if (kick && I > 0.08) {
      g.play('mus.kick', { time: tt, volume: 0.8 + I * 0.35, params: { pitch: 1 } });
      // sidechain pump
      this.duck.gain.cancelScheduledValues(tt);
      this.duck.gain.setValueAtTime(lerp(0.72, 0.4, I), tt);
      this.duck.gain.setTargetAtTime(1, tt + 0.005, 0.075 + 0.05 * (1 - I));
    }
    if (I > 0.48 && (s === 4 || s === 12)) {
      g.play(I > 0.75 ? 'mus.snare' : 'mus.clap', { time: tt, volume: 0.55 + I * 0.4 });
    }
    if (I > 0.35) {
      const hatOn = I > 0.66 ? s % 2 === 0 : s % 4 === 2;
      if (hatOn && s !== 14) {
        g.play('mus.hat', {
          time: tt, volume: (s % 4 === 0 ? 0.6 : 0.32) * (0.8 + rng() * 0.4),
          params: { pitch: 0.95 + rng() * 0.15 },
        });
      }
      if (s === 14 && rng() < 0.6) g.play('mus.openhat', { time: tt, volume: 0.34, params: { pitch: 1 } });
    }
    if (I < 0.3 && rng() < 0.02) {
      g.play('mus.rim', { time: tt, volume: 0.2 + rng() * 0.15 });
    }

    // ---- chord stab / lead on the downbeat when things are hot ----
    if (I > 0.68 && s === 0 && bar % 2 === 1) {
      g.play('mus.stab', {
        time: tt, volume: 0.5 + rng() * 0.3, out: this.delayIn,
        params: {
          freqs: c.iv.slice(0, 3).map((iv) => freqOf(c.r + iv + 36)),
          dur: this.stepDur * 6, cutoff: lerp(900, 2600, I),
        },
      });
    }
    if (I > 0.5 && s === 8 && rng() < 0.35) {
      const deg = c.iv[(rng() * c.iv.length) | 0];
      g.play('mus.lead', {
        time: tt, volume: 0.4 + rng() * 0.3, out: this.delayIn,
        params: { freq: freqOf(c.r + deg + 48), dur: this.stepDur * (3 + (rng() * 4 | 0)) },
      });
    }

    // ---- riser into the top of the 8-bar cycle ----
    if (s === 12 && bar % 8 === 7 && I > 0.4) {
      g.play('mus.noise', { time: tt, volume: 0.4 + I * 0.4, out: this.delayIn });
    }
  }

  dispose() {
    for (const s of this._sources) { try { s.stop(); } catch { /* ignore */ } }
    for (const n of this._nodes) { try { n.disconnect(); } catch { /* ignore */ } }
    this._nodes.length = 0;
    this._sources.length = 0;
    this.started = false;
  }
}
