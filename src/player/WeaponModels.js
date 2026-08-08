import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Procedural viewmodel geometry.
 *
 * Every weapon is assembled from primitives by {@link PartBuilder}, which bakes
 * per-vertex albedo plus a packed `aMRE` attribute (metalness, roughness,
 * emissive strength, glow channel). That lets the *entire* weapon — dark
 * gunmetal, chrome, rubber and neon power cells — render from a single
 * MeshStandardMaterial, so a fully greebled gun costs one draw call per moving
 * part instead of one per bolt and rail rib.
 *
 * Glow channels (aMRE.w) are modulated at runtime by the `uGlowChan` uniform:
 *   0 = always on        1 = ammo remaining
 *   2 = charge level     3 = muzzle heat (flashes on fire)
 *
 * Weapon space: +X right, +Y up, -Z down the bore. Origin sits at the top of
 * the grip so hip/ADS poses are authored around the hand.
 */

/* ------------------------------------------------------------------ */
/* Surface specs                                                       */
/* ------------------------------------------------------------------ */

export const SURF = {
  frame:   { color: 0x272b33, metal: 0.94, rough: 0.47 },
  frameLt: { color: 0x3b424e, metal: 0.92, rough: 0.36 },
  steel:   { color: 0x848c98, metal: 1.00, rough: 0.22 },
  chrome:  { color: 0xc6ced9, metal: 1.00, rough: 0.07 },
  gunblue: { color: 0x1b2230, metal: 1.00, rough: 0.26 },
  poly:    { color: 0x121418, metal: 0.06, rough: 0.86 },
  rubber:  { color: 0x0a0c0f, metal: 0.02, rough: 0.97 },
  brass:   { color: 0xb98c3c, metal: 1.00, rough: 0.31 },
  copper:  { color: 0x9d5a32, metal: 1.00, rough: 0.36 },
  cable:   { color: 0x0d0f13, metal: 0.10, rough: 0.74 },
  carbon:  { color: 0x191d24, metal: 0.35, rough: 0.55 },
};

/** Emissive spec helper: `glow(0x2ff3ff, 4, 1)` = cyan, strength 4, ammo channel. */
export const glow = (color, strength = 3.0, chan = 0) => ({
  color, metal: 0.0, rough: 0.45, glow: strength, chan,
});

export const NEON = {
  cyan: 0x36f2ff,
  ice: 0x9df6ff,
  magenta: 0xff2f8e,
  violet: 0xa060ff,
  amber: 0xffa32c,
  ember: 0xff5a1e,
  lime: 0x9dff3c,
};

/* ------------------------------------------------------------------ */
/* Primitive helpers — all indexed, all with position/normal/uv        */
/* ------------------------------------------------------------------ */

const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
/** Cylinder whose axis runs along Z (down the bore). */
const tube = (r1, r2, len, seg = 12) => {
  const g = new THREE.CylinderGeometry(r1, r2, len, seg, 1, false);
  g.rotateX(Math.PI / 2);
  return g;
};
/** Cylinder whose axis runs along Y. */
const post = (r1, r2, len, seg = 10) => new THREE.CylinderGeometry(r1, r2, len, seg, 1, false);
/** Torus in the XY plane (axis along Z) — barrel rings, sight apertures. */
const ring = (r, t, seg = 18, tseg = 6) => new THREE.TorusGeometry(r, t, tseg, seg);
const ball = (r, seg = 10) => new THREE.SphereGeometry(r, seg, Math.max(4, seg >> 1));
const cone = (r, len, seg = 12) => {
  const g = new THREE.ConeGeometry(r, len, seg, 1, true);
  g.rotateX(-Math.PI / 2);
  return g;
};
const cable = (points, r = 0.004, seg = 14) => new THREE.TubeGeometry(
  new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2]))),
  seg, r, 5, false,
);

const _mat = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _eul = new THREE.Euler();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _col = new THREE.Color();

/**
 * Accumulates transformed primitives and merges them into one geometry with
 * baked per-vertex surface parameters.
 */
export class PartBuilder {
  constructor() {
    /** @type {THREE.BufferGeometry[]} */
    this.geos = [];
  }

