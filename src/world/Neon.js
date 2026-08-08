import * as THREE from 'three';
import { System } from '../engine/Engine.js';
import { makeRng } from '../engine/Assets.js';

/* ==================================================================== *
 *  NEON — signage, blade signs, holographic billboards, tube lighting.
 *
 *  Everything this system renders is batched:
 *    1 InstancedMesh  additive sign quads (glyphs, tubes, bulbs, pools)
 *    1 InstancedMesh  camera-facing glow cards
 *    1 InstancedMesh  LED billboards (opaque, animated ShaderMaterial)
 *    1 InstancedMesh  floating holo projections (additive, same shader)
 *    1 merged Mesh    sign backings / blades / brackets (dark metal)
 *
 *  Six draw calls, two textures. Local light spill comes from a fixed pool of
 *  non-shadow PointLights that are re-bound to the nearest emitters as the
 *  player moves — the pool size never changes, so no material ever recompiles.
 * ==================================================================== */

const ATLAS = 2048;
const BILLBOARD_ATLAS = 2048;
const PAD = 8;

const LIGHT_POOL = 20;
const LIGHT_RANGE = 34;

const FWD = new THREE.Vector3(0, 0, 1);
const UP = new THREE.Vector3(0, 1, 0);

/* -------------------------------------------------------------------- */
/* Colour                                                                */
/* -------------------------------------------------------------------- */

/**
 * Districts cluster hue so the city doesn't read as rainbow soup. Each entry is
 * [hex, weight]; the first colour dominates, the rest are accents.
 */
const DISTRICTS = [
  { // Kabuki strip — hot pink over cold cyan
    name: 'kabuki',
    hues: [[0xff2a86, 5], [0x18e4ff, 3], [0xffffff, 1], [0xffa32e, 1.2], [0x9b5cff, 1.0]],
  },
  { // Corporate spine — clinical cyan / white / electric violet
    name: 'corpo',
    hues: [[0x2ad8ff, 5], [0xd8f4ff, 2], [0x7a5cff, 2], [0x36ffd0, 1.2], [0xff3c6e, 0.6]],
  },
  { // Night market — amber, sodium, toxic green
    name: 'market',
    hues: [[0xff9a12, 5], [0xffd24a, 2.2], [0x8dff2a, 1.8], [0xff2f52, 1.4], [0x22e0ff, 1.0]],
  },
  { // Red line — deep red, magenta, a bruise of violet
    name: 'redline',
    hues: [[0xff1440, 5], [0xff3fbc, 3], [0x8a2bff, 1.6], [0x18e4ff, 0.8], [0xffb347, 0.7]],
  },
];

for (const d of DISTRICTS) {
  d.total = d.hues.reduce((a, h) => a + h[1], 0);
  d.colors = d.hues.map((h) => new THREE.Color(h[0]));
}

function districtAt(x, z) {
  const gx = Math.floor((x + 6000) / 118);
  const gz = Math.floor((z + 6000) / 118);
  const h = (Math.imul(gx, 374761393) ^ Math.imul(gz, 668265263) ^ 0x9e3779b9) >>> 0;
  return DISTRICTS[h % DISTRICTS.length];
}

function pickHue(district, rng) {
  let r = rng() * district.total;
  for (let i = 0; i < district.hues.length; i++) {
    r -= district.hues[i][1];
    if (r <= 0) return district.colors[i];
  }
  return district.colors[0];
}

/* -------------------------------------------------------------------- */
/* Vector glyphs — katakana / kanji forms as stroke polylines.           */
/* Drawn rather than typeset so the look never depends on a CJK font     */
/* being installed. Coordinates are 0..1 with y pointing down.           */
/* -------------------------------------------------------------------- */

const GLYPHS = {
  a: [[[0.10, 0.24], [0.90, 0.24]], [[0.70, 0.24], [0.62, 0.55], [0.28, 0.86]]],
  i: [[[0.82, 0.16], [0.30, 0.52]], [[0.52, 0.34], [0.52, 0.90]]],
  u: [[[0.50, 0.06], [0.50, 0.22]], [[0.14, 0.32], [0.86, 0.32]], [[0.86, 0.32], [0.84, 0.66], [0.58, 0.88]], [[0.14, 0.32], [0.14, 0.54]]],
  e: [[[0.16, 0.22], [0.84, 0.22]], [[0.50, 0.22], [0.50, 0.78]], [[0.08, 0.80], [0.92, 0.80]]],
  o: [[[0.14, 0.30], [0.86, 0.30]], [[0.64, 0.10], [0.54, 0.90]], [[0.54, 0.46], [0.24, 0.82]]],
  ka: [[[0.16, 0.30], [0.80, 0.30]], [[0.72, 0.18], [0.70, 0.62], [0.44, 0.88]], [[0.36, 0.30], [0.18, 0.88]]],
  ki: [[[0.14, 0.32], [0.86, 0.26]], [[0.10, 0.56], [0.90, 0.50]], [[0.60, 0.10], [0.44, 0.92]]],
  ku: [[[0.18, 0.20], [0.80, 0.20]], [[0.62, 0.20], [0.56, 0.54], [0.24, 0.88]], [[0.18, 0.20], [0.18, 0.42]]],
  ke: [[[0.32, 0.12], [0.16, 0.44]], [[0.22, 0.34], [0.84, 0.34]], [[0.68, 0.34], [0.64, 0.66], [0.40, 0.90]]],
  ko: [[[0.16, 0.22], [0.84, 0.22], [0.84, 0.80], [0.20, 0.80]]],
  sa: [[[0.10, 0.40], [0.90, 0.36]], [[0.34, 0.14], [0.30, 0.62]], [[0.66, 0.12], [0.62, 0.90]]],
  shi: [[[0.18, 0.20], [0.34, 0.30]], [[0.16, 0.44], [0.32, 0.54]], [[0.80, 0.18], [0.74, 0.68], [0.24, 0.86]]],
  su: [[[0.14, 0.22], [0.86, 0.22]], [[0.72, 0.22], [0.28, 0.60]], [[0.42, 0.50], [0.84, 0.88]]],
  se: [[[0.12, 0.40], [0.88, 0.34]], [[0.44, 0.14], [0.40, 0.74], [0.64, 0.88], [0.86, 0.70]]],
  so: [[[0.24, 0.20], [0.36, 0.38]], [[0.78, 0.16], [0.34, 0.88]]],
  ta: [[[0.18, 0.22], [0.74, 0.22]], [[0.74, 0.22], [0.62, 0.60], [0.24, 0.90]], [[0.34, 0.46], [0.68, 0.80]]],
  tsu: [[[0.20, 0.18], [0.28, 0.36]], [[0.50, 0.18], [0.56, 0.36]], [[0.82, 0.16], [0.76, 0.68], [0.22, 0.86]]],
  na: [[[0.10, 0.36], [0.90, 0.36]], [[0.62, 0.12], [0.50, 0.90]]],
  ni: [[[0.22, 0.30], [0.78, 0.30]], [[0.10, 0.74], [0.90, 0.74]]],
  ha: [[[0.38, 0.20], [0.16, 0.86]], [[0.58, 0.20], [0.84, 0.86]]],
  ho: [[[0.10, 0.34], [0.90, 0.34]], [[0.50, 0.10], [0.50, 0.90]], [[0.44, 0.52], [0.22, 0.86]], [[0.56, 0.52], [0.78, 0.86]]],
  mi: [[[0.22, 0.20], [0.76, 0.30]], [[0.24, 0.46], [0.72, 0.56]], [[0.18, 0.72], [0.80, 0.84]]],
  mu: [[[0.58, 0.16], [0.24, 0.62]], [[0.24, 0.62], [0.74, 0.66]], [[0.40, 0.44], [0.86, 0.88]]],
  me: [[[0.20, 0.28], [0.80, 0.76]], [[0.72, 0.14], [0.28, 0.62], [0.52, 0.88], [0.80, 0.60]]],
  ru: [[[0.28, 0.18], [0.24, 0.86]], [[0.54, 0.20], [0.50, 0.66], [0.74, 0.86], [0.84, 0.58]]],
  re: [[[0.28, 0.14], [0.30, 0.70], [0.78, 0.86], [0.86, 0.52]]],
  ro: [[[0.20, 0.22], [0.80, 0.22], [0.80, 0.80], [0.20, 0.80], [0.20, 0.22]]],
  n: [[[0.22, 0.24], [0.38, 0.32]], [[0.20, 0.48], [0.36, 0.56]], [[0.22, 0.86], [0.82, 0.28]]],
  wa: [[[0.14, 0.26], [0.86, 0.26]], [[0.30, 0.26], [0.26, 0.88]], [[0.70, 0.26], [0.66, 0.66], [0.86, 0.86]]],
  // Blockier kanji-like forms — these carry the "signboard" weight.
  kHi: [[[0.24, 0.18], [0.76, 0.18], [0.76, 0.84], [0.24, 0.84], [0.24, 0.18]], [[0.24, 0.51], [0.76, 0.51]]],
  kTa: [[[0.18, 0.18], [0.82, 0.18], [0.82, 0.82], [0.18, 0.82], [0.18, 0.18]], [[0.18, 0.50], [0.82, 0.50]], [[0.50, 0.18], [0.50, 0.82]]],
  kNaka: [[[0.26, 0.22], [0.74, 0.22], [0.74, 0.66], [0.26, 0.66], [0.26, 0.22]], [[0.50, 0.06], [0.50, 0.94]]],
  kDai: [[[0.08, 0.34], [0.92, 0.34]], [[0.50, 0.10], [0.50, 0.40]], [[0.48, 0.36], [0.14, 0.92]], [[0.52, 0.36], [0.88, 0.92]]],
  kOu: [[[0.18, 0.20], [0.82, 0.20]], [[0.26, 0.50], [0.74, 0.50]], [[0.12, 0.82], [0.88, 0.82]], [[0.50, 0.20], [0.50, 0.82]]],
  kKawa: [[[0.22, 0.16], [0.16, 0.86]], [[0.50, 0.22], [0.50, 0.80]], [[0.80, 0.18], [0.82, 0.84]]],
  kJu: [[[0.10, 0.50], [0.90, 0.50]], [[0.50, 0.12], [0.50, 0.88]]],
  kKuchi: [[[0.24, 0.24], [0.76, 0.24], [0.76, 0.78], [0.24, 0.78], [0.24, 0.24]]],
  kYama: [[[0.14, 0.28], [0.14, 0.84]], [[0.50, 0.12], [0.50, 0.84]], [[0.86, 0.28], [0.86, 0.84]], [[0.12, 0.84], [0.88, 0.84]]],
  kHon: [[[0.08, 0.34], [0.92, 0.34]], [[0.50, 0.10], [0.50, 0.90]], [[0.48, 0.40], [0.16, 0.86]], [[0.52, 0.40], [0.84, 0.86]], [[0.28, 0.76], [0.72, 0.76]]],
  kSei: [[[0.30, 0.12], [0.16, 0.44]], [[0.10, 0.44], [0.90, 0.44]], [[0.16, 0.68], [0.86, 0.68]], [[0.12, 0.90], [0.90, 0.90]], [[0.52, 0.20], [0.48, 0.90]]],
  kDen: [[[0.16, 0.14], [0.84, 0.14]], [[0.26, 0.30], [0.74, 0.30], [0.74, 0.72], [0.26, 0.72], [0.26, 0.30]], [[0.26, 0.44], [0.74, 0.44]], [[0.26, 0.58], [0.74, 0.58]], [[0.50, 0.30], [0.50, 0.90]]],
};

const KANA_KEYS = ['a', 'i', 'u', 'e', 'o', 'ka', 'ki', 'ku', 'ke', 'ko', 'sa', 'shi', 'su', 'se', 'so',
  'ta', 'tsu', 'na', 'ni', 'ha', 'ho', 'mi', 'mu', 'me', 'ru', 're', 'ro', 'n', 'wa'];
const KANJI_KEYS = ['kHi', 'kTa', 'kNaka', 'kDai', 'kOu', 'kKawa', 'kJu', 'kKuchi', 'kYama', 'kHon', 'kSei', 'kDen'];

