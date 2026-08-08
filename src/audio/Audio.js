import { System } from '../engine/Engine.js';
import { DspCache, REVERB_SPACES, clamp, lerp, hash2 } from './Dsp.js';
import { AudioGraph, BUSES } from './Graph.js';
import { buildBank, gunProfile, impactMaterial, SURFACES } from './Bank.js';
import { Ambience } from './Ambience.js';
import { Music } from './Music.js';
import { analyzeBuffer, stereoWidth, decayTime } from './Analysis.js';

/**
 * ============================================================================
 * NIGHT SECTOR — AUDIO
 * ============================================================================
 *
 * Everything you hear is synthesised at runtime. There are no audio files.
 *
 * ---------------------------------------------------------------------------
 * ctx.audio — public API
 * ---------------------------------------------------------------------------
 *
 *   play(name, opts?) -> handle | null
 *       Fires a one-shot. Returns null if audio is still locked, the name is
 *       unknown, or the sound was culled (too far / no free voice). Never
 *       throws, so callers do not need to guard.
 *       opts:
 *         position   {x,y,z}  world position; omit for a 2D (head-locked) sound
 *         volume     number   linear multiplier, default 1
 *         pitch      number   playback/frequency multiplier, default 1
 *         delay      number   seconds from now
 *         time       number   absolute AudioContext time (overrides delay base)
 *         bus        string   'ambience'|'sfx'|'ui'|'music'|'voice'
 *         send       number   reverb send, 0..3 (defaults per sound)
 *         pan        number   -1..1, 2D sounds only
 *         occlusion  number   0..1, overrides the automatic raycast probe
 *         priority   number   0..10; higher survives voice stealing
 *         params     object   per-sound extras (see the bank)
 *
 *   stop(handle, fade = 0.04)      fade out and recycle a voice
 *   stopAll()
 *   has(name) / list()             bank introspection
 *
 *   setBusVolume(bus, v)           bus is 'master' or any of BUSES
 *   getBusVolume(bus)
 *   mute(on)                       hard mute without losing bus levels
 *
 *   setReverbSpace(name)           'street'|'alley'|'indoor'|'plaza'|'open'
 *                                  pass null / 'auto' to hand control back to
 *                                  the automatic geometry probe
 *   spaces()                       available space names
 *
 *   setMusicIntensity(v)           0..1; 0.1 explore .. 1.0 full combat
 *   musicBump(v)                   transient excitement, decays over ~14 s
 *   setMusicEnabled(on) / setAmbienceEnabled(on)
 *
 *   levels()                       { peak, rms } off the master analyser
 *   stats()                        voices, played/stolen/culled, state, space
 *   unlock()                       manual AudioContext resume (also automatic)
 *
 *   measure(name, opts)            [test] offline-render one sound, return
 *                                  peak/rms/centroid/band split
 *   measureCategory(kind, opts)    [test] same for 'ambience' | 'music'
 *   measureSpace(name)             [test] IR stats: RT60, width, centroid
 *   renderOffline(seconds, fn)     [test] raw AudioBuffer
 *
 * ---------------------------------------------------------------------------
 * Events consumed
 * ---------------------------------------------------------------------------
 *   player:footstep {position, sprinting, crouching}
 *   player:jump, player:land {impact}
 *   weapon:fire {weapon, ammo, position?, tracer?}
 *   weapon:reload {weapon?}, weapon:switch {weapon}, weapon:empty
 *   weapon:hit {point, normal, material}
 *   weapon:tracer {to}
 *   ui:hover|select|confirm|back|open|close|error|notify|tick|scan|quickhack|alert
 *   menu:open, menu:close, hud:notify, hud:alert
 *   rpg:combat {active}, rpg:alert, rpg:levelup, rpg:damage, rpg:loot,
 *   rpg:quest, rpg:scan, rpg:quickhack
 *   audio:play {name, ...opts}     generic escape hatch for any system
 *
 * Events emitted
 *   audio:ready {sampleRate}       AudioContext unlocked and running
 *   audio:space {name}             reverb space changed
 *
 * ---------------------------------------------------------------------------
 * Autoplay policy
 * ---------------------------------------------------------------------------
 * The AudioContext is not constructed until the first trusted gesture
 * (pointerdown / mousedown / keydown / touchstart). Before that every API call
 * is a safe no-op — no context, no warning, no throw. All the expensive DSP
 * (noise beds, five impulse responses) is generated once on unlock, ~35 ms.
 * ============================================================================
 */

