import * as THREE from 'three';
import { GROUP, groups } from '../engine/Physics.js';

/**
 * Shared navigation data derived from `ctx.city`. Nothing here is hardcoded to
 * a particular city layout — road centrelines come from the spacing of the
 * published block centres, and the sidewalk band is probed with physics
 * raycasts so a rebuilt city with different kerb geometry still works.
 *
 * Produces two things:
 *   - a pedestrian graph: a ring of 8 nodes around every block (4 corners +
 *     4 kerb-edge midpoints) plus crossing edges linking facing kerb midpoints
 *     across the road, i.e. mid-block crosswalks.
 *   - a vehicle grid: the road centreline coordinates and the intersection
 *     lattice they form.
 */

export const CROSS_NONE = 0;
/** Ped walks along Z over a road that carries ±X traffic. */
export const CROSS_X = 1;
/** Ped walks along X over a road that carries ±Z traffic. */
export const CROSS_Z = 2;

// Ring node offsets, in cyclic order around a block.
const RING_DIRS = [
  [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0],
];

const _down = new THREE.Vector3(0, -1, 0);
const _origin = new THREE.Vector3();

function uniqAxis(values) {
  const out = [];
  for (const v of values) {
    if (!out.some((o) => Math.abs(o - v) < 0.5)) out.push(v);
  }
  out.sort((a, b) => a - b);
  return out;
}

function centrelines(centres, cell) {
  if (centres.length === 1) return [centres[0] - cell / 2, centres[0] + cell / 2];
  const lines = [centres[0] - (centres[1] - centres[0]) / 2];
  for (let i = 0; i + 1 < centres.length; i++) lines.push((centres[i] + centres[i + 1]) / 2);
  const n = centres.length;
  lines.push(centres[n - 1] + (centres[n - 1] - centres[n - 2]) / 2);
  return lines;
}

function deriveBlocks(city, cell) {
  if (city.streets?.length) {
    return city.streets.map((s) => ({ gx: s.gx, gz: s.gz, cx: s.cx, cz: s.cz }));
  }
  const grid = city.grid ?? 7;
  const half = (city.extent ?? grid * cell) / 2;
  const out = [];
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      out.push({ gx, gz, cx: -half + gx * cell + cell / 2, cz: -half + gz * cell + cell / 2 });
    }
  }
  return out;
}

/**
 * Walk outward from a block edge until the raised kerb slab ends. Gives the
 * sidewalk's outer radius and its surface height without assuming anything
 * about how the city built it.
 */
function probeSidewalk(physics, blocks, blockHalf, cell) {
  const fallback = { outer: blockHalf + Math.min(2.4, (cell / 2 - blockHalf) * 0.55), walkY: 0.22, roadY: 0 };
  if (!physics?.raycast) return fallback;
  const filter = groups(GROUP.NPC, GROUP.STATIC);

  let outer = 0;
  let walkY = 0;
  let samples = 0;
  for (const b of blocks.slice(0, 6)) {
    let found = false;
    let localOuter = 0;
    let localY = 0;
    for (let r = blockHalf + 0.3; r < cell * 0.5 - 0.15; r += 0.3) {
      _origin.set(b.cx + r, 14, b.cz);
      const hit = physics.raycast(_origin, _down, 40, filter);
      if (!hit) break;
      const y = hit.point.y;
      if (y > 0.04 && y < 2.5) { localOuter = r; localY = y; found = true; } else if (found) break;
    }
    if (found) { outer += localOuter; walkY += localY; samples++; }
  }
  if (!samples) return fallback;

  // Road surface height, sampled on the centreline between two blocks.
  let roadY = 0;
  _origin.set(blocks[0].cx + cell / 2, 14, blocks[0].cz);
  const roadHit = physics.raycast(_origin, _down, 40, filter);
  if (roadHit && roadHit.point.y < 2.5) roadY = roadHit.point.y;

  return { outer: outer / samples, walkY: walkY / samples, roadY };
}

