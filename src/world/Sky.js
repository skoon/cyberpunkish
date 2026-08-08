import * as THREE from 'three';
import { System } from '../engine/Engine.js';

const skyVert = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// Night sky: a smog gradient sitting on top of the city's own light pollution,
// an overcast deck lit from beneath by that same glow, a moon burning through
// the thin patches, and a star field that only survives where the cloud breaks.
const skyFrag = /* glsl */ `
varying vec3 vWorldPos;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uGlowA;
uniform vec3 uGlowB;
uniform vec3 uCloudDark;
uniform vec3 uCloudLit;
uniform vec3 uMoonColor;
uniform vec3 uMoonDir;
uniform float uGlowStrength;
uniform float uTime;
uniform float uStars;
uniform float uCloud;
uniform float uMoon;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * vnoise(p);
    p = p * 2.07 + vec2(17.1, 9.7);
    a *= 0.5;
  }
  return s;
}

void main() {
  vec3 dir = normalize(vWorldPos);
  float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);

  // Two-stage gradient so the horizon band stays tight and the zenith is deep.
  float t = pow(h, 0.62);
  vec3 col = mix(uHorizon, uZenith, t);

  // Light pollution: sodium/neon bounce concentrated just above the skyline.
  // Two hues rotating with azimuth reads as different districts burning.
  float pollution = pow(1.0 - clamp(abs(dir.y) * 2.1, 0.0, 1.0), 2.5);
  float az = atan(dir.z, dir.x);
  vec3 glow = mix(uGlowA, uGlowB, 0.5 + 0.5 * sin(az * 1.7 + 0.9));
  glow = mix(glow, uGlowA, 0.35 * (0.5 + 0.5 * sin(az * 3.1 - 2.0)));
  col += glow * pollution * uGlowStrength;

  // ---- overcast deck -------------------------------------------------
  // Project onto a cloud plane, then compress the far field so the noise
  // doesn't alias into static as it approaches the horizon.
  float up = max(dir.y, 0.055);
  vec2 cp = dir.xz / up;
  cp /= 1.0 + length(cp) * 0.07;
  vec2 q = cp * 0.62 + vec2(uTime * 0.0075, uTime * 0.0042);
  float n = fbm(q + fbm(q * 0.47) * 0.75);
  float th = mix(0.74, 0.26, uCloud);
  float cover = smoothstep(th, th + 0.30, n);
  cover *= smoothstep(0.0, 0.16, dir.y);

  // Underside catches the city glow; the tops stay in shadow.
  float lit = smoothstep(0.22, 0.86, n);
  vec3 cloudCol = mix(uCloudDark, uCloudLit, clamp(lit * 0.6 + pollution * 0.9, 0.0, 1.0));

  // ---- moon ----------------------------------------------------------
  float md = max(dot(dir, uMoonDir), 0.0);
  float disc = smoothstep(0.99955, 0.99985, md);
  float halo = pow(md, 900.0) * 0.9 + pow(md, 42.0) * 0.16 + pow(md, 6.0) * 0.03;
  col += uMoonColor * (disc * 6.0 + halo) * uMoon * (1.0 - cover * 0.82);

  // ---- stars ---------------------------------------------------------
  vec2 sp = dir.xz / max(abs(dir.y) + 0.12, 0.001);
  vec2 cell = floor(sp * 48.0);
  float star = hash21(cell);
  float bright = smoothstep(0.9955, 1.0, star);
  vec2 f = fract(sp * 48.0) - 0.5;
  float sprite = smoothstep(0.34, 0.0, length(f));
  float twinkle = 0.65 + 0.35 * sin(uTime * 2.1 + star * 90.0);
  col += vec3(0.75, 0.85, 1.0) * bright * sprite * twinkle * uStars
       * smoothstep(0.02, 0.42, dir.y) * (1.0 - cover);

  col = mix(col, cloudCol, cover * 0.95);

  // Subtle dithering kills the banding a smooth gradient shows on 8-bit output.
  float dither = (hash21(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  gl_FragColor = vec4(max(col + dither, 0.0), 1.0);
}
`;

