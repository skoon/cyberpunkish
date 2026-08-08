import { el, setText, setStyle, setClass, clamp, pad } from '../dom.js';
import { icon } from '../icons.js';

/**
 * Bottom-left bio-monitor: health, armour, stamina and RAM.
 *
 * Health carries a "ghost" bar that drains toward the real value a beat later,
 * which is what makes a hit read as a hit instead of a number changing.
 */
export class Vitals {
  constructor(parent) {
    this.ghost = 1;
    this.shownHp = 1;
    this._ramChips = [];

    this.root = el('div', 'panel vitals', { parent });
    this.root.innerHTML = `
      <div class="p-head">
        <span class="p-tag">BIOMONITOR</span>
        <span class="p-sub">OPERATOR // V-7734</span>
      </div>
      <div class="v-main">
        <div class="v-row v-hp">
          <span class="v-ic">${icon('health', 'ic', 15)}</span>
          <span class="v-lab">HP</span>
          <span class="bar bar-hp"><i class="ghost"></i><i class="fill"></i><u class="seg"></u></span>
          <span class="v-num"><b>078</b><s>/100</s></span>
        </div>
        <div class="v-row v-ar">
          <span class="v-ic">${icon('armor', 'ic', 13)}</span>
          <span class="v-lab">AR</span>
          <span class="bar bar-ar"><i class="fill"></i><u class="seg"></u></span>
          <span class="v-num"><b>214</b><s>/320</s></span>
        </div>
        <div class="v-row v-st">
          <span class="v-ic">${icon('stamina', 'ic', 13)}</span>
          <span class="v-lab">ST</span>
          <span class="bar bar-st"><i class="fill"></i><u class="seg"></u></span>
          <span class="v-num v-num-s"><b>100</b></span>
        </div>
      </div>
      <div class="v-ram">
        <span class="ram-ic">${icon('ram', 'ic', 14)}</span>
        <span class="ram-lab">RAM</span>
        <span class="ram-chips"></span>
        <span class="ram-num"><b>6</b><s>/9</s></span>
      </div>
      <div class="p-foot"><span class="blip"></span><span>NEURAL LINK NOMINAL</span></div>`;

    this.hpGhost = this.root.querySelector('.bar-hp .ghost');
    this.hpFill = this.root.querySelector('.bar-hp .fill');
    this.hpNum = this.root.querySelector('.v-hp b');
    this.hpDen = this.root.querySelector('.v-hp s');
    this.arFill = this.root.querySelector('.bar-ar .fill');
    this.arNum = this.root.querySelector('.v-ar b');
    this.arDen = this.root.querySelector('.v-ar s');
    this.arRow = this.root.querySelector('.v-ar');
    this.stFill = this.root.querySelector('.bar-st .fill');
    this.stNum = this.root.querySelector('.v-st b');
    this.stRow = this.root.querySelector('.v-st');
    this.ramWrap = this.root.querySelector('.ram-chips');
    this.ramNum = this.root.querySelector('.ram-num b');
    this.ramDen = this.root.querySelector('.ram-num s');
    this.foot = this.root.querySelector('.p-foot span:last-child');
  }

  _syncRamChips(n) {
    if (this._ramChips.length === n) return;
    this.ramWrap.textContent = '';
    this._ramChips = [];
    for (let i = 0; i < n; i++) this._ramChips.push(el('i', 'chip', { parent: this.ramWrap }));
  }

  update(s, dt) {
    const hp = clamp(s.health / Math.max(1, s.healthMax), 0, 1);
    // Ghost bar chases downward slowly and snaps upward, so healing is instant
    // and damage leaves a bright tail behind.
    if (hp < this.ghost) this.ghost = Math.max(hp, this.ghost - dt * 0.42);
    else this.ghost = hp;

    setStyle(this.hpFill, 'width', `${(hp * 100).toFixed(1)}%`);
    setStyle(this.hpGhost, 'width', `${(this.ghost * 100).toFixed(1)}%`);
    setText(this.hpNum, pad(s.health, 3));
    setText(this.hpDen, `/${pad(s.healthMax, 3)}`);
    setClass(this.root, 'crit', hp < 0.26);
    setClass(this.root, 'low', hp < 0.5);

    const ar = clamp(s.armor / Math.max(1, s.armorMax), 0, 1);
    setStyle(this.arFill, 'width', `${(ar * 100).toFixed(1)}%`);
    setText(this.arNum, pad(s.armor, 3));
    setText(this.arDen, `/${pad(s.armorMax, 3)}`);
    setClass(this.arRow, 'empty', ar <= 0.001);

    const st = clamp(s.stamina / Math.max(1, s.staminaMax), 0, 1);
    setStyle(this.stFill, 'width', `${(st * 100).toFixed(1)}%`);
    setText(this.stNum, pad(s.stamina, 3));
    setClass(this.stRow, 'full', st > 0.995);

    this._syncRamChips(Math.max(1, Math.min(16, Math.round(s.ramMax))));
    const filled = Math.round(s.ram);
    for (let i = 0; i < this._ramChips.length; i++) {
      setClass(this._ramChips[i], 'on', i < filled);
      setClass(this._ramChips[i], 'edge', i === filled - 1);
    }
    setText(this.ramNum, String(filled));
    setText(this.ramDen, `/${Math.round(s.ramMax)}`);

    setText(this.foot, hp < 0.26 ? 'TRAUMA THRESHOLD BREACHED'
      : hp < 0.5 ? 'HEMORRHAGE DETECTED'
        : 'NEURAL LINK NOMINAL');
  }

  dispose() {
    this.root.remove();
  }
}
