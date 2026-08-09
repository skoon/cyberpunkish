import { System } from './Engine.js';
import { QualityGovernor, TARGET_FPS, QUALITY_ORDER } from './QualityGovernor.js';

/**
 * Holds a frame-rate floor by stepping the renderer's quality preset down when
 * the game sustains less than {@link TARGET_FPS}.
 *
 * The policy lives in {@link QualityGovernor}, which is pure and unit-tested;
 * this is only the wiring — sample the clock, publish the readout, apply the
 * decision. The split matters because the capture harness runs on SwiftShader,
 * where a real frame rate cannot be measured, so the logic has to be provable
 * without a GPU.
 *
 * Publishes `ctx.state.fps` (median, for the HUD and the pause menu) and
 * `ctx.state.quality` via the renderer. Emits `perf:downgrade {from, to, fps}`.
 *
 * Settings persist under `nightsector:graphics`, matching the save convention
 * in `src/rpg/Systems.js`, so a machine that has settled on a tier starts there
 * next launch instead of re-descending on every boot.
 */

const STORE_KEY = 'nightsector:graphics';

/**
 * Read the persisted graphics settings without needing an engine.
 *
 * Exported because the preset has to be on the blackboard *before* systems
 * initialise. `Renderer` (order 5) and `Crowd` (order 60) both read
 * `ctx.state.quality` during init — Crowd sizes its whole pedestrian
 * population from it — so a preset applied by this system at order 99 arrives
 * far too late to affect either. See main.js.
 *
 * @returns {{quality?: string, adaptive?: boolean}}
 */
export function loadGraphicsSettings() {
  let saved = {};
  try {
    if (typeof localStorage !== 'undefined') {
      saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') ?? {};
    }
  } catch {
    saved = {};                      // absent, corrupt, or privacy-mode
  }
  try {
    if (new URLSearchParams(location.search).get('adaptive') === '0') {
      saved.adaptive = false;
    }
  } catch { /* no location: tests, workers */ }
  return saved;
}

export class PerfGuard extends System {
  static id = 'perfguard';
  order = 99;                    // reads final state, per the ordering table

  constructor({ target = TARGET_FPS } = {}) {
    super();
    this.governor = new QualityGovernor({ target });
    this.adaptive = true;
    this._wasPaused = false;
  }

  async init(ctx) {
    this.ctx = ctx;

    // `?adaptive=0` pins the preset. The capture harness needs this: on
    // SwiftShader every frame is far under target, so the governor would drop
    // the world to `low` part-way through a run and the screenshots would stop
    // showing the preset they claim to. Also handy for A/B-ing by hand.
    const saved = loadGraphicsSettings();
    if (saved.adaptive !== undefined) this.adaptive = !!saved.adaptive;
    this.governor.enabled = this.adaptive;

    // main.js has normally already put the saved preset on the blackboard
    // before init, so this only has work to do if that did not happen.
    const renderer = ctx.sys.renderer;
    if (saved.quality
      && QUALITY_ORDER.includes(saved.quality)
      && renderer?.qualityKey !== saved.quality) {
      renderer?.setQuality(saved.quality, ctx);
    }
    this.governor.reset(ctx.state?.quality ?? renderer?.qualityKey ?? 'high');

    ctx.state.fps = 0;
    ctx.state.adaptiveQuality = this.adaptive;

    // A preset chosen in the menu becomes the new ceiling rather than being
    // immediately overruled by history gathered at the old one.
    ctx.events.on('renderer:quality', (key) => {
      if (key === this.governor.quality) return;
      this.governor.reset(key);
      this._save();
    });
  }

  /**
   * Sampling belongs in `update`, not `fixedUpdate`. Hard rule 5 calls
   * framerate-dependent logic in `update` a bug; this is the one thing in the
   * codebase whose entire purpose is to observe the frame rate, so the rule
   * does not apply to it.
   */
  update(dt, ctx) {
    const gov = this.governor;

    // Menu and pause time is wall-clock the player never saw rendered; on
    // resume it arrives as one enormous delta that looks like a stall.
    const paused = !!(ctx.state?.paused || ctx.state?.inMenu);
    if (paused) {
      if (!this._wasPaused) gov.suspend();
      this._wasPaused = true;
      return;
    }
    if (this._wasPaused) {
      this._wasPaused = false;
      gov.suspend();
      return;
    }

    // Unscaled: `delta` carries `time.scale`, so slow motion would read as a
    // performance collapse. One frame of lag is inherent and wanted — the
    // delta sampled now describes the previous frame, including its render.
    const next = gov.sample(ctx.time?.unscaledDelta ?? dt);
    ctx.state.fps = gov.fps;
    if (!next) return;

    const from = ctx.state.quality;
    ctx.sys.renderer?.setQuality(next, ctx);
    this._save();
    ctx.events.emit('perf:downgrade', { from, to: next, fps: gov.fps });
  }

  /** Player toggled adaptive quality in the graphics panel. */
  setAdaptive(on) {
    this.adaptive = !!on;
    this.governor.enabled = this.adaptive;
    if (this.ctx?.state) this.ctx.state.adaptiveQuality = this.adaptive;
    this._save();
  }

  _store() {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      return null;                            // blocked by browser privacy mode
    }
  }

  _save() {
    const store = this._store();
    if (!store) return;
    try {
      store.setItem(STORE_KEY, JSON.stringify({
        quality: this.ctx?.state?.quality ?? this.governor.quality,
        adaptive: this.adaptive,
      }));
    } catch { /* quota or privacy mode — settings just don't persist */ }
  }
}
