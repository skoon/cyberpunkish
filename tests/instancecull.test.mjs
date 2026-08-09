/**
 * Unit tests for the instanced-detail distance culler.
 *
 *   node --test tests/instancecull.test.mjs
 *
 * InstanceCull.js deliberately imports nothing from three.js — it only touches
 * typed arrays and a `{x, y, z}` camera — so the meshes here are plain stand-ins
 * with the same shape three.js gives an InstancedMesh.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  InstanceCuller, REPACK_EPS, CULL_NEAR, CULL_FAR,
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

/* ------------------------------------------------------------------ tiers */

test('the near tier is shorter than the far tier', () => {
  assert.ok(CULL_NEAR < CULL_FAR);
  assert.ok(REPACK_EPS > 0);
});