/** Palette poles the time-of-day curve blends between. */
const NIGHT = {
  zenith: 0x0a1226,
  horizon: 0x453055,
  glowA: 0xff5f86,
  glowB: 0x36a6ff,
  cloudDark: 0x1b2036,
  cloudLit: 0x6b4763,
  fog: 0x2a2740,
  moonLight: 0x9dc0ff,
  hemiSky: 0x415f9c,
  hemiGround: 0x4a2440,
};

const DUSK = {
  zenith: 0x1b2a52,
  horizon: 0x8a5a5c,
  glowA: 0xff8a5c,
  glowB: 0x5fa8d8,
  cloudDark: 0x39405c,
  cloudLit: 0xa4737e,
  fog: 0x4a4560,
  moonLight: 0xc6d4ff,
  hemiSky: 0x6d86bd,
  hemiGround: 0x6a4048,
};

const _cA = new THREE.Color();
const _cB = new THREE.Color();

/** Lerp between two hex palette entries into `target`, working in linear space. */
function mixHex(target, a, b, t) {
  _cA.setHex(a, THREE.SRGBColorSpace);
  _cB.setHex(b, THREE.SRGBColorSpace);
  return target.copy(_cA).lerp(_cB, t);
}

/**
 * Sky dome, atmospheric fog and the key/fill lighting rig. Owns the global
 * mood; other systems read ctx.state.timeOfDay / weather rather than setting
 * lights themselves.
 *
 * The scene has exactly one shadow-casting light (the moon). Everything else
 * is unshadowed fill: a hemisphere bounce, two tinted "light pollution"
 * directionals standing in for the neon spilling off the facades, and a PMREM
 * environment baked from this very sky so wet asphalt has something to mirror.
 * Without that environment map the metallic street reflects nothing and reads
 * as pure black.
 */
export class Sky extends System {
  static id = 'sky';
  order = 20;

  constructor() {
    super();
    this._envDirty = true;
    this._envCooldown = 0;
    this._lastTod = -999;
    this._lastWeather = '';
  }

  async init(ctx) {
    this.ctx = ctx;

    this.uniforms = {
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uGlowA: { value: new THREE.Color() },
      uGlowB: { value: new THREE.Color() },
      uCloudDark: { value: new THREE.Color() },
      uCloudLit: { value: new THREE.Color() },
      uMoonColor: { value: new THREE.Color(0xdce8ff) },
      uMoonDir: { value: new THREE.Vector3(-0.55, 0.62, 0.55).normalize() },
      uGlowStrength: { value: 0.9 },
      uTime: { value: 0 },
      uStars: { value: 0.5 },
      uCloud: { value: 0.6 },
      uMoon: { value: 1.0 },
    };

    this.skyMat = new THREE.ShaderMaterial({
      vertexShader: skyVert,
      fragmentShader: skyFrag,
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });

    this.domeGeo = new THREE.SphereGeometry(1200, 48, 32);
    const dome = new THREE.Mesh(this.domeGeo, this.skyMat);
    dome.frustumCulled = false;
    dome.renderOrder = -1000;
    ctx.scene.add(dome);
    this.dome = dome;

    // Exponential fog does the heavy lifting for depth in a neon night scene.
    // Colour tracks the horizon band so towers dissolve into the sky instead of
    // silhouetting against it.
    this.fog = new THREE.FogExp2(new THREE.Color(0x2a2740), 0.007);
    ctx.scene.fog = this.fog;
    ctx.scene.background = null;

    // Moon key: cold, low intensity, long shadows down the street canyons.
    // This is the ONLY shadow-casting light in the scene — keep it that way.
    const moon = new THREE.DirectionalLight(0x9dc0ff, 1.15);
    moon.castShadow = true;
    moon.shadow.mapSize.set(2048, 2048);
    moon.shadow.camera.near = 1;
    moon.shadow.camera.far = 420;
    const s = 110;
    moon.shadow.camera.left = -s;
    moon.shadow.camera.right = s;
    moon.shadow.camera.top = s;
    moon.shadow.camera.bottom = -s;
    moon.shadow.bias = -0.0008;
    moon.shadow.normalBias = 0.035;
    ctx.scene.add(moon);
    ctx.scene.add(moon.target);
    this.moon = moon;

    // Hemisphere fill approximates sky + neon-lit-street bounce cheaply. This
    // is what keeps the shadows blue-violet instead of crushed to black.
    const hemi = new THREE.HemisphereLight(0x415f9c, 0x4a2440, 1.5);
    ctx.scene.add(hemi);
    this.hemi = hemi;

    // Two unshadowed "light pollution" directionals: magenta raking in from one
    // side, cold cyan from the other. They cost nothing (no shadow map) and give
    // every flat facade a colour gradient across it, which is most of what makes
    // a box read as architecture rather than a silhouette.
    const fillWarm = new THREE.DirectionalLight(0xff4f8f, 0.55);
    fillWarm.position.set(60, 18, -40);
    fillWarm.castShadow = false;
    ctx.scene.add(fillWarm);
    ctx.scene.add(fillWarm.target);
    this.fillWarm = fillWarm;

    const fillCool = new THREE.DirectionalLight(0x2fd0ff, 0.45);
    fillCool.position.set(-55, 14, 55);
    fillCool.castShadow = false;
    ctx.scene.add(fillCool);
    ctx.scene.add(fillCool.target);
    this.fillCool = fillCool;

    // A faint street-level uplight stands in for the neon washing up off the
    // wet road onto the first two storeys.
    const uplight = new THREE.DirectionalLight(0xff9ad2, 0.22);
    uplight.position.set(0, -30, 0);
    uplight.castShadow = false;
    ctx.scene.add(uplight);
    ctx.scene.add(uplight.target);
    this.uplight = uplight;

    // --- environment probe ------------------------------------------------
    // A pocket scene holding a small copy of the dome; PMREM turns it into the
    // scene environment so every wet/metallic surface picks up the sky and the
    // light-pollution band instead of reflecting a void.
    this.pmrem = new THREE.PMREMGenerator(ctx.renderer);
    this.envScene = new THREE.Scene();
    this.envDomeGeo = new THREE.SphereGeometry(12, 32, 20);
    this.envDome = new THREE.Mesh(this.envDomeGeo, this.skyMat);
    this.envScene.add(this.envDome);

    this._applyState(ctx, true);
    this._bakeEnvironment(ctx);

    ctx.events.emit('sky:ready', this);
  }

