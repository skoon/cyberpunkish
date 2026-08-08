/**
 * Item templates, rarity tiers, procedural naming and the seeded loot roller.
 *
 * Every roll goes through `makeRng` from the engine's Assets module, so a given
 * seed always produces byte-identical loot. Two `LootGenerator`s built with the
 * same seed produce deep-equal items including uids.
 *
 * Item instances carry:
 *   stats  — flavour numbers shown in the tooltip (damage, rpm, …)
 *   mods   — real derived-stat modifiers applied while the item is equipped
 *
 * Pure logic — no DOM. (Assets.js imports three, which is import-safe in Node.)
 */

import { makeRng } from '../engine/Assets.js';
import { CYBERWARE, getCyberware } from './Cyberware.js';

export const ITEM_TYPES = Object.freeze(['weapon', 'clothing', 'cyberware', 'consumable', 'quickhack', 'junk', 'quest']);

export const EQUIP_SLOTS = Object.freeze(['primary', 'secondary', 'melee', 'head', 'face', 'torso', 'legs', 'feet']);

export const RARITIES = Object.freeze({
  common: { key: 'common', label: 'Common', order: 0, statMul: 1.0, valueMul: 1, affixes: 0, color: '#8b95a6' },
  uncommon: { key: 'uncommon', label: 'Uncommon', order: 1, statMul: 1.18, valueMul: 2.2, affixes: 1, color: '#5ad07a' },
  rare: { key: 'rare', label: 'Rare', order: 2, statMul: 1.42, valueMul: 5, affixes: 2, color: '#4aa8ff' },
  epic: { key: 'epic', label: 'Epic', order: 3, statMul: 1.75, valueMul: 12, affixes: 3, color: '#c46bff' },
  legendary: { key: 'legendary', label: 'Legendary', order: 4, statMul: 2.2, valueMul: 30, affixes: 4, color: '#ffb02e' },
});

export const RARITY_KEYS = Object.freeze(Object.keys(RARITIES));

/** Base drop weights by rarity, before level and luck shift them upward. */
const RARITY_WEIGHTS = Object.freeze({
  common: 58, uncommon: 26, rare: 11, epic: 4, legendary: 1,
});

const CORPS = Object.freeze([
  'Militech', 'Arasaka', 'Kang Tao', 'Tsunami', 'Budget Arms',
  'Malorian', 'Rostović', 'Zetatech', 'Dynalar', 'Nokota',
]);

/** Epithets bolted onto rare-and-better rolls. */
const EPITHETS = Object.freeze([
  'Ghostline', 'Rainmaker', 'Widow', 'Static', 'Nightjar', 'Bloodhound',
  'Kilowatt', 'Salt', 'Cathedral', 'Hex', 'Nine', 'Lullaby', 'Tin Saint',
  'Blackout', 'Choir', 'Sundog', 'Ash', 'Mercy', 'Longwire',
]);

/**
 * Affixes are real derived-stat modifiers. `range` is scaled by the rarity
 * multiplier and rolled uniformly.
 */
export const AFFIXES = Object.freeze([
  { id: 'sharpened', label: 'Sharpened', stat: 'critChance', op: 'add', range: [0.01, 0.05], pools: ['weapon', 'melee'] },
  { id: 'butchers', label: "Butcher's", stat: 'critDamage', op: 'add', range: [0.05, 0.25], pools: ['weapon', 'melee'] },
  { id: 'tuned', label: 'Tuned', stat: 'rangedDamage', op: 'add', range: [0.04, 0.18], pools: ['weapon'] },
  { id: 'weighted', label: 'Weighted', stat: 'meleeDamage', op: 'add', range: [0.05, 0.22], pools: ['melee'] },
  { id: 'plated', label: 'Plated', stat: 'armor', op: 'add', range: [3, 16], pools: ['clothing'] },
  { id: 'padded', label: 'Padded', stat: 'maxHealth', op: 'add', range: [8, 42], pools: ['clothing'] },
  { id: 'lined', label: 'Lined', stat: 'carryCapacity', op: 'add', range: [4, 18], pools: ['clothing'] },
  { id: 'wired', label: 'Wired', stat: 'maxRam', op: 'add', range: [1, 2], pools: ['clothing', 'weapon'] },
  { id: 'muffled', label: 'Muffled', stat: 'stealth', op: 'add', range: [3, 14], pools: ['clothing', 'weapon', 'melee'] },
  { id: 'breathable', label: 'Breathable', stat: 'maxStamina', op: 'add', range: [6, 26], pools: ['clothing'] },
  { id: 'scavengers', label: "Scavenger's", stat: 'lootLuck', op: 'add', range: [0.03, 0.16], pools: ['clothing', 'weapon'] },
  { id: 'shielded', label: 'Shielded', stat: 'hackStrength', op: 'add', range: [2, 12], pools: ['clothing', 'weapon'] },
]);

