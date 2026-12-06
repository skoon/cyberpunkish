import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { System } from '../engine/Engine.js';
import { makeRng } from '../engine/Assets.js';
// Pure geometry helpers from the same world-geometry pass — not a System handle.
import { MeshBuilder, FLOOR_H } from './City.js';
import { InstanceCuller, CULL_NEAR, CULL_FAR } from './InstanceCull.js';

const YAXIS = new THREE.Vector3(0, 1, 0);
const WHITE = [1, 1, 1];
const _viewProj = new THREE.Matrix4();

/** Give a geometry the vertex-colour attribute the shared materials expect. */
function withColor(geo, r = 1, g = 1, b = 1) {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = r; arr[i * 3 + 1] = g; arr[i * 3 + 2] = b; }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3));
  if (!geo.attributes.uv) {
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
  }
  return geo;
}

/** Collects instances for one base geometry, then bakes a single InstancedMesh. */
class InstSet {
  constructor(name, geo, mat, { cast = false, radius = CULL_NEAR } = {}) {
    this.name = name; this.geo = geo; this.mat = mat; this.cast = cast;
    this.radius = radius;
    this.m = []; this.c = []; this.p = [];
    this.maxScale = 0;
  }
  push(matrix, col = WHITE) {
    this.m.push(matrix.clone());
    this.c.push(col);
    // Translation column of the composed matrix — the culler's centre.
    const e = matrix.elements;
    this.p.push(e[12], e[13], e[14]);
    // Longest basis column is the largest axis scale, which is what the frustum
    // bound has to cover — the base geometry alone would understate the set.
    this.maxScale = Math.max(
      this.maxScale,
      Math.hypot(e[0], e[1], e[2]),
      Math.hypot(e[4], e[5], e[6]),
      Math.hypot(e[8], e[9], e[10]),
    );
  }
  build(group, culler) {
    if (!this.m.length) return null;
    const im = new THREE.InstancedMesh(this.geo, this.mat, this.m.length);
    const col = new THREE.Color();
    for (let i = 0; i < this.m.length; i++) {
      im.setMatrixAt(i, this.m[i]);
      im.setColorAt(i, col.setRGB(this.c[i][0], this.c[i][1], this.c[i][2]));
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = this.cast;
    im.receiveShadow = true;
    im.name = this.name;
    im.computeBoundingSphere();
    group.add(im);
    if (!this.geo.boundingSphere) this.geo.computeBoundingSphere();
    culler?.add(im, new Float32Array(this.p), {
      radius: this.radius,
      cullRadius: this.geo.boundingSphere.radius * this.maxScale,
    });
    return im;
  }
}

/**
 * Architectural detail pass. City.js lays down the massing and the facade
 * shell; this pass hangs everything a first-person player actually reads at
 * street level onto it — shopfronts, awnings, shutters, columns, floor-line
 * ledges, balconies, fire escapes, ducting, pipe runs, AC units, dishes, roof
 * plant and the cables strung across the alleys.
 *
 * Everything is either an InstancedMesh or a single merged mesh, and detail is
 * gated on `wall.street` / `wall.alley` and on height, so the geometry budget
 * is spent on the bottom five storeys where the camera lives.
 *
 * Consumes (published by City): ctx.city.walls, .roofs, .buildings,
 * .materials, .isBlocked, .sidewalkH, .floorH.
 */
export class Facades extends System {
  static id = 'facades';
  order = 45;

  constructor({ seed = 5150 } = {}) {
    super();
    this.seed = seed;
    this.group = new THREE.Group();
    this.group.name = 'FacadeDetail';
    this._geos = [];
    this._mats = [];
  }

