/**
 * Named world locations, derived from the City system's metadata.
 *
 * Nothing here hardcodes a coordinate. `buildLocations(cityMeta, seed)` reads
 * `ctx.city` (block size, grid, street list, building list) and deterministically
 * assigns each named landmark to a city block, so the same seed always puts
 * Mama Kaz's noodle bar on the same corner — and a different city layout moves
 * every quest marker with it.
 *
 * Quests and dialogue refer to locations by key only.
 *
 * Pure logic — no DOM, no THREE.
 */

import { makeRng } from '../engine/Assets.js';

/**
 * @typedef {object} LocationDef
 * @property {string} key
 * @property {string} name
 * @property {string} kind      vendor | landmark | device | drop | clinic
 * @property {{type:'plaza'|'tallest'|'block', ring?:number}} placement
 * @property {number} [radius]  metres; how close counts as "arrived"
 * @property {string} blurb
 */

/** Ring 0 = the block nearest the centre plaza, 3 = the sector edge. */
export const LOCATION_DEFS = Object.freeze([
  {
    key: 'plaza', name: 'Kabuki Plaza', kind: 'landmark', radius: 12,
    placement: { type: 'plaza' },
    blurb: 'Open ground under a hundred metres of advertising. Nobody looks up any more.',
  },
  {
    key: 'spire', name: 'Nakamura-Arasaka Spire', kind: 'landmark', radius: 14,
    placement: { type: 'tallest' },
    blurb: 'The tallest thing in the sector. Its shadow is the only dry pavement at noon.',
  },
  {
    key: 'noodle', name: "Mama Kaz's Noodle Bar", kind: 'vendor', radius: 7,
    placement: { type: 'block', ring: 1 },
    blurb: 'Six stools, one burner, and the best fixer within nine blocks.',
  },
  {
    key: 'ripperdoc', name: "Doc Vey's Clinic", kind: 'clinic', radius: 7,
    placement: { type: 'block', ring: 1 },
    blurb: 'A dentist chair, a surgical arm and a sign that says CASH FIRST in three languages.',
  },
  {
    key: 'pawn', name: 'Tin Marlene — Pawn & Salvage', kind: 'vendor', radius: 7,
    placement: { type: 'block', ring: 2 },
    blurb: 'Everything in the window has someone else\'s fingerprints on it.',
  },
  {
    key: 'market', name: 'Night Market', kind: 'vendor', radius: 10,
    placement: { type: 'block', ring: 1 },
    blurb: 'Tarpaulin over rebar. Sells food, chrome, and the difference between them.',
  },
  {
    key: 'garage', name: 'Chrome Cathedral Garage', kind: 'landmark', radius: 9,
    placement: { type: 'block', ring: 2 },
    blurb: 'Sixth Street keeps their cars here. And the things they take out of cars.',
  },
  {
    key: 'datacore', name: 'Sector Data Core', kind: 'device', radius: 8,
    placement: { type: 'block', ring: 0 },
    blurb: 'A grey box that knows what every phone in the sector said last night.',
  },
  {
    key: 'substation', name: 'Grid Substation 7', kind: 'device', radius: 8,
    placement: { type: 'block', ring: 2 },
    blurb: 'Hums at a frequency that makes cheap cyberware itch.',
  },
  {
    key: 'relay', name: 'Pirate Relay Tower', kind: 'device', radius: 8,
    placement: { type: 'block', ring: 3 },
    blurb: 'Bolted to a rooftop by someone braver than they were careful.',
  },
  {
    key: 'drop', name: 'Dead Drop — Rain Alley', kind: 'drop', radius: 6,
    placement: { type: 'block', ring: 2 },
    blurb: 'A loose panel behind a vending machine that has been out of order since 2061.',
  },
  {
    key: 'overpass', name: 'Sixth Street Overpass', kind: 'landmark', radius: 10,
    placement: { type: 'block', ring: 3 },
    blurb: 'Concrete umbrella. Fifty people sleep under it and nobody counts them.',
  },
]);

export const LOCATION_BY_KEY = Object.freeze(
  Object.fromEntries(LOCATION_DEFS.map((l) => [l.key, l])),
);

export function getLocationDef(key) {
  const def = LOCATION_BY_KEY[key];
  if (!def) throw new RangeError(`Unknown location key "${key}"`);
  return def;
}

const SIDEWALK_Y = 0.25;

