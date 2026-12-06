import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { System } from '../engine/Engine.js';
import { makeRng, fbm2 } from '../engine/Assets.js';
import { GROUP } from '../engine/Physics.js';
import { InstanceCuller, CULL_NEAR } from './InstanceCull.js';

/* ------------------------------------------------------------------ */
/* Shared scratch                                                      */
/* ------------------------------------------------------------------ */

const TAU = Math.PI * 2;
const _col = new THREE.Color();
const _mat4 = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _viewProj = new THREE.Matrix4();

/** Bounding-sphere radius of a base geometry, at the largest scale it is instanced at. */
function cullRadiusOf(geo, maxScale) {
  if (!geo.boundingSphere) geo.computeBoundingSphere();
  return geo.boundingSphere.radius * maxScale;
}

/** Outward normal + tangent for each of the four sides of a city block. */
const SIDES = [
  { nx: 0, nz: -1, tx: 1, tz: 0 },
  { nx: 1, nz: 0, tx: 0, tz: 1 },
  { nx: 0, nz: 1, tx: -1, tz: 0 },
  { nx: -1, nz: 0, tx: 0, tz: -1 },
];

const NEON = [0xff2f8e, 0x2af0ff, 0x39ff9e, 0xffb020, 0xc14bff, 0xff4b3a];

/* ------------------------------------------------------------------ */
/* Geometry kit helpers                                                */
/*                                                                     */
/* Every prop is a merge of boxes/cylinders/spheres carrying two extra  */
/* vertex attributes: `color` (albedo) and `aSurf` = (emissive, rough,  */
/* metal). That lets a single MeshStandardMaterial — one shader program */
/* — express every surface in the whole prop library, so each prop type */
/* costs exactly one InstancedMesh and one draw call.                   */
/* ------------------------------------------------------------------ */

function paint(g, hex, o) {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const surf = new Float32Array(n * 3);
  _col.set(hex);
  const e = o.emit ?? 0;
  const r = o.rough ?? 0.72;
  const m = o.metal ?? 0.2;
  for (let i = 0; i < n; i++) {
    const k = i * 3;
    col[k] = _col.r; col[k + 1] = _col.g; col[k + 2] = _col.b;
    surf[k] = e; surf[k + 1] = r; surf[k + 2] = m;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aSurf', new THREE.BufferAttribute(surf, 3));
  return g;
}

/** Scale UVs so the shared grime map tiles at a roughly constant world size. */
function part(g, hex, o = {}) {
  const uv = g.attributes.uv;
  const k = o.uv ?? 1.3;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * k, uv.getY(i) * k);
  paint(g, hex, o);
  if (o.sx !== undefined || o.sy !== undefined || o.sz !== undefined) {
    g.scale(o.sx ?? 1, o.sy ?? 1, o.sz ?? 1);
  }
  // Z then X then Y, matching Euler 'YXZ': tip a part over, then swing it
  // round to face a wall. Doing Y first would just spin it about its own axis.
  if (o.rz) g.rotateZ(o.rz);
  if (o.rx) g.rotateX(o.rx);
  if (o.ry) g.rotateY(o.ry);
  if (o.x || o.y || o.z) g.translate(o.x ?? 0, o.y ?? 0, o.z ?? 0);
  return g;
}

const B = (w, h, d, hex, o = {}) => part(new THREE.BoxGeometry(w, h, d), hex, o);
const C = (rt, rb, h, seg, hex, o = {}) =>
  part(new THREE.CylinderGeometry(rt, rb, h, seg, 1, !!o.open), hex, o);
const S = (r, seg, hex, o = {}) =>
  part(new THREE.SphereGeometry(r, seg, Math.max(2, seg >> 1)), hex, o);

/* ------------------------------------------------------------------ */
/* The prop library                                                    */
/* ------------------------------------------------------------------ */

/**
 * Every kit is authored with its origin at the base, front face towards +Z.
 * `len`/`dep` are the footprint used by the placement cursor, `col` is an
 * optional static box collider, `light` an optional pooled point-light socket.
 */
