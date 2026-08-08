/**
 * Perk trees. Five trees, one per attribute, three tiers deep.
 *
 * Every perk pushes real modifiers into the StatBlock's ModifierSet, so buying
 * one measurably changes derived stats. Prerequisites are enforced: attribute
 * minimums (sometimes cross-tree), character level, and ranks in earlier perks.
 *
 * Pure logic — no DOM, no engine imports.
 */

import { ATTRIBUTES, ATTRIBUTE_META } from './Stats.js';

/**
 * @typedef {object} Perk
 * @property {string} id
 * @property {string} name
 * @property {string} tree      one of ATTRIBUTES
 * @property {1|2|3} tier
 * @property {number} maxRank
 * @property {number} cost      perk points per rank
 * @property {string} desc      "{n}" is substituted with the per-rank value
 * @property {object} requires  { attribute?: {}, level?: number, perks?: {id: rank} }
 * @property {(rank:number) => Array} mods
 * @property {string[]} [abilities]
 */

/** @type {Perk[]} */
export const PERKS = Object.freeze([
  // ---------------------------------------------------------------- BODY ----
  {
    id: 'bulk', name: 'Bulk', tree: 'body', tier: 1, maxRank: 3, cost: 1,
    desc: 'Thicker meat. +{n} max health.',
    requires: { attribute: { body: 4 } },
    mods: (r) => [{ stat: 'maxHealth', op: 'add', value: 25 * r }],
  },
  {
    id: 'pack_mule', name: 'Pack Mule', tree: 'body', tier: 1, maxRank: 2, cost: 1,
    desc: 'You have never left a room without taking something. +{n} carry capacity.',
    requires: { attribute: { body: 5 } },
    mods: (r) => [{ stat: 'carryCapacity', op: 'add', value: 22 * r }],
  },
  {
    id: 'iron_lung', name: 'Iron Lung', tree: 'body', tier: 2, maxRank: 3, cost: 1,
    desc: 'Rebuilt alveoli. +{n} stamina and faster recovery.',
    requires: { attribute: { body: 7 }, perks: { bulk: 2 } },
    mods: (r) => [
      { stat: 'maxStamina', op: 'add', value: 18 * r },
      { stat: 'staminaRegen', op: 'add', value: 1.2 * r },
    ],
  },
  {
    id: 'adrenaline_rush', name: 'Adrenaline Rush', tree: 'body', tier: 2, maxRank: 2, cost: 1,
    desc: 'Pain is a suggestion. +{n} health regen.',
    requires: { attribute: { body: 8 }, level: 6 },
    mods: (r) => [{ stat: 'healthRegen', op: 'add', value: 0.9 * r }],
  },
  {
    id: 'juggernaut', name: 'Juggernaut', tree: 'body', tier: 3, maxRank: 1, cost: 2,
    desc: '+15% max health, +12 armour. Doors are a formality.',
    requires: { attribute: { body: 12 }, level: 12, perks: { iron_lung: 2 } },
    mods: () => [
      { stat: 'maxHealth', op: 'mul', value: 0.15 },
      { stat: 'armor', op: 'add', value: 12 },
    ],
    abilities: ['breach_doors'],
  },

  // ------------------------------------------------------------ REFLEXES ----
  {
    id: 'quickdraw', name: 'Quickdraw', tree: 'reflexes', tier: 1, maxRank: 3, cost: 1,
    desc: 'Hands ahead of thought. +{n}% ranged damage.',
    requires: { attribute: { reflexes: 4 } },
    mods: (r) => [{ stat: 'rangedDamage', op: 'add', value: 0.06 * r }],
  },
  {
    id: 'slippery', name: 'Slippery', tree: 'reflexes', tier: 1, maxRank: 2, cost: 1,
    desc: 'Rain never quite lands on you. +{n} stamina, +{n} stealth.',
    requires: { attribute: { reflexes: 5 } },
    mods: (r) => [
      { stat: 'maxStamina', op: 'add', value: 12 * r },
      { stat: 'stealth', op: 'add', value: 4 * r },
    ],
  },
  {
    id: 'cat_burglar', name: 'Cat Burglar', tree: 'reflexes', tier: 2, maxRank: 1, cost: 1,
    desc: 'Windows are doors if you are patient. +10 stealth.',
    requires: { attribute: { reflexes: 7, cool: 6 }, perks: { slippery: 1 } },
    mods: () => [{ stat: 'stealth', op: 'add', value: 10 }],
    abilities: ['silent_landing'],
  },
  {
    id: 'edge_of_death', name: 'Edge of Death', tree: 'reflexes', tier: 2, maxRank: 3, cost: 1,
    desc: 'You read the flinch before it happens. +{n}% crit chance.',
    requires: { attribute: { reflexes: 8 }, perks: { quickdraw: 2 } },
    mods: (r) => [{ stat: 'critChance', op: 'add', value: 0.03 * r }],
  },
  {
    id: 'bullet_time', name: 'Kerenzikov Sync', tree: 'reflexes', tier: 3, maxRank: 1, cost: 2,
    desc: 'The world thickens on demand. +25% crit damage, unlocks reflex dilation.',
    requires: { attribute: { reflexes: 14 }, level: 16, perks: { edge_of_death: 2 } },
    mods: () => [{ stat: 'critDamage', op: 'add', value: 0.25 }],
    abilities: ['reflex_dilation'],
  },

  // -------------------------------------------------------- INTELLIGENCE ----
  {
    id: 'ram_reserves', name: 'RAM Reserves', tree: 'intelligence', tier: 1, maxRank: 3, cost: 1,
    desc: 'Scavenged memory sticks, taped in. +{n} RAM.',
    requires: { attribute: { intelligence: 4 } },
    mods: (r) => [{ stat: 'maxRam', op: 'add', value: r }],
  },
  {
    id: 'buffer_optimizer', name: 'Buffer Optimiser', tree: 'intelligence', tier: 1, maxRank: 2, cost: 1,
    desc: 'Longer breach buffer. +{n} slot.',
    requires: { attribute: { intelligence: 5 } },
    mods: (r) => [{ stat: 'breachBuffer', op: 'add', value: r }],
  },
  {
    id: 'signal_boost', name: 'Signal Boost', tree: 'intelligence', tier: 2, maxRank: 2, cost: 1,
    desc: 'Reach past the rain. +{n}m hack range, longer uploads stick.',
    requires: { attribute: { intelligence: 7 } },
    mods: (r) => [
      { stat: 'hackRange', op: 'add', value: 6 * r },
      { stat: 'hackDuration', op: 'add', value: 0.15 * r },
    ],
  },
  {
    id: 'daemon_hunter', name: 'Daemon Hunter', tree: 'intelligence', tier: 2, maxRank: 2, cost: 1,
    desc: 'You see the shape of a sequence before you walk it. +{n}s breach timer, +hack strength.',
    requires: { attribute: { intelligence: 8 }, perks: { buffer_optimizer: 1 } },
    mods: (r) => [
      { stat: 'breachTime', op: 'add', value: 4 * r },
      { stat: 'hackStrength', op: 'add', value: 6 * r },
    ],
  },
  {
    id: 'overclock', name: 'Overclock', tree: 'intelligence', tier: 3, maxRank: 1, cost: 2,
    desc: '+3 RAM, +50% RAM regen. Your nose bleeds. Worth it.',
    requires: { attribute: { intelligence: 15 }, level: 18, perks: { ram_reserves: 3, daemon_hunter: 1 } },
    mods: () => [
      { stat: 'maxRam', op: 'add', value: 3 },
      { stat: 'ramRegen', op: 'mul', value: 0.5 },
    ],
    abilities: ['overclock'],
  },

  // ----------------------------------------------------------- TECHNICAL ----
  {
    id: 'field_tech', name: 'Field Tech', tree: 'technical', tier: 1, maxRank: 3, cost: 1,
    desc: 'Plate scavenged off a delivery drone. +{n} armour.',
    requires: { attribute: { technical: 4 } },
    mods: (r) => [{ stat: 'armor', op: 'add', value: 6 * r }],
  },
  {
    id: 'scavenger', name: 'Scavenger', tree: 'technical', tier: 1, maxRank: 2, cost: 1,
    desc: 'You know which corpses are worth the search. +{n} loot luck.',
    requires: { attribute: { technical: 5 } },
    mods: (r) => [{ stat: 'lootLuck', op: 'add', value: 0.12 * r }],
  },
  {
    id: 'mechanic', name: 'Mechanic', tree: 'technical', tier: 2, maxRank: 2, cost: 1,
    desc: 'You can price a part by the sound it makes. +craft quality, +{n}% discount.',
    requires: { attribute: { technical: 7 } },
    mods: (r) => [
      { stat: 'craftQuality', op: 'add', value: 8 * r },
      { stat: 'vendorDiscount', op: 'add', value: 0.03 * r },
    ],
  },
  {
    id: 'chip_surgeon', name: 'Chip Surgeon', tree: 'technical', tier: 2, maxRank: 2, cost: 1,
    desc: 'You install your own chrome in a bathroom mirror. +{n} cyber capacity.',
    requires: { attribute: { technical: 8 }, perks: { field_tech: 2 } },
    mods: (r) => [{ stat: 'cyberCapacity', op: 'add', value: 3 * r }],
  },
  {
    id: 'ghost_wiring', name: 'Ghost Wiring', tree: 'technical', tier: 3, maxRank: 1, cost: 2,
    desc: 'Parallel bus down the spine. +6 cyber capacity, +2 RAM.',
    requires: { attribute: { technical: 14, intelligence: 8 }, level: 15, perks: { chip_surgeon: 2 } },
    mods: () => [
      { stat: 'cyberCapacity', op: 'add', value: 6 },
      { stat: 'maxRam', op: 'add', value: 2 },
    ],
    abilities: ['self_install'],
  },

  // ---------------------------------------------------------------- COOL ----
  {
    id: 'cold_blood', name: 'Cold Blood', tree: 'cool', tier: 1, maxRank: 3, cost: 1,
    desc: 'Your pulse does not change when theirs stops. +{n}% crit damage.',
    requires: { attribute: { cool: 4 } },
    mods: (r) => [{ stat: 'critDamage', op: 'add', value: 0.1 * r }],
  },
  {
    id: 'haggler', name: 'Haggler', tree: 'cool', tier: 1, maxRank: 2, cost: 1,
    desc: 'You let the silence do the negotiating. +{n}% off, +{n}% resale.',
    requires: { attribute: { cool: 5 } },
    mods: (r) => [
      { stat: 'vendorDiscount', op: 'add', value: 0.05 * r },
      { stat: 'sellBonus', op: 'add', value: 0.05 * r },
    ],
  },
  {
    id: 'ghost', name: 'Ghost', tree: 'cool', tier: 2, maxRank: 3, cost: 1,
    desc: 'Cameras log a smear. +{n} stealth.',
    requires: { attribute: { cool: 8 } },
    mods: (r) => [{ stat: 'stealth', op: 'add', value: 8 * r }],
  },
  {
    id: 'street_face', name: 'Street Face', tree: 'cool', tier: 2, maxRank: 2, cost: 1,
    desc: 'Fixers return your calls. +{n}% resale, +{n}% XP.',
    requires: { attribute: { cool: 7 }, perks: { haggler: 1 } },
    mods: (r) => [
      { stat: 'sellBonus', op: 'add', value: 0.06 * r },
      { stat: 'xpRate', op: 'add', value: 0.04 * r },
    ],
  },
  {
    id: 'legend', name: 'Local Legend', tree: 'cool', tier: 3, maxRank: 1, cost: 2,
    desc: 'They name a drink after you in three bars. +15% XP, +5% crit, +loot luck.',
    requires: { attribute: { cool: 15 }, level: 20, perks: { street_face: 2, ghost: 2 } },
    mods: () => [
      { stat: 'xpRate', op: 'mul', value: 0.15 },
      { stat: 'critChance', op: 'add', value: 0.05 },
      { stat: 'lootLuck', op: 'add', value: 0.25 },
    ],
    abilities: ['fixer_network'],
  },
]);

