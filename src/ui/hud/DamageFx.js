import { el, setStyle, setClass, clamp, damp } from '../dom.js';

const MAX_ARCS = 6;

/**
 * Damage feedback: directional arcs around the reticle, an escalating
 * blood/static vignette, and a hard glitch pass when the player is critical.
 *
 * Everything lives on pre-built nodes; a hit only flips classes and one
 * rotation, never allocates DOM.
 */
export class DamageFx {
  constructor(parent) {
    this.root = el('div', 'dmgfx', { parent });

    this.arcWrap = el('div', 'dmg-arcs', { parent: this.root });
    this.arcs = [];
    for (let i = 0; i < MAX_ARCS; i++) {
      const a = el('div', 'dmg-arc', { parent: this.arcWrap });
      a.innerHTML = '<i></i>';
      this.arcs.push({ node: a, t: 0, life: 0, angle: 0 });
    }
    this._next = 0;

    this.vignette = el('div', 'dmg-vig', { parent: this.root });
    this.vignette.innerHTML = '<span class="vg-blood"></span><span class="vg-static"></span>'
      + '<span class="vg-pulse"></span>';

    this.glitch = el('div', 'dmg-glitch', { parent: this.root });
    this.glitch.innerHTML = '<i class="gl a"></i><i class="gl b"></i><i class="gl c"></i>'
      + '<i class="gl-scan"></i>';

    this.flash = el('div', 'dmg-flash', { parent: this.root });

    this.hurt = 0;      // short-lived spike from a single hit
    this.critNoise = 0; // sustained low-health noise
  }

  /** @param {number} angle degrees, 0 = straight ahead, clockwise. */
  hit(angle = 0, amount = 0.4) {
    const a = this.arcs[this._next];
    this._next = (this._next + 1) % MAX_ARCS;
    a.angle = angle;
    a.life = 1.15;
    a.t = 1;
    a.node.style.setProperty('--a', `${angle.toFixed(1)}deg`);
    a.node.style.setProperty('--i', clamp(0.35 + amount, 0, 1).toFixed(2));
    a.node.classList.remove('on');
    void a.node.offsetWidth;
    a.node.classList.add('on');

    this.hurt = clamp(this.hurt + 0.35 + amount * 0.9, 0, 1.6);
    this.flash.classList.remove('on');
    void this.flash.offsetWidth;
    this.flash.classList.add('on');
  }

  /** Fires the aggressive full-screen tear used for critical damage. */
  glitchBurst(strength = 1) {
    this.glitch.style.setProperty('--g', clamp(strength, 0, 1).toFixed(2));
    this.glitch.classList.remove('burst');
    void this.glitch.offsetWidth;
    this.glitch.classList.add('burst');
    clearTimeout(this._glT);
    this._glT = setTimeout(() => this.glitch.classList.remove('burst'), 620);
  }

  update(dt, healthPct) {
    this.hurt = damp(this.hurt, 0, 2.2, dt);
    for (const a of this.arcs) {
      if (a.life <= 0) continue;
      a.life -= dt;
      if (a.life <= 0) a.node.classList.remove('on');
    }

    // Two thresholds: a warm bleed under half, hard static under a quarter.
    const bleed = clamp((0.55 - healthPct) / 0.55, 0, 1);
    const crit = clamp((0.28 - healthPct) / 0.28, 0, 1);
    this.critNoise = damp(this.critNoise, crit, 4, dt);

    setStyle(this.vignette, '--bleed', (Math.max(bleed, this.hurt * 0.55)).toFixed(3));
    setStyle(this.vignette, '--crit', this.critNoise.toFixed(3));
    setClass(this.vignette, 'critical', crit > 0.05);
    setStyle(this.root, '--hurt', clamp(this.hurt, 0, 1).toFixed(3));
  }

  dispose() {
    clearTimeout(this._glT);
    this.root.remove();
  }
}