function buildKits() {
  const K = {};
  const def = (name, parts, meta = {}) => {
    const geo = mergeGeometries(parts);
    if (!geo) throw new Error(`Props: kit "${name}" has mismatched vertex attributes`);
    for (const p of parts) p.dispose();
    K[name] = { geo, len: 1, dep: 0.8, cast: false, ...meta };
  };

  /* ---- street furniture ---- */

  def('bollard', [
    C(0.10, 0.13, 1.02, 6, 0x565d68, { y: 0.51, rough: 0.42, metal: 0.7 }),
    C(0.135, 0.135, 0.05, 6, 0x9ae4ff, { y: 0.86, emit: 2.6, rough: 0.4, metal: 0.0 }),
    C(0.11, 0.11, 0.04, 6, 0x2c3138, { y: 0.99 }),
  ], { len: 0.4, dep: 0.35 });

  def('barrier', [
    B(1.72, 0.18, 0.54, 0xb8571f, { y: 0.09 }),
    B(1.5, 0.6, 0.36, 0xc4611f, { y: 0.47 }),
    C(0.065, 0.065, 1.62, 6, 0x474d57, { y: 0.84, rz: Math.PI / 2, rough: 0.4, metal: 0.7 }),
    B(0.16, 0.42, 0.38, 0xe6e9ee, { x: -0.44, y: 0.47, emit: 0.55 }),
    B(0.16, 0.42, 0.38, 0xe6e9ee, { x: 0.44, y: 0.47, emit: 0.55 }),
    C(0.05, 0.05, 0.09, 6, 0xff8a2a, { x: 0.7, y: 0.9, rx: Math.PI / 2, emit: 4.0 }),
  ], { len: 1.8, dep: 0.6, cast: true, col: { hx: 0.86, hy: 0.42, hz: 0.28, cy: 0.42 } });

  def('guardrail', [
    C(0.055, 0.06, 1.0, 6, 0x545a64, { x: -1.1, y: 0.5, rough: 0.45, metal: 0.75 }),
    C(0.055, 0.06, 1.0, 6, 0x545a64, { x: 1.1, y: 0.5, rough: 0.45, metal: 0.75 }),
    B(2.4, 0.17, 0.05, 0x646b76, { y: 0.88, rough: 0.35, metal: 0.8 }),
    B(2.4, 0.1, 0.04, 0x545a64, { y: 0.56, rough: 0.4, metal: 0.8 }),
  ], { len: 2.4, dep: 0.25 });

  def('streetlight', [
    C(0.17, 0.24, 0.32, 8, 0x3d434c, { y: 0.16 }),
    C(0.085, 0.13, 7.1, 6, 0x4d545e, { y: 3.7, rough: 0.4, metal: 0.75 }),
    B(0.11, 0.11, 1.55, 0x4d545e, { y: 7.2, z: 0.72, rough: 0.4, metal: 0.75 }),
    B(0.4, 0.17, 0.92, 0x3a4048, { y: 7.06, z: 1.38 }),
    B(0.33, 0.055, 0.82, 0xffd9a0, { y: 6.95, z: 1.38, emit: 8.0, rough: 0.3, metal: 0 }),
    B(0.24, 0.3, 0.2, 0x33383f, { y: 5.4, z: 0.16 }),
    C(0.035, 0.035, 0.06, 5, 0xff3b30, { y: 5.6, z: 0.16, rx: Math.PI / 2, emit: 4.0 }),
  ], {
    len: 0.7, dep: 0.6, cast: true,
    light: { x: 0, y: 6.7, z: 1.38, color: 0xffc078, intensity: 26, distance: 24 },
  });

  def('signal', [
    C(0.12, 0.16, 3.9, 6, 0x454b55, { y: 1.95, rough: 0.42, metal: 0.7 }),
    B(0.1, 0.1, 1.15, 0x454b55, { y: 3.84, z: 0.52 }),
    B(0.36, 1.02, 0.28, 0x22262d, { y: 3.5, z: 1.05 }),
    B(0.42, 0.1, 0.34, 0x1a1d22, { y: 4.03, z: 1.05 }),
    C(0.105, 0.105, 0.06, 6, 0xff3b30, { y: 3.81, z: 1.2, rx: Math.PI / 2, emit: 1.0 }),
    C(0.105, 0.105, 0.06, 6, 0xffb020, { y: 3.5, z: 1.2, rx: Math.PI / 2, emit: 0.8 }),
    C(0.105, 0.105, 0.06, 6, 0x39ff9e, { y: 3.19, z: 1.2, rx: Math.PI / 2, emit: 6.5 }),
    B(0.5, 0.22, 0.03, 0x2af0ff, { y: 2.5, z: 0.1, emit: 2.2 }),
  ], {
    len: 0.9, dep: 0.7, cast: true,
    light: { x: 0, y: 3.2, z: 1.3, color: 0x49ffb0, intensity: 6, distance: 9 },
  });

  def('meter', [
    C(0.05, 0.07, 1.12, 6, 0x545a64, { y: 0.56, rough: 0.45, metal: 0.7 }),
    B(0.24, 0.36, 0.17, 0x363c44, { y: 1.3 }),
    B(0.26, 0.06, 0.19, 0x24282f, { y: 1.49 }),
    B(0.15, 0.1, 0.02, 0x59f0ff, { y: 1.35, z: 0.092, emit: 3.4 }),
  ], { len: 0.35, dep: 0.3 });

  def('shelter', [
    B(0.1, 2.5, 0.1, 0x434952, { x: -2.0, y: 1.25, z: -0.55 }),
    B(0.1, 2.5, 0.1, 0x434952, { x: 2.0, y: 1.25, z: -0.55 }),
    B(0.1, 2.5, 0.1, 0x434952, { x: -2.0, y: 1.25, z: 0.55 }),
    B(0.1, 2.5, 0.1, 0x434952, { x: 2.0, y: 1.25, z: 0.55 }),
    B(4.3, 0.14, 1.45, 0x33383f, { y: 2.57 }),
    B(4.0, 2.2, 0.05, 0x1a2028, { y: 1.32, z: -0.58, rough: 0.12, metal: 0.55 }),
    B(1.05, 1.95, 0.12, 0x101318, { x: 1.5, y: 1.35, z: 0.55 }),
    B(0.88, 1.72, 0.03, 0xff4fa3, { x: 1.5, y: 1.35, z: 0.62, emit: 4.0 }),
    B(2.2, 0.09, 0.4, 0x4a5058, { x: -0.7, y: 0.48, z: -0.35 }),
    B(0.08, 0.45, 0.4, 0x3a3f47, { x: -1.7, y: 0.24, z: -0.35 }),
    B(0.08, 0.45, 0.4, 0x3a3f47, { x: 0.3, y: 0.24, z: -0.35 }),
    B(3.9, 0.05, 0.26, 0xcfeaff, { y: 2.46, z: 0.2, emit: 2.6 }),
  ], {
    len: 4.4, dep: 1.35, cast: true,
    col: { hx: 2.05, hy: 1.25, hz: 0.1, cy: 1.25, cz: -0.58 },
    light: { x: 0, y: 2.3, z: 0.2, color: 0xbfdcff, intensity: 9, distance: 12 },
  });

  def('bench', [
    B(1.9, 0.09, 0.48, 0x6a563c, { y: 0.46 }),
    B(1.9, 0.44, 0.08, 0x6a563c, { y: 0.72, z: -0.2 }),
    B(0.09, 0.46, 0.46, 0x3f454e, { x: -0.82, y: 0.23, rough: 0.4, metal: 0.7 }),
    B(0.09, 0.46, 0.46, 0x3f454e, { x: 0.82, y: 0.23, rough: 0.4, metal: 0.7 }),
  ], { len: 2.0, dep: 0.55, col: { hx: 0.95, hy: 0.27, hz: 0.26, cy: 0.27 } });

  def('kiosk', [
    B(1.15, 2.32, 0.72, 0x2d323b, { y: 1.16 }),
    B(0.94, 1.12, 0.05, 0x2af0ff, { y: 1.56, z: 0.375, emit: 3.8 }),
    B(0.94, 0.2, 0.06, 0xff4fa3, { y: 2.18, z: 0.375, emit: 5.5 }),
    B(1.24, 0.12, 0.84, 0x1d2129, { y: 2.36 }),
    B(0.4, 0.28, 0.04, 0x1a1d22, { y: 1.0, z: 0.375 }),
    B(0.1, 1.9, 0.04, 0x39ff9e, { x: -0.6, y: 1.2, z: 0.375, emit: 4.4 }),
  ], {
    len: 1.25, dep: 0.8, cast: true,
    col: { hx: 0.58, hy: 1.16, hz: 0.38, cy: 1.16 },
    light: { x: 0, y: 1.6, z: 0.75, color: 0x2af0ff, intensity: 7, distance: 10 },
  });

  def('bin', [
    C(0.3, 0.25, 0.9, 8, 0x424852, { y: 0.45, rough: 0.45, metal: 0.6 }),
    C(0.33, 0.33, 0.07, 8, 0x2c3138, { y: 0.93 }),
    C(0.17, 0.17, 0.05, 8, 0x14171c, { y: 0.98 }),
    B(0.12, 0.16, 0.02, 0x9be0ff, { y: 0.62, z: 0.3, emit: 1.6 }),
  ], { len: 0.72, dep: 0.7, col: { hx: 0.32, hy: 0.5, hz: 0.32, cy: 0.5 } });

  def('hydrant', [
    C(0.16, 0.2, 0.6, 8, 0x9c3128, { y: 0.3 }),
    S(0.16, 8, 0x9c3128, { y: 0.6 }),
    C(0.06, 0.06, 0.18, 6, 0x7e2820, { y: 0.42, z: 0.16, rx: Math.PI / 2 }),
    C(0.06, 0.06, 0.18, 6, 0x7e2820, { y: 0.42, x: 0.16, rz: Math.PI / 2 }),
  ], { len: 0.45, dep: 0.42 });

  // Manholes and drain grates are baked into City's street mesh; do not
  // duplicate them here.

  def('utilbox', [
    B(0.98, 1.24, 0.56, 0x4b515b, { y: 0.62, rough: 0.55, metal: 0.5 }),
    B(1.04, 0.1, 0.62, 0x2f343c, { y: 1.27 }),
    B(0.52, 0.12, 0.02, 0xffb020, { y: 0.95, z: 0.29, emit: 1.4 }),
    B(0.3, 0.5, 0.02, 0x363c44, { x: -0.25, y: 0.55, z: 0.29 }),
    C(0.045, 0.045, 0.6, 5, 0x3a3f47, { x: 0.42, y: 1.5 }),
  ], { len: 1.05, dep: 0.62, col: { hx: 0.5, hy: 0.62, hz: 0.3, cy: 0.62 } });

  def('signpost', [
    C(0.045, 0.055, 2.7, 6, 0x545a64, { y: 1.35, rough: 0.45, metal: 0.7 }),
    B(1.05, 0.2, 0.03, 0x2e6f8c, { x: 0.5, y: 2.56 }),
    B(0.85, 0.18, 0.03, 0x7a3454, { x: -0.4, y: 2.28, ry: Math.PI / 2 }),
    B(0.34, 0.42, 0.03, 0xd8dee8, { y: 1.86 }),
  ], { len: 0.5, dep: 0.4 });

  /* ---- urban decay ---- */

  def('dumpster', [
    B(2.1, 1.12, 1.02, 0x35604e, { y: 0.66, rough: 0.6, metal: 0.45 }),
    B(2.16, 0.1, 1.08, 0x2a4b3d, { y: 1.26 }),
    B(1.0, 0.09, 1.1, 0x2a4b3d, { x: -0.53, y: 1.44, z: 0.14, rx: -0.42 }),
    C(0.09, 0.09, 0.1, 6, 0x1a1d22, { x: -0.9, y: 0.07, z: 0.42, rx: Math.PI / 2 }),
    C(0.09, 0.09, 0.1, 6, 0x1a1d22, { x: 0.9, y: 0.07, z: 0.42, rx: Math.PI / 2 }),
    B(2.16, 0.12, 0.06, 0xffb020, { y: 0.34, z: 0.53, emit: 0.5 }),
    S(0.3, 5, 0x22262d, { x: 0.45, y: 1.4, z: -0.1, sy: 0.8 }),
    S(0.27, 5, 0x2b3037, { x: 0.85, y: 1.38, z: 0.22, sy: 0.85 }),
    B(0.48, 0.36, 0.4, 0x6b5334, { x: 0.15, y: 1.48, z: 0.28, ry: 0.6, rz: 0.32 }),
    B(0.3, 0.24, 0.28, 0x5a4630, { x: -0.2, y: 1.4, z: -0.3, ry: -0.9, rz: -0.2 }),
  ], { len: 2.25, dep: 1.15, cast: true, col: { hx: 1.08, hy: 0.62, hz: 0.53, cy: 0.62 } });

  def('bag', [
    S(0.32, 6, 0x1e2229, { y: 0.28, sy: 0.9, rough: 0.45, metal: 0.05 }),
    S(0.14, 5, 0x1a1e24, { y: 0.55, x: 0.05, sy: 1.3 }),
  ], { len: 0.62, dep: 0.55 });

  def('cardbox', [
    B(0.56, 0.42, 0.44, 0x6f5738, { y: 0.21 }),
    B(0.58, 0.03, 0.2, 0x7d6440, { y: 0.44, z: 0.14, rx: 0.5 }),
    B(0.24, 0.14, 0.02, 0x9a8256, { y: 0.24, z: 0.225 }),
  ], { len: 0.62, dep: 0.5 });

  def('crate', [
    B(0.72, 0.66, 0.72, 0x5f4c33, { y: 0.33 }),
    B(0.77, 0.06, 0.77, 0x4e3e28, { y: 0.66 }),
    B(0.78, 0.08, 0.09, 0x3f3220, { y: 0.34, z: 0.36 }),
    B(0.09, 0.08, 0.78, 0x3f3220, { y: 0.34, x: 0.36 }),
  ], { len: 0.8, dep: 0.8 });

  def('pallet', [
    B(1.2, 0.055, 0.2, 0x705a3a, { y: 0.145, z: -0.4 }),
    B(1.2, 0.055, 0.2, 0x705a3a, { y: 0.145 }),
    B(1.2, 0.055, 0.2, 0x705a3a, { y: 0.145, z: 0.4 }),
    B(0.1, 0.1, 1.0, 0x5f4c33, { x: -0.5, y: 0.05 }),
    B(0.1, 0.1, 1.0, 0x5f4c33, { x: 0.5, y: 0.05 }),
    B(1.2, 0.05, 1.0, 0x60492e, { y: 0.195 }),
  ], { len: 1.3, dep: 1.05 });

  def('barrel', [
    C(0.29, 0.29, 0.86, 8, 0x44604f, { y: 0.43, rough: 0.5, metal: 0.6 }),
    C(0.31, 0.31, 0.05, 8, 0x2f463a, { y: 0.62 }),
    C(0.31, 0.31, 0.05, 8, 0x2f463a, { y: 0.24 }),
    C(0.26, 0.26, 0.03, 8, 0x5d7466, { y: 0.87 }),
    B(0.16, 0.2, 0.02, 0xffb020, { y: 0.44, z: 0.295, emit: 0.9 }),
  ], { len: 0.66, dep: 0.62 });

  def('cone', [
    B(0.36, 0.045, 0.36, 0xa8481c, { y: 0.022 }),
    C(0.032, 0.155, 0.62, 6, 0xc85c1e, { y: 0.34 }),
    C(0.105, 0.125, 0.09, 6, 0xeef0f2, { y: 0.36, emit: 0.8 }),
  ], { len: 0.42, dep: 0.4 });

  def('debris', [
    B(0.52, 0.09, 0.42, 0x3d4149, { y: 0.045, ry: 0.4 }),
    B(0.3, 0.14, 0.27, 0x484d55, { x: 0.2, y: 0.1, ry: -0.7, rz: 0.2 }),
    B(0.22, 0.2, 0.2, 0x32363d, { x: -0.19, y: 0.09, ry: 1.1 }),
    C(0.055, 0.055, 0.52, 5, 0x50483c, { x: 0.06, y: 0.06, z: 0.22, rz: Math.PI / 2, ry: 0.5 }),
    B(0.16, 0.02, 0.2, 0x9aa0a8, { x: -0.22, y: 0.02, z: -0.18, ry: -0.5 }),
  ], { len: 0.72, dep: 0.6 });

  /* ---- cyberpunk specifics ---- */

  def('vending', [
    B(1.06, 2.04, 0.7, 0x262b33, { y: 1.02 }),
    B(0.92, 1.5, 0.04, 0xff2f8e, { y: 1.16, z: 0.35, emit: 4.4, rough: 0.3, metal: 0 }),
    B(0.94, 0.26, 0.05, 0x2af0ff, { y: 1.98, z: 0.35, emit: 6.0, rough: 0.3, metal: 0 }),
    B(0.52, 0.2, 0.06, 0xffb020, { y: 0.4, z: 0.35, emit: 2.2 }),
    B(1.1, 0.09, 0.76, 0x14171c, { y: 2.08 }),
    B(0.16, 1.5, 0.05, 0x14171c, { x: 0.4, y: 1.16, z: 0.365 }),
    B(0.24, 0.4, 0.06, 0x1a1e24, { x: -0.34, y: 0.4, z: 0.36 }),
  ], {
    len: 1.15, dep: 0.78, cast: true,
    col: { hx: 0.55, hy: 1.02, hz: 0.37, cy: 1.02 },
    light: { x: 0, y: 1.2, z: 0.8, color: 0xff58a8, intensity: 10, distance: 11 },
  });

  def('stall', [
    B(2.7, 0.92, 0.95, 0x4f3a2c, { y: 0.46 }),
    B(2.9, 0.09, 1.1, 0x69503f, { y: 0.96 }),
    B(0.09, 2.3, 0.09, 0x3d434c, { x: -1.35, y: 1.15, z: -0.36 }),
    B(0.09, 2.3, 0.09, 0x3d434c, { x: 1.35, y: 1.15, z: -0.36 }),
    B(3.1, 0.1, 1.55, 0x7c2136, { y: 2.3, z: 0.12 }),
    B(3.1, 0.42, 0.06, 0xff3b5c, { y: 2.03, z: 0.88, emit: 3.6, rough: 0.3, metal: 0 }),
    B(0.5, 0.9, 0.05, 0xffb020, { x: -1.55, y: 1.5, z: 0.1, ry: Math.PI / 2, emit: 3.0 }),
    S(0.085, 6, 0xffcf8a, { x: -0.85, y: 1.94, z: 0.72, emit: 10.0, rough: 0.3, metal: 0 }),
    S(0.085, 6, 0xffcf8a, { x: 0, y: 1.97, z: 0.72, emit: 10.0, rough: 0.3, metal: 0 }),
    S(0.085, 6, 0xffcf8a, { x: 0.85, y: 1.94, z: 0.72, emit: 10.0, rough: 0.3, metal: 0 }),
    C(0.012, 0.012, 0.32, 4, 0x22262d, { x: -0.85, y: 2.18, z: 0.72 }),
    C(0.012, 0.012, 0.3, 4, 0x22262d, { x: 0, y: 2.2, z: 0.72 }),
    C(0.012, 0.012, 0.32, 4, 0x22262d, { x: 0.85, y: 2.18, z: 0.72 }),
    C(0.16, 0.14, 0.14, 8, 0x8d939c, { x: 0.9, y: 1.06, z: -0.1, rough: 0.3, metal: 0.85 }),
    C(0.16, 0.14, 0.14, 8, 0x8d939c, { x: 1.2, y: 1.06, z: -0.1, rough: 0.3, metal: 0.85 }),
    C(0.16, 0.16, 0.5, 6, 0x3d434c, { x: -1.0, y: 0.25, z: 0.86 }),
    C(0.16, 0.16, 0.5, 6, 0x3d434c, { x: -0.3, y: 0.25, z: 0.86 }),
  ], {
    len: 3.2, dep: 1.35, cast: true,
    col: { hx: 1.45, hy: 0.5, hz: 0.5, cy: 0.5 },
    light: { x: 0, y: 1.8, z: 0.5, color: 0xffb46a, intensity: 22, distance: 16 },
  });

  /* wall-mounted: origin sits on the wall plane, unit grows towards +Z */
  def('atm', [
    B(0.86, 1.42, 0.28, 0x2e333c, { z: 0.14 }),
    B(0.62, 0.42, 0.03, 0x39ff9e, { y: 0.26, z: 0.295, emit: 3.4, rough: 0.3, metal: 0 }),
    B(0.72, 0.09, 0.04, 0x2af0ff, { y: 0.6, z: 0.295, emit: 4.5, rough: 0.3, metal: 0 }),
    B(0.3, 0.06, 0.04, 0xffb020, { y: -0.16, z: 0.295, emit: 2.2 }),
    B(0.9, 0.09, 0.34, 0x1d2129, { y: 0.75, z: 0.16 }),
  ], {
    len: 0.95, dep: 0.32,
    light: { x: 0, y: 0.2, z: 0.7, color: 0x49ffb0, intensity: 5, distance: 8 },
  });

  def('campole', [
    C(0.07, 0.1, 3.6, 6, 0x4b515b, { y: 1.8, rough: 0.4, metal: 0.75 }),
    B(0.07, 0.07, 0.8, 0x4b515b, { y: 3.54, z: 0.38 }),
    B(0.17, 0.16, 0.44, 0x22262d, { y: 3.44, z: 0.76, rx: 0.3 }),
    C(0.062, 0.062, 0.05, 6, 0x0e1013, { y: 3.37, z: 0.97, rx: Math.PI / 2 }),
    S(0.028, 5, 0xff3b30, { y: 3.55, z: 0.94, emit: 7.0 }),
    B(0.22, 0.3, 0.18, 0x363c44, { y: 1.5, z: 0.05 }),
  ], { len: 0.6, dep: 0.5 });

  def('camwall', [
    B(0.09, 0.09, 0.3, 0x3d434c, { z: 0.15 }),
    B(0.16, 0.15, 0.4, 0x22262d, { z: 0.44, y: -0.03, rx: 0.32 }),
    C(0.058, 0.058, 0.05, 6, 0x0e1013, { z: 0.62, y: -0.08, rx: Math.PI / 2 }),
    S(0.026, 5, 0xff3b30, { z: 0.58, y: 0.08, emit: 7.0 }),
  ], { len: 0.4, dep: 0.65 });

  def('dronepad', [
    C(1.7, 1.78, 0.1, 10, 0x2a2f37, { y: 0.05 }),
    C(1.5, 1.5, 0.03, 10, 0x1b1f26, { y: 0.11, rough: 0.3, metal: 0.4 }),
    C(1.63, 1.63, 0.07, 12, 0x2af0ff, { y: 0.14, emit: 3.2, open: true, rough: 0.3, metal: 0 }),
    B(0.7, 0.025, 0.14, 0x39ff9e, { y: 0.13, z: 0.9, emit: 3.4 }),
    B(0.7, 0.025, 0.14, 0x39ff9e, { y: 0.13, z: -0.9, emit: 3.4 }),
    B(0.14, 0.025, 0.7, 0x39ff9e, { y: 0.13, x: 0.9, emit: 3.4 }),
    B(0.14, 0.025, 0.7, 0x39ff9e, { y: 0.13, x: -0.9, emit: 3.4 }),
  ], {
    len: 3.6, dep: 3.6,
    light: { x: 0, y: 0.5, z: 0, color: 0x2af0ff, intensity: 6, distance: 9 },
  });

  def('satdish', [
    C(0.11, 0.15, 0.55, 6, 0x434952, { y: 0.27 }),
    C(0.62, 0.14, 0.24, 10, 0x646b76, { y: 0.72, rx: -0.75, rough: 0.5, metal: 0.4 }),
    C(0.025, 0.025, 0.44, 4, 0x2f343c, { y: 0.9, z: 0.22, rx: 0.9 }),
    B(0.34, 0.05, 0.34, 0x363c44, { y: 0.03 }),
  ], { len: 1.4, dep: 1.4 });

  def('acunit', [
    B(0.84, 0.62, 0.5, 0x5a616b, { z: 0.28, rough: 0.55, metal: 0.5 }),
    B(0.68, 0.46, 0.03, 0x2c3138, { z: 0.535 }),
    B(0.9, 0.07, 0.56, 0x434952, { z: 0.28, y: 0.34 }),
    B(0.9, 0.07, 0.56, 0x434952, { z: 0.28, y: -0.34 }),
    C(0.045, 0.045, 0.55, 5, 0x3d434c, { x: 0.3, y: -0.6, z: 0.1 }),
  ], { len: 0.95, dep: 0.6 });

  def('roofunit', [
    B(1.5, 0.85, 1.1, 0x4d545e, { y: 0.45, rough: 0.55, metal: 0.5 }),
    B(1.2, 0.06, 0.86, 0x2f343c, { y: 0.9 }),
    C(0.42, 0.42, 0.14, 8, 0x363c44, { y: 0.95 }),
    B(1.56, 0.1, 1.16, 0x3d434c, { y: 0.05 }),
    C(0.11, 0.11, 0.9, 6, 0x545a64, { x: 0.9, y: 0.45 }),
  ], { len: 1.7, dep: 1.3 });

  def('ventstack', [
    C(0.3, 0.34, 1.7, 8, 0x4b515b, { y: 0.85, rough: 0.55, metal: 0.55 }),
    C(0.4, 0.4, 0.12, 8, 0x363c44, { y: 1.76 }),
    C(0.24, 0.3, 0.3, 8, 0x22262d, { y: 1.94 }),
  ], { len: 0.9, dep: 0.9 });

  /* ---- dynamic (Rapier) props ---- */

  def('dcan', [
    C(0.034, 0.034, 0.125, 7, 0xb9c2cc, { rough: 0.24, metal: 0.9 }),
    C(0.036, 0.036, 0.06, 7, 0xff3b6e, { emit: 1.2, rough: 0.35, metal: 0.1 }),
    C(0.026, 0.026, 0.01, 7, 0x8f98a2, { y: 0.064, rough: 0.24, metal: 0.9 }),
  ], { len: 0.1, dep: 0.1 });

  def('dbottle', [
    C(0.042, 0.046, 0.19, 7, 0x2c5a44, { rough: 0.14, metal: 0.2 }),
    C(0.017, 0.034, 0.07, 6, 0x2c5a44, { y: 0.126, rough: 0.14, metal: 0.2 }),
    C(0.019, 0.019, 0.03, 6, 0xd8c47a, { y: 0.172, rough: 0.4 }),
  ], { len: 0.1, dep: 0.1 });

  def('dcrate', [
    B(0.42, 0.42, 0.42, 0x6a5537, {}),
    B(0.45, 0.05, 0.45, 0x53422a, { y: 0.2 }),
    B(0.46, 0.06, 0.07, 0x42351f, { z: 0.21 }),
  ], { len: 0.5, dep: 0.5 });

  def('dbin', [
    C(0.28, 0.24, 0.78, 8, 0x3c4a44, { rough: 0.5, metal: 0.5 }),
    C(0.3, 0.3, 0.06, 8, 0x2a352f, { y: 0.41 }),
    B(0.12, 0.2, 0.02, 0x9be0ff, { z: 0.27, emit: 1.4 }),
  ], { len: 0.65, dep: 0.6 });

  return K;
}

