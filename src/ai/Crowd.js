import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { System } from '../engine/Engine.js';
import { makeRng } from '../engine/Assets.js';
import { GROUP, groups } from '../engine/Physics.js';
import { buildNav, CROSS_NONE } from './CityNav.js';

/**
 * Procedural pedestrians.
 *
 * Every character is the same articulated rig — one InstancedMesh per body
 * part, posed analytically from a single phase parameter. Fourteen draw calls
 * carry the whole crowd.
 *
 * Navigation runs on the sidewalk graph from CityNav: peds follow block-edge
 * rings, turn corners, and cross roads at kerb crosswalks, yielding to traffic
 * they can see coming. Local avoidance is a uniform-grid neighbour query, and
 * a handful of kinematic capsules are leased to whoever is standing closest to
 * the player so you cannot walk through them.
 *
 * Emits: `crowd:ready` { count }
 */

/* ------------------------------------------------------------------ */
/* Rig proportions, in metres for a 1.0-scale (≈1.72 m) figure.        */
/* ------------------------------------------------------------------ */
const HIP_Y = 0.89;
const THIGH_L = 0.45;
const SHIN_L = 0.44;
const LEG_L = THIGH_L + SHIN_L;
const SHOULDER_Y = 0.56;
const SHOULDER_X = 0.185;
const HIP_X = 0.098;
const HEAD_Y = 0.70;
const ARM_L = 0.58;

const STATE_IDLE = 0;
const STATE_WALK = 1;
const STATE_HURRY = 2;

// Crowd is the most expensive CPU system after `render` — 7.0ms of a 33.3ms
// frame budget at the old low count, plus ~410 triangles a head. `low` and
// `medium` are cut to hold 30fps on integrated hardware; `high` and `ultra`
// keep the denser street. The spawn band below is deliberately left alone:
// CULL_RADIUS must stay above SPAWN_MAX or peds recycle the frame they spawn.
const QUALITY_COUNT = { low: 60, medium: 110, high: 320, ultra: 400 };

const LOD_NEAR = 42;
const LOD_MID = 92;
const CULL_RADIUS = 148;
const SPAWN_MIN = 112;
const SPAWN_MAX = 144;

/* ------------------------------------------------------------------ */
/* Matrix scratch — the rig is posed by hand rather than through an     */
/* Object3D tree so that 300 characters cost a few hundred microseconds.*/
/* ------------------------------------------------------------------ */
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _col = new THREE.Color();
const _mRoot = new THREE.Matrix4();
const _mHips = new THREE.Matrix4();
const _mSpine = new THREE.Matrix4();
const _mHead = new THREE.Matrix4();
const _mThighL = new THREE.Matrix4();
const _mThighR = new THREE.Matrix4();
const _mLimb = new THREE.Matrix4();
const _mOut = new THREE.Matrix4();

/** q = Rx(rx) · Ry(ry) — avoids Euler bookkeeping in the hot loop. */
function setQXY(q, rx, ry) {
  const hx = rx * 0.5;
  const hy = ry * 0.5;
  const sx = Math.sin(hx);
  const cx = Math.cos(hx);
  const sy = Math.sin(hy);
  const cy = Math.cos(hy);
  q.set(sx * cy, cx * sy, sx * sy, cx * cy);
}

function setQY(q, ry) {
  const h = ry * 0.5;
  q.set(0, Math.sin(h), 0, Math.cos(h));
}

function setQX(q, rx) {
  const h = rx * 0.5;
  q.set(Math.sin(h), 0, 0, Math.cos(h));
}

/** out = parent · T(t) · R(q) · S(s) */
function link(out, parent, tx, ty, tz, q, sx = 1, sy = sx, sz = sx) {
  _pos.set(tx, ty, tz);
  _scl.set(sx, sy, sz);
  out.compose(_pos, q, _scl);
  return out.premultiply(parent);
}

function shortestAngle(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/* ------------------------------------------------------------------ */
/* Procedural body-part geometry.                                      */
/* ------------------------------------------------------------------ */

/**
 * mergeGeometries refuses to mix indexed and non-indexed inputs, and the
 * polyhedra we use for heads are non-indexed. Flatten everything first.
 */
function mergeAll(list) {
  const flat = list.map((g) => {
    if (!g.index) return g;
    const n = g.toNonIndexed();
    g.dispose();
    return n;
  });
  return mergeGeometries(flat);
}

function limb(rTop, rBot, len, seg = 5) {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, seg, 1);
  g.translate(0, -len / 2, 0);
  return g;
}