  async init(ctx) {
    this.ctx = ctx;
    const city = ctx.city;
    if (!city) return;                 // City failed; nothing to decorate
    ctx.scene.add(this.group);

    const rng = makeRng(this.seed);
    this.mats = city.materials;
    this._buildShopMaterial(ctx.sys.assets);
    this._buildBaseGeometries();

    // Radius tiers: greebles that only read up close take CULL_NEAR; anything
    // that contributes to a silhouette or a roofline takes CULL_FAR, so the
    // skyline still reads from the roof and lookup camera angles.
    this._culler = new InstanceCuller();
    const far = { radius: CULL_FAR };
    const farCast = { cast: true, radius: CULL_FAR };

    this._sets = {
      ledge: new InstSet('Ledges', this.g.ledge, this.mats.concrete),
      cornice: new InstSet('Cornices', this.g.cornice, this.mats.concrete, farCast),
      column: new InstSet('Columns', this.g.column, this.mats.concrete, farCast),
      balcony: new InstSet('BalconySlabs', this.g.balcony, this.mats.concrete, farCast),
      railing: new InstSet('Railings', this.g.railing, this.mats.metal),
      awning: new InstSet('Awnings', this.g.awning, this.mats.metal, farCast),
      shutter: new InstSet('Shutters', this.g.shutter, this.mats.metal),
      ac: new InstSet('ACUnits', this.g.ac, this.mats.metal),
      dish: new InstSet('Dishes', this.g.dish, this.mats.metal),
      tank: new InstSet('WaterTanks', this.g.tank, this.mats.metal, farCast),
      hvac: new InstSet('HVAC', this.g.hvac, this.mats.metal, farCast),
      vent: new InstSet('Vents', this.g.vent, this.mats.metal),
      bulkhead: new InstSet('RoofBulkheads', this.g.bulkhead, this.mats.concrete, farCast),
      escape: new InstSet('FireEscapes', this.g.escape, this.mats.metal, far),
      pipe: new InstSet('Pipes', this.g.pipe, this.mats.metal),
      duct: new InstSet('Ducts', this.g.duct, this.mats.metal),
      door: new InstSet('Doors', this.g.door, this.mats.metal),
      bollard: new InstSet('Bollards', this.g.bollard, this.mats.metal),
    };

    this.shopMb = new MeshBuilder();   // emissive shop interiors
    this.cableMb = new MeshBuilder();  // slung cables

    this._decorateWalls(city, rng);
    this._decorateRoofs(city, rng);
    this._slingCables(city, rng);

    for (const k of Object.keys(this._sets)) this._sets[k].build(this.group, this._culler);

    if (!this.shopMb.empty) {
      const m = new THREE.Mesh(this.shopMb.build(), this.shopMat);
      m.name = 'ShopInteriors';
      this.group.add(m);
      this._geos.push(m.geometry);
    }
    if (!this.cableMb.empty) {
      const m = new THREE.Mesh(this.cableMb.build(), this.mats.metal);
      m.name = 'Cables';
      this.group.add(m);
      this._geos.push(m.geometry);
    }

    ctx.events.emit('facades:ready', this);
  }

  /* ---------------------------------------------------------------- */
  /* Materials                                                         */
  /* ---------------------------------------------------------------- */

  _buildShopMaterial(assets) {
    // 8x8 shop interiors. Each cell is a lit box with shelving, a counter and
    // a strip light — enough silhouette to read as "somewhere" through glass.
    const tex = assets.canvasTexture('shopfronts', 1024, (c, s) => {
      const rng = makeRng(8181);
      const n = 8, step = s / n;
      const back = ['#2a1230', '#101f2c', '#2b1a10', '#111a12', '#2a0f16', '#101020'];
      const glow = ['#ff5fa8', '#4fe8ff', '#ffb347', '#8bff6a', '#ff4d4d', '#c58bff', '#fff1c0'];
      c.fillStyle = '#000000';
      c.fillRect(0, 0, s, s);
      for (let r = 0; r < n; r++) {
        for (let q = 0; q < n; q++) {
          const x = q * step, y = r * step;
          c.fillStyle = back[(rng() * back.length) | 0];
          c.fillRect(x, y, step, step);
          // ceiling strip light
          const g = glow[(rng() * glow.length) | 0];
          c.fillStyle = g;
          c.globalAlpha = 0.95;
          c.fillRect(x + step * 0.08, y + step * 0.06, step * 0.84, step * 0.07);
          // back wall wash
          c.globalAlpha = 0.22;
          c.fillRect(x, y, step, step);
          // shelving / product blocks
          c.globalAlpha = 1;
          const rows = 2 + ((rng() * 3) | 0);
          for (let k = 0; k < rows; k++) {
            const yy = y + step * (0.22 + k * (0.66 / rows));
            c.fillStyle = 'rgba(0,0,0,0.55)';
            c.fillRect(x + step * 0.1, yy, step * 0.8, step * 0.035);
            for (let p = 0; p < 7; p++) {
              if (rng() < 0.4) continue;
              c.fillStyle = glow[(rng() * glow.length) | 0];
              c.globalAlpha = 0.25 + rng() * 0.5;
              c.fillRect(x + step * (0.12 + p * 0.11), yy - step * 0.075, step * 0.075, step * 0.07);
            }
          }
          // counter silhouette across the bottom
          c.globalAlpha = 1;
          c.fillStyle = 'rgba(0,0,0,0.8)';
          c.fillRect(x, y + step * 0.72, step, step * 0.28);
          if (rng() < 0.5) {
            c.fillRect(x + step * (0.2 + rng() * 0.5), y + step * 0.45, step * 0.09, step * 0.3);
          }
        }
      }
      c.globalAlpha = 1;
    }, { repeat: 1 });

    this.shopMat = new THREE.MeshStandardMaterial({
      color: 0x090b10,
      emissiveMap: tex,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 2.9,
      roughness: 0.14,
      metalness: 0.5,
      vertexColors: true,
    });
    this._mats.push(this.shopMat);
  }

  /* ---------------------------------------------------------------- */
  /* Base geometries. Canonical local frame: +X along the wall,        */
  /* +Y up, +Z out of the wall, origin on the wall plane.              */
  /* ---------------------------------------------------------------- */