const UI_EVENT_MAP = {
  'ui:hover': 'ui.hover',
  'ui:select': 'ui.select',
  'ui:confirm': 'ui.confirm',
  'ui:back': 'ui.back',
  'ui:open': 'ui.open',
  'ui:close': 'ui.close',
  'ui:error': 'ui.error',
  'ui:notify': 'ui.notify',
  'ui:tick': 'ui.tick',
  'ui:scan': 'ui.scan',
  'ui:quickhack': 'ui.quickhack',
  'ui:alert': 'ui.alert',
  'menu:open': 'ui.open',
  'menu:close': 'ui.close',
  'hud:notify': 'ui.notify',
  'hud:alert': 'ui.alert',
  'rpg:levelup': 'ui.levelup',
  'rpg:quest': 'ui.notify',
  'rpg:loot': 'ui.select',
  'rpg:scan': 'ui.scan',
  'rpg:quickhack': 'ui.quickhack',
  'scanner:on': 'ui.scan',
};

const GESTURES = ['pointerdown', 'mousedown', 'keydown', 'touchstart'];
const PROBE_DIRS = 12;

/** Rotate (x,y,z) by a THREE-shaped quaternion without importing three. */
function rotQ(q, x, y, z, out) {
  const tx = 2 * (q.y * z - q.z * y);
  const ty = 2 * (q.z * x - q.x * z);
  const tz = 2 * (q.x * y - q.y * x);
  out.x = x + q.w * tx + (q.y * tz - q.z * ty);
  out.y = y + q.w * ty + (q.z * tx - q.x * tz);
  out.z = z + q.w * tz + (q.x * ty - q.y * tx);
  return out;
}

export class Audio extends System {
  static id = 'audio';
  order = 95;

  constructor({ seed = 20771 } = {}) {
    super();
    this.seed = seed;
    this.dsp = new DspCache(seed);
    this.bank = buildBank();

    /** @type {AudioContext|null} */
    this.ac = null;
    /** @type {AudioGraph|null} */
    this.graph = null;
    /** @type {Ambience|null} */
    this.ambience = null;
    /** @type {Music|null} */
    this.music = null;

    this.unlocked = false;
    this.muted = false;
    this._offs = [];
    this._gestureHandler = null;

    this._listenerPos = { x: 0, y: 1.7, z: 0 };
    this._fwd = { x: 0, y: 0, z: -1 };
    this._up = { x: 0, y: 1, z: 0 };

    this._spaceOverride = null;
    this._spaceProbeAt = 0;
    this._spaceCandidate = 'street';
    this._spaceStreak = 0;
    this._raysThisFrame = 0;

    this._ambAccum = 0;
    this._breathNext = 0;
    this._breathIn = true;
    this._exertion = 0;
    this._duckState = 1;

    this._combat = 0;
    this._indoor = 0;
  }

  /* ================================================================ */
  /* Lifecycle                                                         */
  /* ================================================================ */

  async init(ctx) {
    this.ctx = ctx;
    ctx.audio = this;

    this._wireEvents(ctx);

    // The context itself is built inside the first gesture handler, which is
    // what keeps Chrome from logging an autoplay warning at boot.
    this._gestureHandler = () => { this.unlock(); };
    for (const ev of GESTURES) {
      window.addEventListener(ev, this._gestureHandler, { capture: true, passive: true });
    }
  }

  /** Builds the context and everything on it. Safe to call repeatedly. */
  unlock() {
    if (this.unlocked) return true;
    const Ctor = window.AudioContext ?? window.webkitAudioContext;
    if (!Ctor) return false;

    if (!this.ac) {
      try {
        this.ac = new Ctor({ latencyHint: 'interactive' });
      } catch {
        this.ac = null;
        return false;
      }
    }
    if (this.ac.state === 'suspended') {
      // resume() rejects if there is still no user activation; that is fine and
      // must not surface as an unhandled rejection.
      this.ac.resume().catch(() => {});
    }
    if (this.ac.state !== 'running') return false;

    if (!this.graph) {
      try {
        this._build();
      } catch {
        this.graph = null;
        this.ac = null;
        return false;
      }
    }

    this.unlocked = true;
    for (const ev of GESTURES) {
      window.removeEventListener(ev, this._gestureHandler, { capture: true });
    }
    this._gestureHandler = null;
    this.ctx?.events.emit('audio:ready', { sampleRate: this.ac.sampleRate });
    return true;
  }

