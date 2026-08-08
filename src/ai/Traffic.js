import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { System } from '../engine/Engine.js';
import { makeRng } from '../engine/Assets.js';
import { GROUP, groups } from '../engine/Physics.js';
import { buildNav, CROSS_X, CROSS_Z } from './CityNav.js';

/**
 * Ground and aerial traffic.
 *
 * Ground vehicles run a lane-following pursuit controller over the road
 * lattice published by CityNav: right-hand lane discipline, car-following with
 * a braking distance model, signalised intersections with real queueing, and
 * left/right/straight turn selection at every junction. Aerial traffic crosses
 * the canyons in altitude bands.
 *
 * All vehicle lighting is emissive geometry for the bloom pass — headlight
 * cones are additive shells, not spotlights. Six pooled non-shadow PointLights
 * ride the vehicles nearest the camera so the wet road actually reacts.
 *
 * Emits: `traffic:ready` { ground, aerial }
 * Query: `roadBusy(x, z, crossKind)` — used by Crowd to make peds wait at kerbs.
 */

const QUALITY = {
  low: { ground: 30, aerial: 12 },
  medium: { ground: 52, aerial: 20 },
  high: { ground: 74, aerial: 28 },
  ultra: { ground: 96, aerial: 36 },
};

const CULL_RADIUS = 250;
const SPAWN_MIN = 120;
const SPAWN_MAX = 215;

/** Signal cycle: which travel axis holds green, and for how long. */
const CYCLE = [
  { axis: 0, amber: false, dur: 12.5 }, // 0 = traffic travelling along X
  { axis: 0, amber: true, dur: 2.6 },
  { axis: 1, amber: false, dur: 12.5 }, // 1 = traffic travelling along Z
  { axis: 1, amber: true, dur: 2.6 },
];

const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _col = new THREE.Color();
const _m = new THREE.Matrix4();
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

function setQY(q, ry) {
  const h = ry * 0.5;
  q.set(0, Math.sin(h), 0, Math.cos(h));
}

/* ------------------------------------------------------------------ */
/* Procedural vehicle hulls                                            */
/* ------------------------------------------------------------------ */

/** mergeGeometries cannot mix indexed and non-indexed inputs; flatten first. */
function mergeAll(list) {
  const flat = list.map((g) => {
    if (!g.index) return g;
    const n = g.toNonIndexed();
    g.dispose();
    return n;
  });
  return mergeGeometries(flat);
}

/**
 * Extrude a closed side profile across X. The half-width tapers toward the
 * roof and the extreme nose/tail, which is what turns a slab into a vehicle.
 * Profile points must run counter-clockwise in the (z, y) plane.
 */
