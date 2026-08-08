import * as THREE from 'three';
import { System } from '../engine/Engine.js';
import { GROUP, groups } from '../engine/Physics.js';
import { buildWeapon, NEON } from './WeaponModels.js';
import { Impacts } from '../combat/Impacts.js';

/**
 * ============================================================================
 *  WEAPONS — viewmodel, gunplay, impacts
 * ============================================================================
 *
 * Three procedurally modelled weapons (compact SMG, heavy revolver, rail
 * projector), full viewmodel animation, hitscan firing, and pooled impact VFX.
 *
 * ---------------------------------------------------------------------------
 *  EVENTS EMITTED  (HUD / Audio / AI listen for these)
 * ---------------------------------------------------------------------------
 *  weapon:fire      { weapon, name, ammo, reserve, magSize, charge, mode }
 *  weapon:hit       { point, normal, material, distance, damage, weapon, npc }
 *  weapon:reload    { weapon, duration, ammo, reserve }        reload started
 *  weapon:reloaded  { weapon, ammo, reserve }                  reload finished
 *  weapon:switch    { weapon, name, slot, ammo, reserve, magSize, mode }
 *  weapon:ammo      { weapon, ammo, reserve, magSize }         any ammo change
 *  weapon:dryfire   { weapon }
 *  weapon:ads       { weapon, active }
 *  weapon:charge    { weapon, charge }        rail projector charge 0..1
 *  weapon:inspect   { weapon }                revolver chamber check
 *
 *  LISTENS FOR
 *  weapon:request   { slot }   1-based slot; lets the HUD/RPG force a swap
 *
 *  Also emits the engine's `camera:recoil {pitch, yaw}` and `camera:shake
 *  {amount}` — this system never writes ctx.camera.position/rotation.
 *
 * ---------------------------------------------------------------------------
 *  HOW THE VIEWMODEL AVOIDS CLIPPING INTO WALLS
 * ---------------------------------------------------------------------------
 *  The viewmodel lives in the main scene under `viewRoot`, whose transform
 *  mirrors the camera every lateUpdate (so the Player still exclusively owns
 *  the camera object). Its materials remap gl_Position.z in the vertex shader
 *  into the nearest slice of the depth buffer — view depths ~0.10..0.25 m.
 *  The player capsule radius is 0.34 m, so no world surface can ever occupy
 *  that slice: the weapon is always in front, yet still depth-sorts correctly
 *  against itself and still writes sane depth for SSAO and transparency.
 *
 *  A narrow "viewmodel FOV" is emulated by scaling `fovGroup` by
 *  tan(camFov/2)/tan(vmFov/2) on X and Y only, which is exactly the ratio of
 *  the two projections. That also keeps the weapon a constant on-screen size
 *  through the Player's sprint FOV punch.
 *
 * ---------------------------------------------------------------------------
 *  BUDGET
 * ---------------------------------------------------------------------------
 *  Draw calls: 4-5 (active weapon parts) + 3 (muzzle flash, only while lit)
 *  + 6 (decals / sparks / smoke / debris / tracers / shells) + 1 (hit marker)
 *  = 14 worst case. 4 pooled non-shadow-casting PointLights. Everything is
 *  built in init() and recycled; nothing allocates GPU resources per shot.
 */

const DEG = Math.PI / 180;
const FIXED = 1 / 60;

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const win = (u, a, b) => clamp((u - a) / (b - a), 0, 1);
const ease = (x) => x * x * (3 - 2 * x);
/** Eased 0→1 ramp inside the window [a,b] of a normalised timeline. */
const seg = (u, a, b) => ease(win(u, a, b));
/** 0→1→0 there-and-back inside [a,b]. */
const bump = (u, a, b) => Math.sin(win(u, a, b) * Math.PI);

/* ------------------------------------------------------------------ */
/* Weapon table                                                        */
/* ------------------------------------------------------------------ */

const WEAPONS = [
  {
    id: 'wasp',
    slot: 1,
    mode: 'auto',
    rpm: 880,
    damage: 13,
    range: 170,
    magSize: 32,
    reserve: 256,
    reloadTime: 2.0,
    holsterTime: 0.20,
    drawTime: 0.34,
    // spread is a half-angle in radians
    spread: { base: 0.0045, perShot: 0.0052, max: 0.052, decay: 6.2, move: 0.022, air: 0.03, ads: 0.28 },
    recoil: { pitch: 0.72, yaw: 0.26, back: 0.030, up: 0.010, rot: 0.42, roll: 0.30, shake: 0.05 },
    flash: { color: 0xffd9a0, light: 0xffc26a, scale: 0.85, power: 26, life: 0.045 },
    tracer: { every: 3, color: NEON.ice, width: 0.010, life: 0.075, speed: 520 },
    shells: true,
    accent: NEON.cyan,
    vmFov: 55, vmFovAds: 41, adsFov: 62,
    hip: { pos: [0.129, -0.089, -0.440], rot: [0.012, -0.055, 0.020] },
    ads: { z: -0.345 },
    sprint: { pos: [0.085, -0.150, -0.300], rot: [-0.20, 0.66, 0.44] },
    bob: { amp: 0.024, rot: 0.030 },
  },
  {
    id: 'magnat',
    slot: 2,
    mode: 'semi',
    rpm: 172,
    damage: 62,
    range: 260,
    magSize: 6,
    reserve: 48,
    reloadTime: 2.55,
    holsterTime: 0.24,
    drawTime: 0.40,
    spread: { base: 0.0022, perShot: 0.020, max: 0.075, decay: 3.6, move: 0.026, air: 0.036, ads: 0.18 },
    recoil: { pitch: 2.55, yaw: 0.70, back: 0.075, up: 0.030, rot: 1.35, roll: 0.55, shake: 0.30 },
    flash: { color: 0xffe0b0, light: 0xffb060, scale: 1.45, power: 62, life: 0.062 },
    tracer: { every: 1, color: 0xffd08a, width: 0.008, life: 0.06, speed: 720 },
    shells: false,
    accent: NEON.amber,
    vmFov: 55, vmFovAds: 40, adsFov: 58,
    hip: { pos: [0.124, -0.068, -0.420], rot: [0.022, -0.070, 0.030] },
    ads: { z: -0.305 },
    sprint: { pos: [0.090, -0.140, -0.290], rot: [-0.24, 0.72, 0.48] },
    bob: { amp: 0.030, rot: 0.036 },
  },
  {
    id: 'voltline',
    slot: 3,
    mode: 'charge',
    rpm: 70,
    damage: 155,
    range: 420,
    magSize: 5,
    reserve: 20,
    reloadTime: 2.4,
    holsterTime: 0.26,
    drawTime: 0.44,
    chargeTime: 0.95,
    minCharge: 0.22,
    spread: { base: 0.0008, perShot: 0.006, max: 0.026, decay: 3.0, move: 0.012, air: 0.018, ads: 0.15 },
    recoil: { pitch: 2.05, yaw: 0.34, back: 0.095, up: 0.026, rot: 1.05, roll: 0.22, shake: 0.42 },
    flash: { color: 0xffa8ff, light: 0xd070ff, scale: 1.7, power: 90, life: 0.09 },
    tracer: { every: 1, color: NEON.magenta, width: 0.045, life: 0.16, speed: 0 },
    shells: false,
    accent: NEON.violet,
    vmFov: 55, vmFovAds: 39, adsFov: 54,
    hip: { pos: [0.130, -0.074, -0.400], rot: [0.014, -0.050, 0.018] },
    ads: { z: -0.320 },
    sprint: { pos: [0.092, -0.145, -0.270], rot: [-0.22, 0.68, 0.42] },
    bob: { amp: 0.028, rot: 0.032 },
  },
];

