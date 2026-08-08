import * as THREE from 'three';
import { System } from './Engine.js';

/**
 * Everything in this game is generated at runtime — there are no binary art
 * assets. Assets owns the caches so a texture/material is only ever built once,
 * and applies consistent sampling settings (aniso, colorspace, wrap).
 */
export class Assets extends System {
  static id = 'assets';
  order = 6;

  constructor() {
    super();
    /** @type {Map<string, THREE.Texture>} */
    this.textures = new Map();
    /** @type {Map<string, THREE.Material>} */
    this.materials = new Map();
    /** @type {Map<string, THREE.BufferGeometry>} */
    this.geometries = new Map();
    this.maxAnisotropy = 1;
  }

  async init(ctx) {
    this.ctx = ctx;
    this.maxAnisotropy = ctx.renderer.capabilities.getMaxAnisotropy();
    this.pmrem = new THREE.PMREMGenerator(ctx.renderer);
    this.pmrem.compileEquirectangularShader();
  }

  /**
   * @param {string} key cache key
   * @param {(ctx:CanvasRenderingContext2D, size:number) => void} draw
   */
  canvasTexture(key, size, draw, { srgb = true, repeat = 1, wrap = THREE.RepeatWrapping } = {}) {
    const cached = this.textures.get(key);
    if (cached) return cached;

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const c2d = canvas.getContext('2d');
    draw(c2d, size);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = wrap;
    tex.repeat.set(repeat, repeat);
    tex.anisotropy = this.maxAnisotropy;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.textures.set(key, tex);
    return tex;
  }

  /** Data texture from a callback returning [r,g,b,a] 0-255 per texel. */
  dataTexture(key, size, fill, { srgb = false } = {}) {
    const cached = this.textures.get(key);
    if (cached) return cached;
    const data = new Uint8Array(size * size * 4);
    const out = [0, 0, 0, 255];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        fill(x, y, out, size);
        const i = (y * size + x) * 4;
        data[i] = out[0]; data[i + 1] = out[1]; data[i + 2] = out[2]; data[i + 3] = out[3];
      }
    }
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = this.maxAnisotropy;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.needsUpdate = true;
    this.textures.set(key, tex);
    return tex;
  }

  material(key, factory) {
    let m = this.materials.get(key);
    if (!m) { m = factory(); this.materials.set(key, m); }
    return m;
  }

  geometry(key, factory) {
    let g = this.geometries.get(key);
    if (!g) { g = factory(); this.geometries.set(key, g); }
    return g;
  }

  dispose() {
    for (const t of this.textures.values()) t.dispose();
    for (const m of this.materials.values()) m.dispose();
    for (const g of this.geometries.values()) g.dispose();
    this.textures.clear(); this.materials.clear(); this.geometries.clear();
    this.pmrem?.dispose();
  }
}

/* ------------------------------------------------------------------ */
/* Deterministic noise helpers — shared by every procedural generator.  */
/* ------------------------------------------------------------------ */

/** Mulberry32: fast, seedable, good enough for content generation. */
export function makeRng(seed = 1337) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const _p = new Uint8Array(512);
(function seedPerm() {
  const rng = makeRng(9001);
  const perm = new Uint8Array(256);
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  for (let i = 0; i < 512; i++) _p[i] = perm[i & 255];
})();

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;
function grad2(hash, x, y) {
  switch (hash & 3) {
    case 0: return x + y;
    case 1: return -x + y;
    case 2: return x - y;
    default: return -x - y;
  }
}

/** Classic 2D Perlin, output roughly in [-1, 1]. */
export function perlin2(x, y) {
  const xi = Math.floor(x) & 255;
  const yi = Math.floor(y) & 255;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const u = fade(xf);
  const v = fade(yf);
  const aa = _p[_p[xi] + yi];
  const ab = _p[_p[xi] + yi + 1];
  const ba = _p[_p[xi + 1] + yi];
  const bb = _p[_p[xi + 1] + yi + 1];
  return lerp(
    lerp(grad2(aa, xf, yf), grad2(ba, xf - 1, yf), u),
    lerp(grad2(ab, xf, yf - 1), grad2(bb, xf - 1, yf - 1), u),
    v,
  );
}

/** Fractal Brownian motion over perlin2. Returns roughly [-1, 1]. */
export function fbm2(x, y, octaves = 5, lacunarity = 2.0, gain = 0.5) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * perlin2(x * freq, y * freq);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

/** Worley / cellular noise; returns distance to nearest feature point. */
export function worley2(x, y, cells = 1) {
  const xi = Math.floor(x), yi = Math.floor(y);
  let best = Infinity;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = xi + dx, cy = yi + dy;
      const h = (Math.imul(cx, 374761393) ^ Math.imul(cy, 668265263) ^ Math.imul(cells, 2246822519)) >>> 0;
      const rx = cx + ((h & 0xffff) / 65535);
      const ry = cy + (((h >>> 16) & 0xffff) / 65535);
      const d = (x - rx) ** 2 + (y - ry) ** 2;
      if (d < best) best = d;
    }
  }
  return Math.sqrt(best);
}