/* ------------------------------------------------------------------ */
/* Procedural decal atlases                                            */
/* ------------------------------------------------------------------ */

function drawGrimeMap(c, s) {
  const img = c.createImageData(s, s);
  const d = img.data;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const n = fbm2(x / 22, y / 22, 4) * 0.5 + 0.5;
      const streak = fbm2(x / 5, y / 90, 3) * 0.5 + 0.5;
      const v = 208 + n * 44 - streak * 46;
      const i = (y * s + x) * 4;
      d[i] = v; d[i + 1] = v; d[i + 2] = v * 1.02; d[i + 3] = 255;
    }
  }
  c.putImageData(img, 0, 0);
  c.strokeStyle = 'rgba(0,0,0,0.16)';
  c.lineWidth = 1;
  for (let i = 0; i < 40; i++) {
    const x = (i * 97) % s;
    c.beginPath();
    c.moveTo(x, 0);
    c.lineTo(x + 14, s);
    c.stroke();
  }
}

/** 4x4 atlas of spray tags and torn flyposters, alpha-cut. */
function drawGraffitiAtlas(c, s) {
  const rng = makeRng(77213);
  const T = s / 4;
  c.clearRect(0, 0, s, s);
  const pal = ['#ff2f8e', '#2af0ff', '#39ff9e', '#ffb020', '#c14bff', '#ff4b3a', '#e8f0ff', '#7cff4b'];

  const spray = (x, y, r, col, a) => {
    c.globalAlpha = a;
    c.fillStyle = col;
    for (let i = 0; i < 26; i++) {
      const ang = rng() * TAU;
      const rr = Math.pow(rng(), 0.6) * r;
      c.beginPath();
      c.arc(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr, 0.5 + rng() * 1.6, 0, TAU);
      c.fill();
    }
    c.globalAlpha = 1;
  };

  for (let ty = 0; ty < 4; ty++) {
    for (let tx = 0; tx < 4; tx++) {
      const ox = tx * T;
      const oy = ty * T;
      const idx = ty * 4 + tx;
      c.save();
      c.beginPath();
      c.rect(ox + 12, oy + 12, T - 24, T - 24);
      c.clip();

      if (idx < 11) {
        // --- spray tag: fat strokes, outline pass, drips, overspray ---
        const col = pal[(rng() * pal.length) | 0];
        const col2 = pal[(rng() * pal.length) | 0];
        const strokes = 3 + ((rng() * 4) | 0);
        c.lineCap = 'round';
        c.lineJoin = 'round';
        for (let pass = 0; pass < 2; pass++) {
          c.strokeStyle = pass === 0 ? col : '#0a0a10';
          c.lineWidth = pass === 0 ? 16 + rng() * 12 : 3.5;
          for (let k = 0; k < strokes; k++) {
            const y0 = oy + T * (0.3 + rng() * 0.42);
            let x0 = ox + T * (0.12 + rng() * 0.12);
            c.beginPath();
            c.moveTo(x0, y0);
            const segs = 2 + ((rng() * 3) | 0);
            for (let sgi = 0; sgi < segs; sgi++) {
              const x1 = x0 + T * (0.14 + rng() * 0.22);
              c.bezierCurveTo(
                x0 + T * 0.08, y0 - T * (0.1 + rng() * 0.3),
                x1 - T * 0.08, y0 + T * (0.1 + rng() * 0.3),
                x1, y0 + T * (rng() - 0.5) * 0.24,
              );
              x0 = x1;
            }
            c.stroke();
          }
          if (pass === 0 && rng() > 0.4) {
            c.strokeStyle = col2;
            c.lineWidth = 5;
            c.beginPath();
            c.moveTo(ox + T * 0.15, oy + T * (0.25 + rng() * 0.5));
            c.lineTo(ox + T * 0.85, oy + T * (0.25 + rng() * 0.5));
            c.stroke();
          }
        }
        // drips
        c.strokeStyle = col;
        c.lineWidth = 3;
        for (let k = 0; k < 5; k++) {
          const dx = ox + T * (0.18 + rng() * 0.64);
          const dy = oy + T * (0.5 + rng() * 0.14);
          c.beginPath();
          c.moveTo(dx, dy);
          c.lineTo(dx, dy + T * (0.06 + rng() * 0.2));
          c.stroke();
        }
        spray(ox + T * 0.5, oy + T * 0.5, T * 0.36, col, 0.28);
      } else {
        // --- torn flyposter ---
        const w = T * (0.52 + rng() * 0.26);
        const h = T * (0.6 + rng() * 0.24);
        const px = ox + (T - w) / 2;
        const py = oy + (T - h) / 2;
        c.save();
        c.translate(px + w / 2, py + h / 2);
        c.rotate((rng() - 0.5) * 0.16);
        c.fillStyle = '#c9ccd4';
        c.fillRect(-w / 2, -h / 2, w, h);
        c.fillStyle = pal[(rng() * pal.length) | 0];
        c.fillRect(-w / 2, -h / 2, w, h * 0.26);
        c.fillStyle = '#15161c';
        for (let k = 0; k < 6; k++) {
          const lw = w * (0.3 + rng() * 0.55);
          c.fillRect(-w / 2 + w * 0.08, -h * 0.14 + k * h * 0.11, lw, h * 0.05);
        }
        c.fillStyle = pal[(rng() * pal.length) | 0];
        c.fillRect(-w / 2 + w * 0.08, h * 0.3, w * 0.4, h * 0.1);
        // tear the edges
        c.globalCompositeOperation = 'destination-out';
        c.fillStyle = '#000';
        for (let k = 0; k < 14; k++) {
          const ex = -w / 2 + rng() * w;
          const ey = rng() > 0.5 ? -h / 2 : h / 2;
          c.beginPath();
          c.arc(ex, ey, 4 + rng() * 12, 0, TAU);
          c.fill();
        }
        c.globalCompositeOperation = 'source-over';
        c.restore();
      }
      c.restore();
    }
  }
}

