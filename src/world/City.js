import * as THREE from 'three';
import { System } from '../engine/Engine.js';
import { makeRng, fbm2 } from '../engine/Assets.js';
import { GROUP } from '../engine/Physics.js';

/* ------------------------------------------------------------------------- *
 * Contract constants. Crowd / Traffic / Props / Neon read these through
 * ctx.city — do not rename or change their meaning.
 * ------------------------------------------------------------------------- */
const BLOCK = 46;              // buildable block footprint
const ROAD = 16;               // road corridor width (kerb-to-kerb + verges)
const CELL = BLOCK + ROAD;     // 62
const GRID = 7;                // GRID x GRID blocks
const HALF = (GRID * CELL) / 2;
/** Origin shift so the open plaza block (GRID>>1, GRID>>1) is centred on 0,0 —
 *  the player spawns there, and the road grid lines up with the blocks. */
const BASE = -HALF - 8;
const BOFF = ROAD + BLOCK / 2; // block centre offset inside a cell

export const FLOOR_H = 3.55;   // storey height, everything snaps to this
export const WINDOW_M = 2.35;  // pane pitch
const ATLAS = 32;              // window atlas is ATLAS x ATLAS panes
const CONC_S = 4.5;            // metres per concrete texture repeat
const SIDEWALK_H = 0.185;      // kerb height (player autostep is 0.42)
const SIDEWALK_PAD = 2.5;      // sidewalk overhang beyond the block footprint

/* ------------------------------------------------------------------------- *
 * MeshBuilder — accumulates raw arrays for one material, then bakes a single
 * BufferGeometry. Far cheaper at boot than building thousands of tiny
 * BufferGeometries and calling mergeGeometries on them, and it lets every
 * surface carry a vertex colour so one merged mesh still reads as many
 * different buildings.
 *
 * Exported because Facades.js (also part of the world-geometry pass) uses it.
 * It is a pure geometry utility, not a System reference.
 * ------------------------------------------------------------------------- */
export class MeshBuilder {
  constructor() {
    this.p = []; this.n = []; this.t = []; this.c = []; this.i = [];
  }

  get empty() { return this.i.length === 0; }

  /**
   * a,b,c,d in CCW order seen from the front face. `uv` is 8 numbers.
   * `colA` colours vertices a,b; `colB` (optional) colours c,d — for walls
   * that gives a free vertical grime gradient.
   */
  quad(a, b, c, d, uv, colA, colB = colA) {
    const base = this.p.length / 3;
    const ax = b[0] - a[0], ay = b[1] - a[1], az = b[2] - a[2];
    const bx = d[0] - a[0], by = d[1] - a[1], bz = d[2] - a[2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const P = this.p, N = this.n, T = this.t, C = this.c;
    const vs = [a, b, c, d];
    const cs = [colA, colA, colB, colB];
    for (let k = 0; k < 4; k++) {
      P.push(vs[k][0], vs[k][1], vs[k][2]);
      N.push(nx, ny, nz);
      T.push(uv[k * 2], uv[k * 2 + 1]);
      C.push(cs[k][0], cs[k][1], cs[k][2]);
    }
    this.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** Convex polygon face, fan-triangulated. pts are [x,y,z]; uv per point. */
  face(pts, uv, col) {
    const base = this.p.length / 3;
    const a = pts[0], b = pts[1], c = pts[2];
    const ax = b[0] - a[0], ay = b[1] - a[1], az = b[2] - a[2];
    const bx = c[0] - a[0], by = c[1] - a[1], bz = c[2] - a[2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (let k = 0; k < pts.length; k++) {
      this.p.push(pts[k][0], pts[k][1], pts[k][2]);
      this.n.push(nx, ny, nz);
      this.t.push(uv[k * 2], uv[k * 2 + 1]);
      this.c.push(col[0], col[1], col[2]);
    }
    for (let k = 1; k < pts.length - 1; k++) this.i.push(base, base + k, base + k + 1);
  }

  /** Axis-aligned box by centre + half extents. */
  box(cx, cy, cz, hx, hy, hz, col, s = CONC_S, colTop = col) {
    const x0 = cx - hx, x1 = cx + hx;
    const y0 = cy - hy, y1 = cy + hy;
    const z0 = cz - hz, z1 = cz + hz;
    const u = (v) => v / s;
    // +X / -X
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1],
      [u(z1), u(y0), u(z0), u(y0), u(z0), u(y1), u(z1), u(y1)], col, colTop);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0],
      [u(z0), u(y0), u(z1), u(y0), u(z1), u(y1), u(z0), u(y1)], col, colTop);
    // +Z / -Z
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
      [u(x0), u(y0), u(x1), u(y0), u(x1), u(y1), u(x0), u(y1)], col, colTop);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0],
      [u(x1), u(y0), u(x0), u(y0), u(x0), u(y1), u(x1), u(y1)], col, colTop);
    // +Y / -Y
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0],
      [u(x0), u(z1), u(x1), u(z1), u(x1), u(z0), u(x0), u(z0)], colTop);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
      [u(x0), u(z0), u(x1), u(z0), u(x1), u(z1), u(x0), u(z1)], col);
  }

  /** Flat horizontal quad (y up) from an XZ rect. */
  slab(x0, z0, x1, z1, y, col, s = CONC_S) {
    this.quad([x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0],
      [x0 / s, z1 / s, x1 / s, z1 / s, x1 / s, z0 / s, x0 / s, z0 / s], col);
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

/* ---- wall frame helpers, shared with Facades.js -------------------------- */

/**
 * Build a wall frame for footprint edge a->b with the outward normal chosen to
 * point away from `cx,cz` (the volume centroid). The tangent is oriented so
 * that the natural quad winding (s0,y0)->(s1,y0)->(s1,y1)->(s0,y1) faces +n.
 */
export function makeWall(ax, az, bx, bz, cx, cz) {
  const ex = bx - ax, ez = bz - az;
  const len = Math.hypot(ex, ez) || 1e-6;
  let nx = ez / len, nz = -ex / len;
  const mx = (ax + bx) / 2, mz = (az + bz) / 2;
  const dIn = (mx - cx) ** 2 + (mz - cz) ** 2;
  const dOut = (mx + nx - cx) ** 2 + (mz + nz - cz) ** 2;
  if (dOut < dIn) { nx = -nx; nz = -nz; }
  const tx = nz, tz = -nx;
  const flip = ex * tx + ez * tz < 0;
  return {
    ox: flip ? bx : ax, oz: flip ? bz : az,
    tx, tz, nx, nz, len, mx, mz,
  };
}

/** Point on a wall: `s` along the tangent, `y` up, `off` along the normal. */
export function PT(w, s, y, off) {
  return [w.ox + w.tx * s + w.nx * off, y, w.oz + w.tz * s + w.nz * off];
}

const TINTS = [
  [0.66, 0.68, 0.74], [0.60, 0.57, 0.53], [0.50, 0.55, 0.60],
  [0.58, 0.50, 0.45], [0.44, 0.48, 0.52], [0.70, 0.67, 0.61],
  [0.52, 0.56, 0.54], [0.63, 0.60, 0.66],
];

/** Vertical grime gradient — buildings are filthy at street level. */
function shade(t, y, k = 1) {
  const g = 0.40 + 0.60 * (1 - Math.exp(-Math.max(0, y) / 12));
  const s = g * k;
  return [t[0] * s, t[1] * s, t[2] * s];
}

const rectPoly = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

function chamferPoly(x0, z0, x1, z1, c) {
  const w = x1 - x0, d = z1 - z0;
  const cc = Math.min(c, w * 0.35, d * 0.35);
  return [
    [x0 + cc, z0], [x1 - cc, z0], [x1, z0 + cc], [x1, z1 - cc],
    [x1 - cc, z1], [x0 + cc, z1], [x0, z1 - cc], [x0, z0 + cc],
  ];
}

function polyBounds(poly) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of poly) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < z0) z0 = p[1];
    if (p[1] > z1) z1 = p[1];
  }
  return { x0, z0, x1, z1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 };
}

/* ------------------------------------------------------------------------- *
 * City
 * ------------------------------------------------------------------------- */

/**
 * Procedural megacity block generator.
 *
 * Produces the coarse massing (setbacks, podium+tower, L-plans, chamfered
 * corners, crowns, spires), the facade shell with real recessed window bands
 * and shopfront bays, and the street surface (kerbs, markings, crossings,
 * tram rails, manholes). Everything lands in a handful of merged meshes.
 *
 * Fine detail props (ledges, balconies, AC units, fire escapes, awnings,
 * shutters, roof plant, cables) are added on top by Facades.js, which consumes
 * the wall / bay / anchor metadata published here.
 *
 * ctx.city contract:
 *   blockSize, roadWidth, cell, grid, extent, buildings, streets, isOnRoad,
 *   group                                            — original, unchanged
 * added by this pass (documented for downstream systems):
 *   origin        {x,z}  world position of grid cell (0,0)'s corner
 *   sidewalkH     number, top of the kerb in world Y
 *   floorH        number, storey height everything snaps to
 *   lots          [{x0,z0,x1,z1,gx,gz,vacant,building}]
 *   alleys        [{x0,z0,x1,z1,axis}] walkable cut-throughs inside blocks
 *   volumes       [{poly,y0,y1,building}] coarse massing boxes (colliders)
 *   walls         [{ox,oz,tx,tz,nx,nz,len,y0,y1,street,alley,ground,bays,
 *                   building,tint}] every exterior facade plane
 *   roofs         [{poly,y,building,area}] flat roof decks, for roof clutter
 *   facadeAnchors [{position,normal,width,height,floor}] flat facade patches
 *                 suitable for mounting signage/props (Neon, Props)
 *   materials     {concrete,window,metal,street,sidewalk,paint} shared mats
 *   isBlocked(x,z) true when XZ is inside a building lot
 */