/**
 * @typedef {object} ItemTemplate
 * @property {string} id
 * @property {string} type
 * @property {string} [slot]        equip slot for weapon/clothing
 * @property {string} [affixPool]   which affixes may roll
 * @property {string[]} baseNames
 * @property {number} weight
 * @property {number} value
 * @property {number} [maxStack]
 * @property {number} [minLevel]
 * @property {object} [statRanges]  { key: [min, max] } scaled by rarity + level
 * @property {Array} [mods]         fixed modifiers (consumables/quest items)
 * @property {string} desc
 */

/** @type {ItemTemplate[]} */
export const ITEM_TEMPLATES = Object.freeze([
  // -------------------------------------------------------------- WEAPONS ----
  {
    id: 'w_pistol', type: 'weapon', slot: 'secondary', affixPool: 'weapon', minLevel: 1,
    baseNames: ['Lexington', 'Unity', 'Nova', 'Liberty'], weight: 2.1, value: 320,
    statRanges: { damage: [22, 34], rpm: [180, 260], accuracy: [0.5, 0.72], handling: [0.7, 0.95] },
    desc: 'Sidearm. Loud, honest, and cheaper than a taxi out of the sector.',
  },
  {
    id: 'w_smg', type: 'weapon', slot: 'primary', affixPool: 'weapon', minLevel: 2,
    baseNames: ['Saburo', 'Shingen', 'Pulsar', 'Gnat'], weight: 3.4, value: 640,
    statRanges: { damage: [14, 22], rpm: [620, 900], accuracy: [0.34, 0.52], handling: [0.6, 0.86] },
    desc: 'Spray weapon for people who solve problems with volume.',
  },
  {
    id: 'w_rifle', type: 'weapon', slot: 'primary', affixPool: 'weapon', minLevel: 4,
    baseNames: ['Copperhead', 'Ajax', 'Masamune', 'Grad'], weight: 5.2, value: 1150,
    statRanges: { damage: [38, 56], rpm: [320, 480], accuracy: [0.62, 0.84], handling: [0.4, 0.7] },
    desc: 'Assault rifle. Militech surplus, serial number ground off with a file.',
  },
  {
    id: 'w_shotgun', type: 'weapon', slot: 'primary', affixPool: 'weapon', minLevel: 3,
    baseNames: ['Carnage', 'Palica', 'Testera', 'Doorknock'], weight: 6.1, value: 980,
    statRanges: { damage: [70, 110], rpm: [60, 110], accuracy: [0.2, 0.36], handling: [0.3, 0.6] },
    desc: 'Room clearance tool. Also a key, if the door is cheap enough.',
  },
  {
    id: 'w_sniper', type: 'weapon', slot: 'primary', affixPool: 'weapon', minLevel: 8,
    baseNames: ['Nekomata', 'Overwatch', 'Breakthrough'], weight: 7.4, value: 2200,
    statRanges: { damage: [140, 220], rpm: [30, 55], accuracy: [0.9, 0.99], handling: [0.2, 0.42] },
    desc: 'Rail-assisted. Punches through two walls and most opinions.',
  },
  {
    id: 'w_katana', type: 'weapon', slot: 'melee', affixPool: 'melee', minLevel: 1,
    baseNames: ['Jinchu-Maru', 'Errata', 'Tanto', 'Cutlass'], weight: 2.8, value: 720,
    statRanges: { damage: [45, 70], swingRate: [70, 110], reach: [1.6, 2.1] },
    desc: 'Folded steel, monoedge coating. Silent, legal-ish, unforgiving.',
  },
  {
    id: 'w_baton', type: 'weapon', slot: 'melee', affixPool: 'melee', minLevel: 1,
    baseNames: ['Sledge', 'Crowbar', 'Ballpeen', 'Stun Baton'], weight: 3.6, value: 180,
    statRanges: { damage: [28, 44], swingRate: [55, 85], reach: [1.1, 1.5] },
    desc: 'Blunt. Reliable. Does not need ammunition or an explanation.',
  },

  // ------------------------------------------------------------- CLOTHING ----
  {
    id: 'a_visor', type: 'clothing', slot: 'face', affixPool: 'clothing', minLevel: 1,
    baseNames: ['Respirator', 'Half-Mask', 'Smog Filter', 'Bandana'], weight: 0.4, value: 220,
    statRanges: { armorRating: [2, 8] },
    desc: 'The air out here has opinions. This one disagrees with them.',
  },
  {
    id: 'a_jacket', type: 'clothing', slot: 'torso', affixPool: 'clothing', minLevel: 1,
    baseNames: ['Bomber', 'Trench', 'Kevlar Vest', 'Shell Jacket'], weight: 2.2, value: 480,
    statRanges: { armorRating: [6, 20] },
    desc: 'Rain-shedding, mostly. Ballistic weave in the panels, mostly.',
  },
  {
    id: 'a_pants', type: 'clothing', slot: 'legs', affixPool: 'clothing', minLevel: 1,
    baseNames: ['Cargos', 'Tacpants', 'Denims', 'Runner Leggings'], weight: 1.1, value: 260,
    statRanges: { armorRating: [3, 12] },
    desc: 'Pockets, and a knee panel that will save you exactly once.',
  },
  {
    id: 'a_boots', type: 'clothing', slot: 'feet', affixPool: 'clothing', minLevel: 1,
    baseNames: ['Grip Boots', 'Steeltoes', 'Runners', 'Deck Shoes'], weight: 1.4, value: 210,
    statRanges: { armorRating: [2, 9] },
    desc: 'Soles rated for wet rebar. Nothing is rated for this rain.',
  },
  {
    id: 'a_cap', type: 'clothing', slot: 'head', affixPool: 'clothing', minLevel: 1,
    baseNames: ['Beanie', 'Ballcap', 'Hood', 'Ear-Deck'], weight: 0.3, value: 140,
    statRanges: { armorRating: [1, 6] },
    desc: 'Keeps the rain off the optics. That is the entire pitch.',
  },

  // ----------------------------------------------------------- CONSUMABLES ----
  {
    id: 'c_maxdoc', type: 'consumable', baseNames: ['MaxDoc Mk.1'], weight: 0.2, value: 90,
    maxStack: 10, minLevel: 1,
    use: { heal: 55 },
    desc: 'Foam and painkiller in an autoinjector. Tastes like copper for an hour.',
  },
  {
    id: 'c_bounceback', type: 'consumable', baseNames: ['BounceBack Mk.2'], weight: 0.2, value: 210,
    maxStack: 10, minLevel: 4,
    use: { heal: 40, healOverTime: 90, duration: 12 },
    desc: 'Slow-release trauma gel. Keeps working while you keep moving.',
  },
  {
    id: 'c_ram_shard', type: 'consumable', baseNames: ['RAM Shard'], weight: 0.1, value: 160,
    maxStack: 8, minLevel: 2,
    use: { ram: 4 },
    desc: 'One-shot memory dump. Burns out on contact with your deck.',
  },
  {
    id: 'c_stim', type: 'consumable', baseNames: ['Stinger Stim'], weight: 0.1, value: 120,
    maxStack: 12, minLevel: 1,
    use: { stamina: 60, buff: { id: 'stim', duration: 20, mods: [{ stat: 'staminaRegen', op: 'add', value: 6 }] } },
    desc: 'Two milligrams of very bad idea. Your legs will forgive you later.',
  },
  {
    id: 'c_synthcoke', type: 'consumable', baseNames: ['Synthcoke'], weight: 0.05, value: 240,
    maxStack: 6, minLevel: 3,
    use: { buff: { id: 'synthcoke', duration: 45, mods: [
      { stat: 'critChance', op: 'add', value: 0.08 },
      { stat: 'critDamage', op: 'add', value: 0.2 },
      { stat: 'stealth', op: 'add', value: -6 },
    ] } },
    desc: 'Everything gets sharper. Including the things looking at you.',
  },

  // ------------------------------------------------------------ QUICKHACKS ----
  {
    id: 'qh_ping', type: 'quickhack', baseNames: ['PING'], weight: 0, value: 400,
    maxStack: 1, minLevel: 1,
    hack: { cost: 1, duration: 14, effect: 'reveal', power: 1 },
    desc: 'Walks the subnet and lights up everything wired to it.',
  },
  {
    id: 'qh_reboot_optics', type: 'quickhack', baseNames: ['REBOOT OPTICS'], weight: 0, value: 900,
    maxStack: 1, minLevel: 3,
    hack: { cost: 3, duration: 8, effect: 'blind', power: 1 },
    desc: 'Their optics reboot. For eight seconds they are just a person in the dark.',
  },
  {
    id: 'qh_overheat', type: 'quickhack', baseNames: ['OVERHEAT'], weight: 0, value: 1200,
    maxStack: 1, minLevel: 4,
    hack: { cost: 4, duration: 10, effect: 'burn', power: 6 },
    desc: 'Drives the coolant loop backwards. Cooks the chrome and the meat around it.',
  },
  {
    id: 'qh_short_circuit', type: 'quickhack', baseNames: ['SHORT CIRCUIT'], weight: 0, value: 1600,
    maxStack: 1, minLevel: 6,
    hack: { cost: 5, duration: 1, effect: 'shock', power: 40 },
    desc: 'Dumps the capacitor bank through the nervous system. One spike, one drop.',
  },
  {
    id: 'qh_contagion', type: 'quickhack', baseNames: ['CONTAGION'], weight: 0, value: 2400,
    maxStack: 1, minLevel: 9,
    hack: { cost: 6, duration: 16, effect: 'contagion', power: 8, spread: 3 },
    desc: 'Biotoxin routed through the immune monitor. Jumps to whoever stands too close.',
  },
  {
    id: 'qh_cyberpsychosis', type: 'quickhack', baseNames: ['CYBERPSYCHOSIS'], weight: 0, value: 4800,
    maxStack: 1, minLevel: 14,
    hack: { cost: 9, duration: 12, effect: 'berserk', power: 1 },
    desc: 'Removes the part that recognises faces. Everything left is a threat.',
  },

  // ------------------------------------------------------------------ JUNK ----
  {
    id: 'j_scrap', type: 'junk', baseNames: ['Scrap Alloy'], weight: 0.5, value: 8, maxStack: 99, minLevel: 1, desc: 'Someone else\'s wall.' },
  {
    id: 'j_wire', type: 'junk', baseNames: ['Copper Bundle'], weight: 0.3, value: 12, maxStack: 99, minLevel: 1, desc: 'Stripped from a dead lamp post. Still warm.' },
  {
    id: 'j_chipset', type: 'junk', baseNames: ['Burnt Chipset'], weight: 0.2, value: 26, maxStack: 99, minLevel: 1, desc: 'Melted around the edges. The middle still talks.' },
  {
    id: 'j_glass', type: 'junk', baseNames: ['Optic Glass'], weight: 0.2, value: 34, maxStack: 99, minLevel: 3, desc: 'Lens blank. Ripperdocs pay for a clean one.' },
  {
    id: 'j_syringe', type: 'junk', baseNames: ['Spent Injector'], weight: 0.1, value: 6, maxStack: 99, minLevel: 1, desc: 'Recycling pays four eddies. The sidewalk pays nothing.' },
  {
    id: 'j_datashard', type: 'junk', baseNames: ['Cracked Shard'], weight: 0.1, value: 45, maxStack: 99, minLevel: 5, desc: 'Half a personality on a broken shard. Mostly adverts.' },

  // ----------------------------------------------------------- QUEST ITEMS ----
  {
    id: 'q_ghost_shard', type: 'quest', baseNames: ['Unmarked Shard'], weight: 0.1, value: 0, maxStack: 1, minLevel: 1,
    desc: 'No manufacturer mark. Warm to the touch, which shards should never be.',
  },
  {
    id: 'q_ledger', type: 'quest', baseNames: ["Marlene's Ledger"], weight: 0.4, value: 0, maxStack: 1, minLevel: 1,
    desc: 'Paper. Actual paper. Nobody can hack a notebook and that is the point.',
  },
  {
    id: 'q_bloodpump', type: 'quest', baseNames: ['Sealed Perfusion Case'], weight: 3.2, value: 0, maxStack: 1, minLevel: 1,
    desc: 'A heart in a box, ticking down. The box is worth more than the block.',
  },
  {
    id: 'q_relay_key', type: 'quest', baseNames: ['Substation Master Key'], weight: 0.2, value: 0, maxStack: 1, minLevel: 1,
    desc: 'Physical key for a grid that pretends it went digital in 2049.',
  },
  {
    id: 'q_evidence_holo', type: 'quest', baseNames: ['Holo: Garage Feed'], weight: 0.1, value: 0, maxStack: 1, minLevel: 1,
    desc: 'Nine seconds of footage worth more than nine years of your life.',
  },
]);

