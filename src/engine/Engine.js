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
        weather: { rain: 0.85, fog: 0.6, wind: 0.35 },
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

  _loop(nowMs) {
    if (!this.running) return;
    this._rafId = requestAnimationFrame(this._loop);

    const steps = this.time.advance(nowMs);
    const ctx = this.ctx;
    const dt = this.time.delta;

    if (!this.paused) {
      for (let i = 0; i < steps; i++) {
        for (const s of this.systems) {
          if (s.enabled && s.fixedUpdate) s.fixedUpdate(FIXED_STEP, ctx);
        }
      }
      for (const s of this.systems) {
        if (s.enabled && s.update) s.update(dt, ctx);
      }
      for (const s of this.systems) {
        if (s.enabled && s.lateUpdate) s.lateUpdate(dt, ctx);
      }
    }

    const renderer = this.sys.renderer;
    if (renderer?.render) renderer.render(dt, ctx);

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
