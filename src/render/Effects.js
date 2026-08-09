import * as THREE from 'three';
import { DepthOfFieldEffect } from 'postprocessing';
import { System } from '../engine/Engine.js';
import { MaterialLibrary } from './Materials.js';
import { SSREffect } from './effects/SSREffect.js';
import { MotionBlurEffect } from './effects/MotionBlurEffect.js';
import { PreGradeEffect, FilmGradeEffect } from './effects/GradeEffect.js';
import { LensEffect } from './effects/LensEffect.js';

export { MaterialLibrary } from './Materials.js';
export { SSREffect } from './effects/SSREffect.js';
export { MotionBlurEffect } from './effects/MotionBlurEffect.js';
export { PreGradeEffect, FilmGradeEffect } from './effects/GradeEffect.js';
export { LensEffect } from './effects/LensEffect.js';

/** Baseline grade. Tuned against the night-city palette in Sky.js. */
const GRADE = {
  exposure: 2.35,
  // Slightly cool overall — the city is lit by mercury vapour and LED, not sun.
  whiteBalance: new THREE.Vector3(0.97, 0.995, 1.06),
  atmosphereFloor: new THREE.Vector3(0.0045, 0.0062, 0.0125),
  highlightSaturation: 1.35,

  lift: new THREE.Vector3(0.0, 0.006, 0.02),
  gamma: new THREE.Vector3(1.03, 1.0, 0.965),
  gain: new THREE.Vector3(1.04, 1.0, 0.985),
  shadowTint: new THREE.Vector3(-0.016, 0.006, 0.036),
  highlightTint: new THREE.Vector3(0.036, 0.014, -0.016),
  toneBalance: 0.4,
  contrast: 0.2,
  contrastPivot: 0.36,
  saturation: 1.14,
  highlightSaturationBoost: 0.24,
  blackPoint: 0.014,
};

/**
 * Owns everything about the final image that is not the base render: screen
 * space reflections, depth of field, motion blur, lens artefacts, the colour
 * grade, the image-based lighting environment and the shared PBR material
 * library.
 *
 * Runs at order 8 — after Renderer (5) and Assets (6), before anything that
 * builds geometry, so `ctx.sys.effects.materials` is available to every world
 * system in its own init().
 *
 * Events emitted:
 *   effects:ready {Effects}      the post chain and material library are live
 *   effects:environment {Texture} an IBL environment was installed on the scene
 */
export class Effects extends System {
  static id = 'effects';
  order = 8;

  constructor({ grade } = {}) {
    super();
    this.grade = { ...GRADE, ...grade };
    this._envRT = null;
    this._envSource = null;
    this._installedEnv = false;
  }

  async init(ctx) {
    this.ctx = ctx;
    const renderer = ctx.sys.renderer;
    if (!renderer) throw new Error('Effects requires the Renderer system');
    this.renderer = renderer;
    const preset = renderer.preset;

    this.materials = new MaterialLibrary(ctx.sys.assets, { seed: 7717 });
    ctx.materials = this.materials;

    /* --- reflections ------------------------------------------------- */
    this.ssr = new SSREffect(ctx.camera, renderer.normalPass.texture, {
      steps: preset.ssrSteps || 16,
      refine: preset.ssrRefine,
      blur: preset.ssrBlur,
      intensity: 1.0,
      maxDistance: 80,
      thickness: 1.2,
      rippleScale: 0.32,
      rippleAmount: 0.05,
      envAmount: 1.0,
      fresnelBase: 0.13,
      clampMax: 26,
      upperNormalCut: 0.38,
    });

    /* --- depth of field ---------------------------------------------- */
    // Restrained on purpose: a wide focus range keeps the whole playable
    // mid-ground sharp and only softens the skyline and the very near field.
    this.dof = new DepthOfFieldEffect(ctx.camera, {
      focusDistance: 17,
      focusRange: 34,
      bokehScale: 1.5,
      resolutionScale: 0.5,
    });

    /* --- motion blur -------------------------------------------------- */
    this.motionBlur = new MotionBlurEffect(ctx.camera, {
      samples: preset.motionBlurSamples || 6,
      intensity: 0.5,
      maxVelocity: 0.05,
    });

    /* --- lens artefacts ----------------------------------------------- */
    this.lens = new LensEffect({
      bloomTexture: renderer.effects.bloom.texture,
      dirtTexture: this.materials.lensDirt(512),
      taps: preset.lensTaps,
      streakIntensity: 0.62,
      streakLength: 0.4,
      streakTint: new THREE.Vector3(0.4, 0.72, 1.35),
      dirtIntensity: 0.6,
      veilIntensity: 0.13,
      veilTint: new THREE.Vector3(0.7, 0.85, 1.18),
      dirtScale: 1.0,
    });

    /* --- grade -------------------------------------------------------- */
    const g = this.grade;
    this.preGrade = new PreGradeEffect({
      exposure: g.exposure,
      whiteBalance: g.whiteBalance.clone(),
      atmosphereFloor: g.atmosphereFloor.clone(),
      highlightSaturation: g.highlightSaturation,
    });
    this.filmGrade = new FilmGradeEffect({
      lift: g.lift.clone(),
      gamma: g.gamma.clone(),
      gain: g.gain.clone(),
      shadowTint: g.shadowTint.clone(),
      highlightTint: g.highlightTint.clone(),
      toneBalance: g.toneBalance,
      contrast: g.contrast,
      contrastPivot: g.contrastPivot,
      saturation: g.saturation,
      highlightSaturationBoost: g.highlightSaturationBoost,
      blackPoint: g.blackPoint,
    });

    this._register(ctx, preset);

    // Sky owns the lighting rig, so wait until it has had its turn before
    // deciding whether the scene still needs an IBL.
    this._unsub = [
      ctx.events.once('sky:ready', () => this._installEnvironment(ctx)),
      ctx.events.on('renderer:quality', () => this._retier(ctx)),
      ctx.events.on('player:teleport', () => this.motionBlur.reset()),
    ];

    ctx.events.emit('effects:ready', this);
  }