  /**
   * @param {THREE.BufferGeometry} geo source primitive (consumed)
   * @param {{color:number, metal?:number, rough?:number, glow?:number, chan?:number}} spec
   */
  add(geo, spec, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1 } = {}) {
    // Normalise to non-indexed so every part merges without index juggling;
    // these meshes are a few hundred triangles each, the cost is noise.
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();

    _eul.set(rx, ry, rz, 'XYZ');
    _mat.compose(_pos.set(x, y, z), _quat.setFromEuler(_eul), _scl.set(sx, sy, sz));
    g.applyMatrix4(_mat);

    const n = g.attributes.position.count;
    const colors = new Float32Array(n * 3);
    const mre = new Float32Array(n * 4);
    _col.setHex(spec.color, THREE.SRGBColorSpace);
    const metal = spec.metal ?? 0.9;
    const rough = spec.rough ?? 0.4;
    const em = spec.glow ?? 0;
    const chan = spec.chan ?? 0;
    for (let i = 0; i < n; i++) {
      colors[i * 3] = _col.r; colors[i * 3 + 1] = _col.g; colors[i * 3 + 2] = _col.b;
      mre[i * 4] = metal; mre[i * 4 + 1] = rough; mre[i * 4 + 2] = em; mre[i * 4 + 3] = chan;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.setAttribute('aMRE', new THREE.BufferAttribute(mre, 4));
    if (g.attributes.uv1) g.deleteAttribute('uv1');
    this.geos.push(g);
    return this;
  }

  /** Repeat a primitive around the Z axis — chambers, coil bolts, vents. */
  radial(count, radius, factory, spec, opts = {}) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (opts.phase ?? 0);
      this.add(factory(i), spec, {
        ...opts,
        x: (opts.x ?? 0) + Math.cos(a) * radius,
        y: (opts.y ?? 0) + Math.sin(a) * radius,
        rz: (opts.rz ?? 0) + a,
      });
    }
    return this;
  }

  get empty() { return this.geos.length === 0; }

  /** Merge, recentre onto `pivot`, and hand back one geometry. */
  build(pivot = null) {
    if (!this.geos.length) return null;
    const merged = mergeGeometries(this.geos, false);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    if (pivot) merged.translate(-pivot[0], -pivot[1], -pivot[2]);
    merged.computeBoundingSphere();
    return merged;
  }
}

/* ------------------------------------------------------------------ */
/* Shared sub-assemblies                                               */
/* ------------------------------------------------------------------ */

/** Picatinny rail: a spine plus evenly spaced recoil lugs. */
function picatinny(b, { x = 0, y = 0, z0 = 0, z1 = -0.2, w = 0.044 }) {
  const len = Math.abs(z1 - z0);
  b.add(box(w, 0.008, len), SURF.frameLt, { x, y, z: (z0 + z1) / 2 });
  const slots = Math.max(3, Math.round(len / 0.024));
  for (let i = 0; i < slots; i++) {
    const t = (i + 0.5) / slots;
    b.add(box(w * 0.92, 0.009, 0.011), SURF.steel, { x, y: y + 0.008, z: z0 + (z1 - z0) * t });
  }
}

/** Ribbed grip panel — a stack of thin rubber ridges on the front strap. */
function gripRidges(b, { x = 0, y = 0, z = 0, rx = 0, count = 6, w = 0.038, r = 0.004, span = 0.09 }) {
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1) - 0.5;
    b.add(post(r, r, w, 6), SURF.rubber, {
      x, y: y + t * span * Math.cos(rx), z: z - t * span * Math.sin(rx),
      rz: Math.PI / 2, rx,
    });
  }
}

/**
 * Chromed cyber-gauntlet. Deliberately blocky and dark so it reads as an
 * augmented hand in silhouette rather than as failed anatomy.
 * @param {PartBuilder} b
 */
function gauntlet(b, { x = 0, y = 0, z = 0, roll = 0, pitch = 0, yaw = 0, accent = NEON.cyan, mirror = 1 }) {
  const px = (v) => x + v * mirror;
  // forearm sleeve, angled back and down out of frame
  b.add(post(0.036, 0.045, 0.20, 10), SURF.carbon, { x: px(0.012), y: y - 0.16, z: z + 0.10, rx: -0.62, rz: roll });
  b.add(post(0.038, 0.038, 0.026, 10), SURF.chrome, { x: px(0.008), y: y - 0.085, z: z + 0.048, rx: -0.62 });
  // glowing tendon line up the forearm
  b.add(box(0.006, 0.11, 0.004), glow(accent, 1.4, 0), { x: px(-0.02), y: y - 0.13, z: z + 0.088, rx: -0.62 });
  // wrist joint + back of hand plate
  b.add(ball(0.032, 10), SURF.frameLt, { x: px(0.004), y: y - 0.055, z: z + 0.030 });
  b.add(box(0.030, 0.070, 0.052), SURF.carbon, { x: px(0.020), y: y - 0.038, z: z + 0.006, rx: pitch + 0.18, rz: roll, ry: yaw });
  b.add(box(0.022, 0.050, 0.010), SURF.chrome, { x: px(0.034), y: y - 0.034, z: z + 0.006, rx: pitch + 0.18 });
  // four fingers curled around the front strap
  for (let i = 0; i < 4; i++) {
    const fy = y - 0.012 - i * 0.023;
    const curl = 0.10 + i * 0.03;
    b.add(box(0.030, 0.018, 0.020), SURF.carbon, { x: px(0.008), y: fy, z: z - 0.020, rx: curl });
    b.add(box(0.026, 0.016, 0.018), SURF.frameLt, { x: px(0.006), y: fy - 0.004, z: z - 0.038, rx: curl + 0.5 });
    if (i < 3) {
      b.add(box(0.028, 0.004, 0.004), glow(accent, 1.0, 0), { x: px(0.008), y: fy + 0.009, z: z - 0.026, rx: curl });
    }
  }
  // thumb laid over the frame
  b.add(box(0.016, 0.020, 0.044), SURF.carbon, { x: px(0.026), y: y - 0.014, z: z - 0.010, rx: 0.30, rz: roll - mirror * 0.35 });
  b.add(box(0.014, 0.016, 0.028), SURF.frameLt, { x: px(0.026), y: y + 0.002, z: z - 0.040, rx: 0.75 });
}