export const TEMPLATE_BY_ID = Object.freeze(
  Object.fromEntries(ITEM_TEMPLATES.map((t) => [t.id, t])),
);

export function getTemplate(id) {
  const t = TEMPLATE_BY_ID[id];
  if (!t) throw new RangeError(`Unknown item template "${id}"`);
  return t;
}

(function validateTemplates() {
  const seen = new Set();
  for (const t of ITEM_TEMPLATES) {
    if (seen.has(t.id)) throw new Error(`Duplicate item template "${t.id}"`);
    seen.add(t.id);
    if (!ITEM_TYPES.includes(t.type)) throw new Error(`Template "${t.id}" has unknown type "${t.type}"`);
    if (t.slot && !EQUIP_SLOTS.includes(t.slot)) throw new Error(`Template "${t.id}" has unknown slot "${t.slot}"`);
    if (!t.baseNames?.length) throw new Error(`Template "${t.id}" has no base names`);
  }
})();

const round = (v, dp = 2) => {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
};

const pick = (rng, arr) => arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];

const rollRange = (rng, [min, max]) => min + rng() * (max - min);

/** Weighted pick over an object of key -> weight. */
export function weightedPick(rng, weights) {
  let total = 0;
  for (const w of Object.values(weights)) total += w;
  if (total <= 0) throw new RangeError('weightedPick: total weight must be > 0');
  let r = rng() * total;
  for (const [key, w] of Object.entries(weights)) {
    r -= w;
    if (r <= 0) return key;
  }
  return Object.keys(weights)[Object.keys(weights).length - 1];
}