/* ------------------------------------------------------------------ */

export class Weapons extends System {
  static id = 'weapons';
  order = 55;

  constructor() {
    super();
    this.slots = [];
    this.index = 0;

    this._fireTimer = 0;
    this._spread = 0;
    this._charge = 0;
    this._charging = false;
    this._adsHeld = false;
    this._ads = 0;
    this._sprint = 0;
    this._bobPhase = 0;
    this._bobAmount = 0;
    this._clickFrame = -1;
    this._heat = 0;
    this._bolt = 0;
    this._hammer = 1;
    this._cylTarget = 0;
    this._cyl = 0;
    this._hitFlash = 0;
    this._hitCritical = 0;
    this._flashTimer = 0;
    this._fovR = 1.3;

    this.state = 'draw';
    this.anim = { t: 0, dur: 0.4, kind: 'draw', fired: false, next: -1 };

    this._kickPos = new THREE.Vector3();
    this._kickPosVel = new THREE.Vector3();
    this._kickRot = new THREE.Vector3();
    this._kickRotVel = new THREE.Vector3();
    this._sway = new THREE.Vector2();
    this._swayVel = new THREE.Vector2();
    this._prevYaw = 0;
    this._prevPitch = 0;

    this._pos = new THREE.Vector3();
    this._rot = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
    this._tmp3 = new THREE.Vector3();
    this._muzzleV = new THREE.Vector3();
    this._endV = new THREE.Vector3();
    this._origin = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._shotIndex = 0;
    this._invCamQ = new THREE.Quaternion();
    this._glowChan = new THREE.Vector4(1, 1, 1, 0);
    this._disposables = [];
  }

  /* ---------------------------------------------------------------- */
  /* init                                                             */
  /* ---------------------------------------------------------------- */

  async init(ctx) {
    this.ctx = ctx;

    this.viewRoot = new THREE.Group();
    this.viewRoot.name = 'Viewmodel';
    this.viewRoot.matrixAutoUpdate = true;
    this.viewRoot.frustumCulled = false;
    ctx.scene.add(this.viewRoot);

    this.fovGroup = new THREE.Group();
    this.fovGroup.name = 'ViewmodelFov';
    this.viewRoot.add(this.fovGroup);

    this.envRT = this._buildEnvMap(ctx);
    this.vmMaterial = this._makeViewmodelMaterial(this.envRT.texture, 'gun');
    this._disposables.push(this.vmMaterial);

    for (const cfg of WEAPONS) {
      const model = buildWeapon(cfg.id, this.vmMaterial);
      model.root.visible = false;
      this.fovGroup.add(model.root);
      this._disposables.push(...model.geos);
      this.slots.push({
        cfg,
        model,
        ammo: cfg.magSize,
        reserve: cfg.reserve,
      });
    }

    this._buildFlash();
    this._buildHitMarker(ctx);

    this.impacts = new Impacts(ctx);

    this._onSwitchRequest = ({ slot }) => this._requestSwitch((slot | 0) - 1);
    ctx.events.on('weapon:request', this._onSwitchRequest);

    this.index = 0;
    this._equip(0, true);
    this.state = 'draw';
    this.anim = { t: 0, dur: this.current.cfg.drawTime, kind: 'draw', fired: false, next: -1 };
  }

  get current() { return this.slots[this.index]; }

  /* ---------------------------------------------------------------- */
  /* Procedural environment probe — gives the metal something to       */
  /* reflect without adding a single light to the scene.               */
  /* ---------------------------------------------------------------- */

  _buildEnvMap(ctx) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    const c = canvas.getContext('2d');

    const sky = c.createLinearGradient(0, 0, 0, 128);
    sky.addColorStop(0.00, '#05070f');
    sky.addColorStop(0.42, '#171029');
    sky.addColorStop(0.52, '#3a1440');
    sky.addColorStop(0.58, '#12131f');
    sky.addColorStop(1.00, '#04060a');
    c.fillStyle = sky;
    c.fillRect(0, 0, 256, 128);

    // Horizon light pollution.
    const glowBand = c.createLinearGradient(0, 46, 0, 78);
    glowBand.addColorStop(0, 'rgba(255,45,120,0)');
    glowBand.addColorStop(0.5, 'rgba(255,60,140,0.55)');
    glowBand.addColorStop(1, 'rgba(255,45,120,0)');
    c.fillStyle = glowBand;
    c.fillRect(0, 46, 256, 32);

    // Neon signage: vertical bars of saturated colour around the horizon.
    const bars = [
      [14, 0.9, '#36f2ff'], [44, 0.6, '#ff2f8e'], [78, 1.0, '#a060ff'],
      [112, 0.5, '#ffa32c'], [150, 0.85, '#36f2ff'], [186, 0.7, '#ff2f8e'],
      [214, 1.0, '#9dff3c'], [240, 0.6, '#ffffff'],
    ];
    for (const [x, a, col] of bars) {
      c.globalAlpha = a;
      c.fillStyle = col;
      c.fillRect(x, 48, 5, 26);
      c.globalAlpha = a * 0.35;
      c.fillRect(x - 6, 44, 17, 34);
    }
    c.globalAlpha = 1;

    // Lit windows above the skyline.
    c.fillStyle = '#cfe8ff';
    for (let i = 0; i < 90; i++) {
      const x = (i * 37) % 256;
      const y = 8 + ((i * 53) % 34);
      c.globalAlpha = 0.10 + ((i * 17) % 9) / 30;
      c.fillRect(x, y, 3, 2);
    }
    c.globalAlpha = 1;

    // Wet street bounce below.
    const floor = c.createLinearGradient(0, 78, 0, 128);
    floor.addColorStop(0, 'rgba(120,40,90,0.5)');
    floor.addColorStop(1, 'rgba(4,6,12,1)');
    c.fillStyle = floor;
    c.fillRect(0, 78, 256, 50);

