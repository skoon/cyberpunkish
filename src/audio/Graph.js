/**
 * The mixer: master bus + limiter, five sub-buses, a crossfading convolution
 * reverb, and a pooled voice allocator.
 *
 * Everything is scheduled against *explicit absolute times* rather than
 * `currentTime`, which is what lets the same code render into an
 * OfflineAudioContext for automated verification.
 */
import { makeRng } from '../engine/Assets.js';
import { clamp, lerp } from './Dsp.js';

export const BUSES = ['ambience', 'sfx', 'ui', 'music', 'voice'];

const MAX_3D = 36;
const MAX_2D = 44;
const SCHEDULE_LEAD = 0.006;
const NATIVE_WAVES = ['sine', 'square', 'sawtooth', 'triangle'];

let _voiceSeq = 1;

export class AudioGraph {
  /**
   * @param {BaseAudioContext} ac
   * @param {import('./Dsp.js').DspCache} dsp
   * @param {{ seed?: number, offline?: boolean }} [opts]
   */
  constructor(ac, dsp, { seed = 20771, offline = false } = {}) {
    this.ac = ac;
    this.dsp = dsp;
    this.offline = offline;
    this.rng = makeRng(seed);
    this.sampleRate = ac.sampleRate;

    /** Optional callback (position) -> 0..1 occlusion, installed by the System. */
    this.occlusionProbe = null;
    /** Listener position, kept in sync so we can distance-cull cheaply. */
    this.listenerPos = { x: 0, y: 1.7, z: 0 };
    this.maxAudibleDistance = 140;

    this.bank = Object.create(null);
    this._buffers = new Map();
    this._waves = new Map();
    this._voices3d = [];
    this._voices2d = [];
    this._live = new Set();
    this._cur = null; // voice currently being built (helpers auto-register)
    this.stats = { played: 0, stolen: 0, culled: 0 };

    this._buildMixer();
  }

  /* ---------------------------------------------------------------- */
  /* Mixer                                                             */
  /* ---------------------------------------------------------------- */

  _buildMixer() {
    const ac = this.ac;

    this.masterOut = ac.createGain();
    this.masterOut.gain.value = 0.9;

    // Two stages: a gentle glue compressor, then a fast brickwall-ish limiter.
    // A single compressor either pumps or lets transients through; two doesn't.
    this.glue = ac.createDynamicsCompressor();
    this.glue.threshold.value = -20;
    this.glue.knee.value = 22;
    this.glue.ratio.value = 3;
    this.glue.attack.value = 0.012;
    this.glue.release.value = 0.28;

    this.limiter = ac.createDynamicsCompressor();
    this.limiter.threshold.value = -2.5;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.0016;
    this.limiter.release.value = 0.09;

    this.masterIn = ac.createGain();
    this.masterIn.gain.value = 1;

    this.masterIn.connect(this.glue);
    this.glue.connect(this.limiter);
    this.limiter.connect(this.masterOut);
    this.masterOut.connect(ac.destination);

    // --- sub-buses: user volume * duck, independent per bus ---
    /** @type {Record<string, {input:GainNode, vol:GainNode, duck:GainNode}>} */
    this.buses = {};
    for (const name of BUSES) {
      const input = ac.createGain();
      const vol = ac.createGain();
      const duck = ac.createGain();
      input.connect(vol); vol.connect(duck); duck.connect(this.masterIn);
      this.buses[name] = { input, vol, duck };
    }
    this.buses.ambience.vol.gain.value = 0.85;
    this.buses.sfx.vol.gain.value = 0.95;
    this.buses.ui.vol.gain.value = 0.6;
    this.buses.music.vol.gain.value = 0.55;
    this.buses.voice.vol.gain.value = 1.0;

    // --- reverb: two convolvers so a space change can crossfade ---
    this.reverbIn = ac.createGain();
    this.reverbIn.gain.value = 1;
    // Sending full-band into a convolver muddies the low end and wastes the
    // tail on rumble nobody localises. Band-limit the send.
    this.reverbHp = ac.createBiquadFilter();
    this.reverbHp.type = 'highpass';
    this.reverbHp.frequency.value = 180;
    this.reverbLp = ac.createBiquadFilter();
    this.reverbLp.type = 'lowpass';
    this.reverbLp.frequency.value = 9000;
    this.reverbIn.connect(this.reverbHp);
    this.reverbHp.connect(this.reverbLp);

    this.reverbReturn = ac.createGain();
    this.reverbReturn.gain.value = 1;
    this.reverbDuck = ac.createGain();
    this.reverbDuck.gain.value = 1;
    this.reverbReturn.connect(this.reverbDuck);
    this.reverbDuck.connect(this.masterIn);

    this._convs = [0, 1].map(() => {
      const c = ac.createConvolver();
      c.normalize = false;
      const g = ac.createGain();
      g.gain.value = 0;
      this.reverbLp.connect(c);
      c.connect(g);
      g.connect(this.reverbReturn);
      return { conv: c, gain: g, space: null };
    });
    this._convActive = 0;
    this.space = null;
    this.setReverbSpace('street', 0);

    // Analyser tap for meters and for the verification harness.
    this.analyser = null;
  }

