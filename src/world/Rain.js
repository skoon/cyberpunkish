import * as THREE from 'three';
import { Effect, BlendFunction } from 'postprocessing';
import { System } from '../engine/Engine.js';
import { makeRng, fbm2 } from '../engine/Assets.js';
import { GROUP, groups } from '../engine/Physics.js';

/* ------------------------------------------------------------------ */
/* Budgets                                                             */
/* ------------------------------------------------------------------ */

// Everything is allocated at the ultra count once and then drawn with a
// reduced instanceCount, so switching quality never reallocates a buffer.
const QUALITY_SCALE = { low: 0.28, medium: 0.58, high: 1.0, ultra: 1.4 };
const MAX_SCALE = QUALITY_SCALE.ultra;

const COUNT = {
  rainNear: 6000,
  rainFar: 4200,
  impacts: 200,
  mist: 72,
  haze: 96,
  shafts: 44,
  steam: 300,
};

const RAIN_NEAR_VOLUME = new THREE.Vector3(26, 20, 26);
const RAIN_FAR_VOLUME = new THREE.Vector3(110, 46, 110);
const IMPACT_RANGE = 20;

const DOWN = new THREE.Vector3(0, -1, 0);
const RAY_MASK = groups(GROUP.PROJECTILE, GROUP.STATIC | GROUP.PROP);

/* ------------------------------------------------------------------ */
/* Shared GLSL                                                         */
/* ------------------------------------------------------------------ */

// Matches THREE.FogExp2 so particle systems dissolve into the same haze the
// opaque geometry does. Raw ShaderMaterials do not get three's fog chunks.
const fogChunk = /* glsl */ `
uniform vec3 uFogColor;
uniform float uFogDensity;
float fogVisibility(float dist) {
  float f = dist * uFogDensity;
  return exp(-f * f);
}
`;

const hashChunk = /* glsl */ `
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  return fract(p * (p + p));
}
`;

/* ------------------------------------------------------------------ */
/* Rain                                                                */
/* ------------------------------------------------------------------ */

// One velocity-aligned billboard per drop, positioned entirely on the GPU. The
// whole volume is wrapped around the camera with a modulo so the player always
// stands in the densest part of the storm no matter where they walk.
const rainVert = /* glsl */ `
attribute vec3 aSeed;   // normalised position inside the volume
attribute vec3 aRand;   // x speed, y length, z hue

uniform vec3 uCam;
uniform vec3 uVol;
uniform vec2 uWind;
uniform float uTime;
uniform float uFall;
uniform float uLen;
uniform float uWid;
uniform float uOpacity;
uniform vec3 uBase;
uniform vec3 uTintA;
uniform vec3 uTintB;
uniform float uNeon;

varying vec2 vUv;
varying vec3 vCol;
varying float vA;

${fogChunk}

void main() {
  vec3 p = aSeed * uVol;
  float sp = aRand.x;
  p.y -= uTime * uFall * sp;
  p.xz += uWind * uTime * sp;

  // Anchor the volume on the camera, sitting a little low so most of the
  // depth budget is spent on drops the player can actually see falling.
  vec3 origin = uCam - uVol * vec3(0.5, 0.42, 0.5);
  vec3 w = mod(p - origin, uVol) + origin;

  vec3 vel = normalize(vec3(uWind.x, -uFall, uWind.y));
  vec3 toCam = uCam - w;
  float dist = length(toCam);
  vec3 vdir = toCam / max(dist, 1e-4);
  vec3 side = cross(vel, vdir);
  float sl = length(side);
  side = sl > 1e-4 ? side / sl : vec3(1.0, 0.0, 0.0);

  float len = uLen * aRand.y;
  // Widen with distance so far streaks never thin below a pixel and shimmer.
  float wid = uWid * (1.0 + dist * 0.02);
  vec3 wp = w + vel * (position.y * len) + side * (position.x * wid);

  vUv = uv;

  vec3 d = abs(w - uCam) / (uVol * 0.5);
  float edge = 1.0 - max(max(d.x, d.z), d.y * 0.85);
  float a = smoothstep(0.0, 0.32, edge);
  a *= smoothstep(0.45, 1.8, dist);
  a *= fogVisibility(dist);
  vA = uOpacity * a;

  // Fake the neon pickup: drops low in the canyon take a sign colour, drops
  // high up keep the cold sky tone. Cheaper and steadier than real lighting.
  float hue = fract(aRand.z);
  vec3 tint = mix(uTintA, uTintB, hue);
  float low = smoothstep(18.0, 0.5, w.y);
  vCol = mix(uBase, tint, clamp(low * uNeon + 0.12, 0.0, 1.0));

  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const rainFrag = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying vec3 vCol;
varying float vA;

void main() {
  float ax = 1.0 - abs(vUv.x * 2.0 - 1.0);
  float a = smoothstep(0.0, 0.8, ax);
  a *= smoothstep(0.0, 0.30, vUv.y) * smoothstep(1.0, 0.70, vUv.y);
  a *= vA;
  if (a < 0.002) discard;
  gl_FragColor = vec4(vCol, a);
}
`;

/* ------------------------------------------------------------------ */
/* Impacts — ripple rings and splash crowns share one instance buffer  */
/* ------------------------------------------------------------------ */

const rippleVert = /* glsl */ `
attribute vec4 aHit;   // xyz world point, w birth time
attribute vec3 aHitB;  // x life, y radius, z seed

uniform float uTime;
uniform float uOpacity;
uniform vec3 uCam;

varying vec2 vUv;
varying float vAge;
varying float vA;

${fogChunk}

void main() {
  float age = clamp((uTime - aHit.w) / max(aHitB.x, 0.001), 0.0, 1.0);
  float r = aHitB.y * (0.16 + 0.84 * sqrt(age));
  vec3 wp = aHit.xyz + vec3(position.x, 0.0, -position.y) * (r * 2.0);

  float dist = length(uCam - aHit.xyz);
  float fade = (1.0 - age) * (1.0 - age);
  fade *= smoothstep(26.0, 8.0, dist);
  fade *= fogVisibility(dist);
  fade *= step(-500.0, aHit.w);

  vUv = uv;
  vAge = age;
  vA = uOpacity * fade;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const rippleFrag = /* glsl */ `
