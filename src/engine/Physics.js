import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { System } from './Engine.js';

export const GROUP = {
  STATIC: 0x0001,
  PLAYER: 0x0002,
  NPC: 0x0004,
  PROP: 0x0008,
  PROJECTILE: 0x0010,
  TRIGGER: 0x0020,
};

/** Rapier interaction groups pack (membership << 16) | filter. */
export const groups = (membership, filter) => ((membership << 16) | filter) >>> 0;

/**
 * Rapier wrapper. Owns the physics world, steps it on the fixed tick, and
 * syncs registered Object3D <-> RigidBody pairs.
 */
export class Physics extends System {
  static id = 'physics';
  order = 10;

  constructor() {
    super();
    this.world = null;
    /** @type {Array<{body:any, object:THREE.Object3D, prev:{p:THREE.Vector3,q:THREE.Quaternion}}>} */
    this.bindings = [];
    this._ray = null;
    this._v = new THREE.Vector3();
    this._q = new THREE.Quaternion();
  }

  async init(ctx) {
    await RAPIER.init();
    this.RAPIER = RAPIER;
    this.world = new RAPIER.World({ x: 0, y: -22.0, z: 0 });
    // Slightly stiffer than default so stacked props settle fast.
    this.world.integrationParameters.numSolverIterations = 8;
    this._ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this.eventQueue = new RAPIER.EventQueue(true);
    ctx.physics = this;
  }

  /** Static trimesh collider from any Mesh (world-space baked). */
  addStaticMesh(mesh, { group = GROUP.STATIC, filter = 0xffff } = {}) {
    mesh.updateWorldMatrix(true, false);
    const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const pos = geo.attributes.position.array;
    const verts = new Float32Array(pos.length);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.length; i += 3) {
      v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(mesh.matrixWorld);
      verts[i] = v.x; verts[i + 1] = v.y; verts[i + 2] = v.z;
    }
    const indices = new Uint32Array(verts.length / 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i;

    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const desc = RAPIER.ColliderDesc.trimesh(verts, indices)
      .setCollisionGroups(groups(group, filter));
    this.world.createCollider(desc, body);
    return body;
  }

  /** Fast path for the overwhelmingly common case: an axis-aligned box. */
  addStaticBox(center, halfExtents, { group = GROUP.STATIC, filter = 0xffff, quaternion = null } = {}) {
    let desc = RAPIER.RigidBodyDesc.fixed().setTranslation(center.x, center.y, center.z);
    if (quaternion) desc = desc.setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w });
    const body = this.world.createRigidBody(desc);
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z)
        .setCollisionGroups(groups(group, filter)),
      body,
    );
    return body;
  }

  /** Dynamic rigid body bound to an Object3D; transform syncs each frame. */
  addDynamic(object, shape, { mass = 10, group = GROUP.PROP, filter = 0xffff, restitution = 0.1, friction = 0.9 } = {}) {
    const p = object.position;
    const q = object.quaternion;
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y, p.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setCcdEnabled(true)
        .setLinearDamping(0.05)
        .setAngularDamping(0.35),
    );
    const desc = shape
      .setMass(mass)
      .setRestitution(restitution)
      .setFriction(friction)
      .setCollisionGroups(groups(group, filter));
    this.world.createCollider(desc, body);
    this.bindings.push({
      body,
      object,
      prev: { p: p.clone(), q: q.clone() },
    });
    return body;
  }

  removeBody(body) {
    const i = this.bindings.findIndex((b) => b.body === body);
    if (i >= 0) this.bindings.splice(i, 1);
    this.world.removeRigidBody(body);
  }

  /**
   * @returns {{point:THREE.Vector3, normal:THREE.Vector3, distance:number, collider:any}|null}
   */
  raycast(origin, direction, maxDist = 100, filterGroups = undefined, excludeCollider = null) {
    this._ray.origin = { x: origin.x, y: origin.y, z: origin.z };
    this._ray.dir = { x: direction.x, y: direction.y, z: direction.z };
    const hit = this.world.castRayAndGetNormal(
      this._ray, maxDist, true, undefined, filterGroups, excludeCollider ?? undefined,
    );
    if (!hit) return null;
    const d = hit.timeOfImpact;
    return {
      distance: d,
      point: new THREE.Vector3(
        origin.x + direction.x * d,
        origin.y + direction.y * d,
        origin.z + direction.z * d,
      ),
      normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      collider: hit.collider,
    };
  }

  fixedUpdate(dt) {
    for (const b of this.bindings) {
      const t = b.body.translation();
      const r = b.body.rotation();
      b.prev.p.set(t.x, t.y, t.z);
      b.prev.q.set(r.x, r.y, r.z, r.w);
    }
    this.world.timestep = dt;
    this.world.step(this.eventQueue);
  }

  /** Interpolate rendered transforms between fixed ticks to kill jitter. */
  update(dt, ctx) {
    const alpha = ctx.time.alpha ?? 1;
    for (const b of this.bindings) {
      const t = b.body.translation();
      const r = b.body.rotation();
      this._v.set(t.x, t.y, t.z);
      this._q.set(r.x, r.y, r.z, r.w);
      b.object.position.lerpVectors(b.prev.p, this._v, alpha);
      b.object.quaternion.copy(b.prev.q).slerp(this._q, alpha);
    }
  }

  dispose() {
    this.world?.free();
    this.world = null;
  }
}