export const PERK_BY_ID = Object.freeze(
  Object.fromEntries(PERKS.map((p) => [p.id, p])),
);

/** Perks grouped by tree, then sorted by tier — the shape a HUD wants. */
export const PERK_TREES = Object.freeze(Object.fromEntries(
  ATTRIBUTES.map((tree) => [tree, {
    tree,
    label: ATTRIBUTE_META[tree].label,
    perks: PERKS.filter((p) => p.tree === tree).sort((a, b) => a.tier - b.tier),
  }]),
));

export function getPerk(id) {
  const perk = PERK_BY_ID[id];
  if (!perk) throw new RangeError(`Unknown perk id "${id}"`);
  return perk;
}

/** Human-readable requirement lines, for tooltips. */
export function describePerkRequires(perk) {
  const out = [];
  for (const [attr, min] of Object.entries(perk.requires.attribute ?? {})) {
    out.push(`${ATTRIBUTE_META[attr].label.toUpperCase()} ${min}`);
  }
  if (perk.requires.level) out.push(`LEVEL ${perk.requires.level}`);
  for (const [id, rank] of Object.entries(perk.requires.perks ?? {})) {
    out.push(`${getPerk(id).name} ${rank}`);
  }
  return out;
}

/** Validate the whole table once at module load — a typo here is a hard bug. */
(function validateTable() {
  const seen = new Set();
  for (const p of PERKS) {
    if (seen.has(p.id)) throw new Error(`Duplicate perk id "${p.id}"`);
    seen.add(p.id);
    if (!ATTRIBUTES.includes(p.tree)) throw new Error(`Perk "${p.id}" has unknown tree "${p.tree}"`);
    for (const attr of Object.keys(p.requires.attribute ?? {})) {
      if (!ATTRIBUTES.includes(attr)) throw new Error(`Perk "${p.id}" requires unknown attribute "${attr}"`);
    }
    for (const [dep, rank] of Object.entries(p.requires.perks ?? {})) {
      const parent = PERKS.find((x) => x.id === dep);
      if (!parent) throw new Error(`Perk "${p.id}" requires unknown perk "${dep}"`);
      if (rank > parent.maxRank) throw new Error(`Perk "${p.id}" requires rank ${rank} of "${dep}" (max ${parent.maxRank})`);
    }
  }
})();