function armGeo() {
  const upper = limb(0.058, 0.046, 0.32, 5);
  const fore = limb(0.046, 0.038, 0.28, 5);
  // A few degrees of baked elbow keeps the arm from reading as a broom handle.
  fore.rotateX(-0.22);
  fore.translate(0, -0.31, 0.01);
  const hand = new THREE.BoxGeometry(0.062, 0.10, 0.05);
  hand.rotateX(-0.22);
  hand.translate(0, -0.60, 0.055);
  return mergeAll([upper, fore, hand]);
}

function legGeo() {
  return limb(0.078, 0.058, THIGH_L, 5);
}

function shinGeo() {
  const calf = limb(0.058, 0.045, SHIN_L, 5);
  const foot = new THREE.BoxGeometry(0.096, 0.062, 0.24);
  foot.translate(0, -SHIN_L + 0.031, 0.052);
  return mergeAll([calf, foot]);
}

/** Torso. `long` grows a coat hem past the hips — the key silhouette split. */
function torsoGeo(long) {
  const parts = [];
  const chest = new THREE.CylinderGeometry(0.205, 0.158, 0.58, 6, 1);
  chest.scale(1, 1, 0.66);
  chest.translate(0, 0.30, 0);
  parts.push(chest);

  const yoke = new THREE.BoxGeometry(0.43, 0.115, 0.245);
  yoke.translate(0, 0.545, 0);
  parts.push(yoke);

  const neck = new THREE.CylinderGeometry(0.052, 0.068, 0.12, 5);
  neck.translate(0, 0.60, 0);
  parts.push(neck);

  if (long) {
    const hem = new THREE.CylinderGeometry(0.158, 0.215, 0.44, 6, 1);
    hem.scale(1, 1, 0.66);
    hem.translate(0, -0.22, 0);
    parts.push(hem);
    // Lapel wedge so the coat front catches a highlight.
    const lapel = new THREE.BoxGeometry(0.20, 0.30, 0.03);
    lapel.rotateX(0.08);
    lapel.translate(0, 0.36, 0.125);
    parts.push(lapel);
  } else {
    const hips = new THREE.CylinderGeometry(0.152, 0.135, 0.16, 6, 1);
    hips.scale(1, 1, 0.72);
    hips.translate(0, -0.06, 0);
    parts.push(hips);
  }
  return mergeAll(parts);
}

function headGeo() {
  const skull = new THREE.IcosahedronGeometry(0.116, 0);
  skull.scale(0.92, 1.14, 1.0);
  const jaw = new THREE.BoxGeometry(0.13, 0.075, 0.10);
  jaw.translate(0, -0.075, 0.045);
  return mergeAll([skull, jaw]);
}

function hoodGeo() {
  const cowl = new THREE.SphereGeometry(0.158, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.62);
  cowl.scale(1.0, 1.08, 1.12);
  cowl.translate(0, 0.006, -0.028);
  const peak = new THREE.CylinderGeometry(0.145, 0.11, 0.05, 8, 1, true);
  peak.rotateX(0.34);
  peak.translate(0, 0.052, 0.052);
  return mergeAll([cowl, peak]);
}

function packGeo() {
  const bag = new THREE.BoxGeometry(0.27, 0.34, 0.16);
  const flap = new THREE.BoxGeometry(0.24, 0.09, 0.175);
  flap.translate(0, 0.12, 0.005);
  return mergeAll([bag, flap]);
}

function umbrellaGeo() {
  const canopy = new THREE.ConeGeometry(0.53, 0.21, 9, 1, true);
  canopy.translate(0, 0.70, 0);
  const rim = new THREE.TorusGeometry(0.52, 0.012, 3, 9);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, 0.60, 0);
  const shaft = new THREE.CylinderGeometry(0.011, 0.011, 0.72, 4);
  shaft.translate(0, 0.36, 0);
  return mergeAll([canopy, rim, shaft]);
}

/** Emissive trim, worn just proud of the torso so it never z-fights. */
function trimGeo() {
  const band = new THREE.CylinderGeometry(0.212, 0.208, 0.032, 6, 1);
  band.scale(1, 1, 0.68);
  band.translate(0, 0.335, 0);
  const shoulder = new THREE.BoxGeometry(0.45, 0.022, 0.255);
  shoulder.translate(0, 0.545, 0);
  const stripeL = new THREE.BoxGeometry(0.022, 0.26, 0.02);
  stripeL.translate(-0.115, 0.40, 0.142);
  const stripeR = stripeL.clone();
  stripeR.translate(0.23, 0, 0);
  return mergeAll([band, shoulder, stripeL, stripeR]);
}

/* ------------------------------------------------------------------ */

