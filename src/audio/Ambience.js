/**
 * The city bed: eight continuous layers plus a stochastic event scheduler.
 *
 * Nothing here loops in the musical sense. Continuous layers are long noise
 * buffers driven by a handful of mutually irrational LFOs (0.037 / 0.061 /
 * 0.089 Hz and friends), so the combined amplitude/spectral contour has a
 * period measured in hours. On top of that, one-shots — sirens, drips, distant
 * impacts, snatches of speech, failing neon — are scheduled with random gaps,
 * which is what actually keeps the bed from ever repeating.
 *
 * Every parameter change is written at an explicit absolute time so the whole
 * system also renders correctly inside an OfflineAudioContext.
 */
import { makeRng } from '../engine/Assets.js';
import { clamp, lerp } from './Dsp.js';

export class Ambience {
  /** @param {import('./Graph.js').AudioGraph} graph */
  constructor(graph, { seed = 91117 } = {}) {
    this.g = graph;
    this.rng = makeRng(seed);
    this.started = false;
    this._nodes = [];
    this._sources = [];
    this._next = Object.create(null);
    this._emitters = [];
    this._emitterAnchor = { x: 1e9, y: 0, z: 1e9 };
    this.enabled = true;
    this.eventScale = 1;
  }

  /* ---- small persistent-node helpers (never called per frame) ---- */

  _track(n) { this._nodes.push(n); return n; }

  _loop(kind, t, rate = 1) {
    const ac = this.g.ac;
    const s = ac.createBufferSource();
    s.buffer = this.g.buffer(kind);
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(t, this.rng() * (s.buffer.duration - 0.1));
    this._sources.push(s);
    return this._track(s);
  }

  _gain(v = 1) { const n = this.g.ac.createGain(); n.gain.value = v; return this._track(n); }

  _filter(type, f, q = 1) {
    const n = this.g.ac.createBiquadFilter();
    n.type = type; n.frequency.value = f; n.Q.value = q;
    return this._track(n);
  }

  _pan(v) { const n = this.g.ac.createStereoPanner(); n.pan.value = v; return this._track(n); }

  /** LFO -> depth -> param. The engine of every slow movement in the bed. */
  _lfo(t, rate, depth, param, { type = 'sine', phase = 0 } = {}) {
    const ac = this.g.ac;
    const o = ac.createOscillator();
    o.type = type;
    o.frequency.value = rate;
    const d = ac.createGain();
    d.gain.value = depth;
    o.connect(d); d.connect(param);
    // Oscillators all start at phase 0; a small per-LFO start offset decorrelates
    // them so layers don't breathe in lockstep on the first pass.
    o.start(t + phase);
    this._sources.push(o);
    this._track(o); this._track(d);
    return { osc: o, depth: d };
  }

  _chain(...n) {
    const l = n.filter(Boolean);
    for (let i = 0; i < l.length - 1; i++) l[i].connect(l[i + 1]);
    return l[l.length - 1];
  }

  /** A long-lived positional source (neon hum, rooftop AC unit). */
  _emitter(t, x, y, z) {
    const ac = this.g.ac;
    const p = ac.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 3.5;
    p.maxDistance = 90;
    p.rolloffFactor = 1.4;
    p.positionX.setValueAtTime(x, t);
    p.positionY.setValueAtTime(y, t);
    p.positionZ.setValueAtTime(z, t);
    this._track(p);
    const e = { pan: p, offset: { x: x, y: y, z: z } };
    this._emitters.push(e);
    return e;
  }

  /* ---------------------------------------------------------------- */