  _buildBaseGeometries() {
    const g = {};
    const mk = (fn) => { const b = new MeshBuilder(); fn(b); const geo = b.build(); this._geos.push(geo); return geo; };

    // Floor-line string course: a slab with a small drip lip.
    g.ledge = mk((b) => {
      b.box(0, 0, 0.5, 0.5, 0.5, 0.5, WHITE, 1);
      b.box(0, -0.35, 0.86, 0.5, 0.32, 0.16, [0.8, 0.8, 0.82], 1);
    });

    // Building cornice: chunkier, two-step profile.
    g.cornice = mk((b) => {
      b.box(0, -0.25, 0.35, 0.5, 0.25, 0.35, [0.9, 0.9, 0.92], 1);
      b.box(0, 0.28, 0.55, 0.5, 0.28, 0.55, WHITE, 1);
      b.box(0, 0.72, 0.42, 0.5, 0.16, 0.42, [0.82, 0.82, 0.85], 1);
    });

    // Ground-floor structural column: chamfered pier.
    g.column = mk((b) => {
      b.box(0, 0.5, 0.28, 0.5, 0.5, 0.28, WHITE, 1);
      b.box(0, 0.03, 0.34, 0.56, 0.06, 0.34, [0.7, 0.7, 0.72], 1);
      b.box(0, 0.97, 0.34, 0.56, 0.06, 0.34, [0.85, 0.85, 0.88], 1);
    });

    // Balcony slab, cast from the wall.
    g.balcony = mk((b) => {
      b.box(0, 0, 0.5, 0.5, 0.5, 0.5, WHITE, 1);
      b.box(0, 0.45, 0.98, 0.5, 0.06, 0.05, [0.75, 0.75, 0.78], 1);
    });

    // Railing: 1 x 1 module, thin in Z.
    g.railing = mk((b) => {
      const c = WHITE;
      for (let i = 0; i < 5; i++) b.box(-0.5 + i * 0.25, 0.5, 0, 0.022, 0.5, 0.022, c, 0.5);
      b.box(0, 0.99, 0, 0.5, 0.026, 0.045, c, 0.5);
      b.box(0, 0.62, 0, 0.5, 0.018, 0.018, c, 0.5);
      b.box(0, 0.3, 0, 0.5, 0.018, 0.018, c, 0.5);
    });

    // Shopfront awning: sloped canopy + hanging valance + two stays.
    g.awning = mk((b) => {
      const c = WHITE;
      // canopy as a single sloped quad pair
      const y0 = 0.0, y1 = -0.42;
      b.quad([-0.5, y0, 0], [0.5, y0, 0], [0.5, y1, 1], [-0.5, y1, 1], [0, 0, 1, 0, 1, 1, 0, 1], c);
      b.quad([0.5, y0 - 0.04, 0], [-0.5, y0 - 0.04, 0], [-0.5, y1 - 0.04, 1], [0.5, y1 - 0.04, 1], [0, 0, 1, 0, 1, 1, 0, 1], [0.5, 0.5, 0.52]);
      b.box(0, y1 - 0.18, 0.98, 0.5, 0.18, 0.03, [0.85, 0.85, 0.88], 0.6);
      b.box(-0.48, y1 + 0.24, 0.5, 0.02, 0.24, 0.5, c, 0.6);
      b.box(0.48, y1 + 0.24, 0.5, 0.02, 0.24, 0.5, c, 0.6);
    });

    // Roller shutter: corrugated slats + housing box.
    g.shutter = mk((b) => {
      const slats = 7;
      for (let i = 0; i < slats; i++) {
        const y = (i + 0.5) / slats;
        const d = i % 2 ? 0.02 : 0.05;
        b.box(0, y, d, 0.5, 0.5 / slats, d, i % 2 ? [0.72, 0.72, 0.74] : WHITE, 0.4);
      }
      b.box(0, 1.06, 0.1, 0.52, 0.1, 0.13, [0.55, 0.55, 0.58], 0.5);
    });

    // Service / entrance door with a lit transom bar.
    g.door = mk((b) => {
      b.box(0, 0.48, 0.03, 0.5, 0.48, 0.03, WHITE, 0.8);
      b.box(0, 0.48, 0.07, 0.06, 0.42, 0.02, [0.6, 0.6, 0.62], 0.5);
      b.box(0.3, 0.5, 0.09, 0.04, 0.06, 0.04, [1.4, 1.4, 1.4], 0.3);
      b.box(0, 1.02, 0.05, 0.52, 0.06, 0.06, [0.5, 0.5, 0.52], 0.5);
    });

    // Wall-mounted AC condenser: box, grille disc, drip tray, bracket.
    const acParts = [];
    {
      const body = new THREE.BoxGeometry(1, 0.72, 0.44);
      body.translate(0, 0, 0.22);
      acParts.push(body);
      const fan = new THREE.CylinderGeometry(0.26, 0.26, 0.06, 10);
      fan.rotateX(Math.PI / 2);
      fan.translate(0, 0, 0.46);
      acParts.push(fan);
      const tray = new THREE.BoxGeometry(1.1, 0.05, 0.5);
      tray.translate(0, -0.4, 0.25);
      acParts.push(tray);
      const br = new THREE.BoxGeometry(0.06, 0.5, 0.5);
      br.translate(-0.46, -0.2, 0.26);
      acParts.push(br);
      const br2 = br.clone(); br2.translate(0.92, 0, 0);
      acParts.push(br2);
      g.ac = withColor(mergeGeometries(acParts, false));
      this._geos.push(g.ac);
      for (const p of acParts) p.dispose();
    }

    // Satellite dish on a short arm.
    {
      const parts = [];
      const dish = new THREE.SphereGeometry(0.5, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.42);
      dish.rotateX(-Math.PI * 0.62);
      dish.translate(0, 0.35, 0.55);
      parts.push(dish);
      const arm = new THREE.CylinderGeometry(0.05, 0.05, 0.7, 6);
      arm.rotateX(Math.PI / 2);
      arm.translate(0, 0.1, 0.35);
      parts.push(arm);
      const lnb = new THREE.CylinderGeometry(0.05, 0.05, 0.4, 6);
      lnb.rotateX(Math.PI * 0.35);
      lnb.translate(0, 0.28, 0.86);
      parts.push(lnb);
      const plate = new THREE.BoxGeometry(0.26, 0.26, 0.06);
      plate.translate(0, 0.1, 0.03);
      parts.push(plate);
      g.dish = withColor(mergeGeometries(parts, false));
      this._geos.push(g.dish);
      for (const p of parts) p.dispose();
    }

    // Rooftop water tank: drum on a leg frame.
    {
      const parts = [];
      const drum = new THREE.CylinderGeometry(1, 1, 1.9, 12);
      drum.translate(0, 2.3, 0);
      parts.push(drum);
      const cap = new THREE.ConeGeometry(1.06, 0.5, 12);
      cap.translate(0, 3.45, 0);
      parts.push(cap);
      const band = new THREE.CylinderGeometry(1.03, 1.03, 0.1, 12);
      band.translate(0, 2.9, 0);
      parts.push(band);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const leg = new THREE.BoxGeometry(0.13, 1.35, 0.13);
        leg.translate(Math.cos(a) * 0.78, 0.68, Math.sin(a) * 0.78);
        parts.push(leg);
      }
      const brace = new THREE.BoxGeometry(1.7, 0.09, 0.09);
      brace.translate(0, 0.5, 0);
      parts.push(brace);
      const brace2 = brace.clone(); brace2.rotateY(Math.PI / 2);
      parts.push(brace2);
      const ladder = new THREE.BoxGeometry(0.06, 3.2, 0.06);
      ladder.translate(0.95, 1.6, 0.3);
      parts.push(ladder);
      g.tank = withColor(mergeGeometries(parts, false));
      this._geos.push(g.tank);
      for (const p of parts) p.dispose();
    }