/**
 * Rarity weights shift toward the top end with level, drop tier and loot luck.
 * @param {number} level  character/area level
 * @param {number} luck   derived.lootLuck (0 = none)
 * @param {number} tier   0 = trash pile, 1 = normal, 2 = boss / stash
 */
export function rarityWeights(level = 1, luck = 0, tier = 1) {
  const push = level * 0.05 + luck * 4 + tier * 0.55;
  return {
    common: Math.max(4, RARITY_WEIGHTS.common - push * 9),
    uncommon: RARITY_WEIGHTS.uncommon + push * 1.6,
    rare: RARITY_WEIGHTS.rare + push * 3.4,
    epic: RARITY_WEIGHTS.epic + push * 2.6,
    legendary: RARITY_WEIGHTS.legendary + push * 1.4,
  };
}

/** Level scaling applied to rolled stats and value. */
const levelScale = (level) => 1 + Math.max(0, level - 1) * 0.075;

function rollAffixes(rng, pool, count, rarityMul, level) {
  if (count <= 0 || !pool) return [];
  const candidates = AFFIXES.filter((a) => a.pools.includes(pool));
  if (!candidates.length) return [];
  const chosen = [];
  const used = new Set();
  for (let i = 0; i < count && used.size < candidates.length; i++) {
    // Draw from what is left rather than re-rolling until we miss `used`: an rng
    // that repeats a value (a constant stub, or just a bad streak) never escapes
    // rejection sampling.
    const a = pick(rng, candidates.filter((c) => !used.has(c.id)));
    used.add(a.id);
    const raw = rollRange(rng, a.range) * rarityMul * (1 + (level - 1) * 0.03);
    const dp = a.stat === 'critChance' || a.stat === 'lootLuck' ? 3 : 2;
    const value = a.stat === 'maxRam' ? Math.max(1, Math.round(raw)) : round(raw, dp);
    chosen.push({ id: a.id, label: a.label, stat: a.stat, op: a.op, value });
  }
  return chosen;
}