function assertCity(city) {
  if (!city || typeof city !== 'object') throw new TypeError('buildLocations: city metadata required');
  for (const key of ['blockSize', 'grid', 'cell']) {
    if (!Number.isFinite(city[key])) throw new TypeError(`buildLocations: city.${key} must be a number`);
  }
  if (!Array.isArray(city.streets) || !city.streets.length) {
    throw new TypeError('buildLocations: city.streets must be a non-empty array');
  }
  if (!Array.isArray(city.buildings)) throw new TypeError('buildLocations: city.buildings must be an array');
  return city;
}

/**
 * @param {object} city ctx.city
 * @param {number} seed
 * @returns {Map<string, {key,name,kind,blurb,x,y,z,radius,block:object}>}
 */
export function buildLocations(city, seed = 7717) {
  assertCity(city);
  const rng = makeRng(seed);
  const centre = (city.grid - 1) / 2;
  const half = city.blockSize / 2;
  // Sit on the raised sidewalk slab, just inside its outer edge.
  const edgeOffset = half + 2;

  // Candidate blocks bucketed by ring (Chebyshev distance from the centre),
  // in a stable order so placement only depends on the seed.
  /** @type {Map<number, object[]>} */
  const rings = new Map();
  for (const s of city.streets) {
    if (s.isPlaza) continue;
    // Ring 0 = the blocks that touch the plaza, counting outward.
    const cheb = Math.max(Math.abs(s.gx - centre), Math.abs(s.gz - centre));
    const r = Math.max(0, Math.round(cheb - 1));
    if (!rings.has(r)) rings.set(r, []);
    rings.get(r).push(s);
  }
  for (const list of rings.values()) list.sort((a, b) => (a.gz - b.gz) || (a.gx - b.gx));

  const used = new Set();
  const takeBlock = (wantRing) => {
    const ringKeys = [...rings.keys()].sort((a, b) => Math.abs(a - wantRing) - Math.abs(b - wantRing) || a - b);
    for (const r of ringKeys) {
      const pool = rings.get(r).filter((s) => !used.has(s));
      if (!pool.length) continue;
      const block = pool[Math.floor(rng() * pool.length) % pool.length];
      used.add(block);
      return block;
    }
    throw new Error('buildLocations: ran out of city blocks to place landmarks');
  };

  const out = new Map();
  for (const def of LOCATION_DEFS) {
    let x; let z; let block = null;
    if (def.placement.type === 'plaza') {
      block = city.streets.find((s) => s.isPlaza) ?? city.streets[0];
      x = block.cx; z = block.cz;
    } else if (def.placement.type === 'tallest') {
      if (!city.buildings.length) throw new Error('buildLocations: no buildings to place a landmark against');
      const tall = city.buildings.reduce((best, b) => (b.h > best.h ? b : best), city.buildings[0]);
      x = tall.x + tall.w / 2 + 3.5;
      z = tall.z;
      block = { cx: tall.x, cz: tall.z };
    } else {
      block = takeBlock(def.placement.ring ?? 1);
      // Sit on one of the four sidewalk edges of the block, chosen by seed.
      const side = Math.floor(rng() * 4) % 4;
      const jitter = (rng() - 0.5) * city.blockSize * 0.5;
      if (side === 0) { x = block.cx + jitter; z = block.cz - edgeOffset; }
      else if (side === 1) { x = block.cx + edgeOffset; z = block.cz + jitter; }
      else if (side === 2) { x = block.cx + jitter; z = block.cz + edgeOffset; }
      else { x = block.cx - edgeOffset; z = block.cz + jitter; }
    }
    out.set(def.key, {
      key: def.key,
      name: def.name,
      kind: def.kind,
      blurb: def.blurb,
      x: Math.round(x * 100) / 100,
      y: SIDEWALK_Y,
      z: Math.round(z * 100) / 100,
      radius: def.radius ?? 7,
      block,
    });
  }
  return out;
}

/** Squared planar distance — avoids a sqrt in the per-tick proximity check. */
export function distanceSq(loc, x, z) {
  const dx = loc.x - x;
  const dz = loc.z - z;
  return dx * dx + dz * dz;
}

/** Nearest location to a world point, or null if the table is empty. */
export function nearestLocation(locations, x, z) {
  let best = null;
  let bestD = Infinity;
  for (const loc of locations.values()) {
    const d = distanceSq(loc, x, z);
    if (d < bestD) { bestD = d; best = loc; }
  }
  return best ? { location: best, distance: Math.sqrt(bestD) } : null;
}