/* ------------------------------------------------------------------ */
/* Weapon 1 — WASP-9 machine pistol                                    */
/* ------------------------------------------------------------------ */

function buildWasp() {
  const body = new PartBuilder();
  const bolt = new PartBuilder();
  const mag = new PartBuilder();
  const hand = new PartBuilder();
  const support = new PartBuilder();
  const ACC = NEON.cyan;

  // --- receiver ---
  body.add(box(0.060, 0.080, 0.255), SURF.frame, { y: 0.006, z: -0.100 });
  body.add(box(0.064, 0.020, 0.24), SURF.gunblue, { y: 0.040, z: -0.100 });
  body.add(box(0.050, 0.018, 0.235), SURF.frameLt, { y: 0.052, z: -0.100 });
  picatinny(body, { y: 0.062, z0: -0.005, z1: -0.215, w: 0.046 });
  // milled lightening cuts on both flanks
  for (let i = 0; i < 3; i++) {
    const z = -0.055 - i * 0.055;
    body.add(box(0.066, 0.030, 0.034), SURF.poly, { y: 0.004, z });
  }
  // side glow strips
  body.add(box(0.004, 0.008, 0.145), glow(ACC, 1.7, 0), { x: -0.031, y: 0.024, z: -0.105 });
  body.add(box(0.004, 0.008, 0.145), glow(ACC, 1.7, 0), { x: 0.031, y: 0.024, z: -0.105 });
  // ammo counter panel (dims as the mag empties)
  body.add(box(0.003, 0.024, 0.044), glow(NEON.ice, 2.2, 1), { x: -0.032, y: -0.010, z: -0.045 });
  body.add(box(0.005, 0.032, 0.052), SURF.poly, { x: -0.030, y: -0.010, z: -0.045 });
  // ejection port cut, right flank
  body.add(box(0.007, 0.030, 0.070), SURF.poly, { x: 0.030, y: 0.030, z: -0.062 });

  // --- barrel + shroud ---
  body.add(tube(0.024, 0.024, 0.150, 14), SURF.frame, { y: 0.018, z: -0.300 });
  for (let i = 0; i < 6; i++) {
    body.add(ring(0.0255, 0.0035, 14, 5), SURF.frameLt, { y: 0.018, z: -0.238 - i * 0.024 });
  }
  // vent slots through the shroud
  for (let i = 0; i < 4; i++) {
    body.add(box(0.056, 0.008, 0.016), SURF.poly, { y: 0.018, z: -0.250 - i * 0.024, rz: 0.4 });
  }
  body.add(tube(0.0105, 0.0105, 0.26, 10), SURF.steel, { y: 0.018, z: -0.290 });
  body.add(box(0.048, 0.014, 0.135), SURF.frame, { y: -0.004, z: -0.300 });
  // muzzle brake
  body.add(tube(0.020, 0.017, 0.052, 12), SURF.frameLt, { y: 0.018, z: -0.398 });
  for (let i = 0; i < 3; i++) {
    body.add(box(0.046, 0.006, 0.010), SURF.poly, { y: 0.018, z: -0.386 - i * 0.014 });
  }
  body.add(ring(0.0165, 0.0028, 14, 5), glow(NEON.ember, 5.0, 3), { y: 0.018, z: -0.4245 });

  // --- sights (rear aperture + front post, both on y = 0.078) ---
  body.add(box(0.026, 0.030, 0.010), SURF.frameLt, { y: 0.076, z: -0.030 });
  body.add(ring(0.0092, 0.0026, 14, 5), SURF.steel, { y: 0.078, z: -0.026 });
  body.add(ring(0.0062, 0.0013, 12, 4), glow(ACC, 2.0, 0), { y: 0.078, z: -0.0245 });
  body.add(box(0.008, 0.034, 0.008), SURF.frameLt, { y: 0.062, z: -0.330 });
  body.add(box(0.0035, 0.0035, 0.0035), glow(NEON.ice, 3.4, 0), { y: 0.078, z: -0.330 });

  // --- handguard + fore grip ---
  body.add(box(0.052, 0.046, 0.120), SURF.poly, { y: -0.028, z: -0.272 });
  for (let i = 0; i < 5; i++) {
    body.add(box(0.056, 0.006, 0.008), SURF.carbon, { y: -0.028, z: -0.222 - i * 0.024 });
  }
  body.add(box(0.030, 0.062, 0.030), SURF.rubber, { y: -0.076, z: -0.258, rx: 0.20 });
  gripRidges(support, { y: -0.076, z: -0.258, rx: 0.20, count: 4, w: 0.032, r: 0.0035, span: 0.046 });

  // --- grip, trigger, guard ---
  body.add(box(0.038, 0.118, 0.052), SURF.poly, { y: -0.086, z: 0.016, rx: 0.22 });
  body.add(box(0.042, 0.026, 0.056), SURF.frame, { y: -0.026, z: 0.006 });
  gripRidges(body, { y: -0.090, z: 0.031, rx: 0.22, count: 6, w: 0.040, r: 0.0042, span: 0.088 });
  body.add(ring(0.026, 0.0048, 14, 5), SURF.frame, { y: -0.040, z: -0.030, ry: Math.PI / 2 });
  body.add(box(0.009, 0.028, 0.007), SURF.steel, { y: -0.034, z: -0.032, rx: -0.18 });
  body.add(box(0.044, 0.030, 0.062), SURF.frame, { y: -0.032, z: -0.074 });

  // --- folding stock + cabling ---
  body.add(tube(0.008, 0.008, 0.135, 8), SURF.frame, { x: 0.026, y: 0.028, z: 0.086 });
  body.add(tube(0.008, 0.008, 0.135, 8), SURF.frame, { x: -0.026, y: 0.028, z: 0.086 });
  body.add(box(0.056, 0.078, 0.020), SURF.poly, { y: 0.018, z: 0.150 });
  body.add(box(0.058, 0.016, 0.026), SURF.rubber, { y: -0.018, z: 0.150 });
  body.add(box(0.034, 0.018, 0.080), SURF.poly, { y: 0.056, z: 0.082 });
  body.add(box(0.010, 0.006, 0.070), glow(ACC, 1.2, 0), { x: 0.018, y: 0.062, z: 0.082 });
  body.add(cable([
    [0.031, -0.008, 0.020], [0.048, 0.008, 0.052], [0.040, 0.030, 0.100], [0.014, 0.030, 0.146],
  ], 0.0045), SURF.cable);
  body.add(cable([
    [-0.031, -0.004, -0.010], [-0.050, 0.014, 0.030], [-0.038, 0.034, 0.090], [-0.012, 0.028, 0.146],
  ], 0.0038), SURF.cable);

  // --- bolt / charging handle (reciprocates on fire, racks on reload) ---
  bolt.add(box(0.014, 0.014, 0.088), SURF.steel, { x: -0.034, y: 0.046, z: -0.060 });
  bolt.add(box(0.030, 0.014, 0.026), SURF.frameLt, { x: -0.046, y: 0.046, z: -0.024 });
  bolt.add(box(0.006, 0.006, 0.020), glow(ACC, 1.5, 0), { x: -0.058, y: 0.046, z: -0.024 });

  // --- magazine (pivot at the mag well lip) ---
  mag.add(box(0.032, 0.150, 0.060), SURF.frame, { y: -0.120, z: -0.070, rx: 0.05 });
  mag.add(box(0.034, 0.008, 0.062), SURF.frameLt, { y: -0.050, z: -0.071 });
  mag.add(box(0.038, 0.014, 0.070), SURF.poly, { y: -0.196, z: -0.066 });
  mag.add(box(0.003, 0.104, 0.026), glow(ACC, 2.1, 1), { x: -0.0165, y: -0.120, z: -0.070, rx: 0.05 });
  mag.add(box(0.003, 0.104, 0.026), glow(ACC, 2.1, 1), { x: 0.0165, y: -0.120, z: -0.070, rx: 0.05 });
  for (let i = 0; i < 4; i++) {
    mag.add(box(0.034, 0.005, 0.062), SURF.carbon, { y: -0.076 - i * 0.030, z: -0.070, rx: 0.05 });
  }

  gauntlet(hand, { x: 0.004, y: -0.030, z: 0.020, accent: ACC });
  gauntlet(support, { x: -0.004, y: -0.020, z: -0.252, accent: ACC, mirror: -1, pitch: -0.25 });

  return {
    id: 'wasp',
    name: 'WASP-9',
    parts: [
      { name: 'body', geo: body.build(), pivot: [0, 0, 0] },
      { name: 'bolt', geo: bolt.build([0, 0.046, -0.060]), pivot: [0, 0.046, -0.060] },
      { name: 'mag', geo: mag.build([0, -0.046, -0.070]), pivot: [0, -0.046, -0.070] },
      { name: 'hand', geo: hand.build([0, -0.030, 0.020]), pivot: [0, -0.030, 0.020] },
      { name: 'support', geo: support.build([0, -0.060, -0.255]), pivot: [0, -0.060, -0.255] },
    ],
    anchors: {
      muzzle: [0, 0.018, -0.432],
      eject: [0.042, 0.036, -0.062],
      sight: [0, 0.078, -0.030],
    },
  };
}

