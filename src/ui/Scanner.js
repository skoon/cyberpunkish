import * as THREE from 'three';
import { el, setText, setStyle, setClass, clamp, damp, hex, rng } from './dom.js';
import { icon } from './icons.js';
import { SCAN_ARCHETYPES, QUICKHACKS } from './data.js';

const POOL = 7;

/**
 * Optical scanner (hold F). Dims the world, tags nearby entities with tracking
 * brackets and floats an info card off each one.
 *
 * Targets come from whichever gameplay system is actually present — the crowd
 * and traffic systems if they expose agents, otherwise a deterministic set of
 * placeholder contacts seeded off the city layout so the mode is always
 * demonstrable.
 */
export class Scanner {
  constructor(parent, ctx) {
    this.ctx = ctx;
    this.active = false;
    this.charge = 0;
    this._v = new THREE.Vector3();
    this._entities = [];

    this.root = el('div', 'scanner', { parent });
    this.root.innerHTML = `
      <div class="sc-dim"></div>
      <div class="sc-grid"></div>
      <div class="sc-sweep"></div>
      <div class="sc-hud">
        <div class="sc-title">
          <span class="sc-ic">${icon('scan', 'ic', 15)}</span>
          <span>OPTICAL SCAN</span>
          <span class="sc-state">ACQUIRING</span>
        </div>
        <div class="sc-meter"><i></i></div>
        <div class="sc-readout"></div>
      </div>
      <div class="sc-hint">
        <span class="key">F</span><span>HOLD TO SCAN</span>
        <span class="key">RMB</span><span>QUICKHACK MENU</span>
      </div>`;
    this.stateEl = this.root.querySelector('.sc-state');
    this.meterEl = this.root.querySelector('.sc-meter i');
    this.readEl = this.root.querySelector('.sc-readout');

    this.layer = el('div', 'sc-targets', { parent: this.root });
    this.pool = [];
    for (let i = 0; i < POOL; i++) this.pool.push(this._makeTag());
  }

  _makeTag() {
    const node = el('div', 'sc-tag', { parent: this.layer });
    node.innerHTML = `
      <span class="tg-box">
        <i class="c tl"></i><i class="c tr"></i><i class="c bl"></i><i class="c br"></i>
        <i class="tg-scanline"></i>
      </span>
      <span class="tg-link"></span>
      <span class="tg-card">
        <span class="tg-row1">
          <span class="tg-lvl">12</span>
          <span class="tg-name">MAELSTROM ENFORCER</span>
        </span>
        <span class="tg-row2">
          <span class="tg-fac">MAELSTROM</span>
          <span class="tg-dist">14M</span>
        </span>
        <span class="tg-bars">
          <span class="tg-bar hp"><i></i></span>
          <span class="tg-bar ar"><i></i></span>
        </span>
        <span class="tg-threat"><i></i><span>THREAT // HIGH</span></span>
        <span class="tg-hacks"></span>
        <span class="tg-id">ID 0000</span>
      </span>`;
    return {
      node,
      box: node.querySelector('.tg-box'),
      lvl: node.querySelector('.tg-lvl'),
      name: node.querySelector('.tg-name'),
      fac: node.querySelector('.tg-fac'),
      dist: node.querySelector('.tg-dist'),
      hp: node.querySelector('.tg-bar.hp i'),
      ar: node.querySelector('.tg-bar.ar i'),
      threat: node.querySelector('.tg-threat span'),
      hacks: node.querySelector('.tg-hacks'),
      id: node.querySelector('.tg-id'),
      _hackSig: '',
    };
  }