precision highp float;
uniform vec3 uColor;
varying vec2 vUv;
varying float vAge;
varying float vA;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float d = length(p);
  if (d > 1.0) discard;
  float ring = smoothstep(1.0, 0.76, d) * smoothstep(0.40, 0.74, d);
  float inner = smoothstep(0.60, 0.42, d) * smoothstep(0.12, 0.38, d) * 0.45;
  float core = smoothstep(0.28, 0.0, d) * (1.0 - smoothstep(0.0, 0.20, vAge));
  float a = (ring + inner * (1.0 - vAge) + core * 0.8) * vA;
  if (a < 0.002) discard;
  gl_FragColor = vec4(uColor, a);
}
`;

const splashVert = /* glsl */ `
attribute vec4 aHit;
attribute vec3 aHitB;

uniform float uTime;
uniform float uOpacity;
uniform vec3 uCam;

varying vec2 vUv;
varying float vAge;
varying float vA;
varying float vSeed;

${fogChunk}

void main() {
  float age = clamp((uTime - aHit.w) / max(aHitB.x * 0.42, 0.001), 0.0, 1.0);
  float s = aHitB.y * 0.85;

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 centre = aHit.xyz + vec3(0.0, s * 0.42, 0.0);
  vec3 wp = centre + camRight * position.x * s * 2.2 + camUp * position.y * s * 2.2;

  float dist = length(uCam - aHit.xyz);
  float fade = smoothstep(14.0, 3.0, dist) * fogVisibility(dist);
  fade *= step(-500.0, aHit.w);
  fade *= 1.0 - age;

  vUv = uv;
  vAge = age;
  vSeed = aHitB.z;
  vA = uOpacity * fade;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const splashFrag = /* glsl */ `
precision highp float;
uniform vec3 uColor;
varying vec2 vUv;
varying float vAge;
varying float vA;
varying float vSeed;

${hashChunk}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  p.y = p.y * 0.9 + 0.25;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float sect = floor((ang + 3.14159265) / 6.28318530 * 7.0);
  float h = hash11(sect * 3.77 + vSeed * 13.1);
  float reach = 0.32 + h * 0.62;
  // Each droplet flies out then arcs back down as the crown collapses.
  float travel = reach * (vAge * (1.6 - vAge * 0.7));
  float a = smoothstep(0.17, 0.0, abs(r - travel));
  a *= smoothstep(-0.06, 0.22, p.y);
  a *= smoothstep(0.0, 0.18, r);
  a *= vA;
  if (a < 0.002) discard;
  gl_FragColor = vec4(uColor, a);
}
`;

/* ------------------------------------------------------------------ */
/* Soft billboard volumetrics — mist, haze pockets, steam              */
/* ------------------------------------------------------------------ */

const puffVert = /* glsl */ `
attribute vec4 aPuff;   // xyz anchor, w phase
attribute vec4 aPuffB;  // x rise, y life, z size, w seed
attribute vec3 aColor;

uniform float uTime;
uniform vec3 uCam;
uniform vec2 uWind;
uniform float uOpacity;
uniform vec3 uVol;        // wrap volume; zero disables camera locking
uniform float uWrap;
uniform float uGrow;
uniform float uHeightFade; // metres over which alpha dies off vertically
uniform float uTurb;

varying vec2 vUv;
varying vec3 vCol;
varying float vA;
varying float vWorldY;

${fogChunk}

void main() {
  float life = max(aPuffB.y, 0.001);
  float age = fract(uTime / life + aPuff.w);
  float t = age * life;

  vec3 p = aPuff.xyz;
  p.y += t * aPuffB.x;
  p.xz += uWind * t * (0.35 + age * 0.85);
  p.x += sin(uTime * 0.37 + aPuffB.w * 31.0 + t * 0.9) * uTurb * (0.25 + age);
  p.z += cos(uTime * 0.31 + aPuffB.w * 17.0 + t * 0.7) * uTurb * (0.25 + age);

  // Camera-locked layers wrap in XZ only, so ground mist stays on the ground
  // instead of following the player up onto a roof.
  if (uWrap > 0.5) {
    vec2 origin = uCam.xz - uVol.xz * 0.5;
    p.xz = mod(p.xz - origin, uVol.xz) + origin;
  }

  float size = aPuffB.z * (1.0 + age * uGrow);

  vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float rot = aPuffB.w * 6.283 + age * (aPuffB.w - 0.5) * 1.4;
  float cr = cos(rot), sr = sin(rot);
  vec2 lp = vec2(position.x * cr - position.y * sr, position.x * sr + position.y * cr);
  vec3 wp = p + camRight * lp.x * size + camUp * lp.y * size;

  float dist = length(uCam - p);
  float a = smoothstep(0.0, 0.16, age) * smoothstep(1.0, 0.55, age);
  a *= fogVisibility(dist);
  // Kill cards the camera is standing inside, or the screen turns to soup.
  a *= smoothstep(0.0, size * 1.15, dist - size * 0.25);

  vUv = uv;
  vCol = aColor;
  vWorldY = wp.y;
  vA = uOpacity * a;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const puffFrag = /* glsl */ `
precision highp float;
uniform sampler2D uMap;
uniform float uHeightFade;
uniform float uHeightBase;
varying vec2 vUv;
varying vec3 vCol;
varying float vA;
varying float vWorldY;

void main() {
  float m = texture2D(uMap, vUv).a;
  float h = uHeightFade > 0.0
    ? smoothstep(uHeightBase + uHeightFade, uHeightBase - uHeightFade * 0.4, vWorldY)
    : 1.0;
  float a = m * vA * h;
  if (a < 0.0015) discard;
  gl_FragColor = vec4(vCol, a);
}
`;

/* ------------------------------------------------------------------ */
/* Light shafts — cylindrical billboards around a beam axis            */
/* ------------------------------------------------------------------ */

const shaftVert = /* glsl */ `
attribute vec4 aShaft;   // xyz source, w length
attribute vec4 aShaftB;  // x top width, y bottom width, z seed, w intensity
attribute vec3 aAxis;
attribute vec3 aColor;

uniform float uTime;
uniform vec3 uCam;
uniform float uOpacity;

varying vec2 vUv;
varying float vD;
varying vec3 vCol;
varying float vA;

${fogChunk}

void main() {
  float d = 1.0 - uv.y;               // 0 at the source, 1 at the far end
  vec3 axis = normalize(aAxis);
  vec3 mid = aShaft.xyz + axis * aShaft.w * 0.5;
  vec3 toCam = normalize(uCam - mid);
  vec3 right = cross(axis, toCam);
  float rl = length(right);
  right = rl > 1e-4 ? right / rl : vec3(1.0, 0.0, 0.0);

  float wid = mix(aShaftB.x, aShaftB.y, d);
  vec3 wp = aShaft.xyz + axis * (d * aShaft.w) + right * ((uv.x - 0.5) * wid);

  float dist = length(uCam - mid);
  float flicker = 0.78 + 0.22 * sin(uTime * (1.1 + aShaftB.z * 2.3) + aShaftB.z * 40.0)
                       * sin(uTime * 0.41 + aShaftB.z * 11.0);

  vUv = uv;
  vD = d;
  vCol = aColor;
  vA = uOpacity * aShaftB.w * flicker * fogVisibility(dist) * smoothstep(1.5, 8.0, dist);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const shaftFrag = /* glsl */ `
precision highp float;
varying vec2 vUv;
varying float vD;
varying vec3 vCol;
varying float vA;

void main() {
  float x = abs(vUv.x - 0.5) * 2.0;
  float a = pow(max(1.0 - x, 0.0), 2.2);
  a *= smoothstep(1.0, 0.45, vD);
  a *= smoothstep(0.0, 0.10, vD);
  a *= vA;
  if (a < 0.002) discard;
  gl_FragColor = vec4(vCol, a);
}
`;

/* ------------------------------------------------------------------ */
/* Wet lens post effect                                                */
/* ------------------------------------------------------------------ */

const lensFrag = /* glsl */ `
uniform float uTime;
uniform float uAmount;
uniform float uRefract;

float wxHash12(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Returns (gradient.xy, mask). Every grid cell owns one droplet with its own
// birth/decay cycle, so drops bead up, sag, and evaporate independently.
vec3 wxDropLayer(vec2 uv, float scale, float seed, float sag) {
  vec2 p = uv * vec2(aspect, 1.0) * scale;
  vec2 cell = floor(p);
  vec2 f = fract(p);
  float h1 = wxHash12(cell + seed);
  float h2 = wxHash12(cell + seed + 11.7);
  float h3 = wxHash12(cell + seed + 23.1);

  float period = 4.5 + h1 * 9.0;
  float ph = fract(uTime / period + h2);
  float life = smoothstep(0.0, 0.08, ph) * smoothstep(1.0, 0.62, ph);
  float rad = (0.09 + 0.10 * h3) * life;
  if (rad < 0.002) return vec3(0.0);

  vec2 c = vec2(0.30 + 0.40 * h2, 0.40 + 0.30 * h3);
  c.y -= ph * sag * (0.06 + h3 * 0.10);
  vec2 dv = f - c;
  float d = length(dv);
  float m = smoothstep(rad, rad * 0.5, d);
  return vec3(dv / rad * m, m);
}

vec3 wxDrops(vec2 uv, out float mask) {
  vec3 a = wxDropLayer(uv, 6.0, 0.0, 1.0);
  vec3 b = wxDropLayer(uv, 11.0, 37.0, 1.7);
  vec3 c = wxDropLayer(uv, 19.0, 73.0, 0.4);
  mask = max(max(a.z, b.z), c.z * 0.7);
  return vec3(a.xy * 0.045 + b.xy * 0.024 + c.xy * 0.010, mask);
}

void mainUv(inout vec2 uv) {
  if (uAmount < 0.002) return;
  float mask;
  vec3 d = wxDrops(uv, mask);
  uv -= d.xy * uRefract * uAmount;
}

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 col = inputColor.rgb;
  if (uAmount >= 0.002) {
    float mask;
    vec3 d = wxDrops(vUv, mask);
    vec2 g = d.xy * 22.0;
    // Beads act like tiny lenses: bright pip on the lit side, dark rim opposite.
    float spec = pow(clamp(dot(normalize(vec3(g, 0.85)), normalize(vec3(-0.55, 0.62, 0.56))), 0.0, 1.0), 9.0);
    col += vec3(0.72, 0.82, 1.0) * spec * mask * uAmount * 0.85;
    col *= 1.0 - clamp(length(g), 0.0, 1.0) * 0.22 * mask * uAmount;
    col = mix(col, col * 1.10, mask * uAmount);
  }
  outputColor = vec4(col, inputColor.a);
}
`;

/** Beads of water on the camera lens: local refraction plus a specular pip. */
class LensDropletsEffect extends Effect {
  constructor() {
    super('LensDroplets', lensFrag, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map([
        ['uTime', new THREE.Uniform(0)],
        ['uAmount', new THREE.Uniform(0)],
        ['uRefract', new THREE.Uniform(1)],
      ]),
    });
    this.amount = 0;
  }

  update(renderer, inputBuffer, dt) {
    this.uniforms.get('uTime').value += dt;
    this.uniforms.get('uAmount').value = this.amount;
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function makeQuad(instanceCount) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
  ]), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
    0, 0, 1, 0, 1, 1, 0, 1,
  ]), 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.instanceCount = instanceCount;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return g;
}