  ensureAnalyser() {
    if (!this.analyser) {
      this.analyser = this.ac.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.4;
      this.masterOut.connect(this.analyser);
      this._analyserBuf = new Float32Array(this.analyser.fftSize);
    }
    return this.analyser;
  }

  /** @returns {{peak:number, rms:number}} live master level, 0..1 linear. */
  levels() {
    if (!this.analyser) return { peak: 0, rms: 0 };
    this.analyser.getFloatTimeDomainData(this._analyserBuf);
    let peak = 0, sum = 0;
    for (let i = 0; i < this._analyserBuf.length; i++) {
      const v = this._analyserBuf[i];
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
      sum += v * v;
    }
    return { peak, rms: Math.sqrt(sum / this._analyserBuf.length) };
  }

  /** Crossfade to a different procedural impulse response. */
  setReverbSpace(name, fade = 1.4, when = null) {
    if (this.space === name) return;
    const ir = this.dsp.ir(name, this.sampleRate);
    const t = when ?? this.ac.currentTime;
    const next = this._convs[this._convActive ^ 1];
    const prev = this._convs[this._convActive];

    const buf = this.ac.createBuffer(2, ir.left.length, this.sampleRate);
    buf.copyToChannel(ir.left, 0);
    buf.copyToChannel(ir.right, 1);
    next.conv.buffer = buf;
    next.space = name;

    const target = 1;
    if (fade <= 0) {
      next.gain.gain.setValueAtTime(target, t);
      prev.gain.gain.setValueAtTime(0, t);
    } else {
      next.gain.gain.cancelScheduledValues(t);
      next.gain.gain.setValueAtTime(next.gain.gain.value, t);
      next.gain.gain.linearRampToValueAtTime(target, t + fade);
      prev.gain.gain.cancelScheduledValues(t);
      prev.gain.gain.setValueAtTime(prev.gain.gain.value, t);
      prev.gain.gain.linearRampToValueAtTime(0, t + fade);
    }
    this._convActive ^= 1;
    this.space = name;
  }

  setBusVolume(bus, v, ramp = 0.05) {
    const t = this.ac.currentTime;
    const g = bus === 'master' ? this.masterOut.gain : this.buses[bus]?.vol.gain;
    if (!g) return false;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(clamp(v, 0, 4), t, Math.max(0.001, ramp));
    return true;
  }

  getBusVolume(bus) {
    if (bus === 'master') return this.masterOut.gain.value;
    return this.buses[bus]?.vol.gain.value ?? 0;
  }

  /** Ducks a bus toward `v` (1 = no duck). Used for menus and pause. */
  duck(bus, v, tau = 0.12) {
    const t = this.ac.currentTime;
    const node = bus === 'reverb' ? this.reverbDuck : this.buses[bus]?.duck;
    if (!node) return;
    node.gain.setTargetAtTime(clamp(v, 0, 1), t, tau);
  }

  /* ---------------------------------------------------------------- */
  /* Node helpers — every helper registers with the voice being built   */
  /* so release() can disconnect the whole graph deterministically.     */
  /* ---------------------------------------------------------------- */

  _reg(node) {
    if (this._cur) this._cur.nodes.push(node);
    return node;
  }

  buffer(kind) {
    let b = this._buffers.get(kind);
    if (!b) {
      const data = this.dsp.noise(kind, this.sampleRate);
      b = this.ac.createBuffer(1, data.length, this.sampleRate);
      b.copyToChannel(data, 0);
      this._buffers.set(kind, b);
    }
    return b;
  }