  _build() {
    const ac = this.ac;
    this.dsp.warm(ac.sampleRate);

    const graph = new AudioGraph(ac, this.dsp, { seed: this.seed });
    graph.bank = this.bank;
    graph.ensureAnalyser();
    graph.occlusionProbe = (pos, dist) => this._occlusion(pos, dist);
    this.graph = graph;

    const t0 = ac.currentTime + 0.08;
    this.ambience = new Ambience(graph, { seed: this.seed + 31 });
    this.ambience.start(t0);
    this.music = new Music(graph, { seed: this.seed + 97 });
    this.music.start(t0);

    // Fade the mix up rather than slamming it in on the unlocking click.
    graph.masterOut.gain.setValueAtTime(0, ac.currentTime);
    graph.masterOut.gain.linearRampToValueAtTime(this.muted ? 0 : 0.9, ac.currentTime + 1.6);

    this._breathNext = t0 + 1.0;
    this._ambAccum = 0;
    this.ambience.advance(t0, 0.6, this._worldState());
  }

  dispose() {
    for (const off of this._offs) off();
    this._offs.length = 0;
    if (this._gestureHandler) {
      for (const ev of GESTURES) window.removeEventListener(ev, this._gestureHandler, { capture: true });
      this._gestureHandler = null;
    }
    this.music?.dispose();
    this.ambience?.dispose();
    this.graph?.dispose();
    this.music = null;
    this.ambience = null;
    this.graph = null;
    this.dsp.clear();
    const ac = this.ac;
    this.ac = null;
    this.unlocked = false;
    if (ac && ac.state !== 'closed') ac.close().catch(() => {});
    if (this.ctx?.audio === this) this.ctx.audio = null;
  }

  /* ================================================================ */
  /* Event wiring                                                      */
  /* ================================================================ */

  _on(ctx, type, fn) { this._offs.push(ctx.events.on(type, fn)); }

  _wireEvents(ctx) {
    this._on(ctx, 'player:footstep', (p) => this._footstep(p));
    this._on(ctx, 'player:jump', () => {
      this.play('player.jump', { volume: 0.9, bus: 'sfx' });
    });
    this._on(ctx, 'player:land', (p) => {
      const impact = clamp(p?.impact ?? 0.5, 0, 1.4);
      this.play('player.land', {
        volume: 0.55 + impact * 0.8,
        params: { impact, surface: this._surfaceAt(ctx.player?.position), wet: this._wetness() },
      });
      if (impact > 0.75) this.musicBump(0.12);
    });

    this._on(ctx, 'weapon:fire', (p) => this._weaponFire(p));
    this._on(ctx, 'weapon:reload', () => this.play('weapon.reload', { volume: 0.9 }));
    this._on(ctx, 'weapon:switch', () => this.play('weapon.switch', { volume: 0.85 }));
    this._on(ctx, 'weapon:empty', () => this.play('weapon.dryfire', { volume: 0.8 }));
    this._on(ctx, 'weapon:dryfire', () => this.play('weapon.dryfire', { volume: 0.8 }));
    this._on(ctx, 'weapon:hit', (p) => this._weaponHit(p));
    this._on(ctx, 'weapon:tracer', (p) => {
      const to = p?.to ?? p?.point;
      this.play('weapon.crack', to ? { position: to, volume: 0.7 } : { volume: 0.5 });
    });

    for (const [ev, sound] of Object.entries(UI_EVENT_MAP)) {
      this._on(ctx, ev, (p) => this.play(sound, { volume: p?.volume ?? 1 }));
    }
    this._on(ctx, 'audio:play', (p) => { if (p?.name) this.play(p.name, p); });

    this._on(ctx, 'rpg:combat', (p) => {
      const active = typeof p === 'boolean' ? p : (p?.active ?? true);
      this._combat = active ? 1 : 0;
      this.setMusicIntensity(active ? 0.85 : 0.12);
    });
    this._on(ctx, 'rpg:alert', () => { this.setMusicIntensity(Math.max(0.5, this._combat ? 0.85 : 0.5)); });
    this._on(ctx, 'rpg:calm', () => { this._combat = 0; this.setMusicIntensity(0.12); });
    this._on(ctx, 'rpg:damage', (p) => this.musicBump(0.3 + clamp(p?.amount ?? 0, 0, 40) / 80));
    this._on(ctx, 'player:damage', (p) => this.musicBump(0.3 + clamp(p?.amount ?? 0, 0, 40) / 80));
    this._on(ctx, 'rpg:levelup', () => this.musicBump(0.25));
  }