/* ------------------------------------------------------------------ */
/* Weapon 2 — MAGNAT .500 heavy revolver                               */
/* ------------------------------------------------------------------ */

function buildMagnat() {
  const body = new PartBuilder();
  const yoke = new PartBuilder();     // crane — swings the cylinder out
  const cyl = new PartBuilder();      // spins inside the yoke
  const hammer = new PartBuilder();
  const hand = new PartBuilder();
  const ACC = NEON.amber;
  const CY = -0.070;                  // cylinder centre, Z

  // --- frame ---
  body.add(box(0.036, 0.086, 0.150), SURF.gunblue, { y: 0.012, z: -0.020 });
  body.add(box(0.040, 0.040, 0.056), SURF.gunblue, { y: 0.030, z: 0.036 });
  body.add(box(0.052, 0.062, 0.040), SURF.gunblue, { y: 0.012, z: -0.128 });   // front strap over the crane
  body.add(box(0.030, 0.020, 0.100), SURF.frameLt, { y: 0.050, z: -0.040 });   // top strap
  // engraved glow inlay down the flanks
  body.add(box(0.003, 0.006, 0.100), glow(ACC, 1.5, 0), { x: -0.019, y: 0.030, z: -0.020 });
  body.add(box(0.003, 0.006, 0.100), glow(ACC, 1.5, 0), { x: 0.019, y: 0.030, z: -0.020 });

  // --- octagonal barrel with vented rib ---
  body.add(tube(0.027, 0.027, 0.215, 8), SURF.gunblue, { y: 0.020, z: -0.250, rz: Math.PI / 8 });
  body.add(box(0.026, 0.016, 0.215), SURF.gunblue, { y: 0.046, z: -0.250 });
  for (let i = 0; i < 5; i++) {
    body.add(box(0.028, 0.010, 0.012), SURF.poly, { y: 0.049, z: -0.190 - i * 0.030 });
  }
  body.add(box(0.036, 0.030, 0.170), SURF.gunblue, { y: -0.010, z: -0.250 });  // underlug
  body.add(tube(0.0085, 0.0085, 0.160, 10), SURF.steel, { y: -0.014, z: -0.250 }); // ejector rod
  body.add(tube(0.0125, 0.0125, 0.020, 10), SURF.frameLt, { y: -0.014, z: -0.336 });
  body.add(tube(0.0135, 0.0135, 0.230, 12), SURF.poly, { y: 0.020, z: -0.250 }); // bore liner
  body.add(ring(0.0245, 0.004, 16, 6), SURF.chrome, { y: 0.020, z: -0.357 });
  body.add(ring(0.0175, 0.0026, 14, 5), glow(NEON.ember, 5.0, 3), { y: 0.020, z: -0.358 });

  // --- sights ---
  body.add(box(0.026, 0.024, 0.012), SURF.frameLt, { y: 0.066, z: 0.018 });
  body.add(box(0.006, 0.012, 0.010), SURF.poly, { y: 0.074, z: 0.014 });
  body.add(box(0.0035, 0.010, 0.004), glow(ACC, 2.2, 0), { x: -0.008, y: 0.074, z: 0.013 });
  body.add(box(0.0035, 0.010, 0.004), glow(ACC, 2.2, 0), { x: 0.008, y: 0.074, z: 0.013 });
  body.add(box(0.007, 0.026, 0.008), SURF.frameLt, { y: 0.066, z: -0.348 });
  body.add(box(0.004, 0.005, 0.005), glow(NEON.ice, 3.4, 0), { y: 0.076, z: -0.348 });

  // --- grip: big rubber target stock with a chrome backstrap ---
  body.add(box(0.044, 0.132, 0.062), SURF.rubber, { y: -0.096, z: 0.044, rx: 0.30 });
  body.add(box(0.048, 0.030, 0.056), SURF.frame, { y: -0.034, z: 0.026 });
  body.add(box(0.014, 0.130, 0.014), SURF.chrome, { y: -0.096, z: 0.074, rx: 0.30 });
  body.add(box(0.046, 0.020, 0.058), SURF.frameLt, { y: -0.160, z: 0.062 });
  for (let i = 0; i < 3; i++) {
    body.add(post(0.010, 0.010, 0.046, 8), SURF.rubber, {
      y: -0.062 - i * 0.036, z: 0.012 - i * 0.011, rz: Math.PI / 2, rx: 0.30,
    });
  }
  body.add(box(0.020, 0.016, 0.018), glow(ACC, 1.6, 1), { x: -0.023, y: -0.052, z: 0.048, ry: 0.2 });

  // --- trigger + guard ---
  body.add(ring(0.028, 0.0055, 16, 6), SURF.gunblue, { y: -0.044, z: -0.030, ry: Math.PI / 2 });
  body.add(box(0.010, 0.030, 0.008), SURF.chrome, { y: -0.038, z: -0.032, rx: -0.20 });

  // --- hammer (cocks back between shots) ---
  hammer.add(box(0.012, 0.030, 0.016), SURF.chrome, { y: 0.062, z: 0.052 });
  hammer.add(box(0.018, 0.014, 0.014), SURF.frameLt, { y: 0.074, z: 0.058 });
  hammer.add(box(0.010, 0.008, 0.006), glow(ACC, 1.4, 0), { y: 0.078, z: 0.058 });

  // --- crane + cylinder ---
  yoke.add(box(0.012, 0.028, 0.070), SURF.frameLt, { x: -0.026, y: 0.014, z: CY });
  yoke.add(post(0.007, 0.007, 0.080, 8), SURF.steel, { x: -0.030, y: 0.014, z: CY });

  cyl.add(tube(0.038, 0.038, 0.078, 16), SURF.gunblue, { y: 0.014, z: CY });
  cyl.add(ring(0.0385, 0.0035, 18, 6), SURF.frameLt, { y: 0.014, z: CY - 0.036 });
  cyl.add(ring(0.0385, 0.0035, 18, 6), SURF.frameLt, { y: 0.014, z: CY + 0.036 });
  // flutes
  cyl.radial(6, 0.034, () => box(0.016, 0.010, 0.056), SURF.poly, { y: 0.014, z: CY });
  // chambers with brass case heads that fade out as rounds are spent
  cyl.radial(6, 0.022, () => tube(0.0095, 0.0095, 0.082, 8), SURF.poly, { y: 0.014, z: CY, phase: 0.5 });
  cyl.radial(6, 0.022, () => tube(0.0105, 0.0105, 0.006, 8), SURF.brass, { y: 0.014, z: CY + 0.040, phase: 0.5 });
  cyl.radial(6, 0.022, () => ring(0.0068, 0.0016, 10, 4), glow(ACC, 2.4, 1), { y: 0.014, z: CY + 0.0435, phase: 0.5 });
  cyl.add(post(0.006, 0.006, 0.086, 8), SURF.steel, { y: 0.014, z: CY, rx: Math.PI / 2 });
  // cylinder gap glow — the "hot" ring channel
  cyl.add(ring(0.0392, 0.0022, 18, 5), glow(NEON.ember, 3.4, 3), { y: 0.014, z: CY - 0.040 });

  gauntlet(hand, { x: 0.004, y: -0.040, z: 0.048, accent: ACC, pitch: 0.10 });

  return {
    id: 'magnat',
    name: 'MAGNAT .500',
    parts: [
      { name: 'body', geo: body.build(), pivot: [0, 0, 0] },
      { name: 'hammer', geo: hammer.build([0, 0.052, 0.058]), pivot: [0, 0.052, 0.058] },
      { name: 'yoke', geo: yoke.build([-0.030, 0.014, CY]), pivot: [-0.030, 0.014, CY] },
      { name: 'cyl', geo: cyl.build([0, 0.014, CY]), pivot: [0, 0.014, CY], parent: 'yoke' },
      { name: 'hand', geo: hand.build([0, -0.040, 0.048]), pivot: [0, -0.040, 0.048] },
    ],
    anchors: {
      muzzle: [0, 0.020, -0.366],
      eject: [0, 0.014, -0.030],
      sight: [0, 0.074, 0.014],
    },
  };
}

