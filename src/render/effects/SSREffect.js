import * as THREE from 'three';
import { Effect, EffectAttribute, BlendFunction } from 'postprocessing';

/**
 * Screen-space reflections, hand-rolled.
 *
 * postprocessing 6.39 ships no SSR of any kind (checked against the installed
 * build's exports: BloomEffect, SSAOEffect, DepthOfFieldEffect … and nothing
 * reflective), so this is a view-space ray march over the depth buffer using
 * the NormalPass output for surface orientation.
 *
 * Deliberate restriction: only upward-facing surfaces reflect. The frame has no
 * roughness/metalness G-buffer, so there is no way to tell wet asphalt from dry
 * concrete on a wall — but "the normal points at the sky" is a near-perfect
 * proxy for "this is a puddle, a wet road or a wet roof", which is the entire
 * cyberpunk money shot. It also lets every other pixel exit the shader on the
 * third instruction, which is what makes the march affordable on an iGPU.
 *
 * Rays that leave the screen or run out of steps fall back to an analytic
 * night-sky lobe matching Sky.js, so the road always picks up the magenta
 * light-pollution band instead of going pure black.
 */
const fragment = /* glsl */ `
uniform sampler2D normalBuffer;
uniform mat4 projection;
uniform mat4 inverseProjection;
uniform mat3 viewToWorldRot;
uniform mat3 worldToViewRot;
uniform vec3 cameraOrigin;

uniform vec3 skyZenith;
uniform vec3 skyHorizon;
uniform vec3 skyGlow;
uniform float skyGlowStrength;

uniform float intensity;
uniform float maxDistance;
uniform float thickness;
uniform float rippleScale;
uniform float rippleAmount;
uniform float envAmount;
uniform float fresnelBase;
uniform float clampMax;
uniform float upperNormalCut;

float ssrHash(const in vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

vec3 ssrViewPos(const in vec2 uv, const in float d) {
  vec4 clip = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 v = inverseProjection * clip;
  return v.xyz / v.w;
}

/* Matches the Sky dome gradient closely enough that a reflection of off-screen
   sky is indistinguishable from a reflection of on-screen sky. */
vec3 ssrSkyLobe(const in vec3 dir) {
  float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 col = mix(skyHorizon, skyZenith, pow(h, 0.62));
  float pollution = pow(1.0 - clamp(abs(dir.y) * 2.4, 0.0, 1.0), 3.0);
  return col + skyGlow * pollution * skyGlowStrength;
}

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  outputColor = vec4(0.0, 0.0, 0.0, 1.0);
  if (depth > 0.99995) return;

  vec4 nTexel = texture2D(normalBuffer, uv);
  vec3 n = nTexel.xyz * 2.0 - 1.0;
  float nLen = length(n);
  if (nLen < 0.25) return;
  n /= nLen;

  vec3 worldNormal = normalize(viewToWorldRot * n);
  float up = smoothstep(upperNormalCut, upperNormalCut + 0.34, worldNormal.y);
  if (up < 0.004) return;

  vec3 P = ssrViewPos(uv, depth);
  float viewDist = length(P);
  float distFade = 1.0 - smoothstep(maxDistance * 0.75, maxDistance * 2.0, viewDist);
  if (distFade < 0.004) return;

  /* Wetness: a slow cross-ripple in world XZ perturbs the mirror so neon
     wobbles down the road instead of sitting there like a chrome plate. */
  vec3 worldPos = cameraOrigin + viewToWorldRot * P;
  vec2 rp = worldPos.xz * rippleScale;
  vec2 ripple = vec2(
    sin(rp.x * 1.9 + time * 1.25) + sin(rp.y * 3.3 - time * 0.85),
    sin(rp.y * 2.4 - time * 1.05) + sin(rp.x * 4.1 + time * 0.65)
  ) * 0.5;
  // Ripples flatten out with distance or they alias into a shimmering mess.
  float rippleFade = 1.0 - smoothstep(12.0, 70.0, viewDist);
  vec3 vn = normalize(n + worldToViewRot * vec3(ripple.x, 0.0, ripple.y) * rippleAmount * up * rippleFade);

  vec3 V = normalize(P);
  vec3 R = normalize(reflect(V, vn));

  float cosT = clamp(dot(-V, vn), 0.0, 1.0);
  float fresnel = fresnelBase + (1.0 - fresnelBase) * pow(1.0 - cosT, 5.0);

  // Push off the surface, scaled with distance so distant grazing rays don't
  // immediately re-intersect the plane they started on.
  vec3 origin = P + vn * (0.03 + viewDist * 0.006);

  float stepLen = maxDistance / float(SSR_STEPS);
  float jitter = ssrHash(gl_FragCoord.xy + vec2(time * 53.0, time * 31.0));
  float t = stepLen * (0.4 + jitter * 0.6);
  float prevT = 0.0;
  float hit = 0.0;
  vec2 hitUv = uv;

  for (int i = 0; i < SSR_STEPS; i++) {
    vec3 sp = origin + R * t;
    vec4 clip = projection * vec4(sp, 1.0);
    if (clip.w <= 0.0) break;
    vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) break;

    float sceneZ = getViewZ(readDepth(suv));
    float diff = sceneZ - sp.z;
    if (diff > 0.0 && diff < thickness + t * 0.05) {
      hit = 1.0;
      hitUv = suv;
      break;
    }
    prevT = t;
    t += stepLen * (1.0 + float(i) * 0.18);
  }

  if (hit > 0.5) {
    float lo = prevT;
    float hi = t;
    for (int j = 0; j < SSR_REFINE; j++) {
      float mid = (lo + hi) * 0.5;
      vec3 sp = origin + R * mid;
      vec4 clip = projection * vec4(sp, 1.0);
      vec2 suv = clip.xy / clip.w * 0.5 + 0.5;
      if (getViewZ(readDepth(suv)) - sp.z > 0.0) { hi = mid; hitUv = suv; } else { lo = mid; }
    }
  }

  vec3 reflected = vec3(0.0);
  float edge = 0.0;
  if (hit > 0.5) {
    vec2 fade = smoothstep(vec2(0.0), vec2(0.09), hitUv)
              * (1.0 - smoothstep(vec2(0.91), vec2(1.0), hitUv));
    edge = fade.x * fade.y;
    reflected = texture2D(inputBuffer, hitUv).rgb;
    #if SSR_BLUR > 0
    // Rough-surface approximation: the further the ray travelled, the wider the
    // cone it should have integrated over.
    vec2 o = texelSize * (1.0 + clamp(t / maxDistance, 0.0, 1.0) * 6.0);
    reflected += texture2D(inputBuffer, hitUv + o).rgb;
    reflected += texture2D(inputBuffer, hitUv - o).rgb;
    reflected += texture2D(inputBuffer, hitUv + vec2(o.x, -o.y)).rgb;
    reflected += texture2D(inputBuffer, hitUv + vec2(-o.x, o.y)).rgb;
    reflected *= 0.2;
    #endif
    reflected = min(reflected, vec3(clampMax));
  }

  vec3 env = ssrSkyLobe(normalize(viewToWorldRot * R)) * envAmount;
  vec3 result = mix(env, reflected, hit * edge);

  outputColor = vec4(result * (fresnel * intensity * up * distFade), 1.0);
}
`;