export class City extends System {
  static id = 'city';
  order = 40;

  constructor({ seed = 20771 } = {}) {
    super();
    this.seed = seed;
    this.buildings = [];
    this.streets = [];
    this.lots = [];
    this.alleys = [];
    this.volumes = [];
    this.walls = [];
    this.roofs = [];
    this.facadeAnchors = [];
    this.group = new THREE.Group();
    this.group.name = 'City';
    this._materials = [];
    this._disposables = [];
  }

  async init(ctx) {
    this.ctx = ctx;
    const rng = makeRng(this.seed);
    ctx.scene.add(this.group);

    this._buildMaterials(ctx.sys.assets);
    this._layout(rng);
    this._buildGround(ctx, rng);
    this._buildStreetDetail(ctx, rng);
    this._buildBuildings(ctx, rng);

    ctx.city = {
      blockSize: BLOCK,
      roadWidth: ROAD,
      cell: CELL,
      grid: GRID,
      extent: GRID * CELL,
      buildings: this.buildings,
      streets: this.streets,
      /** True when a world-space XZ point is on a road (not inside a block). */
      isOnRoad: (x, z) => this._isOnRoad(x, z),
      group: this.group,

      /* --- added fields, see class doc --- */
      origin: { x: BASE, z: BASE },
      sidewalkH: SIDEWALK_H,
      floorH: FLOOR_H,
      lots: this.lots,
      alleys: this.alleys,
      volumes: this.volumes,
      walls: this.walls,
      roofs: this.roofs,
      facadeAnchors: this.facadeAnchors,
      materials: {
        concrete: this.concreteMat,
        window: this.windowMat,
        metal: this.metalMat,
        street: this.streetMat,
        sidewalk: this.sidewalkMat,
        paint: this.paintMat,
      },
      isBlocked: (x, z) => this._isBlocked(x, z),
    };
    ctx.events.emit('city:ready', ctx.city);
  }

  /* ---------------------------------------------------------------- */
  /* Materials                                                         */
  /* ---------------------------------------------------------------- */