const NEON = [0xff2f7d, 0x27d7ff, 0xffa63c, 0x9b5cff, 0x3dffa8, 0xff5ce0];

/**
 * Rain, wet-surface response, steam vents, atmospheric haze and volumetric
 * shafts. Everything here is instanced — the whole storm plus every volumetric
 * is eight draw calls — and every count scales off ctx.state.quality.
 *
 * Drives itself from ctx.state.weather { rain, fog, wind } and ctx.state.
 * timeOfDay, so any other system can change the weather and this follows.
 *
 * Events emitted: `weather:ready` (this system).
 */
export class Weather extends System {
  static id = 'weather';
  order = 48;

  constructor({ seed = 51703 } = {}) {
    super();
    this.seed = seed;
    this.group = new THREE.Group();
    this.group.name = 'Weather';
    this.wind = new THREE.Vector2(1, 0.35).normalize();
    this.windVector = new THREE.Vector2();
    this._layers = [];
    this._impactCursor = 0;
    this._lastCam = new THREE.Vector3(1e9, 1e9, 1e9);
    this._rayOrigin = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
    this._fogColor = new THREE.Color(0x1b1b2c);
  }

  async init(ctx) {
    this.ctx = ctx;
    this.rng = makeRng(this.seed);
    ctx.scene.add(this.group);

    this.scale = QUALITY_SCALE[ctx.state.quality] ?? QUALITY_SCALE.high;

    this._buildTextures(ctx);
    this._buildRain(ctx);
    this._buildImpacts(ctx);
    this._buildMist(ctx);
    this._buildHaze(ctx);
    this._buildShafts(ctx);
    this._buildSteam(ctx);
    this._buildLens(ctx);

    this._onQuality = (key) => this._applyQuality(key);
    ctx.events.on('renderer:quality', this._onQuality);

    ctx.events.emit('weather:ready', this);
  }