function hullGeometry(profile, halfWidth, { roofY = 0.55, roofTaper = 0.3, noseTaper = 0.24 } = {}) {
  const n = profile.length;
  let maxY = 0;
  let maxZ = 0;
  for (const [z, y] of profile) {
    if (y > maxY) maxY = y;
    if (Math.abs(z) > maxZ) maxZ = Math.abs(z);
  }
  const hw = profile.map(([z, y]) => {
    const t = Math.max(0, (y / maxY - roofY) / (1 - roofY));
    const zt = Math.abs(z) / maxZ;
    return halfWidth * (1 - roofTaper * t * t) * (1 - noseTaper * zt * zt * zt);
  });

  const pos = new Float32Array(n * 6);
  for (let s = 0; s < 2; s++) {
    const sign = s === 0 ? -1 : 1;
    for (let i = 0; i < n; i++) {
      const o = (s * n + i) * 3;
      pos[o] = sign * hw[i];
      pos[o + 1] = profile[i][1];
      pos[o + 2] = profile[i][0];
    }
  }
  const idx = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(i, n + j, j, i, n + i, n + j);
  }
  for (let i = 1; i < n - 1; i++) {
    idx.push(0, i, i + 1);
    idx.push(n, n + i + 1, n + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  // Unused, but merging with UV-carrying primitives requires a matching set.
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 4), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function riderGeo() {
  const torso = new THREE.CylinderGeometry(0.15, 0.19, 0.52, 6);
  torso.scale(1, 1, 0.7);
  torso.rotateX(0.34);
  torso.translate(0, 1.16, -0.12);
  const helmet = new THREE.IcosahedronGeometry(0.135, 0);
  helmet.translate(0, 1.48, 0.02);
  const legL = new THREE.CylinderGeometry(0.062, 0.055, 0.42, 5);
  legL.rotateX(0.9);
  legL.translate(-0.17, 0.72, 0.12);
  const legR = legL.clone();
  legR.translate(0.34, 0, 0);
  const armL = new THREE.CylinderGeometry(0.05, 0.045, 0.46, 5);
  armL.rotateX(1.15);
  armL.translate(-0.19, 1.24, 0.20);
  const armR = armL.clone();
  armR.translate(0.38, 0, 0);
  return mergeAll([torso, helmet, legL, legR, armL, armR]);
}

function wingGeo(span, chord, thick, z) {
  const g = new THREE.BoxGeometry(span, thick, chord);
  g.translate(0, 0, z);
  return g;
}

const GROUND_TYPES = [
  {
    key: 'sedan', share: 0.40,
    length: 4.62, width: 1.94, height: 1.46,
    profile: [
      [-2.31, 0.26], [2.31, 0.26], [2.33, 0.66], [1.55, 0.92],
      [0.62, 1.44], [-0.72, 1.46], [-1.62, 1.02], [-2.29, 0.86],
    ],
    halfWidth: 0.97, roofY: 0.56, roofTaper: 0.32, noseTaper: 0.26,
    wheelR: 0.34, wheelW: 0.22, wheelX: 0.86, wheelZ: [1.42, -1.46],
    cruise: [11.5, 16.5], accel: 5.4,
  },
  {
    key: 'van', share: 0.19,
    length: 5.42, width: 2.16, height: 2.42,
    profile: [
      [-2.71, 0.34], [2.71, 0.34], [2.73, 0.82], [2.50, 1.44],
      [1.88, 2.12], [1.56, 2.40], [-2.58, 2.42], [-2.71, 1.05],
    ],
    halfWidth: 1.08, roofY: 0.72, roofTaper: 0.16, noseTaper: 0.16,
    wheelR: 0.38, wheelW: 0.24, wheelX: 0.94, wheelZ: [1.74, -1.70],
    cruise: [9.5, 13.5], accel: 4.0,
  },
  {
    key: 'truck', share: 0.13,
    length: 8.6, width: 2.48, height: 3.36,
    profile: [
      [-4.30, 0.48], [4.30, 0.48], [4.32, 1.12], [4.12, 2.40],
      [3.32, 2.66], [2.12, 2.66], [2.06, 3.36], [-4.24, 3.36], [-4.30, 1.20],
    ],
    halfWidth: 1.24, roofY: 0.80, roofTaper: 0.10, noseTaper: 0.10,
    wheelR: 0.46, wheelW: 0.30, wheelX: 1.06, wheelZ: [3.05, -2.55],
    cruise: [8.0, 11.5], accel: 3.0,
  },
  {
    key: 'bike', share: 0.28,
    length: 2.26, width: 0.80, height: 1.56, rider: true,
    profile: [
      [-1.13, 0.34], [1.13, 0.30], [1.17, 0.70], [0.78, 1.06],
      [0.10, 0.98], [-0.55, 0.94], [-1.07, 0.80],
    ],
    halfWidth: 0.30, roofY: 0.5, roofTaper: 0.34, noseTaper: 0.34,
    wheelR: 0.32, wheelW: 0.11, wheelX: 0, wheelZ: [0.88, -0.88], wheelCount: 2,
    cruise: [13.0, 19.0], accel: 7.5,
  },
];

const AERIAL_TYPES = [
  {
    key: 'spinner', share: 0.66,
    length: 6.4, width: 2.7, height: 1.66,
    profile: [
      [-3.20, 0.42], [3.20, 0.20], [3.28, 0.60], [2.30, 1.14],
      [0.40, 1.62], [-1.50, 1.54], [-3.15, 1.02],
    ],
    halfWidth: 1.05, roofY: 0.5, roofTaper: 0.42, noseTaper: 0.34,
    wings: [3.9, 1.25, 0.13, -0.6],
    speed: [17, 30],
  },
  {
    key: 'freighter', share: 0.34,
    length: 12.4, width: 4.3, height: 3.1,
    profile: [
      [-6.20, 0.55], [6.20, 0.40], [6.30, 1.05], [4.90, 1.95],
      [2.20, 2.55], [-2.60, 2.60], [-5.40, 2.20], [-6.20, 1.45],
    ],
    halfWidth: 1.7, roofY: 0.62, roofTaper: 0.24, noseTaper: 0.22,
    wings: [6.4, 2.2, 0.22, -1.6],
    speed: [11, 19],
  },
];

/* ------------------------------------------------------------------ */
/* Emissive geometry builders                                          */
/* ------------------------------------------------------------------ */

function quadSet() {
  const pos = [];
  const col = [];
  const idx = [];
  return {
    /** axis: 'z' faces ±Z, 'y' lies flat, 'x' faces ±X. */
    quad(cx, cy, cz, w, h, axis, c, a = 1) {
      const base = pos.length / 3;
      const hw = w / 2;
      const hh = h / 2;
      const p = axis === 'z'
        ? [[-hw, -hh, 0], [hw, -hh, 0], [hw, hh, 0], [-hw, hh, 0]]
        : axis === 'y'
          ? [[-hw, 0, -hh], [hw, 0, -hh], [hw, 0, hh], [-hw, 0, hh]]
          : [[0, -hh, -hw], [0, -hh, hw], [0, hh, hw], [0, hh, -hw]];
      for (const d of p) {
        pos.push(cx + d[0], cy + d[1], cz + d[2]);
        col.push(c[0], c[1], c[2], a);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    },
    /** A tapering additive streak used for exhaust trails. */
    taper(cx, cy, cz, w0, w1, len, c, a0, a1) {
      const base = pos.length / 3;
      pos.push(cx - w0 / 2, cy, cz, cx + w0 / 2, cy, cz,
        cx + w1 / 2, cy, cz - len, cx - w1 / 2, cy, cz - len);
      col.push(c[0], c[1], c[2], a0, c[0], c[1], c[2], a0,
        c[0], c[1], c[2], a1, c[0], c[1], c[2], a1);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    },
    build() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
      g.setIndex(idx);
      return g;
    },
  };
}

/** Unit-space light rig for ground vehicles: x/z in [-.5,.5], y in [0,1]. */
function groundLightRig() {
  const q = quadSet();
  const head = [0.66, 0.80, 1.05];
  const tail = [1.0, 0.07, 0.05];
  const amberC = [1.0, 0.52, 0.10];
  // headlamps + a dimmer wide halo around each
  q.quad(-0.33, 0.34, 0.5, 0.15, 0.075, 'z', head, 4.4);
  q.quad(0.33, 0.34, 0.5, 0.15, 0.075, 'z', head, 4.4);
  q.quad(-0.33, 0.34, 0.502, 0.30, 0.20, 'z', head, 0.55);
  q.quad(0.33, 0.34, 0.502, 0.30, 0.20, 'z', head, 0.55);
  // tail lamps + a full-width strip
  q.quad(-0.34, 0.40, -0.5, 0.14, 0.065, 'z', tail, 3.2);
  q.quad(0.34, 0.40, -0.5, 0.14, 0.065, 'z', tail, 3.2);
  q.quad(0, 0.46, -0.5, 0.74, 0.020, 'z', tail, 1.7);
  q.quad(0, 0.40, -0.502, 0.86, 0.24, 'z', tail, 0.28);
  // indicator strips down both flanks
  q.quad(-0.5, 0.30, 0.02, 0.60, 0.022, 'x', amberC, 1.5);
  q.quad(0.5, 0.30, 0.02, 0.60, 0.022, 'x', amberC, 1.5);
  // roof marker cluster
  q.quad(0, 0.995, 0.06, 0.30, 0.05, 'y', amberC, 1.1);
  return q.build();
}

function underglowGeo() {
  const q = quadSet();
  q.quad(0, 0, 0, 1.5, 1.25, 'y', [1, 1, 1], 0.55);
  q.quad(0, 0, 0, 1.05, 0.9, 'y', [1, 1, 1], 0.7);
  return q.build();
}

function aerialLightRig() {
  const q = quadSet();
  const thrust = [0.45, 0.85, 1.0];
  const hot = [1.0, 0.62, 0.28];
  q.quad(-0.26, 0.34, -0.5, 0.20, 0.13, 'z', thrust, 4.0);
  q.quad(0.26, 0.34, -0.5, 0.20, 0.13, 'z', thrust, 4.0);
  q.quad(-0.26, 0.34, -0.505, 0.42, 0.34, 'z', hot, 0.7);
  q.quad(0.26, 0.34, -0.505, 0.42, 0.34, 'z', hot, 0.7);
  // port / starboard navigation lamps
  q.quad(-0.5, 0.42, 0.05, 0.10, 0.07, 'x', [1.0, 0.08, 0.08], 3.2);
  q.quad(0.5, 0.42, 0.05, 0.10, 0.07, 'x', [0.10, 1.0, 0.25], 3.2);
  // belly strip + forward landing lamps
  q.quad(0, 0.02, 0, 0.55, 0.85, 'y', [0.6, 0.75, 1.0], 0.5);
  q.quad(0, 0.30, 0.5, 0.34, 0.05, 'z', [0.8, 0.9, 1.1], 2.6);
  // exhaust streaks
  q.taper(-0.26, 0.34, -0.52, 0.16, 0.34, 3.2, thrust, 0.75, 0);
  q.taper(0.26, 0.34, -0.52, 0.16, 0.34, 3.2, thrust, 0.75, 0);
  return q.build();
}

/** Additive headlight cones. Apex at the origin, opening along +Z. */
function beamGeo() {
  const segs = 9;
  const pos = [];
  const col = [];
  const idx = [];
  const beams = [
    [-0.62, 0.0, 15.5, 0.16, 2.35, [0.62, 0.76, 1.0], 0.30],
    [0.62, 0.0, 15.5, 0.16, 2.35, [0.62, 0.76, 1.0], 0.30],
    [-0.62, 0.0, 8.5, 0.09, 0.85, [0.85, 0.92, 1.0], 0.34],
    [0.62, 0.0, 8.5, 0.09, 0.85, [0.85, 0.92, 1.0], 0.34],
  ];
  for (const [ox, oy, len, r0, r1, c, a] of beams) {
    const base = pos.length / 3;
    for (let ring = 0; ring < 2; ring++) {
      const z = ring === 0 ? 0 : len;
      const r = ring === 0 ? r0 : r1;
      const alpha = ring === 0 ? a : 0;
      for (let i = 0; i < segs; i++) {
        const th = (i / segs) * Math.PI * 2;
        pos.push(ox + Math.cos(th) * r, oy + Math.sin(th) * r * 0.55 - z * 0.022, z);
        col.push(c[0], c[1], c[2], alpha);
      }
    }
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      idx.push(base + i, base + segs + i, base + segs + j,
        base + i, base + segs + j, base + j);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  g.setIndex(idx);
  return g;
}

/* ------------------------------------------------------------------ */

export class Traffic extends System {
  static id = 'traffic';
  order = 61;

  constructor() {
    super();
    this.group = new THREE.Group();
    this.group.name = 'Traffic';
    this.vehicles = [];
    this.flyers = [];
    this.meshes = {};
    this.lights = [];
    this.nav = null;
    this.greenAxis = 0;
    this.amber = false;
    this._cycle = 0;
    this._cycleT = 0;
    this._geometries = [];
    this._materials = [];
    this._proxies = [];
    this._hash = new Map();
    this._hashCell = 14;
    this._offCity = null;
  }

  async init(ctx) {
    this.ctx = ctx;
    ctx.scene.add(this.group);
    if (ctx.city) this._build(ctx, ctx.city);
    else this._offCity = ctx.events.on('city:ready', (city) => this._build(ctx, city));
  }

  _build(ctx, city) {
    if (this.nav) this._teardown();
    const nav = buildNav(city, ctx.sys.physics);
    this.nav = nav;
    this.lane = Math.max(1.4, nav.asphaltHalf * 0.5);
    this.stopOff = nav.asphaltHalf + 1.1;
    this.exitOff = nav.asphaltHalf + 1.6;

    const rng = makeRng(31771);
    const budget = QUALITY[ctx.state?.quality] ?? QUALITY.high;

    this._buildFleet(rng, budget);
    this._buildMeshes(ctx, rng);
    this._buildSignals(ctx);
    this._buildLights();
    this._buildProxies(ctx);
    this._seed(rng, ctx);

    ctx.events.emit('traffic:ready', { ground: this.vehicles.length, aerial: this.flyers.length });
  }

  /* ---------------------------------------------------------------- */

  _buildFleet(rng, budget) {
    const counts = GROUND_TYPES.map((t) => Math.max(1, Math.round(budget.ground * t.share)));
    GROUND_TYPES.forEach((type, ti) => {
      for (let k = 0; k < counts[ti]; k++) {
        this.vehicles.push({
          type, ti, slot: k, i: this.vehicles.length,
          x: 0, z: 0, y: this.nav.roadY, heading: 0,
          ox: 0, oz: 0, oheading: 0,
          speed: 0,
          cruise: type.cruise[0] + rng() * (type.cruise[1] - type.cruise[0]),
          ix: 0, iz: 0, dx: 1, dz: 0, ndx: 1, ndz: 0,
          leg: 0, turn: 0, wpX: 0, wpZ: 0,
          spin: rng() * Math.PI * 2,
          blink: rng() * 2,
          glow: rng(),
          lampTint: 0.9 + rng() * 0.25,
          active: false,
        });
      }
    });
    this.groundCounts = counts;

    const aCounts = AERIAL_TYPES.map((t) => Math.max(1, Math.round(budget.aerial * t.share)));
    AERIAL_TYPES.forEach((type, ti) => {
      for (let k = 0; k < aCounts[ti]; k++) {
        this.flyers.push({
          type, ti, slot: k, i: this.flyers.length,
          x: 0, y: 40, z: 0, heading: 0,
          ox: 0, oy: 40, oz: 0, oheading: 0,
          speed: 20, bob: rng() * Math.PI * 2, bank: 0,
          band: 0,
        });
      }
    });
    this.aerialCounts = aCounts;
  }

  _instanced(name, geo, mat, count) {
    const m = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
    m.count = count;
    m.frustumCulled = false;
    m.castShadow = false;
    m.receiveShadow = false;
    m.name = `traffic:${name}`;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(m);
    this.meshes[name] = m;
    this._geometries.push(geo);
    return m;
  }

  _buildMeshes(ctx, rng) {
    const paint = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.30, metalness: 0.62, flatShading: true,
    });
    const rubber = new THREE.MeshStandardMaterial({
      color: 0x0d0e12, roughness: 0.88, metalness: 0.05, flatShading: true,
    });
    const additive = () => new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: true,
    });
    const rigMat = additive();
    const glowMat = additive();
    const beamMat = additive();
    const aerialMat = additive();
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: true });
    this._materials.push(paint, rubber, rigMat, glowMat, beamMat, aerialMat, lampMat);

    const blob = ctx.sys.assets.canvasTexture('ai-blob', 128, (c, s) => {
      const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.45, 'rgba(255,255,255,0.72)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    }, { srgb: false, wrap: THREE.ClampToEdgeWrapping });
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000, alphaMap: blob, transparent: true, opacity: 0.5,
      depthWrite: false, fog: true,
    });
    this._materials.push(shadowMat);

    // --- bodies ---
    GROUND_TYPES.forEach((t, ti) => {
      let geo = hullGeometry(t.profile, t.halfWidth, t);
      if (t.rider) geo = mergeAll([geo, riderGeo()]);
      this._instanced(`body${ti}`, geo, paint, this.groundCounts[ti]);
    });
    AERIAL_TYPES.forEach((t, ti) => {
      const parts = [hullGeometry(t.profile, t.halfWidth, t)];
      if (t.wings) parts.push(wingGeo(t.wings[0], t.wings[1], t.wings[2], t.wings[3]));
      this._instanced(`air${ti}`, mergeAll(parts), paint, this.aerialCounts[ti]);
    });

    // --- wheels: one pool, four slots per ground vehicle ---
    const wheel = new THREE.CylinderGeometry(1, 1, 1, 9, 1);
    wheel.rotateZ(Math.PI / 2);
    this._instanced('wheels', wheel, rubber, this.vehicles.length * 4);

    this._instanced('rig', groundLightRig(), rigMat, this.vehicles.length);
    this._instanced('underglow', underglowGeo(), glowMat, this.vehicles.length);
    this._instanced('beams', beamGeo(), beamMat, this.vehicles.length);
    this._instanced('airRig', aerialLightRig(), aerialMat, this.flyers.length);

    const disc = new THREE.CircleGeometry(1, 12);
    disc.rotateX(-Math.PI / 2);
    this._instanced('shadow', disc, shadowMat, this.vehicles.length);

    // Per-vehicle paint and light tints.
    const PAINT = [
      0x1b1f2a, 0x2c3242, 0x101216, 0x3a2230, 0x1d3340, 0x40332a,
      0x232323, 0x14232b, 0x2f2038, 0x35383e,
    ];
    const NEON = [0x2ff0ff, 0xff2f9e, 0xa64bff, 0x36ff8a, 0xff7a1f, 0x2f6bff];
    for (const v of this.vehicles) {
      this.meshes[`body${v.ti}`].setColorAt(v.slot, _col.set(PAINT[(rng() * PAINT.length) | 0]));
      this.meshes.rig.setColorAt(v.i, _col.setRGB(v.lampTint, 1.0, 2.0 - v.lampTint));
      this.meshes.underglow.setColorAt(v.i, _col.set(NEON[(rng() * NEON.length) | 0]).multiplyScalar(1.7));
      this.meshes.beams.setColorAt(v.i, _col.setRGB(1, 1, 1));
    }
    for (const f of this.flyers) {
      this.meshes[`air${f.ti}`].setColorAt(f.slot, _col.set(PAINT[(rng() * PAINT.length) | 0]));
      this.meshes.airRig.setColorAt(f.i, _col.setRGB(1, 1, 1));
    }
    for (const key in this.meshes) {
      if (this.meshes[key].instanceColor) this.meshes[key].instanceColor.needsUpdate = true;
    }
    this.lampMat = lampMat;
  }

  /** Signal masts merge into one static mesh; the lenses are instanced. */
  _buildSignals(ctx) {
    const nav = this.nav;
    const off = nav.asphaltHalf + 0.95;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const mastParts = [];
    const heads = [];

    for (let ix = 0; ix < nav.xLines.length; ix++) {
      for (let iz = 0; iz < nav.zLines.length; iz++) {
        const cx = nav.xLines[ix];
        const cz = nav.zLines[iz];
        for (const [dx, dz] of dirs) {
          // Far-right corner relative to the approaching lane.
          const rx = -dz;
          const rz = dx;
          const px = cx + dx * off + rx * off;
          const pz = cz + dz * off + rz * off;
          const yaw = Math.atan2(-dx, -dz);

          const pole = new THREE.CylinderGeometry(0.075, 0.10, 5.1, 6);
          pole.translate(px, nav.walkY + 2.55, pz);
          mastParts.push(pole);
          const box = new THREE.BoxGeometry(0.36, 0.94, 0.26);
          box.rotateY(yaw);
          box.translate(px, nav.walkY + 5.32, pz);
          mastParts.push(box);
          heads.push({ px, pz, yaw, axis: dx !== 0 ? 0 : 1 });
        }
      }
    }

    const mastMat = new THREE.MeshStandardMaterial({
      color: 0x14161c, roughness: 0.72, metalness: 0.35,
    });
    this._materials.push(mastMat);
    const masts = new THREE.Mesh(mergeAll(mastParts), mastMat);
    for (const p of mastParts) p.dispose();
    masts.castShadow = false;
    masts.receiveShadow = false;
    masts.name = 'traffic:masts';
    this.group.add(masts);
    this.masts = masts;
    this._geometries.push(masts.geometry);

    const lens = new THREE.BoxGeometry(0.20, 0.20, 0.06);
    const lamps = this._instanced('lamps', lens, this.lampMat, heads.length * 3);
    const yOff = [0.28, 0, -0.28];
    heads.forEach((h, i) => {
      setQY(_q, h.yaw);
      for (let k = 0; k < 3; k++) {
        _pos.set(
          h.px - Math.sin(h.yaw) * 0.16,
          nav.walkY + 5.32 + yOff[k],
          h.pz - Math.cos(h.yaw) * 0.16,
        );
        _scl.set(1, 1, 1);
        _m.compose(_pos, _q, _scl);
        lamps.setMatrixAt(i * 3 + k, _m);
      }
    });
    lamps.instanceMatrix.needsUpdate = true;
    this.signalHeads = heads;
    this._paintSignals(true);
  }

  _paintSignals(force = false) {
    const phase = CYCLE[this._cycle];
    if (!force && this._paintedCycle === this._cycle) return;
    this._paintedCycle = this._cycle;
    const lamps = this.meshes.lamps;
    const OFF = 0.045;
    for (let i = 0; i < this.signalHeads.length; i++) {
      const green = this.signalHeads[i].axis === phase.axis;
      const red = !green;
      const amber = green && phase.amber;
      const go = green && !phase.amber;
      lamps.setColorAt(i * 3, _col.setRGB(red ? 4.2 : OFF, red ? 0.08 : OFF * 0.4, red ? 0.06 : OFF * 0.4));
      lamps.setColorAt(i * 3 + 1, _col.setRGB(amber ? 4.0 : OFF, amber ? 1.8 : OFF * 0.7, amber ? 0.12 : OFF * 0.3));
      lamps.setColorAt(i * 3 + 2, _col.setRGB(go ? 0.15 : OFF * 0.4, go ? 4.0 : OFF, go ? 1.1 : OFF * 0.6));
    }
    lamps.instanceColor.needsUpdate = true;
  }

  _buildLights() {
    for (let i = 0; i < 6; i++) {
      const l = new THREE.PointLight(0xfff2dd, 0, 26, 2);
      l.castShadow = false;
      this.group.add(l);
      this.lights.push(l);
    }
  }

  _buildProxies(ctx) {
    const phys = ctx.sys.physics;
    if (!phys?.RAPIER) return;
    const R = phys.RAPIER;
    for (let i = 0; i < 4; i++) {
      const b = phys.world.createRigidBody(
        R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -800, 0),
      );
      phys.world.createCollider(
        R.ColliderDesc.cuboid(1.2, 1.1, 2.6).setCollisionGroups(groups(GROUP.PROP, 0xffff)),
        b,
      );
      this._proxies.push(b);
    }
  }

  _seed(rng, ctx) {
    const px = ctx.player?.position.x ?? 0;
    const pz = ctx.player?.position.z ?? 0;
    this._rng = rng;
    for (const v of this.vehicles) this._respawn(v, rng, px, pz, 8, 210);
    for (const f of this.flyers) this._respawnFlyer(f, rng, px, pz, true);
  }

  /* ---------------------------------------------------------------- */
  /* Road lattice helpers                                              */
  /* ---------------------------------------------------------------- */

  _interX(ix) { return this.nav.xLines[ix]; }
  _interZ(iz) { return this.nav.zLines[iz]; }

  _inGrid(ix, iz) {
    return ix >= 0 && ix < this.nav.xLines.length && iz >= 0 && iz < this.nav.zLines.length;
  }

  /** Lane-centre target just short of the intersection the vehicle is entering. */
  _setApproach(v) {
    const cx = this._interX(v.ix);
    const cz = this._interZ(v.iz);
    const rx = -v.dz;
    const rz = v.dx;
    const lane = v.type.key === 'bike' ? this.lane * 1.32 : this.lane;
    v.wpX = cx - v.dx * this.stopOff + rx * lane;
    v.wpZ = cz - v.dz * this.stopOff + rz * lane;
    v.leg = 0;
    this._chooseTurn(v);
  }

  _setExit(v) {
    const cx = this._interX(v.ix);
    const cz = this._interZ(v.iz);
    const rx = -v.ndz;
    const rz = v.ndx;
    const lane = v.type.key === 'bike' ? this.lane * 1.32 : this.lane;
    v.wpX = cx + v.ndx * this.exitOff + rx * lane;
    v.wpZ = cz + v.ndz * this.exitOff + rz * lane;
    v.leg = 1;
  }

  /** Pick the manoeuvre for the junction ahead, refusing U-turns and exits. */
  _chooseTurn(v) {
    const rng = this._rng;
    const opts = [
      { dx: v.dx, dz: v.dz, turn: 0, w: 3.0 },
      { dx: -v.dz, dz: v.dx, turn: 1, w: 1.05 },
      { dx: v.dz, dz: -v.dx, turn: -1, w: 0.95 },
    ];
    let total = 0;
    const valid = [];
    for (const o of opts) {
      const nix = v.ix + o.dx;
      const niz = v.iz + o.dz;
      if (!this._inGrid(nix, niz)) continue;
      valid.push(o);
      total += o.w;
    }
    if (!valid.length) {
      // Cornered at a boundary: turn around through the junction.
      v.ndx = -v.dx; v.ndz = -v.dz; v.turn = 2;
      return;
    }
    let r = rng() * total;
    let pick = valid[valid.length - 1];
    for (const o of valid) { r -= o.w; if (r <= 0) { pick = o; break; } }
    v.ndx = pick.dx;
    v.ndz = pick.dz;
    v.turn = pick.turn;
  }

  _respawn(v, rng, px, pz, minD = SPAWN_MIN, maxD = SPAWN_MAX) {
    const nav = this.nav;
    const nx = nav.xLines.length;
    const nz = nav.zLines.length;
    for (let t = 0; t < 40; t++) {
      const alongX = rng() < 0.5;
      const dir = rng() < 0.5 ? 1 : -1;
      const ix = (rng() * nx) | 0;
      const iz = (rng() * nz) | 0;
      const dx = alongX ? dir : 0;
      const dz = alongX ? 0 : dir;
      if (!this._inGrid(ix + dx, iz + dz)) continue;
      // Travel from (ix,iz) toward the neighbour, somewhere along the leg.
      const s = 0.12 + rng() * 0.72;
      const cx = this._interX(ix);
      const cz = this._interZ(iz);
      const tx = this._interX(ix + dx);
      const tz = this._interZ(iz + dz);
      const rx = -dz;
      const rz = dx;
      const lane = v.type.key === 'bike' ? this.lane * 1.32 : this.lane;
      const x = cx + (tx - cx) * s + rx * lane;
      const z = cz + (tz - cz) * s + rz * lane;
      const d = Math.hypot(x - px, z - pz);
      if (d < minD || d > maxD) continue;
      if (this._occupied(x, z, v)) continue;

      v.x = x; v.z = z;
      v.y = nav.roadY;
      v.dx = dx; v.dz = dz;
      v.ix = ix + dx; v.iz = iz + dz;
      v.heading = Math.atan2(dx, dz);
      v.speed = v.cruise * (0.6 + rng() * 0.4);
      v.active = true;
      this._setApproach(v);
      v.ox = v.x; v.oz = v.z; v.oheading = v.heading;
      return;
    }
    v.active = false;
    v.x = 0; v.z = 0; v.y = -900;
  }

  _occupied(x, z, self) {
    for (const o of this.vehicles) {
      if (o === self || !o.active) continue;
      if ((o.x - x) ** 2 + (o.z - z) ** 2 < 121) return true;
    }
    return false;
  }

  _respawnFlyer(f, rng, px, pz, initial = false) {
    const nav = this.nav;
    const bands = [24, 33, 45, 62, 88, 118];
    const band = bands[(rng() * bands.length) | 0];
    f.y = band + rng() * 6;
    f.speed = f.type.speed[0] + rng() * (f.type.speed[1] - f.type.speed[0]);
    const reach = 230;

    if (band < 70) {
      // Canyon runs: lock onto a road centreline so they thread the towers.
      const alongX = rng() < 0.5;
      const lines = alongX ? nav.zLines : nav.xLines;
      let line = lines[(rng() * lines.length) | 0];
      // Prefer a canyon near the player so the pass is actually visible.
      let best = line;
      let bestD = Infinity;
      for (const l of lines) {
        const d = Math.abs(l - (alongX ? pz : px)) + rng() * 70;
        if (d < bestD) { bestD = d; best = l; }
      }
      line = best + (rng() * 2 - 1) * (nav.asphaltHalf * 0.5);
      const dir = rng() < 0.5 ? 1 : -1;
      if (alongX) {
        f.dirX = dir; f.dirZ = 0;
        f.z = line;
        f.x = px - dir * (initial ? (rng() * 2 - 1) * reach : reach);
      } else {
        f.dirX = 0; f.dirZ = dir;
        f.x = line;
        f.z = pz - dir * (initial ? (rng() * 2 - 1) * reach : reach);
      }
    } else {
      const a = rng() * Math.PI * 2;
      f.dirX = Math.sin(a);
      f.dirZ = Math.cos(a);
      const start = initial ? rng() * reach : reach;
      f.x = px - f.dirX * start + (rng() * 2 - 1) * 90;
      f.z = pz - f.dirZ * start + (rng() * 2 - 1) * 90;
    }
    f.heading = Math.atan2(f.dirX, f.dirZ);
    f.bank = 0;
    f.bob = rng() * Math.PI * 2;
    f.ox = f.x; f.oy = f.y; f.oz = f.z; f.oheading = f.heading;
  }

  /* ---------------------------------------------------------------- */
  /* Simulation                                                        */
  /* ---------------------------------------------------------------- */

  fixedUpdate(dt, ctx) {
    if (!this.nav) return;
    const rng = this._rng;
    const player = ctx.player?.position ?? ctx.camera.position;
    const px = player.x;
    const pz = player.z;

    this._cycleT += dt;
    if (this._cycleT >= CYCLE[this._cycle].dur) {
      this._cycleT = 0;
      this._cycle = (this._cycle + 1) % CYCLE.length;
    }
    this.greenAxis = CYCLE[this._cycle].axis;
    this.amber = CYCLE[this._cycle].amber;
    this._paintSignals();

    this._rebuildHash();

    for (const v of this.vehicles) {
      v.ox = v.x; v.oz = v.z; v.oheading = v.heading;
      if (!v.active) { this._respawn(v, rng, px, pz); continue; }

      const dxp = v.x - px;
      const dzp = v.z - pz;
      if (dxp * dxp + dzp * dzp > CULL_RADIUS * CULL_RADIUS) {
        this._respawn(v, rng, px, pz);
        continue;
      }

      const toX = v.wpX - v.x;
      const toZ = v.wpZ - v.z;
      const toD = Math.hypot(toX, toZ);

      // --- speed target ---
      let target = v.cruise;

      if (v.leg === 0) {
        const axis = v.dx !== 0 ? 0 : 1;
        const canGo = this.greenAxis === axis
          && (!this.amber || toD < v.speed * 1.15 + 1.5);
        if (!canGo) {
          target = Math.min(target, Math.sqrt(2 * 3.4 * Math.max(0, toD - 0.4)));
        }
        if (v.turn !== 0 && toD < 16) target = Math.min(target, v.turn === 2 ? 3.6 : 6.2);
      } else if (v.turn !== 0) {
        target = Math.min(target, v.turn === 2 ? 3.6 : 6.4);
      }

      const gap = this._gapAhead(v);
      if (gap.dist < 26) {
        target = Math.min(target, Math.max(0, gap.speed + (gap.dist - 7.5) * 1.15));
      }
      // The player standing in the road is a hard stop, not a speed bump.
      const rel = (px - v.x) * Math.sin(v.heading) + (pz - v.z) * Math.cos(v.heading);
      const lat = (px - v.x) * Math.cos(v.heading) - (pz - v.z) * Math.sin(v.heading);
      if (rel > 0 && rel < 14 && Math.abs(lat) < 2.6) {
        target = Math.min(target, Math.max(0, (rel - 5.0) * 1.4));
      }
      target = Math.max(0, target);

      const rate = target > v.speed ? v.type.accel : 11.0;
      v.speed += THREE.MathUtils.clamp(target - v.speed, -rate * dt, rate * dt);
      if (v.speed < 0.02) v.speed = 0;

      // --- steering: yaw-rate-limited pursuit gives the turn arc for free ---
      if (toD > 0.05) {
        const want = Math.atan2(toX, toZ);
        let diff = (want - v.heading) % (Math.PI * 2);
        if (diff > Math.PI) diff -= Math.PI * 2;
        if (diff < -Math.PI) diff += Math.PI * 2;
        const maxYaw = THREE.MathUtils.clamp(7.0 / Math.max(v.speed, 2.0), 0.3, 2.4) * dt;
        v.heading += THREE.MathUtils.clamp(diff, -maxYaw, maxYaw);
      }

      v.x += Math.sin(v.heading) * v.speed * dt;
      v.z += Math.cos(v.heading) * v.speed * dt;
      v.spin += (v.speed * dt) / v.type.wheelR;
      v.blink += dt;

      // --- waypoint advance (guard against sailing past the target) ---
      const along = (v.wpX - v.x) * Math.sin(v.heading) + (v.wpZ - v.z) * Math.cos(v.heading);
      if (v.leg === 0) {
        if (toD < 1.6 || along < -0.5) {
          const axis = v.dx !== 0 ? 0 : 1;
          const committed = along < -2.5;
          const clear = v.turn !== -1 || this._oncomingClear(v);
          if (committed || (this.greenAxis === axis && clear)) this._setExit(v);
        }
      } else if (toD < 2.0 || along < -0.5) {
        v.dx = v.ndx; v.dz = v.ndz;
        v.ix += v.dx; v.iz += v.dz;
        if (!this._inGrid(v.ix, v.iz)) { this._respawn(v, rng, px, pz); continue; }
        this._setApproach(v);
      }
    }

    for (const f of this.flyers) {
      f.ox = f.x; f.oy = f.y; f.oz = f.z; f.oheading = f.heading;
      f.x += f.dirX * f.speed * dt;
      f.z += f.dirZ * f.speed * dt;
      f.bob += dt * 0.7;
      f.bank = Math.sin(f.bob * 0.8) * 0.10;
      if ((f.x - px) ** 2 + (f.z - pz) ** 2 > 300 * 300) this._respawnFlyer(f, rng, px, pz);
    }

    this._updateProxies(player);
  }

  _rebuildHash() {
    const h = this._hash;
    h.clear();
    const c = this._hashCell;
    for (const v of this.vehicles) {
      if (!v.active) continue;
      const key = (Math.floor(v.x / c) + 2048) * 4096 + (Math.floor(v.z / c) + 2048);
      let bucket = h.get(key);
      if (!bucket) h.set(key, (bucket = []));
      bucket.push(v);
    }
  }

  /** Nearest vehicle in front, within the same lane corridor. */
  _gapAhead(v) {
    const c = this._hashCell;
    const gx = Math.floor(v.x / c);
    const gz = Math.floor(v.z / c);
    const fx = Math.sin(v.heading);
    const fz = Math.cos(v.heading);
    let best = Infinity;
    let bestSpeed = 0;
    const halfLen = v.type.length * 0.5;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = this._hash.get((gx + dx + 2048) * 4096 + (gz + dz + 2048));
        if (!bucket) continue;
        for (const o of bucket) {
          if (o === v) continue;
          const ox = o.x - v.x;
          const oz = o.z - v.z;
          const ahead = ox * fx + oz * fz;
          if (ahead <= 0 || ahead > 30) continue;
          const side = ox * fz - oz * fx;
          if (Math.abs(side) > 2.3) continue;
          if (Math.sin(o.heading) * fx + Math.cos(o.heading) * fz < 0.35) continue;
          const d = ahead - halfLen - o.type.length * 0.5;
          if (d < best) { best = d; bestSpeed = o.speed; }
        }
      }
    }
    return { dist: best, speed: bestSpeed };
  }

  /** Left turns give way to oncoming traffic already close to the junction. */
  _oncomingClear(v) {
    const cx = this._interX(v.ix);
    const cz = this._interZ(v.iz);
    for (const o of this.vehicles) {
      if (o === v || !o.active || o.speed < 2) continue;
      if (o.dx !== -v.dx || o.dz !== -v.dz) continue;
      const d = Math.hypot(o.x - cx, o.z - cz);
      if (d < 26 && o.leg === 0) return false;
    }
    return true;
  }

  _updateProxies(player) {
    if (!this._proxies.length) return;
    const near = [];
    for (const v of this.vehicles) {
      if (!v.active) continue;
      const d2 = (v.x - player.x) ** 2 + (v.z - player.z) ** 2;
      if (d2 < 400) near.push({ v, d2 });
    }
    near.sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < this._proxies.length; i++) {
      const b = this._proxies[i];
      if (i < near.length) {
        const v = near[i].v;
        b.setNextKinematicTranslation({ x: v.x, y: v.y + 1.0, z: v.z });
        setQY(_q, v.heading);
        b.setNextKinematicRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w });
      } else {
        b.setNextKinematicTranslation({ x: 0, y: -800 - i, z: 0 });
      }
    }
  }

  /**
   * True when a vehicle is bearing down on (x, z) along the road a pedestrian
   * is about to step into. `kind` is CROSS_X / CROSS_Z from CityNav.
   */
  roadBusy(x, z, kind) {
    if (kind !== CROSS_X && kind !== CROSS_Z) return false;
    const wantX = kind === CROSS_X;
    for (const v of this.vehicles) {
      if (!v.active || v.speed < 1.2) continue;
      if (wantX !== (v.dx !== 0)) continue;
      const ox = x - v.x;
      const oz = z - v.z;
      const ahead = ox * Math.sin(v.heading) + oz * Math.cos(v.heading);
      if (ahead < 0 || ahead > 24) continue;
      const side = ox * Math.cos(v.heading) - oz * Math.sin(v.heading);
      if (Math.abs(side) < 4.5) return true;
    }
    return false;
  }

  /* ---------------------------------------------------------------- */
  /* Presentation                                                      */
  /* ---------------------------------------------------------------- */

  update(dt, ctx) {
    if (!this.nav) return;
    const alpha = ctx.time.alpha ?? 1;
    const m = this.meshes;
    const cam = ctx.camera.position;
    const nav = this.nav;

    const lightPick = [];

    for (const v of this.vehicles) {
      const x = v.ox + (v.x - v.ox) * alpha;
      const z = v.oz + (v.z - v.oz) * alpha;
      let diff = (v.heading - v.oheading) % (Math.PI * 2);
      if (diff > Math.PI) diff -= Math.PI * 2;
      if (diff < -Math.PI) diff += Math.PI * 2;
      const heading = v.oheading + diff * alpha;
      const y = v.active ? v.y : -900;
      const fx = Math.sin(heading);
      const fz = Math.cos(heading);

      setQY(_q, heading);
      _pos.set(x, y, z);
      _scl.set(1, 1, 1);
      _m.compose(_pos, _q, _scl);
      m[`body${v.ti}`].setMatrixAt(v.slot, _m);

      // wheels
      const t = v.type;
      const wheelCount = t.wheelCount ?? 4;
      const sx = t.wheelW;
      const sr = t.wheelR;
      for (let k = 0; k < 4; k++) {
        if (k >= wheelCount || !v.active) {
          _pos.set(0, -900, 0);
          _scl.set(0.001, 0.001, 0.001);
          _q.set(0, 0, 0, 1);
          _m.compose(_pos, _q, _scl);
        } else {
          const side = wheelCount === 2 ? 0 : (k % 2 === 0 ? -1 : 1);
          const zoff = t.wheelZ[k < 2 ? 0 : 1] ?? t.wheelZ[0];
          const wz = wheelCount === 2 ? t.wheelZ[k] : zoff;
          const wx = side * t.wheelX;
          _pos.set(x + fx * wz + fz * wx, y + sr, z + fz * wz - fx * wx);
          setQY(_q, heading);
          _q2.setFromAxisAngle(AXIS_X, v.spin);
          _q.multiply(_q2);
          _scl.set(sx, sr, sr);
          _m.compose(_pos, _q, _scl);
        }
        m.wheels.setMatrixAt(v.i * 4 + k, _m);
      }

      // emissive rig, scaled into the vehicle's unit box
      setQY(_q, heading);
      _pos.set(x, y, z);
      _scl.set(t.width, t.height, t.length);
      _m.compose(_pos, _q, _scl);
      m.rig.setMatrixAt(v.i, _m);

      // underglow pulses gently
      const pulse = v.active ? 0.75 + Math.sin(ctx.time.elapsed * 1.7 + v.glow * 9) * 0.25 : 0;
      _pos.set(x, nav.roadY + 0.03, z);
      _scl.set(t.width * pulse, 1, t.length * pulse);
      _m.compose(_pos, _q, _scl);
      m.underglow.setMatrixAt(v.i, _m);

      // headlight cones, hung off the nose
      const beamOn = v.active ? 1 : 0;
      _pos.set(x + fx * (t.length * 0.5 - 0.15), y + t.height * 0.36, z + fz * (t.length * 0.5 - 0.15));
      _scl.set((t.width / 1.94) * beamOn, beamOn, beamOn);
      _m.compose(_pos, _q, _scl);
      m.beams.setMatrixAt(v.i, _m);

      // contact shadow
      _pos.set(x, nav.roadY + 0.02, z);
      _scl.set(v.active ? t.width * 0.85 : 0, 1, v.active ? t.length * 0.62 : 0);
      _m.compose(_pos, _q, _scl);
      m.shadow.setMatrixAt(v.i, _m);

      if (v.active) {
        const d2 = (x - cam.x) ** 2 + (z - cam.z) ** 2;
        if (d2 < 4900) lightPick.push({ d2, x: x + fx * t.length * 0.5, y: y + t.height * 0.34, z: z + fz * t.length * 0.5 });
      }
    }

    for (const f of this.flyers) {
      const x = f.ox + (f.x - f.ox) * alpha;
      const z = f.oz + (f.z - f.oz) * alpha;
      const y = f.oy + (f.y - f.oy) * alpha + Math.sin(f.bob) * 0.8;
      setQY(_q, f.heading);
      _q2.setFromAxisAngle(AXIS_Z, f.bank);
      _q.multiply(_q2);
      _pos.set(x, y, z);
      _scl.set(1, 1, 1);
      _m.compose(_pos, _q, _scl);
      m[`air${f.ti}`].setMatrixAt(f.slot, _m);

      _scl.set(f.type.width, f.type.height, f.type.length);
      _m.compose(_pos, _q, _scl);
      m.airRig.setMatrixAt(f.i, _m);
    }

    for (const key in m) {
      if (key !== 'lamps') m[key].instanceMatrix.needsUpdate = true;
    }

    // Pool the point lights onto whichever vehicles are closest to the eye.
    lightPick.sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      if (i < lightPick.length) {
        const p = lightPick[i];
        l.position.set(p.x, p.y, p.z);
        l.intensity = 18;
      } else {
        l.intensity = 0;
      }
    }
  }

  /* ---------------------------------------------------------------- */

  _teardown() {
    for (const key in this.meshes) {
      const mesh = this.meshes[key];
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.meshes = {};
    if (this.masts) { this.group.remove(this.masts); this.masts = null; }
    for (const g of this._geometries) g.dispose();
    this._geometries.length = 0;
    for (const mat of this._materials) mat.dispose();
    this._materials.length = 0;
    for (const l of this.lights) this.group.remove(l);
    this.lights.length = 0;
    this.vehicles.length = 0;
    this.flyers.length = 0;
  }

  dispose() {
    this._offCity?.();
    this._teardown();
    const phys = this.ctx?.sys?.physics;
    if (phys?.world) {
      for (const b of this._proxies) phys.world.removeRigidBody(b);
    }
    this._proxies.length = 0;
    this.group.parent?.remove(this.group);
  }
}
