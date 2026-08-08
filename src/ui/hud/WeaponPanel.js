import { el, setText, setClass, setStyle, pad, commas } from '../dom.js';
import { icon } from '../icons.js';

/**
 * Bottom-right weapon readout: name, class, fire mode, a per-round magazine
 * strip and the ammo counter itself.
 */
export class WeaponPanel {
  constructor(parent) {
    this._pips = [];
    this._modes = [];

    this.root = el('div', 'panel weapon', { parent });
    this.root.innerHTML = `
      <div class="p-head">
        <span class="p-sub">SLOT <b class="w-slot">01</b> // SMARTLINK</span>
        <span class="p-tag">ARMAMENT</span>
      </div>
      <div class="w-name">KANG TAO G-58 "DIAN"</div>
      <div class="w-kind">SMART PISTOL</div>
      <div class="w-mag"></div>
      <div class="w-body">
        <span class="w-ic">${icon('pistol', 'ic', 34)}</span>
        <span class="w-ammo">
          <b class="w-cur">11</b><s class="w-slash">/</s><em class="w-res">312</em>
        </span>
      </div>
      <div class="w-modes"></div>
      <div class="p-foot"><span>10MM CASELESS</span><span class="blip"></span></div>`;

    this.nameEl = this.root.querySelector('.w-name');
    this.kindEl = this.root.querySelector('.w-kind');
    this.slotEl = this.root.querySelector('.w-slot');
    this.curEl = this.root.querySelector('.w-cur');
    this.resEl = this.root.querySelector('.w-res');
    this.magEl = this.root.querySelector('.w-mag');
    this.modesEl = this.root.querySelector('.w-modes');
    this.icEl = this.root.querySelector('.w-ic');
    this._icName = 'pistol';
  }

  _syncPips(n) {
    if (this._pips.length === n) return;
    this.magEl.textContent = '';
    this._pips = [];
    for (let i = 0; i < n; i++) this._pips.push(el('i', null, { parent: this.magEl }));
  }

  _syncModes(modes) {
    const key = modes.join('|');
    if (this._modeKey === key) return;
    this._modeKey = key;
    this.modesEl.textContent = '';
    this._modes = modes.map((m) => el('span', 'mode', { text: m, parent: this.modesEl }));
  }

  update(s) {
    const w = s.weapon;
    setText(this.nameEl, w.name);
    setText(this.kindEl, w.kind);
    setText(this.slotEl, pad(w.slot ?? 1, 2));
    setText(this.curEl, pad(w.ammo, 2));
    setText(this.resEl, commas(w.reserve));

    if (this._icName !== (w.icon || 'pistol')) {
      this._icName = w.icon || 'pistol';
      this.icEl.innerHTML = icon(this._icName, 'ic', 34);
    }

    this._syncPips(Math.max(1, Math.min(40, Math.round(w.mag))));
    for (let i = 0; i < this._pips.length; i++) setClass(this._pips[i], 'spent', i >= w.ammo);

    this._syncModes(w.modes ?? [w.mode]);
    for (const m of this._modes) setClass(m, 'on', m.textContent === w.mode);

    const ratio = w.ammo / Math.max(1, w.mag);
    setClass(this.root, 'low', ratio <= 0.34 && ratio > 0);
    setClass(this.root, 'dry', w.ammo === 0);
    setClass(this.root, 'reloading', !!w.reloading);
    setStyle(this.root, '--reload-t', `${(w.reloadTime ?? 1.5).toFixed(2)}s`);
  }

  dispose() {
    this.root.remove();
  }
}