  /* -------------------------------------------------------------- */

  _buildTextures(ctx) {
    const assets = ctx.sys.assets;
    // A single soft, mottled puff serves mist, haze pockets and steam.
    this.puffMap = assets.canvasTexture('wx-puff', 256, (c, s) => {
      const img = c.createImageData(s, s);
      const d = img.data;
      const half = s / 2;
      for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
          const dx = (x - half) / half;
          const dy = (y - half) / half;
          const r = Math.hypot(dx, dy);
          // Radial falloff broken up by low-frequency noise so the blobs read
          // as cloud rather than as airbrushed dots.
          const n = fbm2(x / 26, y / 26, 4) * 0.5 + 0.5;
          const n2 = fbm2(x / 9 + 40, y / 9 - 12, 3) * 0.5 + 0.5;
          let a = Math.max(0, 1 - r);
          a = Math.pow(a, 1.7) * (0.45 + n * 0.75) * (0.7 + n2 * 0.45);
          a *= Math.max(0, 1 - Math.pow(r, 3));
          const i = (y * s + x) * 4;
          d[i] = 255; d[i + 1] = 255; d[i + 2] = 255;
          d[i + 3] = Math.min(255, Math.max(0, a * 255)) | 0;
        }
      }
      c.putImageData(img, 0, 0);
    }, { srgb: false, wrap: THREE.ClampToEdgeWrapping });
  }

  /* -------------------------------------------------------------- */

  _rainLayer(ctx, name, count, volume, opts) {
    const alloc = Math.round(count * MAX_SCALE);
    const g = makeQuad(Math.round(count * this.scale));
    const seed = new Float32Array(alloc * 3);
    const rand = new Float32Array(alloc * 3);
    const rng = this.rng;
    for (let i = 0; i < alloc; i++) {
      seed[i * 3] = rng();
      seed[i * 3 + 1] = rng();
      seed[i * 3 + 2] = rng();
      rand[i * 3] = 0.82 + rng() * 0.4;
      rand[i * 3 + 1] = 0.6 + rng() * 0.85;
      rand[i * 3 + 2] = rng();
    }
    g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 3));
    g.setAttribute('aRand', new THREE.InstancedBufferAttribute(rand, 3));

    const uniforms = {
      uCam: { value: new THREE.Vector3() },
      uVol: { value: volume.clone() },
      uWind: { value: new THREE.Vector2() },
      uTime: { value: 0 },
      uFall: { value: opts.fall },
      uLen: { value: opts.len },
      uWid: { value: opts.wid },
      uOpacity: { value: opts.opacity },
      uNeon: { value: opts.neon },
      uBase: { value: new THREE.Color(opts.base) },
      uTintA: { value: new THREE.Color(opts.tintA) },
      uTintB: { value: new THREE.Color(opts.tintB) },
      uFogColor: { value: this._fogColor },
      uFogDensity: { value: 0.007 },
    };

    const mat = new THREE.ShaderMaterial({
      vertexShader: rainVert,
      fragmentShader: rainFrag,
      uniforms,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    const mesh = new THREE.Mesh(g, mat);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.renderOrder = opts.renderOrder;
    this.group.add(mesh);
    this._layers.push({ mesh, uniforms, base: count, opacity: opts.opacity });
    return { mesh, uniforms };
  }

  _buildRain(ctx) {
    // Heavy near volume: long motion-stretched streaks that catch sign colour.
    this.rainNear = this._rainLayer(ctx, 'RainNear', COUNT.rainNear, RAIN_NEAR_VOLUME, {
      fall: 19, len: 1.15, wid: 0.026, opacity: 0.5, neon: 0.85,
      base: 0xa9c4ff, tintA: 0xff6fae, tintB: 0x63e0ff, renderOrder: 12,
    });
    // Distant sheets: short, thin, dim — reads as rain filling the canyon.
    this.rainFar = this._rainLayer(ctx, 'RainFar', COUNT.rainFar, RAIN_FAR_VOLUME, {
      fall: 21, len: 2.6, wid: 0.05, opacity: 0.13, neon: 0.4,
      base: 0x93a9d8, tintA: 0xd88bbd, tintB: 0x7fc4e8, renderOrder: 11,
    });
  }

  /* -------------------------------------------------------------- */

  _buildImpacts(ctx) {
    const alloc = Math.round(COUNT.impacts * MAX_SCALE);
    this._impactAlloc = alloc;
    this._hit = new Float32Array(alloc * 4);
    this._hitB = new Float32Array(alloc * 3);
    for (let i = 0; i < alloc; i++) {
      this._hit[i * 4 + 3] = -1000;
      this._hitB[i * 3] = 0.8;
      this._hitB[i * 3 + 1] = 0.25;
      this._hitB[i * 3 + 2] = this.rng();
    }
    this.aHit = new THREE.InstancedBufferAttribute(this._hit, 4);
    this.aHitB = new THREE.InstancedBufferAttribute(this._hitB, 3);
    this.aHit.setUsage(THREE.DynamicDrawUsage);
    this.aHitB.setUsage(THREE.DynamicDrawUsage);

    const count = Math.round(COUNT.impacts * this.scale);
    this._impactActive = count;

    const shared = () => ({
      uTime: { value: 0 },
      uOpacity: { value: 1 },
      uCam: { value: new THREE.Vector3() },
      uFogColor: { value: this._fogColor },
      uFogDensity: { value: 0.007 },
    });

    const rg = makeQuad(count);
    rg.setAttribute('aHit', this.aHit);
    rg.setAttribute('aHitB', this.aHitB);
    this.rippleUniforms = { ...shared(), uColor: { value: new THREE.Color(0xbcd8ff) } };
    const rippleMat = new THREE.ShaderMaterial({
      vertexShader: rippleVert,
      fragmentShader: rippleFrag,
      uniforms: this.rippleUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.ripples = new THREE.Mesh(rg, rippleMat);
    this.ripples.name = 'RainRipples';
    this.ripples.frustumCulled = false;
    this.ripples.renderOrder = 9;
    this.group.add(this.ripples);

    const sg = makeQuad(count);
    sg.setAttribute('aHit', this.aHit);
    sg.setAttribute('aHitB', this.aHitB);
    this.splashUniforms = { ...shared(), uColor: { value: new THREE.Color(0xd6e8ff) } };
    const splashMat = new THREE.ShaderMaterial({
      vertexShader: splashVert,
      fragmentShader: splashFrag,
      uniforms: this.splashUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.splashes = new THREE.Mesh(sg, splashMat);
    this.splashes.name = 'RainSplashes';
    this.splashes.frustumCulled = false;
    this.splashes.renderOrder = 10;
    this.group.add(this.splashes);
  }

  /* -------------------------------------------------------------- */

  _puffMesh(ctx, name, alloc, count, fill, matOpts) {
    const g = makeQuad(count);
    const puff = new Float32Array(alloc * 4);
    const puffB = new Float32Array(alloc * 4);
    const color = new Float32Array(alloc * 3);
    fill(puff, puffB, color, alloc);
    g.setAttribute('aPuff', new THREE.InstancedBufferAttribute(puff, 4));
    g.setAttribute('aPuffB', new THREE.InstancedBufferAttribute(puffB, 4));
    g.setAttribute('aColor', new THREE.InstancedBufferAttribute(color, 3));

    const uniforms = {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uWind: { value: new THREE.Vector2() },
      uOpacity: { value: matOpts.opacity },
      uVol: { value: matOpts.volume ?? new THREE.Vector3(1, 1, 1) },
      uWrap: { value: matOpts.wrap ? 1 : 0 },
      uGrow: { value: matOpts.grow ?? 0.6 },
      uTurb: { value: matOpts.turb ?? 0.4 },
      uHeightFade: { value: matOpts.heightFade ?? 0 },
      uHeightBase: { value: matOpts.heightBase ?? 0 },
      uMap: { value: this.puffMap },
      uFogColor: { value: this._fogColor },
      uFogDensity: { value: 0.007 },
    };

    const mat = new THREE.ShaderMaterial({
      vertexShader: puffVert,
      fragmentShader: puffFrag,
      uniforms,
      transparent: true,
      depthWrite: false,
      blending: matOpts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      toneMapped: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(g, mat);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.renderOrder = matOpts.renderOrder;
    this.group.add(mesh);
    return { mesh, uniforms, base: matOpts.base, opacity: matOpts.opacity };
  }

  _buildMist(ctx) {
    const alloc = Math.round(COUNT.mist * MAX_SCALE);
    const rng = this.rng;
    const vol = new THREE.Vector3(84, 1, 84);
    const c = new THREE.Color();
    this.mist = this._puffMesh(ctx, 'GroundMist', alloc, Math.round(COUNT.mist * this.scale),
      (p, b, col) => {
        for (let i = 0; i < alloc; i++) {
          p[i * 4] = rng() * vol.x;
          p[i * 4 + 1] = rng() * 3.0;
          p[i * 4 + 2] = rng() * vol.z;
          p[i * 4 + 3] = rng();
          b[i * 4] = 0.05 + rng() * 0.12;      // barely rises
          b[i * 4 + 1] = 26 + rng() * 22;      // long life
          b[i * 4 + 2] = 7 + rng() * 11;       // size
          b[i * 4 + 3] = rng();
          // Cool blue-violet base with the occasional sign-lit pocket.
          c.setHSL(0.60 + rng() * 0.13, 0.34 + rng() * 0.3, 0.30 + rng() * 0.14);
          col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
        }
      },
      {
        opacity: 0.16, volume: vol, wrap: true, grow: 0.35, turb: 1.6,
        heightFade: 3.4, heightBase: 1.2, additive: false, renderOrder: 6, base: COUNT.mist,
      });
  }

  _buildHaze(ctx) {
    const alloc = Math.round(COUNT.haze * MAX_SCALE);
    const rng = this.rng;
    const sites = this._streetPoints(ctx, alloc, 0.62);
    const c = new THREE.Color();
    this.haze = this._puffMesh(ctx, 'HazePockets', alloc, Math.round(COUNT.haze * this.scale),
      (p, b, col) => {
        for (let i = 0; i < alloc; i++) {
          const s = sites[i];
          p[i * 4] = s.x;
          p[i * 4 + 1] = 1.5 + Math.pow(rng(), 1.6) * 26;
          p[i * 4 + 2] = s.z;
          p[i * 4 + 3] = rng();
          b[i * 4] = 0.06 + rng() * 0.2;
          b[i * 4 + 1] = 30 + rng() * 26;
          b[i * 4 + 2] = 5 + rng() * 12;
          b[i * 4 + 3] = rng();
          // Haze pockets pick up whatever sign is nearest — faked with a
          // seeded neon palette so it works no matter who builds the signage.
          c.setHex(NEON[(rng() * NEON.length) | 0], THREE.SRGBColorSpace);
          c.multiplyScalar(0.28 + rng() * 0.4);
          col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
        }
      },
      {
        opacity: 0.3, wrap: false, grow: 0.5, turb: 1.1,
        heightFade: 0, additive: true, renderOrder: 5, base: COUNT.haze,
      });
  }

  _buildSteam(ctx) {
    const alloc = Math.round(COUNT.steam * MAX_SCALE);
    const rng = this.rng;
    const perSite = 10;
    const siteCount = Math.ceil(alloc / perSite);
    const ground = this._streetPoints(ctx, siteCount, 0.94);
    const roofs = this._roofPoints(ctx, siteCount);
    const c = new THREE.Color();

    this.steam = this._puffMesh(ctx, 'Steam', alloc, Math.round(COUNT.steam * this.scale),
      (p, b, col) => {
        for (let i = 0; i < alloc; i++) {
          const site = (i / perSite) | 0;
          const roof = roofs.length && site % 4 === 3 ? roofs[site % roofs.length] : null;
          const g = ground[site % ground.length];
          const x = roof ? roof.x : g.x;
          const z = roof ? roof.z : g.z;
          const y = roof ? roof.y : 0.1;
          p[i * 4] = x + (rng() - 0.5) * 1.1;
          p[i * 4 + 1] = y;
          p[i * 4 + 2] = z + (rng() - 0.5) * 1.1;
          p[i * 4 + 3] = (i % perSite) / perSite + rng() * 0.05;
          b[i * 4] = (roof ? 1.5 : 0.95) + rng() * 0.7;   // rise speed
          b[i * 4 + 1] = 6.5 + rng() * 3.5;               // life
          b[i * 4 + 2] = 0.7 + rng() * 0.9;               // size
          b[i * 4 + 3] = rng();
          c.setHSL(0.58 + rng() * 0.09, 0.12 + rng() * 0.18, 0.44 + rng() * 0.16);
          col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
        }
      },
      {
        opacity: 0.34, wrap: false, grow: 3.4, turb: 0.55,
        heightFade: 0, additive: false, renderOrder: 7, base: COUNT.steam,
      });
  }

  /* -------------------------------------------------------------- */

  _buildShafts(ctx) {
    const alloc = COUNT.shafts;
    const g = makeQuad(Math.max(6, Math.round(alloc * this.scale)));
    const rng = this.rng;
    const shaft = new Float32Array(alloc * 4);
    const shaftB = new Float32Array(alloc * 4);
    const axis = new Float32Array(alloc * 3);
    const color = new Float32Array(alloc * 3);
    const sites = this._streetPoints(ctx, alloc, 0.8);
    const c = new THREE.Color();
    const moon = ctx.sys.sky?.moonDirection;

    for (let i = 0; i < alloc; i++) {
      const s = sites[i];
      const moonShaft = i % 6 === 5 && moon;
      const len = moonShaft ? 40 + rng() * 30 : 12 + rng() * 22;
      const top = moonShaft ? 34 + rng() * 22 : 8 + rng() * 22;
      shaft[i * 4] = s.x + (rng() - 0.5) * 6;
      shaft[i * 4 + 1] = top;
      shaft[i * 4 + 2] = s.z + (rng() - 0.5) * 6;
      shaft[i * 4 + 3] = len;
      shaftB[i * 4] = moonShaft ? 5 + rng() * 5 : 1.0 + rng() * 2.2;
      shaftB[i * 4 + 1] = moonShaft ? 14 + rng() * 10 : 5 + rng() * 8;
      shaftB[i * 4 + 2] = rng();
      shaftB[i * 4 + 3] = moonShaft ? 0.16 + rng() * 0.1 : 0.3 + rng() * 0.45;

      // Beams rake down and slightly sideways; the moon ones follow the moon.
      let ax, ay, az;
      if (moonShaft) {
        ax = -moon.x; ay = -moon.y; az = -moon.z;
      } else {
        ax = (rng() - 0.5) * 0.55; ay = -1; az = (rng() - 0.5) * 0.55;
      }
      const inv = 1 / Math.hypot(ax, ay, az);
      axis[i * 3] = ax * inv; axis[i * 3 + 1] = ay * inv; axis[i * 3 + 2] = az * inv;

      if (moonShaft) c.setHex(0xaecbff, THREE.SRGBColorSpace);
      else c.setHex(NEON[(rng() * NEON.length) | 0], THREE.SRGBColorSpace);
      c.multiplyScalar(0.55 + rng() * 0.5);
      color[i * 3] = c.r; color[i * 3 + 1] = c.g; color[i * 3 + 2] = c.b;
    }

    g.setAttribute('aShaft', new THREE.InstancedBufferAttribute(shaft, 4));
    g.setAttribute('aShaftB', new THREE.InstancedBufferAttribute(shaftB, 4));
    g.setAttribute('aAxis', new THREE.InstancedBufferAttribute(axis, 3));
    g.setAttribute('aColor', new THREE.InstancedBufferAttribute(color, 3));

    this.shaftUniforms = {
      uTime: { value: 0 },
      uCam: { value: new THREE.Vector3() },
      uOpacity: { value: 1 },
      uFogColor: { value: this._fogColor },
      uFogDensity: { value: 0.007 },
    };
    const mat = new THREE.ShaderMaterial({
      vertexShader: shaftVert,
      fragmentShader: shaftFrag,
      uniforms: this.shaftUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    this.shafts = new THREE.Mesh(g, mat);
    this.shafts.name = 'LightShafts';
    this.shafts.frustumCulled = false;
    this.shafts.renderOrder = 4;
    this.group.add(this.shafts);
  }

  /* -------------------------------------------------------------- */

  _buildLens(ctx) {
    this.lens = new LensDropletsEffect();
    ctx.sys.renderer.addEffect('lensDroplets', this.lens, ctx);
  }

  /* -------------------------------------------------------------- */

  /**
   * Seeded points biased onto the road grid. Read defensively from ctx.city so
   * a rebuilt city with different metadata still produces sane placement.
   */
  _streetPoints(ctx, n, roadBias) {
    const city = ctx.city ?? {};
    const cell = Number.isFinite(city.cell) ? city.cell : 62;
    const grid = Number.isFinite(city.grid) ? city.grid : 7;
    const road = Number.isFinite(city.roadWidth) ? city.roadWidth : 16;
    const half = (grid * cell) / 2;
    const rng = this.rng;
    const out = [];
    let guard = 0;
    while (out.length < n && guard++ < n * 12) {
      let x;
      let z;
      if (rng() < roadBias) {
        const along = rng() * grid * cell - half;
        const idx = (rng() * grid) | 0;
        const across = -half + idx * cell + road * 0.5 + (rng() - 0.5) * road * 0.62;
        if (rng() < 0.5) { x = across; z = along; } else { x = along; z = across; }
      } else {
        x = (rng() - 0.5) * grid * cell * 0.92;
        z = (rng() - 0.5) * grid * cell * 0.92;
      }
      out.push({ x, z });
    }
    while (out.length < n) out.push({ x: 0, z: 0 });
    return out;
  }

  /** Rooftop vent anchors, if the city published building metadata. */
  _roofPoints(ctx, n) {
    const bs = ctx.city?.buildings;
    if (!Array.isArray(bs) || !bs.length) return [];
    const rng = this.rng;
    const out = [];
    for (let i = 0; i < n; i++) {
      const b = bs[(rng() * bs.length) | 0];
      if (!b || !Number.isFinite(b.h)) continue;
      const w = Number.isFinite(b.w) ? b.w : 10;
      const d = Number.isFinite(b.d) ? b.d : 10;
      out.push({
        x: b.x + (rng() - 0.5) * w * 0.6,
        y: b.h + 0.5,
        z: b.z + (rng() - 0.5) * d * 0.6,
      });
    }
    return out;
  }

  /* -------------------------------------------------------------- */

  _applyQuality(key) {
    this.scale = QUALITY_SCALE[key] ?? QUALITY_SCALE.high;
    const set = (mesh, base) => {
      if (mesh) mesh.geometry.instanceCount = Math.max(1, Math.round(base * this.scale));
    };
    for (const l of this._layers) set(l.mesh, l.base);
    const imp = Math.round(COUNT.impacts * this.scale);
    set(this.ripples, COUNT.impacts);
    set(this.splashes, COUNT.impacts);
    this._impactActive = imp;
    set(this.mist?.mesh, COUNT.mist);
    set(this.haze?.mesh, COUNT.haze);
    set(this.steam?.mesh, COUNT.steam);
    if (this.shafts) this.shafts.geometry.instanceCount = Math.max(6, Math.round(COUNT.shafts * this.scale));
  }

  /* -------------------------------------------------------------- */

  update(dt, ctx) {
    const w = ctx.state.weather ?? {};

    // Master switch. Everything this system draws is alpha-blended overdraw —
    // rain, splashes, mist, haze, light shafts, lens beading — so turning it
    // off is the cheapest large saving available, and it is the first thing
    // worth isolating when profiling. `visible = false` prunes the whole
    // subtree, and dropping the lens amount to 0 idles the post effect.
    // Street wetness is deliberately unaffected: that lives in `weather.wetness`
    // and drives SSR from Effects.js, so the neon still smears on the asphalt.
    if (w.enabled === false) {
      if (this._weatherOn !== false) {
        this._weatherOn = false;
        this.group.visible = false;
        this.lens.amount = 0;
      }
      return;
    }
    if (this._weatherOn === false) {
      this._weatherOn = true;
      this.group.visible = true;
    }

    const t = ctx.time.elapsed % 900;   // wrapped to keep float precision sane
    const rain = THREE.MathUtils.clamp(w.rain ?? 0, 0, 1);
    const fogAmt = THREE.MathUtils.clamp(w.fog ?? 0, 0, 1);
    const windAmt = THREE.MathUtils.clamp(w.wind ?? 0, 0, 1);
    const cam = ctx.camera.position;

    // Gusting wind — a steady base plus two out-of-phase swells.
    const gust = 0.72 + 0.2 * Math.sin(t * 0.31) + 0.12 * Math.sin(t * 0.83 + 1.7);
    const dir = 0.4 + Math.sin(t * 0.07) * 0.35;
    const speed = windAmt * 11 * gust;
    this.windVector.set(Math.cos(dir) * speed, Math.sin(dir) * speed);

    const fog = ctx.scene.fog;
    if (fog?.isFogExp2) {
      this._fogColor.copy(fog.color);
      this._fogDensity = fog.density;
    } else {
      this._fogDensity = 0.007;
    }

    this._updateRain(t, rain, cam);
    this._updateImpacts(dt, t, rain, ctx, cam);
    this._updateVolumetrics(t, rain, fogAmt, cam);

    // Lens beading swells and clears so it reads as an occasional smear rather
    // than a permanent texture stuck to the screen.
    const cycle = 0.55 + 0.45 * Math.sin(t * 0.11) * Math.sin(t * 0.043 + 2.1);
    this.lens.amount = rain * (0.35 + 0.65 * Math.max(0, cycle));

    this._lastCam.copy(cam);
  }

  _updateRain(t, rain, cam) {
    for (const l of this._layers) {
      const u = l.uniforms;
      u.uTime.value = t;
      u.uCam.value.copy(cam);
      u.uWind.value.copy(this.windVector);
      u.uFogDensity.value = this._fogDensity;
      // Density and streak length both climb with the downpour.
      u.uOpacity.value = l.opacity * Math.pow(rain, 0.75);
      l.mesh.visible = rain > 0.015;
      l.mesh.geometry.instanceCount = Math.max(
        1,
        Math.round(l.base * this.scale * (0.35 + rain * 0.65)),
      );
    }
    if (this.rainNear) {
      this.rainNear.uniforms.uLen.value = 0.75 + rain * 0.85;
    }
    if (this.rainFar) {
      this.rainFar.uniforms.uLen.value = 1.7 + rain * 1.6;
    }
  }

  _updateImpacts(dt, t, rain, ctx, cam) {
    const u1 = this.rippleUniforms;
    const u2 = this.splashUniforms;
    u1.uTime.value = t;
    u2.uTime.value = t;
    u1.uCam.value.copy(cam);
    u2.uCam.value.copy(cam);
    u1.uFogDensity.value = this._fogDensity;
    u2.uFogDensity.value = this._fogDensity;
    u1.uOpacity.value = rain * 0.8;
    u2.uOpacity.value = rain * 0.55;
    this.ripples.visible = rain > 0.015;
    this.splashes.visible = rain > 0.015;
    if (rain <= 0.015) return;

    const physics = ctx.sys.physics;
    if (!physics?.world) return;

    const count = this._impactActive ?? Math.round(COUNT.impacts * this.scale);
    const hit = this._hit;
    const hitB = this._hitB;
    const rng = this.rng;

    // A teleport (or the capture harness parking the camera) leaves the whole
    // pool stranded behind us; retire it so the new spot fills in immediately.
    if (this._lastCam.distanceToSquared(cam) > 900) {
      for (let i = 0; i < count; i++) hit[i * 4 + 3] = -1000;
    }

    let budget = 18;
    for (let i = 0; i < count && budget > 0; i++) {
      const o = i * 4;
      const b = i * 3;
      if (hit[o + 3] > -500 && t - hit[o + 3] < hitB[b]) continue;
      budget--;

      const ang = rng() * Math.PI * 2;
      const r = 0.9 + Math.sqrt(rng()) * IMPACT_RANGE;
      const x = cam.x + Math.cos(ang) * r;
      const z = cam.z + Math.sin(ang) * r;
      this._rayOrigin.set(x, cam.y + 9, z);
      const res = physics.raycast(this._rayOrigin, DOWN, 46, RAY_MASK, null);
      if (!res || res.normal.y < 0.55) {
        // Nothing flat under this sample — park the slot and try again later.
        hit[o + 3] = t + rng() * 0.4;
        hitB[b] = 0.35;
        hitB[b + 1] = 0;
        continue;
      }
      hit[o] = x;
      hit[o + 1] = res.point.y + 0.02;
      hit[o + 2] = z;
      hit[o + 3] = t;
      hitB[b] = 0.5 + rng() * 0.55;
      hitB[b + 1] = (0.14 + rng() * 0.26) * (0.6 + rain * 0.7);
      hitB[b + 2] = rng();
    }

    this.aHit.needsUpdate = true;
    this.aHitB.needsUpdate = true;
  }

  _updateVolumetrics(t, rain, fogAmt, cam) {
    const layers = [this.mist, this.haze, this.steam];
    for (const l of layers) {
      if (!l) continue;
      const u = l.uniforms;
      u.uTime.value = t;
      u.uCam.value.copy(cam);
      u.uWind.value.copy(this.windVector);
      u.uFogDensity.value = this._fogDensity;
    }
    if (this.mist) {
      // Low mist thickens with the fog setting and pools harder in a downpour.
      this.mist.uniforms.uOpacity.value = this.mist.opacity * (0.35 + fogAmt * 0.9 + rain * 0.2);
      this.mist.uniforms.uWind.value.multiplyScalar(0.25);
    }
    if (this.haze) {
      this.haze.uniforms.uOpacity.value = this.haze.opacity * (0.4 + fogAmt * 0.85);
      this.haze.uniforms.uWind.value.multiplyScalar(0.18);
    }
    if (this.steam) {
      this.steam.uniforms.uOpacity.value = this.steam.opacity * (0.7 + fogAmt * 0.4);
      this.steam.uniforms.uWind.value.multiplyScalar(0.5);
    }
    if (this.shafts) {
      this.shaftUniforms.uTime.value = t;
      this.shaftUniforms.uCam.value.copy(cam);
      this.shaftUniforms.uFogDensity.value = this._fogDensity;
      // A shaft is only visible because of what it is shining through.
      this.shaftUniforms.uOpacity.value = 0.30 + fogAmt * 0.55 + rain * 0.2;
    }
  }

  dispose() {
    this.ctx?.events.off('renderer:quality', this._onQuality);
    this.group.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        o.material.dispose();
      }
    });
    this.group.removeFromParent();
    this.lens?.dispose?.();
  }
}
