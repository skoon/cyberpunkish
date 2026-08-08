import * as THREE from 'three';
import { Effect, EffectAttribute, BlendFunction } from 'postprocessing';

/**
 * Camera-velocity motion blur by depth reprojection.
 *
 * Every pixel's world position is reconstructed from the depth buffer and
 * re-projected through last frame's view-projection matrix; the screen-space
 * delta is the velocity. No velocity buffer, no extra scene submission — one
 * fullscreen pass and a handful of taps.
 *
 * Because the velocity is literally "how far this pixel moved since the last
 * frame", the blur length is automatically shutter-correct at any framerate.
 * Moving objects on a static camera do not smear (that would need a real
 * velocity G-buffer, which costs another scene pass we cannot afford here).
 */
const fragment = /* glsl */ `
uniform mat4 inverseViewProjection;
uniform mat4 previousViewProjection;
uniform float velocityScale;
uniform float maxVelocity;

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 world = inverseViewProjection * clip;
  world /= world.w;

  vec4 prevClip = previousViewProjection * world;
  if (prevClip.w <= 0.0) { outputColor = inputColor; return; }
  vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;

  vec2 velocity = (uv - prevUv) * velocityScale;
  float len = length(velocity);
  // Below a quarter of a pixel there is nothing to blur and everything to lose.
  if (len < 0.0004) { outputColor = inputColor; return; }
  velocity *= min(len, maxVelocity) / len;

  vec4 sum = inputColor;
  for (int i = 1; i < MB_SAMPLES; i++) {
    float f = float(i) / float(MB_SAMPLES - 1) - 0.5;
    sum += texture2D(inputBuffer, clamp(uv + velocity * f, vec2(0.0), vec2(1.0)));
  }
  outputColor = sum / float(MB_SAMPLES);
}
`;

export class MotionBlurEffect extends Effect {
  constructor(camera, { samples = 8, intensity = 0.55, maxVelocity = 0.055 } = {}) {
    super('MotionBlurEffect', fragment, {
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      blendFunction: BlendFunction.SRC,
      defines: new Map([['MB_SAMPLES', String(Math.max(2, samples | 0))]]),
      uniforms: new Map([
        ['inverseViewProjection', new THREE.Uniform(new THREE.Matrix4())],
        ['previousViewProjection', new THREE.Uniform(new THREE.Matrix4())],
        ['velocityScale', new THREE.Uniform(intensity)],
        ['maxVelocity', new THREE.Uniform(maxVelocity)],
      ]),
    });

    this.camera = camera;
    this._viewProjection = new THREE.Matrix4();
    this._previous = new THREE.Matrix4();
    this._primed = false;
  }

  set mainCamera(value) {
    this.camera = value;
    this._primed = false;
  }

  setSamples(samples) {
    this.defines.set('MB_SAMPLES', String(Math.max(2, samples | 0)));
    this.setChanged();
  }

  update() {
    const cam = this.camera;
    if (!cam) return;
    const vp = this._viewProjection.multiplyMatrices(
      cam.projectionMatrix,
      cam.matrixWorldInverse,
    );
    // First frame (and after a teleport) has no history: blur against itself.
    if (!this._primed) { this._previous.copy(vp); this._primed = true; }
    this.uniforms.get('inverseViewProjection').value.copy(vp).invert();
    this.uniforms.get('previousViewProjection').value.copy(this._previous);
    this._previous.copy(vp);
  }

  /** Drop the motion history — call on teleport/respawn to avoid a smear. */
  reset() {
    this._primed = false;
  }
}