  /* ================================================================ */
  /* Public API                                                        */
  /* ================================================================ */

  play(name, opts) {
    if (!this.graph) return null;
    return this.graph.play(name, opts ?? {});
  }

  stop(handle, fade = 0.04) { this.graph?.stop(handle, fade); }
  stopAll() { this.graph?.stopAll(); }
  has(name) { return !!this.bank[name]; }
  list() { return Object.keys(this.bank).sort(); }
  spaces() { return Object.keys(REVERB_SPACES); }

  setBusVolume(bus, v) {
    if (bus !== 'master' && !BUSES.includes(bus)) return false;
    this._busOverrides ??= {};
    this._busOverrides[bus] = v;
    return this.graph ? this.graph.setBusVolume(bus, v) : false;
  }

  getBusVolume(bus) {
    if (this.graph) return this.graph.getBusVolume(bus);
    return this._busOverrides?.[bus] ?? 0;
  }

  mute(on = true) {
    this.muted = !!on;
    if (this.graph) {
      const t = this.ac.currentTime;
      this.graph.masterOut.gain.cancelScheduledValues(t);
      this.graph.masterOut.gain.setTargetAtTime(this.muted ? 0 : 0.9, t, 0.05);
    }
  }

  /** `null` or `'auto'` returns control to the geometry probe. */
  setReverbSpace(name, fade = 1.2) {
    if (name == null || name === 'auto') {
      this._spaceOverride = null;
      return true;
    }
    if (!REVERB_SPACES[name]) return false;
    this._spaceOverride = name;
    if (this.graph && this.graph.space !== name) {
      this.graph.setReverbSpace(name, fade);
      this.ctx?.events.emit('audio:space', { name });
    }
    return true;
  }

  setMusicIntensity(v) { this.music?.setIntensity(v); }
  musicBump(v = 0.35) { this.music?.bump(v); }
  setMusicEnabled(on) { if (this.music) this.music.enabled = !!on; }
  setAmbienceEnabled(on) { if (this.ambience) this.ambience.enabled = !!on; }

  levels() { return this.graph?.levels() ?? { peak: 0, rms: 0 }; }

  stats() {
    return {
      state: this.ac?.state ?? 'none',
      unlocked: this.unlocked,
      sampleRate: this.ac?.sampleRate ?? 0,
      space: this.graph?.space ?? null,
      voices: this.graph?.activeVoices() ?? 0,
      intensity: this.music?.intensity ?? 0,
      ...(this.graph?.stats ?? {}),
    };
  }

  /* ================================================================ */
  /* Per-frame                                                         */
  /* ================================================================ */

  update(dt, ctx) {
    if (!this.graph) return;
    this._raysThisFrame = 0;
    const ac = this.ac;
    const now = ac.currentTime;

    this._syncListener(ctx, now);
    this.graph.reap(now);

    // Ambience + music schedulers run at 10 Hz with a half-second lookahead;
    // that is far cheaper than touching AudioParams every frame and it keeps
    // event timing sample-accurate regardless of frame rate.
    this._ambAccum += dt;
    if (this._ambAccum >= 0.1) {
      this._ambAccum = 0;
      this.ambience?.advance(now, 0.55, this._worldState());
      this.ambience?.reposition(now, this._listenerPos);
    }
    this.music?.tick(dt);
    this.music?.advance(now, 0.25);

    this._updateBreathing(dt, ctx, now);
    this._updateSpace(ctx, now);
  }

  /** Ducking lives in endFrame so it still runs while the engine is paused. */
  endFrame(dt, ctx) {
    if (!this.graph) return;
    const paused = !!ctx.state.paused;
    const menu = !!ctx.state.inMenu;
    const target = paused ? 0.15 : menu ? 0.45 : 1;
    if (Math.abs(target - this._duckState) < 0.001) return;
    this._duckState = target;
    const g = this.graph;
    g.duck('ambience', target, 0.2);
    g.duck('sfx', target, 0.15);
    g.duck('voice', target, 0.15);
    g.duck('reverb', target, 0.2);
    // Music stays more present under a menu — that is the point of a menu bed.
    g.duck('music', paused ? 0.3 : menu ? 0.75 : 1, 0.25);
    g.duck('ui', 1, 0.05);
  }