const SKIN = [0xd8ac8c, 0xb07d55, 0x7a5236, 0x4d3323, 0xe8c4a2, 0x93603c];
const COAT = [
  0x1c2030, 0x14161c, 0x2b2434, 0x30201e, 0x1a2b2a, 0x232a38,
  0x3a2030, 0x101820, 0x2e2a20, 0x1f1524,
];
const COAT_ACCENT = [0x2a4d6e, 0x6e2440, 0x1f5a54, 0x5c3a12];
const PANTS = [0x14161d, 0x1b1d26, 0x22201c, 0x101318, 0x252833];
const TRIM_COLOURS = [0x39f6ff, 0xff2f8e, 0xffb03a, 0x7bff5c, 0xb47bff, 0xff5a3c];

export class Crowd extends System {
  static id = 'crowd';
  order = 60;

  constructor() {
    super();
    this.group = new THREE.Group();
    this.group.name = 'Crowd';
    this.peds = [];
    this.meshes = {};
    this.nav = null;
    this._geometries = [];
    this._materials = [];
    this._proxies = [];
    this._hashCell = 4.2;
    this._hash = new Map();
    this._push = { x: 0, z: 0, crowd: 0 };
    this._offCity = null;
    this._frame = 0;
    this._playerPos = new THREE.Vector3();
  }

  async init(ctx) {
    this.ctx = ctx;
    ctx.scene.add(this.group);
    if (ctx.city) this._build(ctx, ctx.city);
    else this._offCity = ctx.events.on('city:ready', (city) => this._build(ctx, city));
  }

  /* ---------------------------------------------------------------- */

  _build(ctx, city) {
    if (this.nav) this._teardown();
    this.nav = buildNav(city, ctx.sys.physics);

    const rng = makeRng(80553);
    const count = QUALITY_COUNT[ctx.state?.quality] ?? QUALITY_COUNT.high;

    this._buildPeds(rng, count);
    this._buildMeshes(ctx);
    this._buildProxies(ctx);
    this._seedPositions(rng, ctx);

    ctx.events.emit('crowd:ready', { count: this.peds.length });
  }

  _buildPeds(rng, count) {
    const lists = {
      torsoShort: [], torsoLong: [], hood: [], pack: [], umbrella: [], trim: [],
    };
    for (let i = 0; i < count; i++) {
      const scale = 0.92 + rng() * 0.17;
      const build = 0.88 + rng() * 0.30;
      const long = rng() < 0.42;
      const umbrella = rng() < 0.26;
      const hood = !umbrella && rng() < 0.34;
      const pack = rng() < 0.24;
      const trim = rng() < 0.40;
      const accent = rng() < 0.18;

      const p = {
        i,
        x: 0, z: 0, y: 0, ox: 0, oz: 0, oy: 0,
        heading: 0, oheading: 0,
        phase: rng() * Math.PI * 2, ophase: 0,
        speed: 0,
        cruise: 1.12 + rng() * 0.42,
        hurried: rng() < 0.22,
        node: 0, prevNode: -1,
        tx: 0, tz: 0,
        lat: (rng() * 2 - 1) * 0.85,
        crossing: CROSS_NONE,
        state: STATE_WALK,
        timer: rng() * 6,
        waitTimer: 0,
        lookYaw: 0,
        lookSeed: rng() * 100,
        avoidX: 0, avoidZ: 0,
        lod: 0,
        // appearance (fixed for the lifetime of the slot)
        scale, build, long, hood, pack, umbrella, trim,
        skin: SKIN[(rng() * SKIN.length) | 0],
        coat: accent
          ? COAT_ACCENT[(rng() * COAT_ACCENT.length) | 0]
          : COAT[(rng() * COAT.length) | 0],
        pants: PANTS[(rng() * PANTS.length) | 0],
        trimColour: TRIM_COLOURS[(rng() * TRIM_COLOURS.length) | 0],
        trimPower: 1.6 + rng() * 2.6,
        umbrellaColour: rng() < 0.2 ? 0x2a2f3c : 0x0d0f14,
        slots: {},
      };

      (long ? lists.torsoLong : lists.torsoShort).push(i);
      p.slots.torso = (long ? lists.torsoLong.length : lists.torsoShort.length) - 1;
      if (hood) { lists.hood.push(i); p.slots.hood = lists.hood.length - 1; }
      if (pack) { lists.pack.push(i); p.slots.pack = lists.pack.length - 1; }
      if (umbrella) { lists.umbrella.push(i); p.slots.umbrella = lists.umbrella.length - 1; }
      if (trim) { lists.trim.push(i); p.slots.trim = lists.trim.length - 1; }

      this.peds.push(p);
    }
    this.lists = lists;
  }

  _instanced(name, geo, mat, count) {
    const m = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
    m.count = count;
    m.frustumCulled = false;
    m.castShadow = false;
    m.receiveShadow = false;
    m.name = `crowd:${name}`;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(m);
    this.meshes[name] = m;
    this._geometries.push(geo);
    return m;
  }