    const tex = new THREE.CanvasTexture(canvas);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    const rt = ctx.sys.assets.pmrem.fromEquirectangular(tex);
    tex.dispose();
    return rt;
  }

  /* ---------------------------------------------------------------- */
  /* Viewmodel material                                               */
  /* ---------------------------------------------------------------- */

  _makeViewmodelMaterial(envMap, key) {
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      metalness: 0.9,
      roughness: 0.4,
      envMap,
      envMapIntensity: 2.1,
      emissive: 0x000000,
      fog: false,
      dithering: true,
    });
    mat.customProgramCacheKey = () => `viewmodel-${key}`;
    const chan = this._glowChan;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGlowChan = { value: chan };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aMRE;\nvarying vec4 vMRE;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvMRE = aMRE;')
        // Squash the viewmodel into the nearest sliver of the depth range
        // (view depth ~0.10..0.25m). Nothing in the world can get that close
        // to the eye, so the gun can never clip through a wall — but it still
        // depth-sorts against itself and writes usable depth for post FX.
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\n\tgl_Position.z = ( -0.90 + ( gl_Position.z / gl_Position.w + 1.0 ) * 0.55 ) * gl_Position.w;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec4 vMRE;\nuniform vec4 uGlowChan;')
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor = vMRE.y;')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n\tmetalnessFactor = vMRE.x;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
	float gChan = vMRE.w;
	float gMul = uGlowChan.x;
	if ( gChan > 0.5 ) gMul = uGlowChan.y;
	if ( gChan > 1.5 ) gMul = uGlowChan.z;
	if ( gChan > 2.5 ) gMul = uGlowChan.w;
	totalEmissiveRadiance += diffuseColor.rgb * vMRE.z * gMul;`,
        );
    };
    return mat;
  }

  /** Same depth remap for the unlit additive bits of the viewmodel. */
  _patchBasicDepth(mat, key) {
    mat.customProgramCacheKey = () => `viewmodel-basic-${key}`;
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\n\tgl_Position.z = ( -0.92 + ( gl_Position.z / gl_Position.w + 1.0 ) * 0.54 ) * gl_Position.w;',
      );
    };
    return mat;
  }

  /* ---------------------------------------------------------------- */
  /* Muzzle flash rig (lives at the active weapon's muzzle anchor)     */
  /* ---------------------------------------------------------------- */

  _buildFlash() {
    const ctx = this.ctx;
    const glowTex = ctx.sys.assets.canvasTexture('vfx-flashglow', 128, (c, s) => {
      const h = s / 2;
      const g = c.createRadialGradient(h, h, 0, h, h, h);
      g.addColorStop(0.00, 'rgba(255,255,255,1)');
      g.addColorStop(0.14, 'rgba(255,238,200,0.86)');
      g.addColorStop(0.36, 'rgba(255,180,90,0.30)');
      g.addColorStop(1.00, 'rgba(255,120,40,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
      // Star spikes give the bloom a shape to smear.
      c.strokeStyle = 'rgba(255,245,220,0.7)';
      c.lineWidth = 3;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 8;
        c.beginPath();
        c.moveTo(h, h);
        c.lineTo(h + Math.cos(a) * h * 0.96, h + Math.sin(a) * h * 0.96);
        c.stroke();
      }
    }, { srgb: true, wrap: THREE.ClampToEdgeWrapping });

    this.flashSolidMat = this._patchBasicDepth(new THREE.MeshBasicMaterial({
      color: new THREE.Color(4, 3.1, 1.8),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    }), 'solid');
    this.flashGlowMat = this._patchBasicDepth(new THREE.MeshBasicMaterial({
      map: glowTex,
      color: new THREE.Color(3.2, 2.4, 1.4),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
    }), 'glow');
    this._disposables.push(this.flashSolidMat, this.flashGlowMat);

    const rig = new THREE.Group();
    rig.visible = false;
    rig.renderOrder = 20;

    const coreGeo = new THREE.OctahedronGeometry(0.05, 0);
    const core = new THREE.Mesh(coreGeo, this.flashSolidMat);
    core.scale.set(0.7, 0.7, 2.2);
    core.frustumCulled = false;
    rig.add(core);

    const petalGeo = new THREE.ConeGeometry(0.07, 0.16, 6, 1, true);
    petalGeo.rotateX(-Math.PI / 2);
    petalGeo.translate(0, 0, -0.05);
    const petals = new THREE.Mesh(petalGeo, this.flashSolidMat);
    petals.frustumCulled = false;
    rig.add(petals);

    const glowGeo = new THREE.PlaneGeometry(0.42, 0.42);
    const glow = new THREE.Mesh(glowGeo, this.flashGlowMat);
    glow.position.z = -0.02;
    glow.frustumCulled = false;
    rig.add(glow);

    this._disposables.push(coreGeo, petalGeo, glowGeo);
    this.flashRig = rig;
    this.flashParts = { core, petals, glow };
  }

  _buildHitMarker(ctx) {
    const tex = ctx.sys.assets.canvasTexture('vfx-hitmarker', 128, (c, s) => {
      c.clearRect(0, 0, s, s);
      c.strokeStyle = '#ffffff';
      c.lineCap = 'round';
      c.lineWidth = 8;
      const h = s / 2;
      const i0 = s * 0.16;
      const i1 = s * 0.40;
      for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        c.beginPath();
        c.moveTo(h + dx * i0, h + dy * i0);
        c.lineTo(h + dx * i1, h + dy * i1);
        c.stroke();
      }
    }, { srgb: true, wrap: THREE.ClampToEdgeWrapping });

    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: new THREE.Color(2.4, 2.4, 2.4),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      fog: false,
    });
    const geo = new THREE.PlaneGeometry(0.11, 0.11);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(0, 0, -1);
    mesh.frustumCulled = false;
    mesh.renderOrder = 40;
    mesh.visible = false;
    this.viewRoot.add(mesh);
    this.hitMarker = mesh;
    this.hitMarkerMat = mat;
    this._disposables.push(geo, mat);
  }

  /* ---------------------------------------------------------------- */
  /* Equipping                                                        */
  /* ---------------------------------------------------------------- */

  _equip(index, silent = false) {
    for (let i = 0; i < this.slots.length; i++) {
      this.slots[i].model.root.visible = i === index;
    }
    this.index = index;
    const w = this.current;
    this._spread = 0;
    this._charge = 0;
    this._charging = false;
    this._bolt = 0;
    this._hammer = 1;
    this._cyl = 0;
    this._cylTarget = 0;
    this._resetNodes(w);
    w.model.anchors.muzzle.add(this.flashRig);
    this.flashRig.visible = false;
    if (!silent) {
      this.ctx.events.emit('weapon:switch', {
        weapon: w.cfg.id,
        name: w.model.name,
        slot: w.cfg.slot,
        ammo: w.ammo,
        reserve: w.reserve,
        magSize: w.cfg.magSize,
        mode: w.cfg.mode,
      });
    }
  }

  _resetNodes(w) {
    for (const node of Object.values(w.model.nodes)) {
      node.position.copy(node.userData.rest);
      node.rotation.set(0, 0, 0);
      node.visible = true;
    }
  }

  _requestSwitch(index) {
    if (index < 0 || index >= this.slots.length) return;
    if (index === this.index && this.state !== 'holster') return;
    if (this.state === 'holster') { this.anim.next = index; return; }
    this.state = 'holster';
    this.anim = { t: 0, dur: this.current.cfg.holsterTime, kind: 'holster', fired: false, next: index };
    this._charging = false;
    this._charge = 0;
  }

  /* ---------------------------------------------------------------- */
  /* fixedUpdate — gameplay                                           */
  /* ---------------------------------------------------------------- */

  fixedUpdate(dt, ctx) {
    const input = ctx.sys.input;
    const acting = !ctx.state.inMenu;
    const w = this.current;
    const cfg = w.cfg;

    // ---- weapon select ----
    if (acting) {
      if (input.pressed('weapon1')) this._requestSwitch(0);
      else if (input.pressed('weapon2')) this._requestSwitch(1);
      else if (input.pressed('weapon3')) this._requestSwitch(2);
    }

    // ---- animation clock ----
    this._advanceAnim(dt, ctx);

    // ---- aim down sights ----
    const player = ctx.player;
    const sprinting = !!player?.sprinting;
    const canAds = acting && !sprinting && this.state === 'idle';
    const wantAds = canAds && input.mouse.right;
    if (wantAds !== this._adsHeld) {
      this._adsHeld = wantAds;
      ctx.events.emit('weapon:ads', { weapon: cfg.id, active: wantAds });
    }
    this._ads += ((wantAds ? 1 : 0) - this._ads) * Math.min(1, 13 * dt);
    this._sprint += ((sprinting && this.state === 'idle' ? 1 : 0) - this._sprint) * Math.min(1, 9 * dt);

    // ---- reload / inspect ----
    if (acting && input.pressed('reload') && this.state === 'idle') {
      if (w.ammo >= cfg.magSize && cfg.id === 'magnat') this._beginInspect();
      else if (w.ammo < cfg.magSize && w.reserve > 0) this._beginReload();
    }

    // ---- trigger ----
    this._fireTimer = Math.max(0, this._fireTimer - dt);
    const canShoot = acting && this.state === 'idle' && this._sprint < 0.55;

    if (cfg.mode === 'charge') {
      this._updateCharge(dt, ctx, canShoot, input);
    } else {
      const pull = cfg.mode === 'auto' ? input.mouse.left : this._consumeClick(ctx);
      if (canShoot && pull) {
        if (w.ammo > 0) {
          if (this._fireTimer <= 0) this._fire(ctx, 1);
        } else if (cfg.mode === 'semi' || this._fireTimer <= 0) {
          this._dryFire(ctx);
        }
      }
    }

    // ---- spread settles when you stop shooting ----
    const moveSpread = this._moveSpread(player, cfg);
    const rest = cfg.spread.base + moveSpread;
    this._spread += (rest - this._spread) * Math.min(1, cfg.spread.decay * dt);
    this._spread = clamp(this._spread, 0, cfg.spread.max);

    // ---- mechanical decays ----
    this._heat = Math.max(0, this._heat - dt * 7.5);
    this._bolt = Math.max(0, this._bolt - dt * 16);
    this._hitFlash = Math.max(0, this._hitFlash - dt * 5.5);
    this._hitCritical = Math.max(0, this._hitCritical - dt * 5.5);
    this._flashTimer = Math.max(0, this._flashTimer - dt);
    if (this.state === 'idle') this._hammer = Math.min(1, this._hammer + dt * 7);
    this._cyl += (this._cylTarget - this._cyl) * Math.min(1, 16 * dt);
  }

  _moveSpread(player, cfg) {
    if (!player) return 0;
    if (!player.grounded) return cfg.spread.air;
    const speed = Math.hypot(player.velocity.x, player.velocity.z);
    return cfg.spread.move * clamp(speed / 4.1, 0, 1.9) * (player.crouching ? 0.4 : 1);
  }

  _consumeClick(ctx) {
    if (this._clickFrame === ctx.time.frame) return false;
    if (!ctx.sys.input.clickedLeft()) return false;
    this._clickFrame = ctx.time.frame;
    return true;
  }

  _updateCharge(dt, ctx, canShoot, input) {
    const w = this.current;
    const cfg = w.cfg;
    const holding = canShoot && input.mouse.left && w.ammo > 0;
    if (holding) {
      if (!this._charging) {
        this._charging = true;
        this._charge = 0;
      }
      this._charge = Math.min(1, this._charge + dt / cfg.chargeTime);
    } else if (this._charging) {
      this._charging = false;
      const c = this._charge;
      this._charge = 0;
      if (c >= cfg.minCharge && w.ammo > 0 && this._fireTimer <= 0) {
        ctx.events.emit('weapon:charge', { weapon: cfg.id, charge: c });
        this._fire(ctx, 0.4 + c * 0.6);
      }
    } else if (canShoot && input.mouse.left && w.ammo <= 0 && this._consumeClick(ctx)) {
      this._dryFire(ctx);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Firing                                                           */
  /* ---------------------------------------------------------------- */

  _fire(ctx, power) {
    const w = this.current;
    const cfg = w.cfg;
    w.ammo--;
    this._fireTimer = 60 / cfg.rpm;
    this._spread = Math.min(cfg.spread.max, this._spread + cfg.spread.perShot * (this._ads > 0.5 ? 0.55 : 1));
    this._heat = 1;
    this._bolt = 1;
    this._hammer = 0;
    this._cylTarget += Math.PI / 3;
    this._flashTimer = cfg.flash.life * (0.7 + power * 0.5);
    this._shotIndex++;

    // --- camera kick: the Player owns the camera, we only request it ---
    const rand = (Math.random() - 0.5) * 2;
    const adsDamp = 1 - this._ads * 0.35;
    ctx.events.emit('camera:recoil', {
      pitch: cfg.recoil.pitch * power * adsDamp,
      yaw: cfg.recoil.yaw * rand * power * adsDamp,
    });
    if (cfg.recoil.shake > 0.01) {
      ctx.events.emit('camera:shake', { amount: cfg.recoil.shake * power });
    }

    // --- viewmodel kick springs ---
    this._kickPosVel.z += cfg.recoil.back * power * 62 * adsDamp;
    this._kickPosVel.y += cfg.recoil.up * power * 62 * adsDamp;
    this._kickPosVel.x += rand * cfg.recoil.back * 14 * adsDamp;
    this._kickRotVel.x += cfg.recoil.rot * power * 26 * adsDamp;
    this._kickRotVel.z += rand * cfg.recoil.roll * power * 22 * adsDamp;
    this._kickRotVel.y += rand * cfg.recoil.roll * power * 9 * adsDamp;

    // --- hitscan ---
    const cam = ctx.camera;
    this._origin.copy(cam.position);
    this._dir.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
    this._applySpread(this._dir, this._spread * (this._ads > 0.001 ? lerp(1, cfg.spread.ads, this._ads) : 1));

    const muzzle = this._anchorWorld(w.model.anchors.muzzle, this._muzzleV);
    const hit = ctx.physics.raycast(
      this._origin,
      this._dir,
      cfg.range,
      groups(GROUP.PROJECTILE, GROUP.STATIC | GROUP.NPC | GROUP.PROP),
      ctx.player?.collider ?? null,
    );

    const end = this._endV.copy(this._origin).addScaledVector(this._dir, hit ? hit.distance : cfg.range);

    // --- tracer ---
    if (cfg.tracer.every === 1 || this._shotIndex % cfg.tracer.every === 0) {
      const width = cfg.tracer.width * (cfg.mode === 'charge' ? 0.4 + power * 0.9 : 1);
      this.impacts.spawnTracer(
        muzzle, end, cfg.tracer.color, width,
        cfg.tracer.life * (cfg.mode === 'charge' ? 1 + power : 1),
        cfg.tracer.speed,
      );
    }

    // --- muzzle flash light in the world ---
    this.impacts.flashLight(
      muzzle, cfg.flash.light, cfg.flash.power * power,
      cfg.flash.life * 1.6, 8 + cfg.flash.power * 0.18,
    );

    // --- smoke at the muzzle ---
    for (let i = 0; i < (cfg.mode === 'charge' ? 3 : 1); i++) {
      this._tmp3.copy(this._dir).multiplyScalar(1.4 + Math.random() * 1.6);
      this._tmp3.y += 0.5;
      this.impacts.spawnSmoke(muzzle, this._tmp3, 0x9aa0ac, 0.05 + Math.random() * 0.05, 0.45, 0.16);
    }

    // --- shell ejection ---
    if (cfg.shells) this._ejectShell(ctx, w);

    if (hit) this._registerHit(ctx, hit, cfg, power);

    ctx.events.emit('weapon:fire', {
      weapon: cfg.id,
      name: w.model.name,
      ammo: w.ammo,
      reserve: w.reserve,
      magSize: cfg.magSize,
      charge: power,
      mode: cfg.mode,
    });
    ctx.events.emit('weapon:ammo', {
      weapon: cfg.id, ammo: w.ammo, reserve: w.reserve, magSize: cfg.magSize,
    });
  }

  _applySpread(dir, halfAngle) {
    if (halfAngle <= 0.00001) return;
    // Uniform disc in the plane perpendicular to the shot.
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * halfAngle;
    this._tmp.set(0, 1, 0);
    if (Math.abs(dir.y) > 0.95) this._tmp.set(1, 0, 0);
    const right = this._tmp.cross(dir).normalize();
    const up = this._tmp2.crossVectors(dir, right);
    dir.addScaledVector(right, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();
  }

  _registerHit(ctx, hit, cfg, power) {
    const membership = (hit.collider.collisionGroups() >>> 16) & 0xffff;
    const isNpc = (membership & GROUP.NPC) !== 0;
    const isProp = (membership & GROUP.PROP) !== 0;
    let surface;
    if (isNpc) surface = 'flesh';
    else if (cfg.mode === 'charge') surface = 'energy';
    else if (isProp) surface = 'metal';
    else if (hit.normal.y > 0.6 && hit.point.y < 0.8) surface = 'asphalt';
    else surface = 'concrete';

    this.impacts.impact(hit.point, hit.normal, surface, clamp(power * (cfg.damage / 70), 0.25, 1.4));

    // Shove dynamic props around — the world should react to being shot.
    const rb = hit.collider.parent?.();
    if (rb && typeof rb.isDynamic === 'function' && rb.isDynamic()) {
      const j = cfg.damage * 0.014 * power;
      rb.applyImpulseAtPoint(
        { x: this._dir.x * j, y: this._dir.y * j + j * 0.25, z: this._dir.z * j },
        { x: hit.point.x, y: hit.point.y, z: hit.point.z },
        true,
      );
    }

    if (isNpc || isProp) {
      this._hitFlash = 1;
      if (isNpc) this._hitCritical = 1;
    } else {
      this._hitFlash = Math.max(this._hitFlash, 0.45);
    }

    ctx.events.emit('weapon:hit', {
      point: hit.point,
      normal: hit.normal,
      material: surface,
      distance: hit.distance,
      damage: cfg.damage * power,
      weapon: cfg.id,
      npc: isNpc,
    });
  }

  _dryFire(ctx) {
    const w = this.current;
    this._fireTimer = 0.28;
    this._kickRotVel.x += 1.2;
    ctx.events.emit('weapon:dryfire', { weapon: w.cfg.id });
    if (w.reserve > 0 && this.state === 'idle') this._beginReload();
  }

  _ejectShell(ctx, w, scale = 1, jitter = 1) {
    const port = this._anchorWorld(w.model.anchors.eject, this._tmp3);
    const cam = ctx.camera;
    const vel = this._tmp
      .set(1, 0, 0)
      .applyQuaternion(cam.quaternion)
      .multiplyScalar((1.9 + Math.random() * 1.1) * jitter);
    vel.y += 1.5 + Math.random() * 0.7;
    vel.addScaledVector(this._tmp2.set(0, 0, -1).applyQuaternion(cam.quaternion), 0.5);
    const pv = ctx.player?.velocity;
    if (pv) vel.add(pv);
    this.impacts.ejectShell(port, vel, scale);
  }

  /** Map a viewmodel anchor back into true world space (undoing the FOV scale). */
  _anchorWorld(obj, out) {
    obj.updateWorldMatrix(true, false);
    out.setFromMatrixPosition(obj.matrixWorld);
    out.sub(this.viewRoot.position);
    out.applyQuaternion(this._invCamQ);
    out.x /= this._fovR;
    out.y /= this._fovR;
    out.applyQuaternion(this.viewRoot.quaternion);
    out.add(this.viewRoot.position);
    return out;
  }

  /* ---------------------------------------------------------------- */
  /* Reload / inspect / switch state machine                          */
  /* ---------------------------------------------------------------- */

  _beginReload() {
    const w = this.current;
    this.state = 'reload';
    this.anim = { t: 0, dur: w.cfg.reloadTime, kind: 'reload', fired: false, next: -1 };
    this._adsHeld = false;
    this._charging = false;
    this._charge = 0;
    this.ctx.events.emit('weapon:reload', {
      weapon: w.cfg.id, duration: w.cfg.reloadTime, ammo: w.ammo, reserve: w.reserve,
    });
  }

  _beginInspect() {
    const w = this.current;
    this.state = 'inspect';
    this.anim = { t: 0, dur: 1.7, kind: 'inspect', fired: false, next: -1 };
    this.ctx.events.emit('weapon:inspect', { weapon: w.cfg.id });
  }

  _advanceAnim(dt, ctx) {
    if (this.state === 'idle') return;
    const a = this.anim;
    const prev = a.t;
    a.t += dt;
    const u = a.t / a.dur;
    const w = this.current;
    const cfg = w.cfg;

    if (a.kind === 'reload') {
      // The magazine/cylinder is refilled at the moment it seats.
      const seat = cfg.id === 'magnat' ? 0.56 : cfg.id === 'voltline' ? 0.72 : 0.68;
      if (!a.fired && u >= seat) {
        a.fired = true;
        const need = cfg.magSize - w.ammo;
        const take = Math.min(need, w.reserve);
        w.ammo += take;
        w.reserve -= take;
        ctx.events.emit('weapon:ammo', {
          weapon: cfg.id, ammo: w.ammo, reserve: w.reserve, magSize: cfg.magSize,
        });
      }
      // Revolver: cases hit the pavement when the ejector rod is struck.
      if (cfg.id === 'magnat' && prev / a.dur < 0.34 && u >= 0.34) {
        for (let i = 0; i < 6; i++) this._ejectShell(ctx, w, 1.35, 0.8 + Math.random() * 0.4);
      }
      if (cfg.id === 'voltline' && prev / a.dur < 0.30 && u >= 0.30) {
        this._ejectShell(ctx, w, 2.6);
      }
    }

    if (a.t >= a.dur) {
      if (a.kind === 'holster') {
        const next = a.next >= 0 ? a.next : this.index;
        this._equip(next);
        this.state = 'draw';
        this.anim = { t: 0, dur: this.current.cfg.drawTime, kind: 'draw', fired: false, next: -1 };
        return;
      }
      if (a.kind === 'reload') {
        ctx.events.emit('weapon:reloaded', { weapon: cfg.id, ammo: w.ammo, reserve: w.reserve });
      }
      this.state = 'idle';
      this._resetNodes(w);
    }
  }

  /* ---------------------------------------------------------------- */
  /* lateUpdate — viewmodel animation                                 */
  /* ---------------------------------------------------------------- */

  lateUpdate(dt, ctx) {
    const cam = ctx.camera;
    const w = this.current;
    const cfg = w.cfg;
    const d = Math.min(dt, 0.05);

    // ---- ADS zoom. Only touched while actually aiming, so the Player keeps
    // ---- full ownership of the FOV the rest of the time.
    if (this._ads > 0.001) {
      cam.fov = lerp(72, cfg.adsFov, this._ads);
      cam.updateProjectionMatrix();
    }

    // ---- mirror the camera; never write to it ----
    this.viewRoot.position.copy(cam.position);
    this.viewRoot.quaternion.copy(cam.quaternion);
    this._invCamQ.copy(cam.quaternion).invert();

    const vmFov = lerp(cfg.vmFov, cfg.vmFovAds, this._ads);
    this._fovR = Math.tan(cam.fov * 0.5 * DEG) / Math.tan(vmFov * 0.5 * DEG);
    this.fovGroup.scale.set(this._fovR, this._fovR, 1);

    this._updateSway(d, cam);
    this._updateBob(d, ctx);
    this._updateKick(d);
    this._composePose(d, ctx);
    this._updateGlow(d, ctx);
    this._updateFlash(d);
    this._updateHitMarker(d, cam);

    this.impacts.update(dt);
  }

  _updateSway(dt, cam) {
    let dy = cam.rotation.y - this._prevYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const dx = cam.rotation.x - this._prevPitch;
    this._prevYaw = cam.rotation.y;
    this._prevPitch = cam.rotation.x;

    // The weapon is heavy: it gets dragged after the view, then springs back.
    const drag = 26 * (1 - this._ads * 0.62);
    this._swayVel.x -= clamp(dy, -0.25, 0.25) * drag;
    this._swayVel.y -= clamp(dx, -0.25, 0.25) * drag;
    const k = 90;
    const c = 15;
    this._swayVel.x += (-this._sway.x * k - this._swayVel.x * c) * dt;
    this._swayVel.y += (-this._sway.y * k - this._swayVel.y * c) * dt;
    this._sway.x = clamp(this._sway.x + this._swayVel.x * dt, -0.09, 0.09);
    this._sway.y = clamp(this._sway.y + this._swayVel.y * dt, -0.07, 0.07);
  }

  _updateBob(dt, ctx) {
    const p = ctx.player;
    const speed = p ? Math.hypot(p.velocity.x, p.velocity.z) : 0;
    const grounded = p ? p.grounded : true;
    const target = grounded ? clamp(speed / 4.1, 0, 1.7) : 0;
    this._bobAmount += (target - this._bobAmount) * Math.min(1, 6 * dt);
    this._bobPhase += speed * dt * (p?.sprinting ? 4.1 : 5.0);
  }

  _updateKick(dt) {
    // Critically-ish damped springs: sharp punch, quick settle, tiny overshoot.
    const kp = 210;
    const cp = 21;
    const kr = 190;
    const cr = 19;
    this._kickPosVel.x += (-this._kickPos.x * kp - this._kickPosVel.x * cp) * dt;
    this._kickPosVel.y += (-this._kickPos.y * kp - this._kickPosVel.y * cp) * dt;
    this._kickPosVel.z += (-this._kickPos.z * kp - this._kickPosVel.z * cp) * dt;
    this._kickPos.addScaledVector(this._kickPosVel, dt);
    this._kickRotVel.x += (-this._kickRot.x * kr - this._kickRotVel.x * cr) * dt;
    this._kickRotVel.y += (-this._kickRot.y * kr - this._kickRotVel.y * cr) * dt;
    this._kickRotVel.z += (-this._kickRot.z * kr - this._kickRotVel.z * cr) * dt;
    this._kickRot.addScaledVector(this._kickRotVel, dt);
  }

  /** Builds the final root transform out of every contributing layer. */
  _composePose(dt, ctx) {
    const w = this.current;
    const cfg = w.cfg;
    const root = w.model.root;
    const t = ctx.time.elapsed;
    const ads = this._ads;

    // hip <-> ADS. The ADS pose is derived from the sight anchor so the
    // irons/optic land dead centre without hand-tuned numbers.
    const sight = w.model.anchors.sight.position;
    const hipP = cfg.hip.pos;
    const hipR = cfg.hip.rot;
    this._pos.set(
      lerp(hipP[0], -sight.x, ads),
      lerp(hipP[1], -sight.y, ads),
      lerp(hipP[2], cfg.ads.z, ads),
    );
    this._rot.set(lerp(hipR[0], 0, ads), lerp(hipR[1], 0, ads), lerp(hipR[2], 0, ads));

    // sprint low-ready
    const sp = this._sprint * (1 - ads);
    if (sp > 0.001) {
      this._pos.x = lerp(this._pos.x, cfg.sprint.pos[0], sp);
      this._pos.y = lerp(this._pos.y, cfg.sprint.pos[1], sp);
      this._pos.z = lerp(this._pos.z, cfg.sprint.pos[2], sp);
      this._rot.x = lerp(this._rot.x, cfg.sprint.rot[0], sp);
      this._rot.y = lerp(this._rot.y, cfg.sprint.rot[1], sp);
      this._rot.z = lerp(this._rot.z, cfg.sprint.rot[2], sp);
    }

    // idle breathing — keeps the frame alive when standing still
    const still = (1 - this._bobAmount) * (1 - sp);
    this._pos.y += Math.sin(t * 1.15) * 0.0035 * still;
    this._pos.x += Math.sin(t * 0.83 + 1.1) * 0.0028 * still;
    this._rot.z += Math.sin(t * 0.71) * 0.010 * still;
    this._rot.x += Math.sin(t * 1.15 + 0.4) * 0.008 * still;

    // walk / sprint bob
    const bobK = cfg.bob.amp * this._bobAmount * (1 - ads * 0.82) * (1 + sp * 0.85);
    const ph = this._bobPhase;
    this._pos.x += Math.sin(ph) * bobK;
    this._pos.y += (Math.cos(ph * 2) * 0.5 - 0.5) * bobK * 0.85;
    this._rot.z += Math.sin(ph) * cfg.bob.rot * this._bobAmount * (1 - ads * 0.85);
    this._rot.x += Math.cos(ph * 2) * cfg.bob.rot * 0.4 * this._bobAmount * (1 - ads * 0.85);

    // sway lag
    this._pos.x += this._sway.x * 0.55;
    this._pos.y += this._sway.y * 0.45;
    this._rot.y += this._sway.x * 1.9;
    this._rot.x += this._sway.y * -1.5;
    this._rot.z += this._sway.x * 1.1;

    // recoil
    this._pos.add(this._kickPos);
    this._rot.x += this._kickRot.x;
    this._rot.y += this._kickRot.y;
    this._rot.z += this._kickRot.z;

    // scripted sequences
    if (this.state !== 'idle') {
      const u = clamp((this.anim.t + ctx.time.alpha * FIXED) / this.anim.dur, 0, 1);
      if (this.anim.kind === 'holster') this._poseHolster(u);
      else if (this.anim.kind === 'draw') this._poseDraw(u);
      else if (this.anim.kind === 'inspect') this._poseInspect(u, w);
      else this._poseReload(u, w);
    } else {
      this._poseMechanics(w);
    }

    root.position.copy(this._pos);
    root.rotation.set(this._rot.x, this._rot.y, this._rot.z, 'YXZ');
  }

  /** Per-shot mechanical motion that runs during normal idle/firing. */
  _poseMechanics(w) {
    const n = w.model.nodes;
    if (n.bolt) {
      const rest = n.bolt.userData.rest;
      n.bolt.position.z = rest.z + Math.sin(this._bolt * Math.PI) * 0.052;
    }
    if (n.hammer) n.hammer.rotation.x = 0.52 * this._hammer;
    if (n.cyl) n.cyl.rotation.z = this._cyl;
    if (n.coils) n.coils.rotation.z = (this._chargeSpin ?? 0);
  }

  _poseHolster(u) {
    const e = ease(u);
    this._pos.y -= 0.34 * e;
    this._pos.z += 0.10 * e;
    this._rot.x -= 1.35 * e;
    this._rot.z += 0.35 * e;
  }

  _poseDraw(u) {
    // Overshoot slightly on the way up so the draw has a snap to it.
    const e = ease(u);
    const over = Math.sin(u * Math.PI) * 0.10;
    this._pos.y -= 0.34 * (1 - e) - over * 0.10;
    this._pos.z += 0.10 * (1 - e);
    this._rot.x -= 1.35 * (1 - e) - over * 0.55;
    this._rot.z += 0.35 * (1 - e);
    this._rot.y += 0.30 * (1 - e);
  }

  _poseReload(u, w) {
    const id = w.cfg.id;
    if (id === 'wasp') this._reloadWasp(u, w);
    else if (id === 'magnat') this._reloadMagnat(u, w);
    else this._reloadVoltline(u, w);
  }

  _reloadWasp(u, w) {
    const n = w.model.nodes;
    // canted toward the off hand so the mag well is visible
    const tilt = bump(u, 0.0, 1.0);
    this._pos.x -= 0.045 * tilt;
    this._pos.y -= 0.075 * tilt;
    this._pos.z -= 0.020 * tilt;
    this._rot.z += 0.62 * tilt;
    this._rot.y += 0.30 * tilt;
    this._rot.x += 0.16 * tilt;

    // magazine: released, drops away, new one comes up and seats
    const drop = seg(u, 0.10, 0.30);
    const insert = seg(u, 0.46, 0.68);
    const magOut = drop * (1 - insert);
    n.mag.position.y = n.mag.userData.rest.y - magOut * 0.42;
    n.mag.position.z = n.mag.userData.rest.z + magOut * 0.05;
    n.mag.rotation.x = magOut * 0.55;
    n.mag.visible = !(drop > 0.98 && insert < 0.02);
    // seating punch
    const seatK = bump(u, 0.66, 0.74);
    this._pos.y -= seatK * 0.018;
    this._rot.x += seatK * 0.10;

    // charging handle racked back and released
    const rack = bump(u, 0.76, 0.92);
    n.bolt.position.z = n.bolt.userData.rest.z + rack * 0.058;
    const rackK = bump(u, 0.86, 0.94);
    this._pos.z += rackK * 0.012;
    this._rot.x += rackK * 0.09;

    // support hand goes for the mag pouch and comes back with it
    if (n.support) {
      const away = seg(u, 0.08, 0.30) * (1 - seg(u, 0.44, 0.62));
      n.support.position.y = n.support.userData.rest.y - away * 0.30;
      n.support.position.z = n.support.userData.rest.z + away * 0.14;
      n.support.rotation.x = away * 0.6;
    }
  }

  _reloadMagnat(u, w) {
    const n = w.model.nodes;
    // roll the frame over to the left so the cylinder can swing out
    const roll = bump(u, 0.0, 0.90);
    this._pos.x -= 0.055 * roll;
    this._pos.y -= 0.055 * roll;
    this._rot.z += 1.15 * roll;
    this._rot.y += 0.45 * roll;
    this._rot.x += 0.22 * roll;

    const open = seg(u, 0.10, 0.26) * (1 - seg(u, 0.60, 0.74));
    n.yoke.rotation.y = -1.45 * open;

    // ejector rod punch — this is where the brass leaves
    const eject = bump(u, 0.30, 0.40);
    this._pos.y += eject * 0.030;
    this._rot.x -= eject * 0.22;

    // fresh rounds go in and the cylinder is spun up to speed
    const spin = seg(u, 0.40, 0.62);
    n.cyl.rotation.z = this._cyl + spin * Math.PI * 3.4;

    // wrist flick to snap the cylinder home
    const flick = bump(u, 0.72, 0.86);
    this._rot.z -= flick * 0.55;
    this._rot.x += flick * 0.30;
    this._pos.y += flick * 0.020;

    n.hammer.rotation.x = 0.52 * seg(u, 0.86, 1.0);
  }

  _reloadVoltline(u, w) {
    const n = w.model.nodes;
    // cant right so the cell housing faces up
    const tilt = bump(u, 0.0, 1.0);
    this._pos.x -= 0.035 * tilt;
    this._pos.y -= 0.070 * tilt;
    this._rot.z -= 0.55 * tilt;
    this._rot.y += 0.34 * tilt;
    this._rot.x += 0.18 * tilt;

    const out = seg(u, 0.14, 0.32);
    const inn = seg(u, 0.50, 0.72);
    const cellOut = out * (1 - inn);
    n.cell.position.x = n.cell.userData.rest.x - cellOut * 0.10;
    n.cell.position.y = n.cell.userData.rest.y - cellOut * 0.34;
    n.cell.rotation.z = cellOut * 0.9;
    n.cell.visible = !(out > 0.98 && inn < 0.02);

    const seatK = bump(u, 0.70, 0.80);
    this._pos.y -= seatK * 0.022;
    this._rot.x += seatK * 0.13;

    // coils spool up as the new cell comes online
    const spool = seg(u, 0.72, 1.0);
    n.coils.rotation.z = spool * Math.PI * 2.6;
    if (n.support) {
      const away = seg(u, 0.10, 0.30) * (1 - seg(u, 0.48, 0.66));
      n.support.position.y = n.support.userData.rest.y - away * 0.32;
      n.support.rotation.x = away * 0.55;
    }
  }

  /** Revolver chamber check — swing out, spin the cylinder, snap it shut. */
  _poseInspect(u, w) {
    const n = w.model.nodes;
    const lift = bump(u, 0.0, 1.0);
    this._pos.x -= 0.075 * lift;
    this._pos.y -= 0.020 * lift;
    this._pos.z -= 0.075 * lift;
    this._rot.y += 0.85 * lift;
    this._rot.z += 0.95 * lift;
    this._rot.x += 0.30 * lift;

    const open = seg(u, 0.10, 0.28) * (1 - seg(u, 0.68, 0.84));
    n.yoke.rotation.y = -1.45 * open;
    const spin = seg(u, 0.26, 0.70);
    n.cyl.rotation.z = this._cyl + spin * Math.PI * 2;

    const flick = bump(u, 0.80, 0.94);
    this._rot.z -= flick * 0.42;
    this._rot.x += flick * 0.24;
    n.hammer.rotation.x = 0.52 * this._hammer;
  }

  /* ---------------------------------------------------------------- */
  /* Emissive channels                                                */
  /* ---------------------------------------------------------------- */

  _updateGlow(dt, ctx) {
    const w = this.current;
    const cfg = w.cfg;
    const frac = w.ammo / cfg.magSize;
    // Ammo channel: bright when loaded, a slow red-alert pulse when dry.
    const pulse = 0.55 + 0.45 * Math.sin(ctx.time.elapsed * 7.5);
    const ammoGlow = w.ammo === 0 ? pulse * 0.55 : 0.22 + frac * 0.95;

    let chargeGlow = 1;
    if (cfg.mode === 'charge') {
      const c = this._charge;
      const flicker = 0.9 + 0.1 * Math.sin(ctx.time.elapsed * 40 * (0.2 + c));
      chargeGlow = (0.30 + c * c * 5.0) * flicker * (w.ammo > 0 ? 1 : 0.12);
      this._chargeSpin = (this._chargeSpin ?? 0) + dt * (1.2 + c * 34);
    }

    this._glowChan.set(1, ammoGlow, chargeGlow, this._heat * this._heat * 3.4);
  }

  _updateFlash(dt) {
    const rig = this.flashRig;
    if (this._flashTimer <= 0) {
      if (rig.visible) rig.visible = false;
      return;
    }
    const cfg = this.current.cfg;
    const t = this._flashTimer / (cfg.flash.life * 1.5);
    rig.visible = true;
    const s = cfg.flash.scale * (0.55 + t * 0.75);
    const jitter = 0.85 + Math.random() * 0.3;
    this.flashParts.core.scale.set(0.7 * s * jitter, 0.7 * s * jitter, 2.2 * s);
    this.flashParts.petals.scale.set(s * jitter, s * jitter, s * (0.8 + Math.random() * 0.5));
    this.flashParts.petals.rotation.z = Math.random() * Math.PI * 2;
    this.flashParts.glow.scale.setScalar(s * (0.9 + (1 - t) * 0.8));
    this.flashParts.glow.rotation.z = Math.random() * Math.PI * 2;
    const k = 1.4 + t * 3.2;
    const col = cfg.flash.color;
    this.flashSolidMat.color.setHex(col, THREE.SRGBColorSpace).multiplyScalar(k);
    this.flashGlowMat.color.setHex(col, THREE.SRGBColorSpace).multiplyScalar(k * 0.8);
  }

  _updateHitMarker(dt, cam) {
    const m = this.hitMarker;
    if (this._hitFlash <= 0.001) {
      if (m.visible) m.visible = false;
      return;
    }
    m.visible = true;
    const t = this._hitFlash;
    const crit = this._hitCritical;
    const s = Math.tan(cam.fov * 0.5 * DEG) * (0.9 + (1 - t) * 0.55) * (crit > 0.01 ? 1.35 : 1);
    m.scale.setScalar(s);
    m.rotation.z = crit > 0.01 ? Math.PI * 0.25 : 0;
    this.hitMarkerMat.opacity = t * t;
    this.hitMarkerMat.color.setRGB(
      2.4, 2.4 - crit * 1.7, 2.4 - crit * 2.0,
    );
  }

  /* ---------------------------------------------------------------- */

  dispose() {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.events.off('weapon:request', this._onSwitchRequest);
    this.impacts?.dispose();
    this.flashRig?.removeFromParent();
    this.viewRoot?.removeFromParent();
    for (const d of this._disposables) d.dispose?.();
    this._disposables.length = 0;
    this.envRT?.dispose();
    this.slots.length = 0;
  }
}
