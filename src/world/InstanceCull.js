/**
 * Distance + frustum culling for baked InstancedMeshes.
 *
 * three.js frustum-culls an InstancedMesh by its single overall bounding
 * sphere and never per instance. The world detail passes bake one city-wide
 * mesh per detail type, so those spheres span the whole map and culling can
 * never reject them — every AC unit and every ledge is submitted on every
 * pass, every frame, including the ones behind the camera and the ones lost in
 * fog 400m away.
 *
 * This repacks the surviving instances to the front of the live instance
 * buffer and sets `mesh.count`, which is exactly what three.js submits. One
 * repack therefore cuts the main pass, the NormalPass that feeds SSR/SSAO, and
 * the shadow pass together.
 *
 * The distance test runs first as the cheap rejection; the six plane tests run
 * only on what survives it. An earlier version was distance-only on the theory
 * that repacking on every look would be too expensive — the repack was later
 * measured at 0.42ms against ~50ms of vertex work, so that trade was simply
 * wrong. The camera sees roughly a 72° cone, so most of what distance culling
 * keeps is beside or behind the player.
 *
 * Because `mesh.count` feeds every pass, an instance culled against the camera
 * also stops casting shadows. That is deliberate here: the key light is a weak
 * moon and shadows measure ~0.0ms, so a light-space frustum extension would
 * cost more than the shadows it protects.
 *
 * Deliberately free of three.js imports — it only ever touches typed arrays, a
 * camera-shaped `{x, y, z}` and a flat 16-float view-projection matrix — so it
 * stays a plain module that either world system can use without importing the
 * other, and stays testable in plain Node.
 */

const MATRIX_STRIDE = 16;
const COLOR_STRIDE = 3;

/** Planes per frustum, stored as [a, b, c, d] quads. */
const PLANE_COUNT = 6;
const PLANE_STRIDE = 4;

/** Camera travel, in metres, that forces a repack. */
export const REPACK_EPS = 4;

/**
 * Lateral frustum-plane movement, in metres, that forces a repack.
 *
 * Measured as sweep rather than as an angle because that is the unit the slack
 * is in, so the margin between them is a subtraction rather than a fresh piece
 * of trigonometry every time these are touched. 12m is 4° at the 170m far
 * radius.
 */
export const REPACK_SWEEP = 12;

/**
 * How far the frustum planes are pushed out, in metres, so instances join the
 * set before they are visible.
 *
 * Must exceed `REPACK_EPS + REPACK_SWEEP` — the two triggers are independent
 * and a strafing turn accumulates both — with margin on top. Asserted in
 * tests/instancecull.test.mjs.
 */
export const FRUSTUM_SLACK = 24;

/** Street furniture and small facade greebles: unreadable much past a block. */
export const CULL_NEAR = 90;

/** Silhouette pieces that still read on a roofline from across the city. */
export const CULL_FAR = 170;

/**
 * Six normalised frustum planes from a view-projection matrix (Gribb–Hartmann).
 *
 * `m` is column-major, as three.js `Matrix4.elements` is, and clip space is
 * WebGL's z ∈ [-1, 1]. Normalising is what makes plane distances metres, which
 * is what lets `cullRadius` and `FRUSTUM_SLACK` be expressed in metres.
 *
 * @param {ArrayLike<number>} m 16 floats, column-major.
 * @param {Float64Array} out 24 floats: [a, b, c, d] × 6.
 */
function planesFromViewProj(m, out) {
  const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3];
  const m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7];
  const m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11];
  const m12 = m[12], m13 = m[13], m14 = m[14], m15 = m[15];

  setPlane(out, 0, m3 - m0, m7 - m4, m11 - m8, m15 - m12);      // right
  setPlane(out, 1, m3 + m0, m7 + m4, m11 + m8, m15 + m12);      // left
  setPlane(out, 2, m3 + m1, m7 + m5, m11 + m9, m15 + m13);      // bottom
  setPlane(out, 3, m3 - m1, m7 - m5, m11 - m9, m15 - m13);      // top
  setPlane(out, 4, m3 - m2, m7 - m6, m11 - m10, m15 - m14);     // far
  setPlane(out, 5, m3 + m2, m7 + m6, m11 + m10, m15 + m14);     // near
}

function setPlane(out, index, a, b, c, d) {
  const len = Math.sqrt(a * a + b * b + c * c);
  if (!(len > 0) || !Number.isFinite(d)) {
    throw new Error(`InstanceCuller: degenerate frustum plane ${index}`);
  }
  const inv = 1 / len;
  const o = index * PLANE_STRIDE;
  out[o] = a * inv;
  out[o + 1] = b * inv;
  out[o + 2] = c * inv;
  out[o + 3] = d * inv;
}