    // Rooftop air-handling plant.
    {
      const parts = [];
      const body = new THREE.BoxGeometry(2.6, 1.5, 1.7);
      body.translate(0, 0.75, 0);
      parts.push(body);
      for (let i = 0; i < 2; i++) {
        const fan = new THREE.CylinderGeometry(0.5, 0.5, 0.34, 10);
        fan.translate(-0.65 + i * 1.3, 1.6, 0);
        parts.push(fan);
        const grill = new THREE.CylinderGeometry(0.42, 0.42, 0.06, 10);
        grill.translate(-0.65 + i * 1.3, 1.8, 0);
        parts.push(grill);
      }
      for (let i = 0; i < 5; i++) {
        const rib = new THREE.BoxGeometry(0.06, 1.5, 1.74);
        rib.translate(-1 + i * 0.5, 0.75, 0);
        parts.push(rib);
      }
      const skid = new THREE.BoxGeometry(2.9, 0.16, 2);
      skid.translate(0, 0.08, 0);
      parts.push(skid);
      g.hvac = withColor(mergeGeometries(parts, false));
      this._geos.push(g.hvac);
      for (const p of parts) p.dispose();
    }

    // Roof vent / flue.
    {
      const parts = [];
      const stack = new THREE.CylinderGeometry(0.22, 0.28, 1.5, 8);
      stack.translate(0, 0.75, 0);
      parts.push(stack);
      const cowl = new THREE.CylinderGeometry(0.4, 0.26, 0.32, 8);
      cowl.translate(0, 1.62, 0);
      parts.push(cowl);
      const cap = new THREE.CylinderGeometry(0.42, 0.42, 0.06, 8);
      cap.translate(0, 1.82, 0);
      parts.push(cap);
      g.vent = withColor(mergeGeometries(parts, false));
      this._geos.push(g.vent);
      for (const p of parts) p.dispose();
    }

    // Roof stair bulkhead: box + door + a small overhang.
    g.bulkhead = mk((b) => {
      b.box(0, 1.6, 0, 1.5, 1.6, 1.3, WHITE, 2.2);
      b.box(0, 3.3, 0, 1.65, 0.12, 1.45, [0.8, 0.8, 0.83], 2.2);
      b.box(0, 1.05, 1.32, 0.5, 1.05, 0.06, [0.32, 0.32, 0.34], 1.2);
    });