  start(t0 = this.g.now()) {
    if (this.started) return;
    this.started = true;
    const g = this.g;
    const bus = g.buses.ambience.input;
    const rng = this.rng;
    const t = t0 + 0.02;

    // ---- 1. distant traffic: brown rumble + wet tyre hiss ----
    {
      const out = this._gain(0.0001);
      out.connect(bus);
      this.trafficGain = out;
      for (const [side, rate] of [[-0.75, 0.87], [0.75, 1.09]]) {
        const s = this._loop('brown', t, rate);
        const lp = this._filter('lowpass', 165, 1.6);
        const hp = this._filter('highpass', 26, 0.7);
        const gg = this._gain(0.9);
        this._chain(s, hp, lp, gg, this._pan(side)).connect(out);
        this._lfo(t, 0.037 + rng() * 0.02, 55, lp.frequency, { phase: rng() * 2 });
        this._lfo(t, 0.061 + rng() * 0.03, 0.35, gg.gain, { phase: rng() * 3 });
      }
      // tyre spray band — the sound of a wet arterial two blocks away
      const s = this._loop('white', t, 0.95);
      const bp = this._filter('bandpass', 620, 0.75);
      const gg = this._gain(0.16);
      this.trafficHiss = gg;
      this._chain(s, bp, gg).connect(out);
      this._lfo(t, 0.089, 180, bp.frequency, { phase: rng() });
      this._lfo(t, 0.113, 0.06, gg.gain, { phase: rng() * 4 });
    }

    // ---- 2. rain: roar + hiss + patter, all gust-modulated ----
    {
      const out = this._gain(0.0001);
      out.connect(bus);
      this.rainGain = out;
      const gust = this._gain(1);
      gust.connect(out);
      this.rainGust = gust;
      // two slow gusts at incommensurate rates
      this._lfo(t, 0.047, 0.22, gust.gain, { phase: rng() * 5 });
      this._lfo(t, 0.0193, 0.16, gust.gain, { phase: rng() * 7 });

      const roarS = this._loop('white', t, 0.8);
      const roarF = this._filter('bandpass', 640, 0.6);
      const roarG = this._gain(0.5);
      this.rainRoar = roarF; this.rainRoarGain = roarG;
      this._chain(roarS, roarF, roarG).connect(gust);
      this._lfo(t, 0.071, 140, roarF.frequency, { phase: rng() * 2 });

      const hissS = this._loop('white', t, 1.13);
      const hissF = this._filter('highpass', 2600, 0.7);
      const hissT = this._filter('peaking', 6200, 1.2, 4);
      const hissG = this._gain(0.32);
      this.rainHiss = hissF; this.rainHissGain = hissG;
      this._chain(hissS, hissF, hissT, hissG).connect(gust);
      this._lfo(t, 0.0311, 900, hissF.frequency, { phase: rng() * 6 });
      this._lfo(t, 0.1499, 0.07, hissG.gain, { phase: rng() * 3 });

      // velvet noise = discrete droplets striking hard surfaces
      const patS = this._loop('velvet', t, 1.0);
      const patF = this._filter('bandpass', 2900, 1.1);
      const patG = this._gain(0.4);
      this.rainPatterRate = patS; this.rainPatterGain = patG;
      this._chain(patS, patF, patG).connect(gust);
      this._lfo(t, 0.0587, 700, patF.frequency, { phase: rng() * 4 });
    }

    // ---- 3. wind: wandering band + an occasional edge whistle ----
    {
      const out = this._gain(0.0001);
      out.connect(bus);
      this.windGain = out;
      const s = this._loop('pink', t, 0.7);
      const bp = this._filter('bandpass', 480, 1.6);
      const gg = this._gain(0.9);
      this.windBand = bp;
      this._chain(s, bp, gg, this._pan(-0.25)).connect(out);
      this._lfo(t, 0.0271, 260, bp.frequency, { phase: rng() * 3 });
      this._lfo(t, 0.0433, 0.45, gg.gain, { phase: rng() * 5 });

      const s2 = this._loop('white', t, 1.0);
      const wh = this._filter('bandpass', 1500, 9);
      const wg = this._gain(0.0);
      this.windWhistle = wg;
      this._chain(s2, wh, wg, this._pan(0.35)).connect(out);
      this._lfo(t, 0.0179, 620, wh.frequency, { phase: rng() * 2 });
      this._lfo(t, 0.0367, 0.05, wg.gain, { phase: rng() * 6 });
    }

    // ---- 4. crowd murmur: a formant bed under scheduled voice fragments ----
    {
      const out = this._gain(0.0001);
      out.connect(bus);
      this.crowdGain = out;
      const s = this._loop('pink', t, 0.85);
      const sum = this._gain(0.5);
      for (const [f, q, gv, rate] of [[480, 5, 1.0, 0.0231], [1180, 7, 0.7, 0.0313], [2450, 9, 0.4, 0.0417]]) {
        const bp = this._filter('bandpass', f, q);
        const bg = this._gain(gv);
        s.connect(bp); bp.connect(bg); bg.connect(sum);
        this._lfo(t, rate, f * 0.22, bp.frequency, { phase: rng() * 4 });
      }
      const lp = this._filter('lowpass', 3200, 0.7);
      // Modulation rides its own unity gain so the level control stays clean.
      const mod = this._gain(1);
      this._chain(sum, lp, mod).connect(out);
      this._lfo(t, 0.0139, 0.35, mod.gain, { phase: rng() * 8 });
    }

    // ---- 5. mains hum from the neon, both as a bed and a positional source ----
    {
      const out = this._gain(0.0001);
      out.connect(bus);
      this.humGain = out;
      const sum = this._gain(1);
      for (const [f, gv] of [[60, 0.5], [120, 0.35], [180, 0.14], [360, 0.05]]) {
        const o = this.g.ac.createOscillator();
        o.type = f === 60 ? 'sine' : 'triangle';
        o.frequency.value = f;
        const gg = this._gain(gv);
        o.connect(gg); gg.connect(sum);
        o.start(t);
        this._sources.push(o); this._track(o);
      }
      const hp = this._filter('highpass', 45, 0.7);
      const lp = this._filter('lowpass', 900, 0.9);
      const mod = this._gain(1);
      this._chain(sum, hp, lp, mod).connect(out);
      this._lfo(t, 0.0233, 0.3, mod.gain, { phase: rng() });

      // The tube nearest the player: mains buzz plus a flickering ballast hiss.
      const e = this._emitter(t, 6, 4.2, -5);
      e.offset = { x: 6, y: 4.2, z: -5 };
      const es = this._loop('white', t, 1.0);
      const ebp = this._filter('bandpass', 2200, 6);
      const eg = this._gain(0.09);
      const emod = this._gain(1);
      const eo = this.g.ac.createOscillator();
      eo.type = 'triangle'; eo.frequency.value = 120;
      const eog = this._gain(0.22);
      eo.connect(eog); eog.connect(e.pan);
      eo.start(t); this._sources.push(eo); this._track(eo);
      this._chain(es, ebp, eg, emod).connect(e.pan);
      const neonOut = this._gain(0.0001);
      e.pan.connect(neonOut); neonOut.connect(bus);
      this.neonGain = neonOut;
      this._lfo(t, 0.31, 0.4, emod.gain, { phase: rng() * 3 });
      this.neonEmitter = e;
    }

    // ---- 6. rooftop air-conditioning ----
    {
      const e = this._emitter(t, -9, 6.5, 7);
      e.offset = { x: -9, y: 6.5, z: 7 };
      const s = this._loop('brown', t, 1.2);
      const lp = this._filter('lowpass', 300, 3.2);
      const gg = this._gain(0.55);
      this._chain(s, lp, gg).connect(e.pan);
      const o = this.g.ac.createOscillator();
      o.type = 'sine'; o.frequency.value = 47;
      const og = this._gain(0.16);
      const fm = this.g.ac.createOscillator();
      fm.type = 'sine'; fm.frequency.value = 0.9;
      const fmg = this._gain(1.6);
      fm.connect(fmg); fmg.connect(o.frequency);
      o.connect(og); og.connect(e.pan);
      o.start(t); fm.start(t);
      this._sources.push(o, fm); this._track(o); this._track(fm); this._track(fmg);
      const outG = this._gain(0.0001);
      e.pan.connect(outG); outG.connect(bus);
      this.acGain = outG;
      this._lfo(t, 0.0847, 40, lp.frequency, { phase: rng() * 2 });
      this.acEmitter = e;
    }

    // ---- stochastic event clocks ----
    this._next.siren = t + 8 + rng() * 25;
    this._next.impact = t + 12 + rng() * 30;
    this._next.drip = t + 0.5 + rng() * 2;
    this._next.voice = t + 2 + rng() * 5;
    this._next.buzz = t + 4 + rng() * 10;
    this._next.car = t + 5 + rng() * 12;
    this._lastAdvance = t;
  }