  /**
   * Recompute the palette, fog and light rig from timeOfDay + weather. Cheap
   * enough to run every frame, but the environment bake behind it is not, so
   * that is gated on the state actually having moved.
   */
  _applyState(ctx, force = false) {
    const tod = ctx.state.timeOfDay ?? 21.5;
    const w = ctx.state.weather ?? {};
    const rain = THREE.MathUtils.clamp(w.rain ?? 0, 0, 1);
    const fogAmt = THREE.MathUtils.clamp(w.fog ?? 0, 0, 1);

    // Sun elevation on a 24h clock; noon at 12, midnight at 0.
    const sunEl = Math.sin(((tod - 6) / 24) * Math.PI * 2);
    // 1 = full night, 0 = daylight. Deep night for most of the evening.
    const night = THREE.MathUtils.clamp(-sunEl * 2.6 + 0.55, 0, 1);
    const dusk = 1 - night;

    const u = this.uniforms;
    mixHex(u.uZenith.value, DUSK.zenith, NIGHT.zenith, night);
    mixHex(u.uHorizon.value, DUSK.horizon, NIGHT.horizon, night);
    mixHex(u.uGlowA.value, DUSK.glowA, NIGHT.glowA, night);
    mixHex(u.uGlowB.value, DUSK.glowB, NIGHT.glowB, night);
    mixHex(u.uCloudDark.value, DUSK.cloudDark, NIGHT.cloudDark, night);
    mixHex(u.uCloudLit.value, DUSK.cloudLit, NIGHT.cloudLit, night);

    // Haze scatters the city's own light back down: more fog, more visible glow.
    u.uGlowStrength.value = (0.55 + fogAmt * 0.75) * (0.45 + night * 0.75);
    const cloud = THREE.MathUtils.clamp(0.24 + fogAmt * 0.4 + rain * 0.42, 0, 0.95);
    u.uCloud.value = cloud;
    u.uStars.value = (1 - cloud) * 0.9 * night;
    u.uMoon.value = (1 - cloud * 0.55) * night;

    // Moon rides opposite the sun.
    const moonEl = THREE.MathUtils.clamp(-sunEl, 0.12, 1);
    const moonAz = ((tod / 24) * Math.PI * 2) + Math.PI * 0.35;
    this.moonDirection = this.moonDirection ?? new THREE.Vector3();
    this.moonDirection.set(
      Math.cos(moonAz) * Math.sqrt(1 - moonEl * moonEl),
      moonEl,
      Math.sin(moonAz) * Math.sqrt(1 - moonEl * moonEl),
    ).normalize();
    u.uMoonDir.value.copy(this.moonDirection);

    // Fog: thicker with weather, and always tinted toward the horizon band so
    // distance reads as haze rather than as darkness.
    mixHex(this.fog.color, DUSK.fog, NIGHT.fog, night);
    this.fog.density = 0.0042 + fogAmt * 0.0055 + rain * 0.0016;

    mixHex(this.moon.color, DUSK.moonLight, NIGHT.moonLight, night);
    this.moon.intensity = (0.35 + night * 0.95) * (1 - cloud * 0.45);

    mixHex(this.hemi.color, DUSK.hemiSky, NIGHT.hemiSky, night);
    mixHex(this.hemi.groundColor, DUSK.hemiGround, NIGHT.hemiGround, night);
    // Haze is a giant diffuser — the thicker it is the flatter and more filled
    // the ambient gets, which is exactly what keeps a rainy night readable.
    this.hemi.intensity = 1.05 + fogAmt * 0.65 + rain * 0.2;

    this.fillWarm.intensity = 0.42 + night * 0.28;
    this.fillCool.intensity = 0.34 + night * 0.22;
    this.uplight.intensity = (0.14 + rain * 0.16) * (0.4 + night * 0.7);

    ctx.scene.environmentIntensity = 0.85 + fogAmt * 0.35;

    const sig = `${Math.round(tod * 8)}|${Math.round(rain * 12)}|${Math.round(fogAmt * 12)}`;
    if (force || sig !== this._lastWeather) {
      this._lastWeather = sig;
      this._envDirty = true;
    }
  }