/**
 * Owned perk ranks + prerequisite enforcement.
 *
 * `canBuy` returns a structured reason rather than throwing — a locked perk is
 * a game rule, not a bug. Unknown ids DO throw.
 */
export class PerkTree {
  constructor(ranks = {}) {
    /** @type {Map<string, number>} */
    this.ranks = new Map();
    for (const [id, rank] of Object.entries(ranks)) {
      const perk = getPerk(id);
      if (!Number.isInteger(rank) || rank < 1 || rank > perk.maxRank) {
        throw new RangeError(`PerkTree: bad rank ${rank} for "${id}"`);
      }
      this.ranks.set(id, rank);
    }
  }

  rankOf(id) { getPerk(id); return this.ranks.get(id) ?? 0; }
  has(id, minRank = 1) { return this.rankOf(id) >= minRank; }
  owned() { return Object.fromEntries(this.ranks); }

  /**
   * @param {string} id
   * @param {{attributes:object, level:number, perkPoints:number}} stats
   * @returns {{ok:boolean, reason?:string, missing?:string[], cost?:number}}
   */
  canBuy(id, stats) {
    const perk = getPerk(id);
    const rank = this.rankOf(id);
    if (rank >= perk.maxRank) return { ok: false, reason: 'max-rank', missing: [] };

    const missing = [];
    for (const [attr, min] of Object.entries(perk.requires.attribute ?? {})) {
      if ((stats.attributes?.[attr] ?? 0) < min) {
        missing.push(`${ATTRIBUTE_META[attr].label.toUpperCase()} ${min}`);
      }
    }
    if (perk.requires.level && (stats.level ?? 1) < perk.requires.level) {
      missing.push(`LEVEL ${perk.requires.level}`);
    }
    for (const [dep, needRank] of Object.entries(perk.requires.perks ?? {})) {
      if (this.rankOf(dep) < needRank) missing.push(`${getPerk(dep).name} ${needRank}`);
    }
    if (missing.length) return { ok: false, reason: 'requirements', missing };
    if ((stats.perkPoints ?? 0) < perk.cost) {
      return { ok: false, reason: 'no-points', missing: [], cost: perk.cost };
    }
    return { ok: true, cost: perk.cost };
  }