  /** Random point around the listener, on the ground-ish, at `dist` metres. */
  _around(dist, y = 0.4, spread = 0) {
    const a = this.rng() * Math.PI * 2;
    const d = dist * (0.7 + this.rng() * 0.6);
    const l = this.g.listenerPos;
    return {
      x: l.x + Math.cos(a) * d,
      y: l.y + y + (spread ? (this.rng() - 0.5) * spread : 0),
      z: l.z + Math.sin(a) * d,
    };
  }

  _clock(key, now, lookahead, min, max, fn) {
    let next = this._next[key];
    if (next === undefined) return;
    const gap = () => (min + this.rng() * (max - min)) / Math.max(0.05, this.eventScale);
    // After a long stall (tab hidden, engine paused) resync rather than
    // firing a backlog of events all at once.
    if (next < now - 4) next = now + this.rng() * gap();
    let guard = 0;
    while (next < now + lookahead && guard++ < 6) {
      if (next >= now - 0.25) fn(next);
      next += gap();
    }
    this._next[key] = next;
  }

  /**
   * @param {number} now absolute context time
   * @param {number} lookahead seconds of events to schedule ahead
   * @param {{rain:number, wind:number, fog:number, indoor:number, density:number}} s
   */
  advance(now, lookahead, s) {
    if (!this.started || !this.enabled) return;
    const rain = clamp(s.rain ?? 0, 0, 1);
    const wind = clamp(s.wind ?? 0, 0, 1);
    const indoor = clamp(s.indoor ?? 0, 0, 1);
    const density = clamp(s.density ?? 1, 0, 2);
    const tau = 0.9;
    const set = (param, v) => param.setTargetAtTime(Math.max(0.0001, v), now, tau);

    // Indoors everything outside gets muffled and quieter.
    const out = lerp(1, 0.32, indoor);

    set(this.trafficGain.gain, (0.30 + rain * 0.10) * density * out);
    set(this.trafficHiss.gain, (0.06 + rain * 0.16) * out);

    set(this.rainGain.gain, rain * 0.62 * lerp(1, 0.45, indoor));
    set(this.rainRoarGain.gain, 0.28 + rain * 0.34);
    set(this.rainHissGain.gain, 0.10 + rain * 0.30);
    this.rainRoar.frequency.setTargetAtTime(lerp(880, 470, rain), now, tau);
    this.rainHiss.frequency.setTargetAtTime(lerp(3400, 1900, rain), now, tau);
    this.rainPatterGain.gain.setTargetAtTime(0.08 + rain * 0.42, now, tau);
    this.rainPatterRate.playbackRate.setTargetAtTime(0.75 + rain * 0.7, now, tau);

    set(this.windGain.gain, (0.06 + wind * 0.42) * out);
    this.windBand.frequency.setTargetAtTime(lerp(360, 760, wind), now, tau);
    set(this.windWhistle.gain, Math.max(0.0001, (wind - 0.35) * 0.16) * out);

    set(this.crowdGain.gain, 0.13 * density * lerp(1, 0.5, rain) * out);
    set(this.humGain.gain, 0.055 * lerp(1, 0.6, indoor));
    set(this.neonGain.gain, 0.5 * lerp(1, 0.35, indoor));
    set(this.acGain.gain, 0.5 * lerp(1, 1.5, indoor));

    // --- scheduled one-shots ---
    const g = this.g;
    this._clock('drip', now, lookahead, 0.35 / (0.15 + rain), 3.5 / (0.15 + rain), (t) => {
      if (rain < 0.05) return;
      g.play('amb.drip', { time: t, position: this._around(4, 1.5, 3), volume: 0.4 + this.rng() * 0.6 });
    });
    this._clock('voice', now, lookahead, 1.6, 7, (t) => {
      g.play('amb.voice', {
        time: t, position: this._around(11, 0.4, 1.2),
        volume: (0.25 + this.rng() * 0.5) * density, pitch: 0.9 + this.rng() * 0.25,
      });
    });
    this._clock('buzz', now, lookahead, 4, 16, (t) => {
      const p = this.neonEmitter
        ? { x: g.listenerPos.x + this.neonEmitter.offset.x, y: g.listenerPos.y + this.neonEmitter.offset.y, z: g.listenerPos.z + this.neonEmitter.offset.z }
        : this._around(7, 4);
      g.play('amb.neonbuzz', { time: t, position: p, volume: 0.4 + this.rng() * 0.5 });
    });
    this._clock('car', now, lookahead, 6, 22, (t) => {
      g.play('amb.carpass', {
        time: t, position: this._around(26, 0.5), volume: 0.35 + this.rng() * 0.5,
        params: { wet: rain },
      });
    });
    this._clock('siren', now, lookahead, 28, 85, (t) => {
      g.play('amb.siren', { time: t, position: this._around(95, 14), volume: 0.5 + this.rng() * 0.5 });
    });
    this._clock('impact', now, lookahead, 22, 70, (t) => {
      g.play('amb.rumbleimpact', { time: t, position: this._around(85, 6), volume: 0.4 + this.rng() * 0.6 });
    });

    this._lastAdvance = now;
  }

  /** Keeps positional beds near the listener without teleport clicks. */
  reposition(now, listener) {
    const dx = listener.x - this._emitterAnchor.x;
    const dz = listener.z - this._emitterAnchor.z;
    if (dx * dx + dz * dz < 144) return;
    this._emitterAnchor = { x: listener.x, y: listener.y, z: listener.z };
    for (const e of this._emitters) {
      e.pan.positionX.setTargetAtTime(listener.x + e.offset.x, now, 0.8);
      e.pan.positionY.setTargetAtTime(Math.max(1.5, listener.y + e.offset.y), now, 0.8);
      e.pan.positionZ.setTargetAtTime(listener.z + e.offset.z, now, 0.8);
    }
  }

  dispose() {
    for (const s of this._sources) { try { s.stop(); } catch { /* ignore */ } }
    for (const n of this._nodes) { try { n.disconnect(); } catch { /* ignore */ } }
    this._nodes.length = 0;
    this._sources.length = 0;
    this._emitters.length = 0;
    this.started = false;
  }
}
