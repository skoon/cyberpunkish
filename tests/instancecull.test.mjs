/**
 * Unit tests for the instanced-detail distance + frustum culler.
 *
 *   node --test tests/instancecull.test.mjs
 *
 * InstanceCull.js deliberately imports nothing from three.js — it only touches
 * typed arrays, a `{x, y, z}` camera and a flat 16-float view-projection matrix
 * — so the meshes here are plain stand-ins with the same shape three.js gives
 * an InstancedMesh, and the matrices are composed arithmetically below.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  InstanceCuller, REPACK_EPS, REPACK_SWEEP, FRUSTUM_SLACK, CULL_NEAR, CULL_FAR,
} from '../src/world/InstanceCull.js';

/* ------------------------------------------------------------------ utils */

/**
 * A baked InstancedMesh stand-in. Instance i's matrix block is filled with
 * `i * 100 + k` and its colour block with `i * 10 + k`, so a repacked buffer
 * says exactly which instance landed in which slot.
 */
function fakeMesh(positions, { colour = true, name = 'test' } = {}) {
  const n = positions.length;
  const matrix = new Float32Array(n * 16);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 16; k++) matrix[i * 16 + k] = i * 100 + k;
  }
  const mesh = {
    name,
    count: n,
    instanceMatrix: { array: matrix, needsUpdate: false },
    instanceColor: null,
  };
  if (colour) {
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) col[i * 3 + k] = i * 10 + k;
    }
    mesh.instanceColor = { array: col, needsUpdate: false };
  }
  return mesh;
}

function centresOf(positions) {
  const out = new Float32Array(positions.length * 3);
  positions.forEach((p, i) => {
    out[i * 3] = p[0]; out[i * 3 + 1] = p[1]; out[i * 3 + 2] = p[2];
  });
  return out;
}

/** Which original instance indices occupy the mesh's live slots, in order. */
function packedOrder(mesh) {
  const out = [];
  for (let n = 0; n < mesh.count; n++) out.push(mesh.instanceMatrix.array[n * 16] / 100);
  return out;
}

function packedColours(mesh) {
  const out = [];
  for (let n = 0; n < mesh.count; n++) out.push(mesh.instanceColor.array[n * 3] / 10);
  return out;
}

const at = (x, y = 0, z = 0) => ({ x, y, z });

/* ------------------------------------------------------- frustum helpers */

const DEG = Math.PI / 180;
const FOV = 72;                 // Engine.js's camera, before the sprint punch
const ASPECT = 16 / 9;

/** Horizontal half-angle of the default frustum — the vertical fov widened by aspect. */
const H_HALF = Math.atan(ASPECT * Math.tan((FOV * DEG) / 2));

/** x of the right plane at a given depth ahead of an unrotated camera. */
const edgeX = (depth) => depth * Math.tan(H_HALF);

/** Row-major 3x3 multiply. */
function mul3(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

const rotX = (t) => [1, 0, 0, 0, Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t)];
const rotY = (t) => [Math.cos(t), 0, Math.sin(t), 0, 1, 0, -Math.sin(t), 0, Math.cos(t)];
const rotZ = (t) => [Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t), 0, 0, 0, 1];