/* Simple stroked pictograms, same polyline format. */
const ICONS = {
  arrow: [[[0.14, 0.50], [0.84, 0.50]], [[0.60, 0.24], [0.86, 0.50], [0.60, 0.76]]],
  cross: [[[0.50, 0.14], [0.50, 0.86]], [[0.14, 0.50], [0.86, 0.50]]],
  martini: [[[0.16, 0.22], [0.84, 0.22], [0.50, 0.60], [0.16, 0.22]], [[0.50, 0.60], [0.50, 0.84]], [[0.30, 0.86], [0.70, 0.86]]],
  bowl: [[[0.12, 0.46], [0.88, 0.46], [0.72, 0.84], [0.28, 0.84], [0.12, 0.46]], [[0.34, 0.34], [0.40, 0.16]], [[0.52, 0.32], [0.58, 0.12]], [[0.68, 0.34], [0.74, 0.18]]],
  bolt: [[[0.60, 0.10], [0.30, 0.52], [0.52, 0.52], [0.36, 0.90], [0.72, 0.44], [0.48, 0.44], [0.60, 0.10]]],
  star: [[[0.50, 0.10], [0.61, 0.40], [0.90, 0.40], [0.66, 0.58], [0.76, 0.88], [0.50, 0.70], [0.24, 0.88], [0.34, 0.58], [0.10, 0.40], [0.39, 0.40], [0.50, 0.10]]],
  target: [[[0.50, 0.12], [0.50, 0.30]], [[0.50, 0.70], [0.50, 0.88]], [[0.12, 0.50], [0.30, 0.50]], [[0.70, 0.50], [0.88, 0.50]],
    [[0.50, 0.24], [0.72, 0.34], [0.78, 0.58], [0.60, 0.76], [0.36, 0.72], [0.24, 0.50], [0.34, 0.30], [0.50, 0.24]]],
  warn: [[[0.50, 0.12], [0.90, 0.86], [0.10, 0.86], [0.50, 0.12]], [[0.50, 0.38], [0.50, 0.62]], [[0.50, 0.74], [0.50, 0.78]]],
};

/* -------------------------------------------------------------------- */
/* Sign copy                                                             */
/* -------------------------------------------------------------------- */

const FONT_SANS = '"Segoe UI", "Helvetica Neue", Helvetica, Arial, sans-serif';
const FONT_HEAVY = 'Impact, "Arial Black", "Segoe UI Black", "Franklin Gothic Heavy", sans-serif';
const FONT_MONO = 'Consolas, "Courier New", monospace';

const WORDS = [
  ['RAMEN', FONT_HEAVY], ['SUSHI', FONT_HEAVY], ['NOODLE BAR', FONT_SANS],
  ['CYBERWARE', FONT_SANS], ['PAWN', FONT_HEAVY], ['OPEN 24H', FONT_MONO],
  ['CLINIC', FONT_SANS], ['HOTEL', FONT_HEAVY], ['LIQUOR', FONT_SANS],
  ['PACHINKO', FONT_SANS], ['MASSAGE', FONT_SANS], ['TATTOO', FONT_HEAVY],
  ['ARMS', FONT_HEAVY], ['CHIP SHOP', FONT_SANS], ['NEURAL', FONT_MONO],
  ['KARAOKE', FONT_SANS], ['SYNTH', FONT_HEAVY], ['BIOTECH', FONT_MONO],
  ['DRINKS', FONT_SANS], ['ROOMS', FONT_SANS], ['FUEL CELL', FONT_MONO],
  ['DATA HAUS', FONT_SANS], ['XXX', FONT_HEAVY], ['GIRLS', FONT_HEAVY],
];

/* Atlas cell dimensions, sized so the whole set packs into one 2048² sheet. */
const CELL_W = 384, CELL_H = 112;   // horizontal word banners
const KANJI_S = 176;                // square plaques
const VW_W = 96, VW_H = 384;        // vertical blade art
const ICON_S = 80;

const VWORDS = ['HOTEL', 'BAR', 'RAMEN', 'SAUNA', 'LIVE', 'CLUB', 'PAWN', 'CLINIC'];

/* -------------------------------------------------------------------- */
/* Atlas shelf packer                                                    */
/* -------------------------------------------------------------------- */

class Shelf {
  constructor(size) { this.size = size; this.x = 0; this.y = 0; this.rowH = 0; }
  add(w, h) {
    const aw = w + PAD * 2;
    const ah = h + PAD * 2;
    if (this.x + aw > this.size) { this.x = 0; this.y += this.rowH; this.rowH = 0; }
    if (this.y + ah > this.size) throw new Error('neon atlas overflow');
    const r = { x: this.x + PAD, y: this.y + PAD, w, h };
    this.x += aw;
    if (ah > this.rowH) this.rowH = ah;
    return r;
  }
}

function rectToUv(rect, size) {
  return [rect.x / size, 1 - (rect.y + rect.h) / size, rect.w / size, rect.h / size];
}

/* -------------------------------------------------------------------- */
/* Canvas drawing helpers                                                */
/* -------------------------------------------------------------------- */

function strokePolys(c, polys, w, h, lw) {
  c.lineJoin = 'round';
  c.lineCap = 'round';
  c.strokeStyle = '#ffffff';
  c.lineWidth = lw;
  for (const poly of polys) {
    c.beginPath();
    c.moveTo(poly[0][0] * w, poly[0][1] * h);
    for (let i = 1; i < poly.length; i++) c.lineTo(poly[i][0] * w, poly[i][1] * h);
    c.stroke();
  }
}

/**
 * Composites the white line-art in `scratch` into the atlas three times — a wide
 * dim halo, a mid glow and the hard core. Canvas `filter` blur is an order of
 * magnitude cheaper than shadowBlur at this size and gives the same falloff.
 */
function compositeNeon(atlas, scratch, rect, halo = 13, mid = 4.5, haloA = 0.55, midA = 0.6) {
  atlas.save();
  atlas.beginPath();
  atlas.rect(rect.x - PAD, rect.y - PAD, rect.w + PAD * 2, rect.h + PAD * 2);
  atlas.clip();
  atlas.globalCompositeOperation = 'lighter';
  atlas.filter = `blur(${halo}px)`;
  atlas.globalAlpha = haloA;
  atlas.drawImage(scratch, rect.x, rect.y);
  atlas.filter = `blur(${mid}px)`;
  atlas.globalAlpha = midA;
  atlas.drawImage(scratch, rect.x, rect.y);
  atlas.filter = 'none';
  atlas.globalAlpha = 1;
  atlas.drawImage(scratch, rect.x, rect.y);
  atlas.restore();
}

/* -------------------------------------------------------------------- */
/* Box batcher — merges thousands of transformed unit cubes cheaply.     */
/* -------------------------------------------------------------------- */

class BoxBatch {
  constructor() {
    const g = new THREE.BoxGeometry(1, 1, 1);
    this.src = {
      p: g.attributes.position.array,
      n: g.attributes.normal.array,
      u: g.attributes.uv.array,
      i: g.index.array,
    };
    g.dispose();
    this.pos = [];
    this.nor = [];
    this.uv = [];
    this.idx = [];
    this.count = 0;
    this._nm = new THREE.Matrix3();
    this._v = new THREE.Vector3();
  }

  add(m) {
    const { p, n, u, i } = this.src;
    const base = this.count * 24;
    this._nm.getNormalMatrix(m);
    for (let k = 0; k < 24; k++) {
      this._v.set(p[k * 3], p[k * 3 + 1], p[k * 3 + 2]).applyMatrix4(m);
      this.pos.push(this._v.x, this._v.y, this._v.z);
      this._v.set(n[k * 3], n[k * 3 + 1], n[k * 3 + 2]).applyMatrix3(this._nm).normalize();
      this.nor.push(this._v.x, this._v.y, this._v.z);
      this.uv.push(u[k * 2], u[k * 2 + 1]);
    }
    for (let k = 0; k < i.length; k++) this.idx.push(base + i[k]);
    this.count++;
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.count * 24 > 65535
      ? new THREE.Uint32BufferAttribute(this.idx, 1)
      : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    return g;
  }
}

/* -------------------------------------------------------------------- */
/* Shaders                                                               */
/* -------------------------------------------------------------------- */

const FLICKER_GLSL = /* glsl */ `
float h11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }

// mode 0 steady hum | 1 dying tube | 2 slow breathe | 3 advert blink | 4 sputter
float flicker(float seed, float t, float mode) {
  // Mains hum: two incommensurate ripples so it never reads as a sine.
  float hum = 1.0 + 0.05 * sin(t * 96.0 + seed * 31.0) + 0.028 * sin(t * 57.3 + seed * 11.0);
  if (mode < 0.5) return hum;
  if (mode < 1.5) {
    // A dying tube is fine most of the time, then stutters in a tight burst and
    // occasionally drops out for the better part of a second.
    float burst = step(fract(t * 0.107 + seed), 0.17);
    float s = h11(floor(t * 21.0) + seed * 131.0);
    float on = mix(1.0, step(0.42, s) * (0.10 + 0.90 * s), burst);
    float dead = step(0.972, h11(floor(t * 0.41) + seed * 71.0));
    return hum * on * (1.0 - dead * 0.93);
  }
  if (mode < 2.5) return hum * (0.62 + 0.38 * sin(t * 1.55 + seed * 19.0));
  if (mode < 3.5) {
    float ph = fract(t * 0.37 + seed);
    return hum * (1.0 - step(0.62, ph) * step(ph, 0.72) * 0.95);
  }
  float s2 = h11(floor(t * 9.0) + seed * 53.0);
  return hum * (0.45 + 0.55 * step(0.25, s2));
}
`;

const SIGN_VERT = /* glsl */ `
attribute vec4 aUvRect;
attribute vec3 aTint;
attribute vec4 aParams;

uniform float uFogDensity;

varying vec2 vUv;
varying vec4 vRect;
varying vec3 vTint;
varying vec4 vP;
varying float vFog;

void main() {
  vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vUv = uv;
  vRect = aUvRect;
  vTint = aTint;
  vP = aParams;
  float fd = uFogDensity * max(-mv.z, 0.0);
  vFog = 1.0 - clamp(exp(-fd * fd), 0.0, 1.0);
}
`;

const SIGN_FRAG = /* glsl */ `
uniform sampler2D uAtlas;
uniform float uTime;

varying vec2 vUv;
varying vec4 vRect;
varying vec3 vTint;
varying vec4 vP;
varying float vFog;

${FLICKER_GLSL}

void main() {
  vec2 auv = vRect.xy + clamp(vUv, 0.0, 1.0) * vRect.zw;
  float m = texture2D(uAtlas, auv).g;
  if (m < 0.005) discard;

  float f = flicker(vP.x, uTime, vP.y);

  // vP.w > 0 turns the quad into a chasing strip: a bright band running along U.
  float chase = 1.0;
  if (vP.w > 0.5) {
    float p = fract(vUv.x * vP.w - uTime * 0.55 + vP.x);
    chase = 0.42 + 1.45 * smoothstep(0.60, 1.0, p);
  }

  // The blurred halo takes the tint; the saturated core burns toward white,
  // which is what makes a real tube read as glass rather than coloured paint.
  float core = smoothstep(0.60, 0.97, m);
  vec3 col = vTint * (m * 1.85) + vec3(1.0) * core * 1.55;
  col *= vP.z * f * chase * (1.0 - vFog);
  gl_FragColor = vec4(col, 1.0);
}
`;

const GLOW_VERT = /* glsl */ `
attribute vec3 aTint;
attribute vec4 aParams;

uniform float uFogDensity;

varying vec2 vUv;
varying vec3 vTint;
varying vec4 vP;
varying float vFog;
varying float vNear;

void main() {
  vec4 c = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float sx = length(instanceMatrix[0].xyz);
  float sy = length(instanceMatrix[1].xyz);
  vec4 p = c + vec4(position.x * sx, position.y * sy, 0.0, 0.0);
  gl_Position = projectionMatrix * p;
  vUv = uv;
  vTint = aTint;
  vP = aParams;
  float d = max(-c.z, 0.0);
  float fd = uFogDensity * d;
  vFog = 1.0 - clamp(exp(-fd * fd), 0.0, 1.0);
  // Fade out right in front of the camera so haze cards never wash the screen.
  vNear = smoothstep(1.0, 5.0, d);
}
`;

const GLOW_FRAG = /* glsl */ `
uniform float uTime;

varying vec2 vUv;
varying vec3 vTint;
varying vec4 vP;
varying float vFog;
varying float vNear;

${FLICKER_GLSL}

void main() {
  float r = length(vUv - 0.5) * 2.0;
  if (r > 1.0) discard;
  float a = pow(1.0 - r, 2.7);
  float f = flicker(vP.x, uTime, vP.y);
  vec3 col = vTint * a * vP.z * f * (1.0 - vFog) * vNear;
  gl_FragColor = vec4(col, 1.0);
}
`;

