import { el, setText, setStyle, setClass, clamp, pad } from '../dom.js';

const DEG = 180 / Math.PI;
const CARDINALS = [
  [0, 'N'], [45, 'NE'], [90, 'E'], [135, 'SE'],
  [180, 'S'], [225, 'SW'], [270, 'W'], [315, 'NW'],
];

/**
 * Top-centre compass ribbon. Draws to a small canvas rather than the DOM so the
 * tick marks can slide sub-pixel with the player's heading.
 */
export class Compass {
  constructor(parent) {
    this.root = el('div', 'compass', { parent });
    this.root.innerHTML = '<span class="cmp-edge l"></span><span class="cmp-edge r"></span>'
      + '<span class="cmp-mark"></span><span class="cmp-bearing">000</span>';
    this.canvas = el('canvas', 'cmp-cv', { parent: this.root });
    this.g = this.canvas.getContext('2d');
    this.bearingEl = this.root.querySelector('.cmp-bearing');
    this._last = -999;
    this.span = 130; // degrees visible across the ribbon
    this.pois = [];
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.root.getBoundingClientRect();
    this.w = Math.max(120, Math.round(r.width));
    this.h = Math.max(20, Math.round(r.height));
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._last = -999;
  }

  update(bearing) {
    if (!this.w) this.resize();
    if (Math.abs(bearing - this._last) < 0.08 && this._drawn) return;
    this._last = bearing;
    this._drawn = true;
    setText(this.bearingEl, pad(((bearing % 360) + 360) % 360, 3));

    const g = this.g;
    const w = this.w;
    const h = this.h;
    const pxPerDeg = w / this.span;
    g.clearRect(0, 0, w, h);

    const half = this.span / 2;
    const start = Math.floor((bearing - half) / 5) * 5;
    for (let a = start; a <= bearing + half; a += 5) {
      let d = a - bearing;
      const x = w / 2 + d * pxPerDeg;
      if (x < -20 || x > w + 20) continue;
      const norm = ((a % 360) + 360) % 360;
      const fade = 1 - Math.min(1, Math.abs(d) / half) * 0.82;
      const major = norm % 45 === 0;
      const mid = norm % 15 === 0;
      g.strokeStyle = major
        ? `rgba(190,250,255,${0.85 * fade + 0.12})`
        : `rgba(47,243,255,${(mid ? 0.5 : 0.24) * fade + 0.04})`;
      g.lineWidth = major ? 1.6 : 1;
      const len = major ? h * 0.5 : mid ? h * 0.3 : h * 0.18;
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, h - 1);
      g.lineTo(Math.round(x) + 0.5, h - 1 - len);
      g.stroke();

      if (major) {
        const label = CARDINALS.find((c) => c[0] === norm)?.[1] ?? String(norm);
        g.font = `600 ${norm % 90 === 0 ? 12 : 9}px Bahnschrift, "Segoe UI", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'top';
        g.fillStyle = norm === 0
          ? `rgba(255,45,149,${0.95 * fade + 0.05})`
          : `rgba(214,250,255,${0.92 * fade + 0.06})`;
        g.fillText(label, x, 1);
      }
    }

    // Objective + point-of-interest pips ride the same ribbon.
    for (const p of this.pois) {
      let d = p.bearing - bearing;
      while (d > 180) d -= 360;
      while (d < -180) d += 360;
      const clamped = clamp(d, -half + 2, half - 2);
      const x = w / 2 + clamped * pxPerDeg;
      const edge = Math.abs(d) > half - 2;
      g.fillStyle = p.color;
      g.globalAlpha = edge ? 0.55 : 1;
      g.beginPath();
      g.moveTo(x, h * 0.5);
      g.lineTo(x + 4.5, h * 0.5 + 5);
      g.lineTo(x, h * 0.5 + 10);
      g.lineTo(x - 4.5, h * 0.5 + 5);
      g.closePath();
      g.fill();
      g.globalAlpha = 1;
    }
  }

  dispose() { this.root.remove(); }
}

/**
 * Top-right minimap. Reads the block layout straight off `ctx.city` and redraws
 * only when the player has actually moved or turned.
 */
export class Minimap {
  constructor(parent) {
    this.root = el('div', 'minimap', { parent });
    this.root.innerHTML = `
      <div class="mm-frame">
        <span class="mm-corner tl"></span><span class="mm-corner tr"></span>
        <span class="mm-corner bl"></span><span class="mm-corner br"></span>
        <span class="mm-sweep"></span>
        <span class="mm-player"></span>
        <span class="mm-n">N</span>
      </div>
      <div class="mm-foot">
        <span class="mm-dist">SECTOR 04-K</span>
        <span class="mm-zoom">85M</span>
      </div>`;
    this.frame = this.root.querySelector('.mm-frame');
    this.canvas = el('canvas', 'mm-cv', {});
    this.frame.insertBefore(this.canvas, this.frame.firstChild);
    this.g = this.canvas.getContext('2d');
    this.distEl = this.root.querySelector('.mm-dist');
    this.nEl = this.root.querySelector('.mm-n');
    this.radius = 88;
    this._px = 1e9; this._pz = 1e9; this._yaw = 1e9;
    this.markers = [];
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.frame.getBoundingClientRect();
    this.size = Math.max(80, Math.round(Math.min(r.width, r.height)));
    this.canvas.width = Math.round(this.size * dpr);
    this.canvas.height = Math.round(this.size * dpr);
    this.canvas.style.width = `${this.size}px`;
    this.canvas.style.height = `${this.size}px`;
    this.dpr = dpr;
    this._px = 1e9;
  }

  update(city, px, pz, yaw, label) {
    if (!this.size) this.resize();
    const moved = Math.hypot(px - this._px, pz - this._pz) > 0.4;
    const turned = Math.abs(yaw - this._yaw) > 0.012;
    setText(this.distEl, label);
    // Keep the compass rose pointing at true north without redrawing the map.
    setStyle(this.nEl, 'transform', `rotate(${(yaw * DEG).toFixed(1)}deg) translateY(-${(this.size * 0.5 - 11).toFixed(0)}px)`);
    if (!moved && !turned && this._drawn) return;
    this._px = px; this._pz = pz; this._yaw = yaw; this._drawn = true;

    const g = this.g;
    const s = this.size;
    const dpr = this.dpr;
    const scale = (s * 0.5) / this.radius;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, s, s);

    // Ground plane = roadway; blocks are drawn on top of it.
    g.fillStyle = '#06090f';
    g.fillRect(0, 0, s, s);

    g.save();
    g.translate(s / 2, s / 2);
    g.rotate(yaw);
    g.scale(scale, scale);
    g.translate(-px, -pz);

    if (city) {
      const R = this.radius * 1.5;
      const half = city.blockSize / 2 + 2.5;
      g.fillStyle = 'rgba(28,40,54,0.92)';
      for (const st of city.streets) {
        if (Math.abs(st.cx - px) > R || Math.abs(st.cz - pz) > R) continue;
        g.fillRect(st.cx - half, st.cz - half, half * 2, half * 2);
      }
      // Building footprints read as the bright mass of the block.
      g.fillStyle = 'rgba(58,84,108,0.95)';
      for (const b of city.buildings) {
        if (Math.abs(b.x - px) > R || Math.abs(b.z - pz) > R) continue;
        g.fillRect(b.x - b.w / 2, b.z - b.d / 2, b.w, b.d);
      }
      // Road centrelines: one glowing hairline down every street corridor.
      g.strokeStyle = 'rgba(47,243,255,0.30)';
      g.lineWidth = 1.4 / scale;
      const cell = city.cell;
      const off = (city.grid * cell) / 2;
      const i0 = Math.floor((px - R + off) / cell);
      const i1 = Math.ceil((px + R + off) / cell);
      const j0 = Math.floor((pz - R + off) / cell);
      const j1 = Math.ceil((pz + R + off) / cell);
      g.beginPath();
      for (let i = i0; i <= i1; i++) {
        const x = -off + i * cell + city.roadWidth / 2;
        g.moveTo(x, pz - R); g.lineTo(x, pz + R);
      }
      for (let j = j0; j <= j1; j++) {
        const z = -off + j * cell + city.roadWidth / 2;
        g.moveTo(px - R, z); g.lineTo(px + R, z);
      }
      g.stroke();
    }
    g.restore();

    // Markers sit in unrotated screen space so their glyphs stay upright.
    for (const m of this.markers) {
      const dx = m.x - px;
      const dz = m.z - pz;
      let mx = dx * Math.cos(yaw) - dz * Math.sin(yaw);
      let my = dx * Math.sin(yaw) + dz * Math.cos(yaw);
      const dist = Math.hypot(mx, my);
      const lim = this.radius * 0.94;
      let edge = false;
      if (dist > lim) { mx *= lim / dist; my *= lim / dist; edge = true; }
      const x = s / 2 + mx * scale;
      const y = s / 2 + my * scale;
      g.fillStyle = m.color;
      g.globalAlpha = edge ? 0.7 : 1;
      g.beginPath();
      g.moveTo(x, y - 5.5); g.lineTo(x + 4.5, y); g.lineTo(x, y + 5.5); g.lineTo(x - 4.5, y);
      g.closePath();
      g.fill();
      if (!edge) {
        g.strokeStyle = 'rgba(5,7,13,0.9)';
        g.lineWidth = 1;
        g.stroke();
      }
      g.globalAlpha = 1;
    }
  }

  dispose() { this.root.remove(); }
}

/** Screen-space quest waypoint chevron, clamped to the viewport edge. */
export class Waypoint {
  constructor(parent) {
    this.root = el('div', 'waypoint', { parent });
    this.root.innerHTML = '<span class="wp-mark"></span><span class="wp-dist">0M</span>';
    this.distEl = this.root.querySelector('.wp-dist');
  }

  update(visible, x, y, dist, offscreen) {
    setClass(this.root, 'on', visible);
    if (!visible) return;
    setStyle(this.root, 'transform', `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%,-50%)`);
    setClass(this.root, 'edge', offscreen);
    setText(this.distEl, dist >= 1000 ? `${(dist / 1000).toFixed(2)}KM` : `${Math.round(dist)}M`);
  }

  dispose() { this.root.remove(); }
}
