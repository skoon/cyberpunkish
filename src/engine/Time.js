/**
 * Frame clock with a fixed-step accumulator so physics and gameplay stay
 * deterministic regardless of display refresh rate.
 */
export const FIXED_STEP = 1 / 60;
const MAX_FRAME_DELTA = 0.25; // clamp after tab-out so we never spiral

export class Time {
  constructor() {
    this.now = performance.now() / 1000;
    this.delta = 0;
    this.unscaledDelta = 0;
    this.elapsed = 0;
    this.frame = 0;
    this.scale = 1;
    this._accumulator = 0;
  }

  /** @returns {number} number of fixed steps to run this frame */
  advance(nowMs) {
    const now = nowMs / 1000;
    let raw = now - this.now;
    this.now = now;
    if (raw > MAX_FRAME_DELTA) raw = MAX_FRAME_DELTA;
    if (raw < 0) raw = 0;

    this.unscaledDelta = raw;
    this.delta = raw * this.scale;
    this.elapsed += this.delta;
    this.frame++;

    this._accumulator += this.delta;
    let steps = 0;
    while (this._accumulator >= FIXED_STEP && steps < 5) {
      this._accumulator -= FIXED_STEP;
      steps++;
    }
    // Bleed off leftover time rather than banking an unpayable debt.
    if (this._accumulator > FIXED_STEP) this._accumulator = 0;
    this.alpha = this._accumulator / FIXED_STEP;
    return steps;
  }
}
