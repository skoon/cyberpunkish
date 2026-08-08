import * as THREE from 'three';
import { Effect, BlendFunction } from 'postprocessing';

/**
 * Cinematic lens artefacts, all driven off the bloom buffer.
 *
 * Three things happen here, and they are all additive on linear HDR *before*
 * tone mapping so they roll off through the same curve as everything else:
 *
 *  - **Anamorphic streaks.** Quadratically-spaced horizontal taps of the bloom
 *    texture produce the blue horizontal flare bar that a 2x squeeze lens puts
 *    across every practical light. It is the single most "shot on a camera"
 *    artefact available and it costs ~16 taps of an already-downsampled buffer.
 *  - **Lens dirt.** The bloom modulated by a smudge/dust texture, so the glow
 *    around a sign lights up the grime on the front element instead of being a
 *    clean mathematical halo.
 *  - **Veiling glare.** A flat, cool-tinted fraction of the bloom laid over the
 *    whole frame. This is what stops the shadows reading as digital black.
 *
 * Sampling a texture other than `inputBuffer` at an offset is safe inside a
 * merged EffectPass, so despite the tap count this is not a CONVOLUTION effect
 * and shares a pass with the grade and tone mapping.
 */
const fragment = /* glsl */ `
uniform sampler2D bloomTexture;
uniform sampler2D dirtTexture;
uniform vec3 streakTint;
uniform vec3 veilTint;
uniform float streakIntensity;
uniform float streakLength;
uniform float dirtIntensity;
uniform float veilIntensity;
uniform float dirtScale;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 bloomHere = texture2D(bloomTexture, uv).rgb;

  vec3 streak = vec3(0.0);
  float weightSum = 0.0;
  for (int i = 1; i <= LENS_STREAK_TAPS; i++) {
    float fi = float(i);
    // Quadratic spacing: dense near the source, long reach at the tips.
    float o = fi * fi * streakLength / float(LENS_STREAK_TAPS * LENS_STREAK_TAPS);
    float w = 1.0 / (1.0 + fi * 0.85);
    streak += (texture2D(bloomTexture, uv + vec2(o, 0.0)).rgb
             + texture2D(bloomTexture, uv - vec2(o, 0.0)).rgb) * w;
    weightSum += 2.0 * w;
  }
  streak /= max(weightSum, 1e-4);

  vec3 dirt = texture2D(dirtTexture, (uv - 0.5) * vec2(aspect, 1.0) * dirtScale + 0.5).rgb;

  vec3 add = streak * streakTint * streakIntensity;
  add += bloomHere * dirt * dirtIntensity;
  add += bloomHere * veilTint * veilIntensity;

  outputColor = vec4(add, inputColor.a);
}
`;

export class LensEffect extends Effect {
  constructor({
    bloomTexture = null,
    dirtTexture = null,
    taps = 7,
    streakIntensity = 0.5,
    streakLength = 0.38,
    streakTint = new THREE.Vector3(0.42, 0.72, 1.25),
    dirtIntensity = 0.55,
    veilIntensity = 0.14,
    veilTint = new THREE.Vector3(0.72, 0.86, 1.15),
    dirtScale = 1.0,
  } = {}) {
    super('LensEffect', fragment, {
      blendFunction: BlendFunction.ADD,
      defines: new Map([['LENS_STREAK_TAPS', String(Math.max(1, taps | 0))]]),
      uniforms: new Map([
        ['bloomTexture', new THREE.Uniform(bloomTexture)],
        ['dirtTexture', new THREE.Uniform(dirtTexture)],
        ['streakTint', new THREE.Uniform(streakTint)],
        ['veilTint', new THREE.Uniform(veilTint)],
        ['streakIntensity', new THREE.Uniform(streakIntensity)],
        ['streakLength', new THREE.Uniform(streakLength)],
        ['dirtIntensity', new THREE.Uniform(dirtIntensity)],
        ['veilIntensity', new THREE.Uniform(veilIntensity)],
        ['dirtScale', new THREE.Uniform(dirtScale)],
      ]),
    });
  }

  setTaps(taps) {
    this.defines.set('LENS_STREAK_TAPS', String(Math.max(1, taps | 0)));
    this.setChanged();
  }

  set bloomTexture(value) { this.uniforms.get('bloomTexture').value = value; }
  set dirtTexture(value) { this.uniforms.get('dirtTexture').value = value; }
}
