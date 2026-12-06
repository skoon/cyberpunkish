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
    // The post chain is bandwidth-bound, not shader-bound: each full-screen
    // pass moves ~23MB of RGBA16F at 1600x900 and measured ~25ms on integrated
    // graphics. Internal resolution scales every pass at once and is by far the
    // strongest lever here — 0.6 costs ~36% of the bandwidth of 1.0.
    pixelRatio: 0.6,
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
  // `medium` is the 30fps tier on integrated hardware. SSAO and SSR are both
  // off, and that is the point: `NormalPass` is enabled by `ssao || ssr` and is
  // a *whole extra submission of the scene*. Measured at 1600x900, medium
  // submitted 1,343,732 triangles against low's 745,382 for the same geometry —
  // 80% more frame for a 7% bigger scene, and 385 draw calls against 220.
  //
  // Bringing SSR back here means reconstructing view normals from the depth
  // buffer inside SSREffect so the NormalPass is not needed at all. Until then
  // screen-space reflection stays a `high` feature.
  medium: {
    msaa: 0,
    ssao: false,
    shadowMap: 2048,
    pixelRatio: 0.8,
    bloomRes: KernelSize.LARGE,
    bloomLevels: 7,
    bloomRadius: 0.78,
    ssr: false,
    ssrSteps: 0,
    ssrRefine: 0,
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

/** Scratch for reading the renderer's CSS size during a re-tier. */
const _size = new THREE.Vector2();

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
    // PCFSoft is deprecated in three 0.185 (it silently falls back to PCF).
    // VSM looks softer, but three submits every *receiveShadow* mesh to the
    // shadow pass under VSM — not just casters — which is nearly the whole city:
    // it cost 1.70M triangles and 49 draw calls per frame for the softness.
    // See WebGLShadowMap.renderObject in three.module.js.
    renderer.shadowMap.type = THREE.PCFShadowMap;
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

    // Built regardless of preset, then added to the chain only when the preset
    // wants it. Zeroing its opacity is not enough — the shader still runs, and
    // with `normalPass` disabled it samples a dead buffer to compute a result
    // that gets multiplied by zero. Measured at 18ms on integrated graphics.
    this._ssao = new SSAOEffect(ctx.camera, normalPass.texture, {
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
    this._applySsao(preset);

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

    // Kept on the instance, not in `effects`, so the preset decides whether it
    // is in the chain. It is a CONVOLUTION effect, so it costs a whole extra
    // full-screen pass — measured at 32ms on integrated graphics, the single
    // most expensive item in the chain — which is exactly what `chroma: false`
    // is meant to avoid.
    this._chroma = new ChromaticAberrationEffect({
      offset: new THREE.Vector2(0.00052, 0.00028),
      radialModulation: true,
      modulationOffset: 0.42,
    });
    this._applyChroma(preset);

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

  /** Honour `preset.chroma`; the effect is retained either way, never disposed. */
  _applyChroma(preset) {
    if (preset.chroma) this.effects.chromaticAberration = this._chroma;
    else delete this.effects.chromaticAberration;
  }

  /** Honour `preset.ssao`; retained either way so a re-tier can add it back. */
  _applySsao(preset) {
    if (preset.ssao) this.effects.ssao = this._ssao;
    else delete this.effects.ssao;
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

    // The composer allocates its render targets from the drawing buffer, so
    // changing the pixel ratio without resizing it leaves every post pass at
    // the old resolution — the preset's `pixelRatio` would then do nothing
    // until the window happened to be resized.
    this.renderer.getSize(_size);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, preset.pixelRatio));
    this.composer.setSize(_size.width, _size.height);

    this.composer.multisampling = preset.msaa;
    this.normalPass.enabled = preset.ssao || preset.ssr;
    this._applySsao(preset);
    this.effects.bloom.mipmapBlurPass.radius = preset.bloomRadius;
    this._applyChroma(preset);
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

  /**
   * Median cost of one full pipeline render, in ms.
   *
   * Sampling requestAnimationFrame deltas cannot do this: they are quantised to
   * the display interval, so at 60Hz every measurement lands on a multiple of
   * 16.67ms and anything cheaper than a refresh is invisible. Rendering
   * back-to-back and forcing a GPU sync with finish() measures the actual work
   * instead, with no vsync involved.
   *
   * It renders off the normal loop by design — that is the point — so it stays
   * here in the system that owns render(), per ARCHITECTURE hard rule 3.
   *
   * @param {number} samples Renders to time. Frames are ~150ms on weak
   *   hardware, so keep this small.
   */
  measureFrameMs(samples = 5) {
    const gl = this.renderer.getContext();
    const dt = 1 / 60;
    const px = new Uint8Array(4);
    // gl.finish() is NOT a reliable sync here: Chrome runs WebGL in a separate
    // process, so it can return once the command buffer round-trips rather than
    // once the GPU has finished. It reported 7ms for a frame measured at 108ms.
    // Reading a single pixel back forces the pipeline to actually complete.
    const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);

    // Discard one: a chain rebuild leaves shaders to compile and buffers to
    // reallocate, and that cost is not what we are measuring.
    this.composer.render(dt);
    sync();

    const out = [];
    for (let i = 0; i < samples; i++) {
      const t0 = performance.now();
      this.composer.render(dt);
      sync();
      out.push(performance.now() - t0);
    }
    out.sort((a, b) => a - b);
    return out[out.length >> 1];
  }

  dispose() {
    for (const p of this._passes) { p.setEffects([]); p.dispose(); }
    this._passes.length = 0;
    for (const e of Object.values(this.effects)) e?.dispose?.();
    this.effects = {};
    // Retained outside `effects` whenever their preset flag is off, so they
    // would otherwise escape the sweep above.
    this._chroma?.dispose();
    this._ssao?.dispose();
    this._chroma = null;
    this._ssao = null;
    this.composer?.dispose();
    this.renderer?.dispose();
  }
}