  _syncListener(ctx, now) {
    const cam = ctx.camera;
    const l = this.ac.listener;
    const p = cam.position;
    this._listenerPos.x = p.x; this._listenerPos.y = p.y; this._listenerPos.z = p.z;
    this.graph.listenerPos = this._listenerPos;

    rotQ(cam.quaternion, 0, 0, -1, this._fwd);
    rotQ(cam.quaternion, 0, 1, 0, this._up);

    if (l.positionX) {
      const tau = 0.02;
      l.positionX.setTargetAtTime(p.x, now, tau);
      l.positionY.setTargetAtTime(p.y, now, tau);
      l.positionZ.setTargetAtTime(p.z, now, tau);
      l.forwardX.setTargetAtTime(this._fwd.x, now, tau);
      l.forwardY.setTargetAtTime(this._fwd.y, now, tau);
      l.forwardZ.setTargetAtTime(this._fwd.z, now, tau);
      l.upX.setTargetAtTime(this._up.x, now, tau);
      l.upY.setTargetAtTime(this._up.y, now, tau);
      l.upZ.setTargetAtTime(this._up.z, now, tau);
    } else {
      l.setPosition(p.x, p.y, p.z);
      l.setOrientation(this._fwd.x, this._fwd.y, this._fwd.z, this._up.x, this._up.y, this._up.z);
    }
  }

  _worldState() {
    const s = this.ctx?.state ?? {};
    const w = s.weather ?? {};
    return {
      rain: clamp(w.rain ?? 0, 0, 1),
      wind: clamp(w.wind ?? 0, 0, 1),
      fog: clamp(w.fog ?? 0, 0, 1),
      indoor: this._indoor,
      density: 1,
    };
  }

  _wetness() {
    return clamp((this.ctx?.state?.weather?.rain ?? 0) * 0.9, 0, 1);
  }

  /* ---- footsteps ---- */

  _surfaceAt(pos) {
    if (!pos) return 'concrete';
    const city = this.ctx?.city;
    const onRoad = city?.isOnRoad ? !!city.isOnRoad(pos.x, pos.z) : false;
    const h = hash2(Math.floor(pos.x / 2.5), Math.floor(pos.z / 2.5));
    const rain = this._wetness();
    // Sparse metal service grates, then puddles wherever the rain has pooled.
    if (h > 0.955) return 'metal';
    if (onRoad && h < 0.10 + rain * 0.22) return 'water';
    if (!onRoad && h < 0.05 + rain * 0.10) return 'water';
    if (h > 0.90) return 'gravel';
    return onRoad ? 'asphalt' : 'concrete';
  }

  _footstep(p) {
    if (!this.graph) return;
    const pos = p?.position ?? this.ctx?.player?.position;
    const surf = this._surfaceAt(pos);
    const name = `foot.${SURFACES[surf] ? surf : 'concrete'}`;
    // Own footsteps are head-relative: spatialising a sound 0.2 m below the
    // listener through HRTF just smears it. Keep them 2D, let reverb place them.
    this.play(name, {
      volume: p?.crouching ? 0.55 : p?.sprinting ? 1.05 : 0.85,
      pitch: 1,
      params: {
        sprint: !!p?.sprinting,
        crouch: !!p?.crouching,
        wet: this._wetness(),
      },
    });
  }

  _updateBreathing(dt, ctx, now) {
    const player = ctx.player;
    if (!player) return;
    const speed = Math.hypot(player.velocity?.x ?? 0, player.velocity?.z ?? 0);
    const want = clamp(player.sprinting ? 0.9 : speed / 8, 0, 1);
    const k = want > this._exertion ? 0.55 : 0.12;
    this._exertion += (want - this._exertion) * clamp(k * dt, 0, 1);

    if (now < this._breathNext) return;
    const eff = this._exertion;
    const half = lerp(2.0, 0.55, eff) * 0.5;
    const at = Math.max(now, this._breathNext);
    this.play('player.breath', {
      time: at,
      bus: 'voice',
      volume: 0.28 + eff * 0.75,
      params: { inhale: this._breathIn, effort: eff },
    });
    this._breathIn = !this._breathIn;
    this._breathNext = at + half;
  }

