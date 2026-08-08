import * as THREE from 'three';
import {
  EffectComposer,
  RenderPass,
  EffectPass,
  NormalPass,
  BloomEffect,
  SMAAEffect,
  SMAAPreset,
  FXAAEffect,
  SSAOEffect,
  ToneMappingEffect,
  ToneMappingMode,
  ChromaticAberrationEffect,
  VignetteEffect,
  NoiseEffect,
  BlendFunction,
  KernelSize,
  EffectAttribute,
} from 'postprocessing';
import { System } from './Engine.js';

/**
 * Quality presets. Every post effect in the chain is gated by one of these
 * flags — the target hardware is an integrated GPU (Vega 8 class), so anything
 * that costs a full-screen pass has to be able to switch off.
 *
 * `bloomRes` is kept for compatibility with callers that read it; mipmap bloom
 * ignores kernelSize and uses `bloomLevels` / `bloomRadius` instead.
 */
export const QUALITY = {
  low: {
    msaa: 0,
    ssao: false,
    shadowMap: 1024,
    pixelRatio: 1.0,
    bloomRes: KernelSize.MEDIUM,
    bloomLevels: 6,
    bloomRadius: 0.72,
    ssr: false,
    ssrSteps: 0,
    ssrRefine: 0,
    ssrBlur: 0,
    dof: false,
    motionBlur: false,
    motionBlurSamples: 0,
    chroma: false,
    grain: true,
    lensTaps: 5,
    aa: 'fxaa',
  },
  medium: {
    msaa: 0,
    ssao: true,
    shadowMap: 2048,
    pixelRatio: 1.0,
    bloomRes: KernelSize.LARGE,
    bloomLevels: 7,
    bloomRadius: 0.78,
    ssr: true,
    ssrSteps: 14,
    ssrRefine: 3,
    ssrBlur: 0,
    dof: false,
    motionBlur: true,
    motionBlurSamples: 6,
    chroma: true,
    grain: true,
    lensTaps: 6,
    aa: 'fxaa',
  },
  high: {
    msaa: 0,
    ssao: true,
    shadowMap: 4096,
    pixelRatio: 1.0,
    bloomRes: KernelSize.HUGE,
    bloomLevels: 8,
    bloomRadius: 0.84,
    ssr: true,
    ssrSteps: 20,
    ssrRefine: 4,
    ssrBlur: 1,
    dof: true,
    motionBlur: true,
    motionBlurSamples: 8,
    chroma: true,
    grain: true,
    lensTaps: 7,
    aa: 'smaa',
  },
  ultra: {
    msaa: 2,
    ssao: true,
    shadowMap: 4096,
    pixelRatio: 1.5,
    bloomRes: KernelSize.HUGE,
    bloomLevels: 9,
    bloomRadius: 0.86,
    ssr: true,
    ssrSteps: 28,
    ssrRefine: 5,
    ssrBlur: 1,
    dof: true,
    motionBlur: true,
    motionBlurSamples: 10,
    chroma: true,
    grain: true,
    lensTaps: 8,
    aa: 'smaa',
  },
};

/**
 * Declared position of every effect in the chain. Lower runs earlier.
 *
 *  - reflections and blurs run on raw linear HDR, before bloom, so that neon
 *    smeared across the wet road blooms exactly like the sign that cast it;
 *  - lens artefacts are injected before tone mapping so they clip and roll off
 *    through the same curve as the rest of the frame;
 *  - the grade brackets tone mapping: scene-referred trims before, print-style
 *    lift/gamma/gain after.
 *
 * Effects registered by other systems without an explicit slot land at 55 —
 * after bloom, before tone mapping — which is where they have always landed.
 */
export const EFFECT_SLOT = {
  ssao: 10,
  ssr: 20,
  dof: 30,
  motionBlur: 40,
  bloom: 50,
  preGrade: 58,
  lens: 62,
  toneMapping: 70,
  grade: 74,
  vignette: 80,
  noise: 84,
  chromaticAberration: 88,
  smaa: 95,
  fxaa: 95,
};

const DEFAULT_SLOT = 55;

/**
 * Owns the WebGLRenderer and the full post chain. Rendering is driven by the
 * Engine loop (render() is called after all updates), never by the systems.
 */
export class Renderer extends System {
  static id = 'renderer';
  order = 5;

  constructor({ quality } = {}) {
    super();
    this.qualityKey = quality ?? null;
    this.effects = {};
    /** @type {Record<string, number>} */
    this.slots = { ...EFFECT_SLOT };
    this._passes = [];
  }