function buildName(rng, template, rarity, affixes) {
  const base = pick(rng, template.baseNames);
  if (template.type === 'junk' || template.type === 'quest' || template.type === 'quickhack') return base;
  const corp = pick(rng, CORPS);
  const order = RARITIES[rarity].order;
  if (order >= 2) return `${corp} ${base} "${pick(rng, EPITHETS)}"`;
  if (order === 1 && affixes.length) return `${affixes[0].label} ${base}`;
  return `${corp} ${base}`;
}

/**
 * Build one item instance.
 * @param {() => number} rng seeded RNG
 * @param {object} opts { templateId, rarity, level, uid, qty }
 */
export function makeItem(rng, { templateId, rarity = 'common', level = 1, uid, qty = 1 }) {
  const t = getTemplate(templateId);
  if (!RARITIES[rarity]) throw new RangeError(`Unknown rarity "${rarity}"`);
  if (!uid) throw new TypeError('makeItem: uid is required');
  const r = RARITIES[rarity];
  const lvl = Math.max(1, Math.round(level));
  const scale = levelScale(lvl) * r.statMul;

  const stats = {};
  for (const [key, range] of Object.entries(t.statRanges ?? {})) {
    const raw = rollRange(rng, range);
    // Accuracy/handling are 0-1 quality factors — scale them gently and clamp.
    const isFactor = key === 'accuracy' || key === 'handling';
    stats[key] = isFactor
      ? round(Math.min(0.99, raw * (1 + (r.statMul - 1) * 0.5)), 3)
      : round(raw * scale, 1);
  }

  const affixes = rollAffixes(rng, t.affixPool, r.affixes, r.statMul, lvl);
  const mods = affixes.map((a) => ({ stat: a.stat, op: a.op, value: a.value }));
  const name = buildName(rng, t, rarity, affixes);
  const maxStack = t.maxStack ?? 1;

  return {
    uid,
    templateId: t.id,
    type: t.type,
    slot: t.slot ?? null,
    name,
    rarity,
    level: lvl,
    stats,
    affixes,
    mods,
    use: t.use ?? null,
    hack: t.hack ?? null,
    weight: round(t.weight, 2),
    value: Math.max(1, Math.round(t.value * r.valueMul * levelScale(lvl))),
    qty: Math.max(1, Math.round(qty)),
    maxStack,
    desc: t.desc,
  };
}