  /* ---- weapons ---- */

  _weaponFire(p) {
    if (!this.graph) return;
    const profile = gunProfile(p?.weapon);
    const name = profile === 'energy' ? 'weapon.energy' : `weapon.${profile}`;
    const pos = p?.position;
    let opts = { volume: p?.volume ?? 1 };
    if (pos) {
      const d = Math.hypot(pos.x - this._listenerPos.x, pos.y - this._listenerPos.y, pos.z - this._listenerPos.z);
      // Anything within arm's reach is the player's own gun — keep it 2D.
      if (d > 3) opts = { ...opts, position: pos };
    }
    this.play(name, opts);
    if (profile !== 'energy' && profile !== 'shotgun') {
      this.play('weapon.shell', { ...opts, volume: 0.5, priority: 2 });
    }
    if (p?.tracer || profile === 'rifle' || profile === 'sniper') {
      this.play('weapon.crack', { ...opts, volume: 0.4, delay: 0.02 });
    }
    if (p?.ammo === 0) this.play('weapon.dryfire', { volume: 0.35, delay: 0.13 });
    this.musicBump(0.32);
  }

  _weaponHit(p) {
    if (!this.graph) return;
    const mat = impactMaterial(p?.material);
    this.play(`impact.${mat}`, {
      position: p?.point,
      volume: p?.volume ?? 1,
    });
  }

  /* ---- environment probe ---- */

  /**
   * Occlusion approximation: one ray from the listener toward the source. A
   * blocking collider costs the sound its highs and 60 % of its level. Capped
   * per frame so a burst of impacts cannot spike the physics cost.
   */
  _occlusion(pos, distance) {
    const phys = this.ctx?.sys?.physics;
    if (!phys?.world || distance < 2 || distance > 90) return 0;
    if (this._raysThisFrame >= 6) return 0;
    this._raysThisFrame++;
    const l = this._listenerPos;
    const inv = 1 / distance;
    const dir = { x: (pos.x - l.x) * inv, y: (pos.y - l.y) * inv, z: (pos.z - l.z) * inv };
    let hit = null;
    try {
      hit = phys.raycast(l, dir, distance - 0.5, undefined, this.ctx.player?.collider ?? null);
    } catch {
      return 0;
    }
    if (!hit) return 0;
    // Deeper geometry between us = more muffling, up to a floor of audibility.
    return clamp(0.45 + (1 - hit.distance / distance) * 0.5, 0, 0.95);
  }

  /**
   * Picks a reverb space from the geometry around the listener: fan rays out
   * horizontally, plus one up. Tight on all sides = alley; tight with a ceiling
   * = indoor; wide open = plaza.
   */
  _updateSpace(ctx, now) {
    if (now < this._spaceProbeAt) return;
    this._spaceProbeAt = now + 0.5;
    const phys = ctx.sys?.physics;
    if (!phys?.world) return;

    const l = this._listenerPos;
    const origin = { x: l.x, y: Math.max(0.6, l.y), z: l.z };
    const exclude = ctx.player?.collider ?? null;
    const MAX = 40;
    let sum = 0, min = MAX, hits = 0;
    for (let i = 0; i < PROBE_DIRS; i++) {
      const a = (i / PROBE_DIRS) * Math.PI * 2;
      const dir = { x: Math.cos(a), y: 0, z: Math.sin(a) };
      let h = null;
      try { h = phys.raycast(origin, dir, MAX, undefined, exclude); } catch { h = null; }
      const d = h ? h.distance : MAX;
      sum += d;
      if (d < min) min = d;
      if (h) hits++;
    }
    let ceiling = MAX;
    try {
      const up = phys.raycast(origin, { x: 0, y: 1, z: 0 }, 25, undefined, exclude);
      if (up) ceiling = up.distance;
    } catch { /* ignore */ }

    const mean = sum / PROBE_DIRS;
    const enclosed = hits / PROBE_DIRS;
    this._indoor = ceiling < 9 && mean < 14 ? clamp(1 - ceiling / 9, 0, 1) : 0;

    let want;
    if (ceiling < 9 && mean < 16) want = 'indoor';
    else if (mean < 9 && enclosed > 0.55) want = 'alley';
    else if (mean > 26 || enclosed < 0.25) want = 'plaza';
    else if (mean < 20) want = 'street';
    else want = 'open';

    // Hysteresis: two consecutive agreeing probes before we crossfade.
    if (want === this._spaceCandidate) this._spaceStreak++;
    else { this._spaceCandidate = want; this._spaceStreak = 0; }
    if (this._spaceStreak < 1) return;

    const target = this._spaceOverride ?? want;
    if (this.graph.space !== target) {
      this.graph.setReverbSpace(target, 1.3);
      ctx.events.emit('audio:space', { name: target });
    }
  }