const BILLBOARD_VERT = /* glsl */ `
attribute vec4 aUvRect;
attribute vec4 aParams;
attribute vec3 aTint;

uniform float uFogDensity;

varying vec2 vUv;
varying vec4 vRect;
varying vec4 vP;
varying vec3 vTint;
varying float vFog;

void main() {
  vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  vUv = uv;
  vRect = aUvRect;
  vP = aParams;
  vTint = aTint;
  float fd = uFogDensity * max(-mv.z, 0.0);
  vFog = 1.0 - clamp(exp(-fd * fd), 0.0, 1.0);
}
`;

/**
 * One shader drives both the opaque LED hoardings and the additive holo
 * projections; uHolo swaps the output mode. Glitch, ticker scroll, scanlines
 * and chromatic split are all keyed off the per-instance seed so no two panels
 * corrupt on the same frame.
 */
const BILLBOARD_FRAG = /* glsl */ `
uniform sampler2D uAtlas;
uniform float uTime;
uniform vec3 uFogColor;
uniform float uHolo;

varying vec2 vUv;
varying vec4 vRect;
varying vec4 vP;
varying vec3 vTint;
varying float vFog;

${FLICKER_GLSL}

void main() {
  float t = uTime;
  float seed = vP.x;
  vec2 uv = vUv;

  // Glitch events: short windows where whole scanline blocks tear sideways.
  float ev = step(0.80, h11(floor(t * 2.7 + seed * 17.0)));
  float row = floor(uv.y * 42.0);
  float tear = (h21(vec2(row, floor(t * 20.0))) - 0.5) * 0.20 * ev * vP.y;
  uv.x = fract(uv.x + tear);

  // Bottom ticker band scrolls independently of the artwork above it.
  float ticker = step(uv.y, 0.135);
  uv.x = mix(uv.x, fract(uv.x - t * vP.z), ticker);
  uv.y += sin(t * 0.6 + seed * 8.0) * 0.0015;

  vec2 base = vRect.xy + clamp(uv, 0.002, 0.998) * vRect.zw;
  float ca = (0.0018 + ev * 0.010) * vRect.z;
  vec3 col;
  col.r = texture2D(uAtlas, base + vec2(ca, 0.0)).r;
  col.g = texture2D(uAtlas, base).g;
  col.b = texture2D(uAtlas, base - vec2(ca, 0.0)).b;

  // Scanlines + a slow bright bar rolling up the panel.
  col *= 0.80 + 0.20 * sin(vUv.y * 620.0);
  float roll = fract(t * 0.16 + seed);
  float bar = smoothstep(0.11, 0.0, abs(fract(vUv.y - roll) - 0.0));
  bar += smoothstep(0.11, 0.0, abs(fract(vUv.y - roll) - 1.0));
  col *= 1.0 + bar * 0.45;

  // Dropped-signal frames punch the whole panel to noise for a beat.
  float dead = step(0.985, h11(floor(t * 1.7 + seed * 41.0)));
  col = mix(col, vec3(h21(vUv * 480.0 + t)) * 0.35, dead * 0.85);

  col *= vTint * vP.w * flicker(seed, t, 0.0);

  // Bezel: the panel edge is unlit housing, not screen.
  vec2 e = min(vUv, 1.0 - vUv);
  float frame = smoothstep(0.0, 0.020, min(e.x, e.y));
  col *= frame;

  if (uHolo > 0.5) {
    // Projection: additive, hollow toward the edges, heavier interlace.
    float fade = smoothstep(0.0, 0.30, min(e.x, e.y) * 3.2);
    col *= fade * (0.72 + 0.28 * sin(vUv.y * 190.0 - t * 5.0));
    col *= (1.0 - vFog);
    gl_FragColor = vec4(col, 1.0);
  } else {
    col = mix(col, uFogColor, vFog);
    gl_FragColor = vec4(col, 1.0);
  }
}
`;

/* -------------------------------------------------------------------- */
/* CPU mirror of the GLSL flicker, for the point-light pool.            */
/* -------------------------------------------------------------------- */

function jsHash(p) {
  let x = (p * 0.1031) % 1; if (x < 0) x += 1;
  x *= x + 33.33; x *= x + x;
  return x % 1;
}

function jsFlicker(seed, t, mode) {
  const hum = 1 + 0.05 * Math.sin(t * 96 + seed * 31) + 0.028 * Math.sin(t * 57.3 + seed * 11);
  if (mode < 0.5) return hum;
  if (mode < 1.5) {
    const burst = ((t * 0.107 + seed) % 1) < 0.17 ? 1 : 0;
    const s = jsHash(Math.floor(t * 21) + seed * 131);
    const on = burst ? (s >= 0.42 ? 1 : 0) * (0.10 + 0.90 * s) : 1;
    const dead = jsHash(Math.floor(t * 0.41) + seed * 71) >= 0.972 ? 1 : 0;
    return hum * on * (1 - dead * 0.93);
  }
  if (mode < 2.5) return hum * (0.62 + 0.38 * Math.sin(t * 1.55 + seed * 19));
  if (mode < 3.5) {
    const ph = (t * 0.37 + seed) % 1;
    return hum * (ph >= 0.62 && ph <= 0.72 ? 0.05 : 1);
  }
  const s2 = jsHash(Math.floor(t * 9) + seed * 53);
  return hum * (0.45 + 0.55 * (s2 >= 0.25 ? 1 : 0));
}

/* ==================================================================== */

export class Neon extends System {
  static id = 'neon';
  order = 46;

  constructor({ seed = 77123 } = {}) {
    super();
    this.seed = seed;
    this.group = new THREE.Group();
    this.group.name = 'Neon';

    this._quads = { m: [], uv: [], tint: [], par: [] };
    this._glows = { m: [], tint: [], par: [] };
    this._boards = { m: [], uv: [], tint: [], par: [] };
    this._holos = { m: [], uv: [], tint: [], par: [] };
    this._emitters = [];
    this._boxes = null;

    this._meshes = [];
    this._materials = [];
    this._geometries = [];
    this._lights = [];
    this._lightAcc = 0;
    this._scratchDist = [];

    this._m4 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._qr = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._sc = new THREE.Vector3();
  }