    // Fire-escape module: grate platform, railing, diagonal ladder.
    g.escape = mk((b) => {
      const steel = WHITE;
      b.box(0, 0, 0.62, 0.95, 0.05, 0.62, steel, 1.2);
      for (let i = 0; i < 6; i++) b.box(-0.9 + i * 0.36, 0.03, 0.62, 0.03, 0.06, 0.62, [0.75, 0.75, 0.78], 0.6);
      // outer railing
      for (let i = 0; i < 4; i++) b.box(-0.9 + i * 0.6, 0.5, 1.2, 0.03, 0.5, 0.03, steel, 0.5);
      b.box(0, 0.98, 1.2, 0.95, 0.03, 0.04, steel, 1);
      b.box(0, 0.6, 1.2, 0.95, 0.02, 0.02, steel, 1);
      // side railings
      b.box(-0.93, 0.5, 0.9, 0.03, 0.5, 0.3, steel, 0.5);
      b.box(0.93, 0.5, 0.9, 0.03, 0.5, 0.3, steel, 0.5);
      // ladder dropping to the platform below
      for (let i = 0; i < 8; i++) {
        const t = i / 8;
        b.box(0.55 + t * 0.0, -0.1 - t * 3.1, 1.05 - t * 0.42, 0.34, 0.03, 0.03, steel, 0.4);
      }
      b.box(0.9, -1.7, 0.86, 0.03, 1.7, 0.03, steel, 0.6);
      b.box(0.2, -1.7, 0.86, 0.03, 1.7, 0.03, steel, 0.6);
    });

    // Vertical pipe run with brackets (scaled in Y).
    {
      const parts = [];
      const pipe = new THREE.CylinderGeometry(0.09, 0.09, 1, 7);
      pipe.translate(0, 0.5, 0.14);
      parts.push(pipe);
      const p2 = new THREE.CylinderGeometry(0.055, 0.055, 1, 6);
      p2.translate(0.24, 0.5, 0.12);
      parts.push(p2);
      g.pipe = withColor(mergeGeometries(parts, false));
      this._geos.push(g.pipe);
      for (const p of parts) p.dispose();
    }

    // Big rectangular duct run with flanges (scaled in Y).
    g.duct = mk((b) => {
      b.box(0, 0.5, 0.42, 0.42, 0.5, 0.42, WHITE, 1.6);
      for (let i = 0; i < 4; i++) {
        b.box(0, 0.125 + i * 0.25, 0.42, 0.47, 0.02, 0.47, [0.72, 0.72, 0.75], 0.8);
      }
    });

    // Kerbside bollard.
    {
      const geo = new THREE.CylinderGeometry(0.09, 0.12, 1, 7);
      geo.translate(0, 0.5, 0);
      g.bollard = withColor(geo);
      this._geos.push(g.bollard);
    }

    this.g = g;
  }

  /* ---------------------------------------------------------------- */
  /* Wall detail                                                       */
  /* ---------------------------------------------------------------- */

  _wallMatrix(out, w, s, y, off, sx, sy, sz) {
    this._q ??= new THREE.Quaternion();
    this._v ??= new THREE.Vector3();
    this._s ??= new THREE.Vector3();
    this._q.setFromAxisAngle(YAXIS, Math.atan2(w.nx, w.nz));
    this._v.set(w.ox + w.tx * s + w.nx * off, y, w.oz + w.tz * s + w.nz * off);
    this._s.set(sx, sy, sz);
    out.compose(this._v, this._q, this._s);
    return out;
  }

