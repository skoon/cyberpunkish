import * as THREE from 'three';
import { EventBus } from './Events.js';
import { Time, FIXED_STEP } from './Time.js';

/**
 * System contract — every subsystem in the game implements this shape.
 * All hooks are optional except `id`.
 *
 *   static id      unique string key; systems are reachable via ctx.sys[id]
 *   order          lower runs earlier (default 100)
 *   async init(ctx)
 *   fixedUpdate(dt, ctx)   dt is always FIXED_STEP; physics + gameplay logic
 *   update(dt, ctx)        variable dt; animation, input sampling, VFX
 *   lateUpdate(dt, ctx)    after everything; camera follow, UI sync
 *   resize(w, h, ctx)
 *   dispose()
 */
export class System {
  static id = 'system';
  order = 100;
  enabled = true;
}

export class Engine {
  constructor({ canvas }) {
    this.canvas = canvas;
    this.events = new EventBus();
    this.time = new Time();
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.1, 2000);
    this.camera.position.set(0, 1.7, 0);

    /** @type {System[]} */
    this.systems = [];
    /** @type {Record<string, System>} */
    this.sys = {};

    this.running = false;
    this.paused = false;
    this._rafId = 0;

    // Per-system CPU profiling. Off by default; the loop is branch-free when
    // off so shipped frames pay nothing for it.
    this.profile = false;
    /** @type {Map<string, number>} smoothed ms per system id */
    this.profileMs = new Map();
    /** @type {Map<string, number>} this frame's raw accumulation */
    this._profileAcc = new Map();

    /** Shared context handed to every system. */
    this.ctx = {
      engine: this,
      scene: this.scene,
      camera: this.camera,
      events: this.events,
      time: this.time,
      sys: this.sys,
      canvas,
      /** Gameplay blackboard — systems read/write shared run state here. */
      state: {
        quality: 'high',
        paused: false,
        inMenu: false,
        timeOfDay: 21.5, // 24h clock, drives sky + lighting
        // `enabled` is the master switch for everything the Weather system
        // draws (rain, splashes, mist, haze, shafts, lens beading). Off while
        // we chase the frame budget — it is pure alpha overdraw. `wetness` is
        // not part of it, so the streets stay wet and neon still smears.
        //
        // `rain` is how hard it is coming down; `wetness` is how wet the city
        // already is. Deliberately separate: the road stays mirror-bright
        // through a lull, so easing the downpour must not dry it.
        weather: { enabled: false, rain: 0.45, wetness: 0.85, fog: 0.6, wind: 0.35 },
      },
    };

    this._onResize = this._onResize.bind(this);
    this._loop = this._loop.bind(this);
  }

  /** @param {System} system */
  register(system) {
    const id = system.constructor.id ?? system.id;
    if (!id || id === 'system') {
      throw new Error(`System ${system.constructor.name} must declare a static id`);
    }
    if (this.sys[id]) throw new Error(`Duplicate system id "${id}"`);
    this.systems.push(system);
    this.sys[id] = system;
    return system;
  }

  async init() {
    this.systems.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    for (const s of this.systems) {
      if (s.init) {
        const label = s.constructor.id;
        const t0 = performance.now();
        await s.init(this.ctx);
        this.events.emit('boot:progress', {
          label,
          ms: performance.now() - t0,
        });
      }
    }
    window.addEventListener('resize', this._onResize);
    this._onResize();
    this.events.emit('engine:ready', this.ctx);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.time.now = performance.now() / 1000;
    this._rafId = requestAnimationFrame(this._loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this._rafId);
  }

  /**
   * Call one system hook, timing it when profiling is on.
   *
   * Off by default and branch-free when off, so shipped frames pay nothing. A
   * system's cost is the sum of its hooks across the frame — `fixedUpdate` can
   * run several times per frame, and that repetition is exactly the kind of
   * cost worth seeing.
   */
  _run(system, hook, dt, ctx) {
    if (!this.profile) { system[hook](dt, ctx); return; }
    const t0 = performance.now();
    system[hook](dt, ctx);
    const id = system.constructor.id ?? 'unknown';
    this._profileAcc.set(id, (this._profileAcc.get(id) ?? 0) + (performance.now() - t0));
  }

  /** Exponential smoothing, so a single hitch does not dominate the readout. */
  _blend(id, ms) {
    const prev = this.profileMs.get(id);
    this.profileMs.set(id, prev === undefined ? ms : prev + (ms - prev) * 0.2);
  }

  _commitProfile() {
    for (const [id, ms] of this._profileAcc) this._blend(id, ms);
  }

  /** Per-system CPU cost in ms, worst first. Only populated while profiling. */
  profileReport() {
    return [...this.profileMs.entries()].sort((a, b) => b[1] - a[1]);
  }

  _loop(nowMs) {
    if (!this.running) return;
    this._rafId = requestAnimationFrame(this._loop);

    const steps = this.time.advance(nowMs);
    const ctx = this.ctx;
    const dt = this.time.delta;

    if (!this.paused) {
      if (this.profile) this._profileAcc.clear();
      for (let i = 0; i < steps; i++) {
        for (const s of this.systems) {
          if (s.enabled && s.fixedUpdate) this._run(s, 'fixedUpdate', FIXED_STEP, ctx);
        }
      }
      for (const s of this.systems) {
        if (s.enabled && s.update) this._run(s, 'update', dt, ctx);
      }
      for (const s of this.systems) {
        if (s.enabled && s.lateUpdate) this._run(s, 'lateUpdate', dt, ctx);
      }
      if (this.profile) this._commitProfile();
    }

    const renderer = this.sys.renderer;
    if (renderer?.render) {
      if (this.profile) {
        const t0 = performance.now();
        renderer.render(dt, ctx);
        this._blend('render', performance.now() - t0);
      } else {
        renderer.render(dt, ctx);
      }
    }

    // Runs after everything, including render, so per-frame input edges stay
    // readable for the whole frame no matter what order a system runs in.
    for (const s of this.systems) {
      if (s.endFrame) s.endFrame(dt, ctx);
    }
  }

  _onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    for (const s of this.systems) if (s.resize) s.resize(w, h, this.ctx);
    this.events.emit('engine:resize', { width: w, height: h });
  }

  dispose() {
    this.stop();
    window.removeEventListener('resize', this._onResize);
    for (const s of [...this.systems].reverse()) s.dispose?.();
    this.events.clear();
  }
}