  _buildMaterials(assets) {
    // Concrete: mid-value so the weak moonlight still resolves form. Vertex
    // colour does the per-building tint and the street-level grime gradient,
    // so this map only carries surface break-up.
    const concrete = assets.canvasTexture('conc', 512, (c, s) => {
      const img = c.createImageData(s, s);
      const d = img.data;
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          const n = fbm2(x / 24, y / 24, 5) * 0.5 + 0.5;
          const fine = fbm2(x / 3.5, y / 3.5, 2) * 0.5 + 0.5;
          const streak = fbm2(x / 5, y / 160, 3) * 0.5 + 0.5;
          const v = 108 + n * 54 + fine * 26 - streak * 34;
          const i = (y * s + x) * 4;
          d[i] = v * 0.97; d[i + 1] = v; d[i + 2] = v * 1.06; d[i + 3] = 255;
        }
      }
      c.putImageData(img, 0, 0);
      // Precast panel seams, and a scatter of stains / patch repairs.
      c.strokeStyle = 'rgba(0,0,0,0.40)';
      c.lineWidth = 2;
      for (let i = 0; i <= s; i += 128) {
        c.beginPath(); c.moveTo(i, 0); c.lineTo(i, s); c.stroke();
        c.beginPath(); c.moveTo(0, i); c.lineTo(s, i); c.stroke();
      }
      const r = makeRng(77);
      for (let k = 0; k < 90; k++) {
        c.globalAlpha = 0.05 + r() * 0.16;
        c.fillStyle = r() > 0.5 ? '#000000' : '#5a5348';
        const w = 8 + r() * 90;
        c.fillRect(r() * s, r() * s, w, w * (0.15 + r() * 1.4));
      }
      c.globalAlpha = 1;
    }, { repeat: 1 });

    const concRough = assets.dataTexture('conc-rough', 256, (x, y, out) => {
      const n = fbm2(x / 18, y / 18, 4) * 0.5 + 0.5;
      const v = 165 + n * 78;
      out[0] = out[1] = out[2] = v;
    });

    this.concreteMat = new THREE.MeshStandardMaterial({
      map: concrete,
      roughnessMap: concRough,
      roughness: 0.94,
      metalness: 0.05,
      vertexColors: true,
    });

    // Window atlas: ATLAS x ATLAS panes. Each pane owns its own cell so a
    // recessed facade panel can map straight onto one cell (or run
    // continuously across several for ribbon glazing).
    const winTex = assets.canvasTexture('winatlas', 1024, (c, s) => {
      const rng = makeRng(4242);
      const step = s / ATLAS;
      c.fillStyle = '#05060b';
      c.fillRect(0, 0, s, s);
      const warm = ['#ffca7a', '#ffb46a', '#fff0c8', '#ffdca0'];
      const cold = ['#bfe4ff', '#8ff0ff', '#a8c8ff', '#dff6ff'];
      const odd = ['#ff7ac0', '#7affc0', '#ff5f5f', '#c58bff'];
      for (let row = 0; row < ATLAS; row++) {
        // Each row is a "floor": pick an occupancy + palette so whole storeys
        // read consistently instead of looking like TV static.
        const occ = 0.16 + rng() * 0.72;
        const mood = rng();
        const pal = mood < 0.52 ? warm : mood < 0.88 ? cold : odd;
        const blinds = rng() < 0.3;
        for (let col = 0; col < ATLAS; col++) {
          const px = col * step, py = row * step;
          // Dark reveal margin baked into every cell reads as a mullion.
          c.fillStyle = '#04050a';
          c.fillRect(px, py, step, step);
          const ix = px + step * 0.10, iy = py + step * 0.10;
          const iw = step * 0.80, ih = step * 0.80;
          if (rng() > occ) {
            c.fillStyle = '#0a0d16';
            c.fillRect(ix, iy, iw, ih);
            continue;
          }
          c.globalAlpha = 0.32 + rng() * 0.68;
          c.fillStyle = pal[(rng() * pal.length) | 0];
          c.fillRect(ix, iy, iw, ih);
          if (blinds) {
            c.globalAlpha = 0.55;
            c.fillStyle = '#000000';
            const n = 3 + ((rng() * 3) | 0);
            for (let b = 0; b < n; b++) {
              c.fillRect(ix, iy + (ih * (b + 0.2)) / n, iw, ih / (n * 3.4));
            }
          }
          // Occasional silhouette in the window, and blown-out panes for bloom.
          if (rng() > 0.9) {
            c.globalAlpha = 0.8;
            c.fillStyle = '#000000';
            c.fillRect(ix + iw * (0.2 + rng() * 0.4), iy + ih * 0.35, iw * 0.16, ih * 0.65);
          }
          if (rng() > 0.93) {
            c.globalAlpha = 1;
            c.fillStyle = pal[(rng() * pal.length) | 0];
            c.fillRect(ix, iy, iw, ih);
          }
          c.globalAlpha = 1;
        }
      }
    }, { repeat: 1 });

    this.windowMat = new THREE.MeshStandardMaterial({
      color: 0x0a0e18,
      emissiveMap: winTex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 2.6,
      roughness: 0.16,
      metalness: 0.72,
      vertexColors: true,
    });

    // Dark painted / galvanised metal for ducts, rails, shutters, plant.
    const metal = assets.canvasTexture('metal', 256, (c, s) => {
      const img = c.createImageData(s, s);
      const d = img.data;
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          const n = fbm2(x / 10, y / 10, 4) * 0.5 + 0.5;
          const rust = Math.max(0, fbm2(x / 30, y / 30, 3));
          const v = 78 + n * 46;
          const i = (y * s + x) * 4;
          d[i] = v * (1 + rust * 0.5); d[i + 1] = v * (1 - rust * 0.1); d[i + 2] = v * (1 - rust * 0.35); d[i + 3] = 255;
        }
      }
      c.putImageData(img, 0, 0);
    }, { repeat: 1 });

    this.metalMat = new THREE.MeshStandardMaterial({
      map: metal,
      color: 0x9aa2ad,
      roughness: 0.58,
      metalness: 0.78,
      vertexColors: true,
    });

    // Street: wet asphalt, low roughness in the puddles so neon smears.
    const asphalt = assets.canvasTexture('asphalt', 1024, (c, s) => {
      const img = c.createImageData(s, s);
      const d = img.data;
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          const n = fbm2(x / 6, y / 6, 4) * 0.5 + 0.5;
          const patch = fbm2(x / 80, y / 80, 3) * 0.5 + 0.5;
          const v = 26 + n * 24 + patch * 20;
          const i = (y * s + x) * 4;
          d[i] = v; d[i + 1] = v * 1.03; d[i + 2] = v * 1.16; d[i + 3] = 255;
        }
      }
      c.putImageData(img, 0, 0);
      const r = makeRng(311);
      c.strokeStyle = 'rgba(0,0,0,0.5)';
      for (let k = 0; k < 60; k++) {
        c.lineWidth = 1 + r() * 2;
        c.beginPath();
        let x = r() * s, y = r() * s;
        c.moveTo(x, y);
        for (let seg = 0; seg < 5; seg++) {
          x += (r() - 0.5) * 90; y += (r() - 0.5) * 90;
          c.lineTo(x, y);
        }
        c.stroke();
      }
    }, { repeat: 46 });

    const wetRough = assets.dataTexture('asphalt-rough', 512, (x, y, out) => {
      const puddle = fbm2(x / 50, y / 50, 4) * 0.5 + 0.5;
      const grain = fbm2(x / 5, y / 5, 3) * 0.5 + 0.5;
      const wet = Math.pow(Math.max(0, puddle - 0.42) / 0.58, 0.65);
      const r = THREE.MathUtils.lerp(70 + grain * 95, 8, wet);
      out[0] = out[1] = out[2] = r;
    });
    wetRough.repeat.set(9, 9);

    this.streetMat = new THREE.MeshStandardMaterial({
      map: asphalt,
      roughnessMap: wetRough,
      roughness: 1.0,
      metalness: 0.5,
      color: 0x99a3b6,
    });

    // Sidewalk paving with slab joints + a wet sheen.
    const paving = assets.canvasTexture('paving', 512, (c, s) => {
      const img = c.createImageData(s, s);
      const d = img.data;
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          const n = fbm2(x / 16, y / 16, 4) * 0.5 + 0.5;
          const stain = Math.max(0, fbm2(x / 55, y / 55, 3));
          const v = 74 + n * 40 - stain * 30;
          const i = (y * s + x) * 4;
          d[i] = v * 0.98; d[i + 1] = v; d[i + 2] = v * 1.08; d[i + 3] = 255;
        }
      }
      c.putImageData(img, 0, 0);
      c.strokeStyle = 'rgba(0,0,0,0.55)';
      c.lineWidth = 3;
      const n = 4;
      for (let i = 0; i <= n; i++) {
        const p = (i * s) / n;
        c.beginPath(); c.moveTo(p, 0); c.lineTo(p, s); c.stroke();
        c.beginPath(); c.moveTo(0, p); c.lineTo(s, p); c.stroke();
      }
    }, { repeat: 1 });

    this.sidewalkMat = new THREE.MeshStandardMaterial({
      map: paving,
      roughnessMap: wetRough,
      roughness: 0.9,
      metalness: 0.3,
      vertexColors: true,
    });

    // Worn road paint. Slightly emissive so it catches the eye at night.
    this.paintMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.7,
      metalness: 0.1,
      vertexColors: true,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    });

    this._materials.push(
      this.concreteMat, this.windowMat, this.metalMat,
      this.streetMat, this.sidewalkMat, this.paintMat,
    );
  }

  /* ---------------------------------------------------------------- */
  /* Layout                                                            */
  /* ---------------------------------------------------------------- */

  _layout(rng) {
    const mid = GRID >> 1;
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const cx = BASE + gx * CELL + BOFF;
        const cz = BASE + gz * CELL + BOFF;
        const isPlaza = gx === mid && gz === mid;
        this.streets.push({ gx, gz, cx, cz, isPlaza });
        if (isPlaza) continue;

        // Irregular block outline: each side pulls back a different amount, so
        // the street wall steps in and out instead of being a perfect grid.
        const x0 = cx - BLOCK / 2 + rng() * 3.6;
        const x1 = cx + BLOCK / 2 - rng() * 3.6;
        const z0 = cz - BLOCK / 2 + rng() * 3.6;
        const z1 = cz + BLOCK / 2 - rng() * 3.6;

        const dist = Math.min(1, Math.hypot(gx - mid, gz - mid) / (GRID / 2));
        const lots = this._subdivide(x0, z0, x1, z1, rng);
        for (const lot of lots) {
          lot.gx = gx; lot.gz = gz;
          lot.vacant = lots.length > 1 && rng() < 0.07;
          this.lots.push(lot);
        }
        for (const lot of lots) {
          if (lot.vacant) continue;
          this._makeBuilding(lot, rng, dist);
        }
      }
    }
  }

  /**
   * Recursive BSP with a physical gap left at every cut — those gaps become
   * walkable alleys. The first cut always spans the whole block so every block
   * has at least one cut-through.
   */
  _subdivide(x0, z0, x1, z1, rng) {
    const out = [];
    const rec = (r, depth) => {
      const w = r.x1 - r.x0, d = r.z1 - r.z0;
      const split = depth === 0
        ? Math.max(w, d) > 24
        : depth < 4 && Math.max(w, d) > 20 && rng() < 0.78;
      if (!split) { out.push(r); return; }
      const gap = 2.6 + rng() * 2.6;
      const alongX = w >= d ? rng() < 0.85 : rng() < 0.15;
      const span = alongX ? w : d;
      const t = 0.3 + rng() * 0.4;
      const cut = (alongX ? r.x0 : r.z0) + span * t;
      const lo = cut - gap / 2, hi = cut + gap / 2;
      const minSide = 8.5;
      if (alongX) {
        if (lo - r.x0 < minSide || r.x1 - hi < minSide) { out.push(r); return; }
        this.alleys.push({ x0: lo, z0: r.z0, x1: hi, z1: r.z1, axis: 'z' });
        rec({ x0: r.x0, z0: r.z0, x1: lo, z1: r.z1 }, depth + 1);
        rec({ x0: hi, z0: r.z0, x1: r.x1, z1: r.z1 }, depth + 1);
      } else {
        if (lo - r.z0 < minSide || r.z1 - hi < minSide) { out.push(r); return; }
        this.alleys.push({ x0: r.x0, z0: lo, x1: r.x1, z1: hi, axis: 'x' });
        rec({ x0: r.x0, z0: r.z0, x1: r.x1, z1: lo }, depth + 1);
        rec({ x0: r.x0, z0: hi, x1: r.x1, z1: r.z1 }, depth + 1);
      }
    };
    rec({ x0, z0, x1, z1 }, 0);
    return out;
  }

  /** Choose a massing archetype for a lot and emit its stack of volumes. */
  _makeBuilding(lot, rng, dist) {
    const w = lot.x1 - lot.x0, d = lot.z1 - lot.z0;
    const cx = (lot.x0 + lot.x1) / 2, cz = (lot.z0 + lot.z1) / 2;

    const baseH = THREE.MathUtils.lerp(104, 24, dist) * (0.40 + rng() * 1.05);
    let floors = Math.max(2, Math.round(baseH / FLOOR_H));
    if (rng() < 0.06) floors = Math.round(floors * (1.5 + rng() * 0.9));
    floors = Math.min(floors, 62);
    const h = floors * FLOOR_H;

    const b = {
      x: cx, z: cz, w, d, h,           // contract shape, unchanged
      floors,
      tint: TINTS[(rng() * TINTS.length) | 0],
      rowBase: (rng() * ATLAS) | 0,
      colBase: (rng() * ATLAS) | 0,
      uo: rng() * 40,
      volumes: [],
      lot,
    };
    lot.building = b;
    const bi = this.buildings.length;
    this.buildings.push(b);

    const push = (poly, y0, y1) => {
      const v = { poly, y0, y1, building: bi };
      b.volumes.push(v);
      this.volumes.push(v);
      return v;
    };

    const shrink = (r, k) => ({
      x0: r.x0 + k, z0: r.z0 + k, x1: r.x1 - k, z1: r.z1 - k,
    });
    const base = { x0: lot.x0, z0: lot.z0, x1: lot.x1, z1: lot.z1 };

    // Corner lots get a chamfer — one of the strongest cheap silhouette reads.
    const corner = rng() < 0.32 ? 1.6 + rng() * 2.6 : 0;
    const poly = (r) => (corner
      ? chamferPoly(r.x0, r.z0, r.x1, r.z1, corner)
      : rectPoly(r.x0, r.z0, r.x1, r.z1));

    const pick = rng();
    let type;
    if (floors <= 5) type = pick < 0.6 ? 'slab' : 'lshape';
    else if (floors <= 13) type = pick < 0.32 ? 'podium' : pick < 0.6 ? 'slab' : pick < 0.82 ? 'lshape' : 'setback';
    else type = pick < 0.34 ? 'setback' : pick < 0.58 ? 'podium' : pick < 0.8 ? 'ziggurat' : 'twin';

    if (Math.min(w, d) < 15 && (type === 'twin' || type === 'podium')) type = 'setback';

    b.type = type;

    if (type === 'slab') {
      push(poly(base), 0, h);
    } else if (type === 'lshape') {
      // Two overlapping wings; the notch reads as a real plan, not a box.
      const horiz = rng() < 0.5;
      const k = 0.42 + rng() * 0.22;
      const h2 = Math.max(2, Math.round(floors * (0.55 + rng() * 0.4))) * FLOOR_H;
      if (horiz) {
        const zm = lot.z0 + d * k;
        push(rectPoly(lot.x0, lot.z0, lot.x1, zm), 0, h);
        push(rectPoly(lot.x0, zm - 0.4, lot.x0 + w * (0.4 + rng() * 0.25), lot.z1), 0, h2);
      } else {
        const xm = lot.x0 + w * k;
        push(rectPoly(lot.x0, lot.z0, xm, lot.z1), 0, h);
        push(rectPoly(xm - 0.4, lot.z0, lot.x1, lot.z0 + d * (0.4 + rng() * 0.25)), 0, h2);
      }
    } else if (type === 'podium') {
      const pf = 2 + ((rng() * 4) | 0);
      const py = pf * FLOOR_H;
      push(poly(base), 0, py);
      const tw = w * (0.5 + rng() * 0.28), td = d * (0.5 + rng() * 0.28);
      const ox = lot.x0 + (w - tw) * rng();
      const oz = lot.z0 + (d - td) * rng();
      const tr = { x0: ox, z0: oz, x1: ox + tw, z1: oz + td };
      push(poly(tr), py, Math.max(py + FLOOR_H * 3, h));
    } else if (type === 'twin') {
      const pf = 2 + ((rng() * 3) | 0);
      const py = pf * FLOOR_H;
      push(poly(base), 0, py);
      const alongX = w >= d;
      const g = 3.2 + rng() * 3;
      if (alongX) {
        const hw = (w - g) / 2;
        push(rectPoly(lot.x0 + 1.5, lot.z0 + 2, lot.x0 + hw, lot.z1 - 2), py, h);
        push(rectPoly(lot.x1 - hw, lot.z0 + 2.5, lot.x1 - 1.5, lot.z1 - 2.5), py, h * (0.7 + rng() * 0.3));
      } else {
        const hd = (d - g) / 2;
        push(rectPoly(lot.x0 + 2, lot.z0 + 1.5, lot.x1 - 2, lot.z0 + hd), py, h);
        push(rectPoly(lot.x0 + 2.5, lot.z1 - hd, lot.x1 - 2.5, lot.z1 - 1.5), py, h * (0.7 + rng() * 0.3));
      }
    } else {
      // setback / ziggurat: a stack of progressively smaller, offset volumes.
      const tiers = type === 'ziggurat' ? 4 + ((rng() * 3) | 0) : 2 + ((rng() * 2) | 0);
      let r = base;
      let y = 0;
      for (let i = 0; i < tiers; i++) {
        const frac = i === tiers - 1 ? 1 : (0.28 + rng() * 0.3);
        const top = i === tiers - 1 ? h : Math.min(h - FLOOR_H, y + Math.max(2, Math.round((h - y) * frac / FLOOR_H)) * FLOOR_H);
        if (top <= y + FLOOR_H) break;
        push(i === 0 ? poly(r) : rectPoly(r.x0, r.z0, r.x1, r.z1), y, top);
        y = top;
        const k = Math.min(Math.min(r.x1 - r.x0, r.z1 - r.z0) * 0.16, 2.2 + rng() * 2.4);
        const drift = (rng() - 0.5) * k * 0.8;
        r = shrink(r, k);
        r = { x0: r.x0 + drift, x1: r.x1 + drift, z0: r.z0 - drift, z1: r.z1 - drift };
        if (Math.min(r.x1 - r.x0, r.z1 - r.z0) < 7) break;
      }
    }

    // Massing may top out below the nominal height (a setback stack can run out
    // of footprint); republish the real height so downstream systems agree.
    b.h = b.volumes.reduce((m, v) => Math.max(m, v.y1), 0);
    b.floors = Math.max(1, Math.round(b.h / FLOOR_H));

    // Crown treatment on the topmost volume.
    const top = b.volumes.reduce((a, v) => (v.y1 > a.y1 ? v : a), b.volumes[0]);
    const tb = polyBounds(top.poly);
    const tw = tb.x1 - tb.x0, td = tb.z1 - tb.z0;
    const cr = rng();
    if (floors > 22 && cr < 0.34) {
      // Spire: tapered octagon + mast.
      const s0 = Math.min(tw, td) * 0.5;
      push(chamferPoly(tb.cx - s0 / 2, tb.cz - s0 / 2, tb.cx + s0 / 2, tb.cz + s0 / 2, s0 * 0.3), top.y1, top.y1 + 6 + rng() * 8);
      b.spire = { x: tb.cx, z: tb.cz, y: top.y1, r: s0 * 0.5, h: 14 + rng() * 26 };
    } else if (cr < 0.55) {
      // Stepped crown: two small setback boxes.
      let r = { x0: tb.x0, z0: tb.z0, x1: tb.x1, z1: tb.z1 };
      let y = top.y1;
      for (let i = 0; i < 2; i++) {
        const k = Math.min((r.x1 - r.x0) * 0.2, 2 + rng() * 2.5);
        r = shrink(r, k);
        if (Math.min(r.x1 - r.x0, r.z1 - r.z0) < 5) break;
        const hh = FLOOR_H * (1 + ((rng() * 2) | 0));
        push(rectPoly(r.x0, r.z0, r.x1, r.z1), y, y + hh);
        y += hh;
      }
    } else if (cr < 0.7 && Math.min(tw, td) > 12) {
      // Drum / plant enclosure.
      const s0 = Math.min(tw, td) * (0.42 + rng() * 0.2);
      push(chamferPoly(tb.cx - s0 / 2, tb.cz - s0 / 2, tb.cx + s0 / 2, tb.cz + s0 / 2, s0 * 0.42),
        top.y1, top.y1 + FLOOR_H * (1.2 + rng()));
    }
    if (floors > 14 && rng() < 0.5 && !b.spire) {
      b.mast = { x: tb.cx + (rng() - 0.5) * tw * 0.5, z: tb.cz + (rng() - 0.5) * td * 0.5, y: top.y1, h: 8 + rng() * 22 };
    }
  }

  /* ---------------------------------------------------------------- */
  /* Queries                                                           */
  /* ---------------------------------------------------------------- */

  _isOnRoad(x, z) {
    const lx = (((x - BASE) % CELL) + CELL) % CELL;
    const lz = (((z - BASE) % CELL) + CELL) % CELL;
    return lx < ROAD || lz < ROAD;
  }

  _isBlocked(x, z) {
    for (const l of this.lots) {
      if (!l.vacant && x >= l.x0 && x <= l.x1 && z >= l.z0 && z <= l.z1) return true;
    }
    return false;
  }

  /* ---------------------------------------------------------------- */
  /* Ground: roads, sidewalks, kerbs                                   */
  /* ---------------------------------------------------------------- */

  _buildGround(ctx, rng) {
    const extent = GRID * CELL;
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(extent * 2.4, extent * 2.4, 1, 1),
      this.streetMat,
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(BASE + extent / 2, 0, BASE + extent / 2);
    ground.receiveShadow = true;
    ground.name = 'Roadbed';
    this.group.add(ground);
    ctx.sys.physics.addStaticBox(
      new THREE.Vector3(BASE + extent / 2, -0.5, BASE + extent / 2),
      new THREE.Vector3(extent * 1.2, 0.5, extent * 1.2),
    );

    // Sidewalk slab + kerb faces per block. One merged mesh, vertex-coloured so
    // the kerb nosing reads lighter than the paving.
    const mb = new MeshBuilder();
    const top = [0.86, 0.88, 0.92];
    const nose = [1.18, 1.18, 1.22];
    const side = [0.58, 0.60, 0.66];
    for (const s of this.streets) {
      const hw = BLOCK / 2 + SIDEWALK_PAD;
      const x0 = s.cx - hw, x1 = s.cx + hw, z0 = s.cz - hw, z1 = s.cz + hw;
      const y = SIDEWALK_H;
      // Paving deck, split into a nosing strip so the kerb edge catches light.
      const n = 0.34;
      mb.slab(x0 + n, z0 + n, x1 - n, z1 - n, y, top, 3.0);
      mb.slab(x0, z0, x1, z0 + n, y, nose, 3.0);
      mb.slab(x0, z1 - n, x1, z1, y, nose, 3.0);
      mb.slab(x0, z0 + n, x0 + n, z1 - n, y, nose, 3.0);
      mb.slab(x1 - n, z0 + n, x1, z1 - n, y, nose, 3.0);
      // Kerb faces.
      const face = (ax, az, bx, bz) => {
        const w = makeWall(ax, az, bx, bz, s.cx, s.cz);
        mb.quad(PT(w, 0, 0, 0), PT(w, w.len, 0, 0), PT(w, w.len, y, 0), PT(w, 0, y, 0),
          [0, 0, w.len / 2.4, 0, w.len / 2.4, y / 2.4, 0, y / 2.4], side, nose);
      };
      face(x0, z0, x1, z0);
      face(x1, z0, x1, z1);
      face(x1, z1, x0, z1);
      face(x0, z1, x0, z0);

      ctx.sys.physics.addStaticBox(
        new THREE.Vector3(s.cx, y / 2, s.cz),
        new THREE.Vector3(hw, y / 2, hw),
      );
    }
    const walk = new THREE.Mesh(mb.build(), this.sidewalkMat);
    walk.receiveShadow = true;
    walk.name = 'Sidewalks';
    this.group.add(walk);
    this._disposables.push(walk.geometry);
  }

  /* ---------------------------------------------------------------- */
  /* Street furniture baked into the surface                           */
  /* ---------------------------------------------------------------- */

  _buildStreetDetail(ctx, rng) {
    const extent = GRID * CELL;
    const paint = new MeshBuilder();
    const y = 0.014;
    const white = [0.72, 0.74, 0.76];
    const yellow = [0.78, 0.66, 0.28];
    const dark = [0.16, 0.17, 0.2];

    const stripe = (x0, z0, x1, z1, col) => paint.slab(x0, z0, x1, z1, y, col, 1);

    // Roads run along the low edge of every cell: local [0, ROAD).
    for (let i = 0; i <= GRID; i++) {
      const rx = BASE + i * CELL;          // road corridor start, X axis roads
      const cxm = rx + ROAD / 2;
      const z0 = BASE - CELL, z1 = BASE + extent + CELL;

      // Gutter shading either side of the carriageway (road surface is the
      // 11 m strip between the two facing kerbs).
      stripe(rx + 2.6, z0, rx + 3.3, z1, dark);
      stripe(rx + ROAD - 3.3, z0, rx + ROAD - 2.6, z1, dark);
      // Lane edges.
      stripe(rx + 3.4, z0, rx + 3.65, z1, white);
      stripe(rx + ROAD - 3.65, z0, rx + ROAD - 3.4, z1, white);
      // Dashed centre line.
      for (let z = z0; z < z1; z += 8) stripe(cxm - 0.16, z, cxm + 0.16, z + 4.4, yellow);

      const rz = BASE + i * CELL;
      const czm = rz + ROAD / 2;
      const xa = BASE - CELL, xb = BASE + extent + CELL;
      stripe(xa, rz + 2.6, xb, rz + 3.3, dark);
      stripe(xa, rz + ROAD - 3.3, xb, rz + ROAD - 2.6, dark);
      stripe(xa, rz + 3.4, xb, rz + 3.65, white);
      stripe(xa, rz + ROAD - 3.65, xb, rz + ROAD - 3.4, white);
      for (let x = xa; x < xb; x += 8) stripe(x, czm - 0.16, x + 4.4, czm + 0.16, yellow);
    }

    // Zebra crossings + stop bars on every intersection approach.
    for (let i = 0; i <= GRID; i++) {
      for (let j = 0; j <= GRID; j++) {
        const rx = BASE + i * CELL, rz = BASE + j * CELL;
        for (let k = 0; k < 4; k++) {
          const along = k < 2;
          const off = k % 2 === 0 ? -3.4 : ROAD + 3.4;
          for (let s = 2.6; s < ROAD - 2.6; s += 1.5) {
            if (along) stripe(rx + s, rz + off - 1.5, rx + s + 0.72, rz + off + 1.5, white);
            else stripe(rx + off - 1.5, rz + s, rx + off + 1.5, rz + s + 0.72, white);
          }
        }
        // Stop bars.
        stripe(rx + 3.5, rz + ROAD + 5.2, rx + ROAD / 2 - 0.4, rz + ROAD + 5.9, white);
        stripe(rx + ROAD / 2 + 0.4, rz - 5.9, rx + ROAD - 3.5, rz - 5.2, white);
      }
    }
    const paintMesh = new THREE.Mesh(paint.build(), this.paintMat);
    paintMesh.name = 'RoadMarkings';
    paintMesh.receiveShadow = true;
    this.group.add(paintMesh);
    this._disposables.push(paintMesh.geometry);

    /* --- tram rails down the two central avenues --------------------- */
    const steel = new MeshBuilder();
    const railCol = [1.35, 1.38, 1.45];
    const sleeper = [0.34, 0.33, 0.32];
    const railAxis = (isX) => {
      const c = BASE + (GRID >> 1) * CELL + ROAD / 2;
      const a = BASE - CELL, b = BASE + extent + CELL;
      const gauge = 1.52;
      for (const g of [-gauge / 2, gauge / 2]) {
        if (isX) steel.box((a + b) / 2, 0.05, c + g, (b - a) / 2, 0.05, 0.05, railCol, 3);
        else steel.box(c + g, 0.05, (a + b) / 2, 0.05, 0.05, (b - a) / 2, railCol, 3);
      }
      for (let s = a; s < b; s += 2.4) {
        if (isX) steel.box(s, 0.015, c, 0.42, 0.03, 1.35, sleeper, 2);
        else steel.box(c, 0.015, s, 1.35, 0.03, 0.42, sleeper, 2);
      }
    };
    railAxis(true);
    railAxis(false);

    /* --- manholes and drain grates ---------------------------------- */
    const rr = makeRng(9110);
    for (let k = 0; k < 90; k++) {
      const x = BASE + rr() * extent, z = BASE + rr() * extent;
      if (!this._isOnRoad(x, z)) continue;
      const r = 0.38 + rr() * 0.12;
      steel.box(x, 0.02, z, r, 0.025, r, [0.5, 0.5, 0.52], 1.2);
      steel.box(x, 0.035, z, r * 0.78, 0.02, r * 0.78, [0.42, 0.43, 0.46], 0.6);
    }
    for (const s of this.streets) {
      const hw = BLOCK / 2 + SIDEWALK_PAD;
      for (let k = 0; k < 4; k++) {
        const t = -0.28 + rr() * 0.56;
        const px = k === 0 ? s.cx + hw * t : k === 1 ? s.cx + hw + 0.55 : k === 2 ? s.cx + hw * t : s.cx - hw - 0.55;
        const pz = k === 0 ? s.cz - hw - 0.55 : k === 1 ? s.cz + hw * t : k === 2 ? s.cz + hw + 0.55 : s.cz + hw * t;
        const along = k === 0 || k === 2;
        steel.box(px, 0.03, pz, along ? 0.55 : 0.22, 0.03, along ? 0.22 : 0.55, [0.36, 0.37, 0.4], 0.35);
      }
    }

    /* --- elevated transit viaduct across the plaza avenue ------------ */
    this._buildViaduct(ctx, steel, rng);

    const steelMesh = new THREE.Mesh(steel.build(), this.metalMat);
    steelMesh.name = 'StreetSteel';
    steelMesh.castShadow = true;
    steelMesh.receiveShadow = true;
    this.group.add(steelMesh);
    this._disposables.push(steelMesh.geometry);
  }

  _buildViaduct(ctx, mb, rng) {
    const extent = GRID * CELL;
    const z = BASE + (GRID >> 1) * CELL + ROAD / 2;
    const a = BASE - 20, b = BASE + extent + 20;
    const deckY = 13.2;
    const col = [0.52, 0.53, 0.58];
    const girder = [0.40, 0.42, 0.47];
    const rail = [1.2, 1.24, 1.3];

    // Deck slab + edge girders.
    mb.box((a + b) / 2, deckY, z, (b - a) / 2, 0.34, 4.6, col, 4);
    mb.box((a + b) / 2, deckY - 0.72, z - 4.4, (b - a) / 2, 0.68, 0.34, girder, 4);
    mb.box((a + b) / 2, deckY - 0.72, z + 4.4, (b - a) / 2, 0.68, 0.34, girder, 4);
    // Rails on the deck.
    mb.box((a + b) / 2, deckY + 0.4, z - 0.76, (b - a) / 2, 0.06, 0.06, rail, 3);
    mb.box((a + b) / 2, deckY + 0.4, z + 0.76, (b - a) / 2, 0.06, 0.06, rail, 3);
    // Balustrade posts.
    for (let s = a; s < b; s += 3.2) {
      mb.box(s, deckY + 0.95, z - 4.5, 0.09, 0.61, 0.09, girder, 1);
      mb.box(s, deckY + 0.95, z + 4.5, 0.09, 0.61, 0.09, girder, 1);
    }
    mb.box((a + b) / 2, deckY + 1.5, z - 4.5, (b - a) / 2, 0.07, 0.12, rail, 3);
    mb.box((a + b) / 2, deckY + 1.5, z + 4.5, (b - a) / 2, 0.07, 0.12, rail, 3);

    // Piers every ~21m, skipping anywhere they would land inside a lot.
    for (let x = a + 10; x < b; x += 21) {
      if (this._isBlocked(x, z)) continue;
      mb.box(x, deckY - 1.9, z, 1.05, 1.4, 1.05, col, 3);
      mb.box(x, (deckY - 3.3) / 2, z, 0.8, (deckY - 3.3) / 2, 0.8, col, 3);
      mb.box(x, 0.4, z, 1.25, 0.4, 1.25, col, 2);
      ctx.sys.physics.addStaticBox(
        new THREE.Vector3(x, (deckY - 3.3) / 2, z),
        new THREE.Vector3(0.8, (deckY - 3.3) / 2, 0.8),
      );
    }
    this.viaduct = { z, deckY, a, b };
  }

  /* ---------------------------------------------------------------- */
  /* Buildings                                                         */
  /* ---------------------------------------------------------------- */

  _buildBuildings(ctx, rng) {
    // One chunk per block cell, so three.js can frustum-cull the massing by
    // each mesh's own bounding sphere without paying a draw call per building.
    //
    // This was four map quadrants, which could not cull anything: the map is
    // GRID*CELL = 434m across, so a quadrant is a ~217m box and a street-level
    // frustum reaching 170m intersects two to four of them. All four always
    // drew — 249K triangles of massing, every frame, most of it behind the
    // player. A cell is 62m, which the frustum actually rejects.
    const CH = GRID * GRID;
    const conc = Array.from({ length: CH }, () => new MeshBuilder());
    const glass = Array.from({ length: CH }, () => new MeshBuilder());
    const cellIndex = (v) => Math.min(GRID - 1, Math.max(0, Math.floor((v - BASE) / CELL)));
    const chunkOf = (x, z) => cellIndex(z) * GRID + cellIndex(x);

    for (let bi = 0; bi < this.buildings.length; bi++) {
      const b = this.buildings[bi];
      const ci = chunkOf(b.x, b.z);
      this._buildBuilding(ctx, b, bi, conc[ci], glass[ci], rng);
    }

    // Vacant lots: a low site hoarding so the gap reads as a lot, not a hole.
    for (const l of this.lots) {
      if (!l.vacant) continue;
      const ci = chunkOf((l.x0 + l.x1) / 2, (l.z0 + l.z1) / 2);
      const cb = conc[ci];
      const col = [0.30, 0.31, 0.33];
      const hh = 1.15;
      cb.box((l.x0 + l.x1) / 2, SIDEWALK_H + hh / 2, l.z0 + 0.1, (l.x1 - l.x0) / 2, hh / 2, 0.1, col, 2.4);
      cb.box((l.x0 + l.x1) / 2, SIDEWALK_H + hh / 2, l.z1 - 0.1, (l.x1 - l.x0) / 2, hh / 2, 0.1, col, 2.4);
      cb.box(l.x0 + 0.1, SIDEWALK_H + hh / 2, (l.z0 + l.z1) / 2, 0.1, hh / 2, (l.z1 - l.z0) / 2, col, 2.4);
      cb.box(l.x1 - 0.1, SIDEWALK_H + hh / 2, (l.z0 + l.z1) / 2, 0.1, hh / 2, (l.z1 - l.z0) / 2, col, 2.4);
      cb.slab(l.x0, l.z0, l.x1, l.z1, SIDEWALK_H + 0.01, [0.22, 0.22, 0.24], 3);
    }

    this._buildPlaza(ctx, conc[chunkOf(0, 0)], glass[chunkOf(0, 0)], rng);
    this._buildSkybridges(conc, glass, rng, chunkOf);

    this.buildingMeshes = [];
    for (let i = 0; i < CH; i++) {
      if (!conc[i].empty) {
        const m = new THREE.Mesh(conc[i].build(), this.concreteMat);
        m.name = `Buildings${i}`;
        m.castShadow = true;
        m.receiveShadow = true;
        this.group.add(m);
        this.buildingMeshes.push(m);
        this._disposables.push(m.geometry);
      }
      if (!glass[i].empty) {
        const m = new THREE.Mesh(glass[i].build(), this.windowMat);
        m.name = `Glazing${i}`;
        // Glass sits inside the recess; it never needs to cast.
        m.receiveShadow = true;
        this.group.add(m);
        this._disposables.push(m.geometry);
      }
    }

    this._buildAnchors(rng);
  }

  _buildBuilding(ctx, b, bi, cb, wb, rng) {
    const tint = b.tint;

    for (const vol of b.volumes) {
      const bnd = polyBounds(vol.poly);
      // Coarse collider only — never one per detail prop.
      ctx.sys.physics.addStaticBox(
        new THREE.Vector3(bnd.cx, (vol.y0 + vol.y1) / 2 + SIDEWALK_H, bnd.cz),
        new THREE.Vector3((bnd.x1 - bnd.x0) / 2, (vol.y1 - vol.y0) / 2, (bnd.z1 - bnd.z0) / 2),
        { group: GROUP.STATIC },
      );

      const y0 = vol.y0 + SIDEWALK_H;
      const y1 = vol.y1 + SIDEWALK_H;
      const n = vol.poly.length;
      for (let e = 0; e < n; e++) {
        const p = vol.poly[e], q = vol.poly[(e + 1) % n];
        const W = makeWall(p[0], p[1], q[0], q[1], bnd.cx, bnd.cz);
        if (W.len < 0.9) continue;

        // Is there open space in front of this wall? Probe close in — alleys
        // are only ~2.6 m wide, so a long probe lands in the opposite lot and
        // would wrongly mark an alley facade as buried.
        const probeX = W.mx + W.nx * 1.15, probeZ = W.mz + W.nz * 1.15;
        const buried = this._isBlocked(probeX, probeZ) || this._insideSibling(b, vol, probeX, probeZ);
        const onRoad = !buried && !this._isBlocked(W.mx + W.nx * 6, W.mz + W.nz * 6);

        const wall = {
          ox: W.ox, oz: W.oz, tx: W.tx, tz: W.tz, nx: W.nx, nz: W.nz, len: W.len,
          mx: W.mx, mz: W.mz,
          y0, y1,
          street: !buried && onRoad,
          alley: !buried && !onRoad,
          ground: vol.y0 < 0.01,
          building: bi, tint, bays: null,
        };
        this.walls.push(wall);
        this._wallFace(cb, wb, W, wall, b, rng);
      }

      // Roof deck + parapet, but only where nothing sits directly on top.
      const covered = b.volumes.some((o) => o !== vol && Math.abs(o.y0 - vol.y1) < 0.02);
      const roofCol = shade([0.34, 0.35, 0.37], vol.y1, 1);
      const pts = vol.poly.map((p) => [p[0], y1, p[1]]);
      const uvs = [];
      for (const p of vol.poly) uvs.push(p[0] / CONC_S, p[1] / CONC_S);
      cb.face(pts, uvs, roofCol);
      if (!covered) {
        const ph = 0.85 + rng() * 0.8;
        const th = 0.34;
        for (let e = 0; e < n; e++) {
          const p = vol.poly[e], q = vol.poly[(e + 1) % n];
          const W = makeWall(p[0], p[1], q[0], q[1], bnd.cx, bnd.cz);
          if (W.len < 0.5) continue;
          const c0 = shade(tint, y1, 0.92), c1 = shade(tint, y1 + ph, 1.05);
          // outer
          cb.quad(PT(W, 0, y1, 0), PT(W, W.len, y1, 0), PT(W, W.len, y1 + ph, 0), PT(W, 0, y1 + ph, 0),
            [0, y1 / CONC_S, W.len / CONC_S, y1 / CONC_S, W.len / CONC_S, (y1 + ph) / CONC_S, 0, (y1 + ph) / CONC_S], c0, c1);
          // cap
          cb.quad(PT(W, 0, y1 + ph, 0), PT(W, W.len, y1 + ph, 0), PT(W, W.len, y1 + ph, -th), PT(W, 0, y1 + ph, -th),
            [0, 0, W.len / CONC_S, 0, W.len / CONC_S, th / CONC_S, 0, th / CONC_S], c1);
          // inner
          cb.quad(PT(W, W.len, y1, -th), PT(W, 0, y1, -th), PT(W, 0, y1 + ph, -th), PT(W, W.len, y1 + ph, -th),
            [0, y1 / CONC_S, W.len / CONC_S, y1 / CONC_S, W.len / CONC_S, (y1 + ph) / CONC_S, 0, (y1 + ph) / CONC_S], c0, c1);
        }
        const area = (bnd.x1 - bnd.x0) * (bnd.z1 - bnd.z0);
        this.roofs.push({ poly: vol.poly, y: y1, building: bi, area, bounds: bnd });
      }
    }

    // Spire / mast.
    if (b.spire) {
      const s = b.spire;
      const c = shade(tint, s.y, 1.1);
      const steps = 5;
      for (let i = 0; i < steps; i++) {
        const t0 = i / steps, t1 = (i + 1) / steps;
        const r0 = s.r * (1 - t0) * 0.55 + 0.25;
        const r1 = s.r * (1 - t1) * 0.55 + 0.25;
        const yA = s.y + SIDEWALK_H + s.h * t0, yB = s.y + SIDEWALK_H + s.h * t1;
        const rr = (r0 + r1) / 2;
        cb.box(s.x, (yA + yB) / 2, s.z, rr, (yB - yA) / 2, rr, c, 2);
      }
      cb.box(s.x, s.y + SIDEWALK_H + s.h + 3, s.z, 0.13, 3, 0.13, [1.0, 1.0, 1.05], 1);
    }
    if (b.mast) {
      const m = b.mast;
      const c = [0.5, 0.5, 0.54];
      cb.box(m.x, m.y + SIDEWALK_H + m.h / 2, m.z, 0.16, m.h / 2, 0.16, c, 1.5);
      for (let i = 0; i < 2; i++) {
        const yy = m.y + SIDEWALK_H + m.h * (0.55 + i * 0.24);
        cb.box(m.x, yy, m.z, 1.1 + i * 0.3, 0.07, 0.07, c, 1);
      }
    }
  }

  /** Cheap containment test against the other volumes of the same building. */
  _insideSibling(b, vol, x, z) {
    for (const o of b.volumes) {
      if (o === vol || o.y1 <= vol.y0 + 0.01 || o.y0 >= vol.y1 - 0.01) continue;
      const bd = polyBounds(o.poly);
      if (x > bd.x0 + 0.2 && x < bd.x1 - 0.2 && z > bd.z0 + 0.2 && z < bd.z1 - 0.2) return true;
    }
    return false;
  }

  /* ---------------------------------------------------------------- */
  /* Facade shell                                                      */
  /* ---------------------------------------------------------------- */

  /**
   * Emit one facade plane, floor by floor. Every floor is decomposed into
   * solid strips plus recessed openings; the mullions between panes are just
   * the gaps left between openings, so real geometric depth costs ~10 tris a
   * window. Detail drops with height so the budget goes where the player is.
   */
  _wallFace(cb, wb, W, wall, b, rng) {
    const L = W.len;
    const tint = b.tint;
    const uo = b.uo;
    const total = wall.y1 - wall.y0;
    const floors = Math.max(1, Math.round(total / FLOOR_H));
    const fh = total / floors;
    const margin = Math.min(0.75, L * 0.09);

    const solid = (s0, s1, ya, yb, off = 0, k = 1) => {
      if (s1 - s0 < 0.006 || yb - ya < 0.006) return;
      cb.quad(PT(W, s0, ya, off), PT(W, s1, ya, off), PT(W, s1, yb, off), PT(W, s0, yb, off),
        [(uo + s0) / CONC_S, ya / CONC_S, (uo + s1) / CONC_S, ya / CONC_S,
          (uo + s1) / CONC_S, yb / CONC_S, (uo + s0) / CONC_S, yb / CONC_S],
        shade(tint, ya, k), shade(tint, yb, k));
    };

    for (let f = 0; f < floors; f++) {
      const ya = wall.y0 + f * fh;
      const yb = ya + fh;

      // Detail tiers: 2 = mullioned panes (street level), 1 = ribbon recess,
      // 0 = flat panel. Buried walls never get more than a flat panel.
      let det;
      if (!wall.street && !wall.alley) det = 0;
      else if (wall.ground && f === 0) det = 3;
      else if (ya < 16 && (wall.street || wall.alley)) det = 2;
      else if (ya < 58) det = 1;
      else det = 1;
      if (L < 2.6) det = Math.min(det, 1);
      if (L < 1.4) det = 0;

      if (det === 0) { solid(0, L, ya, yb); continue; }

      const row = (b.rowBase + f * 5 + (wall.building % 3)) % ATLAS;

      if (det === 3) {
        // Ground floor: shopfront bays. Deep recesses, wide piers, a stall
        // riser under the glass and a fascia above for signage.
        const yt = Math.min(ya + 3.25, yb - 0.35);
        const usable = L - margin * 2;
        if (usable < 2.4 || yt - ya < 1.6) { solid(0, L, ya, yb); continue; }
        const nBays = Math.max(1, Math.round(usable / (4.6 + rng() * 1.8)));
        const pier = 0.72;
        const bw = (usable - pier * (nBays - 1)) / nBays;
        if (bw < 1.8) { solid(0, L, ya, yb); continue; }
        const bays = [];
        for (let k = 0; k < nBays; k++) {
          const s0 = margin + k * (bw + pier);
          const r = rng();
          const kind = wall.alley
            ? (r < 0.45 ? 'service' : r < 0.75 ? 'shutter' : 'door')
            : (r < 0.5 ? 'shop' : r < 0.7 ? 'shutter' : r < 0.86 ? 'door' : 'service');
          const isDoor = kind === 'door' || kind === 'service';
          const sill = isDoor ? 0.06 : 0.42 + rng() * 0.22;
          const depth = isDoor ? 0.95 + rng() * 0.5 : 0.55 + rng() * 0.45;
          const w0 = isDoor ? Math.min(bw, 1.9) : bw;
          const c0 = s0 + (bw - w0) / 2;
          bays.push({ s0: c0, s1: c0 + w0, yb: ya + sill, yt, depth, kind });
        }
        wall.bays = bays;

        // Solids: fascia above, piers between, stall risers under the glass.
        solid(0, L, yt, yb, 0, 0.85);
        let prev = 0;
        for (const bay of bays) {
          if (bay.s0 > prev) solid(prev, bay.s0, ya, yt, 0, 0.8);
          if (bay.yb > ya) solid(bay.s0, bay.s1, ya, bay.yb, 0, 0.62);
          prev = bay.s1;
        }
        if (prev < L) solid(prev, L, ya, yt, 0, 0.8);
        for (const bay of bays) {
          this._recess(cb, wb, W, wall, bay.s0, bay.s1, bay.yb, bay.yt, bay.depth,
            b, row, null, bay.kind === 'shop' ? 0.9 : 0.35);
        }
        continue;
      }

      const sill = det === 2 ? 1.02 : 0.9;
      const head = 0.44;
      const wy0 = ya + sill;
      const wy1 = yb - head;
      if (wy1 - wy0 < 0.5) { solid(0, L, ya, yb); continue; }
      const depth = det === 2 ? 0.30 : 0.19;
      const usable = L - margin * 2;
      if (usable < 1.1) { solid(0, L, ya, yb); continue; }

      solid(0, L, ya, wy0);
      solid(0, L, wy1, yb);

      if (det === 2) {
        const nP = Math.max(1, Math.round(usable / WINDOW_M));
        const mull = 0.17;
        const pw = (usable - mull * (nP - 1)) / nP;
        let prev = 0;
        for (let k = 0; k < nP; k++) {
          const s0 = margin + k * (pw + mull);
          if (s0 > prev) solid(prev, s0, wy0, wy1);
          this._recess(cb, wb, W, wall, s0, s0 + pw, wy0, wy1, depth, b, row, (b.colBase + k) % ATLAS, 1);
          prev = s0 + pw;
        }
        if (prev < L) solid(prev, L, wy0, wy1);
      } else {
        solid(0, margin, wy0, wy1);
        solid(L - margin, L, wy0, wy1);
        this._recess(cb, wb, W, wall, margin, L - margin, wy0, wy1, depth, b, row, null, 1);
      }
    }
  }

  /**
   * A recessed opening: dark reveals on four sides into the concrete builder,
   * the glowing back panel into the glazing builder.
   * `col` picks a single atlas cell; null maps continuously (ribbon glazing).
   */
  _recess(cb, wb, W, wall, s0, s1, y0, y1, d, b, row, col, glassK) {
    const tint = wall.tint;
    const cA = shade(tint, y0, 0.5), cB = shade(tint, y1, 0.5);
    const uo = b.uo;
    const uu = (s) => (uo + s) / CONC_S;

    // bottom reveal (faces up)
    cb.quad(PT(W, s0, y0, 0), PT(W, s1, y0, 0), PT(W, s1, y0, -d), PT(W, s0, y0, -d),
      [uu(s0), 0, uu(s1), 0, uu(s1), d / CONC_S, uu(s0), d / CONC_S], cA);
    // top reveal (faces down)
    cb.quad(PT(W, s0, y1, -d), PT(W, s1, y1, -d), PT(W, s1, y1, 0), PT(W, s0, y1, 0),
      [uu(s0), 0, uu(s1), 0, uu(s1), d / CONC_S, uu(s0), d / CONC_S], cB);
    // jambs
    cb.quad(PT(W, s0, y0, 0), PT(W, s0, y0, -d), PT(W, s0, y1, -d), PT(W, s0, y1, 0),
      [0, y0 / CONC_S, d / CONC_S, y0 / CONC_S, d / CONC_S, y1 / CONC_S, 0, y1 / CONC_S], cA, cB);
    cb.quad(PT(W, s1, y0, -d), PT(W, s1, y0, 0), PT(W, s1, y1, 0), PT(W, s1, y1, -d),
      [0, y0 / CONC_S, d / CONC_S, y0 / CONC_S, d / CONC_S, y1 / CONC_S, 0, y1 / CONC_S], cA, cB);

    // glazing at the back of the recess
    const gk = glassK ?? 1;
    const gc = [0.32 * gk + 0.1, 0.36 * gk + 0.1, 0.44 * gk + 0.12];
    let u0, u1;
    if (col === null) {
      u0 = b.colBase / ATLAS;
      u1 = (b.colBase + (s1 - s0) / WINDOW_M) / ATLAS;
    } else {
      u0 = (col + 0.04) / ATLAS;
      u1 = (col + 0.96) / ATLAS;
    }
    const v0 = (row + 0.06) / ATLAS, v1 = (row + 0.94) / ATLAS;
    wb.quad(PT(W, s0, y0, -d), PT(W, s1, y0, -d), PT(W, s1, y1, -d), PT(W, s0, y1, -d),
      [u0, v0, u1, v0, u1, v1, u0, v1], gc);
  }

  /* ---------------------------------------------------------------- */
  /* Central plaza                                                     */
  /* ---------------------------------------------------------------- */

  /**
   * The open block the player spawns on. Left as bare paving it reads as a
   * hole in the city, so it gets a monument, a metro headhouse, pylons and
   * planters — vertical mass that still leaves the spawn point and the
   * scripted camera positions clear.
   */
  _buildPlaza(ctx, cb, wb, rng) {
    const p = this.streets.find((s) => s.isPlaza);
    if (!p) return;
    const y = SIDEWALK_H;
    const stone = [0.5, 0.51, 0.55];
    const dark = [0.3, 0.31, 0.34];

    const solidBox = (x, cy, z, hx, hy, hz, col, s = CONC_S) => {
      cb.box(x, cy, z, hx, hy, hz, col, s);
      ctx.sys.physics.addStaticBox(new THREE.Vector3(x, cy, z), new THREE.Vector3(hx, hy, hz));
    };

    // Monument: a tapered leaning slab, off the spawn axis.
    const mx = p.cx - 13, mz = p.cz - 11;
    solidBox(mx, y + 0.55, mz, 4.2, 0.55, 4.2, stone, 3);
    solidBox(mx, y + 1.5, mz, 3.2, 0.4, 3.2, stone, 3);
    const steps = 7;
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      const hh = 22 / steps / 2;
      const half = 1.9 * (1 - t * 0.72);
      cb.box(mx, y + 2 + 22 * (t + 0.5 / steps), mz, half, hh, half, shade(stone, 20, 1.1), 3.5);
    }
    ctx.sys.physics.addStaticBox(new THREE.Vector3(mx, y + 12, mz), new THREE.Vector3(1.9, 11, 1.9));

    // Metro headhouse with a cantilevered canopy over a dark stair void.
    const hx = p.cx + 13, hz = p.cz + 9;
    solidBox(hx, y + 1.9, hz - 3.0, 4.6, 1.9, 0.35, stone, 3);
    solidBox(hx - 4.3, y + 1.9, hz, 0.35, 1.9, 3.0, stone, 3);
    solidBox(hx + 4.3, y + 1.9, hz, 0.35, 1.9, 3.0, stone, 3);
    cb.box(hx, y + 4.05, hz + 0.6, 5.6, 0.26, 4.4, shade(stone, 5, 1.15), 3);
    for (const sx of [-1, 1]) solidBox(hx + sx * 5.0, y + 2.0, hz + 4.2, 0.28, 2.0, 0.28, dark, 2);
    // Stair void: a dark recessed well with steps disappearing into it.
    cb.slab(hx - 4.0, hz - 2.5, hx + 4.0, hz + 2.6, y - 0.02, [0.06, 0.06, 0.07], 3);
    for (let i = 0; i < 6; i++) {
      cb.box(hx, y - 0.18 * i - 0.09, hz + 2.4 - i * 0.42, 3.9, 0.09, 0.21, dark, 1.5);
    }
    // Lit signage panel on the headhouse fascia.
    {
      const row = 6;
      const v0 = (row + 0.2) / ATLAS, v1 = (row + 0.8) / ATLAS;
      wb.quad(
        [hx - 4.2, y + 2.9, hz - 3.37], [hx + 4.2, y + 2.9, hz - 3.37],
        [hx + 4.2, y + 3.8, hz - 3.37], [hx - 4.2, y + 3.8, hz - 3.37],
        [0, v0, 8 / ATLAS, v0, 8 / ATLAS, v1, 0, v1], [1.1, 1.1, 1.2],
      );
    }

    // Pylons along the west edge — vertical rhythm against the tower line.
    for (let i = 0; i < 5; i++) {
      const px = p.cx - 21;
      const pz = p.cz - 18 + i * 9;
      solidBox(px, y + 8.5, pz, 0.62, 8.5, 0.62, shade(stone, 12, 1), 3);
      cb.box(px, y + 17.4, pz, 0.95, 0.4, 0.95, shade(stone, 18, 1.2), 2);
    }

    // Stepped planters ringing the open centre.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.4;
      const r = 17.5;
      const px = p.cx + Math.cos(a) * r, pz = p.cz + Math.sin(a) * r;
      solidBox(px, y + 0.28, pz, 2.6, 0.28, 2.6, stone, 2.4);
      cb.box(px, y + 0.62, pz, 2.35, 0.34, 2.35, dark, 2);
      cb.slab(px - 2.1, pz - 2.1, px + 2.1, pz + 2.1, y + 0.9, [0.12, 0.16, 0.11], 2);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Skybridges                                                        */
  /* ---------------------------------------------------------------- */

  _buildSkybridges(conc, glass, rng, chunkOf) {
    let made = 0;
    const wanted = 12;
    for (let attempt = 0; attempt < 400 && made < wanted; attempt++) {
      const a = this.buildings[(rng() * this.buildings.length) | 0];
      const b = this.buildings[(rng() * this.buildings.length) | 0];
      if (a === b) continue;
      const dx = b.x - a.x, dz = b.z - a.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 22 || dist > 46) continue;
      const alongX = Math.abs(dx) > Math.abs(dz);
      if (Math.abs(alongX ? dz : dx) > 7) continue;      // keep it square-on
      const hmin = Math.min(a.h, b.h);
      if (hmin < 26) continue;
      const y = SIDEWALK_H + Math.round((10 + rng() * (hmin - 20)) / FLOOR_H) * FLOOR_H;
      const cx = (a.x + b.x) / 2, cz = (a.z + b.z) / 2;
      const cb = conc[chunkOf(cx, cz)];
      const wb = glass[chunkOf(cx, cz)];
      const hx = alongX ? dist / 2 : 2.1;
      const hz = alongX ? 2.1 : dist / 2;
      const col = shade([0.44, 0.46, 0.5], y, 1);
      cb.box(cx, y, cz, hx, 0.28, hz, col, 3);
      cb.box(cx, y + 3.1, cz, hx, 0.24, hz, col, 3);
      // Ribbon glazing along both flanks.
      const gc = [0.3, 0.34, 0.42];
      const u1 = dist / WINDOW_M / ATLAS;
      const row = ((rng() * ATLAS) | 0);
      const v0 = (row + 0.06) / ATLAS, v1 = (row + 0.94) / ATLAS;
      for (const sgn of [-1, 1]) {
        if (alongX) {
          const zz = cz + sgn * 2.0;
          const p0 = [cx - hx, y + 0.5, zz], p1 = [cx + hx, y + 0.5, zz];
          const p2 = [cx + hx, y + 2.9, zz], p3 = [cx - hx, y + 2.9, zz];
          if (sgn > 0) wb.quad(p0, p1, p2, p3, [0, v0, u1, v0, u1, v1, 0, v1], gc);
          else wb.quad(p1, p0, p3, p2, [0, v0, u1, v0, u1, v1, 0, v1], gc);
        } else {
          const xx = cx + sgn * 2.0;
          const p0 = [xx, y + 0.5, cz + hz], p1 = [xx, y + 0.5, cz - hz];
          const p2 = [xx, y + 2.9, cz - hz], p3 = [xx, y + 2.9, cz + hz];
          if (sgn > 0) wb.quad(p1, p0, p3, p2, [0, v0, u1, v0, u1, v1, 0, v1], gc);
          else wb.quad(p0, p1, p2, p3, [0, v0, u1, v0, u1, v1, 0, v1], gc);
        }
      }
      made++;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Facade anchors for Neon / Props                                   */
  /* ---------------------------------------------------------------- */

  _buildAnchors(rng) {
    const cand = [];
    for (const w of this.walls) {
      if (!w.street && !w.alley) continue;
      if (w.len < 3.2) continue;
      const total = w.y1 - w.y0;
      const floors = Math.max(1, Math.round(total / FLOOR_H));
      const fh = total / floors;
      const maxF = Math.min(floors, 5);
      for (let f = 0; f < maxF; f++) {
        // Fascia band above each floor's glazing: genuinely flat and free.
        const y = w.y0 + f * fh + fh - 0.52;
        const width = Math.min(w.len - 1.0, 7.5);
        const s = w.len / 2;
        cand.push({
          position: new THREE.Vector3(
            w.ox + w.tx * s + w.nx * 0.07,
            y,
            w.oz + w.tz * s + w.nz * 0.07,
          ),
          normal: new THREE.Vector3(w.nx, 0, w.nz),
          width,
          height: f === 0 ? 1.05 : 0.85,
          floor: f,
          street: w.street,
        });
      }
    }
    // Deterministic thin-out to a workable count, biased to lower floors.
    const target = 640;
    if (cand.length <= target) {
      this.facadeAnchors.push(...cand);
    } else {
      const stride = cand.length / target;
      for (let i = 0; i < target; i++) this.facadeAnchors.push(cand[Math.floor(i * stride)]);
    }
  }

  dispose() {
    for (const g of this._disposables) g.dispose();
    this._disposables.length = 0;
    this.group.traverse((o) => {
      if (o.isMesh && o.geometry) o.geometry.dispose();
    });
    for (const m of this._materials) m.dispose();
    this._materials.length = 0;
    this.group.removeFromParent();
  }
}