/* ------------------------------------------------------------------ */
/* Weapon 3 — VOLTLINE rail projector                                  */
/* ------------------------------------------------------------------ */

function buildVoltline() {
  const body = new PartBuilder();
  const cell = new PartBuilder();     // power cell, ejected on reload
  const coils = new PartBuilder();    // accelerator rings, spin while charging
  const hand = new PartBuilder();
  const support = new PartBuilder();
  const ACC = NEON.violet;
  const HOT = NEON.magenta;

  // --- chassis ---
  body.add(box(0.070, 0.100, 0.300), SURF.frame, { y: 0.014, z: -0.100 });
  body.add(box(0.086, 0.028, 0.280), SURF.carbon, { y: 0.056, z: -0.105 });
  body.add(box(0.078, 0.016, 0.150), SURF.frameLt, { y: -0.038, z: -0.150 });
  // angled shoulder brace
  body.add(box(0.062, 0.086, 0.030), SURF.poly, { y: 0.030, z: 0.070 });
  body.add(box(0.070, 0.020, 0.026), SURF.rubber, { y: -0.012, z: 0.074 });
  body.add(box(0.050, 0.060, 0.060), SURF.frame, { y: 0.030, z: 0.036, rx: -0.12 });
  // heat sink fins
  for (let i = 0; i < 7; i++) {
    body.add(box(0.076, 0.026, 0.008), SURF.frameLt, { y: 0.080, z: -0.020 - i * 0.024 });
  }
  body.add(box(0.024, 0.010, 0.170), glow(ACC, 1.5, 0), { y: 0.094, z: -0.100 });
  // side vents
  for (let i = 0; i < 4; i++) {
    body.add(box(0.076, 0.020, 0.012), SURF.poly, { y: -0.006, z: -0.040 - i * 0.030, rz: 0.35 });
  }
  body.add(box(0.003, 0.010, 0.180), glow(ACC, 1.6, 0), { x: 0.036, y: 0.030, z: -0.100 });
  body.add(box(0.003, 0.010, 0.180), glow(ACC, 1.6, 0), { x: -0.036, y: 0.030, z: -0.100 });

  // --- twin accelerator rails + emitter ---
  body.add(box(0.014, 0.020, 0.300), SURF.chrome, { x: 0.026, y: 0.024, z: -0.330 });
  body.add(box(0.014, 0.020, 0.300), SURF.chrome, { x: -0.026, y: 0.024, z: -0.330 });
  body.add(box(0.008, 0.006, 0.290), glow(HOT, 2.0, 2), { x: 0.026, y: 0.036, z: -0.330 });
  body.add(box(0.008, 0.006, 0.290), glow(HOT, 2.0, 2), { x: -0.026, y: 0.036, z: -0.330 });
  body.add(box(0.070, 0.010, 0.290), SURF.carbon, { y: 0.010, z: -0.330 });
  // emitter head
  body.add(tube(0.046, 0.038, 0.052, 10), SURF.frameLt, { y: 0.024, z: -0.482 });
  body.add(ring(0.034, 0.006, 14, 6), SURF.chrome, { y: 0.024, z: -0.500 });
  body.add(ring(0.026, 0.005, 14, 5), glow(HOT, 2.4, 2), { y: 0.024, z: -0.504 });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    body.add(box(0.012, 0.030, 0.050), SURF.frameLt, {
      x: Math.cos(a) * 0.040, y: 0.024 + Math.sin(a) * 0.040, z: -0.512, rz: a,
    });
  }
  body.add(ring(0.020, 0.004, 12, 5), glow(NEON.ice, 4.0, 3), { y: 0.024, z: -0.524 });

  // --- accelerator coils (spin up while charging) ---
  for (let i = 0; i < 4; i++) {
    const z = -0.230 - i * 0.070;
    coils.add(ring(0.038, 0.008, 16, 6), SURF.copper, { y: 0.024, z });
    coils.add(ring(0.030, 0.0035, 14, 5), glow(HOT, 1.8, 2), { y: 0.024, z });
    coils.radial(4, 0.038, () => box(0.010, 0.010, 0.014), SURF.frameLt, { y: 0.024, z, phase: 0.4 });
  }

  // --- optic ---
  body.add(box(0.044, 0.036, 0.070), SURF.poly, { y: 0.104, z: -0.070 });
  body.add(ring(0.016, 0.004, 14, 5), SURF.chrome, { y: 0.104, z: -0.106 });
  body.add(tube(0.014, 0.014, 0.004, 12), glow(NEON.ice, 2.0, 0), { y: 0.104, z: -0.104 });
  body.add(box(0.006, 0.006, 0.004), glow(HOT, 3.2, 0), { y: 0.104, z: -0.108 });
  body.add(box(0.030, 0.010, 0.010), SURF.frameLt, { y: 0.120, z: -0.040 });

  // --- grip + trigger ---
  body.add(box(0.042, 0.126, 0.056), SURF.poly, { y: -0.086, z: 0.030, rx: 0.26 });
  gripRidges(body, { y: -0.090, z: 0.044, rx: 0.26, count: 6, w: 0.044, r: 0.0045, span: 0.092 });
  body.add(box(0.048, 0.030, 0.060), SURF.frame, { y: -0.026, z: 0.018 });
  body.add(ring(0.028, 0.005, 14, 5), SURF.frame, { y: -0.042, z: -0.024, ry: Math.PI / 2 });
  body.add(box(0.010, 0.030, 0.008), SURF.chrome, { y: -0.036, z: -0.026, rx: -0.18 });
  // fore grip
  body.add(box(0.034, 0.070, 0.038), SURF.rubber, { y: -0.078, z: -0.196, rx: -0.14 });
  body.add(box(0.014, 0.048, 0.008), glow(ACC, 1.4, 2), { x: -0.019, y: -0.078, z: -0.196, rx: -0.14 });

  // --- cabling from the cell into the receiver ---
  body.add(cable([
    [-0.040, -0.030, 0.010], [-0.062, -0.010, -0.040], [-0.058, 0.014, -0.100], [-0.036, 0.020, -0.150],
  ], 0.0055), SURF.cable);
  body.add(cable([
    [0.040, -0.028, 0.000], [0.064, 0.000, -0.050], [0.056, 0.030, -0.120], [0.034, 0.030, -0.170],
  ], 0.0048), SURF.cable);

  // --- power cell (pivot at the top of the cell housing) ---
  cell.add(box(0.052, 0.084, 0.100), SURF.frame, { x: -0.046, y: -0.030, z: -0.030 });
  cell.add(box(0.020, 0.070, 0.086), glow(HOT, 2.4, 1), { x: -0.070, y: -0.030, z: -0.030 });
  cell.add(box(0.056, 0.014, 0.104), SURF.frameLt, { x: -0.046, y: 0.014, z: -0.030 });
  cell.add(box(0.056, 0.014, 0.104), SURF.frameLt, { x: -0.046, y: -0.074, z: -0.030 });
  for (let i = 0; i < 3; i++) {
    cell.add(box(0.058, 0.006, 0.010), SURF.chrome, { x: -0.046, y: -0.052 + i * 0.030, z: -0.030 });
  }
  cell.add(post(0.008, 0.008, 0.030, 8), SURF.copper, { x: -0.046, y: 0.026, z: -0.062 });

  gauntlet(hand, { x: 0.004, y: -0.030, z: 0.034, accent: ACC });
  gauntlet(support, { x: -0.004, y: -0.020, z: -0.190, accent: ACC, mirror: -1, pitch: -0.30 });

  return {
    id: 'voltline',
    name: 'VOLTLINE RP',
    parts: [
      { name: 'body', geo: body.build(), pivot: [0, 0, 0] },
      { name: 'coils', geo: coils.build([0, 0.024, -0.335]), pivot: [0, 0.024, -0.335] },
      { name: 'cell', geo: cell.build([-0.046, 0.020, -0.030]), pivot: [-0.046, 0.020, -0.030] },
      { name: 'hand', geo: hand.build([0, -0.030, 0.034]), pivot: [0, -0.030, 0.034] },
      { name: 'support', geo: support.build([0, -0.062, -0.192]), pivot: [0, -0.062, -0.192] },
    ],
    anchors: {
      muzzle: [0, 0.024, -0.536],
      eject: [-0.070, 0.030, -0.030],
      sight: [0, 0.104, -0.106],
    },
  };
}