  /** Render the dome into a PMREM cubemap and hand it to the scene. */
  _bakeEnvironment(ctx) {
    const prev = this._envRT;
    this._envRT = this.pmrem.fromScene(this.envScene, 0.0, 0.1, 40);
    ctx.scene.environment = this._envRT.texture;
    prev?.dispose();
    this._envDirty = false;
    this._envCooldown = 1.5;
  }

  update(dt, ctx) {
    this.uniforms.uTime.value = ctx.time.elapsed;
    this._applyState(ctx);

    // Keep the dome centred on the camera so it never clips or parallaxes.
    this.dome.position.copy(ctx.camera.position);

    // Shadow frustum follows the player so we spend every texel near them, and
    // the key comes from wherever the moon actually is.
    const d = this.moonDirection;
    this.moon.position.set(
      ctx.camera.position.x + d.x * 160,
      ctx.camera.position.y + d.y * 160 + 40,
      ctx.camera.position.z + d.z * 160,
    );
    this.moon.target.position.copy(ctx.camera.position);
    this.moon.target.updateMatrixWorld();

    // Fill lights are directional, so only the target needs to track the player
    // for their (unused) shadow frusta to stay sane and for readability.
    for (const l of [this.fillWarm, this.fillCool, this.uplight]) {
      l.target.position.copy(ctx.camera.position);
      l.target.updateMatrixWorld();
    }

    this._envCooldown -= dt;
    if (this._envDirty && this._envCooldown <= 0) this._bakeEnvironment(ctx);
  }

  dispose() {
    this.dome?.removeFromParent();
    this.domeGeo?.dispose();
    this.envDomeGeo?.dispose();
    this.skyMat?.dispose();
    this._envRT?.dispose();
    this.pmrem?.dispose();
    if (this.ctx) {
      this.ctx.scene.environment = null;
      this.ctx.scene.fog = null;
    }
    this.moon?.dispose?.();
    this.hemi?.dispose?.();
    this.fillWarm?.dispose?.();
    this.fillCool?.dispose?.();
    this.uplight?.dispose?.();
  }
}