  _buildMeshes(ctx) {
    const n = this.peds.length;

    const body = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.58, metalness: 0.06, flatShading: true,
    });
    const skin = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.72, metalness: 0.0, flatShading: true,
    });
    const brolly = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.34, metalness: 0.18, side: THREE.DoubleSide, flatShading: true,
    });
    const glow = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: true });
    this._materials.push(body, skin, brolly, glow);

    const blob = ctx.sys.assets.canvasTexture('ai-blob', 128, (c, s) => {
      const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.45, 'rgba(255,255,255,0.72)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    }, { srgb: false, wrap: THREE.ClampToEdgeWrapping });
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x000000, alphaMap: blob, transparent: true, opacity: 0.42,
      depthWrite: false, fog: true,
    });
    this._materials.push(shadowMat);

    const disc = new THREE.CircleGeometry(0.44, 10);
    disc.rotateX(-Math.PI / 2);

    this._instanced('shadow', disc, shadowMat, n);
    this._instanced('torsoShort', torsoGeo(false), body, this.lists.torsoShort.length);
    this._instanced('torsoLong', torsoGeo(true), body, this.lists.torsoLong.length);
    this._instanced('head', headGeo(), skin, n);
    this._instanced('hood', hoodGeo(), body, this.lists.hood.length);
    this._instanced('armL', armGeo(), body, n);
    this._instanced('armR', armGeo(), body, n);
    this._instanced('thighL', legGeo(), body, n);
    this._instanced('thighR', legGeo(), body, n);
    this._instanced('shinL', shinGeo(), body, n);
    this._instanced('shinR', shinGeo(), body, n);
    this._instanced('pack', packGeo(), body, this.lists.pack.length);
    this._instanced('umbrella', umbrellaGeo(), brolly, this.lists.umbrella.length);
    this._instanced('trim', trimGeo(), glow, this.lists.trim.length);

    // Instance colours never change, so paint them once.
    for (const p of this.peds) {
      const torso = p.long ? this.meshes.torsoLong : this.meshes.torsoShort;
      torso.setColorAt(p.slots.torso, _col.set(p.coat));
      this.meshes.head.setColorAt(p.i, _col.set(p.skin));
      this.meshes.armL.setColorAt(p.i, _col.set(p.coat));
      this.meshes.armR.setColorAt(p.i, _col.set(p.coat));
      this.meshes.thighL.setColorAt(p.i, _col.set(p.pants));
      this.meshes.thighR.setColorAt(p.i, _col.set(p.pants));
      this.meshes.shinL.setColorAt(p.i, _col.set(p.pants));
      this.meshes.shinR.setColorAt(p.i, _col.set(p.pants));
      if (p.hood) this.meshes.hood.setColorAt(p.slots.hood, _col.set(p.coat).multiplyScalar(1.15));
      if (p.pack) this.meshes.pack.setColorAt(p.slots.pack, _col.set(p.coat).multiplyScalar(0.7));
      if (p.umbrella) this.meshes.umbrella.setColorAt(p.slots.umbrella, _col.set(p.umbrellaColour));
      if (p.trim) {
        this.meshes.trim.setColorAt(p.slots.trim, _col.set(p.trimColour).multiplyScalar(p.trimPower));
      }
    }
    for (const m of Object.values(this.meshes)) {
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  /** Eight leased capsules give the player something solid to bump into. */
  _buildProxies(ctx) {
    const phys = ctx.sys.physics;
    if (!phys?.RAPIER) return;
    const R = phys.RAPIER;
    for (let i = 0; i < 8; i++) {
      const bodyDesc = R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -600, 0);
      const b = phys.world.createRigidBody(bodyDesc);
      phys.world.createCollider(
        R.ColliderDesc.capsule(0.52, 0.30).setCollisionGroups(groups(GROUP.PROP, 0xffff)),
        b,
      );
      this._proxies.push(b);
    }
  }

  _seedPositions(rng, ctx) {
    const nav = this.nav;
    const px = ctx.player?.position.x ?? 0;
    const pz = ctx.player?.position.z ?? 0;
    for (const p of this.peds) {
      const node = nav.nodeInBand(rng, px, pz, 4, CULL_RADIUS * 0.92);
      p.node = node;
      p.prevNode = -1;
      p.x = nav.nx[node] + (rng() * 2 - 1) * 0.8;
      p.z = nav.nz[node] + (rng() * 2 - 1) * 0.8;
      p.y = nav.walkY;
      this._pickTarget(p, rng);
      p.heading = Math.atan2(p.tx - p.x, p.tz - p.z);
      p.state = rng() < 0.08 ? STATE_IDLE : (p.hurried && rng() < 0.5 ? STATE_HURRY : STATE_WALK);
      p.speed = p.state === STATE_IDLE ? 0 : p.cruise;
      p.ox = p.x; p.oz = p.z; p.oy = p.y;
      p.oheading = p.heading; p.ophase = p.phase;
    }
    this._rng = rng;
  }

  /* ---------------------------------------------------------------- */
  /* Navigation                                                        */
  /* ---------------------------------------------------------------- */

  _pickTarget(p, rng) {
    const nav = this.nav;
    const adj = nav.adj[p.node];
    const cross = nav.adjCross[p.node];
    const hx = Math.sin(p.heading);
    const hz = Math.cos(p.heading);

    let best = -1;
    let bestW = -1;
    for (let k = 0; k < adj.length; k++) {
      const j = adj[k];
      if (j === p.prevNode && adj.length > 1) continue;
      const dx = nav.nx[j] - nav.nx[p.node];
      const dz = nav.nz[j] - nav.nz[p.node];
      const len = Math.hypot(dx, dz) || 1;
      const align = (dx / len) * hx + (dz / len) * hz;
      let w = (0.30 + 0.70 * Math.max(0, align)) * (0.55 + rng() * 0.9);
      if (cross[k] !== CROSS_NONE) w *= 0.45;
      if (w > bestW) { bestW = w; best = k; }
    }
    if (best < 0) best = 0;

    const j = adj[best];
    p.prevNode = p.node;
    p.node = j;
    p.crossing = cross[best];
    // Walk offset to one side of the centreline so peds do not file single-lane.
    const band = p.crossing === CROSS_NONE ? nav.walkBand : nav.asphaltHalf * 0.45;
    p.lat = THREE.MathUtils.clamp(p.lat + (rng() * 2 - 1) * 0.5, -band, band);
    const dx = nav.nx[j] - nav.nx[p.prevNode];
    const dz = nav.nz[j] - nav.nz[p.prevNode];
    const len = Math.hypot(dx, dz) || 1;
    // Perpendicular of the travel direction.
    p.tx = nav.nx[j] + (-dz / len) * p.lat;
    p.tz = nav.nz[j] + (dx / len) * p.lat;
  }

  fixedUpdate(dt, ctx) {
    if (!this.nav) return;
    const nav = this.nav;
    const rng = this._rng;
    const peds = this.peds;
    const cam = ctx.camera.position;
    const player = ctx.player?.position ?? cam;
    this._playerPos.copy(player);

    this._rebuildHash();
    const traffic = ctx.sys.traffic;

    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      p.ox = p.x; p.oz = p.z; p.oy = p.y;
      p.oheading = p.heading; p.ophase = p.phase;

      const dxc = p.x - cam.x;
      const dzc = p.z - cam.z;
      const dist2 = dxc * dxc + dzc * dzc;
      p.lod = dist2 < LOD_NEAR * LOD_NEAR ? 0 : dist2 < LOD_MID * LOD_MID ? 1 : 2;

      if (dist2 > CULL_RADIUS * CULL_RADIUS) {
        this._recycle(p, rng, player.x, player.z);
        continue;
      }

      // --- state machine ---
      p.timer -= dt;
      if (p.state === STATE_IDLE) {
        if (p.timer <= 0) {
          p.state = p.hurried ? STATE_HURRY : STATE_WALK;
          p.timer = 6 + rng() * 14;
        }
      } else if (p.timer <= 0) {
        if (rng() < 0.22) { p.state = STATE_IDLE; p.timer = 1.5 + rng() * 4.5; } else {
          p.state = rng() < 0.24 ? STATE_HURRY : STATE_WALK;
          p.timer = 5 + rng() * 12;
        }
      }

      const targetDx = p.tx - p.x;
      const targetDz = p.tz - p.z;
      const targetD = Math.hypot(targetDx, targetDz);

      if (targetD < 0.7) {
        if (p.waitTimer > 0) {
          p.waitTimer -= dt;
          p.speed *= 0.80;
          this._integrate(p, dt, nav, player);
          continue;
        }
        const keepNode = p.node;
        const keepPrev = p.prevNode;
        const keepTx = p.tx;
        const keepTz = p.tz;
        this._pickTarget(p, rng);
        // Look both ways: hold at the kerb while a vehicle is bearing down.
        if (p.crossing !== CROSS_NONE && traffic?.roadBusy?.(p.tx, p.tz, p.crossing)) {
          p.node = keepNode;
          p.prevNode = keepPrev;
          p.tx = keepTx;
          p.tz = keepTz;
          p.crossing = CROSS_NONE;
          p.waitTimer = 0.4 + rng() * 0.7;
          p.speed *= 0.5;
          this._integrate(p, dt, nav, player);
          continue;
        }
      }

      let desired = Math.atan2(targetDx, targetDz);

      // --- local avoidance ---
      const push = this._avoid(p, player);
      if (push.x !== 0 || push.z !== 0) {
        const fx = Math.sin(desired) + push.x;
        const fz = Math.cos(desired) + push.z;
        if (fx !== 0 || fz !== 0) desired = Math.atan2(fx, fz);
      }

      const cruise = p.state === STATE_IDLE ? 0
        : p.state === STATE_HURRY ? p.cruise * 1.85 : p.cruise;
      const congestion = Math.min(0.7, push.crowd * 0.35);
      const wanted = cruise * (1 - congestion);

      const turn = shortestAngle(p.heading, desired);
      const maxTurn = (p.speed > 0.2 ? 3.2 : 6.0) * dt;
      p.heading += THREE.MathUtils.clamp(turn, -maxTurn, maxTurn);
      // Slow into sharp turns; it stops the crowd pivoting like turrets.
      const brake = 1 - Math.min(0.55, Math.abs(turn) * 0.35);
      p.speed += (wanted * brake - p.speed) * Math.min(1, 4.5 * dt);

      this._integrate(p, dt, nav, player);
    }

    this._updateProxies(player);
  }

  _integrate(p, dt, nav, player) {
    p.x += Math.sin(p.heading) * p.speed * dt;
    p.z += Math.cos(p.heading) * p.speed * dt;

    // Never let a ped end up inside the player's capsule.
    const dpx = p.x - player.x;
    const dpz = p.z - player.z;
    const dp = Math.hypot(dpx, dpz);
    if (dp < 0.62 && dp > 1e-4) {
      p.x = player.x + (dpx / dp) * 0.62;
      p.z = player.z + (dpz / dp) * 0.62;
    }

    const targetY = nav.groundY(p.x, p.z);
    p.y += (targetY - p.y) * Math.min(1, 9 * dt);
    p.phase += Math.PI * (p.speed / (0.80 * p.scale)) * dt;
    if (p.phase > Math.PI * 2) { p.phase -= Math.PI * 2; p.ophase -= Math.PI * 2; }
  }

  _recycle(p, rng, px, pz) {
    const nav = this.nav;
    const node = nav.nodeInBand(rng, px, pz, SPAWN_MIN, SPAWN_MAX);
    p.node = node;
    p.prevNode = -1;
    p.x = nav.nx[node];
    p.z = nav.nz[node];
    p.y = nav.walkY;
    p.heading = rng() * Math.PI * 2;
    this._pickTarget(p, rng);
    p.heading = Math.atan2(p.tx - p.x, p.tz - p.z);
    p.state = rng() < 0.06 ? STATE_IDLE : (rng() < 0.2 ? STATE_HURRY : STATE_WALK);
    p.speed = p.cruise;
    p.waitTimer = 0;
    p.ox = p.x; p.oz = p.z; p.oy = p.y;
    p.oheading = p.heading;
  }

  /* ---------------------------------------------------------------- */
  /* Uniform-grid neighbour queries                                    */
  /* ---------------------------------------------------------------- */

  _rebuildHash() {
    const h = this._hash;
    h.clear();
    const c = this._hashCell;
    for (const p of this.peds) {
      const key = (Math.floor(p.x / c) + 2048) * 4096 + (Math.floor(p.z / c) + 2048);
      let bucket = h.get(key);
      if (!bucket) h.set(key, (bucket = []));
      bucket.push(p);
    }
  }

  _avoid(p, player) {
    const c = this._hashCell;
    const gx = Math.floor(p.x / c);
    const gz = Math.floor(p.z / c);
    let ax = 0;
    let az = 0;
    let crowd = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = this._hash.get((gx + dx + 2048) * 4096 + (gz + dz + 2048));
        if (!bucket) continue;
        for (const o of bucket) {
          if (o === p) continue;
          const ox = p.x - o.x;
          const oz = p.z - o.z;
          const d2 = ox * ox + oz * oz;
          if (d2 > 2.56 || d2 < 1e-6) continue;
          const d = Math.sqrt(d2);
          // Only yield to people who are actually in the way ahead.
          const ahead = (-ox / d) * Math.sin(p.heading) + (-oz / d) * Math.cos(p.heading);
          if (ahead < -0.2) continue;
          const w = (1.6 - d) / 1.6;
          ax += (ox / d) * w * 1.5;
          az += (oz / d) * w * 1.5;
          crowd += w;
        }
      }
    }
    const px = p.x - player.x;
    const pz = p.z - player.z;
    const pd = Math.hypot(px, pz);
    if (pd < 3.2 && pd > 1e-4) {
      const w = (3.2 - pd) / 3.2;
      ax += (px / pd) * w * 3.2;
      az += (pz / pd) * w * 3.2;
      crowd += w;
    }
    this._push.x = ax;
    this._push.z = az;
    this._push.crowd = crowd;
    return this._push;
  }

  _updateProxies(player) {
    if (!this._proxies.length) return;
    const near = [];
    for (const p of this.peds) {
      const d2 = (p.x - player.x) ** 2 + (p.z - player.z) ** 2;
      if (d2 < 36) near.push({ p, d2 });
    }
    near.sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < this._proxies.length; i++) {
      const b = this._proxies[i];
      if (i < near.length) {
        const p = near[i].p;
        b.setNextKinematicTranslation({ x: p.x, y: p.y + 0.86 * p.scale, z: p.z });
      } else {
        b.setNextKinematicTranslation({ x: 0, y: -600 - i, z: 0 });
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Posing                                                            */
  /* ---------------------------------------------------------------- */

  update(dt, ctx) {
    if (!this.nav) return;
    this._frame++;
    const alpha = ctx.time.alpha ?? 1;
    const t = ctx.time.elapsed;
    const cam = ctx.camera.position;
    const meshes = this.meshes;

    for (const p of this.peds) {
      // Distant characters are re-posed on a stagger; at 90 m the lag is
      // millimetres on screen and it is most of the crowd.
      const stride = p.lod === 0 ? 1 : p.lod === 1 ? 2 : 3;
      if (stride > 1 && (this._frame + p.i) % stride !== 0) continue;
      this._pose(p, alpha, t, cam);
    }

    for (const key in meshes) {
      meshes[key].instanceMatrix.needsUpdate = true;
    }
  }

  _pose(p, alpha, t, cam) {
    const m = this.meshes;
    const s = p.scale;
    const x = p.ox + (p.x - p.ox) * alpha;
    const z = p.oz + (p.z - p.oz) * alpha;
    const y = p.oy + (p.y - p.oy) * alpha;
    const heading = p.oheading + shortestAngle(p.oheading, p.heading) * alpha;
    const phase = p.ophase + (p.phase - p.ophase) * alpha;

    const speed = p.speed;
    const gait = THREE.MathUtils.clamp(speed / 1.15, 0, 1.35);
    const cosP = Math.cos(phase);
    const sinP = Math.sin(phase);

    // --- gait ---
    const thighA = (0.26 + 0.14 * speed) * gait;
    const kneeA = (0.62 + 0.26 * speed) * gait;
    const armA = (0.16 + 0.15 * speed) * gait;
    const thighL = thighA * cosP;
    const thighR = -thighA * cosP;
    const kneeL = kneeA * Math.max(0, -sinP);
    const kneeR = kneeA * Math.max(0, sinP);

    // Hips drop as the stance leg extends so the planted foot stays planted.
    const stance = Math.max(Math.abs(thighL), Math.abs(thighR));
    const idleBreath = Math.sin(t * 1.15 + p.lookSeed) * 0.008 * (1 - Math.min(1, gait));
    const hipY = HIP_Y - 0.75 * LEG_L * (1 - Math.cos(stance)) + idleBreath;
    const sway = 0.024 * sinP * gait + Math.sin(t * 0.7 + p.lookSeed) * 0.012 * (1 - Math.min(1, gait));

    const hipTwist = 0.095 * cosP * gait;
    const spineTwist = -0.21 * cosP * gait;
    const lean = 0.045 + speed * 0.045;

    // --- head: cancels the shoulder counter-rotation, glances at the player ---
    let lookYaw = Math.sin(t * 0.42 + p.lookSeed * 3.1) * 0.22;
    if (p.lod === 0) {
      const dx = cam.x - x;
      const dz = cam.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 90) {
        const want = shortestAngle(heading, Math.atan2(dx, dz));
        if (Math.abs(want) < 1.25) lookYaw = want * 0.7;
      }
    }
    p.lookYaw += (lookYaw - p.lookYaw) * 0.12;

    // --- rig ---
    setQY(_q, heading);
    _pos.set(x, y - 0.02, z);
    _scl.set(s, s, s);
    _mRoot.compose(_pos, _q, _scl);

    setQY(_q, hipTwist);
    link(_mHips, _mRoot, sway, hipY, 0, _q);

    setQXY(_q, lean, spineTwist);
    link(_mSpine, _mHips, 0, 0, 0, _q);

    const bw = p.build;
    const bd = 0.94 + (p.build - 1) * 0.6;
    setQY(_q, 0);
    const torsoMesh = p.long ? m.torsoLong : m.torsoShort;
    link(_mOut, _mSpine, 0, 0, 0, _q, bw, 1, bd);
    torsoMesh.setMatrixAt(p.slots.torso, _mOut);

    if (p.trim) {
      link(_mOut, _mSpine, 0, 0, 0, _q, bw * 1.02, 1, bd * 1.02);
      m.trim.setMatrixAt(p.slots.trim, _mOut);
    }

    setQXY(_q, -lean * 0.85 + Math.sin(phase * 2) * 0.018 * gait, -spineTwist * 0.55 + p.lookYaw);
    link(_mHead, _mSpine, 0, HEAD_Y, 0, _q);
    setQY(_q, 0);
    link(_mOut, _mHead, 0, 0, 0, _q);
    m.head.setMatrixAt(p.i, _mOut);
    if (p.hood) {
      link(_mOut, _mHead, 0, 0.012, 0, _q, 1.02);
      m.hood.setMatrixAt(p.slots.hood, _mOut);
    }

    // Arms counter-swing the legs. An umbrella locks the right arm into a carry.
    const armLimb = 0.92 + (p.build - 1) * 0.5;
    setQX(_q, armA * cosP);
    link(_mLimb, _mSpine, -SHOULDER_X * bw, SHOULDER_Y, 0, _q, armLimb, 1, armLimb);
    m.armL.setMatrixAt(p.i, _mLimb);

    if (p.umbrella) {
      setQXY(_q, -1.12, 0.16);
      link(_mLimb, _mSpine, SHOULDER_X * bw, SHOULDER_Y, 0, _q, armLimb, 1, armLimb);
      m.armR.setMatrixAt(p.i, _mLimb);
      setQXY(_q, 0.10 + Math.sin(t * 0.9 + p.lookSeed) * 0.03, Math.sin(t * 0.6 + p.lookSeed) * 0.06);
      link(_mOut, _mSpine, 0.175, 0.50, 0.16, _q);
      m.umbrella.setMatrixAt(p.slots.umbrella, _mOut);
    } else {
      setQX(_q, -(armA * cosP));
      link(_mLimb, _mSpine, SHOULDER_X * bw, SHOULDER_Y, 0, _q, armLimb, 1, armLimb);
      m.armR.setMatrixAt(p.i, _mLimb);
    }

    if (p.pack) {
      setQX(_q, 0.06);
      link(_mOut, _mSpine, 0, 0.30, -0.155, _q, bw, 1, 1);
      m.pack.setMatrixAt(p.slots.pack, _mOut);
    }

    // Legs.
    const legW = 0.94 + (p.build - 1) * 0.55;
    setQX(_q, -thighL);
    link(_mThighL, _mHips, -HIP_X * bw, 0, 0, _q);
    setQY(_q, 0);
    link(_mOut, _mThighL, 0, 0, 0, _q, legW, 1, legW);
    m.thighL.setMatrixAt(p.i, _mOut);
    setQX(_q, kneeL);
    link(_mLimb, _mThighL, 0, -THIGH_L, 0, _q);
    setQY(_q, 0);
    link(_mOut, _mLimb, 0, 0, 0, _q, legW, 1, legW);
    m.shinL.setMatrixAt(p.i, _mOut);

    setQX(_q, -thighR);
    link(_mThighR, _mHips, HIP_X * bw, 0, 0, _q);
    setQY(_q, 0);
    link(_mOut, _mThighR, 0, 0, 0, _q, legW, 1, legW);
    m.thighR.setMatrixAt(p.i, _mOut);
    setQX(_q, kneeR);
    link(_mLimb, _mThighR, 0, -THIGH_L, 0, _q);
    setQY(_q, 0);
    link(_mOut, _mLimb, 0, 0, 0, _q, legW, 1, legW);
    m.shinR.setMatrixAt(p.i, _mOut);

    // Contact shadow.
    _pos.set(x, y + 0.016, z);
    _q.set(0, 0, 0, 1);
    const sh = p.lod === 2 ? 0 : (p.umbrella ? 1.5 : 0.95) * s;
    _scl.set(sh, sh, sh);
    _mOut.compose(_pos, _q, _scl);
    m.shadow.setMatrixAt(p.i, _mOut);
  }

  /* ---------------------------------------------------------------- */

  _teardown() {
    for (const key in this.meshes) {
      const m = this.meshes[key];
      this.group.remove(m);
      m.dispose();
    }
    this.meshes = {};
    for (const g of this._geometries) g.dispose();
    this._geometries.length = 0;
    for (const mat of this._materials) mat.dispose();
    this._materials.length = 0;
    this.peds.length = 0;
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