/** Wrap a cyberware definition as an inventory item (they are carried, then installed). */
export function makeCyberwareItem(cyberwareId, uid) {
  const ware = getCyberware(cyberwareId);
  if (!uid) throw new TypeError('makeCyberwareItem: uid is required');
  const rarity = ware.tier >= 3 ? 'epic' : ware.tier === 2 ? 'rare' : 'uncommon';
  return {
    uid,
    templateId: `cw:${ware.id}`,
    cyberwareId: ware.id,
    type: 'cyberware',
    slot: null,
    cyberSlot: ware.slot,
    name: `${ware.corp} ${ware.name}`,
    rarity,
    level: ware.requires.level ?? 1,
    stats: { capacity: ware.capacity, tier: ware.tier },
    affixes: [],
    mods: [],
    use: null,
    hack: null,
    weight: ware.weight,
    value: ware.value,
    qty: 1,
    maxStack: 1,
    desc: ware.desc,
  };
}

/** Type weights used when a drop does not name a type. */
export const DEFAULT_TYPE_WEIGHTS = Object.freeze({
  weapon: 20, clothing: 18, consumable: 22, junk: 26, quickhack: 6, cyberware: 8,
});

/**
 * Seeded loot roller. Deterministic: same seed in, same items out — including
 * the generated uids, which are `<prefix><n>` from an internal counter.
 */
