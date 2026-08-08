import * as THREE from 'three';
import { System } from '../engine/Engine.js';
import { GROUP, groups } from '../engine/Physics.js';

const EYE_STAND = 1.68;
const EYE_CROUCH = 1.02;
const RADIUS = 0.34;
const HEIGHT_STAND = 1.8;
const HEIGHT_CROUCH = 1.15;

const SPEED = { walk: 4.1, sprint: 7.4, crouch: 1.9, air: 1.6 };
const ACCEL_GROUND = 52;
const ACCEL_AIR = 9;
const JUMP_VELOCITY = 6.4;
const GRAVITY = -22;
const COYOTE_TIME = 0.12;
const JUMP_BUFFER = 0.14;

/**
 * Kinematic capsule FPS controller. Owns the camera transform; nothing else
 * should write to ctx.camera.position/rotation directly — request offsets via
 * the `camera:shake` / `camera:recoil` events instead.
 */
export class Player extends System {
  static id = 'player';
  order = 30;

  constructor() {
    super();
    this.position = new THREE.Vector3(0, 2.0, 12);
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.grounded = false;
    this.crouching = false;
    this.sprinting = false;
    this.eyeHeight = EYE_STAND;

    this._coyote = 0;
    this._jumpBuffer = 0;
    this._bobPhase = 0;
    this._bobAmount = 0;
    this._landDip = 0;
    this._landDipVel = 0;
    this._strafeRoll = 0;
    this._stepDistance = 0;
    this._recoil = new THREE.Vector2();
    this._recoilVel = new THREE.Vector2();
    this._shake = 0;
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._wish = new THREE.Vector3();
  }

  async init(ctx) {
    this.ctx = ctx;
    const phys = ctx.sys.physics;
    const R = phys.RAPIER;

    const bodyDesc = R.RigidBodyDesc.kinematicPositionBased().setTranslation(
      this.position.x, this.position.y, this.position.z,
    );
    this.body = phys.world.createRigidBody(bodyDesc);
    this.collider = phys.world.createCollider(
      R.ColliderDesc.capsule(HEIGHT_STAND / 2 - RADIUS, RADIUS)
        .setCollisionGroups(groups(GROUP.PLAYER, GROUP.STATIC | GROUP.PROP | GROUP.NPC)),
      this.body,
    );

    const controller = phys.world.createCharacterController(0.02);
    controller.setUp({ x: 0, y: 1, z: 0 });
    controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    controller.setMinSlopeSlideAngle((38 * Math.PI) / 180);
    controller.enableAutostep(0.42, 0.22, true);
    controller.enableSnapToGround(0.42);
    controller.setApplyImpulsesToDynamicBodies(true);
    controller.setCharacterMass(82);
    this.controller = controller;

    ctx.events.on('camera:recoil', ({ pitch = 0, yaw = 0 }) => {
      this._recoilVel.x += pitch;
      this._recoilVel.y += yaw;
    });
    ctx.events.on('camera:shake', ({ amount = 0.3 }) => {
      this._shake = Math.min(1.2, this._shake + amount);
    });
    ctx.events.on('player:teleport', ({ x, y, z }) => {
      this.position.set(x, y, z);
      this.body.setNextKinematicTranslation({ x, y, z });
    });

    ctx.player = this;
  }

  update(dt, ctx) {
    const input = ctx.sys.input;
    if (!ctx.state.inMenu && input.locked) {
      this.yaw -= input.mouse.dx * input.sensitivity;
      this.pitch -= input.mouse.dy * input.sensitivity * (input.invertY ? -1 : 1);
      const limit = Math.PI / 2 - 0.02;
      this.pitch = Math.max(-limit, Math.min(limit, this.pitch));
    }
    if (input.pressed('jump')) this._jumpBuffer = JUMP_BUFFER;
  }