  _register(ctx, preset) {
    this.renderer.addEffects({
      ssr: preset.ssr ? this.ssr : null,
      dof: preset.dof ? this.dof : null,
      motionBlur: preset.motionBlur ? this.motionBlur : null,
      preGrade: this.preGrade,
      lens: this.lens,
      grade: this.filmGrade,
    }, ctx);
  }

  _retier(ctx) {
    const preset = this.renderer.preset;
    this.ssr.setSteps(preset.ssrSteps || 16, preset.ssrRefine, preset.ssrBlur);
    this.ssr.normalBuffer = this.renderer.normalPass.texture;
    this.motionBlur.setSamples(preset.motionBlurSamples || 6);
    this.lens.setTaps(preset.lensTaps);
    this.lens.bloomTexture = this.renderer.effects.bloom.texture;
    for (const k of ['ssr', 'dof', 'motionBlur']) this.renderer.removeEffect(k, ctx);
    this._register(ctx, preset);
  }

  /* ------------------------------------------------------------------ */
  /* Image-based lighting                                                */
  /* ------------------------------------------------------------------ */

  /**
   * A night city has no sun, so every metal and every wet surface takes its
   * specular entirely from the environment. Without an env map three renders
   * metalness as black, which is exactly why the road reads as a void.
   *
   * This installs a small procedural HDR panorama — smog gradient, neon
   * pollution band on the horizon, a handful of distant sign lobes, warm
   * street bounce below — but only if nothing else already set one, so Sky
   * (or a later weather system) always wins.
   */
  _installEnvironment(ctx) {
    if (ctx.scene.environment) return;

    const W = 128;
    const H = 64;
    const data = new Uint16Array(W * H * 4);

    const zenith = new THREE.Color(0x05070f);
    const horizon = new THREE.Color(0x241a34);
    const glow = new THREE.Color(0xff4d7a);
    const ground = new THREE.Color(0x120a14);

    // Distant sign lobes: fixed, seeded, so the specular highlights on every
    // metal surface in the world are deterministic across runs.
    const lobes = [
      { az: 0.4, el: 0.06, size: 0.5, color: new THREE.Color(0xff2f6d), power: 2.6 },
      { az: 2.1, el: 0.03, size: 0.42, color: new THREE.Color(0x27e0ff), power: 2.2 },
      { az: 3.6, el: 0.1, size: 0.6, color: new THREE.Color(0xffa63d), power: 1.7 },
      { az: 5.0, el: 0.02, size: 0.36, color: new THREE.Color(0xb46bff), power: 2.0 },
    ];

    const c = new THREE.Color();
    for (let y = 0; y < H; y++) {
      const v = (y + 0.5) / H;
      const theta = v * Math.PI;
      const dy = Math.cos(theta);
      const sinT = Math.sin(theta);
      for (let x = 0; x < W; x++) {
        const u = (x + 0.5) / W;
        const phi = u * Math.PI * 2;
        const dx = Math.cos(phi) * sinT;
        const dz = Math.sin(phi) * sinT;

        const h = Math.pow(THREE.MathUtils.clamp(dy * 0.5 + 0.5, 0, 1), 0.62);
        c.copy(horizon).lerp(zenith, h);

        const pollution = Math.pow(1 - THREE.MathUtils.clamp(Math.abs(dy) * 2.4, 0, 1), 3);
        c.r += glow.r * pollution * 0.55;
        c.g += glow.g * pollution * 0.55;
        c.b += glow.b * pollution * 0.55;

        // Below the horizon: the street itself, dimmer and warmer.
        if (dy < 0) {
          const t = THREE.MathUtils.clamp(-dy * 1.6, 0, 1);
          c.lerp(ground, t * 0.8);
        }

        for (const lobe of lobes) {
          const lx = Math.cos(lobe.az) * Math.cos(lobe.el);
          const ly = Math.sin(lobe.el);
          const lz = Math.sin(lobe.az) * Math.cos(lobe.el);
          const d = dx * lx + dy * ly + dz * lz;
          const f = Math.pow(Math.max(0, d), 1 / Math.max(lobe.size, 1e-3) * 4) * lobe.power;
          if (f > 0.001) {
            c.r += lobe.color.r * f;
            c.g += lobe.color.g * f;
            c.b += lobe.color.b * f;
          }
        }

        const i = (y * W + x) * 4;
        data[i] = THREE.DataUtils.toHalfFloat(c.r);
        data[i + 1] = THREE.DataUtils.toHalfFloat(c.g);
        data[i + 2] = THREE.DataUtils.toHalfFloat(c.b);
        data[i + 3] = THREE.DataUtils.toHalfFloat(1);
      }
    }

    const source = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
    source.mapping = THREE.EquirectangularReflectionMapping;
    source.colorSpace = THREE.NoColorSpace;
    source.minFilter = THREE.LinearFilter;
    source.magFilter = THREE.LinearFilter;
    source.needsUpdate = true;

    const pmrem = ctx.sys.assets?.pmrem ?? new THREE.PMREMGenerator(ctx.renderer);
    const rt = pmrem.fromEquirectangular(source);

    ctx.scene.environment = rt.texture;
    ctx.scene.environmentIntensity = 1.15;
    this._envRT = rt;
    this._envSource = source;
    this._installedEnv = true;
    ctx.events.emit('effects:environment', rt.texture);
  }