export function buildNav(city, physics) {
  const cell = city.cell ?? 62;
  const blockSize = city.blockSize ?? cell * 0.74;
  const blockHalf = blockSize / 2;
  const blocks = deriveBlocks(city, cell);

  const xCentres = uniqAxis(blocks.map((b) => b.cx));
  const zCentres = uniqAxis(blocks.map((b) => b.cz));
  const xLines = centrelines(xCentres, cell);
  const zLines = centrelines(zCentres, cell);

  const { outer: walkOuter, walkY, roadY } = probeSidewalk(physics, blocks, blockHalf, cell);
  // Drivable asphalt is whatever the kerb slabs left behind.
  const asphaltHalf = Math.max(2.6, cell * 0.5 - walkOuter);
  const bandLo = blockHalf + 0.45;
  const bandHi = Math.max(bandLo + 0.3, walkOuter - 0.45);
  const ringR = (bandLo + bandHi) * 0.5;
  const walkBand = Math.max(0.25, (bandHi - bandLo) * 0.5);

  // ---- pedestrian graph ----
  const count = blocks.length * 8;
  const nx = new Float32Array(count);
  const nz = new Float32Array(count);
  const nBlock = new Int32Array(count);
  /** @type {number[][]} */
  const adj = new Array(count);
  /** @type {number[][]} */
  const adjCross = new Array(count);

  const gridKey = (gx, gz) => `${gx},${gz}`;
  const byGrid = new Map();
  blocks.forEach((b, i) => byGrid.set(gridKey(b.gx, b.gz), i));

  blocks.forEach((b, bi) => {
    for (let k = 0; k < 8; k++) {
      const i = bi * 8 + k;
      nx[i] = b.cx + RING_DIRS[k][0] * ringR;
      nz[i] = b.cz + RING_DIRS[k][1] * ringR;
      nBlock[i] = bi;
      adj[i] = [bi * 8 + ((k + 7) % 8), bi * 8 + ((k + 1) % 8)];
      adjCross[i] = [CROSS_NONE, CROSS_NONE];
    }
  });

  blocks.forEach((b, bi) => {
    const south = byGrid.get(gridKey(b.gx, b.gz - 1));
    if (south !== undefined) {
      const a = bi * 8 + 1;
      const c = south * 8 + 5;
      adj[a].push(c); adjCross[a].push(CROSS_X);
      adj[c].push(a); adjCross[c].push(CROSS_X);
    }
    const east = byGrid.get(gridKey(b.gx + 1, b.gz));
    if (east !== undefined) {
      const a = bi * 8 + 3;
      const c = east * 8 + 7;
      adj[a].push(c); adjCross[a].push(CROSS_Z);
      adj[c].push(a); adjCross[c].push(CROSS_Z);
    }
  });

  const nav = {
    cell, blockHalf, blocks,
    xLines, zLines,
    walkOuter, walkY, roadY, asphaltHalf,
    ringR, walkBand,
    nodeCount: count,
    nx, nz, nBlock, adj, adjCross,

    /** Chebyshev distance from a point to its nearest block centre. */
    kerbDistance(x, z) {
      let best = Infinity;
      for (const b of blocks) {
        const d = Math.max(Math.abs(x - b.cx), Math.abs(z - b.cz));
        if (d < best) best = d;
      }
      return best;
    },

    /** Ground height for a point: raised kerb inside the slab, asphalt outside. */
    groundY(x, z) {
      return nav.kerbDistance(x, z) <= walkOuter ? walkY : roadY;
    },

    /** A graph node inside an annulus around (px,pz). Falls back to any node. */
    nodeInBand(rng, px, pz, minD, maxD, tries = 48) {
      const min2 = minD * minD;
      const max2 = maxD * maxD;
      let fallback = (rng() * count) | 0;
      for (let t = 0; t < tries; t++) {
        const i = (rng() * count) | 0;
        const d2 = (nx[i] - px) ** 2 + (nz[i] - pz) ** 2;
        if (d2 >= min2 && d2 <= max2) return i;
        if (d2 <= max2) fallback = i;
      }
      return fallback;
    },
  };
  return nav;
}