  fixedUpdate(dt, ctx) {
    const input = ctx.sys.input;
    const acting = !ctx.state.inMenu;

    this._jumpBuffer = Math.max(0, this._jumpBuffer - dt);
    this._coyote = this.grounded ? COYOTE_TIME : Math.max(0, this._coyote - dt);

    // ---- stance ----
    const wantCrouch = acting && input.actions.crouch;
    if (wantCrouch !== this.crouching) {
      // Only stand back up if there is headroom.
      if (!wantCrouch && this._blockedAbove(ctx)) {
        // stay crouched
      } else {
        this.crouching = wantCrouch;
        const half = (this.crouching ? HEIGHT_CROUCH : HEIGHT_STAND) / 2 - RADIUS;
        this.collider.setHalfHeight(half);
      }
    }

    // ---- wish direction ----
    this._forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this._wish.set(0, 0, 0);
    if (acting) {
      if (input.actions.forward) this._wish.add(this._forward);
      if (input.actions.back) this._wish.sub(this._forward);
      if (input.actions.right) this._wish.add(this._right);
      if (input.actions.left) this._wish.sub(this._right);
    }
    const moving = this._wish.lengthSq() > 0.0001;
    if (moving) this._wish.normalize();

    this.sprinting = acting && input.actions.sprint && !this.crouching && moving
      && this._wish.dot(this._forward) > 0.35;

    const target = this.crouching ? SPEED.crouch : this.sprinting ? SPEED.sprint : SPEED.walk;
    const accel = this.grounded ? ACCEL_GROUND : ACCEL_AIR;

    // Horizontal velocity chases the wish vector; vertical is pure ballistics.
    const desiredX = this._wish.x * target;
    const desiredZ = this._wish.z * target;
    this.velocity.x += (desiredX - this.velocity.x) * Math.min(1, accel * dt);
    this.velocity.z += (desiredZ - this.velocity.z) * Math.min(1, accel * dt);

    if (this._jumpBuffer > 0 && this._coyote > 0 && !this.crouching) {
      this.velocity.y = JUMP_VELOCITY;
      this._jumpBuffer = 0;
      this._coyote = 0;
      this.grounded = false;
      ctx.events.emit('player:jump');
    }
    this.velocity.y += GRAVITY * dt;
    if (this.velocity.y < -55) this.velocity.y = -55;

    // ---- resolve movement ----
    const wasGrounded = this.grounded;
    const fallSpeed = this.velocity.y;
    this.controller.computeColliderMovement(
      this.collider,
      { x: this.velocity.x * dt, y: this.velocity.y * dt, z: this.velocity.z * dt },
      undefined,
      groups(GROUP.PLAYER, GROUP.STATIC | GROUP.PROP),
    );
    const moved = this.controller.computedMovement();
    this.position.x += moved.x;
    this.position.y += moved.y;
    this.position.z += moved.z;
    this.body.setNextKinematicTranslation(this.position);

    this.grounded = this.controller.computedGrounded();
    if (this.grounded && this.velocity.y < 0) this.velocity.y = 0;
    // Head hit a ceiling: kill upward velocity so we don't stick to it.
    if (!this.grounded && this.velocity.y > 0 && moved.y < this.velocity.y * dt * 0.5) {
      this.velocity.y = 0;
    }

    if (this.grounded && !wasGrounded && fallSpeed < -4) {
      const impact = Math.min(1, -fallSpeed / 18);
      this._landDipVel -= impact * 4.2;
      ctx.events.emit('player:land', { impact });
    }

    // ---- footsteps ----
    if (this.grounded && moving) {
      const speed = Math.hypot(this.velocity.x, this.velocity.z);
      this._stepDistance += speed * dt;
      const stride = this.crouching ? 1.5 : this.sprinting ? 2.3 : 1.85;
      if (this._stepDistance >= stride) {
        this._stepDistance = 0;
        ctx.events.emit('player:footstep', {
          position: this.position.clone(),
          sprinting: this.sprinting,
          crouching: this.crouching,
        });
      }
    } else {
      this._stepDistance = Math.max(0, this._stepDistance - dt);
    }

    // ---- view motion state ----
    const planarSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const bobTarget = this.grounded ? Math.min(1, planarSpeed / SPEED.walk) : 0;
    this._bobAmount += (bobTarget - this._bobAmount) * Math.min(1, 7 * dt);
    this._bobPhase += planarSpeed * dt * (this.sprinting ? 4.4 : 5.2);

    const strafe = acting ? (input.actions.right ? 1 : 0) - (input.actions.left ? 1 : 0) : 0;
    this._strafeRoll += (strafe * -0.028 - this._strafeRoll) * Math.min(1, 8 * dt);

    // Critically-damped spring for the landing dip.
    this._landDipVel += -this._landDip * 160 * dt - this._landDipVel * 16 * dt;
    this._landDip += this._landDipVel * dt;

    // Recoil springs back to centre.
    this._recoilVel.multiplyScalar(Math.max(0, 1 - 12 * dt));
    this._recoil.x += this._recoilVel.x * dt;
    this._recoil.y += this._recoilVel.y * dt;
    this._recoil.multiplyScalar(Math.max(0, 1 - 6.5 * dt));

    this._shake = Math.max(0, this._shake - dt * 1.6);

    const eyeTarget = this.crouching ? EYE_CROUCH : EYE_STAND;
    this.eyeHeight += (eyeTarget - this.eyeHeight) * Math.min(1, 12 * dt);
  }

  _blockedAbove(ctx) {
    const phys = ctx.sys.physics;
    const origin = new THREE.Vector3(this.position.x, this.position.y + 0.2, this.position.z);
    const hit = phys.raycast(
      origin, new THREE.Vector3(0, 1, 0), HEIGHT_STAND - 0.15,
      groups(GROUP.PLAYER, GROUP.STATIC | GROUP.PROP), this.collider,
    );
    return !!hit;
  }

  lateUpdate(dt, ctx) {
    const cam = ctx.camera;
    const t = ctx.time.elapsed;

    // Figure-eight head bob — vertical at 2x the lateral rate reads as a gait.
    const bob = this._bobAmount;
    const bobY = Math.sin(this._bobPhase * 2) * 0.032 * bob;
    const bobX = Math.sin(this._bobPhase) * 0.036 * bob;

    // Idle breathing keeps the frame alive when standing still.
    const breathe = (1 - bob) * Math.sin(t * 1.3) * 0.008;

    const shake = this._shake;
    const shakeX = shake ? (Math.sin(t * 63.1) + Math.sin(t * 27.7)) * 0.5 * shake * 0.045 : 0;
    const shakeY = shake ? (Math.sin(t * 71.3) + Math.sin(t * 31.1)) * 0.5 * shake * 0.045 : 0;

    cam.position.set(
      this.position.x + bobX * this._right.x,
      this.position.y + this.eyeHeight + bobY + breathe + this._landDip,
      this.position.z + bobX * this._right.z,
    );
    cam.position.x += shakeX;
    cam.position.y += shakeY;

    cam.rotation.order = 'YXZ';
    cam.rotation.y = this.yaw + this._recoil.y;
    cam.rotation.x = this.pitch + this._recoil.x + Math.sin(this._bobPhase * 2) * 0.004 * bob;
    cam.rotation.z = this._strafeRoll + Math.sin(this._bobPhase) * 0.006 * bob;

    // Sprint FOV punch sells speed more than any amount of extra bob.
    const fovTarget = 72 + (this.sprinting ? 7 : 0);
    if (Math.abs(cam.fov - fovTarget) > 0.01) {
      cam.fov += (fovTarget - cam.fov) * Math.min(1, 6 * dt);
      cam.updateProjectionMatrix();
    }
  }
}