export class LootGenerator {
  /**
   * @param {number} seed
   * @param {{uidPrefix?:string, nextUid?:() => string}} [opts]
   */
  constructor(seed = 1337, { uidPrefix = 'it', nextUid = null } = {}) {
    if (!Number.isFinite(seed)) throw new TypeError(`LootGenerator: bad seed ${seed}`);
    this.seed = seed >>> 0;
    this.rng = makeRng(this.seed);
    this.uidPrefix = uidPrefix;
    this._uidSeq = 0;
    this._nextUid = nextUid;
  }

  /** Reset the stream — a fresh generator from the same seed repeats exactly. */
  reset() {
    this.rng = makeRng(this.seed);
    this._uidSeq = 0;
    return this;
  }

  uid() {
    if (this._nextUid) return this._nextUid();
    this._uidSeq += 1;
    return `${this.uidPrefix}${this.seed.toString(36)}_${this._uidSeq}`;
  }

  /** Templates of a type that are appropriate for `level`. */
  candidates(type, level) {
    const list = ITEM_TEMPLATES.filter(
      (t) => t.type === type && (t.minLevel ?? 1) <= level,
    );
    if (!list.length) throw new RangeError(`No templates of type "${type}" available at level ${level}`);
    return list;
  }

  /**
   * @param {object} opts { level, luck, tier, type, templateId, rarity }
   * @returns {object} item instance
   */
  rollItem({ level = 1, luck = 0, tier = 1, type = null, templateId = null, rarity = null } = {}) {
    const lvl = Math.max(1, Math.round(level));
    let chosenTemplate = templateId;
    if (!chosenTemplate) {
      const chosenType = type ?? weightedPick(this.rng, DEFAULT_TYPE_WEIGHTS);
      if (chosenType === 'cyberware') {
        const pool = CYBERWARE.filter((c) => (c.requires.level ?? 1) <= lvl + 2);
        const ware = pick(this.rng, pool.length ? pool : CYBERWARE);
        return makeCyberwareItem(ware.id, this.uid());
      }
      chosenTemplate = pick(this.rng, this.candidates(chosenType, lvl)).id;
    }
    const t = getTemplate(chosenTemplate);
    // Junk, quest items and quickhacks do not roll rarity — they are what they are.
    const fixed = t.type === 'junk' || t.type === 'quest' || t.type === 'quickhack';
    const chosenRarity = rarity ?? (fixed ? 'common' : weightedPick(this.rng, rarityWeights(lvl, luck, tier)));
    const qty = t.type === 'junk'
      ? 1 + Math.floor(this.rng() * 4)
      : t.type === 'consumable' ? 1 + Math.floor(this.rng() * 2) : 1;
    return makeItem(this.rng, { templateId: t.id, rarity: chosenRarity, level: lvl, uid: this.uid(), qty });
  }

  /**
   * A full drop: 0..n items plus eddies.
   * @returns {{items:object[], money:number}}
   */
  rollDrop({ level = 1, luck = 0, tier = 1, count = null, moneyBase = 40 } = {}) {
    const n = count ?? (1 + Math.floor(this.rng() * (2 + tier)));
    const items = [];
    for (let i = 0; i < n; i++) items.push(this.rollItem({ level, luck, tier }));
    const money = Math.round(moneyBase * (0.5 + this.rng()) * (1 + level * 0.22) * (1 + tier * 0.4));
    return { items, money };
  }
}

/** Sort helper the HUD can reuse: rarity desc, then value desc, then name. */
export function compareItems(a, b) {
  const ro = RARITIES[b.rarity].order - RARITIES[a.rarity].order;
  if (ro) return ro;
  if (b.value !== a.value) return b.value - a.value;
  return a.name.localeCompare(b.name);
}