/**
 * Whether a sphere touches the frustum. Plane normals point inward, so a
 * negative distance is outside by that many metres.
 */
function insideFrustum(planes, x, y, z, bound) {
  for (let p = 0; p < PLANE_COUNT; p++) {
    const o = p * PLANE_STRIDE;
    const dist = planes[o] * x + planes[o + 1] * y + planes[o + 2] * z + planes[o + 3];
    if (dist < -bound) return false;
  }
  return true;
}

export class InstanceCuller {
  /**
   * @param {{ epsilon?: number, sweep?: number, slack?: number }} [opts]
   *   `epsilon` is camera movement in metres that triggers a repack, `sweep` is
   *   frustum-plane movement in metres that does the same, and `slack` is how
   *   far the planes are pushed out. Smaller thresholds mean tighter culling
   *   and more repack work; larger ones mean instances linger a little past
   *   their bound. Keep `slack > epsilon + sweep`.
   */
  constructor({ epsilon = REPACK_EPS, sweep = REPACK_SWEEP, slack = FRUSTUM_SLACK } = {}) {
    /** @type {Array<{mesh: object, centres: Float32Array, radiusSq: number, bound: number, srcMatrix: Float32Array, srcColor: Float32Array|null, total: number}>} */
    this._entries = [];
    this._epsSq = epsilon * epsilon;
    this._sweep = sweep;
    this._slack = slack;
    this._lastX = 0;
    this._lastY = 0;
    this._lastZ = 0;
    this._primed = false;

    /**
     * Working frustum, and the planes as they stood at the last repack. Only
     * the normals of the second are read; it shares the layout to keep the
     * copy a straight one.
     */
    this._planes = new Float64Array(PLANE_COUNT * PLANE_STRIDE);
    this._lastPlanes = new Float64Array(PLANE_COUNT * PLANE_STRIDE);
    this._hasLastPlanes = false;

    /** Furthest any instance can sit from the camera and still be submitted. */
    this._maxReach = 0;

    /** Instances submitted at the last repack. */
    this.visible = 0;
    /** Instances registered across every mesh. */
    this.total = 0;
  }

  /**
   * Register a baked InstancedMesh. Must be called after the mesh's matrices
   * (and colours, if any) are final — they are copied as the reference set
   * that every later repack reads from.
   *
   * @param {object} mesh InstancedMesh, already fully baked.
   * @param {Float32Array|number[]} centres xyz per instance, in world space.
   * @param {{ radius: number, cullRadius?: number }} opts A non-finite `radius`
   *   opts the mesh out and leaves it untouched, for geometry that must always
   *   be submitted. `cullRadius` is the base geometry's bounding sphere: it
   *   keeps an instance whose centre has left the frustum but whose body is
   *   still half on screen. Zero tests the centre alone.
   */
  add(mesh, centres, { radius, cullRadius = 0 }) {
    if (!mesh) throw new Error('InstanceCuller.add: no mesh');
    if (!Number.isFinite(radius)) return;      // opted out on purpose
    if (radius <= 0) throw new Error(`InstanceCuller.add: bad radius ${radius}`);
    if (!Number.isFinite(cullRadius) || cullRadius < 0) {
      throw new Error(`InstanceCuller.add: bad cullRadius ${cullRadius}`);
    }

    const total = mesh.count;
    if (!total) return;
    if (centres.length < total * COLOR_STRIDE) {
      throw new Error(
        `InstanceCuller.add: ${mesh.name} has ${total} instances but only `
        + `${centres.length / COLOR_STRIDE} centres`,
      );
    }

    this._entries.push({
      mesh,
      centres: centres instanceof Float32Array ? centres : new Float32Array(centres),
      radiusSq: radius * radius,
      bound: cullRadius + this._slack,
      srcMatrix: new Float32Array(mesh.instanceMatrix.array),
      srcColor: mesh.instanceColor ? new Float32Array(mesh.instanceColor.array) : null,
      total,
    });
    this.total += total;
    this._maxReach = Math.max(this._maxReach, radius + cullRadius);
  }

