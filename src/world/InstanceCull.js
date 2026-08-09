/**
 * Distance culling for baked InstancedMeshes.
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
 * Distance only, not frustum: frustum culling would cut more, but it has to
 * repack on every look, so turning in place would rebuild every buffer.
 * Keying off translation instead means rebuilds happen a handful of times a
 * second at walking speed, and the scene's fog already hides the far field.
 *
 * Deliberately free of three.js imports — it only ever touches typed arrays
 * and a camera-shaped `{x, y, z}` — so it stays a plain module that either
 * world system can use without importing the other.
 */

const MATRIX_STRIDE = 16;
const COLOR_STRIDE = 3;

/** Camera travel, in metres, that forces a repack. */
export const REPACK_EPS = 4;

/** Street furniture and small facade greebles: unreadable much past a block. */
export const CULL_NEAR = 90;

/** Silhouette pieces that still read on a roofline from across the city. */
export const CULL_FAR = 170;

export class InstanceCuller {
  /**
   * @param {{ epsilon?: number }} [opts] `epsilon` is the camera movement in
   *   metres that triggers a repack. Smaller means tighter culling and more
   *   repack work; larger means instances linger a little past their radius.
   */
  constructor({ epsilon = REPACK_EPS } = {}) {
    /** @type {Array<{mesh: object, centres: Float32Array, radiusSq: number, srcMatrix: Float32Array, srcColor: Float32Array|null, total: number}>} */
    this._entries = [];
    this._epsSq = epsilon * epsilon;
    this._lastX = 0;
    this._lastY = 0;
    this._lastZ = 0;
    this._primed = false;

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
   * @param {{ radius: number }} opts A non-finite radius opts the mesh out and
   *   leaves it untouched, for geometry that must always be submitted.
   */
  add(mesh, centres, { radius }) {
    if (!mesh) throw new Error('InstanceCuller.add: no mesh');
    if (!Number.isFinite(radius)) return;      // opted out on purpose
    if (radius <= 0) throw new Error(`InstanceCuller.add: bad radius ${radius}`);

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
      srcMatrix: new Float32Array(mesh.instanceMatrix.array),
      srcColor: mesh.instanceColor ? new Float32Array(mesh.instanceColor.array) : null,
      total,
    });
    this.total += total;
  }

  /**
   * Repack every registered mesh against the camera, but only once the camera
   * has moved `epsilon` since the last repack.
   *
   * @param {{x: number, y: number, z: number}} camera World-space position.
   * @returns {boolean} Whether a repack actually ran this call.
   */
  update(camera) {
    const dx = camera.x - this._lastX;
    const dy = camera.y - this._lastY;
    const dz = camera.z - this._lastZ;
    if (this._primed && dx * dx + dy * dy + dz * dz < this._epsSq) return false;

    this._primed = true;
    this._lastX = camera.x;
    this._lastY = camera.y;
    this._lastZ = camera.z;

    let visible = 0;
    for (let e = 0; e < this._entries.length; e++) {
      visible += this._repack(this._entries[e], camera);
    }
    this.visible = visible;
    return true;
  }

  /**
   * Compact the in-radius instances of one mesh to the front of its live
   * buffer. Always copies rather than skipping identity moves — a previous
   * repack may have left a different instance sitting at that slot.
   *
   * @returns {number} Surviving instance count.
   */
  _repack(entry, camera) {
    const { mesh, centres, radiusSq, srcMatrix, srcColor, total } = entry;
    const dstMatrix = mesh.instanceMatrix.array;
    const dstColor = srcColor && mesh.instanceColor ? mesh.instanceColor.array : null;
    const cx = camera.x;
    const cy = camera.y;
    const cz = camera.z;

    let n = 0;
    for (let i = 0; i < total; i++) {
      const c = i * COLOR_STRIDE;
      const dx = centres[c] - cx;
      const dy = centres[c + 1] - cy;
      const dz = centres[c + 2] - cz;
      if (dx * dx + dy * dy + dz * dz > radiusSq) continue;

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
    this.visible = 0;
    this.total = 0;
  }
}
