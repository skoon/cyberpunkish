import { el, setStyle, setClass, pulse, clamp, damp } from '../dom.js';

/**
 * Reticle. The blades are pushed outward by a single CSS variable so that
 * spread, movement and recoil all cost one style write per frame.
 */
export class Crosshair {
  constructor(parent) {
    this.root = el('div', 'crosshair', { parent });
    this.root.innerHTML = `
      <span class="ch-blade n"></span><span class="ch-blade s"></span>
      <span class="ch-blade w"></span><span class="ch-blade e"></span>
      <span class="ch-dot"></span>
      <span class="ch-ring"></span>
      <span class="ch-brackets">
        <i class="b tl"></i><i class="b tr"></i><i class="b bl"></i><i class="b br"></i>
      </span>
      <span class="ch-hit">
        <i></i><i></i><i></i><i></i>
      </span>
      <span class="ch-kill"></span>`;
    this.hit = this.root.querySelector('.ch-hit');
    this.gap = 7;
    this.bloom = 0;
    this.recoil = 0;
  }

  /** Called on weapon:fire. */
  kick(amount = 1) {
    this.bloom = Math.min(2.4, this.bloom + 0.55 * amount);
  }

  /** Called on weapon:hit / rpg damage confirmation. */
  hitmarker(kind = 'hit') {
    this.hit.classList.remove('crit', 'kill');
    if (kind === 'crit' || kind === 'head') this.hit.classList.add('crit');
    if (kind === 'kill') this.hit.classList.add('kill');
    pulse(this.hit, 'on', 420);
    if (kind === 'kill') pulse(this.root.querySelector('.ch-kill'), 'on', 700);
  }

  update(dt, {
    spreadPx = null, spread = 0.1, moving = 0,
    aiming = false, scanning = false, hidden = false,
  }) {
    this.bloom = damp(this.bloom, 0, 7, dt);
    // A real half-angle already accounts for movement; the fallback does not.
    const base = spreadPx != null ? 5 + spreadPx : 6 + spread * 44 + moving * 16;
    const target = base + this.bloom * 16;
    this.gap = damp(this.gap, target, 16, dt);
    setStyle(this.root, '--gap', `${clamp(this.gap, 2, 90).toFixed(2)}px`);
    setClass(this.root, 'aim', aiming);
    setClass(this.root, 'scan', scanning);
    setClass(this.root, 'off', hidden);
  }

  dispose() { this.root.remove(); }
}