  /**
   * Repack every registered mesh against the camera, but only once the camera
   * has moved `epsilon` or swung the frustum `sweep` since the last repack.
   *
   * @param {{x: number, y: number, z: number}} camera World-space position.
   * @param {ArrayLike<number>} [viewProj] `projectionMatrix · matrixWorldInverse`
   *   as 16 column-major floats. Omit it to cull by distance alone. Callers in
   *   `lateUpdate` must refresh the camera first — three.js only updates
   *   `matrixWorldInverse` inside `render()`.
   * @returns {boolean} Whether a repack actually ran this call.
   */
  update(camera, viewProj = null) {
    let planes = null;
    if (viewProj) {
      if (viewProj.length < MATRIX_STRIDE) {
        throw new Error(`InstanceCuller.update: viewProj has ${viewProj.length} floats, need 16`);
      }
      planes = this._planes;
      planesFromViewProj(viewProj, planes);
    }

    if (!this._shouldRepack(camera, planes)) return false;

    this._primed = true;
    this._lastX = camera.x;
    this._lastY = camera.y;
    this._lastZ = camera.z;
    if (planes) {
      this._lastPlanes.set(planes);
      this._hasLastPlanes = true;
    } else {
      this._hasLastPlanes = false;
    }

    let visible = 0;
    for (let e = 0; e < this._entries.length; e++) {
      visible += this._repack(this._entries[e], camera, planes);
    }
    this.visible = visible;
    return true;
  }

  /**
   * Translation past `epsilon`, or frustum planes swept past `sweep`. Sweep is
   * `d · sin θ` at the furthest an instance can be and still be submitted: the
   * side planes of a perspective frustum all pass through the eye, so that is
   * the exact worst-case lateral movement of a plane relative to a point.
   *
   * Measuring the plane normals rather than the look vector is what catches
   * camera roll and the sprint FOV punch, neither of which turns the look
   * vector at all.
   */
  _shouldRepack(camera, planes) {
    if (!this._primed) return true;

    const dx = camera.x - this._lastX;
    const dy = camera.y - this._lastY;
    const dz = camera.z - this._lastZ;
    if (dx * dx + dy * dy + dz * dz >= this._epsSq) return true;

    if (!planes || !this._hasLastPlanes) return false;

    const prev = this._lastPlanes;
    let maxSin = 0;
    for (let p = 0; p < PLANE_COUNT; p++) {
      const o = p * PLANE_STRIDE;
      const dot = planes[o] * prev[o] + planes[o + 1] * prev[o + 1] + planes[o + 2] * prev[o + 2];
      // Past 90° the sine folds back towards zero, so clamp rather than let a
      // hard about-face read as no movement at all.
      const sin = dot <= 0 ? 1 : Math.sqrt(Math.max(0, 1 - dot * dot));
      if (sin > maxSin) maxSin = sin;
    }
    return this._maxReach * maxSin > this._sweep;
  }

  /**
   * Compact the visible instances of one mesh to the front of its live buffer.
   * Always copies rather than skipping identity moves — a previous repack may
   * have left a different instance sitting at that slot.
   *
   * @returns {number} Surviving instance count.
   */
  _repack(entry, camera, planes) {
    const { mesh, centres, radiusSq, bound, srcMatrix, srcColor, total } = entry;
    const dstMatrix = mesh.instanceMatrix.array;
    const dstColor = srcColor && mesh.instanceColor ? mesh.instanceColor.array : null;
    const cx = camera.x;
    const cy = camera.y;
    const cz = camera.z;

    let n = 0;
    for (let i = 0; i < total; i++) {
      const c = i * COLOR_STRIDE;
      const px = centres[c];
      const py = centres[c + 1];
      const pz = centres[c + 2];
      const dx = px - cx;
      const dy = py - cy;
      const dz = pz - cz;
      if (dx * dx + dy * dy + dz * dz > radiusSq) continue;
      if (planes && !insideFrustum(planes, px, py, pz, bound)) continue;

      const s = i * MATRIX_STRIDE;
      const d = n * MATRIX_STRIDE;
      for (let k = 0; k < MATRIX_STRIDE; k++) dstMatrix[d + k] = srcMatrix[s + k];
      if (dstColor) {
        const sc = i * COLOR_STRIDE;
        const dc = n * COLOR_STRIDE;
        dstColor[dc] = srcColor[sc];
        dstColor[dc + 1] = srcColor[sc + 1];
        dstColor[dc + 2] = srcColor[sc + 2];
      }
      n++;
    }

    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (dstColor) mesh.instanceColor.needsUpdate = true;
    return n;
  }

  /** Drop the reference buffers. The meshes themselves are the caller's. */
  dispose() {
    this._entries.length = 0;
    this._primed = false;
    this._hasLastPlanes = false;
    this._maxReach = 0;
    this.visible = 0;
    this.total = 0;
  }
}