  _decorateWalls(city, rng) {
    const M = new THREE.Matrix4();
    const S = this._sets;
    const groundY = city.sidewalkH;

    for (const w of city.walls) {
      if (!w.street && !w.alley) continue;
      const L = w.len;
      if (L < 1.6) continue;
      const b = city.buildings[w.building];
      const tint = w.tint;
      const grime = (y) => {
        const k = 0.55 + 0.45 * (1 - Math.exp(-y / 14));
        return [tint[0] * k * 1.35, tint[1] * k * 1.35, tint[2] * k * 1.35];
      };

      /* --- cornice at the top of the volume ------------------------- */
      if (L > 2.2) {
        this._wallMatrix(M, w, L / 2, w.y1 - 0.55, 0, L, 0.9, 0.55);
        S.cornice.push(M, grime(w.y1));
      }

      /* --- floor-line string courses on the lower storeys ----------- */
      const floors = Math.max(1, Math.round((w.y1 - w.y0) / FLOOR_H));
      const fh = (w.y1 - w.y0) / floors;
      const ledgeTop = Math.min(floors, w.y0 < 1 ? 6 : 3);
      if (L > 2.2) {
        for (let f = 1; f <= ledgeTop; f++) {
          const y = w.y0 + f * fh;
          if (y > 26 || y > w.y1 - 0.9) break;
          this._wallMatrix(M, w, L / 2, y - 0.1, 0, L, 0.2, 0.22);
          S.ledge.push(M, grime(y));
        }
      }

      /* --- ground floor: bay contents ------------------------------- */
      if (w.bays) this._dressBays(city, w, b, rng, M, groundY);

      /* --- balconies ------------------------------------------------ */
      const wantsBalcony = (b.tint[0] < 0.62) && w.street && w.y0 < 1 && L > 6;
      if (wantsBalcony && rng() < 0.62) {
        const bw = 2.4 + rng() * 1.4;
        const per = Math.max(1, Math.floor((L - 2) / (bw + 1.6)));
        const first = 1 + ((rng() * 2) | 0);
        for (let f = first; f < Math.min(floors, 9); f++) {
          if (rng() < 0.22) continue;
          const y = w.y0 + f * fh;
          if (y > w.y1 - 2) break;
          for (let k = 0; k < per; k++) {
            const s = 1.2 + (k + 0.5) * ((L - 2.4) / per);
            if (rng() < 0.28) continue;
            this._wallMatrix(M, w, s, y - 0.12, 0, bw, 0.24, 1.15);
            S.balcony.push(M, grime(y));
            this._wallMatrix(M, w, s, y, 1.1, bw, 1.02, 1);
            S.railing.push(M, [0.5, 0.52, 0.56]);
          }
        }
      }

      /* --- alley services: fire escape, ducts, pipes, AC ------------ */
      if (w.alley && w.y0 < 1 && L > 4) {
        if (rng() < 0.55) {
          const s = 1.6 + rng() * (L - 3.6);
          const top = Math.min(floors, 7);
          for (let f = 1; f < top; f++) {
            const y = w.y0 + f * fh;
            if (y > w.y1 - 1.5) break;
            this._wallMatrix(M, w, s, y, 0, 1.35, 1, 1);
            S.escape.push(M, [0.42, 0.44, 0.46]);
          }
        }
        if (rng() < 0.7) {
          const s = 0.9 + rng() * (L - 1.8);
          const h = Math.min(w.y1 - w.y0 - 1, fh * (2 + (rng() * 5 | 0)));
          this._wallMatrix(M, w, s, w.y0 + 0.4, 0, 1, h, 1);
          S.duct.push(M, [0.55, 0.56, 0.58]);
          // elbow off the top of the run
          this._wallMatrix(M, w, s, w.y0 + 0.4 + h, 0, 1, 0.9, 1);
          S.duct.push(M, [0.55, 0.56, 0.58]);
        }
      }
      if ((w.alley || w.street) && w.y0 < 1 && L > 3 && rng() < 0.75) {
        const n = 1 + ((rng() * 2) | 0);
        for (let i = 0; i < n; i++) {
          const s = 0.6 + rng() * (L - 1.2);
          const h = Math.min(w.y1 - w.y0, fh * (2 + (rng() * 6 | 0)));
          this._wallMatrix(M, w, s, w.y0, 0, 1, h, 1);
          S.pipe.push(M, [0.62, 0.6, 0.55]);
        }
      }

      /* --- AC units and dishes scattered up the lower facade -------- */
      const acCount = w.alley ? 3 + ((rng() * 5) | 0) : 1 + ((rng() * 3) | 0);
      for (let i = 0; i < acCount; i++) {
        const f = 1 + ((rng() * Math.min(floors - 1, 8)) | 0);
        const y = w.y0 + f * fh + 0.55;
        if (y > w.y1 - 1) continue;
        const s = 0.8 + rng() * Math.max(0.2, L - 1.6);
        this._wallMatrix(M, w, s, y, 0, 0.85 + rng() * 0.25, 1, 1);
        S.ac.push(M, [0.5 + rng() * 0.3, 0.52 + rng() * 0.3, 0.54 + rng() * 0.3]);
      }
      if (w.y1 - w.y0 > 8 && rng() < 0.3) {
        const y = w.y0 + (w.y1 - w.y0) * (0.5 + rng() * 0.4);
        const s = 0.8 + rng() * Math.max(0.2, L - 1.6);
        this._wallMatrix(M, w, s, y, 0, 1, 1, 1);
        S.dish.push(M, [0.66, 0.66, 0.64]);
      }
    }
  }

