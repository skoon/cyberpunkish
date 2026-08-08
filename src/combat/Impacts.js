import * as THREE from 'three';
import { GROUP, groups } from '../engine/Physics.js';

/**
 * World-space combat VFX pools: bullet-hole decals, impact sparks, dust/smoke,
 * debris chunks, tracer beams, physically simulated shell casings and the
 * muzzle-flash point lights.
 *
 * Everything here is allocated once in the constructor and recycled. Nothing in
 * this file creates geometry, materials or rigid bodies after init. Total cost
 * is 6 draw calls (decals, sparks, smoke, debris, tracers, shells) plus at most
 * 4 non-shadow-casting point lights.
 */

const MAX_DECALS = 128;
const MAX_SPARKS = 384;
const MAX_SMOKE = 128;
const MAX_DEBRIS = 96;
const MAX_TRACERS = 16;
const MAX_SHELLS = 16;
const MAX_FLASH_LIGHTS = 4;

const HIDDEN = new THREE.Vector3(0, -9999, 0);

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _zAxis = new THREE.Vector3(0, 0, 1);

const particleVert = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
uniform float uScale;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uScale / max( 0.05, -mv.z );
}
`;

const sparkFrag = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot( d, d );
  if ( r2 > 0.25 ) discard;
  // Tight hot core with a soft halo reads as a molten fleck, not a blob.
  float core = smoothstep( 0.055, 0.0, r2 );
  float halo = smoothstep( 0.25, 0.0, r2 );
  gl_FragColor = vec4( vColor * ( 0.35 + core * 2.4 ), ( halo * 0.45 + core ) * vAlpha );
}
`;