export class SSREffect extends Effect {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {THREE.Texture} normalBuffer NormalPass output (view-space normals)
   */
  constructor(camera, normalBuffer, {
    steps = 20,
    refine = 4,
    blur = 1,
    intensity = 1.0,
    maxDistance = 70,
    thickness = 1.1,
    rippleScale = 0.35,
    rippleAmount = 0.055,
    envAmount = 1.0,
    fresnelBase = 0.11,
    clampMax = 24,
    upperNormalCut = 0.4,
  } = {}) {
    super('SSREffect', fragment, {
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      blendFunction: BlendFunction.ADD,
      defines: new Map([
        ['SSR_STEPS', String(Math.max(4, steps | 0))],
        ['SSR_REFINE', String(Math.max(0, refine | 0))],
        ['SSR_BLUR', String(blur | 0)],
      ]),
      uniforms: new Map([
        ['normalBuffer', new THREE.Uniform(normalBuffer ?? null)],
        ['projection', new THREE.Uniform(new THREE.Matrix4())],
        ['inverseProjection', new THREE.Uniform(new THREE.Matrix4())],
        ['viewToWorldRot', new THREE.Uniform(new THREE.Matrix3())],
        ['worldToViewRot', new THREE.Uniform(new THREE.Matrix3())],
        ['cameraOrigin', new THREE.Uniform(new THREE.Vector3())],
        ['skyZenith', new THREE.Uniform(new THREE.Color(0x05070f))],
        ['skyHorizon', new THREE.Uniform(new THREE.Color(0x241a34))],
        ['skyGlow', new THREE.Uniform(new THREE.Color(0xff4d7a))],
        ['skyGlowStrength', new THREE.Uniform(0.42)],
        ['intensity', new THREE.Uniform(intensity)],
        ['maxDistance', new THREE.Uniform(maxDistance)],
        ['thickness', new THREE.Uniform(thickness)],
        ['rippleScale', new THREE.Uniform(rippleScale)],
        ['rippleAmount', new THREE.Uniform(rippleAmount)],
        ['envAmount', new THREE.Uniform(envAmount)],
        ['fresnelBase', new THREE.Uniform(fresnelBase)],
        ['clampMax', new THREE.Uniform(clampMax)],
        ['upperNormalCut', new THREE.Uniform(upperNormalCut)],
      ]),
    });

    this.camera = camera;
    this._m3 = new THREE.Matrix3();
  }

  set mainCamera(value) {
    this.camera = value;
  }

  /** Re-tier without rebuilding the effect (quality switch at runtime). */
  setSteps(steps, refine, blur) {
    this.defines.set('SSR_STEPS', String(Math.max(4, steps | 0)));
    this.defines.set('SSR_REFINE', String(Math.max(0, refine | 0)));
    this.defines.set('SSR_BLUR', String(blur | 0));
    this.setChanged();
  }

  set normalBuffer(value) {
    this.uniforms.get('normalBuffer').value = value;
  }

  update() {
    const cam = this.camera;
    if (!cam) return;
    const u = this.uniforms;
    u.get('projection').value.copy(cam.projectionMatrix);
    u.get('inverseProjection').value.copy(cam.projectionMatrixInverse);
    // camera.matrixWorld rotates view -> world; its transpose does the reverse.
    u.get('viewToWorldRot').value.setFromMatrix4(cam.matrixWorld);
    u.get('worldToViewRot').value.copy(u.get('viewToWorldRot').value).transpose();
    u.get('cameraOrigin').value.setFromMatrixPosition(cam.matrixWorld);
  }
}