/** 4x4 atlas: 0-3 oil, 4-7 grit, 8-11 paper litter, 12-15 cracks/rubble. */
function drawGroundAtlas(c, s) {
  const rng = makeRng(31771);
  const T = s / 4;
  c.clearRect(0, 0, s, s);

  for (let ty = 0; ty < 4; ty++) {
    for (let tx = 0; tx < 4; tx++) {
      const ox = tx * T;
      const oy = ty * T;
      const idx = ty * 4 + tx;
      c.save();
      c.beginPath();
      c.rect(ox + 6, oy + 6, T - 12, T - 12);
      c.clip();

      if (idx < 4) {
        // oil slick: soft dark blob with a faint iridescent rim
        for (let k = 0; k < 5; k++) {
          const cx = ox + T * (0.3 + rng() * 0.4);
          const cy = oy + T * (0.3 + rng() * 0.4);
          const r = T * (0.14 + rng() * 0.24);
          const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
          g.addColorStop(0, 'rgba(4,4,8,0.85)');
          g.addColorStop(0.6, 'rgba(8,8,14,0.55)');
          g.addColorStop(1, 'rgba(10,10,18,0)');
          c.fillStyle = g;
          c.beginPath();
          c.arc(cx, cy, r, 0, TAU);
          c.fill();
        }
        c.globalAlpha = 0.3;
        c.lineWidth = 3;
        for (let k = 0; k < 5; k++) {
          c.strokeStyle = k % 2 ? '#5a2b7a' : '#1d5e6b';
          c.beginPath();
          c.arc(ox + T * (0.3 + rng() * 0.4), oy + T * (0.3 + rng() * 0.4), T * (0.1 + rng() * 0.2), rng() * TAU, rng() * TAU + 2);
          c.stroke();
        }
        c.globalAlpha = 1;
      } else if (idx < 8) {
        // wet grit
        for (let k = 0; k < 420; k++) {
          const a = 0.12 + rng() * 0.5;
          c.fillStyle = rng() > 0.82 ? `rgba(150,158,170,${a})` : `rgba(12,13,18,${a})`;
          c.fillRect(ox + rng() * T, oy + rng() * T, 1 + rng() * 3, 1 + rng() * 3);
        }
      } else if (idx < 12) {
        // paper litter cluster
        for (let k = 0; k < 9; k++) {
          const w = T * (0.07 + rng() * 0.12);
          const h = T * (0.05 + rng() * 0.1);
          c.save();
          c.translate(ox + T * (0.15 + rng() * 0.7), oy + T * (0.15 + rng() * 0.7));
          c.rotate(rng() * TAU);
          const v = 150 + rng() * 80;
          c.fillStyle = `rgba(${v},${v * 0.98},${v * 0.9},${0.55 + rng() * 0.4})`;
          c.fillRect(-w / 2, -h / 2, w, h);
          c.fillStyle = 'rgba(20,20,26,0.5)';
          c.fillRect(-w / 2, -h / 2, w * 0.35, h * 0.22);
          c.restore();
        }
        for (let k = 0; k < 3; k++) {
          c.fillStyle = `rgba(${180 + rng() * 60},${60 + rng() * 60},${90 + rng() * 60},0.6)`;
          c.beginPath();
          c.ellipse(ox + T * (0.2 + rng() * 0.6), oy + T * (0.2 + rng() * 0.6), T * 0.05, T * 0.03, rng() * TAU, 0, TAU);
          c.fill();
        }
      } else {
        // cracks + rubble
        c.strokeStyle = 'rgba(6,6,10,0.7)';
        c.lineCap = 'round';
        for (let k = 0; k < 4; k++) {
          let x = ox + T * (0.1 + rng() * 0.8);
          let y = oy + T * 0.08;
          c.lineWidth = 1 + rng() * 3;
          c.beginPath();
          c.moveTo(x, y);
          for (let j = 0; j < 8; j++) {
            x += (rng() - 0.5) * T * 0.2;
            y += T * 0.11;
            c.lineTo(x, y);
          }
          c.stroke();
        }
        for (let k = 0; k < 120; k++) {
          const a = 0.15 + rng() * 0.45;
          c.fillStyle = `rgba(${70 + rng() * 60},${72 + rng() * 60},${80 + rng() * 60},${a})`;
          c.fillRect(ox + rng() * T, oy + rng() * T, 1 + rng() * 4, 1 + rng() * 4);
        }
      }
      c.restore();
    }
  }
}

function drawPuff(c, s) {
  const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.35, 'rgba(230,238,255,0.42)');
  g.addColorStop(0.72, 'rgba(200,215,240,0.12)');
  g.addColorStop(1, 'rgba(190,205,235,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, s, s);
  // Break the perfect circle up so it reads as vapour, not a sprite.
  c.globalCompositeOperation = 'destination-out';
  const rng = makeRng(5150);
  for (let i = 0; i < 22; i++) {
    const a = rng() * TAU;
    const r = (0.2 + rng() * 0.32) * s;
    const rr = (0.06 + rng() * 0.14) * s;
    const gg = c.createRadialGradient(
      s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r, 0,
      s / 2 + Math.cos(a) * r, s / 2 + Math.sin(a) * r, rr,
    );
    gg.addColorStop(0, 'rgba(0,0,0,0.5)');
    gg.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = gg;
    c.fillRect(0, 0, s, s);
  }
  c.globalCompositeOperation = 'source-over';
}

/* ------------------------------------------------------------------ */
/* System                                                              */
/* ------------------------------------------------------------------ */

const MAX_DYNAMIC = 40;
const POOLED_LIGHTS = 6;

/**
 * Street-level props and clutter: furniture, decay, cyberpunk fixtures, wall
 * decals, strung cable, steam and a small pool of Rapier-simulated junk.
 *
 * Everything repeated is an InstancedMesh sharing one MeshStandardMaterial, so
 * the whole system is ~40 draw calls no matter how many thousands of objects
 * are placed. Emissive surfaces are driven by a per-vertex (emit, roughness,
 * metalness) attribute rather than by lights; only six non-shadow PointLights
 * exist and they are re-homed to whichever emissive prop is nearest the camera.
 */
export class Props extends System {
  static id = 'props';
  order = 47;

  constructor({ seed = 60613 } = {}) {
    super();
    this.seed = seed;
    this.group = new THREE.Group();
    this.group.name = 'Props';

    /** @type {Record<string, Array<object>>} */
    this.slots = {};
    /** @type {THREE.Mesh[]} */
    this.meshes = [];
    /** @type {THREE.Material[]} */
    this.materials = [];
    /** @type {Array<{x:number,y:number,z:number,c:number,i:number,d:number}>} */
    this.lightSpots = [];
    /** @type {THREE.PointLight[]} */
    this.lights = [];
    this.dynamics = [];
    this.dynamicMeshes = {};
    this.steam = null;
    this.kits = null;
    // Street furniture is small and low, so every registered set takes the
    // near radius. Steam and the Rapier-driven spawn pool stay out of it —
    // both already have their own per-frame handling.
    this._culler = new InstanceCuller();
    this.instanceCount = 0;
    this.colliderCount = 0;

    this._occ = new Set();
    this._frame = 0;
    this._recycleTimer = 0;
    this._decals = { graffiti: [], ground: [] };
  }

  /* ---------------- lifecycle ---------------- */

  async init(ctx) {
    this.ctx = ctx;
    ctx.scene.add(this.group);
    this._buildMaterials(ctx);

    if (ctx.city) this._build(ctx, ctx.city);
    else ctx.events.once('city:ready', (city) => this._build(ctx, city));
  }

  _build(ctx, city) {
    if (this.built || !city) return;
    this.built = true;
    const rng = makeRng(this.seed);
    this.city = city;
    this.kits = buildKits();

    this._layout(city, rng);
    this._buildInstances(ctx);
    this._buildCables(city, rng);
    this._buildDecalMeshes();
    this._buildSteam(city, rng);
    this._buildLights(ctx);
    this._buildDynamics(ctx, rng);

    ctx.events.emit('props:ready', {
      instances: this.instanceCount,
      meshes: this.meshes.length,
      colliders: this.colliderCount,
    });
  }

  /* ---------------- materials ---------------- */

