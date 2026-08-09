/**
 * Decides when the renderer should drop a quality tier to hold a frame-rate
 * floor. Pure: no three.js, no DOM, no ctx — frame deltas in, quality keys out,
 * so the whole policy is unit-testable in plain Node.
 *
 * Policy is downgrade-only and sticky. Quality never climbs back on its own,
 * which removes the classic adaptive-quality failure where a machine sitting
 * exactly on the threshold flickers between presets forever. The player raises
 * it manually, and that choice becomes the new ceiling via reset().
 *
 * Four things a naive `if (fps < target) downgrade` gets wrong, all handled here:
 *
 *  - **Boot is slow on any hardware.** Shader compilation, texture upload and
 *    the first shadow pass miss the target on machines that go on to hold it
 *    comfortably, so nothing counts until `warmup` has elapsed.
 *  - **The fix causes the symptom.** Switching quality rebuilds the effect
 *    chain and reallocates render targets, which itself costs several slow
 *    frames. Sampling through that cascades top tier to bottom in under a
 *    second, so a `cooldown` follows every switch.
 *  - **One hitch is not a trend.** A GC pause or a tab-out arrives as a single
 *    enormous delta. Judgement is on the *median* of a rolling window, which a
 *    lone spike cannot move, rather than the mean, which it wrecks.
 *  - **Menus aren't stalls.** Time paused shows up as one huge delta on resume;
 *    suspend() drops it and re-arms the warmup.
 */

/** Cheapest first — index order is the downgrade path. */
export const QUALITY_ORDER = ['low', 'medium', 'high', 'ultra'];

/** The floor this exists to defend. */
export const TARGET_FPS = 30;

const DEFAULTS = {
  target: TARGET_FPS,
  order: QUALITY_ORDER,
  window: 2.0,      // seconds of history the median is taken over
  evalEvery: 0.5,   // seconds between decisions
  warmup: 5.0,      // seconds ignored after start, resume or a quality change
  cooldown: 3.0,    // seconds ignored after a downgrade
  // A median below target * this drops more than one tier at a time. At 10fps
  // against a 30fps target, stepping singly would burn ~9s of unplayable game
  // before reaching the floor.
  severeRatio: 0.5,
  // When false it still measures — the readout stays live — but never acts.
  // Gating this outside would mean resetting the governor to stay in sync,
  // which blanks the fps readout every few seconds.
  enabled: true,
};

export class QualityGovernor {
  /** @param {Partial<typeof DEFAULTS> & {quality?: string}} [opts] */
  constructor(opts = {}) {
    const cfg = { ...DEFAULTS, ...opts };
    if (!(cfg.target > 0)) throw new Error(`QualityGovernor: bad target ${cfg.target}`);
    if (!cfg.order?.length) throw new Error('QualityGovernor: empty quality order');
    if (!(cfg.window > 0)) throw new Error(`QualityGovernor: bad window ${cfg.window}`);

    this.target = cfg.target;
    this.order = [...cfg.order];
    this.window = cfg.window;
    this.evalEvery = cfg.evalEvery;
    this.warmup = cfg.warmup;
    this.cooldown = cfg.cooldown;
    this.severeRatio = cfg.severeRatio;
    this.enabled = cfg.enabled;
    this._budget = 1 / cfg.target;

    /** @type {number[]} rolling frame deltas, oldest first */
    this._deltas = [];
    this._span = 0;          // seconds currently held in _deltas
    this._sinceEval = 0;
    this._blocked = cfg.warmup;   // seconds left before samples may decide
    this._fps = 0;

    this.quality = cfg.quality ?? this.order[this.order.length - 1];
    if (!this.order.includes(this.quality)) {
      throw new Error(`QualityGovernor: unknown quality "${this.quality}"`);
    }
  }

  /** Median frame rate over the window, or 0 before there is enough history. */
  get fps() { return this._fps; }

  /** True while samples are being collected but cannot trigger a downgrade. */
  get settling() { return this._blocked > 0; }

  /** At the floor there is nothing left to give up. */
  get atFloor() { return this.quality === this.order[0]; }

  /**
   * Adopt a quality level and re-arm the warmup. Called on construction of the
   * real preset and whenever the player picks one, so a manual choice is not
   * immediately second-guessed by stale history.
   */
  reset(quality = this.quality) {
    if (!this.order.includes(quality)) {
      throw new Error(`QualityGovernor: unknown quality "${quality}"`);
    }
    this.quality = quality;
    this._deltas.length = 0;
    this._span = 0;
    this._sinceEval = 0;
    this._blocked = this.warmup;
    this._fps = 0;
  }

  /**
   * Stop counting and re-arm. For pause and menus, where wall-clock time keeps
   * running but no frames are being rendered for the player.
   */
  suspend() {
    this._deltas.length = 0;
    this._span = 0;
    this._sinceEval = 0;
    this._blocked = Math.max(this._blocked, this.warmup);
    this._fps = 0;
  }

  /**
   * Feed one frame. Pass the *unscaled* delta — a scaled one would read every
   * slow-motion effect as a performance collapse.
   *
   * @param {number} dt Seconds the last frame took.
   * @returns {string|null} A new quality key to apply, or null to do nothing.
   */
  sample(dt) {
    if (!(dt > 0)) return null;          // paused, first frame, or a bad clock

    this._deltas.push(dt);
    this._span += dt;
    while (this._deltas.length > 1 && this._span - this._deltas[0] >= this.window) {
      this._span -= this._deltas.shift();
    }

    if (this._blocked > 0) {
      this._blocked -= dt;
      return null;
    }

    this._sinceEval += dt;
    if (this._sinceEval < this.evalEvery) return null;
    this._sinceEval = 0;

    // Only judge on a full window; a short one is still boot or a resume.
    if (this._span < this.window) return null;

    const median = medianOf(this._deltas);
    this._fps = median > 0 ? 1 / median : 0;
    if (median <= this._budget) return null;
    // Measured but disarmed: leave `quality` alone so it cannot drift out of
    // step with the preset the renderer is actually using.
    if (!this.enabled) return null;

    return this._stepDown(median);
  }

  /**
   * Drop one tier, or two when the frame is catastrophically over budget, so a
   * badly mismatched machine reaches something playable in one decision.
   */
  _stepDown(median) {
    const i = this.order.indexOf(this.quality);
    if (i <= 0) return null;                       // already at the floor
    const severe = median > this._budget / this.severeRatio;
    const next = this.order[Math.max(0, i - (severe ? 2 : 1))];

    this.quality = next;
    this._blocked = this.cooldown;
    this._deltas.length = 0;
    this._span = 0;
    return next;
  }
}

/** Median without mutating the caller's array. */
function medianOf(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