/** Column-major 4x4 multiply, a·b. */
function mul4(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

/**
 * `projectionMatrix · matrixWorldInverse` as three.js would build it: a
 * symmetric perspective projection, WebGL clip space, Euler order YXZ, camera
 * looking down its own -Z. Angles in degrees.
 */
function viewProj({
  pos = { x: 0, y: 0, z: 0 }, yaw = 0, pitch = 0, roll = 0,
  fov = FOV, aspect = ASPECT, near = 0.1, far = 2000,
} = {}) {
  const R = mul3(mul3(rotY(yaw * DEG), rotX(pitch * DEG)), rotZ(roll * DEG));
  // Columns of R are the camera's right / up / backward axes in world space,
  // so its rows are the view matrix's basis.
  const axis = (c) => [R[c], R[3 + c], R[6 + c]];
  const right = axis(0); const up = axis(1); const back = axis(2);
  const dot = (v) => v[0] * pos.x + v[1] * pos.y + v[2] * pos.z;

  const v = new Float64Array(16);
  v[0] = right[0]; v[4] = right[1]; v[8] = right[2]; v[12] = -dot(right);
  v[1] = up[0]; v[5] = up[1]; v[9] = up[2]; v[13] = -dot(up);
  v[2] = back[0]; v[6] = back[1]; v[10] = back[2]; v[14] = -dot(back);
  v[15] = 1;

  const t = Math.tan((fov * DEG) / 2);
  const p = new Float64Array(16);
  p[0] = 1 / (aspect * t);
  p[5] = 1 / t;
  p[10] = -(far + near) / (far - near);
  p[11] = -1;
  p[14] = (-2 * far * near) / (far - near);

  return mul4(p, v);
}

/**
 * Camera position and matrix as one argument pair, so a test cannot describe
 * one pose in the position and a different one in the matrix.
 *
 *   c.update(...look({ yaw: 180 }))
 */
function look(opts = {}) {
  const pos = opts.pos ?? { x: 0, y: 0, z: 0 };
  return [pos, viewProj({ ...opts, pos })];
}

/* ------------------------------------------------------------- radius test */

test('keeps instances inside the radius and drops the rest', () => {
  const positions = [[0, 0, 0], [50, 0, 0], [200, 0, 0], [10, 0, 10]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  assert.equal(c.update(at(0)), true);
  assert.equal(mesh.count, 3);
  assert.deepEqual(packedOrder(mesh), [0, 1, 3]);
});

test('radius is inclusive at exactly the boundary', () => {
  const positions = [[100, 0, 0], [100.5, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.equal(mesh.count, 1);
  assert.deepEqual(packedOrder(mesh), [0]);
});

test('distance is measured in 3D, not on the ground plane', () => {
  const positions = [[0, 120, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0, 0, 0));
  assert.equal(mesh.count, 0, 'a rooftop 120m overhead is outside a 100m radius');
});

test('moves the whole 16-float matrix block, not just the translation', () => {
  const positions = [[500, 0, 0], [1, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.equal(mesh.count, 1);
  for (let k = 0; k < 16; k++) {
    assert.equal(mesh.instanceMatrix.array[k], 100 + k, `float ${k} of instance 1`);
  }
});

test('colour blocks travel with their matrix', () => {
  const positions = [[500, 0, 0], [1, 0, 0], [900, 0, 0], [2, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.deepEqual(packedOrder(mesh), [1, 3]);
  assert.deepEqual(packedColours(mesh), [1, 3]);
  for (let k = 0; k < 3; k++) {
    assert.equal(mesh.instanceColor.array[k], 10 + k);
  }
});

test('handles a mesh with no instanceColor', () => {
  const positions = [[500, 0, 0], [1, 0, 0]];
  const mesh = fakeMesh(positions, { colour: false });
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  assert.doesNotThrow(() => c.update(at(0)));
  assert.equal(mesh.count, 1);
  assert.deepEqual(packedOrder(mesh), [1]);
});

test('flags the buffers for upload only for the attributes it wrote', () => {
  const positions = [[0, 0, 0]];
  const withColour = fakeMesh(positions);
  const without = fakeMesh(positions, { colour: false });
  const c = new InstanceCuller();
  c.add(withColour, centresOf(positions), { radius: 100 });
  c.add(without, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.equal(withColour.instanceMatrix.needsUpdate, true);
  assert.equal(withColour.instanceColor.needsUpdate, true);
  assert.equal(without.instanceMatrix.needsUpdate, true);
});

/* --------------------------------------------------------- repack hygiene */

test('a later repack is not corrupted by the previous packed state', () => {
  // The regression this guards: repacking in place leaves stale instances in
  // slots the next pass also wants, so skipping "already in the right slot"
  // copies would emit the wrong instance.
  const positions = [[0, 0, 0], [80, 0, 0], [160, 0, 0], [240, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.deepEqual(packedOrder(mesh), [0, 1]);

  c.update(at(340));                        // now only instance 3 survives
  assert.deepEqual(packedOrder(mesh), [3]);
  assert.deepEqual(packedColours(mesh), [3]);

  c.update(at(0));                          // and back again
  assert.deepEqual(packedOrder(mesh), [0, 1]);
  assert.deepEqual(packedColours(mesh), [0, 1]);
});

test('every instance comes back when the camera returns', () => {
  const positions = [[0, 0, 0], [10, 0, 0], [20, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.equal(mesh.count, 3);
  c.update(at(5000));
  assert.equal(mesh.count, 0);
  c.update(at(0));
  assert.equal(mesh.count, 3);
  assert.deepEqual(packedOrder(mesh), [0, 1, 2]);
});

/* -------------------------------------------------------- epsilon gating */

test('first update always repacks', () => {
  const positions = [[500, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  assert.equal(c.update(at(0)), true);
  assert.equal(mesh.count, 0);
});

test('skips the repack until the camera has moved REPACK_EPS', () => {
  const positions = [[0, 0, 0], [98, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.equal(mesh.count, 2);

  // Under the threshold: instance 1 has crossed to 101m, so a repack would
  // drop it — the count staying at 2 is what proves the gate held.
  assert.equal(c.update(at(-3)), false);
  assert.equal(mesh.count, 2);

  // Past it: the repack runs and drops it.
  assert.equal(c.update(at(-REPACK_EPS - 0.5)), true);
  assert.equal(mesh.count, 1);
  assert.deepEqual(packedOrder(mesh), [0]);
});

test('epsilon is measured from the last repack, not the last call', () => {
  const positions = [[0, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ epsilon: 10 });

  c.update(at(0));
  // Four 3m steps: each is under 10m on its own, but the fourth is 12m from
  // the last repack, so it must fire rather than creep forever.
  assert.equal(c.update(at(3)), false);
  assert.equal(c.update(at(6)), false);
  assert.equal(c.update(at(9)), false);
  assert.equal(c.update(at(12)), true);
});

test('a custom epsilon overrides the default', () => {
  const positions = [[0, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ epsilon: 0.5 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.equal(c.update(at(1)), true, '1m exceeds a 0.5m epsilon');
});

/* ------------------------------------------------------------ opting out */

test('a non-finite radius leaves the mesh untouched', () => {
  const positions = [[0, 0, 0], [9000, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: Infinity });

  c.update(at(0));
  assert.equal(mesh.count, 2, 'opted-out meshes keep their full count');
  assert.equal(mesh.instanceMatrix.needsUpdate, false, 'and are never rewritten');
  assert.equal(c.total, 0);
});

test('an empty mesh registers as nothing', () => {
  const mesh = fakeMesh([]);
  const c = new InstanceCuller();
  c.add(mesh, centresOf([]), { radius: 100 });

  assert.equal(c.total, 0);
  assert.equal(c.update(at(0)), true);
  assert.equal(mesh.count, 0);
});

/* --------------------------------------------------------- failing loudly */

test('rejects a missing mesh', () => {
  const c = new InstanceCuller();
  assert.throws(() => c.add(null, new Float32Array(3), { radius: 10 }), /no mesh/);
});

test('rejects a non-positive radius', () => {
  const positions = [[0, 0, 0]];
  const c = new InstanceCuller();
  assert.throws(
    () => c.add(fakeMesh(positions), centresOf(positions), { radius: 0 }),
    /bad radius/,
  );
  assert.throws(
    () => c.add(fakeMesh(positions), centresOf(positions), { radius: -5 }),
    /bad radius/,
  );
});

test('rejects a centre list that is short of the instance count', () => {
  const positions = [[0, 0, 0], [1, 0, 0], [2, 0, 0]];
  const c = new InstanceCuller();
  assert.throws(
    () => c.add(fakeMesh(positions), new Float32Array(6), { radius: 10 }),
    /only 2 centres/,
  );
});

test('accepts a plain array of centres', () => {
  const positions = [[0, 0, 0], [500, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, [0, 0, 0, 500, 0, 0], { radius: 100 });

  c.update(at(0));
  assert.equal(mesh.count, 1);
});

/* ------------------------------------------------------- multi-mesh + stats */

test('culls every registered mesh against its own radius', () => {
  const near = [[0, 0, 0], [120, 0, 0]];
  const far = [[0, 0, 0], [120, 0, 0]];
  const nearMesh = fakeMesh(near, { name: 'greebles' });
  const farMesh = fakeMesh(far, { name: 'silhouette' });
  const c = new InstanceCuller();
  c.add(nearMesh, centresOf(near), { radius: CULL_NEAR });
  c.add(farMesh, centresOf(far), { radius: CULL_FAR });

  c.update(at(0));
  assert.equal(nearMesh.count, 1, '120m is outside the near tier');
  assert.equal(farMesh.count, 2, 'but inside the far tier');
});

test('tracks visible and total instance counts', () => {
  const a = [[0, 0, 0], [500, 0, 0]];
  const b = [[1, 0, 0], [2, 0, 0], [900, 0, 0]];
  const c = new InstanceCuller();
  c.add(fakeMesh(a), centresOf(a), { radius: 100 });
  c.add(fakeMesh(b), centresOf(b), { radius: 100 });

  assert.equal(c.total, 5);
  c.update(at(0));
  assert.equal(c.visible, 3);
});

test('dispose drops the registry and stops touching meshes', () => {
  const positions = [[0, 0, 0], [500, 0, 0]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller();
  c.add(mesh, centresOf(positions), { radius: 100 });
  c.update(at(0));
  assert.equal(mesh.count, 1);

  c.dispose();
  assert.equal(c.total, 0);
  assert.equal(c.visible, 0);

  mesh.count = 2;
  c.update(at(9000));
  assert.equal(mesh.count, 2, 'a disposed culler no longer owns the mesh');
});

/* ---------------------------------------------------------------- frustum */

test('rejects what is behind the camera', () => {
  const positions = [[0, 0, -50], [0, 0, 50]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.deepEqual(packedOrder(mesh), [0], 'the one ahead survives, the one behind does not');
});

test('keeps what is inside the view cone and drops what is beside it', () => {
  const positions = [
    [0, 0, -50],                 // dead ahead
    [edgeX(50) - 5, 0, -50],     // just inside the right edge
    [edgeX(50) + 5, 0, -50],     // just outside it
    [60, 0, 0],                  // square off the right shoulder
  ];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.deepEqual(packedOrder(mesh), [0, 1]);
});

test('the distance radius still applies inside the cone', () => {
  const positions = [[0, 0, -50], [0, 0, -300]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.deepEqual(packedOrder(mesh), [0], 'dead ahead, but past the radius');
});

test('cullRadius keeps an instance whose body straddles a plane', () => {
  // 5m further out in x puts the centre 5·cos(H_HALF) ≈ 3.1m past the plane.
  const positions = [[edgeX(50) + 5, 0, -50]];
  const past = 5 * Math.cos(H_HALF);

  const point = fakeMesh(positions);
  const cp = new InstanceCuller({ slack: 0 });
  cp.add(point, centresOf(positions), { radius: 100, cullRadius: 0 });
  cp.update(...look());
  assert.equal(point.count, 0, 'a centre-only test rejects it');

  const bounded = fakeMesh(positions);
  const cb = new InstanceCuller({ slack: 0 });
  cb.add(bounded, centresOf(positions), { radius: 100, cullRadius: past + 0.5 });
  cb.update(...look());
  assert.equal(bounded.count, 1, 'a body that reaches back over the plane is kept');
});

test('slack keeps a just-outside instance so it is already there when it enters', () => {
  const positions = [[edgeX(50) + 5, 0, -50]];
  const past = 5 * Math.cos(H_HALF);
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: past + 0.5 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.equal(mesh.count, 1);
});

test('instances come back when the camera turns to face them', () => {
  const positions = [[0, 0, -50], [0, 0, 50]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.deepEqual(packedOrder(mesh), [0]);

  assert.equal(c.update(...look({ yaw: 180 })), true);
  assert.deepEqual(packedOrder(mesh), [1]);
  assert.deepEqual(packedColours(mesh), [1]);
});

test('a frustum repack still clears stale slots', () => {
  const positions = [[0, 0, -50], [0, 0, -60], [0, 0, 50], [0, 0, 60]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.deepEqual(packedOrder(mesh), [0, 1]);

  c.update(...look({ yaw: 180 }));
  assert.deepEqual(packedOrder(mesh), [2, 3]);
  assert.deepEqual(packedColours(mesh), [2, 3]);

  c.update(...look());
  assert.deepEqual(packedOrder(mesh), [0, 1]);
  assert.deepEqual(packedColours(mesh), [0, 1]);
});

test('omitting the matrix culls by distance alone', () => {
  const positions = [[0, 0, -50], [0, 0, 50]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(at(0));
  assert.equal(mesh.count, 2, 'nothing is behind a camera that has no orientation');
});

/* ----------------------------------------------------------- sweep gating */

test('skips the repack until the frustum has swept REPACK_SWEEP', () => {
  // Reach is 100m, so the default 12m of sweep is 6.9° of turn.
  const positions = [[0, 0, -50], [edgeX(50) + 2, 0, -50]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.equal(mesh.count, 1);

  // Under the threshold: instance 1 has turned into view, so the count holding
  // at 1 is what proves the gate held.
  assert.equal(c.update(...look({ yaw: -5 })), false, '5° sweeps 8.7m');
  assert.equal(mesh.count, 1);

  assert.equal(c.update(...look({ yaw: -10 })), true, '10° sweeps 17.4m');
  assert.equal(mesh.count, 2);
});

test('camera roll sweeps the planes though it turns no look vector', () => {
  const positions = [[0, 0, -50]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.equal(c.update(...look({ roll: 5 })), false, 'sweeps 7.1m at the top plane');
  assert.equal(c.update(...look({ roll: 14 })), true, 'sweeps 19.6m');
});

test('the sprint FOV punch sweeps the planes though it turns no look vector', () => {
  const positions = [[0, 0, -50]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.equal(c.update(...look({ fov: 76 })), false, '2° of widening sweeps 3.5m');
  assert.equal(c.update(...look({ fov: 90 })), true, '9° of widening sweeps 15.5m');
});

test('the sweep threshold scales with the furthest instance registered', () => {
  const positions = [[0, 0, -50]];
  const near = new InstanceCuller({ slack: 0 });
  near.add(fakeMesh(positions), centresOf(positions), { radius: 50 });
  const far = new InstanceCuller({ slack: 0 });
  far.add(fakeMesh(positions), centresOf(positions), { radius: 200 });

  near.update(...look());
  far.update(...look());
  // 8° of turn sweeps 7.0m over a 50m reach but 27.8m over a 200m one.
  assert.equal(near.update(...look({ yaw: 8 })), false);
  assert.equal(far.update(...look({ yaw: 8 })), true);
});

test('translation still triggers a repack when the frustum has not turned', () => {
  const positions = [[0, 0, -50]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  assert.equal(c.update(...look({ pos: { x: 0, y: 0, z: REPACK_EPS + 1 } })), true);
});

test('a hard about-face is not read as no movement at all', () => {
  const positions = [[0, 0, -50]];
  const mesh = fakeMesh(positions);
  const c = new InstanceCuller({ slack: 0 });
  c.add(mesh, centresOf(positions), { radius: 100 });

  c.update(...look());
  // sin folds back towards zero past 90°, so the raw sine of 180° is 0.
  assert.equal(c.update(...look({ yaw: 180 })), true);
});

/* ------------------------------------------- failing loudly, frustum edition */

test('rejects a short view-projection matrix', () => {
  const positions = [[0, 0, -50]];
  const c = new InstanceCuller();
  c.add(fakeMesh(positions), centresOf(positions), { radius: 100 });
  assert.throws(() => c.update(at(0), new Float64Array(9)), /need 16/);
});

test('rejects a degenerate view-projection matrix', () => {
  const positions = [[0, 0, -50]];
  const c = new InstanceCuller();
  c.add(fakeMesh(positions), centresOf(positions), { radius: 100 });
  assert.throws(() => c.update(at(0), new Float64Array(16)), /degenerate frustum plane/);
});

test('rejects a bad cullRadius', () => {
  const positions = [[0, 0, 0]];
  const c = new InstanceCuller();
  assert.throws(
    () => c.add(fakeMesh(positions), centresOf(positions), { radius: 10, cullRadius: -1 }),
    /bad cullRadius/,
  );
  assert.throws(
    () => c.add(fakeMesh(positions), centresOf(positions), { radius: 10, cullRadius: Infinity }),
    /bad cullRadius/,
  );
});

/* ------------------------------------------------------------------ tiers */

test('the near tier is shorter than the far tier', () => {
  assert.ok(CULL_NEAR < CULL_FAR);
  assert.ok(REPACK_EPS > 0);
});

test('the slack covers both repack triggers with margin', () => {
  // The triggers are independent and a strafing turn accumulates both, so the
  // worst case between repacks is their sum. Slack that merely equals it pops.
  assert.ok(
    FRUSTUM_SLACK > REPACK_EPS + REPACK_SWEEP,
    `slack ${FRUSTUM_SLACK} must exceed ${REPACK_EPS} + ${REPACK_SWEEP}`,
  );
  assert.ok(FRUSTUM_SLACK >= (REPACK_EPS + REPACK_SWEEP) * 1.25, 'and by a real margin');
});

test('REPACK_SWEEP is 4 degrees at the far cull radius', () => {
  assert.ok(Math.abs(REPACK_SWEEP - CULL_FAR * Math.sin(4 * DEG)) < 0.2);
});