  async init(ctx) {
    this.ctx = ctx;
    // Respect the gameplay blackboard unless the caller forced a quality.
    this.qualityKey = this.qualityKey ?? ctx.state?.quality ?? 'high';
    if (!QUALITY[this.qualityKey]) this.qualityKey = 'high';
    if (ctx.state) ctx.state.quality = this.qualityKey;
    const preset = QUALITY[this.qualityKey];
    this.preset = preset;

    const renderer = new THREE.WebGLRenderer({
      canvas: ctx.canvas,
      antialias: false, // handled by SMAA / composer MSAA
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, preset.pixelRatio));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Tone mapping happens in the composer so bloom operates on linear HDR.
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = true;
    // PCFSoft is deprecated in three 0.185; VSM gives softer contact shadows
    // which suit long, low moonlight far better than hard PCF anyway.
    renderer.shadowMap.type = THREE.VSMShadowMap;
    renderer.shadowMap.autoUpdate = true;
    renderer.info.autoReset = false;
    this.renderer = renderer;
    ctx.renderer = renderer;

    const composer = new EffectComposer(renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: preset.msaa,
    });
    this.composer = composer;
    ctx.composer = composer;

    const renderPass = new RenderPass(ctx.scene, ctx.camera);
    composer.addPass(renderPass);
    this.renderPass = renderPass;

    // Normal buffer feeds SSAO and the screen-space reflections. Kept alive
    // whenever either of them is on; it is a full extra scene submission so it
    // switches off completely on low.
    const normalPass = new NormalPass(ctx.scene, ctx.camera);
    normalPass.enabled = preset.ssao || preset.ssr;
    composer.addPass(normalPass);
    this.normalPass = normalPass;

    if (preset.ssao) {
      this.effects.ssao = new SSAOEffect(ctx.camera, normalPass.texture, {
        blendFunction: BlendFunction.MULTIPLY,
        samples: 16,
        rings: 4,
        // Contact shadow under kerbs, awnings and doorways rather than a global
        // dirt wash — the grade already supplies the overall darkness.
        distanceThreshold: 0.6,
        distanceFalloff: 0.15,
        rangeThreshold: 0.0012,
        rangeFalloff: 0.006,
        luminanceInfluence: 0.55,
        radius: 0.06,
        intensity: 1.5,
        bias: 0.035,
        worldDistanceThreshold: 45,
        worldDistanceFalloff: 10,
        worldProximityThreshold: 6,
        worldProximityFalloff: 2,
        resolutionScale: 0.5,
      });
    }

    // Neon signage is the whole look. The threshold sits just above the level a
    // lit-but-not-emissive surface reaches, so diffuse concrete stays put while
    // anything with emissiveIntensity > 1 blows out and smears.
    this.effects.bloom = new BloomEffect({
      blendFunction: BlendFunction.ADD,
      luminanceThreshold: 0.28,
      luminanceSmoothing: 0.45,
      intensity: 1.9,
      kernelSize: preset.bloomRes,
      mipmapBlur: true,
      levels: preset.bloomLevels,
      radius: preset.bloomRadius,
    });

    this.effects.chromaticAberration = new ChromaticAberrationEffect({
      offset: new THREE.Vector2(0.00052, 0.00028),
      radialModulation: true,
      modulationOffset: 0.42,
    });

    // Restrained: the grade already darkens the corners, this only shapes them.
    this.effects.vignette = new VignetteEffect({
      offset: 0.32,
      darkness: 0.5,
    });

    this.effects.noise = new NoiseEffect({
      blendFunction: BlendFunction.OVERLAY,
      premultiply: true,
    });
    this.effects.noise.blendMode.opacity.value = 0.042;

    this.effects.toneMapping = new ToneMappingEffect({
      mode: ToneMappingMode.AGX,
      resolution: 256,
    });

    this._makeAntiAliasing(preset);

    this._rebuildEffectChain(ctx);