  /**
   * Fill the shopfront bays City punched into the ground floor: glass with a
   * lit interior, roller shutters, doors, awnings, columns, bollards.
   */
  _dressBays(city, w, b, rng, M, groundY) {
    const S = this._sets;
    const tint = w.tint;
    const pier = [tint[0] * 0.75, tint[1] * 0.75, tint[2] * 0.75];

    // Structural piers between the bays read as columns at eye level.
    let prev = 0;
    for (const bay of w.bays) {
      const gap = bay.s0 - prev;
      if (gap > 0.45 && gap < 2.4) {
        this._wallMatrix(M, w, prev + gap / 2, groundY, 0.02, gap * 0.92, bay.yt - groundY, 0.42);
        S.column.push(M, pier);
      }
      prev = bay.s1;
    }
    if (w.len - prev > 0.45 && w.len - prev < 2.4) {
      const gap = w.len - prev;
      this._wallMatrix(M, w, prev + gap / 2, groundY, 0.02, gap * 0.92, w.bays[0].yt - groundY, 0.42);
      S.column.push(M, pier);
    }

    for (const bay of w.bays) {
      const bw = bay.s1 - bay.s0;
      const sc = bay.s0 + bw / 2;
      const h = bay.yt - bay.yb;

      if (bay.kind === 'shop') {
        // Lit interior at the back of the recess, glass plane just in front.
        const cell = (rng() * 64) | 0;
        const cx = cell % 8, cy = (cell / 8) | 0;
        const u0 = (cx + 0.02) / 8, u1 = (cx + 0.98) / 8;
        const v0 = (cy + 0.02) / 8, v1 = (cy + 0.98) / 8;
        const off = -bay.depth + 0.06;
        const P = (s, y) => [
          w.ox + w.tx * s + w.nx * off, y, w.oz + w.tz * s + w.nz * off,
        ];
        const gc = [0.9 + rng() * 0.3, 0.9 + rng() * 0.3, 0.95 + rng() * 0.25];
        this.shopMb.quad(
          P(bay.s0, bay.yb), P(bay.s1, bay.yb), P(bay.s1, bay.yt), P(bay.s0, bay.yt),
          [u0, v0, u1, v0, u1, v1, u0, v1], gc,
        );
        // transom bar + a mullion, projecting slightly so the glass has depth
        this._wallMatrix(M, w, sc, bay.yt - 0.28, -0.08, bw, 0.16, 0.14);
        S.ledge.push(M, [0.4, 0.4, 0.42]);
        if (rng() < 0.6) {
          this._wallMatrix(M, w, sc, bay.yb, -0.06, 0.1, h, 0.12);
          S.column.push(M, [0.35, 0.35, 0.37]);
        }
        if (rng() < 0.72) {
          this._wallMatrix(M, w, sc, bay.yt + 0.35, 0.02, bw * 1.02, 1, 1.35 + rng() * 0.5);
          S.awning.push(M, [0.35 + rng() * 0.5, 0.25 + rng() * 0.45, 0.3 + rng() * 0.5]);
        }
      } else if (bay.kind === 'shutter') {
        const off = -bay.depth + 0.12;
        this._wallMatrix(M, w, sc, bay.yb, off, bw * 0.98, h, 1);
        S.shutter.push(M, [0.3 + rng() * 0.35, 0.32 + rng() * 0.35, 0.34 + rng() * 0.35]);
        if (rng() < 0.35) {
          this._wallMatrix(M, w, sc, bay.yt + 0.3, 0.02, bw, 1, 1.2);
          S.awning.push(M, [0.28, 0.28, 0.3]);
        }
      } else {
        // door / service entrance
        const off = -bay.depth + 0.1;
        this._wallMatrix(M, w, sc, bay.yb, off, Math.min(bw, 1.75), h, 1);
        S.door.push(M, bay.kind === 'service' ? [0.32, 0.34, 0.33] : [0.4, 0.38, 0.36]);
        // lit transom above the door
        const tOff = -bay.depth + 0.14;
        const P = (s, y) => [
          w.ox + w.tx * s + w.nx * tOff, y, w.oz + w.tz * s + w.nz * tOff,
        ];
        const cell = (rng() * 64) | 0;
        const cx = cell % 8, cy = (cell / 8) | 0;
        this.shopMb.quad(
          P(sc - bw * 0.4, bay.yt - 0.42), P(sc + bw * 0.4, bay.yt - 0.42),
          P(sc + bw * 0.4, bay.yt - 0.08), P(sc - bw * 0.4, bay.yt - 0.08),
          [(cx + 0.1) / 8, (cy + 0.1) / 8, (cx + 0.9) / 8, (cy + 0.1) / 8,
            (cx + 0.9) / 8, (cy + 0.3) / 8, (cx + 0.1) / 8, (cy + 0.3) / 8],
          [0.7, 0.7, 0.7],
        );
        if (bay.kind === 'service' && rng() < 0.5) {
          this._wallMatrix(M, w, bay.s0 - 0.5, groundY, 0.7, 1, 0.85, 1);
          S.bollard.push(M, [0.4, 0.4, 0.42]);
        }
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Roof plant                                                        */
  /* ---------------------------------------------------------------- */

  _decorateRoofs(city, rng) {
    const M = new THREE.Matrix4();
    const S = this._sets;
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const s = new THREE.Vector3();

    const place = (set, x, y, z, sx, sy, sz, col, rot) => {
      q.setFromAxisAngle(YAXIS, rot);
      v.set(x, y, z);
      s.set(sx, sy, sz);
      M.compose(v, q, s);
      set.push(M, col);
    };

    for (const r of city.roofs) {
      const bd = r.bounds;
      const pad = 2.3;
      const x0 = bd.x0 + pad, x1 = bd.x1 - pad;
      const z0 = bd.z0 + pad, z1 = bd.z1 - pad;
      if (x1 <= x0 || z1 <= z0) continue;
      const w = x1 - x0, d = z1 - z0;
      const area = w * d;
      const px = () => x0 + rng() * w;
      const pz = () => z0 + rng() * d;
      const grey = () => {
        const k = 0.4 + rng() * 0.45;
        return [k, k * 1.02, k * 1.06];
      };

      if (area > 90) {
        place(S.bulkhead, x0 + w * (0.15 + rng() * 0.7), r.y, z0 + d * (0.15 + rng() * 0.7),
          0.7 + rng() * 0.5, 0.75 + rng() * 0.4, 0.7 + rng() * 0.4, grey(), rng() * Math.PI);
      }
      const tanks = area > 380 ? 1 + ((rng() * 3) | 0) : area > 130 ? (rng() < 0.6 ? 1 : 0) : 0;
      for (let i = 0; i < tanks; i++) {
        const k = 0.65 + rng() * 0.6;
        place(S.tank, px(), r.y, pz(), k, k * (0.85 + rng() * 0.4), k,
          [0.42 + rng() * 0.3, 0.38 + rng() * 0.25, 0.34 + rng() * 0.2], rng() * Math.PI * 2);
      }
      const plants = Math.min(6, Math.max(1, Math.round(area / 220)));
      for (let i = 0; i < plants; i++) {
        const k = 0.65 + rng() * 0.7;
        place(S.hvac, px(), r.y, pz(), k, 0.7 + rng() * 0.6, k, grey(),
          (rng() < 0.5 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.25);
      }
      const vents = 2 + ((rng() * 6) | 0);
      for (let i = 0; i < vents; i++) {
        const k = 0.5 + rng() * 0.7;
        place(S.vent, px(), r.y, pz(), k, 0.6 + rng() * 0.9, k, grey(), rng() * Math.PI);
      }
      const dishes = rng() < 0.55 ? 1 + ((rng() * 2) | 0) : 0;
      for (let i = 0; i < dishes; i++) {
        const k = 0.8 + rng() * 0.9;
        place(S.dish, px(), r.y + 0.5, pz(), k, k, k, [0.7, 0.7, 0.68], rng() * Math.PI * 2);
      }
      // A short mast or two, so the skyline bristles.
      if (area > 60 && rng() < 0.5) {
        place(S.pipe, px(), r.y, pz(), 1, 3 + rng() * 7, 1, [0.5, 0.5, 0.55], rng() * Math.PI * 2);
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* Cables strung across the streets and alleys                       */
  /* ---------------------------------------------------------------- */

  _slingCables(city, rng) {
    const mb = this.cableMb;
    const col = [0.14, 0.14, 0.16];
    let made = 0;
    for (const w of city.walls) {
      if (made > 260) break;
      if (w.y0 > 1 || (!w.street && !w.alley)) continue;
      if (w.len < 4) continue;
      if (rng() > (w.alley ? 0.55 : 0.22)) continue;

      // March along the outward normal until we hit the opposite building.
      const s = 1 + rng() * (w.len - 2);
      const ax = w.ox + w.tx * s, az = w.oz + w.tz * s;
      let hit = 0;
      for (let d = 3; d < 34; d += 1) {
        if (city.isBlocked(ax + w.nx * d, az + w.nz * d)) { hit = d; break; }
      }
      if (!hit) continue;
      const yA = city.sidewalkH + 5.5 + rng() * 7;
      const yB = yA + (rng() - 0.5) * 3;
      const sag = 0.8 + hit * (0.04 + rng() * 0.05);
      const bx = ax + w.nx * hit, bz = az + w.nz * hit;

      const segs = 8;
      const rad = 0.045 + rng() * 0.03;
      const pts = [];
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const y = yA + (yB - yA) * t - Math.sin(Math.PI * t) * sag;
        pts.push([ax + (bx - ax) * t, y, az + (bz - az) * t]);
      }
      // Triangular tube: cheap and reads fine against the sky.
      for (let i = 0; i < segs; i++) {
        const p = pts[i], q = pts[i + 1];
        for (let k = 0; k < 3; k++) {
          const a0 = (k / 3) * Math.PI * 2, a1 = ((k + 1) / 3) * Math.PI * 2;
          const o0 = [Math.cos(a0) * rad, Math.sin(a0) * rad];
          const o1 = [Math.cos(a1) * rad, Math.sin(a1) * rad];
          // offset in the plane perpendicular-ish to the run (normal + up)
          const P = (pt, o) => [pt[0] + w.nz * o[0], pt[1] + o[1], pt[2] - w.nx * o[0]];
          mb.quad(P(p, o0), P(q, o0), P(q, o1), P(p, o1), [0, 0, 1, 0, 1, 1, 0, 1], col);
        }
      }
      made++;
    }
  }

  /** Runs before render, so the counts it sets apply to this frame's passes. */
  lateUpdate(dt, ctx) {
    if (!this._culler) return;
    const cam = ctx.camera;
    // Refresh first: three.js only updates matrixWorldInverse inside render(),
    // which has not run yet this frame.
    cam.updateMatrixWorld();
    _viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this._culler.update(cam.position, _viewProj.elements);
  }

  dispose() {
    this._culler?.dispose();
    this._culler = null;
    this.group?.traverse((o) => {
      if (o.isInstancedMesh) o.dispose?.();
    });
    for (const g of this._geos) g.dispose();
    this._geos.length = 0;
    for (const m of this._mats) m.dispose();
    this._mats.length = 0;
    this.group?.removeFromParent();
  }
}