  _buildMaterials(ctx) {
    const assets = ctx.sys.assets;

    const grime = assets.canvasTexture('prop-grime', 512, drawGrimeMap, { repeat: 1 });

    // One material for every solid prop. `aSurf` carries (emissive, roughness,
    // metalness) per vertex so a single program covers rusted steel, wet
    // plastic and a blown-out neon panel without extra draw calls.
    const mat = new THREE.MeshStandardMaterial({
      map: grime,
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.2,
    });
    mat.customProgramCacheKey = () => 'props-surf-v1';
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aSurf;\nvarying vec3 vSurf;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurf = aSurf;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSurf;')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(vSurf.y, 0.04, 1.0);')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = clamp(vSurf.z, 0.0, 1.0);')
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += vColor.rgb * vSurf.x;',
        );
    };
    this.propMat = mat;
    this.materials.push(mat);

    const graffTex = assets.canvasTexture('prop-graffiti', 1024, drawGraffitiAtlas);
    const groundTex = assets.canvasTexture('prop-ground-decal', 1024, drawGroundAtlas);

    this.graffitiMat = this._decalMaterial(graffTex, 'props-decal-wall', 0.55);
    this.groundMat = this._decalMaterial(groundTex, 'props-decal-ground', 0.0);
    this.materials.push(this.graffitiMat, this.groundMat);

    const puff = assets.canvasTexture('prop-steam', 256, drawPuff);
    this.steamMat = new THREE.MeshBasicMaterial({
      map: puff,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
      toneMapped: true,
      color: 0xffffff,
    });
    this.materials.push(this.steamMat);
  }

  /**
   * Atlas-tiled decal material. A per-instance `aTile` attribute picks the
   * atlas cell, so hundreds of different tags share one InstancedMesh.
   */
  _decalMaterial(tex, key, emissive) {
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      roughness: 0.85,
      metalness: 0.0,
    });
    if (emissive > 0) {
      mat.emissiveMap = tex;
      mat.emissive = new THREE.Color(0xffffff);
      mat.emissiveIntensity = emissive;
    }
    mat.customProgramCacheKey = () => key;
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aTile;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>
          #ifdef USE_MAP
            vMapUv = vMapUv * aTile.z + aTile.xy;
          #endif
          #ifdef USE_EMISSIVEMAP
            vEmissiveMapUv = vEmissiveMapUv * aTile.z + aTile.xy;
          #endif`);
    };
    return mat;
  }

  /* ---------------- placement ---------------- */

  /** Coarse occupancy grid stops props from growing into each other. */
  _claim(x, z, r) {
    const c = 1.0;
    const i0 = Math.floor((x - r) / c);
    const i1 = Math.floor((x + r) / c);
    const j0 = Math.floor((z - r) / c);
    const j1 = Math.floor((z + r) / c);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        if (this._occ.has(i * 8192 + j)) return false;
      }
    }
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) this._occ.add(i * 8192 + j);
    }
    return true;
  }

  _add(name, x, y, z, ry = 0, extra = null) {
    const list = (this.slots[name] ||= []);
    const it = { x, y, z, ry };
    if (extra) Object.assign(it, extra);
    list.push(it);
    return it;
  }

  /**
   * Places a prop kit, claiming footprint and registering a collider / light
   * socket when the kit declares one.
   */
  _put(ctx, name, x, y, z, ry, rng, opts = {}) {
    const kit = this.kits[name];
    if (!kit) return false;
    const r = opts.radius ?? Math.max(kit.len, kit.dep) * 0.42;
    if (!opts.free && !this._claim(x, z, r)) return false;

    const scale = opts.scale ?? 1;
    this._add(name, x, y, z, ry, scale !== 1 ? { s: scale } : null);

    if (kit.col && !opts.noCollider) {
      const c = kit.col;
      const cs = Math.sin(ry);
      const cc = Math.cos(ry);
      const ox = c.cx ?? 0;
      const oz = c.cz ?? 0;
      _quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry);
      ctx.sys.physics.addStaticBox(
        new THREE.Vector3(
          x + ox * cc + oz * cs,
          y + (c.cy ?? 0) * scale,
          z - ox * cs + oz * cc,
        ),
        new THREE.Vector3(c.hx * scale, c.hy * scale, c.hz * scale),
        { group: GROUP.STATIC, quaternion: _quat },
      );
      this.colliderCount++;
    }

    if (kit.light && (opts.light ?? true)) {
      const l = kit.light;
      const cs = Math.sin(ry);
      const cc = Math.cos(ry);
      this.lightSpots.push({
        x: x + l.x * cc + l.z * cs,
        y: y + l.y,
        z: z - l.x * cs + l.z * cc,
        c: l.color,
        i: l.intensity,
        d: l.distance,
      });
    }
    if (opts.steam && rng) this._steamSpots.push({ x, y: y + (opts.steamY ?? 1.9), z, r: opts.steamR ?? 0.5 });
    return true;
  }

  _layout(city, rng) {
    const ctx = this.ctx;
    this._steamSpots = [];
    this.SY = typeof city.sidewalkH === 'number' ? city.sidewalkH : 0.185;
    // Block centre offset inside a cell, recovered from the published grid so
    // this keeps working if City re-origins the world.
    this._origin = city.origin ?? { x: -(city.grid * city.cell) / 2, z: -(city.grid * city.cell) / 2 };
    this._boff = city.streets?.[0]
      ? city.streets[0].cx - this._origin.x
      : city.roadWidth + city.blockSize / 2;
    this._hw = city.blockSize / 2 + 2.5;   // sidewalk half extent per block
    this._walls = this._wallList(city);

    // Keep the spawn pocket walkable.
    this._claim(0, 12, 3.4);

    this._wallRuns(city, rng);
    this._alleyClutter(city, rng);
    for (const s of city.streets) {
      this._kerb(ctx, s, rng);
      this._kerbside(ctx, s, rng);
      if (s.isPlaza) this._plaza(ctx, s, rng);
    }
    this._facadeProps(city, rng);
    this._roofProps(city, rng);
    this._groundDecals(city, rng);
  }

  /**
   * City publishes every exterior facade plane; that is far better placement
   * data than re-deriving faces from bounding boxes, because the blocks are
   * BSP-subdivided with irregular setbacks. Fall back to box faces if an older
   * City is running.
   */
  _wallList(city) {
    if (Array.isArray(city.walls) && city.walls.length) {
      return city.walls.filter((w) => w.ground && (w.street || w.alley) && w.len > 1.6);
    }
    const out = [];
    for (let bi = 0; bi < city.buildings.length; bi++) {
      const b = city.buildings[bi];
      for (const sd of SIDES) {
        const len = sd.nx ? b.d : b.w;
        const dist = sd.nx ? b.w / 2 : b.d / 2;
        out.push({
          ox: b.x + sd.nx * dist - sd.tx * len / 2,
          oz: b.z + sd.nz * dist - sd.tz * len / 2,
          mx: b.x + sd.nx * dist,
          mz: b.z + sd.nz * dist,
          tx: sd.tx, tz: sd.tz, nx: sd.nx, nz: sd.nz, len,
          y0: this.SY, y1: b.h, street: true, alley: false, ground: true, building: bi,
        });
      }
    }
    return out;
  }

  /** Containing block record for a world XZ, or null when off-grid. */
  _blockAt(x, z) {
    const c = this.city;
    const gx = Math.floor((x - this._origin.x) / c.cell);
    const gz = Math.floor((z - this._origin.z) / c.cell);
    if (gx < 0 || gz < 0 || gx >= c.grid || gz >= c.grid) return null;
    return {
      gx,
      gz,
      cx: this._origin.x + gx * c.cell + this._boff,
      cz: this._origin.z + gz * c.cell + this._boff,
      isPlaza: gx === (c.grid >> 1) && gz === (c.grid >> 1),
    };
  }

  /** True when XZ is on a raised sidewalk slab (props belong here, not the road). */
  _onSidewalk(x, z, margin = 0) {
    const b = this._blockAt(x, z);
    if (!b) return false;
    const hw = this._hw - margin;
    return Math.abs(x - b.cx) <= hw && Math.abs(z - b.cz) <= hw;
  }

  _blocked(x, z) {
    const f = this.city.isBlocked;
    return typeof f === 'function' ? f(x, z) : false;
  }

  /** Weighted pick from [{name, w}] tables. */
  _pick(rng, table) {
    let total = 0;
    for (const e of table) total += e.w;
    let r = rng() * total;
    for (const e of table) {
      r -= e.w;
      if (r <= 0) return e;
    }
    return table[table.length - 1];
  }

  /**
   * The clutter cursor. Walks every ground-level facade dropping props against
   * it — this is what makes the street read as lived in rather than swept.
   */
  _wallRuns(city, rng) {
    const ctx = this.ctx;
    const STREET = [
      { name: 'vending', w: 7 },
      { name: 'kiosk', w: 3.5 },
      { name: 'bin', w: 10 },
      { name: 'bench', w: 5 },
      { name: 'dumpster', w: 3.5 },
      { name: 'crate', w: 6 },
      { name: 'barrel', w: 4.5 },
      { name: 'cardbox', w: 8 },
      { name: 'bag', w: 12 },
      { name: 'pallet', w: 4 },
      { name: 'utilbox', w: 6 },
      { name: 'stall', w: 2.6 },
      { name: 'debris', w: 7 },
      { name: 'cone', w: 3.5 },
      { name: 'barrier', w: 2.5 },
      { name: null, w: 30 },
    ];
    const ALLEY = [
      { name: 'dumpster', w: 10 },
      { name: 'bag', w: 17 },
      { name: 'cardbox', w: 12 },
      { name: 'crate', w: 9 },
      { name: 'pallet', w: 7 },
      { name: 'barrel', w: 8 },
      { name: 'debris', w: 10 },
      { name: 'bin', w: 8 },
      { name: 'ventstack', w: 3 },
      { name: 'cone', w: 3 },
      { name: null, w: 16 },
    ];

    for (const w of this._walls) {
      const table = w.alley ? ALLEY : STREET;
      const ry = Math.atan2(w.nx, w.nz);
      // Alleys are ~2.6 m wide; keep the clear lane down the middle.
      const maxDepth = w.alley ? 1.0 : 1.5;
      let s = 0.9;
      while (s < w.len - 0.9) {
        const e = this._pick(rng, table);
        if (!e.name) { s += 1.1 + rng() * 2.4; continue; }
        const kit = this.kits[e.name];
        if (kit.dep > maxDepth) { s += 0.8; continue; }
        const at = s + kit.len * 0.5;
        if (at > w.len - 0.7) break;
        const off = kit.dep * 0.5 + 0.16;
        const x = w.ox + w.tx * at + w.nx * off;
        const z = w.oz + w.tz * at + w.nz * off;
        s += kit.len + 0.22 + rng() * (w.alley ? 1.1 : 1.8);

        if (this._blocked(x, z) || !this._onSidewalk(x, z, 0.5)) continue;
        const placed = this._put(
          ctx, e.name, x, this.SY, z, ry + (rng() - 0.5) * 0.22, rng,
          { scale: 0.93 + rng() * 0.15, steam: e.name === 'stall' || e.name === 'ventstack', steamY: e.name === 'stall' ? 2.0 : 1.85, steamR: 0.6 },
        );
        if (!placed) continue;

        // Clutter begets clutter: small piles spill out beside the big stuff.
        if (rng() > (w.alley ? 0.35 : 0.6)) {
          const sat = ['bag', 'cardbox', 'debris'][(rng() * 3) | 0];
          const so = at + kit.len * 0.5 + 0.3 + rng() * 0.4;
          const sx = w.ox + w.tx * so + w.nx * 0.42;
          const sz = w.oz + w.tz * so + w.nz * 0.42;
          if (!this._blocked(sx, sz) && this._onSidewalk(sx, sz, 0.3)) {
            this._put(ctx, sat, sx, this.SY, sz, rng() * TAU, rng, { scale: 0.78 + rng() * 0.4 });
          }
        }
      }
    }
  }

  /** Extra junk down the middle of the BSP cut-throughs. */
  _alleyClutter(city, rng) {
    const ctx = this.ctx;
    const alleys = Array.isArray(city.alleys) ? city.alleys : [];
    this._alleyLanes = [];
    for (const a of alleys) {
      const axisZ = a.axis === 'z';           // narrow in X, runs along Z
      const cx = (a.x0 + a.x1) / 2;
      const cz = (a.z0 + a.z1) / 2;
      const len = axisZ ? a.z1 - a.z0 : a.x1 - a.x0;
      const wide = axisZ ? a.x1 - a.x0 : a.z1 - a.z0;
      this._alleyLanes.push({ axisZ, cx, cz, len, wide });

      const n = 2 + ((rng() * 4) | 0);
      for (let k = 0; k < n; k++) {
        const t = (rng() - 0.5) * (len - 3);
        const x = axisZ ? cx + (rng() - 0.5) * wide * 0.3 : cx + t;
        const z = axisZ ? cz + t : cz + (rng() - 0.5) * wide * 0.3;
        if (!this._onSidewalk(x, z, 0.4) || this._blocked(x, z)) continue;
        const roll = rng();
        const name = roll < 0.36 ? 'debris' : roll < 0.62 ? 'bag' : roll < 0.82 ? 'cardbox' : 'cone';
        this._put(ctx, name, x, this.SY, z, rng() * TAU, rng, { scale: 0.8 + rng() * 0.4 });
      }
    }
  }

  /** Kerb line: lights, signals, bollards, meters, rails, shelters. */
  _kerb(ctx, s, rng) {
    const SW = this._hw;
    const lane = SW - 0.95;
    for (let i = 0; i < 4; i++) {
      const sd = SIDES[i];
      const ry = Math.atan2(sd.nx, sd.nz);
      const at = (u, name, r = ry, opts) => {
        const x = s.cx + sd.nx * lane + sd.tx * u;
        const z = s.cz + sd.nz * lane + sd.tz * u;
        if (Math.abs(u) > SW - 0.8) return false;
        if (this._blocked(x, z)) return false;
        return this._put(ctx, name, x, this.SY, z, r, rng, opts);
      };

      if (rng() < 0.85) at(-13 + rng() * 3, 'streetlight');
      if (rng() < 0.85) at(11 + rng() * 3, 'streetlight');
      if (rng() < 0.36) at((rng() - 0.5) * 22, 'shelter');
      if (rng() < 0.32) at((rng() - 0.5) * 32, 'signpost');
      if (rng() < 0.28) at((rng() - 0.5) * 32, 'hydrant');
      if (rng() < 0.34) at((rng() - 0.5) * 28, 'campole');
      if (rng() < 0.2) at((rng() - 0.5) * 28, 'utilbox', ry);

      const style = rng();
      if (style < 0.34) {
        const step = 2.6 + rng() * 0.8;
        for (let u = -SW + 3; u < SW - 3; u += step) at(u, 'bollard');
      } else if (style < 0.58) {
        const step = 6 + rng() * 3;
        for (let u = -SW + 5; u < SW - 5; u += step) at(u, 'meter');
      } else if (style < 0.78) {
        const from = -SW + 4 + rng() * 6;
        const to = from + 8 + rng() * 16;
        for (let u = from; u < Math.min(to, SW - 4); u += 2.45) at(u, 'guardrail');
      }

      if (rng() < 0.55) at((rng() < 0.5 ? -1 : 1) * (SW - 2.2), 'signal');
    }
  }

  /** The strip just off the kerb — deliveries, roadworks, food, drone pads. */
  _kerbside(ctx, s, rng) {
    const SW = this._hw;
    for (let i = 0; i < 4; i++) {
      if (rng() > 0.55) continue;
      const sd = SIDES[i];
      const ry = Math.atan2(sd.nx, sd.nz);
      const d = SW + 1.15 + rng() * 0.5;
      const u = (rng() - 0.5) * 32;
      const x = s.cx + sd.nx * d + sd.tx * u;
      const z = s.cz + sd.nz * d + sd.tz * u;
      const roll = rng();
      if (roll < 0.3) {
        this._put(ctx, 'dumpster', x, 0, z, ry + Math.PI, rng);
        this._put(ctx, 'bag', x + sd.tx * 1.7, 0, z + sd.tz * 1.7, rng() * TAU, rng);
      } else if (roll < 0.52) {
        for (let k = -1; k <= 1; k++) {
          this._put(ctx, 'barrier', x + sd.tx * k * 1.9, 0, z + sd.tz * k * 1.9, ry, rng);
        }
        this._put(ctx, 'cone', x + sd.tx * 3.0 + sd.nx * 0.7, 0, z + sd.tz * 3.0 + sd.nz * 0.7, 0, rng);
        this._put(ctx, 'cone', x - sd.tx * 3.0 + sd.nx * 0.7, 0, z - sd.tz * 3.0 + sd.nz * 0.7, 0, rng);
        this._put(ctx, 'debris', x + sd.nx * 0.9, 0, z + sd.nz * 0.9, rng() * TAU, rng);
      } else if (roll < 0.7) {
        this._put(ctx, 'stall', x, 0, z, ry + Math.PI, rng, { steam: true, steamY: 2.1, steamR: 0.8 });
      } else if (roll < 0.88) {
        this._put(ctx, 'pallet', x, 0, z, rng() * TAU, rng);
        this._put(ctx, 'crate', x + sd.tx * 1.15, 0, z + sd.tz * 1.15, rng() * TAU, rng);
        this._put(ctx, 'crate', x + sd.tx * 1.15, 0.66, z + sd.tz * 1.15, rng() * TAU, rng, { free: true, scale: 0.9 });
      } else {
        this._put(ctx, 'dronepad', x + sd.nx * 0.7, 0.01, z + sd.nz * 0.7, ry, rng);
      }
    }
  }

  /** Wall-mounted fixtures, from facadeAnchors where City offers them. */
  _facadeProps(city, rng) {
    const ctx = this.ctx;
    const anchors = Array.isArray(city.facadeAnchors) ? city.facadeAnchors : [];

    for (const a of anchors) {
      const p = a?.position;
      const n = a?.normal;
      if (!p || !n || typeof p.x !== 'number' || typeof n.x !== 'number') continue;
      if (rng() > 0.42) continue;
      const ry = Math.atan2(n.x, n.z);
      const floor = a.floor ?? 0;
      const roll = rng();
      let name;
      if (floor === 0) name = roll < 0.4 ? 'atm' : roll < 0.75 ? 'camwall' : 'acunit';
      else name = roll < 0.62 ? 'acunit' : roll < 0.85 ? 'camwall' : 'satdish';
      // ATMs only make sense where a customer can stand.
      const y = floor === 0 ? Math.max(1.5, (p.y ?? 1.6) - 0.4) : p.y ?? 4;
      if (name === 'atm' && !this._onSidewalk(p.x + n.x * 0.9, p.z + n.z * 0.9, 0.4)) name = 'camwall';
      this._mountWall(name, p.x + n.x * 0.05, y, p.z + n.z * 0.05, ry, n);
    }

    // Derived pass over every facade: guarantees coverage of alley walls and
    // upper storeys even if the anchor list is thin or absent.
    for (const w of this._walls) {
      const ry = Math.atan2(w.nx, w.nz);
      const height = w.y1 - w.y0;

      const fixtures = 1 + ((rng() * 3) | 0);
      for (let k = 0; k < fixtures; k++) {
        const t = 1.2 + rng() * Math.max(0.1, w.len - 2.4);
        const roll = rng();
        const name = roll < 0.5 ? 'acunit' : roll < 0.82 ? 'camwall' : 'satdish';
        const y = w.y0 + 3.0 + rng() * Math.max(1, Math.min(height - 4, 22));
        this._mountWall(name, w.ox + w.tx * t + w.nx * 0.05, y, w.oz + w.tz * t + w.nz * 0.05, ry, w);
      }
      if (height > 22 && rng() < 0.5) {
        const t = 1.5 + rng() * Math.max(0.1, w.len - 3);
        this._mountWall('satdish', w.ox + w.tx * t + w.nx * 0.05,
          w.y0 + 14 + rng() * Math.min(height - 16, 30),
          w.oz + w.tz * t + w.nz * 0.05, ry, w);
      }

      // Graffiti and flyposters on the bottom few metres.
      const tags = w.alley ? 3 + ((rng() * 5) | 0) : 1 + ((rng() * 4) | 0);
      for (let k = 0; k < tags; k++) {
        const wd = Math.min(1.3 + rng() * 2.4, w.len - 0.6);
        if (wd < 0.7) break;
        const t = wd / 2 + 0.2 + rng() * Math.max(0.1, w.len - wd - 0.4);
        const h = wd * (0.55 + rng() * 0.6);
        const y = w.y0 + 0.55 + rng() * 2.5 + h * 0.5;
        this._decals.graffiti.push({
          x: w.ox + w.tx * t + w.nx * 0.055,
          y,
          z: w.oz + w.tz * t + w.nz * 0.055,
          ry,
          rz: (rng() - 0.5) * 0.14,
          sx: wd,
          sy: h,
          tile: (rng() * 16) | 0,
        });
      }
    }
  }

  /** Wall fixtures never take a collider — they hang above head height. */
  _mountWall(name, x, y, z, ry, n) {
    const kit = this.kits[name];
    if (!kit) return;
    this._add(name, x, y, z, ry);
    if (kit.light) {
      const l = kit.light;
      const nx = n.nx ?? n.x ?? 0;
      const nz = n.nz ?? n.z ?? 0;
      this.lightSpots.push({
        x: x + nx * l.z,
        y: y + l.y,
        z: z + nz * l.z,
        c: l.color, i: l.intensity, d: l.distance,
      });
    }
  }

  _roofProps(city, rng) {
    const ctx = this.ctx;
    const roofs = Array.isArray(city.roofs) ? city.roofs : null;
    const inside = (poly, x, z) => {
      let hit = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], zi = poly[i][1];
        const xj = poly[j][0], zj = poly[j][1];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
      }
      return hit;
    };

    const place = (x, y, z) => {
      const roll = rng();
      const name = roll < 0.38 ? 'roofunit'
        : roll < 0.6 ? 'ventstack'
          : roll < 0.78 ? 'satdish'
            : roll < 0.92 ? 'utilbox' : 'dronepad';
      this._put(ctx, name, x, y, z, rng() * TAU, rng, {
        noCollider: true,
        free: true,
        steam: name === 'ventstack' && rng() < 0.55,
        steamY: 2.0,
        steamR: 0.6,
      });
    };

    if (roofs && roofs.length) {
      for (const r of roofs) {
        const b = r.bounds;
        if (!b || r.area < 40) continue;
        const n = Math.min(6, 1 + ((r.area / 130) | 0));
        for (let k = 0; k < n; k++) {
          for (let tries = 0; tries < 6; tries++) {
            const x = b.x0 + 2.2 + rng() * Math.max(0.1, b.x1 - b.x0 - 4.4);
            const z = b.z0 + 2.2 + rng() * Math.max(0.1, b.z1 - b.z0 - 4.4);
            if (!inside(r.poly, x, z)) continue;
            place(x, r.y, z);
            break;
          }
        }
      }
      return;
    }

    for (const b of city.buildings) {
      if (b.w < 11 || b.d < 11) continue;
      const n = 2 + ((rng() * 4) | 0);
      for (let k = 0; k < n; k++) {
        place(b.x + (rng() - 0.5) * (b.w - 5), b.h + this.SY, b.z + (rng() - 0.5) * (b.d - 5));
      }
    }
  }

  /** Plaza block: open middle, furnished edge. */
  _plaza(ctx, s, rng) {
    const SW = this._hw;
    for (let i = 0; i < 4; i++) {
      const sd = SIDES[i];
      const ry = Math.atan2(sd.nx, sd.nz);
      const d = SW - 3.4;
      for (let k = -3; k <= 3; k++) {
        const u = k * 6.5 + (rng() - 0.5) * 2;
        const roll = rng();
        const name = roll < 0.24 ? 'bench'
          : roll < 0.4 ? 'bin'
            : roll < 0.56 ? 'vending'
              : roll < 0.68 ? 'kiosk'
                : roll < 0.79 ? 'stall'
                  : roll < 0.88 ? 'crate' : null;
        if (!name) continue;
        this._put(
          ctx, name,
          s.cx + sd.nx * d + sd.tx * u, this.SY,
          s.cz + sd.nz * d + sd.tz * u,
          ry + Math.PI + (rng() - 0.5) * 0.3, rng,
          { steam: name === 'stall', steamY: 2.0, steamR: 0.75 },
        );
      }
    }
    for (let k = 0; k < 30; k++) {
      const x = s.cx + (rng() - 0.5) * 42;
      const z = s.cz + (rng() - 0.5) * 42;
      const roll = rng();
      const name = roll < 0.3 ? 'debris' : roll < 0.55 ? 'bag' : roll < 0.75 ? 'cardbox' : roll < 0.9 ? 'cone' : 'crate';
      this._put(ctx, name, x, this.SY, z, rng() * TAU, rng, { scale: 0.8 + rng() * 0.4 });
    }
    this._put(ctx, 'dronepad', s.cx + 9, this.SY + 0.01, s.cz - 11, rng() * TAU, rng);
  }

  /* ---------------- decals ---------------- */

  _groundDecals(city, rng) {
    const SW = this._hw;
    const push = (x, y, z, size, tile, aspect = 1) => {
      this._decals.ground.push({ x, y, z, sx: size * aspect, sy: size, rz: rng() * TAU, tile });
    };
    const pickTile = (r) => (r < 0.22 ? (rng() * 4) | 0
      : r < 0.5 ? 4 + ((rng() * 4) | 0)
        : r < 0.82 ? 8 + ((rng() * 4) | 0) : 12 + ((rng() * 4) | 0));

    for (const s of city.streets) {
      // Pavement film. Rejection-sampled so nothing lands inside a building.
      const want = s.isPlaza ? 80 : 60;
      for (let k = 0, tries = 0; k < want && tries < want * 4; tries++) {
        const x = s.cx + (rng() - 0.5) * (SW * 2 - 1.5);
        const z = s.cz + (rng() - 0.5) * (SW * 2 - 1.5);
        if (this._blocked(x, z)) continue;
        k++;
        push(x, this.SY + 0.012 + rng() * 0.005, z, 0.7 + rng() * 2.2, pickTile(rng()), 0.8 + rng() * 0.5);
      }
      // Road film: oil and grit where vehicles sit.
      for (let k = 0; k < 18; k++) {
        const sd = SIDES[(rng() * 4) | 0];
        const d = SW + 0.5 + rng() * 5.0;
        const u = (rng() - 0.5) * (SW * 2);
        push(
          s.cx + sd.nx * d + sd.tx * u, 0.016 + rng() * 0.005,
          s.cz + sd.nz * d + sd.tz * u,
          1.2 + rng() * 3.4, rng() < 0.55 ? (rng() * 4) | 0 : 4 + ((rng() * 4) | 0),
          0.8 + rng() * 0.6,
        );
      }
    }

    // Alley floors get the worst of it.
    for (const lane of (this._alleyLanes ?? [])) {
      const n = 10 + ((rng() * 10) | 0);
      for (let k = 0; k < n; k++) {
        const t = (rng() - 0.5) * (lane.len - 1);
        const o = (rng() - 0.5) * lane.wide * 0.8;
        const x = lane.axisZ ? lane.cx + o : lane.cx + t;
        const z = lane.axisZ ? lane.cz + t : lane.cz + o;
        push(x, this.SY + 0.012 + rng() * 0.006, z, 0.6 + rng() * 1.7, (rng() * 16) | 0, 0.8 + rng() * 0.5);
      }
    }
  }

  _buildDecalMeshes() {
    const mk = (list, mat, wall) => {
      if (!list.length) return null;
      const geo = new THREE.PlaneGeometry(1, 1);
      const tiles = new Float32Array(list.length * 3);
      for (let i = 0; i < list.length; i++) {
        const t = list[i].tile & 15;
        const tx = t & 3;
        const ty = t >> 2;
        tiles[i * 3] = tx * 0.25 + 0.005;
        tiles[i * 3 + 1] = (3 - ty) * 0.25 + 0.005;
        tiles[i * 3 + 2] = 0.24;
      }
      geo.setAttribute('aTile', new THREE.InstancedBufferAttribute(tiles, 3));
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      mesh.name = wall ? 'prop:graffiti' : 'prop:groundDecal';
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = wall ? 2 : 1;
      const centres = new Float32Array(list.length * 3);
      let maxScale = 0;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        _euler.set(wall ? 0 : -Math.PI / 2, it.ry ?? 0, it.rz ?? 0, 'YXZ');
        _quat.setFromEuler(_euler);
        _pos.set(it.x, it.y, it.z);
        _scl.set(it.sx ?? 1, it.sy ?? 1, 1);
        _mat4.compose(_pos, _quat, _scl);
        mesh.setMatrixAt(i, _mat4);
        centres[i * 3] = it.x;
        centres[i * 3 + 1] = it.y;
        centres[i * 3 + 2] = it.z;
        maxScale = Math.max(maxScale, _scl.x, _scl.y);
      }
      mesh.instanceMatrix.needsUpdate = true;
      this.group.add(mesh);
      this.meshes.push(mesh);
      // Decals are flat and unreadable at range, so they take the same radius.
      this._culler.add(mesh, centres, {
        radius: CULL_NEAR,
        cullRadius: cullRadiusOf(geo, maxScale),
      });
      this.instanceCount += list.length;
      return mesh;
    };
    mk(this._decals.ground, this.groundMat, false);
    mk(this._decals.graffiti, this.graffitiMat, true);
  }

  /* ---------------- instancing ---------------- */

  _buildInstances(ctx) {
    for (const name of Object.keys(this.slots)) {
      const kit = this.kits[name];
      const list = this.slots[name];
      if (!kit || !list.length) continue;
      const mesh = new THREE.InstancedMesh(kit.geo, this.propMat, list.length);
      mesh.name = `prop:${name}`;
      mesh.castShadow = !!kit.cast;
      mesh.receiveShadow = true;
      const centres = new Float32Array(list.length * 3);
      let maxScale = 0;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        _euler.set(0, it.ry ?? 0, 0, 'YXZ');
        _quat.setFromEuler(_euler);
        _pos.set(it.x, it.y, it.z);
        const s = it.s ?? 1;
        _scl.set(s, s, s);
        _mat4.compose(_pos, _quat, _scl);
        mesh.setMatrixAt(i, _mat4);
        centres[i * 3] = it.x;
        centres[i * 3 + 1] = it.y;
        centres[i * 3 + 2] = it.z;
        if (s > maxScale) maxScale = s;
      }
      mesh.instanceMatrix.needsUpdate = true;
      this.group.add(mesh);
      this.meshes.push(mesh);
      this._culler.add(mesh, centres, {
        radius: CULL_NEAR,
        cullRadius: cullRadiusOf(kit.geo, maxScale),
      });
      this.instanceCount += list.length;
    }
  }

  /* ---------------- cables + conduit ---------------- */

  _cable(parts, a, b, sag, radius, hex) {
    const pts = [];
    const segs = 6;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t - Math.sin(t * Math.PI) * sag;
      const z = a.z + (b.z - a.z) * t;
      pts.push(new THREE.Vector3(x, y, z));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    // 4x3 rather than 8x4: 24 triangles a cable instead of 64. These are 2-3cm
    // tubes that are sub-pixel at any real distance, and the merged `prop:cables`
    // mesh was the heaviest single thing in the scene at 82K triangles. Four
    // segments still reads the catenary sag, which is the whole point of them.
    parts.push(part(new THREE.TubeGeometry(curve, 4, radius, 3, false), hex, {
      rough: 0.5, metal: 0.25, uv: 1,
    }));
  }

  /**
   * March out from a facade until the far side of the street is hit, so a
   * cable actually lands on the opposite building instead of hanging in air.
   */
  _spanTo(w, max) {
    for (let d = 2.0; d < max; d += 0.8) {
      if (this._blocked(w.mx + w.nx * d, w.mz + w.nz * d)) return d;
    }
    return 0;
  }

  _buildCables(city, rng) {
    const parts = [];

    // Strung across the street, facade to facade.
    for (const w of this._walls) {
      if (!w.street || w.len < 7) continue;
      if (rng() > 0.34) continue;
      const span = this._spanTo(w, 46);
      if (span < 12) continue;
      const height = w.y1 - w.y0;
      const n = 1 + ((rng() * 3) | 0);
      for (let k = 0; k < n; k++) {
        const y = w.y0 + 6.5 + rng() * Math.max(0.5, Math.min(height - 8, 11));
        const t = w.len * (0.2 + rng() * 0.6);
        const a = new THREE.Vector3(w.ox + w.tx * t + w.nx * 0.2, y, w.oz + w.tz * t + w.nz * 0.2);
        const b = new THREE.Vector3(
          w.ox + w.tx * t + w.nx * (span - 0.2),
          y + (rng() - 0.5) * 1.8,
          w.oz + w.tz * t + w.nz * (span - 0.2),
        );
        this._cable(parts, a, b, 1.2 + rng() * 2.4, 0.032, rng() < 0.25 ? 0x2e2a22 : 0x15171b);
        if (rng() < 0.45) {
          const o = 0.28 + rng() * 0.4;
          this._cable(
            parts,
            a.clone().add(new THREE.Vector3(w.tx * o, 0.3, w.tz * o)),
            b.clone().add(new THREE.Vector3(w.tx * o, 0.3, w.tz * o)),
            1.7 + rng() * 2.4, 0.022, 0x1b1d22,
          );
        }
      }
    }

    // Across alleys — these are the ones you actually walk under.
    for (const lane of (this._alleyLanes ?? [])) {
      const n = 3 + ((rng() * 5) | 0);
      const reach = lane.wide / 2 + 0.4;
      for (let k = 0; k < n; k++) {
        const y = 3.6 + rng() * 6.5;
        const t = (rng() - 0.5) * (lane.len - 2);
        const a = lane.axisZ
          ? new THREE.Vector3(lane.cx - reach, y, lane.cz + t)
          : new THREE.Vector3(lane.cx + t, y, lane.cz - reach);
        const b = lane.axisZ
          ? new THREE.Vector3(lane.cx + reach, y + (rng() - 0.5) * 0.7, lane.cz + t)
          : new THREE.Vector3(lane.cx + t, y + (rng() - 0.5) * 0.7, lane.cz + reach);
        this._cable(parts, a, b, 0.2 + rng() * 0.55, 0.026, 0x16181d);
      }
    }

    // Conduit + junction boxes running down facades.
    for (const w of this._walls) {
      if (rng() > 0.4 || w.len < 3) continue;
      const t = 0.8 + rng() * (w.len - 1.6);
      const x = w.ox + w.tx * t + w.nx * 0.11;
      const z = w.oz + w.tz * t + w.nz * 0.11;
      const ry = Math.atan2(w.nx, w.nz);
      const top = 4 + rng() * Math.min(Math.max(2, w.y1 - w.y0 - 2), 24);
      parts.push(C(0.055, 0.055, top, 5, 0x3a3f47, {
        x, y: w.y0 + 0.6 + top / 2, z, rough: 0.55, metal: 0.5, uv: 1,
      }));
      parts.push(B(0.3, 0.42, 0.2, 0x454b55, {
        x: x + w.nx * 0.06, y: w.y0 + 2.2, z: z + w.nz * 0.06, ry, uv: 1,
      }));
      if (rng() < 0.6) {
        parts.push(C(0.04, 0.04, 0.9 + rng() * 2.4, 5, 0x2f343c, {
          x: x + w.tx * 0.16, y: w.y0 + 3.3, z: z + w.tz * 0.16, uv: 1, rough: 0.55, metal: 0.5,
        }));
      }
      // A horizontal run hugging the wall.
      if (rng() < 0.5) {
        const len = Math.min(2 + rng() * 6, w.len - t - 0.4);
        if (len > 1.2) {
          parts.push(C(0.045, 0.045, len, 5, 0x3a3f47, {
            x: x + w.tx * len * 0.5, y: w.y0 + 3.0 + rng() * 1.6, z: z + w.tz * len * 0.5,
            rz: Math.PI / 2, ry: Math.atan2(w.tx, w.tz) + Math.PI / 2,
            uv: 1, rough: 0.55, metal: 0.5,
          }));
        }
      }
    }

    if (!parts.length) return;
    const geo = mergeGeometries(parts);
    for (const p of parts) p.dispose();
    const mesh = new THREE.Mesh(geo, this.propMat);
    mesh.name = 'prop:cables';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.meshes.push(mesh);
    this.cableMesh = mesh;
  }

  /* ---------------- steam ---------------- */

  _buildSteam(city, rng) {
    const spots = this._steamSpots ?? [];
    if (!spots.length) return;
    // Only the nearest handful ever matter; cap the puff budget hard.
    const MAX = 96;
    const puffs = [];
    for (let i = 0; i < spots.length && puffs.length < MAX; i++) {
      const s = spots[(i * 7919) % spots.length];
      const n = 2 + ((rng() * 2) | 0);
      for (let k = 0; k < n && puffs.length < MAX; k++) {
        puffs.push({
          x: s.x + (rng() - 0.5) * s.r * 2,
          y: s.y,
          z: s.z + (rng() - 0.5) * s.r * 2,
          t: rng(),
          speed: 0.16 + rng() * 0.16,
          size: 0.9 + rng() * 1.2,
          rise: 1.6 + rng() * 1.6,
          drift: (rng() - 0.5) * 0.6,
        });
      }
    }
    const geo = new THREE.PlaneGeometry(1, 1);
    const mesh = new THREE.InstancedMesh(geo, this.steamMat, puffs.length);
    mesh.name = 'prop:steam';
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 5;
    for (let i = 0; i < puffs.length; i++) mesh.setColorAt(i, _col.setRGB(0, 0, 0));
    mesh.instanceColor.needsUpdate = true;
    this.group.add(mesh);
    this.meshes.push(mesh);
    this.steam = { mesh, puffs };
    this.instanceCount += puffs.length;
  }

  /* ---------------- pooled point lights ---------------- */

  _buildLights(ctx) {
    for (let i = 0; i < POOLED_LIGHTS; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 20, 2);
      l.castShadow = false;
      this.group.add(l);
      this.lights.push(l);
    }
  }

  _updateLights(ctx) {
    if (!this.lights.length || !this.lightSpots.length) return;
    const cam = ctx.camera.position;
    const best = this._bestSpots ||= [];
    best.length = 0;
    const spots = this.lightSpots;
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      const dx = s.x - cam.x;
      const dz = s.z - cam.z;
      const dy = s.y - cam.y;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 1400) continue;
      if (best.length < POOLED_LIGHTS) {
        best.push({ s, d2 });
        best.sort((a, b) => a.d2 - b.d2);
      } else if (d2 < best[POOLED_LIGHTS - 1].d2) {
        best[POOLED_LIGHTS - 1] = { s, d2 };
        best.sort((a, b) => a.d2 - b.d2);
      }
    }
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      const e = best[i];
      if (!e) { l.intensity = 0; continue; }
      l.position.set(e.s.x, e.s.y, e.s.z);
      l.color.setHex(e.s.c);
      l.distance = e.s.d;
      // Fade out at the edge of the pool radius so swaps aren't a hard pop.
      const t = 1 - Math.min(1, Math.sqrt(e.d2) / 37);
      l.intensity = e.s.i * (0.25 + 0.75 * t);
    }
  }

  /* ---------------- dynamic props ---------------- */

  _buildDynamics(ctx, rng) {
    const phys = ctx.sys.physics;
    const R = phys?.RAPIER;
    if (!R) return;

    const spec = [
      { name: 'dcan', count: 14, half: [0.038, 0.065, 0.038], mass: 0.3 },
      { name: 'dbottle', count: 10, half: [0.048, 0.11, 0.048], mass: 0.5 },
      { name: 'dcrate', count: 9, half: [0.22, 0.22, 0.22], mass: 6 },
      { name: 'dbin', count: 7, half: [0.29, 0.42, 0.29], mass: 9 },
    ];

    const px = ctx.player?.position?.x ?? 0;
    const pz = ctx.player?.position?.z ?? 12;

    for (const sp of spec) {
      const kit = this.kits[sp.name];
      const mesh = new THREE.InstancedMesh(kit.geo, this.propMat, sp.count);
      mesh.name = `prop:${sp.name}`;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.meshes.push(mesh);
      this.dynamicMeshes[sp.name] = mesh;

      for (let i = 0; i < sp.count; i++) {
        const proxy = new THREE.Object3D();
        const p = this._spawnPoint(px, pz, rng, sp.half[1]);
        proxy.position.copy(p);
        proxy.quaternion.setFromEuler(_euler.set(rng() * TAU, rng() * TAU, rng() * TAU, 'YXZ'));
        const body = phys.addDynamic(
          proxy,
          R.ColliderDesc.cuboid(sp.half[0], sp.half[1], sp.half[2]),
          { mass: sp.mass, group: GROUP.PROP, restitution: 0.22, friction: 0.75 },
        );
        // Physics interpolates from `prev`; keep a handle so a recycle
        // teleport doesn't smear the prop across the street for one frame.
        const binding = phys.bindings[phys.bindings.length - 1];
        this.dynamics.push({ mesh, index: i, proxy, body, binding, half: sp.half });
        mesh.setMatrixAt(i, proxy.matrix.compose(proxy.position, proxy.quaternion, _scl.set(1, 1, 1)));
      }
      mesh.instanceMatrix.needsUpdate = true;
      this.instanceCount += sp.count;
    }
  }

  /** A believable resting spot: on the pavement, tucked against a wall. */
  _spawnPoint(px, pz, rng, halfHeight) {
    const out = new THREE.Vector3();
    const y = this.SY + halfHeight + 0.05;
    for (let attempt = 0; attempt < 40; attempt++) {
      const a = rng() * TAU;
      const d = 9 + rng() * 26;
      const x = px + Math.cos(a) * d;
      const z = pz + Math.sin(a) * d;
      if (!this._onSidewalk(x, z, 1.0) || this._blocked(x, z)) continue;
      out.set(x, y, z);
      return out;
    }
    out.set(px + (rng() - 0.5) * 5, y, pz + (rng() - 0.5) * 5);
    return out;
  }

  _syncDynamics() {
    for (const d of this.dynamics) {
      _mat4.compose(d.proxy.position, d.proxy.quaternion, _scl.set(1, 1, 1));
      d.mesh.setMatrixAt(d.index, _mat4);
    }
    for (const name of Object.keys(this.dynamicMeshes)) {
      this.dynamicMeshes[name].instanceMatrix.needsUpdate = true;
    }
  }

  /** Keep the simulated junk within reach of the player, and only there. */
  _recycleDynamics(ctx, dt) {
    this._recycleTimer -= dt;
    if (this._recycleTimer > 0) return;
    this._recycleTimer = 0.75;
    const p = ctx.player?.position;
    if (!p) return;
    const rng = this._recycleRng ||= makeRng(this.seed ^ 0x5f3a);
    for (const d of this.dynamics) {
      const dx = d.proxy.position.x - p.x;
      const dz = d.proxy.position.z - p.z;
      const far = dx * dx + dz * dz > 70 * 70;
      const fell = d.proxy.position.y < -6;
      if (!far && !fell) continue;
      const q = this._spawnPoint(p.x, p.z, rng, d.half[1]);
      d.body.setTranslation({ x: q.x, y: q.y, z: q.z }, true);
      _euler.set(rng() * TAU, rng() * TAU, rng() * TAU, 'YXZ');
      _quat.setFromEuler(_euler);
      d.body.setRotation({ x: _quat.x, y: _quat.y, z: _quat.z, w: _quat.w }, true);
      d.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      d.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      d.proxy.position.copy(q);
      d.proxy.quaternion.copy(_quat);
      if (d.binding) {
        d.binding.prev.p.copy(q);
        d.binding.prev.q.copy(_quat);
      }
    }
  }

  /* ---------------- frame hooks ---------------- */

  fixedUpdate(dt, ctx) {
    if (!this.built) return;
    this._recycleDynamics(ctx, dt);
  }

  update(dt, ctx) {
    if (!this.built) return;
    this._syncDynamics();
    this._updateSteam(dt, ctx);
    if ((this._frame++ & 7) === 0) this._updateLights(ctx);
  }

  /** Runs before render, so the counts it sets apply to this frame's passes. */
  lateUpdate(dt, ctx) {
    if (!this.built) return;
    const cam = ctx.camera;
    // Refresh first: three.js only updates matrixWorldInverse inside render(),
    // which has not run yet this frame.
    cam.updateMatrixWorld();
    _viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this._culler.update(cam.position, _viewProj.elements);
  }

  _updateSteam(dt, ctx) {
    const st = this.steam;
    if (!st) return;
    const cam = ctx.camera;
    const puffs = st.puffs;
    const mesh = st.mesh;
    const wind = 0.4 + (ctx.state?.weather?.wind ?? 0.3);
    for (let i = 0; i < puffs.length; i++) {
      const p = puffs[i];
      p.t += dt * p.speed;
      if (p.t > 1) p.t -= 1;
      const t = p.t;
      const y = p.y + t * p.rise;
      const x = p.x + p.drift * t * wind;
      const z = p.z + p.drift * 0.6 * t * wind;
      const s = p.size * (0.35 + t * 1.5);
      _pos.set(x, y, z);
      _scl.set(s, s, s);
      _mat4.compose(_pos, cam.quaternion, _scl);
      mesh.setMatrixAt(i, _mat4);

      const dx = x - cam.position.x;
      const dz = z - cam.position.z;
      const dist2 = dx * dx + dz * dz;
      const near = dist2 > 3600 ? 0 : 1 - dist2 / 3600;
      const a = Math.sin(t * Math.PI) * 0.16 * near;
      _col.setRGB(a * 0.72, a * 0.78, a * 0.9);
      mesh.setColorAt(i, _col);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
  }

  /* ---------------- teardown ---------------- */

  dispose() {
    this._culler.dispose();
    for (const m of this.meshes) {
      m.geometry?.dispose();
      if (m.isInstancedMesh) m.dispose();
    }
    this.meshes.length = 0;
    for (const l of this.lights) l.parent?.remove(l);
    this.lights.length = 0;
    for (const mat of this.materials) mat.dispose();
    this.materials.length = 0;
    if (this.kits) {
      for (const k of Object.keys(this.kits)) this.kits[k].geo?.dispose();
      this.kits = null;
    }
    this.group.parent?.remove(this.group);
    this.dynamics.length = 0;
    this.lightSpots.length = 0;
    this._occ.clear();
  }
}