export const WEAPON_BUILDERS = {
  wasp: buildWasp,
  magnat: buildMagnat,
  voltline: buildVoltline,
};

/**
 * Instantiate a weapon's Object3D hierarchy.
 * @param {string} id
 * @param {THREE.Material} material shared viewmodel material
 * @returns {{id:string, name:string, root:THREE.Group, nodes:Object, anchors:Object, geos:THREE.BufferGeometry[]}}
 */
export function buildWeapon(id, material) {
  const def = WEAPON_BUILDERS[id]();
  const root = new THREE.Group();
  root.name = `vm-${def.id}`;
  const nodes = {};
  const geos = [];
  const abs = {};

  for (const part of def.parts) {
    if (!part.geo) continue;
    const node = new THREE.Group();
    const parentAbs = part.parent ? abs[part.parent] : [0, 0, 0];
    node.position.set(
      part.pivot[0] - parentAbs[0],
      part.pivot[1] - parentAbs[1],
      part.pivot[2] - parentAbs[2],
    );
    abs[part.name] = part.pivot;
    const mesh = new THREE.Mesh(part.geo, material);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;   // geometry is baked at the pivot; never moves
    node.add(mesh);
    (part.parent ? nodes[part.parent] : root).add(node);
    nodes[part.name] = node;
    node.userData.rest = node.position.clone();
    geos.push(part.geo);
  }

  const anchors = {};
  for (const [key, p] of Object.entries(def.anchors)) {
    const a = new THREE.Object3D();
    a.position.set(p[0], p[1], p[2]);
    root.add(a);
    anchors[key] = a;
  }

  return { id: def.id, name: def.name, root, nodes, anchors, geos };
}