  /* ------------------------------------------------------------------ */

  update(dt, ctx) {
    const weather = ctx.state?.weather ?? {};
    // Two separate things: `rain` is what is falling, `wetness` is what has
    // already landed. The road stays reflective through a lull, so easing the
    // downpour must not dry it. `wetness` falls back to `rain` so a caller that
    // only sets that still behaves as it always did.
    const rain = THREE.MathUtils.clamp(weather.rain ?? 0.85, 0, 1);
    const wetness = THREE.MathUtils.clamp(weather.wetness ?? weather.rain ?? 0.85, 0, 1);

    // Wetness drives how mirror-like the road is and how much the surface moves.
    const u = this.ssr.uniforms;
    u.get('intensity').value = 0.35 + wetness * 0.85;
    u.get('rippleAmount').value = 0.012 + wetness * 0.055;
    u.get('fresnelBase').value = 0.06 + wetness * 0.1;

    // Keep the reflection's off-screen fallback locked to whatever Sky is
    // currently doing, so a time-of-day change carries into the road. Sky owns
    // its own uniform set and is free to rename things, so every read is
    // optional — a missing uniform just leaves the baseline palette in place.
    const su = ctx.sys.sky?.uniforms;
    if (su) {
      if (su.uZenith) u.get('skyZenith').value.copy(su.uZenith.value);
      if (su.uHorizon) u.get('skyHorizon').value.copy(su.uHorizon.value);
      const glow = su.uGlow ?? su.uGlowA ?? su.uGlowB;
      if (glow) {
        u.get('skyGlow').value.copy(glow.value);
        if (su.uGlowA && su.uGlowB) {
          u.get('skyGlow').value.lerp(su.uGlowB.value, 0.5);
        }
      }
      if (su.uGlowStrength) u.get('skyGlowStrength').value = su.uGlowStrength.value;
    }

    // Rain in the air is haze: more veiling glare, slightly softer streaks.
    const lu = this.lens.uniforms;
    lu.get('veilIntensity').value = 0.09 + rain * 0.07;
  }

  resize() {
    // The composer resizes every pass; the DoF/SSAO internal targets follow
    // their own Resolution objects. Nothing to do here.
  }

  dispose() {
    for (const off of this._unsub ?? []) off();
    this._unsub = null;
    this.ssr?.dispose();
    this.dof?.dispose();
    this.motionBlur?.dispose();
    this.lens?.dispose();
    this.preGrade?.dispose();
    this.filmGrade?.dispose();
    this.materials?.dispose();
    if (this._installedEnv && this.ctx?.scene.environment === this._envRT?.texture) {
      this.ctx.scene.environment = null;
    }
    this._envRT?.dispose();
    this._envSource?.dispose();
    this._envRT = null;
    this._envSource = null;
  }
}