    ctx.events.emit('renderer:ready', this);
  }

  _makeAntiAliasing(preset) {
    if (preset.aa === 'smaa') {
      this.effects.smaa = this.effects.smaa ?? new SMAAEffect({ preset: SMAAPreset.HIGH });
      if (this.effects.fxaa) { this.effects.fxaa.dispose(); delete this.effects.fxaa; }
    } else {
      this.effects.fxaa = this.effects.fxaa ?? new FXAAEffect();
      if (this.effects.smaa) { this.effects.smaa.dispose(); delete this.effects.smaa; }
    }
  }

  /**
   * Effects are re-collected into passes whenever the set changes, so other
   * systems can register their own effects during init via addEffect().
   *
   * Convolution effects (chromatic aberration, depth of field, god rays) each
   * sample neighbouring texels, so postprocessing refuses to merge them into a
   * shared fullscreen shader. We batch runs of mergeable effects and give every
   * convolution effect a pass of its own, preserving declared order.
   */
  _rebuildEffectChain(ctx) {
    for (const p of this._passes) {
      this.composer.removePass(p);
      // EffectPass.dispose() also disposes the effects it holds, which would
      // destroy effects we are about to re-add. Detach them first; that still
      // unhooks the 'change' listeners the pass installed.
      p.setEffects([]);
      p.dispose();
    }
    this._passes.length = 0;

    const ordered = Object.entries(this.effects)
      .filter(([, e]) => Boolean(e))
      .map(([k, e]) => ({ key: k, effect: e, slot: this.slots[k] ?? DEFAULT_SLOT }))
      .sort((a, b) => a.slot - b.slot)
      .map((e) => e.effect);

    const isConvolution = (e) =>
      (e.getAttributes() & EffectAttribute.CONVOLUTION) !== 0;

    let batch = [];
    const flush = () => {
      if (!batch.length) return;
      const pass = new EffectPass(ctx.camera, ...batch);
      this.composer.addPass(pass);
      this._passes.push(pass);
      batch = [];
    };

    for (const e of ordered) {
      if (isConvolution(e)) {
        flush();
        const pass = new EffectPass(ctx.camera, e);
        this.composer.addPass(pass);
        this._passes.push(pass);
      } else {
        batch.push(e);
      }
    }
    flush();

    // Handle for the diagnostics harness: toggling `.enabled` on this switches
    // the entire post chain, which is what "frame time without post" means.
    if (!this.mainEffectPass) {
      const self = this;
      this.mainEffectPass = {
        get enabled() { return self._passes.every((p) => p.enabled); },
        set enabled(v) { for (const p of self._passes) p.enabled = v; },
      };
    }
  }

  /**
   * Register an extra postprocessing Effect; rebuilds the merged pass.
   * `slot` decides where it lands in the chain — see EFFECT_SLOT. Effects
   * without one run after bloom and before tone mapping, on linear HDR.
   */
  addEffect(key, effect, ctx, { slot } = {}) {
    this.effects[key] = effect;
    if (slot !== undefined) this.slots[key] = slot;
    this._rebuildEffectChain(ctx ?? this.ctx);
    return effect;
  }

  /** Batch form of addEffect — one chain rebuild for the whole set. */
  addEffects(map, ctx, slots = {}) {
    for (const [key, effect] of Object.entries(map)) {
      if (!effect) continue;
      this.effects[key] = effect;
      if (slots[key] !== undefined) this.slots[key] = slots[key];
    }
    this._rebuildEffectChain(ctx ?? this.ctx);
  }

  /** Remove a previously registered effect without disposing it. */
  removeEffect(key, ctx) {
    if (!this.effects[key]) return;
    delete this.effects[key];
    this._rebuildEffectChain(ctx ?? this.ctx);
  }

  setQuality(key, ctx = this.ctx) {
    const preset = QUALITY[key];
    if (!preset || key === this.qualityKey) return;
    this.qualityKey = key;
    this.preset = preset;
    if (ctx?.state) ctx.state.quality = key;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, preset.pixelRatio));
    this.composer.multisampling = preset.msaa;
    this.normalPass.enabled = preset.ssao || preset.ssr;
    if (this.effects.ssao) this.effects.ssao.blendMode.opacity.value = preset.ssao ? 1 : 0;
    this.effects.bloom.mipmapBlurPass.radius = preset.bloomRadius;
    this._makeAntiAliasing(preset);
    this._rebuildEffectChain(ctx);
    // Effects owns the rest of the chain and re-tiers itself off this event.
    ctx.events.emit('renderer:quality', key);
  }

  resize(w, h) {
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  }

  render(dt) {
    this.renderer.info.reset();
    this.composer.render(dt);
  }

  dispose() {
    for (const p of this._passes) { p.setEffects([]); p.dispose(); }
    this._passes.length = 0;
    for (const e of Object.values(this.effects)) e?.dispose?.();
    this.effects = {};
    this.composer?.dispose();
    this.renderer?.dispose();
  }
}