  /** A band-limited sawtooth; softer than the built-in and far less aliased. */
  wave(name) {
    let w = this._waves.get(name);
    if (w) return w;
    const n = 40;
    const real = new Float32Array(n);
    const imag = new Float32Array(n);
    for (let h = 1; h < n; h++) {
      const roll = Math.exp(-h / 16);
      if (name === 'softsaw') imag[h] = (1 / h) * roll;
      else if (name === 'hollow') imag[h] = h % 2 === 1 ? (1 / h) * roll : 0;
      else if (name === 'bell') imag[h] = h <= 7 ? [0, 1, 0.42, 0.28, 0.14, 0.09, 0.05, 0.03][h] : 0;
      else imag[h] = (1 / (h * h)) * roll;
    }
    w = this.ac.createPeriodicWave(real, imag, { disableNormalization: false });
    this._waves.set(name, w);
    return w;
  }

  /** Noise source, started at `t` for `dur` seconds. */
  src(kind, t, dur, rate = 1, offset = -1) {
    const s = this.ac.createBufferSource();
    s.buffer = this.buffer(kind);
    s.playbackRate.value = rate;
    s.loop = true;
    const off = offset >= 0 ? offset : this.rng() * (s.buffer.duration - 0.2);
    s.start(t, off, dur + 0.02);
    if (this._cur) { this._cur.nodes.push(s); this._cur.sources.push(s); }
    return s;
  }

  osc(type, t, dur, freq) {
    const o = this.ac.createOscillator();
    if (NATIVE_WAVES.includes(type)) {
      o.type = type;
    } else {
      o.setPeriodicWave(this.wave(type));
    }
    o.frequency.value = freq;
    o.start(t);
    o.stop(t + dur + 0.02);
    if (this._cur) { this._cur.nodes.push(o); this._cur.sources.push(o); }
    return o;
  }

  gain(v = 1) {
    const g = this.ac.createGain();
    g.gain.value = v;
    return this._reg(g);
  }

  filter(type, freq, Q = 1, gainDb = 0) {
    const f = this.ac.createBiquadFilter();
    f.type = type;
    f.frequency.value = clamp(freq, 10, this.sampleRate * 0.49);
    f.Q.value = Q;
    f.gain.value = gainDb;
    return this._reg(f);
  }