  /** Deterministic placeholder contacts scattered along the street grid. */
  _seedEntities() {
    const city = this.ctx.city;
    this._entities = [];
    const r = rng(0x5eed01);
    if (!city) {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        const d = 8 + r() * 22;
        this._entities.push(this._makeEntity(Math.cos(a) * d, Math.sin(a) * d, r, i));
      }
      return;
    }
    const halfBlock = city.blockSize / 2 + city.roadWidth * 0.42;
    let i = 0;
    for (const st of city.streets) {
      const n = st.isPlaza ? 5 : 1 + ((r() * 2) | 0);
      for (let k = 0; k < n; k++) {
        let x;
        let z;
        if (st.isPlaza) {
          x = st.cx + (r() - 0.5) * city.blockSize * 0.8;
          z = st.cz + (r() - 0.5) * city.blockSize * 0.8;
        } else {
          const side = (r() * 4) | 0;
          const t = (r() - 0.5) * city.blockSize * 0.85;
          x = st.cx + (side === 0 ? t : side === 1 ? halfBlock : side === 2 ? t : -halfBlock);
          z = st.cz + (side === 0 ? -halfBlock : side === 1 ? t : side === 2 ? halfBlock : t);
        }
        this._entities.push(this._makeEntity(x, z, r, i++));
      }
    }
  }

  _makeEntity(x, z, r, i) {
    const arc = SCAN_ARCHETYPES[(r() * SCAN_ARCHETYPES.length) | 0];
    const level = 4 + ((r() * 16) | 0);
    const hacks = [];
    if (arc.type !== 'CIVILIAN') {
      const pool = [...QUICKHACKS];
      const count = 2 + ((r() * 2) | 0);
      for (let k = 0; k < count && pool.length; k++) {
        hacks.push(pool.splice((r() * pool.length) | 0, 1)[0]);
      }
    }
    return {
      pos: new THREE.Vector3(x, arc.type === 'DEVICE' ? 2.4 : 1.15, z),
      height: arc.type === 'DEVICE' ? 0.9 : 1.85,
      arc,
      level,
      hp: 0.35 + r() * 0.65,
      armor: arc.armor ? 0.25 + r() * 0.75 : 0,
      hacks,
      id: hex(0x1000 + i * 977, 4),
    };
  }

  setActive(on) {
    if (on === this.active) return;
    this.active = on;
    setClass(this.root, 'on', on);
    if (on && !this._entities.length) this._seedEntities();
    if (!on) for (const t of this.pool) setClass(t.node, 'on', false);
  }

  update(dt, w, h) {
    this.charge = damp(this.charge, this.active ? 1 : 0, this.active ? 5.5 : 9, dt);
    if (this.charge < 0.004 && !this.active) {
      setClass(this.root, 'live', false);
      return;
    }
    setClass(this.root, 'live', true);
    setStyle(this.root, '--k', this.charge.toFixed(3));
    setStyle(this.meterEl, 'width', `${(this.charge * 100).toFixed(0)}%`);

    const cam = this.ctx.camera;
    const eye = cam.position;
    const found = [];
    for (const e of this._entities) {
      const d = eye.distanceTo(e.pos);
      if (d > 70 || d < 0.8) continue;
      this._v.copy(e.pos).project(cam);
      if (this._v.z > 1 || this._v.z < -1) continue;
      const sx = (this._v.x * 0.5 + 0.5) * w;
      const sy = (-this._v.y * 0.5 + 0.5) * h;
      if (sx < -180 || sx > w + 180 || sy < -140 || sy > h + 140) continue;
      found.push({ e, d, sx, sy });
    }
    found.sort((a, b) => a.d - b.d);

    // Screen height of a 1.85m target at this distance drives the bracket size.
    const fovK = h / (2 * Math.tan((cam.fov * Math.PI) / 360));

    for (let i = 0; i < this.pool.length; i++) {
      const tag = this.pool[i];
      const hit = found[i];
      const show = !!hit && this.charge > 0.25;
      setClass(tag.node, 'on', show);
      if (!show) continue;
      this._paint(tag, hit, fovK, w);
    }

    setText(this.stateEl, this.active
      ? (this.charge > 0.9 ? `${found.length} CONTACT${found.length === 1 ? '' : 'S'}` : 'ACQUIRING')
      : 'STANDBY');
    setText(this.readEl, found.length
      ? found.slice(0, 3).map((f) => `${f.e.arc.name} · ${Math.round(f.d)}M`).join('   //   ')
      : 'NO CONTACTS IN RANGE');
  }

  _paint(tag, hit, fovK, w) {
    const { e, d, sx, sy } = hit;
    const boxH = clamp((e.height * fovK) / Math.max(0.6, d), 26, 460);
    const boxW = boxH * 0.52;
    const flip = sx > w * 0.62;

    setStyle(tag.node, 'transform', `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`);
    setStyle(tag.node, '--bw', `${boxW.toFixed(1)}px`);
    setStyle(tag.node, '--bh', `${boxH.toFixed(1)}px`);
    setClass(tag.node, 'flip', flip);

    const threat = e.arc.threat;
    const tone = e.arc.type === 'DEVICE' ? 'device'
      : threat === 'EXTREME' ? 'extreme'
        : threat === 'HIGH' ? 'high'
          : threat === 'MODERATE' ? 'mod'
            : e.arc.type === 'HOSTILE' ? 'low' : 'civ';
    setClass(tag.node, 'x-extreme', tone === 'extreme');
    setClass(tag.node, 'x-high', tone === 'high');
    setClass(tag.node, 'x-mod', tone === 'mod');
    setClass(tag.node, 'x-low', tone === 'low');
    setClass(tag.node, 'x-civ', tone === 'civ');
    setClass(tag.node, 'x-device', tone === 'device');

    setText(tag.lvl, e.arc.type === 'DEVICE' ? '⌬' : String(e.level));
    setText(tag.name, e.arc.name);
    setText(tag.fac, e.arc.faction);
    setText(tag.dist, `${Math.round(d)}M`);
    setText(tag.threat, `THREAT // ${threat}`);
    setText(tag.id, `ID ${e.id}`);
    setStyle(tag.hp, 'width', `${(e.hp * 100).toFixed(0)}%`);
    setStyle(tag.ar, 'width', `${(e.armor * 100).toFixed(0)}%`);

    const sig = e.hacks.map((q) => q.id).join(',');
    if (tag._hackSig !== sig) {
      tag._hackSig = sig;
      tag.hacks.innerHTML = e.hacks
        .map((q) => `<i class="hk">${icon('hack', 'ic', 10)}<b>${q.name}</b><u>${q.ram}</u></i>`)
        .join('');
    }
  }

  dispose() {
    this.pool.length = 0;
    this._entities.length = 0;
    this.root.remove();
  }
}
