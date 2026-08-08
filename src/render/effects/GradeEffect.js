import * as THREE from 'three';
import { Effect, BlendFunction } from 'postprocessing';

/* ------------------------------------------------------------------ */
/* Scene-referred trim — runs before AgX, on unbounded linear HDR.      */
/* ------------------------------------------------------------------ */

/**
 * Exposure, white balance and the atmospheric floor.
 *
 * The floor is the important one: a night city rendered with two weak lights
 * bottoms out at literally zero, and AgX maps zero to zero, so the road reads
 * as a hole punched in the frame. Real lenses never see zero — there is always
 * a little veiling glare and airlight. A tiny additive floor, tinted the same
 * cold blue as the fog, is what turns "black polygon" into "dark wet street".
 */
const preFragment = /* glsl */ `
uniform float exposure;
uniform vec3 whiteBalance;
uniform vec3 atmosphereFloor;
uniform float highlightSaturation;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = max(inputColor.rgb, 0.0) * exposure * whiteBalance;

  // AgX desaturates its shoulder hard. Pre-boosting chroma where the signal is
  // already hot is what keeps neon reading as neon instead of hot white.
  float l = dot(c, vec3(0.2125, 0.7154, 0.0721));
  float hot = clamp(l * 0.5, 0.0, 1.0);
  c = mix(c, vec3(l) + (c - vec3(l)) * highlightSaturation, hot);

  // Radial falloff so the floor doesn't flatten the centre of frame.
  vec2 d = uv - 0.5;
  float radial = 1.0 - dot(d, d) * 0.85;
  outputColor = vec4(c + atmosphereFloor * radial, inputColor.a);
}
`;

export class PreGradeEffect extends Effect {
  constructor({
    exposure = 1.0,
    whiteBalance = new THREE.Vector3(1, 1, 1),
    atmosphereFloor = new THREE.Vector3(0.004, 0.006, 0.012),
    highlightSaturation = 1.25,
  } = {}) {
    super('PreGradeEffect', preFragment, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map([
        ['exposure', new THREE.Uniform(exposure)],
        ['whiteBalance', new THREE.Uniform(whiteBalance)],
        ['atmosphereFloor', new THREE.Uniform(atmosphereFloor)],
        ['highlightSaturation', new THREE.Uniform(highlightSaturation)],
      ]),
    });
  }

  get exposure() { return this.uniforms.get('exposure').value; }
  set exposure(v) { this.uniforms.get('exposure').value = v; }
}

/* ------------------------------------------------------------------ */
/* Display-referred grade — runs after AgX, on linear [0,1].           */
/* ------------------------------------------------------------------ */

/**
 * The film print. Everything here is done in a ~gamma-2.2 working space, which
 * is where lift/gamma/gain behave the way a colourist expects: lift moves the
 * toe without touching the highlights, gain moves the highlights without
 * crushing the toe.
 *
 * The look: crushed-but-lifted blacks with a cold teal cast, neutral mids,
 * sodium-warm highlights, an S-curve for contrast, and a saturation curve that
 * pushes chroma back into the top end where AgX took it out.
 */
const postFragment = /* glsl */ `
uniform vec3 lift;
uniform vec3 gamma;
uniform vec3 gain;
uniform vec3 shadowTint;
uniform vec3 highlightTint;
uniform float toneBalance;
uniform float contrast;
uniform float pivotExponent;
uniform float saturation;
uniform float highlightSaturationBoost;
uniform float blackPoint;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = clamp(inputColor.rgb, 0.0, 1.0);

  // Into a perceptual working space where lift/gamma/gain behave.
  c = pow(c, vec3(1.0 / 2.2));

  // Lift / gamma / gain, with the pivot warp folded into the gamma exponent so
  // the S-curve below can sit on a plain 0.5 midpoint.
  c = clamp(c * gain + lift, 0.0, 1.0);
  c = pow(max(c, 0.0), gamma * pivotExponent);

  // Filmic S. Cheap, monotonic, and pivoted wherever pivotExponent put it.
  c = mix(c, c * c * (3.0 - 2.0 * c), contrast);
  c = pow(max(c, 0.0), vec3(1.0 / pivotExponent));

  float l = dot(c, vec3(0.2125, 0.7154, 0.0721));

  // Split tone: cold in the toe, warm in the shoulder, crossing at toneBalance.
  float shadowW = 1.0 - smoothstep(0.0, toneBalance, l);
  float highW = smoothstep(toneBalance, 1.0, l);
  c += shadowTint * shadowW;
  c += highlightTint * highW;

  // Saturation, with extra chroma where AgX flattened it.
  float sat = saturation + highlightSaturationBoost * highW;
  l = dot(c, vec3(0.2125, 0.7154, 0.0721));
  c = vec3(l) + (c - vec3(l)) * sat;

  // Cinematic toe: nothing in the frame is allowed to be pure black.
  c = mix(vec3(blackPoint), vec3(1.0), clamp(c, 0.0, 1.0));

  outputColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(2.2)), inputColor.a);
}
`;

export class FilmGradeEffect extends Effect {
  constructor({
    lift = new THREE.Vector3(0.0, 0.004, 0.014),
    gamma = new THREE.Vector3(1.02, 1.0, 0.97),
    gain = new THREE.Vector3(1.03, 1.0, 0.99),
    shadowTint = new THREE.Vector3(-0.012, 0.004, 0.028),
    highlightTint = new THREE.Vector3(0.03, 0.012, -0.012),
    toneBalance = 0.42,
    contrast = 0.18,
    // Midpoint of the S-curve in display space; < 0.5 protects the deep toe of
    // a night frame from being crushed further.
    contrastPivot = 0.38,
    saturation = 1.12,
    highlightSaturationBoost = 0.22,
    blackPoint = 0.012,
  } = {}) {
    super('FilmGradeEffect', postFragment, {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map([
        ['lift', new THREE.Uniform(lift)],
        ['gamma', new THREE.Uniform(gamma)],
        ['gain', new THREE.Uniform(gain)],
        ['shadowTint', new THREE.Uniform(shadowTint)],
        ['highlightTint', new THREE.Uniform(highlightTint)],
        ['toneBalance', new THREE.Uniform(toneBalance)],
        ['contrast', new THREE.Uniform(contrast)],
        ['pivotExponent', new THREE.Uniform(Math.log(0.5) / Math.log(contrastPivot))],
        ['saturation', new THREE.Uniform(saturation)],
        ['highlightSaturationBoost', new THREE.Uniform(highlightSaturationBoost)],
        ['blackPoint', new THREE.Uniform(blackPoint)],
      ]),
    });
  }

  /** Apply a partial set of grade values — handy for mood transitions. */
  set(values = {}) {
    for (const [k, v] of Object.entries(values)) {
      if (k === 'contrastPivot') {
        this.uniforms.get('pivotExponent').value = Math.log(0.5) / Math.log(v);
        continue;
      }
      const u = this.uniforms.get(k);
      if (!u) continue;
      if (typeof v === 'number') u.value = v;
      else u.value.copy(v);
    }
  }
}