  async init(ctx) {
    this.ctx = ctx;
    ctx.scene.add(this.group);

    this._buildAtlases(ctx.sys.assets);
    this._buildLightPool(ctx);

    if (ctx.city && Array.isArray(ctx.city.buildings)) {
      this._build(ctx);
    } else {
      // City hasn't published yet (order changed, or it builds async) — wait.
      this._offCity = ctx.events.once('city:ready', (city) => {
        if (!this._built) this._build(ctx, city);
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Atlases                                                           */
  /* ---------------------------------------------------------------- */

  _buildAtlases(assets) {
    this.cells = {};
    this.groups = { word: [], kanji: [], vword: [], icon: [] };

    const scratch = document.createElement('canvas');

    const tex = assets.canvasTexture('neon-atlas', ATLAS, (c, S) => {
      c.fillStyle = '#000000';
      c.fillRect(0, 0, S, S);
      const shelf = new Shelf(S);
      const rng = makeRng(4711);

      const cell = (name, w, h, draw, halo = 13, mid = 4.5) => {
        const rect = shelf.add(w, h);
        scratch.width = w; scratch.height = h;
        const sc = scratch.getContext('2d');
        sc.clearRect(0, 0, w, h);
        draw(sc, w, h);
        compositeNeon(c, scratch, rect, halo, mid);
        this.cells[name] = { uv: rectToUv(rect, S), aspect: w / h };
        return name;
      };

      // --- horizontal word signs -----------------------------------
      for (let i = 0; i < WORDS.length; i++) {
        const [text, font] = WORDS[i];
        const framed = rng() > 0.62;
        const name = `word${i}`;
        cell(name, CELL_W, CELL_H, (sc, w, h) => {
          sc.textAlign = 'center';
          sc.textBaseline = 'middle';
          let size = h * (framed ? 0.50 : 0.60);
          const weight = font === FONT_HEAVY ? '400' : '600';
          sc.font = `${weight} ${size}px ${font}`;
          const maxW = w * (framed ? 0.76 : 0.88);
          const measured = sc.measureText(text).width;
          if (measured > maxW) {
            size *= maxW / measured;
            sc.font = `${weight} ${size}px ${font}`;
          }
          sc.lineJoin = 'round';
          sc.lineCap = 'round';
          sc.strokeStyle = '#ffffff';
          sc.lineWidth = Math.max(2.4, size * 0.072);
          sc.strokeText(text, w / 2, h / 2 + 1);
          sc.globalAlpha = 0.14;
          sc.fillStyle = '#ffffff';
          sc.fillText(text, w / 2, h / 2 + 1);
          sc.globalAlpha = 1;
          if (framed) {
            sc.lineWidth = 3.2;
            sc.strokeRect(9, 9, w - 18, h - 18);
          }
        });
        this.groups.word.push(name);
      }

      // Kana banners read as the untranslated half of a shopfront.
      for (let i = 0; i < 4; i++) {
        const keys = [];
        for (let k = 0; k < 3 + ((rng() * 2) | 0); k++) keys.push(KANA_KEYS[(rng() * KANA_KEYS.length) | 0]);
        const name = `kanaband${i}`;
        cell(name, CELL_W, CELL_H, (sc, w, h) => {
          const n = keys.length;
          const gw = Math.min(h * 0.78, (w * 0.86) / n);
          const x0 = (w - gw * n) / 2;
          for (let k = 0; k < n; k++) {
            sc.save();
            sc.translate(x0 + k * gw, (h - gw) / 2);
            strokePolys(sc, GLYPHS[keys[k]], gw, gw, Math.max(2.6, gw * 0.085));
            sc.restore();
          }
        });
        this.groups.word.push(name);
      }

      // --- square kanji plaques ------------------------------------
      for (let i = 0; i < 14; i++) {
        const a = KANJI_KEYS[(rng() * KANJI_KEYS.length) | 0];
        const b = rng() > 0.45 ? KANA_KEYS[(rng() * KANA_KEYS.length) | 0] : null;
        const box = rng() > 0.5;
        const name = `kanji${i}`;
        cell(name, KANJI_S, KANJI_S, (sc, w, h) => {
          if (box) {
            sc.lineJoin = 'round';
            sc.strokeStyle = '#ffffff';
            sc.lineWidth = 3.4;
            sc.strokeRect(10, 10, w - 20, h - 20);
          }
          if (b) {
            const g = w * 0.44;
            sc.save(); sc.translate(w * 0.06, h * 0.06);
            strokePolys(sc, GLYPHS[a], g, g, g * 0.09);
            sc.restore();
            sc.save(); sc.translate(w * 0.50, h * 0.50);
            strokePolys(sc, GLYPHS[b], g, g, g * 0.09);
            sc.restore();
          } else {
            const g = w * 0.66;
            sc.save(); sc.translate((w - g) / 2, (h - g) / 2);
            strokePolys(sc, GLYPHS[a], g, g, g * 0.085);
            sc.restore();
          }
        });
        this.groups.kanji.push(name);
      }

      // --- vertical blade signs ------------------------------------
      for (let i = 0; i < VWORDS.length; i++) {
        const text = VWORDS[i];
        const name = `vword${i}`;
        cell(name, VW_W, VW_H, (sc, w, h) => {
          sc.textAlign = 'center';
          sc.textBaseline = 'middle';
          const chars = text.split('');
          const step = h / (chars.length + 0.5);
          const size = Math.min(w * 0.74, step * 0.90);
          sc.font = `600 ${size}px ${FONT_SANS}`;
          sc.lineJoin = 'round';
          sc.lineCap = 'round';
          sc.strokeStyle = '#ffffff';
          sc.lineWidth = Math.max(2.4, size * 0.075);
          for (let k = 0; k < chars.length; k++) {
            sc.strokeText(chars[k], w / 2, step * (k + 0.75));
          }
          sc.lineWidth = 2.6;
          sc.strokeRect(7, 7, w - 14, h - 14);
        });
        this.groups.vword.push(name);
      }
      for (let i = 0; i < 8; i++) {
        const n = 4 + ((rng() * 3) | 0);
        const keys = [];
        for (let k = 0; k < n; k++) keys.push((rng() > 0.5 ? KANJI_KEYS : KANA_KEYS)[(rng() * (rng() > 0.5 ? KANJI_KEYS.length : KANA_KEYS.length)) | 0]);
        const name = `vkana${i}`;
        cell(name, VW_W, VW_H, (sc, w, h) => {
          const step = h / (keys.length + 0.4);
          const g = Math.min(w * 0.72, step * 0.86);
          for (let k = 0; k < keys.length; k++) {
            sc.save();
            sc.translate((w - g) / 2, step * (k + 0.35));
            strokePolys(sc, GLYPHS[keys[k]] ?? GLYPHS.a, g, g, Math.max(2.6, g * 0.09));
            sc.restore();
          }
        });
        this.groups.vword.push(name);
      }

      // --- icons ----------------------------------------------------
      const iconKeys = Object.keys(ICONS);
      for (let i = 0; i < iconKeys.length; i++) {
        const name = `icon${i}`;
        cell(name, ICON_S, ICON_S, (sc, w, h) => {
          strokePolys(sc, ICONS[iconKeys[i]], w, h, 6);
        }, 7, 2.6);
        this.groups.icon.push(name);
      }

      // --- utility gradients, drawn straight in (no blur pass) ------
      const util = (name, w, h, draw) => {
        const rect = shelf.add(w, h);
        c.save();
        c.beginPath();
        c.rect(rect.x, rect.y, rect.w, rect.h);
        c.clip();
        c.translate(rect.x, rect.y);
        draw(c, w, h);
        c.restore();
        this.cells[name] = { uv: rectToUv(rect, S), aspect: w / h };
      };

      util('tube', 48, 32, (g, w, h) => {
        const grad = g.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0.00, 'rgba(255,255,255,0)');
        grad.addColorStop(0.26, 'rgba(255,255,255,0.16)');
        grad.addColorStop(0.41, 'rgba(255,255,255,0.72)');
        grad.addColorStop(0.50, 'rgba(255,255,255,1)');
        grad.addColorStop(0.59, 'rgba(255,255,255,0.72)');
        grad.addColorStop(0.74, 'rgba(255,255,255,0.16)');
        grad.addColorStop(1.00, 'rgba(255,255,255,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, w, h);
      });

      util('tubeSoft', 48, 32, (g, w, h) => {
        const grad = g.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0.00, 'rgba(255,255,255,0)');
        grad.addColorStop(0.35, 'rgba(255,255,255,0.30)');
        grad.addColorStop(0.50, 'rgba(255,255,255,0.62)');
        grad.addColorStop(0.65, 'rgba(255,255,255,0.30)');
        grad.addColorStop(1.00, 'rgba(255,255,255,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, w, h);
      });

      util('pool', 128, 128, (g, w, h) => {
        const grad = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
        grad.addColorStop(0.0, 'rgba(255,255,255,0.52)');
        grad.addColorStop(0.35, 'rgba(255,255,255,0.28)');
        grad.addColorStop(0.72, 'rgba(255,255,255,0.07)');
        grad.addColorStop(1.0, 'rgba(255,255,255,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, w, h);
      });

      util('wash', 64, 96, (g, w, h) => {
        const grad = g.createLinearGradient(0, h, 0, 0);
        grad.addColorStop(0.0, 'rgba(255,255,255,0.42)');
        grad.addColorStop(0.45, 'rgba(255,255,255,0.14)');
        grad.addColorStop(1.0, 'rgba(255,255,255,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, w, h);
        // Feather the sides so a wash quad has no hard vertical edge.
        const side = g.createLinearGradient(0, 0, w, 0);
        side.addColorStop(0.0, 'rgba(0,0,0,1)');
        side.addColorStop(0.22, 'rgba(0,0,0,0)');
        side.addColorStop(0.78, 'rgba(0,0,0,0)');
        side.addColorStop(1.0, 'rgba(0,0,0,1)');
        g.globalCompositeOperation = 'destination-out';
        g.fillStyle = side;
        g.fillRect(0, 0, w, h);
        g.globalCompositeOperation = 'source-over';
      });

      util('bulbs', 384, 48, (g, w, h) => {
        const n = 12;
        for (let i = 0; i < n; i++) {
          const cx = (i + 0.5) * (w / n);
          const grad = g.createRadialGradient(cx, h / 2, 0, cx, h / 2, h * 0.46);
          grad.addColorStop(0.0, 'rgba(255,255,255,1)');
          grad.addColorStop(0.32, 'rgba(255,255,255,0.55)');
          grad.addColorStop(1.0, 'rgba(255,255,255,0)');
          g.fillStyle = grad;
          g.fillRect(cx - h / 2, 0, h, h);
        }
      });
    }, { srgb: false, wrap: THREE.ClampToEdgeWrapping });

    this.atlas = tex;

    /* --- billboard content atlas: 2x2 grid of 1024px ad panels ------ */
    this.panels = [];
    const bTex = assets.canvasTexture('neon-billboards', BILLBOARD_ATLAS, (c, S) => {
      const half = S / 2;
      c.fillStyle = '#000000';
      c.fillRect(0, 0, S, S);
      const rects = [
        { x: 0, y: 0, w: half, h: half },
        { x: half, y: 0, w: half, h: half },
        { x: 0, y: half, w: half, h: half },
        { x: half, y: half, w: half, h: half },
      ];
      const draws = [drawPanelCorpo, drawPanelDrink, drawPanelFace, drawPanelData];
      for (let i = 0; i < 4; i++) {
        const r = rects[i];
        c.save();
        c.beginPath();
        c.rect(r.x, r.y, r.w, r.h);
        c.clip();
        c.translate(r.x, r.y);
        draws[i](c, r.w, r.h, makeRng(9100 + i * 37));
        c.restore();
        // Inset the sampled region by 2px so bilinear taps never cross panels.
        this.panels.push([
          (r.x + 2) / S,
          1 - (r.y + r.h - 2) / S,
          (r.w - 4) / S,
          (r.h - 4) / S,
        ]);
      }
    }, { srgb: true, wrap: THREE.ClampToEdgeWrapping });

    this.billboardAtlas = bTex;
  }

  /* ---------------------------------------------------------------- */
  /* Placement                                                         */
  /* ---------------------------------------------------------------- */

  _build(ctx, cityArg) {
    const city = cityArg ?? ctx.city;
    this._built = true;
    const buildings = (city && Array.isArray(city.buildings)) ? city.buildings.filter(
      (b) => b && Number.isFinite(b.x) && Number.isFinite(b.z) && b.w > 0 && b.d > 0 && b.h > 0,
    ) : [];

    const rng = makeRng(this.seed);
    this._boxes = new BoxBatch();
    this._baseY = Number.isFinite(city?.sidewalkH) ? city.sidewalkH : 0.2;

    // City publishes an explicit facade plane list once it has generated its
    // massing. That is far better than reasoning about building AABBs — the
    // massing has setbacks, chamfers and L-plans that a box test would miss.
    const walls = this._validWalls(city);
    if (walls.length) {
      this._placeFromWalls(city, walls, rng);
    } else if (Array.isArray(city?.facadeAnchors) && city.facadeAnchors.length) {
      this._placeFromAnchors(city, rng);
      if (buildings.length) this._placeFromBuildings(buildings, rng);
    } else if (buildings.length) {
      this._placeFromBuildings(buildings, rng);
    }
    if (buildings.length) this._floatingHolos(buildings, rng, city);

    this._commit(ctx);
  }

  /** Defensive filter — the wall contract may not exist or may be malformed. */
  _validWalls(city) {
    const src = city && city.walls;
    if (!Array.isArray(src)) return [];
    const out = [];
    for (const w of src) {
      if (!w || !(w.street || w.alley)) continue;
      if (!Number.isFinite(w.ox) || !Number.isFinite(w.oz)) continue;
      if (!Number.isFinite(w.tx) || !Number.isFinite(w.tz)) continue;
      if (!Number.isFinite(w.nx) || !Number.isFinite(w.nz)) continue;
      if (!(w.len > 2.4) || !Number.isFinite(w.y0) || !(w.y1 > w.y0 + 1.5)) continue;
      if (Math.abs(w.nx) < 1e-3 && Math.abs(w.nz) < 1e-3) continue;
      out.push(w);
    }
    return out;
  }

  /* ---------------------------------------------------------------- */

  _placeFromWalls(city, walls, rng) {
    const isBlocked = typeof city.isBlocked === 'function' ? city.isBlocked : null;
    const floorH = Number.isFinite(city.floorH) && city.floorH > 1 ? city.floorH : 3.55;

    for (const w of walls) {
      const { nx, nz, tx, tz, len } = w;
      const mx = Number.isFinite(w.mx) ? w.mx : w.ox + tx * len * 0.5;
      const mz = Number.isFinite(w.mz) ? w.mz : w.oz + tz * len * 0.5;
      const district = districtAt(mx, mz);

      // How much room is there in front? Drives blade projection and density.
      let clear = w.street ? 9 : 3;
      if (isBlocked) {
        clear = 1.5;
        for (let d = 2; d <= 18; d += 1.5) {
          if (isBlocked(mx + nx * d, mz + nz * d)) break;
          clear = d;
        }
      }
      if (clear < 1.4) continue;

      const P = (s, y, off) => ({
        x: w.ox + tx * s + nx * off,
        y,
        z: w.oz + tz * s + nz * off,
      });

      const groundWall = w.ground && w.y0 < this._baseY + 1.6;
      const street = !!w.street;

      /* ---- ground floor ------------------------------------------- */
      if (groundWall) {
        const fascia = Math.min(w.y0 + floorH - 0.5, w.y1 - 0.35);
        const bays = Array.isArray(w.bays) ? w.bays : null;

        if (bays && bays.length) {
          for (const bay of bays) {
            if (!bay || !Number.isFinite(bay.s0) || !(bay.s1 > bay.s0)) continue;
            const bw = bay.s1 - bay.s0;
            const s = (bay.s0 + bay.s1) * 0.5;
            const top = Number.isFinite(bay.yt) ? bay.yt : fascia;
            this._shopfront(w, P, district, rng, s, Math.min(bw, 4.2), top, clear, street, bay.kind);
          }
        } else {
          const slotW = street ? 5.2 : 7.4;
          const slots = Math.max(1, Math.round((len - 1.2) / slotW));
          for (let i = 0; i < slots; i++) {
            const s = 0.6 + (len - 1.2) * ((i + 0.5) / slots);
            this._shopfront(w, P, district, rng, s, Math.min(slotW, 4.2), fascia - 0.6, clear, street, 'shop');
          }
        }

        // Fascia strip running the whole shopfront — the horizontal that ties
        // a run of shops together and lights the pavement.
        if (rng() > (street ? 0.15 : 0.5)) {
          const y = fascia + 0.18;
          const chase = rng() > 0.66 ? Math.max(4, Math.round(len * 0.55)) : 0;
          this._stripAt(w, P, len * 0.5, y, len * 0.94, 0.20, district, rng, chase);
          if (street && rng() > 0.62) {
            const p = P(len * 0.5, y - 0.30, 0.14);
            this._quad({
              x: p.x, y: p.y, z: p.z, nx, nz,
              w: len * 0.9, h: 0.28, cell: 'bulbs',
              color: pickHue(district, rng), gain: 2.6, mode: 0, rng,
              chase: Math.max(3, Math.round(len / 1.5)),
            });
          }
        }

        /* ---- projecting blade signs ------------------------------- */
        if (street && clear > 3.2) {
          const blades = Math.min(3, Math.max(1, Math.round(len / 13)));
          for (let i = 0; i < blades; i++) {
            if (rng() > 0.62) continue;
            const s = len * ((i + 0.5) / blades) + (rng() - 0.5) * 1.6;
            if (s < 1 || s > len - 1) continue;
            const proj = Math.min(clear * 0.4, 1.4 + rng() * 1.5);
            if (proj < 0.9) continue;
            const bh = Math.min(w.y1 - w.y0 - 8, 4.0 + rng() * 5.5);
            if (bh < 2.4) continue;
            const y = w.y0 + 6.0 + rng() * 4;
            if (y + bh * 0.5 > w.y1 - 1) continue;
            this._blade(w.ox, w.oz, nx, nz, tx, tz, s, y, 1.0, bh, proj, district, rng);
          }
        }
      }

      /* ---- alley mouth glow --------------------------------------- */
      if (!street && groundWall && rng() > 0.55) {
        const col = pickHue(district, rng);
        const s = rng() * len;
        const p = P(s, 2.4 + rng() * 1.6, 0.12);
        this._quad({
          x: p.x, y: p.y, z: p.z, nx, nz, w: 3.0 + rng() * 2, h: 0.16,
          cell: 'tube', color: col, gain: 2.0, mode: rng() > 0.55 ? 1 : 4, rng,
        });
        this._emit(p.x + nx * 0.5, p.y, p.z + nz * 0.5, col, 12, 1, rng);
      }

      /* ---- vertical edge tubes ------------------------------------ */
      const spanTop = Math.min(w.y1 - 1.2, w.y0 + 6 + rng() * 24);
      for (const end of [0, 1]) {
        if (rng() > (street ? 0.55 : 0.28)) continue;
        const s = end ? len - 0.5 : 0.5;
        const y0 = w.y0 + (groundWall ? 3.4 : 0.8);
        const run = spanTop - y0;
        if (run < 3) continue;
        const p = P(s, y0 + run * 0.5, 0.13);
        this._quad({
          x: p.x, y: p.y, z: p.z, nx, nz, w: run, h: 0.22, roll: Math.PI / 2,
          cell: 'tube', color: pickHue(district, rng),
          gain: 2.4, mode: rng() > 0.92 ? 1 : 0, rng,
          chase: rng() > 0.72 ? Math.max(5, Math.round(run / 2.2)) : 0,
        });
      }

      /* ---- horizontal floor bands --------------------------------- */
      const tall = w.y1 - w.y0;
      if (street && tall > 14 && len > 6) {
        const bands = Math.min(4, Math.floor(tall / 18));
        for (let i = 0; i < bands; i++) {
          if (rng() > 0.55) continue;
          const y = w.y0 + 7 + (tall - 10) * ((i + 0.5) / bands) + rng() * 2.5;
          if (y > w.y1 - 2) continue;
          this._stripAt(w, P, len * 0.5, y, len * 0.97, 0.16, district, rng, 0, 1.5);
        }
      }

      /* ---- stacked sign ladder ------------------------------------ */
      if (street && len > 7 && tall > 14 && rng() > 0.72) {
        const s = 1.6 + rng() * (len - 3.2);
        const n = 4 + ((rng() * 7) | 0);
        let y = w.y0 + (groundWall ? 6 : 1.5) + rng() * 2.5;
        for (let i = 0; i < n && y < w.y1 - 3; i++) {
          const size = 1.4 + rng() * 0.8;
          const kanji = rng() > 0.4;
          const p = P(s, y + size * 0.5, 0);
          this._panelSign({
            x: p.x, y: p.y, z: p.z, nx, nz,
            w: kanji ? size : size * 2.1, h: size,
            proj: 0.5 + rng() * 0.45,
            cell: kanji ? this._pick(this.groups.kanji, rng) : this._pick(this.groups.word, rng),
            district, rng, glow: rng() > 0.55,
          });
          y += size + 0.3 + rng() * 0.5;
        }
      }

      /* ---- billboards --------------------------------------------- */
      if (street && tall > 16 && len > 11 && clear > 8) {
        const n = tall > 40 ? 2 : 1;
        for (let i = 0; i < n; i++) {
          if (rng() > 0.62) continue;
          const bw = Math.min(len * 0.8, 9 + rng() * 11);
          const bh = Math.min(tall * 0.4, bw * (0.46 + rng() * 0.4));
          if (bh < 3.5) continue;
          const lo = w.y0 + (groundWall ? 12 : 2.5) + bh * 0.5;
          const hi = w.y1 - 2.5 - bh * 0.5;
          if (hi <= lo) continue;
          const y = lo + (hi - lo) * ((i + 0.3 + rng() * 0.4) / n);
          const s = len * 0.5 + (rng() - 0.5) * Math.max(0, len - bw - 1.5);
          const p = P(s, y, 0);
          this._billboard(p.x, p.y, p.z, nx, nz, bw, bh, district, rng);
        }
      }
    }
  }

  /** One shopfront bay: fascia sign, plaque, doorway tubes, spill on the road. */
  _shopfront(w, P, district, rng, s, width, fasciaY, clear, street, kind) {
    const { nx, nz } = w;
    const service = kind === 'service' || kind === 'shutter';

    if (rng() > (street ? (service ? 0.5 : 0.08) : 0.5)) {
      const sw = Math.max(1.4, width * (0.8 + rng() * 0.18));
      const sh = sw * (0.24 + rng() * 0.11);
      const p = P(s, fasciaY + sh * 0.55 + 0.12, 0);
      this._panelSign({
        x: p.x, y: p.y, z: p.z, nx, nz, w: sw, h: sh,
        proj: 0.26 + rng() * 0.2,
        cell: this._pick(this.groups.word, rng),
        district, rng, glow: street, pool: street,
      });
    }

    if (rng() > 0.66) {
      const sz = 0.9 + rng() * 0.8;
      const p = P(s + (rng() - 0.5) * width * 0.5, fasciaY + 1.9 + rng() * 1.4, 0);
      this._panelSign({
        x: p.x, y: p.y, z: p.z, nx, nz, w: sz, h: sz,
        proj: 0.22 + rng() * 0.18,
        cell: this._pick(this.groups.kanji, rng),
        district, rng, glow: rng() > 0.5,
      });
    }

    if (rng() > (street ? 0.42 : 0.72)) {
      const col = pickHue(district, rng);
      const gap = Math.min(width * 0.45, 1.1);
      const doorY = w.y0 + 1.35;
      for (const sgn of [-1, 1]) {
        const p = P(s + sgn * gap, doorY, 0.12);
        this._quad({
          x: p.x, y: p.y, z: p.z, nx, nz, w: 2.2, h: 0.14, roll: Math.PI / 2,
          cell: 'tube', color: col, gain: 2.0, mode: 0, rng,
        });
      }
      if (rng() > 0.55) {
        const p = P(s, doorY + 1.5, 0.12);
        this._quad({
          x: p.x, y: p.y, z: p.z, nx, nz, w: 0.65, h: 0.65,
          cell: this._pick(this.groups.icon, rng),
          color: pickHue(district, rng), gain: 3.0,
          mode: rng() > 0.86 ? 1 : 0, rng,
        });
      }
      if (street) {
        const p = P(s, doorY - 0.1, 0.11);
        this._quad({
          x: p.x, y: p.y, z: p.z, nx, nz, w: 2.6, h: 2.6, cell: 'wash',
          color: col, gain: 1.1, mode: 0, rng,
        });
        const g = P(s, 0, Math.min(clear * 0.6, 2.2));
        this._pool(g.x, g.z, col, 3.2 + rng() * 1.8, 0.55);
        this._emit(P(s, doorY + 0.8, 0.5).x, doorY + 0.8, P(s, doorY + 0.8, 0.5).z, col, 16, 0, rng);
      }
    }
  }

  _stripAt(w, P, s, y, len, thick, district, rng, chase = 0, gainScale = 1) {
    const color = pickHue(district, rng);
    const mode = rng() > 0.94 ? 1 : 0;
    const p = P(s, y, 0.11);
    this._quad({
      x: p.x, y: p.y, z: p.z, nx: w.nx, nz: w.nz,
      w: len, h: thick, cell: rng() > 0.4 ? 'tube' : 'tubeSoft',
      color, gain: (2.5 + rng() * 1.0) * gainScale, mode, rng, chase,
    });
    if (len > 6) {
      const e = P(s, y, 0.5);
      this._emit(e.x, e.y, e.z, color, 14 + len * 0.6, mode, rng);
    }
  }

  /** Free run of clear space in front of a facade point, capped at 30m. */
  _clearance(buildings, self, x, z, nx, nz) {
    let best = 30;
    for (let i = 0; i < buildings.length; i++) {
      const o = buildings[i];
      if (o === self) continue;
      let t;
      if (nx !== 0) {
        if (Math.abs(z - o.z) > o.d * 0.5 + 0.3) continue;
        t = nx > 0 ? (o.x - o.w * 0.5) - x : x - (o.x + o.w * 0.5);
      } else {
        if (Math.abs(x - o.x) > o.w * 0.5 + 0.3) continue;
        t = nz > 0 ? (o.z - o.d * 0.5) - z : z - (o.z + o.d * 0.5);
      }
      if (t > 0.02 && t < best) best = t;
    }
    return best;
  }

  _placeFromBuildings(buildings, rng) {
    const NORMALS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    for (const b of buildings) {
      const district = districtAt(b.x, b.z);
      const top = this._baseY + b.h;

      for (const [nx, nz] of NORMALS) {
        const faceW = nx !== 0 ? b.d : b.w;
        if (faceW < 4) continue;
        // Point on the facade plane, and the in-plane tangent.
        const px = b.x + nx * (b.w * 0.5);
        const pz = b.z + nz * (b.d * 0.5);
        const tx = -nz;
        const tz = nx;

        const mid = this._clearance(buildings, b, px, pz, nx, nz);
        if (mid < 1.4) continue;

        const street = mid >= 11;
        const wide = street && faceW > 12;

        /* ---- ground-floor shopfront run ---------------------------- */
        const slotW = street ? 5.4 : 7.6;
        const slots = Math.max(1, Math.floor(faceW / slotW));
        const usable = faceW - 1.4;
        for (let s = 0; s < slots; s++) {
          const u = -usable * 0.5 + usable * ((s + 0.5) / slots);
          const sx = px + tx * u;
          const sz = pz + tz * u;
          const clear = this._clearance(buildings, b, sx, sz, nx, nz);
          if (clear < 1.3) continue;
          this._shopfrontBox(b, district, rng, sx, sz, nx, nz, tx, tz, clear, Math.min(slotW, usable / slots));
        }

        /* ---- canopy / awning strip --------------------------------- */
        if (street && rng() > 0.18) {
          const len = faceW * (0.72 + rng() * 0.2);
          const y = 3.02 + rng() * 0.5;
          const chase = rng() > 0.6 ? Math.max(4, Math.round(len * 0.7)) : 0;
          this._strip(px, pz, nx, nz, tx, tz, 0, y, len, 0.20, district, rng, chase);
          if (rng() > 0.55) {
            this._quad({
              x: px + nx * 0.10, y: y - 0.26, z: pz + nz * 0.10,
              nx, nz, w: len * 0.92, h: 0.30, cell: 'bulbs',
              color: pickHue(district, rng), gain: 2.4, mode: 0, rng,
              chase: Math.max(3, Math.round(len / 1.6)),
            });
          }
        }

        /* ---- horizontal floor bands up the tower -------------------- */
        if (street && b.h > 14) {
          const bands = Math.min(5, Math.floor(b.h / 16));
          for (let i = 0; i < bands; i++) {
            if (rng() > 0.62) continue;
            const y = this._baseY + 8 + (b.h - 12) * ((i + 0.5) / bands) + rng() * 3;
            if (y > top - 2) continue;
            this._strip(px, pz, nx, nz, tx, tz, 0, y, faceW * 0.96, 0.16, district, rng, 0, 1.6);
          }
        }

        /* ---- vertical corner tubes ---------------------------------- */
        const cornerTop = Math.min(top - 1.5, 6 + rng() * 26);
        for (const sgn of [-1, 1]) {
          if (rng() > (street ? 0.62 : 0.34)) continue;
          const u = sgn * (faceW * 0.5 - 0.45);
          const y0 = 3.2;
          const len = cornerTop - y0;
          if (len < 2.5) continue;
          this._quad({
            x: px + tx * u + nx * 0.12, y: y0 + len * 0.5, z: pz + tz * u + nz * 0.12,
            nx, nz, w: len, h: 0.22, roll: Math.PI / 2, cell: 'tube',
            color: pickHue(district, rng), gain: 2.3, mode: rng() > 0.9 ? 1 : 0, rng,
            chase: rng() > 0.7 ? Math.max(5, Math.round(len / 2)) : 0,
          });
        }

        /* ---- stacked sign column (Kowloon ladder) ------------------- */
        if (wide && rng() > 0.66) {
          const u = (rng() - 0.5) * (faceW - 4);
          const n = 5 + ((rng() * 7) | 0);
          let y = 6 + rng() * 3;
          for (let i = 0; i < n && y < top - 3; i++) {
            const sz2 = 1.5 + rng() * 0.7;
            const proj = 0.55 + rng() * 0.5;
            const kanji = rng() > 0.35;
            this._panelSign({
              x: px + tx * u, y: y + sz2 * 0.5, z: pz + tz * u,
              nx, nz, w: sz2 * (kanji ? 1 : 2.0), h: sz2, proj,
              cell: kanji ? this._pick(this.groups.kanji, rng) : this._pick(this.groups.word, rng),
              district, rng, glow: rng() > 0.5,
            });
            y += sz2 + 0.35 + rng() * 0.5;
          }
        }

        if (!street) continue;

        /* ---- projecting blade signs --------------------------------- */
        const blades = Math.min(3, Math.floor(faceW / 13));
        for (let i = 0; i < blades; i++) {
          if (rng() > 0.72) continue;
          const u = -faceW * 0.5 + faceW * ((i + 0.5) / Math.max(1, blades)) + (rng() - 0.5) * 2;
          const proj = Math.min(clampMax(mid * 0.42, 3.0), 1.5 + rng() * 1.4);
          if (proj < 0.9) continue;
          const h = 4.5 + rng() * 5.5;
          const w = 1.0 + rng() * 0.7;
          const y = 6.5 + rng() * 5;
          if (y + h * 0.5 > top - 1) continue;
          this._blade(px, pz, nx, nz, tx, tz, u, y, w, h, proj, district, rng);
        }

        /* ---- billboards --------------------------------------------- */
        if (b.h > 34 && faceW > 13 && mid > 15) {
          const n = b.h > 62 ? 2 : 1;
          for (let i = 0; i < n; i++) {
            if (rng() > 0.78) continue;
            const bw = Math.min(faceW * 0.82, 9 + rng() * 11);
            const bh = bw * (0.48 + rng() * 0.42);
            const y = 20 + (b.h - 26) * ((i + 0.35 + rng() * 0.3) / n);
            if (y + bh * 0.5 > top - 3) continue;
            const u = (rng() - 0.5) * Math.max(0, faceW - bw - 1.5);
            this._billboard(px + tx * u, y, pz + tz * u, nx, nz, bw, bh, district, rng);
          }
        }
      }
    }
  }

  _pick(arr, rng) { return arr[(rng() * arr.length) | 0]; }

  /* Fallback shopfront slot, used only when the city exposes no wall list. */
  _shopfrontBox(b, district, rng, sx, sz, nx, nz, tx, tz, clear, slotW) {
    const street = clear >= 11;
    const scale = street ? 1 : 0.72;

    if (rng() > (street ? 0.10 : 0.42)) {
      const w = Math.min(slotW * 0.92, (2.6 + rng() * 1.7) * scale);
      const h = w * (0.24 + rng() * 0.12);
      const y = 3.5 + rng() * 1.1;
      this._panelSign({
        x: sx, y, z: sz, nx, nz, w, h, proj: 0.28 + rng() * 0.22,
        cell: this._pick(this.groups.word, rng),
        district, rng, glow: street, pool: street,
      });
    }

    if (rng() > 0.60) {
      const s = (1.1 + rng() * 0.9) * scale;
      const y = 5.4 + rng() * 1.6;
      this._panelSign({
        x: sx + tx * (rng() - 0.5) * slotW * 0.4, y, z: sz + tz * (rng() - 0.5) * slotW * 0.4,
        nx, nz, w: s, h: s, proj: 0.24 + rng() * 0.2,
        cell: this._pick(this.groups.kanji, rng),
        district, rng, glow: rng() > 0.5,
      });
    }

    // Small perpendicular blade — the thing that makes a street read as layered.
    if (street && clear > 3.2 && rng() > 0.52) {
      const proj = Math.min(1.6, clear * 0.35);
      const h = 2.2 + rng() * 1.8;
      this._blade(sx, sz, nx, nz, tx, tz, 0, 4.6 + rng() * 1.6, 0.62 + rng() * 0.3, h, proj, district, rng, true);
    }

    // Doorway: two short vertical tubes and an icon over the threshold.
    if (rng() > 0.55) {
      const col = pickHue(district, rng);
      const gap = 0.85 + rng() * 0.5;
      for (const sgn of [-1, 1]) {
        this._quad({
          x: sx + tx * sgn * gap + nx * 0.10, y: 1.55, z: sz + tz * sgn * gap + nz * 0.10,
          nx, nz, w: 2.4, h: 0.15, roll: Math.PI / 2, cell: 'tube',
          color: col, gain: 2.0, mode: 0, rng,
        });
      }
      if (rng() > 0.6) {
        this._quad({
          x: sx + nx * 0.10, y: 2.95, z: sz + nz * 0.10,
          nx, nz, w: 0.7, h: 0.7, cell: this._pick(this.groups.icon, rng),
          color: pickHue(district, rng), gain: 2.8, mode: rng() > 0.85 ? 1 : 0, rng,
        });
      }
      if (street) {
        // Wall wash under the doorway: cheap fake bounce onto the facade.
        this._quad({
          x: sx + nx * 0.09, y: 1.3, z: sz + nz * 0.09,
          nx, nz, w: 2.8, h: 2.6, cell: 'wash',
          color: col, gain: 1.0, mode: 0, rng,
        });
        this._pool(sx + nx * 1.9, sz + nz * 1.9, col, 3.4 + rng() * 1.6, 0.42);
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Primitive emitters                                                */
  /* ---------------------------------------------------------------- */

  _quad({ x, y, z, nx, nz, w, h, roll = 0, cell, color, gain, mode = 0, rng, chase = 0, seed }) {
    const c = this.cells[cell];
    if (!c) return;
    this._v.set(nx, 0, nz).normalize();
    this._q.setFromUnitVectors(FWD, this._v);
    if (roll) {
      this._qr.setFromAxisAngle(FWD, roll);
      this._q.multiply(this._qr);
    }
    this._m4.compose(this._s.set(x, y, z), this._q, this._sc.set(w, h, 1));
    const q = this._quads;
    this._m4.toArray(q.m, q.m.length);
    q.uv.push(c.uv[0], c.uv[1], c.uv[2], c.uv[3]);
    q.tint.push(color.r, color.g, color.b);
    q.par.push(seed !== undefined ? seed : (rng ? rng() * 10 : 0), mode, gain, chase);
  }

  /** Sign quad + dark backing box, optionally a glow card and a ground pool. */
  _panelSign({ x, y, z, nx, nz, w, h, proj, cell, district, rng, glow = false, pool = false }) {
    const color = pickHue(district, rng);
    const r = rng();
    const mode = r > 0.93 ? 1 : r > 0.88 ? 2 : r > 0.85 ? 3 : 0;
    const gain = 2.6 + rng() * 1.5;

    // Housing sits proud of the wall; the lit face floats just in front of it.
    this._box(x + nx * proj * 0.5, y, z + nz * proj * 0.5, nx, nz, w + 0.18, h + 0.18, proj);
    this._quad({
      x: x + nx * (proj + 0.035), y, z: z + nz * (proj + 0.035),
      nx, nz, w, h, cell, color, gain, mode, rng,
    });

    if (glow) this._glow(x + nx * (proj + 0.5), y, z + nz * (proj + 0.5), color, Math.max(w, h) * 2.1, 0.42, mode, rng);
    if (pool) this._pool(x + nx * (proj + 1.6), z + nz * (proj + 1.6), color, Math.max(3, w * 1.5), 0.4);

    this._emit(x + nx * (proj + 0.3), y, z + nz * (proj + 0.3), color, 14 + w * 5, mode, rng);
  }

  /** Vertical blade projecting perpendicular to the facade, lit on both sides. */
  _blade(px, pz, nx, nz, tx, tz, u, y, w, h, proj, district, rng, small = false) {
    const color = pickHue(district, rng);
    const r = rng();
    const mode = r > 0.90 ? 1 : r > 0.84 ? 3 : 0;
    const gain = 2.8 + rng() * 1.6;
    const seed = rng() * 10;
    const cell = this._pick(this.groups.vword, rng);

    const cx = px + tx * u + nx * (proj * 0.5 + 0.1);
    const cz = pz + tz * u + nz * (proj * 0.5 + 0.1);

    // Housing: a slab whose long axis runs out from the wall.
    this._boxOriented(cx, y, cz, tx, tz, proj + 0.2, h + 0.2, 0.34);
    // Bracket back to the wall.
    this._boxOriented(px + tx * u + nx * 0.25, y + h * 0.42, pz + tz * u + nz * 0.25, tx, tz, 0.5, 0.14, 0.14);

    // Both faces share a seed so the two sides of one tube flicker together.
    for (const side of [1, -1]) {
      this._quad({
        x: cx + tx * side * 0.20, y, z: cz + tz * side * 0.20,
        nx: tx * side, nz: tz * side, w: proj * 0.86, h,
        cell, color, gain, mode, seed,
      });
    }
    // Tube running down the leading edge, away from the wall.
    this._quad({
      x: px + tx * u + nx * (proj + 0.12), y, z: pz + tz * u + nz * (proj + 0.12),
      nx, nz, w: h, h: 0.16, roll: Math.PI / 2, cell: 'tube',
      color, gain: gain * 0.8, mode, seed,
    });

    this._glow(cx, y, cz, color, Math.max(h * 0.9, proj * 2.4), 0.5, mode, rng);
    this._emit(cx, y - h * 0.3, cz, color, 26 + h * 3.2, mode, rng);
    if (!small) this._pool(cx + nx * 1.2, cz + nz * 1.2, color, 5.5, 0.5);
  }

  /** Horizontal light strip lying flat on the facade. */
  _strip(px, pz, nx, nz, tx, tz, u, y, len, thick, district, rng, chase = 0, gainScale = 1) {
    const color = pickHue(district, rng);
    const mode = rng() > 0.94 ? 1 : 0;
    this._quad({
      x: px + tx * u + nx * 0.10, y, z: pz + tz * u + nz * 0.10,
      nx, nz, w: len, h: thick, cell: rng() > 0.4 ? 'tube' : 'tubeSoft',
      color, gain: (2.4 + rng() * 1.0) * gainScale, mode, rng, chase,
    });
    if (len > 6) {
      this._emit(px + tx * u + nx * 0.4, y, pz + tz * u + nz * 0.4, color, 16 + len * 0.7, mode, rng);
    }
  }

  _pool(x, z, color, radius, gain) {
    const c = this.cells.pool;
    if (!c) return;
    this._q.setFromUnitVectors(FWD, UP);
    this._m4.compose(this._s.set(x, 0.245, z), this._q, this._sc.set(radius, radius, 1));
    const q = this._quads;
    this._m4.toArray(q.m, q.m.length);
    q.uv.push(c.uv[0], c.uv[1], c.uv[2], c.uv[3]);
    q.tint.push(color.r, color.g, color.b);
    q.par.push(0, 0, gain, 0);
  }

  _glow(x, y, z, color, size, gain, mode, rng) {
    const g = this._glows;
    this._m4.makeScale(size, size, 1);
    this._m4.setPosition(x, y, z);
    this._m4.toArray(g.m, g.m.length);
    g.tint.push(color.r, color.g, color.b);
    g.par.push(rng ? rng() * 10 : 0, mode, gain, 0);
  }

  _emit(x, y, z, color, power, mode, rng) {
    // Only fixtures low enough to actually wash the street earn a light slot.
    if (y > 22) return;
    this._emitters.push({
      x, y, z, r: color.r, g: color.g, b: color.b,
      power, mode, seed: rng ? rng() * 10 : 0,
    });
  }

  /** Wall-aligned housing box (w along the facade tangent, d along the normal). */
  _box(x, y, z, nx, nz, w, h, d) {
    this._v.set(nx, 0, nz).normalize();
    this._q.setFromUnitVectors(FWD, this._v);
    this._m4.compose(this._s.set(x, y, z), this._q, this._sc.set(w, h, Math.max(0.08, d)));
    this._boxes.add(this._m4);
  }

  /**
   * Housing box for a perpendicular fitting: local +Z is aimed along `dir`, so
   * `thick` runs across the blade and `len` runs out from the wall on local X.
   */
  _boxOriented(x, y, z, dx, dz, len, h, thick) {
    this._v.set(dx, 0, dz).normalize();
    this._q.setFromUnitVectors(FWD, this._v);
    this._m4.compose(this._s.set(x, y, z), this._q, this._sc.set(len, h, thick));
    this._boxes.add(this._m4);
  }

  _billboard(x, y, z, nx, nz, w, h, district, rng) {
    const panel = this.panels[(rng() * this.panels.length) | 0];
    if (!panel) return;
    const tint = pickHue(district, rng);
    // Screens are broadly neutral; the district hue only leans them.
    const col = new THREE.Color(
      THREE.MathUtils.lerp(1, tint.r, 0.35),
      THREE.MathUtils.lerp(1, tint.g, 0.35),
      THREE.MathUtils.lerp(1, tint.b, 0.35),
    );
    const proj = 0.5;
    this._box(x + nx * proj * 0.5, y, z + nz * proj * 0.5, nx, nz, w + 0.5, h + 0.5, proj);

    this._v.set(nx, 0, nz).normalize();
    this._q.setFromUnitVectors(FWD, this._v);
    this._m4.compose(
      this._s.set(x + nx * (proj + 0.04), y, z + nz * (proj + 0.04)),
      this._q,
      this._sc.set(w, h, 1),
    );
    const b = this._boards;
    this._m4.toArray(b.m, b.m.length);
    b.uv.push(panel[0], panel[1], panel[2], panel[3]);
    b.tint.push(col.r, col.g, col.b);
    b.par.push(rng() * 10, 0.6 + rng() * 0.8, 0.05 + rng() * 0.09, 2.2 + rng() * 1.6);

    this._glow(x + nx * (proj + 1.2), y, z + nz * (proj + 1.2), col, Math.max(w, h) * 1.5, 0.30, 0, rng);
    this._emit(x + nx * (proj + 0.8), y, z + nz * (proj + 0.8), col, 40 + w * 4, 0, rng);

    // Rim tubes framing the hoarding.
    const tx = -nz; const tz = nx;
    const rim = pickHue(district, rng);
    for (const sgn of [-1, 1]) {
      this._quad({
        x: x + nx * (proj + 0.1), y: y + sgn * (h * 0.5 + 0.22), z: z + nz * (proj + 0.1),
        nx, nz, w: w + 0.5, h: 0.20, cell: 'tube', color: rim, gain: 2.4, mode: 0, rng,
      });
      this._quad({
        x: x + tx * sgn * (w * 0.5 + 0.22) + nx * (proj + 0.1), y,
        z: z + tz * sgn * (w * 0.5 + 0.22) + nz * (proj + 0.1),
        nx, nz, w: h + 0.5, h: 0.20, roll: Math.PI / 2, cell: 'tube',
        color: rim, gain: 2.4, mode: 0, rng,
      });
    }
  }

  /** A handful of free-floating projections hanging over the widest streets. */
  _floatingHolos(buildings, rng, city) {
    if (!this.panels.length) return;
    const tall = buildings.filter((b) => b.h > 40);
    if (!tall.length) return;
    const isBlocked = typeof city?.isBlocked === 'function' ? city.isBlocked : null;
    for (let i = 0; i < 16; i++) {
      const b = tall[(rng() * tall.length) | 0];
      const dir = rng() > 0.5 ? 1 : -1;
      const axis = rng() > 0.5;
      const nx = axis ? dir : 0;
      const nz = axis ? 0 : dir;
      const off = (axis ? b.w : b.d) * 0.5 + 5 + rng() * 5;
      const x = b.x + nx * off;
      const z = b.z + nz * off;
      // Never hang a projection inside another lot's massing.
      if (isBlocked && isBlocked(x, z)) continue;
      const y = 14 + rng() * 24;
      const w = 7 + rng() * 9;
      const h = w * (0.7 + rng() * 0.7);
      const panel = this.panels[(rng() * this.panels.length) | 0];
      const district = districtAt(x, z);
      const tint = pickHue(district, rng);
      const col = new THREE.Color(
        THREE.MathUtils.lerp(1, tint.r, 0.6),
        THREE.MathUtils.lerp(1, tint.g, 0.6),
        THREE.MathUtils.lerp(1, tint.b, 0.6),
      );
      this._v.set(nx, 0, nz).normalize();
      this._q.setFromUnitVectors(FWD, this._v);
      this._m4.compose(this._s.set(x, y, z), this._q, this._sc.set(w, h, 1));
      const ho = this._holos;
      this._m4.toArray(ho.m, ho.m.length);
      ho.uv.push(panel[0], panel[1], panel[2], panel[3]);
      ho.tint.push(col.r, col.g, col.b);
      ho.par.push(rng() * 10, 1.1 + rng() * 0.9, 0.06 + rng() * 0.1, 1.1 + rng() * 0.8);
      this._glow(x, y, z, col, Math.max(w, h) * 1.2, 0.22, 0, rng);
    }
  }

  /**
   * Optional hook: the City system may publish explicit facade anchors. Use them
   * for extra ground-floor signage where they exist; everything structural stays
   * derived from the building boxes so this system works without them.
   */
  _placeFromAnchors(city, rng) {
    const anchors = city && city.facadeAnchors;
    if (!Array.isArray(anchors) || !anchors.length) return;
    let used = 0;
    for (const a of anchors) {
      if (used > 400) break;
      if (!a || !a.position || !a.normal) continue;
      const p = a.position; const n = a.normal;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
      if (!Number.isFinite(n.x) || !Number.isFinite(n.z)) continue;
      if (Math.abs(n.x) < 0.3 && Math.abs(n.z) < 0.3) continue;
      if (Number.isFinite(a.floor) && a.floor > 1) continue;
      const w = Math.min(Number.isFinite(a.width) ? a.width * 0.8 : 2.6, 4.2);
      if (!(w > 0.6)) continue;
      if (rng() > 0.55) continue;
      const nx = Math.abs(n.x) > Math.abs(n.z) ? Math.sign(n.x) : 0;
      const nz = nx === 0 ? Math.sign(n.z) : 0;
      const district = districtAt(p.x, p.z);
      this._panelSign({
        x: p.x, y: Math.max(3.2, p.y), z: p.z, nx, nz,
        w, h: w * (0.26 + rng() * 0.1), proj: 0.3,
        cell: this._pick(this.groups.word, rng),
        district, rng, glow: true, pool: true,
      });
      used++;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Mesh construction                                                 */
  /* ---------------------------------------------------------------- */

  _commit(ctx) {
    const fogDensity = ctx.scene.fog?.density ?? 0.0125;
    this._timeUniforms = [];
    this._fogUniforms = [];
    this._fogColorUniforms = [];

    /* --- additive sign quads ------------------------------------- */
    const quadCount = this._quads.m.length / 16;
    if (quadCount > 0) {
      const geo = new THREE.PlaneGeometry(1, 1);
      const mat = new THREE.ShaderMaterial({
        vertexShader: SIGN_VERT,
        fragmentShader: SIGN_FRAG,
        uniforms: {
          uAtlas: { value: this.atlas },
          uTime: { value: 0 },
          uFogDensity: { value: fogDensity },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
        toneMapped: false,
      });
      const mesh = new THREE.InstancedMesh(geo, mat, quadCount);
      mesh.instanceMatrix.array.set(this._quads.m);
      mesh.instanceMatrix.needsUpdate = true;
      geo.setAttribute('aUvRect', new THREE.InstancedBufferAttribute(new Float32Array(this._quads.uv), 4));
      geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(this._quads.tint), 3));
      geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(new Float32Array(this._quads.par), 4));
      mesh.frustumCulled = false;
      mesh.renderOrder = 6;
      mesh.name = 'NeonSigns';
      this._register(mesh, geo, mat);
      this._timeUniforms.push(mat.uniforms.uTime);
      this._fogUniforms.push(mat.uniforms.uFogDensity);
    }

    /* --- camera-facing glow cards --------------------------------- */
    const glowCount = this._glows.m.length / 16;
    if (glowCount > 0) {
      const geo = new THREE.PlaneGeometry(1, 1);
      const mat = new THREE.ShaderMaterial({
        vertexShader: GLOW_VERT,
        fragmentShader: GLOW_FRAG,
        uniforms: {
          uTime: { value: 0 },
          uFogDensity: { value: fogDensity },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
        toneMapped: false,
      });
      const mesh = new THREE.InstancedMesh(geo, mat, glowCount);
      mesh.instanceMatrix.array.set(this._glows.m);
      mesh.instanceMatrix.needsUpdate = true;
      geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(this._glows.tint), 3));
      geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(new Float32Array(this._glows.par), 4));
      mesh.frustumCulled = false;
      mesh.renderOrder = 8;
      mesh.name = 'NeonGlow';
      this._register(mesh, geo, mat);
      this._timeUniforms.push(mat.uniforms.uTime);
      this._fogUniforms.push(mat.uniforms.uFogDensity);
    }

    /* --- LED hoardings and holo projections ----------------------- */
    const mkBoards = (data, holo, name, order) => {
      const count = data.m.length / 16;
      if (!count) return;
      const geo = new THREE.PlaneGeometry(1, 1);
      const mat = new THREE.ShaderMaterial({
        vertexShader: BILLBOARD_VERT,
        fragmentShader: BILLBOARD_FRAG,
        uniforms: {
          uAtlas: { value: this.billboardAtlas },
          uTime: { value: 0 },
          uFogDensity: { value: fogDensity },
          uFogColor: { value: new THREE.Color(0x0a0d18) },
          uHolo: { value: holo ? 1 : 0 },
        },
        transparent: holo,
        blending: holo ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthWrite: !holo,
        side: THREE.DoubleSide,
        fog: false,
        toneMapped: false,
      });
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      mesh.instanceMatrix.array.set(data.m);
      mesh.instanceMatrix.needsUpdate = true;
      geo.setAttribute('aUvRect', new THREE.InstancedBufferAttribute(new Float32Array(data.uv), 4));
      geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(data.tint), 3));
      geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(new Float32Array(data.par), 4));
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      mesh.name = name;
      this._register(mesh, geo, mat);
      this._timeUniforms.push(mat.uniforms.uTime);
      this._fogUniforms.push(mat.uniforms.uFogDensity);
      this._fogColorUniforms.push(mat.uniforms.uFogColor);
    };
    mkBoards(this._boards, false, 'NeonBillboards', 0);
    mkBoards(this._holos, true, 'NeonHolos', 9);

    /* --- housings ------------------------------------------------- */
    if (this._boxes && this._boxes.count > 0) {
      const geo = this._boxes.build();
      const mat = new THREE.MeshStandardMaterial({
        color: 0x0e1016,
        roughness: 0.52,
        metalness: 0.72,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'NeonHousings';
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this._register(mesh, geo, mat);
    }

    this.stats = {
      signQuads: quadCount,
      glowCards: glowCount,
      billboards: this._boards.m.length / 16,
      holos: this._holos.m.length / 16,
      housings: this._boxes ? this._boxes.count : 0,
      emitters: this._emitters.length,
      lights: this._lights.length,
      drawCalls: this._meshes.length,
    };

    // Placement scratch is large; let it go now that the buffers are built.
    this._quads = null;
    this._glows = null;
    this._boards = null;
    this._holos = null;
    this._boxes = null;

    this.ctx.events.emit('neon:ready', {
      emitters: this._emitters,
      districtAt,
    });
  }

  _register(mesh, geo, mat) {
    this.group.add(mesh);
    this._meshes.push(mesh);
    this._geometries.push(geo);
    this._materials.push(mat);
  }

  /* ---------------------------------------------------------------- */
  /* Light pool                                                        */
  /* ---------------------------------------------------------------- */

  _buildLightPool(ctx) {
    for (let i = 0; i < LIGHT_POOL; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 26, 2);
      l.castShadow = false;
      l.visible = true;
      this.group.add(l);
      this._lights.push({ light: l, emitter: -1 });
    }
  }

  _selectLights(ctx) {
    const em = this._emitters;
    if (!em.length) return;
    const cam = ctx.camera.position;
    const scored = this._scratchDist;
    scored.length = 0;
    const maxSq = LIGHT_RANGE * LIGHT_RANGE;
    for (let i = 0; i < em.length; i++) {
      const e = em[i];
      const dx = e.x - cam.x, dy = e.y - cam.y, dz = e.z - cam.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > maxSq) continue;
      scored.push(i, d2);
    }
    // Partial selection: pull the LIGHT_POOL nearest without a full sort.
    const pairs = scored.length / 2;
    const want = new Set();
    const n = Math.min(LIGHT_POOL, pairs);
    const taken = new Uint8Array(pairs);
    for (let k = 0; k < n; k++) {
      let best = -1; let bestD = Infinity;
      for (let j = 0; j < pairs; j++) {
        if (taken[j]) continue;
        if (scored[j * 2 + 1] < bestD) { bestD = scored[j * 2 + 1]; best = j; }
      }
      if (best < 0) break;
      taken[best] = 1;
      want.add(scored[best * 2]);
    }

    // Stable slot<->emitter binding: only release slots that dropped out of the
    // set, so the distance fade always has time to reach zero before a swap.
    for (const s of this._lights) {
      if (s.emitter >= 0 && !want.has(s.emitter)) s.emitter = -1;
    }
    const held = new Set();
    for (const s of this._lights) if (s.emitter >= 0) held.add(s.emitter);
    for (const idx of want) {
      if (held.has(idx)) continue;
      const slot = this._lights.find((s) => s.emitter < 0);
      if (!slot) break;
      slot.emitter = idx;
      held.add(idx);
      const e = em[idx];
      slot.light.position.set(e.x, e.y, e.z);
      slot.light.color.setRGB(e.r, e.g, e.b);
      slot.light.distance = Math.max(14, Math.min(30, 8 + e.power * 0.35));
    }
  }

  update(dt, ctx) {
    const t = ctx.time.elapsed;
    if (this._timeUniforms) {
      for (const u of this._timeUniforms) u.value = t;
      const fog = ctx.scene.fog;
      const density = fog && fog.isFogExp2 ? fog.density : 0;
      for (const u of this._fogUniforms) u.value = density;
      if (fog && fog.color) {
        for (const u of this._fogColorUniforms) u.value.copy(fog.color);
      }
    }

    if (!this._emitters.length) return;

    this._lightAcc += dt;
    if (this._lightAcc > 0.22) {
      this._lightAcc = 0;
      this._selectLights(ctx);
    }

    const cam = ctx.camera.position;
    for (const s of this._lights) {
      if (s.emitter < 0) { s.light.intensity = 0; continue; }
      const e = this._emitters[s.emitter];
      const d = Math.sqrt(
        (e.x - cam.x) ** 2 + (e.y - cam.y) ** 2 + (e.z - cam.z) ** 2,
      );
      // Fade to zero before the swap radius so re-binding a slot never pops.
      const fade = 1 - THREE.MathUtils.smoothstep(d, LIGHT_RANGE * 0.68, LIGHT_RANGE);
      s.light.intensity = e.power * fade * jsFlicker(e.seed, t, e.mode);
    }
  }

  dispose() {
    this._offCity?.();
    for (const m of this._meshes) this.group.remove(m);
    for (const g of this._geometries) g.dispose();
    for (const m of this._materials) m.dispose();
    for (const s of this._lights) { s.light.dispose?.(); this.group.remove(s.light); }
    // The atlases live in the Assets cache; drop the entry as well as the GPU
    // resource so a re-init doesn't hand back a disposed texture.
    const cache = this.ctx?.sys?.assets?.textures;
    cache?.delete('neon-atlas');
    cache?.delete('neon-billboards');
    this.atlas?.dispose();
    this.billboardAtlas?.dispose();
    this.group.parent?.remove(this.group);
    this._meshes.length = 0;
    this._geometries.length = 0;
    this._materials.length = 0;
    this._lights.length = 0;
    this._emitters.length = 0;
  }
}

function clampMax(v, m) { return v < m ? v : m; }

/* ==================================================================== */
/* Billboard panel artwork                                              */
/* ==================================================================== */

function panelBackdrop(c, w, h, a, b) {
  const g = c.createLinearGradient(0, 0, w * 0.4, h);
  g.addColorStop(0, a);
  g.addColorStop(1, b);
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
}

function tickerBand(c, w, h, text, color) {
  // The bottom 13.5% of every panel is a ticker the shader scrolls. Text is
  // tiled across the full width so fract() wrapping is seamless.
  const bandH = h * 0.135;
  const y = h - bandH;
  c.fillStyle = 'rgba(0,0,0,0.9)';
  c.fillRect(0, y, w, bandH);
  c.fillStyle = color;
  c.font = `600 ${bandH * 0.56}px ${FONT_MONO}`;
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  const unit = c.measureText(text).width;
  for (let x = 0; x < w + unit; x += unit) c.fillText(text, x, y + bandH * 0.54);
  c.fillStyle = 'rgba(255,255,255,0.22)';
  c.fillRect(0, y - 2, w, 2);
}

function kanaColumn(c, x, y, size, n, rng, color) {
  c.strokeStyle = color;
  c.lineWidth = size * 0.10;
  c.lineJoin = 'round';
  c.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    const key = (rng() > 0.5 ? KANJI_KEYS : KANA_KEYS);
    const g = GLYPHS[key[(rng() * key.length) | 0]];
    c.save();
    c.translate(x, y + i * size * 1.16);
    for (const poly of g) {
      c.beginPath();
      c.moveTo(poly[0][0] * size, poly[0][1] * size);
      for (let k = 1; k < poly.length; k++) c.lineTo(poly[k][0] * size, poly[k][1] * size);
      c.stroke();
    }
    c.restore();
  }
}

function drawPanelCorpo(c, w, h, rng) {
  panelBackdrop(c, w, h, '#04121c', '#000308');
  // Concentric diamond mark.
  c.save();
  c.translate(w * 0.30, h * 0.40);
  c.strokeStyle = '#5fe9ff';
  c.lineJoin = 'miter';
  for (let i = 4; i >= 1; i--) {
    const r = w * 0.055 * i;
    c.lineWidth = w * 0.010;
    c.globalAlpha = 0.35 + i * 0.16;
    c.beginPath();
    c.moveTo(0, -r); c.lineTo(r, 0); c.lineTo(0, r); c.lineTo(-r, 0); c.closePath();
    c.stroke();
  }
  c.globalAlpha = 1;
  c.fillStyle = '#eaffff';
  c.beginPath();
  c.moveTo(0, -w * 0.028); c.lineTo(w * 0.028, 0); c.lineTo(0, w * 0.028); c.lineTo(-w * 0.028, 0);
  c.closePath(); c.fill();
  c.restore();

  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.fillStyle = '#d9f6ff';
  c.font = `600 ${h * 0.14}px ${FONT_SANS}`;
  c.fillText('KENZAI', w * 0.10, h * 0.72);
  c.fillStyle = '#2ad8ff';
  c.font = `500 ${h * 0.052}px ${FONT_MONO}`;
  c.fillText('BIOMECHANICAL SYSTEMS  //  TOKYO-3', w * 0.105, h * 0.79);

  kanaColumn(c, w * 0.80, h * 0.10, h * 0.10, 6, rng, '#ff2a86');
  tickerBand(c, w, h, '   KENZAI HOLDINGS +4.2%   SECTOR 7 CURFEW 23:00   ', '#7ff0ff');
}

function drawPanelDrink(c, w, h, rng) {
  panelBackdrop(c, w, h, '#1a0320', '#05000a');
  // Bottle silhouette with a hot rim light.
  c.save();
  c.translate(w * 0.24, h * 0.14);
  const bw = w * 0.13;
  c.beginPath();
  c.moveTo(bw * 0.35, 0);
  c.lineTo(bw * 0.65, 0);
  c.lineTo(bw * 0.65, h * 0.16);
  c.quadraticCurveTo(bw, h * 0.24, bw, h * 0.34);
  c.lineTo(bw, h * 0.62);
  c.quadraticCurveTo(bw, h * 0.66, bw * 0.85, h * 0.66);
  c.lineTo(bw * 0.15, h * 0.66);
  c.quadraticCurveTo(0, h * 0.66, 0, h * 0.62);
  c.lineTo(0, h * 0.34);
  c.quadraticCurveTo(0, h * 0.24, bw * 0.35, h * 0.16);
  c.closePath();
  const bg = c.createLinearGradient(0, 0, bw, 0);
  bg.addColorStop(0, '#ff2a86');
  bg.addColorStop(0.45, '#3a0620');
  bg.addColorStop(1, '#ffd24a');
  c.fillStyle = bg;
  c.fill();
  c.strokeStyle = '#ffe9f6';
  c.lineWidth = w * 0.005;
  c.stroke();
  c.restore();

  c.textAlign = 'left';
  c.fillStyle = '#ffffff';
  c.font = `600 ${h * 0.13}px ${FONT_HEAVY}`;
  c.fillText('SYNTH-COLA', w * 0.42, h * 0.34);
  c.fillStyle = '#ff54a8';
  c.font = `600 ${h * 0.085}px ${FONT_SANS}`;
  c.fillText('TASTE THE FUTURE', w * 0.42, h * 0.46);
  c.fillStyle = '#ffd24a';
  c.font = `700 ${h * 0.20}px ${FONT_HEAVY}`;
  c.fillText('¥ 480', w * 0.42, h * 0.70);
  kanaColumn(c, w * 0.86, h * 0.08, h * 0.095, 6, rng, '#22e0ff');
  tickerBand(c, w, h, '   NEW FORMULA   NOW WITH REAL SUGAR ANALOGUE   ', '#ffb0d8');
}

function drawPanelFace(c, w, h, rng) {
  panelBackdrop(c, w, h, '#12001a', '#000000');
  // Stylised face: arcs and blocks, not a portrait — reads at 60 metres.
  c.save();
  c.translate(w * 0.36, h * 0.48);
  const R = h * 0.34;
  c.strokeStyle = '#ff2a86';
  c.lineWidth = w * 0.012;
  c.beginPath(); c.ellipse(0, 0, R * 0.74, R, 0, 0, Math.PI * 2); c.stroke();
  c.strokeStyle = '#ffffff';
  c.lineWidth = w * 0.008;
  c.beginPath(); c.ellipse(-R * 0.30, -R * 0.16, R * 0.20, R * 0.10, 0, 0, Math.PI * 2); c.stroke();
  c.beginPath(); c.ellipse(R * 0.30, -R * 0.16, R * 0.20, R * 0.10, 0, 0, Math.PI * 2); c.stroke();
  c.fillStyle = '#22e0ff';
  c.beginPath(); c.arc(-R * 0.30, -R * 0.16, R * 0.075, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.arc(R * 0.30, -R * 0.16, R * 0.075, 0, Math.PI * 2); c.fill();
  c.strokeStyle = '#ff2a86';
  c.lineWidth = w * 0.016;
  c.beginPath(); c.arc(0, R * 0.16, R * 0.34, 0.25, Math.PI - 0.25); c.stroke();
  // Interface bars across one cheek.
  c.fillStyle = 'rgba(34,224,255,0.75)';
  for (let i = 0; i < 5; i++) c.fillRect(R * 0.44, -R * 0.5 + i * R * 0.14, R * (0.12 + rng() * 0.3), R * 0.06);
  c.restore();

  c.textAlign = 'right';
  c.fillStyle = '#ffffff';
  c.font = `600 ${h * 0.12}px ${FONT_SANS}`;
  c.fillText('OFF-WORLD', w * 0.94, h * 0.40);
  c.fillStyle = '#ff2a86';
  c.font = `600 ${h * 0.062}px ${FONT_MONO}`;
  c.fillText('A NEW LIFE AWAITS YOU', w * 0.94, h * 0.50);
  c.fillText('IN THE OFF-WORLD COLONIES', w * 0.94, h * 0.57);
  kanaColumn(c, w * 0.05, h * 0.10, h * 0.10, 6, rng, '#8a2bff');
  tickerBand(c, w, h, '   EMIGRATE NOW   CHANCE TO BEGIN AGAIN   ', '#ff7fc0');
}

function drawPanelData(c, w, h, rng) {
  panelBackdrop(c, w, h, '#001410', '#000403');
  c.strokeStyle = 'rgba(141,255,42,0.16)';
  c.lineWidth = 1.5;
  for (let x = 0; x < w; x += w / 24) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
  for (let y = 0; y < h; y += h / 14) { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }

  // Waveform.
  c.strokeStyle = '#8dff2a';
  c.lineWidth = w * 0.006;
  c.beginPath();
  for (let i = 0; i <= 90; i++) {
    const x = (i / 90) * w * 0.88 + w * 0.06;
    const y = h * 0.42 + Math.sin(i * 0.42) * h * 0.10 * (0.4 + rng() * 0.8);
    if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
  }
  c.stroke();

  c.textAlign = 'left';
  c.fillStyle = '#d8ffd0';
  c.font = `600 ${h * 0.105}px ${FONT_MONO}`;
  c.fillText('NET//SEC  ADVISORY', w * 0.06, h * 0.20);
  c.font = `500 ${h * 0.048}px ${FONT_MONO}`;
  c.fillStyle = '#8dff2a';
  const lines = [
    'ICE INTEGRITY .......... 98.2%',
    'BLACKWALL DRIFT ........ NOMINAL',
    'SECTOR 7 CURFEW ........ 23:00',
    'UNREGISTERED IMPLANTS .. 14,882',
    'AIR QUALITY ............ HAZARD',
  ];
  for (let i = 0; i < lines.length; i++) c.fillText(lines[i], w * 0.06, h * 0.56 + i * h * 0.052);
  c.textAlign = 'right';
  c.fillStyle = '#ff2f52';
  c.font = `700 ${h * 0.22}px ${FONT_HEAVY}`;
  c.fillText('88', w * 0.94, h * 0.60);
  tickerBand(c, w, h, '   TRAFFIC CONTROL ONLINE   DO NOT EXIT VEHICLE   ', '#8dff2a');
}