  /**
   * Buy one rank. Mutates `stats.perkPoints` on success.
   * @returns {{ok:boolean, reason?:string, missing?:string[], rank?:number, perk?:object}}
   */
  buy(id, stats) {
    const check = this.canBuy(id, stats);
    if (!check.ok) return check;
    const perk = getPerk(id);
    const rank = this.rankOf(id) + 1;
    this.ranks.set(id, rank);
    stats.perkPoints -= perk.cost;
    return { ok: true, rank, perk };
  }

  /** Refund every rank of every perk and hand the points back. */
  respec(stats) {
    let refund = 0;
    for (const [id, rank] of this.ranks) refund += getPerk(id).cost * rank;
    this.ranks.clear();
    stats.perkPoints += refund;
    return refund;
  }

  /** Push every owned perk's modifiers into a ModifierSet, keyed `perk:<id>`. */
  applyTo(modifierSet) {
    for (const source of modifierSet.sources()) {
      if (source.startsWith('perk:')) modifierSet.remove(source);
    }
    for (const [id, rank] of this.ranks) {
      modifierSet.set(`perk:${id}`, getPerk(id).mods(rank));
    }
    return modifierSet;
  }

  /** Ability tags granted by owned perks (e.g. 'reflex_dilation'). */
  abilities() {
    const out = new Set();
    for (const id of this.ranks.keys()) {
      for (const a of getPerk(id).abilities ?? []) out.add(a);
    }
    return [...out];
  }

  serialize() { return this.owned(); }
  static deserialize(data) { return new PerkTree(data ?? {}); }
}