const smokeFrag = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot( d, d );
  if ( r2 > 0.25 ) discard;
  float a = smoothstep( 0.25, 0.02, r2 );
  gl_FragColor = vec4( vColor, a * a * vAlpha );
}
`;

export class Impacts {
  /** @param {any} ctx engine context */
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.group.name = 'CombatVFX';
    this.group.frustumCulled = false;
    ctx.scene.add(this.group);

    this._disposables = [];
    this._buildDecals(ctx);
    this._buildParticles(ctx);
    this._buildDebris();
    this._buildTracers();
    this._buildShells(ctx);
    this._buildLights();

    this._onResize = () => this._syncPointScale();
    ctx.events.on('engine:resize', this._onResize);
    this._syncPointScale();
  }

  _track(...objs) { for (const o of objs) if (o) this._disposables.push(o); }

  _syncPointScale() {
    const h = this.ctx.renderer?.domElement?.height ?? 720;
    const scale = h * 0.5;
    this.sparkMat.uniforms.uScale.value = scale;
    this.smokeMat.uniforms.uScale.value = scale;
  }

  /* -------------------------------------------------------------- */
  /* Decals                                                          */
  /* -------------------------------------------------------------- */

  _buildDecals(ctx) {
    const tex = ctx.sys.assets.canvasTexture('vfx-bullethole', 128, (c, s) => {
      c.clearRect(0, 0, s, s);
      const h = s / 2;
      // soot halo
      const halo = c.createRadialGradient(h, h, s * 0.05, h, h, h);
      halo.addColorStop(0, 'rgba(20,18,16,0.95)');
      halo.addColorStop(0.32, 'rgba(28,26,24,0.7)');
      halo.addColorStop(0.62, 'rgba(40,38,36,0.24)');
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = halo;
      c.fillRect(0, 0, s, s);
      // punched hole
      const hole = c.createRadialGradient(h, h, 0, h, h, s * 0.15);
      hole.addColorStop(0, 'rgba(0,0,0,1)');
      hole.addColorStop(0.7, 'rgba(4,4,5,0.98)');
      hole.addColorStop(1, 'rgba(10,10,12,0.0)');
      c.fillStyle = hole;
      c.beginPath();
      c.arc(h, h, s * 0.16, 0, Math.PI * 2);
      c.fill();
      // radial cracks + spall
      c.strokeStyle = 'rgba(150,150,158,0.5)';
      c.lineWidth = 1.4;
      for (let i = 0; i < 11; i++) {
        const a = (i / 11) * Math.PI * 2 + (i % 3) * 0.21;
        const len = s * (0.18 + ((i * 37) % 17) / 17 * 0.24);
        c.beginPath();
        c.moveTo(h + Math.cos(a) * s * 0.12, h + Math.sin(a) * s * 0.12);
        c.lineTo(h + Math.cos(a + 0.12) * len, h + Math.sin(a + 0.12) * len);
        c.stroke();
      }
      c.strokeStyle = 'rgba(190,190,200,0.28)';
      c.lineWidth = 2.2;
      c.beginPath();
      c.arc(h, h, s * 0.19, 0, Math.PI * 2);
      c.stroke();
    }, { srgb: true, wrap: THREE.ClampToEdgeWrapping });

    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -6,
      side: THREE.DoubleSide,
      fog: true,
      toneMapped: true,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_DECALS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    mesh.count = MAX_DECALS;
    const colors = new Float32Array(MAX_DECALS * 3).fill(1);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    _m.compose(HIDDEN, _q.identity(), _s.set(0.0001, 0.0001, 0.0001));
    for (let i = 0; i < MAX_DECALS; i++) mesh.setMatrixAt(i, _m);
    this.group.add(mesh);

    this.decals = mesh;
    this.decalGeo = geo;
    this.decalMat = mat;
    this._decalNext = 0;
    this._track(geo, mat);
  }

  /**
   * Stamp a decal aligned to a surface normal.
   * @param {THREE.Vector3} point world-space hit
   * @param {THREE.Vector3} normal surface normal
   */
  addDecal(point, normal, size = 0.11, tint = 0x9aa2ad, roll = Math.random() * Math.PI * 2) {
    const i = this._decalNext;
    this._decalNext = (this._decalNext + 1) % MAX_DECALS;
    // Plane faces +Z; align that to the surface normal, then spin for variety.
    _q.setFromUnitVectors(_zAxis, _v.copy(normal).normalize());
    _q.multiply(_q2.setFromAxisAngle(_zAxis, roll));
    _v2.copy(point).addScaledVector(normal, 0.009);
    _m.compose(_v2, _q, _s.set(size, size, size));
    this.decals.setMatrixAt(i, _m);
    _c.setHex(tint, THREE.SRGBColorSpace);
    this.decals.instanceColor.setXYZ(i, _c.r, _c.g, _c.b);
    this.decals.instanceMatrix.needsUpdate = true;
    this.decals.instanceColor.needsUpdate = true;
  }

  /* -------------------------------------------------------------- */
  /* Sparks + smoke                                                  */
  /* -------------------------------------------------------------- */

  _makePointCloud(count, frag, blending, depthWrite) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) pos[i * 3 + 1] = -9999;
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(count), 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(count), 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 360 } },
      vertexShader: particleVert,
      fragmentShader: frag,
      transparent: true,
      depthWrite,
      depthTest: true,
      blending,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.group.add(pts);
    this._track(geo, mat);
    return { pts, geo, mat };
  }

  _buildParticles() {
    const spark = this._makePointCloud(MAX_SPARKS, sparkFrag, THREE.AdditiveBlending, false);
    this.sparkGeo = spark.geo;
    this.sparkMat = spark.mat;
    spark.pts.renderOrder = 4;
    this.sparks = [];
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({ i, life: 0, max: 1, vel: new THREE.Vector3(), pos: new THREE.Vector3(), size: 0.02, drag: 2.4, grav: -16 });
    }
    this._sparkNext = 0;

    const smoke = this._makePointCloud(MAX_SMOKE, smokeFrag, THREE.NormalBlending, false);
    this.smokeGeo = smoke.geo;
    this.smokeMat = smoke.mat;
    smoke.pts.renderOrder = 3;
    this.smoke = [];
    for (let i = 0; i < MAX_SMOKE; i++) {
      this.smoke.push({ i, life: 0, max: 1, vel: new THREE.Vector3(), pos: new THREE.Vector3(), size: 0.1, grow: 0.3, alpha: 0.4 });
    }
    this._smokeNext = 0;
  }

  spawnSpark(pos, vel, color, size, life) {
    const p = this.sparks[this._sparkNext];
    this._sparkNext = (this._sparkNext + 1) % MAX_SPARKS;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.life = life;
    p.max = life;
    p.size = size;
    _c.setHex(color, THREE.SRGBColorSpace);
    this.sparkGeo.attributes.aColor.setXYZ(p.i, _c.r, _c.g, _c.b);
  }

  spawnSmoke(pos, vel, color, size, life, alpha = 0.35) {
    const p = this.smoke[this._smokeNext];
    this._smokeNext = (this._smokeNext + 1) % MAX_SMOKE;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.life = life;
    p.max = life;
    p.size = size;
    p.alpha = alpha;
    _c.setHex(color, THREE.SRGBColorSpace);
    this.smokeGeo.attributes.aColor.setXYZ(p.i, _c.r, _c.g, _c.b);
  }

  /* -------------------------------------------------------------- */
  /* Debris chunks                                                   */
  /* -------------------------------------------------------------- */

  _buildDebris() {
    const geo = new THREE.TetrahedronGeometry(0.5, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.85, metalness: 0.1, fog: true,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_DEBRIS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    const colors = new Float32Array(MAX_DEBRIS * 3).fill(0.4);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    _m.compose(HIDDEN, _q.identity(), _s.set(0.0001, 0.0001, 0.0001));
    for (let i = 0; i < MAX_DEBRIS; i++) mesh.setMatrixAt(i, _m);
    this.group.add(mesh);
    this.debrisMesh = mesh;
    this.debris = [];
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debris.push({
        i, life: 0, max: 1, size: 0.01,
        pos: new THREE.Vector3(), vel: new THREE.Vector3(),
        spin: new THREE.Vector3(), rot: new THREE.Quaternion(),
      });
    }
    this._debrisNext = 0;
    this._track(geo, mat);
  }

  spawnDebris(pos, vel, color, size, life) {
    const d = this.debris[this._debrisNext];
    this._debrisNext = (this._debrisNext + 1) % MAX_DEBRIS;
    d.pos.copy(pos);
    d.vel.copy(vel);
    d.life = life;
    d.max = life;
    d.size = size;
    d.spin.set((Math.random() - 0.5) * 26, (Math.random() - 0.5) * 26, (Math.random() - 0.5) * 26);
    d.rot.set(Math.random(), Math.random(), Math.random(), Math.random()).normalize();
    _c.setHex(color, THREE.SRGBColorSpace);
    this.debrisMesh.instanceColor.setXYZ(d.i, _c.r, _c.g, _c.b);
    this.debrisMesh.instanceColor.needsUpdate = true;
  }

  /* -------------------------------------------------------------- */
  /* Tracers                                                         */
  /* -------------------------------------------------------------- */

  _buildTracers() {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
    geo.rotateX(Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide,
      toneMapped: true,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_TRACERS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    const colors = new Float32Array(MAX_TRACERS * 3).fill(1);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    _m.compose(HIDDEN, _q.identity(), _s.set(0.0001, 0.0001, 0.0001));
    for (let i = 0; i < MAX_TRACERS; i++) mesh.setMatrixAt(i, _m);
    this.group.add(mesh);
    this.tracerMesh = mesh;
    this.tracers = [];
    for (let i = 0; i < MAX_TRACERS; i++) {
      this.tracers.push({
        i, life: 0, max: 1, width: 0.01, speed: 0,
        from: new THREE.Vector3(), to: new THREE.Vector3(),
        color: new THREE.Color(1, 1, 1),
      });
    }
    this._tracerNext = 0;
    this._track(geo, mat);
  }

  /**
   * @param {number} speed metres/second the head travels; 0 = instant full beam.
   */
  spawnTracer(from, to, color, width = 0.012, life = 0.09, speed = 0) {
    const t = this.tracers[this._tracerNext];
    this._tracerNext = (this._tracerNext + 1) % MAX_TRACERS;
    t.from.copy(from);
    t.to.copy(to);
    t.life = life;
    t.max = life;
    t.width = width;
    t.speed = speed;
    t.color.setHex(color, THREE.SRGBColorSpace);
  }

  /* -------------------------------------------------------------- */
  /* Shell casings — real Rapier bodies, one instanced draw call     */
  /* -------------------------------------------------------------- */

  _buildShells(ctx) {
    const R = ctx.physics.RAPIER;
    const parts = [];
    const bodyGeo = new THREE.CylinderGeometry(0.0046, 0.0046, 0.020, 8, 1, false);
    bodyGeo.rotateX(Math.PI / 2);
    parts.push(bodyGeo);
    const rimGeo = new THREE.CylinderGeometry(0.0056, 0.0056, 0.003, 8, 1, false);
    rimGeo.rotateX(Math.PI / 2);
    rimGeo.translate(0, 0, 0.0105);
    parts.push(rimGeo);
    const geo = mergeShellParts(parts);

    const mat = new THREE.MeshStandardMaterial({
      color: 0xb98c3c, roughness: 0.3, metalness: 1.0, fog: true,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_SHELLS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    _m.compose(HIDDEN, _q.identity(), _s.set(0.0001, 0.0001, 0.0001));
    for (let i = 0; i < MAX_SHELLS; i++) mesh.setMatrixAt(i, _m);
    this.group.add(mesh);
    this.shellMesh = mesh;
    this._track(geo, mat);

    this.shells = [];
    for (let i = 0; i < MAX_SHELLS; i++) {
      const body = ctx.physics.world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(0, -900 - i, 0)
          .setLinearDamping(0.12)
          .setAngularDamping(0.06)
          .setCanSleep(true),
      );
      ctx.physics.world.createCollider(
        R.ColliderDesc.cylinder(0.010, 0.0052)
          .setMass(0.012)
          .setRestitution(0.42)
          .setFriction(0.55)
          .setCollisionGroups(groups(GROUP.PROP, GROUP.STATIC)),
        body,
      );
      body.sleep();
      this.shells.push({ i, body, life: 0, max: 1 });
    }
    this._shellNext = 0;
  }

  ejectShell(pos, vel, scale = 1) {
    const s = this.shells[this._shellNext];
    this._shellNext = (this._shellNext + 1) % MAX_SHELLS;
    s.body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
    s.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    s.body.setLinvel({ x: vel.x, y: vel.y, z: vel.z }, true);
    s.body.setAngvel({
      x: (Math.random() - 0.5) * 44,
      y: (Math.random() - 0.5) * 30,
      z: (Math.random() - 0.5) * 44,
    }, true);
    s.body.wakeUp();
    s.life = 5.0;
    s.max = 5.0;
    s.scale = scale;
  }

  /* -------------------------------------------------------------- */
  /* Muzzle flash lights                                             */
  /* -------------------------------------------------------------- */

  _buildLights() {
    this.lights = [];
    for (let i = 0; i < MAX_FLASH_LIGHTS; i++) {
      const l = new THREE.PointLight(0xffcf8a, 0, 14, 2);
      l.castShadow = false;
      l.visible = false;
      this.group.add(l);
      this.lights.push({ light: l, life: 0, max: 1, peak: 0 });
    }
    this._lightNext = 0;
  }

  flashLight(pos, color, intensity, life = 0.07, distance = 14) {
    const e = this.lights[this._lightNext];
    this._lightNext = (this._lightNext + 1) % MAX_FLASH_LIGHTS;
    e.light.position.copy(pos);
    e.light.color.setHex(color, THREE.SRGBColorSpace);
    e.light.distance = distance;
    e.light.visible = true;
    e.life = life;
    e.max = life;
    e.peak = intensity;
    e.light.intensity = intensity;
  }

  /* -------------------------------------------------------------- */
  /* Composite impact                                                */
  /* -------------------------------------------------------------- */

  /**
   * @param {THREE.Vector3} point
   * @param {THREE.Vector3} normal
   * @param {'concrete'|'asphalt'|'metal'|'flesh'} surface
   * @param {number} energy 0..1 — scales spark/debris counts
   */
  impact(point, normal, surface = 'concrete', energy = 0.5) {
    const s = SURFACE_FX[surface] ?? SURFACE_FX.concrete;
    const n = _v.copy(normal).normalize();

    const sparkCount = Math.round(s.sparks * (0.55 + energy));
    for (let i = 0; i < sparkCount; i++) {
      // Cone around the surface normal, biased outward — reads as ricochet.
      const dir = _v2.copy(n)
        .addScaledVector(randUnit(_v3), 0.85 + Math.random() * 0.5)
        .normalize()
        .multiplyScalar(s.sparkSpeed * (0.35 + Math.random() * 1.15) * (0.6 + energy));
      this.spawnSpark(point, dir, s.sparkColor, s.sparkSize * (0.6 + Math.random() * 0.8),
        s.sparkLife * (0.5 + Math.random()));
    }

    const debrisCount = Math.round(s.debris * (0.4 + energy));
    for (let i = 0; i < debrisCount; i++) {
      const dir = _v2.copy(n)
        .addScaledVector(randUnit(_v3), 0.7)
        .normalize()
        .multiplyScalar(1.6 + Math.random() * 3.4 * (0.5 + energy));
      dir.y += 1.2;
      this.spawnDebris(point, dir, s.debrisColor, s.debrisSize * (0.5 + Math.random()), 1.1 + Math.random() * 0.9);
    }

    for (let i = 0; i < s.smoke; i++) {
      const dir = _v2.copy(n).multiplyScalar(0.5 + Math.random() * 0.8);
      dir.x += (Math.random() - 0.5) * 0.5;
      dir.y += 0.35 + Math.random() * 0.4;
      dir.z += (Math.random() - 0.5) * 0.5;
      this.spawnSmoke(point, dir, s.smokeColor, 0.06 + Math.random() * 0.07, 0.6 + Math.random() * 0.5, s.smokeAlpha);
    }

    if (s.decal) {
      this.addDecal(point, n, s.decalSize * (0.8 + energy * 0.55), s.decalTint);
    }
  }

  /* -------------------------------------------------------------- */
  /* Simulation                                                      */
  /* -------------------------------------------------------------- */

  update(dt) {
    this._updateSparks(dt);
    this._updateSmoke(dt);
    this._updateDebris(dt);
    this._updateTracers(dt);
    this._updateShells(dt);
    this._updateLights(dt);
  }

  _updateSparks(dt) {
    const pos = this.sparkGeo.attributes.position;
    const size = this.sparkGeo.attributes.aSize;
    const alpha = this.sparkGeo.attributes.aAlpha;
    let dirty = false;
    for (const p of this.sparks) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        pos.setXYZ(p.i, 0, -9999, 0);
        alpha.setX(p.i, 0);
        size.setX(p.i, 0);
        dirty = true;
        continue;
      }
      p.vel.y += p.grav * dt;
      p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      p.pos.addScaledVector(p.vel, dt);
      const t = p.life / p.max;
      pos.setXYZ(p.i, p.pos.x, p.pos.y, p.pos.z);
      size.setX(p.i, p.size * (0.35 + t * 0.65));
      alpha.setX(p.i, t * t);
      dirty = true;
    }
    if (dirty) { pos.needsUpdate = true; size.needsUpdate = true; alpha.needsUpdate = true; }
  }

  _updateSmoke(dt) {
    const pos = this.smokeGeo.attributes.position;
    const size = this.smokeGeo.attributes.aSize;
    const alpha = this.smokeGeo.attributes.aAlpha;
    let dirty = false;
    for (const p of this.smoke) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        pos.setXYZ(p.i, 0, -9999, 0);
        alpha.setX(p.i, 0);
        size.setX(p.i, 0);
        dirty = true;
        continue;
      }
      p.vel.multiplyScalar(Math.max(0, 1 - 1.9 * dt));
      p.vel.y += 0.55 * dt;
      p.pos.addScaledVector(p.vel, dt);
      const t = 1 - p.life / p.max;
      pos.setXYZ(p.i, p.pos.x, p.pos.y, p.pos.z);
      size.setX(p.i, p.size * (1 + t * 2.6));
      alpha.setX(p.i, p.alpha * (1 - t) * (1 - t));
      dirty = true;
    }
    if (dirty) { pos.needsUpdate = true; size.needsUpdate = true; alpha.needsUpdate = true; }
  }

  _updateDebris(dt) {
    let dirty = false;
    for (const d of this.debris) {
      if (d.life <= 0) continue;
      d.life -= dt;
      if (d.life <= 0) {
        _m.compose(HIDDEN, _q.identity(), _s.set(0.0001, 0.0001, 0.0001));
        this.debrisMesh.setMatrixAt(d.i, _m);
        dirty = true;
        continue;
      }
      d.vel.y -= 19 * dt;
      d.vel.multiplyScalar(Math.max(0, 1 - 0.9 * dt));
      d.pos.addScaledVector(d.vel, dt);
      if (d.pos.y < 0.24 && d.vel.y < 0) { d.pos.y = 0.24; d.vel.y *= -0.32; d.vel.multiplyScalar(0.6); }
      _q.setFromAxisAngle(_v.copy(d.spin).normalize(), d.spin.length() * dt);
      d.rot.multiply(_q).normalize();
      const k = d.size * Math.min(1, d.life / (d.max * 0.35));
      _m.compose(d.pos, d.rot, _s.set(k, k, k));
      this.debrisMesh.setMatrixAt(d.i, _m);
      dirty = true;
    }
    if (dirty) this.debrisMesh.instanceMatrix.needsUpdate = true;
  }

  _updateTracers(dt) {
    let dirty = false;
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      if (t.life <= 0) {
        _m.compose(HIDDEN, _q.identity(), _s.set(0.0001, 0.0001, 0.0001));
        this.tracerMesh.setMatrixAt(t.i, _m);
        dirty = true;
        continue;
      }
      const age = t.max - t.life;
      _v.subVectors(t.to, t.from);
      const full = _v.length();
      let head = full;
      let tail = 0;
      if (t.speed > 0) {
        head = Math.min(full, age * t.speed);
        tail = Math.max(0, head - t.speed * 0.045);
      }
      const len = Math.max(0.001, head - tail);
      _v.normalize();
      _v2.copy(t.from).addScaledVector(_v, tail + len * 0.5);
      _q.setFromUnitVectors(_zAxis, _v);
      const fade = Math.min(1, t.life / (t.max * 0.6));
      const w = t.width * fade;
      _m.compose(_v2, _q, _s.set(w, w, len));
      this.tracerMesh.setMatrixAt(t.i, _m);
      this.tracerMesh.instanceColor.setXYZ(t.i, t.color.r * fade, t.color.g * fade, t.color.b * fade);
      dirty = true;
    }
    if (dirty) {
      this.tracerMesh.instanceMatrix.needsUpdate = true;
      this.tracerMesh.instanceColor.needsUpdate = true;
    }
  }

  _updateShells(dt) {
    let dirty = false;
    for (const s of this.shells) {
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.body.setTranslation({ x: 0, y: -900 - s.i, z: 0 }, false);
        s.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
        s.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
        s.body.sleep();
        _m.compose(HIDDEN, _q.identity(), _s.set(0.0001, 0.0001, 0.0001));
        this.shellMesh.setMatrixAt(s.i, _m);
        dirty = true;
        continue;
      }
      const t = s.body.translation();
      const r = s.body.rotation();
      _v.set(t.x, t.y, t.z);
      _q.set(r.x, r.y, r.z, r.w);
      const k = s.scale * Math.min(1, s.life / 0.5);
      _m.compose(_v, _q, _s.set(k, k, k));
      this.shellMesh.setMatrixAt(s.i, _m);
      dirty = true;
    }
    if (dirty) this.shellMesh.instanceMatrix.needsUpdate = true;
  }

  _updateLights(dt) {
    for (const e of this.lights) {
      if (e.life <= 0) continue;
      e.life -= dt;
      if (e.life <= 0) {
        e.light.intensity = 0;
        e.light.visible = false;
        continue;
      }
      const t = e.life / e.max;
      e.light.intensity = e.peak * t * t;
    }
  }

  dispose() {
    this.ctx.events.off('engine:resize', this._onResize);
    for (const s of this.shells) {
      try { this.ctx.physics.world.removeRigidBody(s.body); } catch { /* world already freed */ }
    }
    this.shells.length = 0;
    this.group.removeFromParent();
    for (const d of this._disposables) d.dispose?.();
    this._disposables.length = 0;
  }
}

/* ------------------------------------------------------------------ */

function mergeShellParts(parts) {
  // Tiny local merge so Impacts has no dependency on BufferGeometryUtils.
  let total = 0;
  const nonIndexed = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  for (const p of nonIndexed) total += p.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  let o = 0;
  for (const p of nonIndexed) {
    pos.set(p.attributes.position.array, o * 3);
    nor.set(p.attributes.normal.array, o * 3);
    o += p.attributes.position.count;
  }
  for (const p of parts) p.dispose();
  for (const p of nonIndexed) if (!parts.includes(p)) p.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.computeBoundingSphere();
  return g;
}

function randUnit(out) {
  let x, y, z, d;
  do {
    x = Math.random() * 2 - 1;
    y = Math.random() * 2 - 1;
    z = Math.random() * 2 - 1;
    d = x * x + y * y + z * z;
  } while (d > 1 || d < 1e-4);
  return out.set(x, y, z).multiplyScalar(1 / Math.sqrt(d));
}

const SURFACE_FX = {
  concrete: {
    sparks: 5, sparkColor: 0xffd9a0, sparkSize: 0.014, sparkSpeed: 3.4, sparkLife: 0.28,
    debris: 5, debrisColor: 0x8b8f97, debrisSize: 0.022,
    smoke: 3, smokeColor: 0x8e8b86, smokeAlpha: 0.30,
    decal: true, decalSize: 0.13, decalTint: 0xb8bcc4,
  },
  asphalt: {
    sparks: 4, sparkColor: 0xffc978, sparkSize: 0.012, sparkSpeed: 3.0, sparkLife: 0.24,
    debris: 4, debrisColor: 0x3d4048, debrisSize: 0.019,
    smoke: 3, smokeColor: 0x5a5a5e, smokeAlpha: 0.26,
    decal: true, decalSize: 0.15, decalTint: 0x6e727a,
  },
  metal: {
    sparks: 16, sparkColor: 0xfff0c0, sparkSize: 0.016, sparkSpeed: 6.2, sparkLife: 0.42,
    debris: 2, debrisColor: 0xa8adb6, debrisSize: 0.014,
    smoke: 1, smokeColor: 0x9aa0a8, smokeAlpha: 0.18,
    decal: true, decalSize: 0.10, decalTint: 0xe6ecf5,
  },
  energy: {
    sparks: 18, sparkColor: 0xff67c6, sparkSize: 0.020, sparkSpeed: 6.8, sparkLife: 0.5,
    debris: 4, debrisColor: 0x6b4a7a, debrisSize: 0.02,
    smoke: 4, smokeColor: 0x6b5a80, smokeAlpha: 0.34,
    decal: true, decalSize: 0.26, decalTint: 0xff8ad4,
  },
  flesh: {
    sparks: 10, sparkColor: 0xff4d5e, sparkSize: 0.014, sparkSpeed: 3.2, sparkLife: 0.3,
    debris: 3, debrisColor: 0x6a1f24, debrisSize: 0.012,
    smoke: 2, smokeColor: 0x8a2b33, smokeAlpha: 0.28,
    decal: false, decalSize: 0.1, decalTint: 0x000000,
  },
};

export { SURFACE_FX };