  /* ================================================================ */
  /* Offline measurement (used by tools/audio-check.mjs)                */
  /* ================================================================ */

  /**
   * Renders `fn` into a fresh OfflineAudioContext with an identical graph.
   * @param {number} seconds
   * @param {(env:{graph:AudioGraph, ambience:Ambience, music:Music}) => void} fn
   */
  async renderOffline(seconds, fn, { sampleRate = 48000 } = {}) {
    const OAC = window.OfflineAudioContext ?? window.webkitOfflineAudioContext;
    if (!OAC) throw new Error('OfflineAudioContext unavailable');
    const sr = this.ac?.sampleRate ?? sampleRate;
    const ac = new OAC(2, Math.max(128, Math.ceil(seconds * sr)), sr);
    this.dsp.warm(sr);

    const graph = new AudioGraph(ac, this.dsp, { seed: this.seed, offline: true });
    graph.bank = this.bank;
    const l = ac.listener;
    if (l.positionX) {
      l.positionX.value = 0; l.positionY.value = 1.7; l.positionZ.value = 0;
      l.forwardX.value = 0; l.forwardY.value = 0; l.forwardZ.value = -1;
      l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
    } else {
      l.setPosition(0, 1.7, 0);
      l.setOrientation(0, 0, -1, 0, 1, 0);
    }
    graph.listenerPos = { x: 0, y: 1.7, z: 0 };

    const ambience = new Ambience(graph, { seed: this.seed + 31 });
    const music = new Music(graph, { seed: this.seed + 97 });
    fn({ graph, ambience, music, seconds, sampleRate: sr });
    const rendered = await ac.startRendering();
    music.dispose();
    ambience.dispose();
    graph.dispose();
    return rendered;
  }

  /** Offline-renders one bank entry and returns level + spectrum statistics. */
  async measure(name, { seconds = 1.6, space = 'street', ...opts } = {}) {
    const buf = await this.renderOffline(seconds, ({ graph }) => {
      graph.setReverbSpace(space, 0);
      graph.play(name, { time: 0.05, ...opts });
    });
    return { name, ...analyzeBuffer(buf), width: stereoWidth(buf) };
  }

  /** 'ambience' or 'music' — both need their schedulers pumped before render. */
  async measureCategory(kind, { seconds = 4, intensity = 0.9, rain = 0.85, wind = 0.35 } = {}) {
    const buf = await this.renderOffline(seconds, ({ graph, ambience, music }) => {
      graph.setReverbSpace('street', 0);
      if (kind === 'ambience') {
        ambience.enabled = true;
        ambience.eventScale = 3;
        ambience.start(0.01);
        for (let t = 0; t < seconds; t += 0.1) {
          ambience.advance(t, 0.25, { rain, wind, fog: 0.6, indoor: 0, density: 1 });
        }
      } else {
        music.start(0.01);
        music.intensity = intensity;
        music.target = intensity;
        music.barIntensity = intensity;
        for (let t = 0; t < seconds; t += 0.1) music.advance(t, 0.25);
      }
    });
    return { name: kind, ...analyzeBuffer(buf), width: stereoWidth(buf) };
  }

  /** Impulse-response statistics for one reverb space. */
  async measureSpace(name) {
    const sr = this.ac?.sampleRate ?? 48000;
    const ir = this.dsp.ir(name, sr);
    const OAC = window.OfflineAudioContext;
    const ac = new OAC(2, ir.left.length, sr);
    const buf = ac.createBuffer(2, ir.left.length, sr);
    buf.copyToChannel(ir.left, 0);
    buf.copyToChannel(ir.right, 1);
    const stats = analyzeBuffer(buf);
    return {
      name,
      rt60: decayTime(buf, 40),
      width: stereoWidth(buf),
      centroid: stats.centroid,
      lengthS: buf.duration,
      bands: stats.bands,
    };
  }
}