  shaper(amount = 12) {
    const s = this.ac.createWaveShaper();
    const n = 1024;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
    }
    s.curve = curve;
    s.oversample = '2x';
    return this._reg(s);
  }

  delay(time, max = 1.5) {
    const d = this.ac.createDelay(max);
    d.delayTime.value = time;
    return this._reg(d);
  }

  /** Connects a chain of nodes in order and returns the last one. */
  chain(...nodes) {
    const list = nodes.filter(Boolean);
    for (let i = 0; i < list.length - 1; i++) list[i].connect(list[i + 1]);
    return list[list.length - 1];
  }

  /**
   * Linear attack, exponential decay. Returns the total length so recipes can
   * report an accurate duration to the voice pool.
   */
  ad(param, t, peak, attack, decay, floor = 0.0006) {
    const p = Math.max(1e-5, peak);
    param.cancelScheduledValues(t);
    param.setValueAtTime(0, t);
    if (attack > 0.0002) param.linearRampToValueAtTime(p, t + attack);
    else param.setValueAtTime(p, t);
    param.exponentialRampToValueAtTime(Math.max(1e-5, p * floor), t + attack + decay);
    param.setValueAtTime(0, t + attack + decay + 0.002);
    return attack + decay + 0.004;
  }

  /** Attack / hold / release with a linear tail — better for sustained bursts. */
  ahr(param, t, peak, attack, hold, release) {
    const p = Math.max(1e-5, peak);
    param.cancelScheduledValues(t);
    param.setValueAtTime(0, t);
    param.linearRampToValueAtTime(p, t + attack);
    param.setValueAtTime(p, t + attack + hold);
    param.linearRampToValueAtTime(0, t + attack + hold + release);
    return attack + hold + release + 0.002;
  }

  /** Exponential parameter sweep with a guard against illegal zero targets. */
  sweep(param, t, from, to, time) {
    param.cancelScheduledValues(t);
    param.setValueAtTime(Math.max(1e-3, from), t);
    param.exponentialRampToValueAtTime(Math.max(1e-3, to), t + Math.max(0.002, time));
  }

  /* ---------------------------------------------------------------- */
  /* Voice pool                                                        */
  /* ---------------------------------------------------------------- */

  _makeVoice(spatial) {
    const ac = this.ac;
    const v = {
      id: _voiceSeq++,
      spatial,
      busy: false,
      priority: 0,
      startTime: 0,
      endTime: 0,
      nodes: [],
      sources: [],
      bus: null,
      input: ac.createGain(),
      occl: ac.createBiquadFilter(),
      dry: ac.createGain(),
      send: ac.createGain(),
      pan: null,
    };
    v.occl.type = 'lowpass';
    v.occl.frequency.value = 20000;
    v.occl.Q.value = 0.4;
    if (spatial) {
      const p = ac.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'inverse';
      p.refDistance = 2.2;
      p.maxDistance = 260;
      p.rolloffFactor = 1.05;
      v.pan = p;
      v.input.connect(v.occl);
      v.occl.connect(p);
      p.connect(v.dry);
      p.connect(v.send);
    } else {
      const p = ac.createStereoPanner();
      v.pan = p;
      v.input.connect(v.occl);
      v.occl.connect(p);
      p.connect(v.dry);
      p.connect(v.send);
    }
    return v;
  }

  /**
   * A free voice is left *disconnected from its bus* so the browser prunes the
   * whole chain from the render graph — an idle HRTF panner is not free.
   */
  _acquire(spatial, priority, bus, out = null) {
    const pool = spatial ? this._voices3d : this._voices2d;
    const cap = spatial ? MAX_3D : MAX_2D;
    let v = null;
    for (const c of pool) if (!c.busy) { v = c; break; }
    if (!v && pool.length < cap) { v = this._makeVoice(spatial); pool.push(v); }
    if (!v) {
      // Steal: lowest priority, then oldest.
      let worst = null;
      for (const c of pool) {
        if (!worst || c.priority < worst.priority
          || (c.priority === worst.priority && c.startTime < worst.startTime)) worst = c;
      }
      if (!worst || worst.priority > priority) { this.stats.culled++; return null; }
      this._release(worst, true);
      this.stats.stolen++;
      v = worst;
    }
    v.busy = true;
    v.priority = priority;
    v.nodes.length = 0;
    v.sources.length = 0;
    v.bus = bus;
    v.input.gain.cancelScheduledValues(0);
    v.input.gain.value = 1;
    v.occl.frequency.cancelScheduledValues(0);
    v.occl.frequency.value = 20000;
    v.dry.gain.cancelScheduledValues(0);
    v.dry.gain.value = 1;
    v.send.gain.cancelScheduledValues(0);
    v.send.gain.value = 0;
    v.dry.connect(out ?? this.buses[bus].input);
    v.send.connect(this.reverbIn);
    this._live.add(v);
    return v;
  }

  _release(v, immediate = false) {
    if (!v.busy) return;
    v.busy = false;
    this._live.delete(v);
    for (const s of v.sources) {
      try { s.onended = null; s.stop(); } catch { /* already stopped */ }
    }
    for (const n of v.nodes) {
      try { n.disconnect(); } catch { /* ignore */ }
    }
    v.nodes.length = 0;
    v.sources.length = 0;
    try { v.dry.disconnect(); } catch { /* ignore */ }
    try { v.send.disconnect(); } catch { /* ignore */ }
    if (immediate) {
      v.input.gain.cancelScheduledValues(0);
      v.input.gain.value = 0;
    }
  }

  /** Reclaims finished voices. Called once a frame, never allocates. */
  reap(now = this.ac.currentTime) {
    if (this._live.size === 0) return;
    // Deleting the current element while iterating a Set is well defined, so
    // this needs no defensive copy and allocates nothing per frame.
    for (const v of this._live) {
      if (v.endTime !== Infinity && now >= v.endTime) this._release(v);
    }
  }

  activeVoices() { return this._live.size; }

  /* ---------------------------------------------------------------- */
  /* Public play API                                                   */
  /* ---------------------------------------------------------------- */

  now() { return this.ac.currentTime + SCHEDULE_LEAD; }

  has(name) { return !!this.bank[name]; }
  list() { return Object.keys(this.bank).sort(); }

  /**
   * @param {string} name
   * @param {{
   *   position?: {x:number,y:number,z:number}, volume?: number, pitch?: number,
   *   delay?: number, time?: number, bus?: string, send?: number, pan?: number,
   *   occlusion?: number, priority?: number, params?: object
   * }} [opts]
   * @returns {object|null} a voice handle, or null if the sound was culled.
   */
  play(name, opts = {}) {
    const def = this.bank[name];
    if (!def) return null;

    const pos = opts.position ?? null;
    let distance = 0;
    if (pos && def.spatial !== false) {
      const dx = pos.x - this.listenerPos.x;
      const dy = pos.y - this.listenerPos.y;
      const dz = pos.z - this.listenerPos.z;
      distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (distance > (opts.maxDistance ?? this.maxAudibleDistance)) {
        this.stats.culled++;
        return null;
      }
    }

    const spatial = !!pos && def.spatial !== false;
    const bus = opts.bus ?? def.bus ?? 'sfx';
    const priority = opts.priority ?? def.priority ?? 5;
    const v = this._acquire(spatial, priority, this.buses[bus] ? bus : 'sfx', opts.out ?? null);
    if (!v) return null;

    const t = (opts.time ?? this.now()) + (opts.delay ?? 0);
    v.startTime = t;
    v.endTime = Infinity;

    if (spatial) {
      // Distant emitters need a much larger reference distance or the inverse
      // rolloff buries them; a siren four blocks away should still be audible.
      v.pan.refDistance = opts.ref ?? def.ref ?? 2.2;
      v.pan.rolloffFactor = opts.rolloff ?? def.rolloff ?? 1.05;
      if (v.pan.positionX) {
        v.pan.positionX.setValueAtTime(pos.x, t);
        v.pan.positionY.setValueAtTime(pos.y, t);
        v.pan.positionZ.setValueAtTime(pos.z, t);
      } else {
        v.pan.setPosition(pos.x, pos.y, pos.z);
      }
    } else if (v.pan.pan) {
      v.pan.pan.setValueAtTime(clamp(opts.pan ?? 0, -1, 1), t);
    }

    // Occlusion: a wall between listener and source eats highs and level.
    let occl = opts.occlusion;
    if (occl === undefined && spatial && this.occlusionProbe) occl = this.occlusionProbe(pos, distance);
    occl = clamp(occl ?? 0, 0, 1);
    if (occl > 0.001) {
      v.occl.frequency.setValueAtTime(lerp(20000, 520, occl ** 0.7), t);
      v.occl.Q.setValueAtTime(0.5, t);
    }

    const vol = (def.gain ?? 1) * (opts.volume ?? 1) * lerp(1, 0.4, occl);
    v.input.gain.setValueAtTime(vol, t);
    v.dry.gain.setValueAtTime(1, t);
    v.send.gain.setValueAtTime(clamp(opts.send ?? def.send ?? 0.2, 0, 3), t);

    const rng = makeRng((this.rng() * 4294967296) >>> 0);
    const p = {
      t,
      rng,
      pitch: opts.pitch ?? 1,
      volume: opts.volume ?? 1,
      distance,
      occlusion: occl,
      ...(def.params ?? {}),
      ...(opts.params ?? {}),
    };

    this._cur = v;
    let dur = 0.25;
    try {
      dur = def.build(this, v, p) || 0.25;
    } catch (err) {
      this._cur = null;
      this._release(v, true);
      throw err;
    }
    this._cur = null;

    v.endTime = opts.loop || dur === Infinity ? Infinity : t + dur + 0.06;
    this.stats.played++;
    return v;
  }

  /** Fades a handle out and returns its nodes to the pool. */
  stop(handle, fade = 0.04) {
    if (!handle || !handle.busy) return;
    const t = this.ac.currentTime;
    if (fade > 0) {
      handle.input.gain.cancelScheduledValues(t);
      handle.input.gain.setValueAtTime(handle.input.gain.value, t);
      handle.input.gain.linearRampToValueAtTime(0, t + fade);
      handle.endTime = t + fade + 0.01;
    } else {
      this._release(handle, true);
    }
  }

  stopAll() {
    for (const v of [...this._live]) this._release(v, true);
  }

  dispose() {
    this.stopAll();
    for (const pool of [this._voices3d, this._voices2d]) {
      for (const v of pool) {
        for (const n of [v.input, v.occl, v.pan, v.dry, v.send]) {
          try { n.disconnect(); } catch { /* ignore */ }
        }
      }
      pool.length = 0;
    }
    for (const c of this._convs) {
      try { c.conv.disconnect(); c.gain.disconnect(); c.conv.buffer = null; } catch { /* ignore */ }
    }
    for (const b of Object.values(this.buses)) {
      for (const n of [b.input, b.vol, b.duck]) { try { n.disconnect(); } catch { /* ignore */ } }
    }
    for (const n of [this.reverbIn, this.reverbHp, this.reverbLp, this.reverbReturn,
      this.reverbDuck, this.masterIn, this.glue, this.limiter, this.masterOut, this.analyser]) {
      try { n?.disconnect(); } catch { /* ignore */ }
    }
    this._buffers.clear();
    this._waves.clear();
  }
}
