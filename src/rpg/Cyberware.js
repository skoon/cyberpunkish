/**
 * Cyberware: installable augments across five body systems.
 *
 * Two independent limits force real trade-offs:
 *   1. Slot count per system (you only have two eyes).
 *   2. A global capacity budget (`derived.cyberCapacity`) — how much chrome your
 *      nervous system and your immune response will tolerate.
 * A tier-3 ocular eats most of an early-game budget; you cannot wear everything.
 *
 * Cyberware may NOT modify `cyberCapacity` — that would be a feedback loop and
 * the table validator throws if a piece tries.
 *
 * Pure logic — no DOM, no engine imports.
 */

import { ATTRIBUTES, ATTRIBUTE_META } from './Stats.js';

export const CYBERWARE_SLOTS = Object.freeze({
  ocular: { key: 'ocular', label: 'Ocular', capacity: 2, blurb: 'Eyes, optics, overlays.' },
  nervous: { key: 'nervous', label: 'Nervous System', capacity: 2, blurb: 'Spine, cortex, reflex arcs.' },
  arms: { key: 'arms', label: 'Arms', capacity: 1, blurb: 'One pair. Choose carefully.' },
  skeleton: { key: 'skeleton', label: 'Skeleton', capacity: 3, blurb: 'Frame, plating, joints.' },
  circulatory: { key: 'circulatory', label: 'Circulatory', capacity: 3, blurb: 'Blood, pumps, filters.' },
});

export const CYBERWARE_SLOT_KEYS = Object.freeze(Object.keys(CYBERWARE_SLOTS));

/**
 * @typedef {object} Cyberware
 * @property {string} id
 * @property {string} name
 * @property {string} corp
 * @property {string} slot
 * @property {1|2|3} tier
 * @property {number} capacity  cyber-capacity consumed
 * @property {number} value     base eddie price
 * @property {number} weight
 * @property {object} requires  { attribute?: {}, level?: number, streetCred?: number }
 * @property {Array} mods
 * @property {string[]} [abilities]
 * @property {string} desc
 */

/** @type {Cyberware[]} */
export const CYBERWARE = Object.freeze([
  // -------------------------------------------------------------- OCULAR ----
  {
    id: 'cw_kiroshi_mk1', name: 'Kiroshi Mk.1 Optics', corp: 'Kiroshi', slot: 'ocular',
    tier: 1, capacity: 2, value: 1400, weight: 0.4,
    requires: {},
    mods: [{ stat: 'hackRange', op: 'add', value: 4 }, { stat: 'critChance', op: 'add', value: 0.01 }],
    abilities: ['scanner'],
    desc: 'Basic overlay optics. Tags hostiles, reads barcodes, tells you the noodles are 40% soy.',
  },
  {
    id: 'cw_kiroshi_mk3', name: 'Kiroshi Mk.3 "Threadcount"', corp: 'Kiroshi', slot: 'ocular',
    tier: 3, capacity: 6, value: 12800, weight: 0.5,
    requires: { attribute: { intelligence: 9 }, level: 10 },
    mods: [
      { stat: 'hackRange', op: 'add', value: 12 },
      { stat: 'hackStrength', op: 'add', value: 8 },
      { stat: 'critChance', op: 'add', value: 0.04 },
    ],
    abilities: ['scanner', 'threat_analysis'],
    desc: 'Sees the RAM in a man before it sees the man. Runs hot behind the eyes.',
  },
  {
    id: 'cw_nightvision', name: 'Owl-Eye Photoamp', corp: 'Rostović', slot: 'ocular',
    tier: 2, capacity: 3, value: 4200, weight: 0.3,
    requires: { attribute: { cool: 6 } },
    mods: [{ stat: 'stealth', op: 'add', value: 9 }, { stat: 'critChance', op: 'add', value: 0.02 }],
    abilities: ['lowlight'],
    desc: 'Turns a dark alley into a grey one. Colour is a luxury anyway.',
  },

  // ------------------------------------------------------------- NERVOUS ----
  {
    id: 'cw_kerenzikov', name: 'Kerenzikov Booster', corp: 'Dynalar', slot: 'nervous',
    tier: 2, capacity: 5, value: 8600, weight: 0.6,
    requires: { attribute: { reflexes: 9 }, level: 8 },
    mods: [
      { stat: 'critChance', op: 'add', value: 0.05 },
      { stat: 'staminaRegen', op: 'add', value: 2.5 },
      { stat: 'maxHealth', op: 'add', value: -15 },
    ],
    abilities: ['reflex_dilation'],
    desc: 'Time thins out when you flinch. Costs you fifteen points of meat to run.',
  },
  {
    id: 'cw_cortex_dampener', name: 'Kang Tao Cortex Dampener', corp: 'Kang Tao', slot: 'nervous',
    tier: 1, capacity: 2, value: 2100, weight: 0.2,
    requires: {},
    mods: [{ stat: 'stealth', op: 'add', value: 6 }, { stat: 'critDamage', op: 'add', value: 0.08 }],
    desc: 'Flattens the spike when the adrenaline hits. You stop shaking. You stop a lot of things.',
  },
  {
    id: 'cw_netdriver', name: 'Netdriver Mk.4', corp: 'Zetatech', slot: 'nervous',
    tier: 3, capacity: 7, value: 16400, weight: 0.7,
    requires: { attribute: { intelligence: 12, technical: 6 }, level: 14, streetCred: 4 },
    mods: [
      { stat: 'maxRam', op: 'add', value: 4 },
      { stat: 'ramRegen', op: 'add', value: 0.4 },
      { stat: 'breachBuffer', op: 'add', value: 1 },
      { stat: 'hackStrength', op: 'add', value: 14 },
    ],
    abilities: ['remote_breach'],
    desc: 'A second spine made of copper and bad ideas. You will dream in hex.',
  },

  // ---------------------------------------------------------------- ARMS ----
  {
    id: 'cw_gorilla_arms', name: 'Gorilla Arms', corp: 'Arasaka', slot: 'arms',
    tier: 2, capacity: 5, value: 9400, weight: 4.5,
    requires: { attribute: { body: 10 }, level: 8 },
    mods: [
      { stat: 'meleeDamage', op: 'mul', value: 0.45 },
      { stat: 'carryCapacity', op: 'add', value: 25 },
      { stat: 'stealth', op: 'add', value: -8 },
    ],
    abilities: ['pry_doors'],
    desc: 'Hydraulic forearms. You will never open a door gently again.',
  },
  {
    id: 'cw_mantis_blades', name: 'Mantis Blades', corp: 'Arasaka', slot: 'arms',
    tier: 3, capacity: 6, value: 15200, weight: 3.2,
    requires: { attribute: { reflexes: 11 }, level: 12, streetCred: 3 },
    mods: [
      { stat: 'meleeDamage', op: 'mul', value: 0.7 },
      { stat: 'critChance', op: 'add', value: 0.06 },
      { stat: 'maxHealth', op: 'add', value: -10 },
    ],
    abilities: ['leap_strike'],
    desc: 'Monofilament in the forearm. Quiet on the way out. Never on the way in.',
  },
  {
    id: 'cw_monowire', name: 'Monowire "Silktether"', corp: 'Tsunami', slot: 'arms',
    tier: 3, capacity: 6, value: 14800, weight: 1.1,
    requires: { attribute: { technical: 9, intelligence: 8 }, level: 12 },
    mods: [
      { stat: 'meleeDamage', op: 'mul', value: 0.3 },
      { stat: 'hackStrength', op: 'add', value: 10 },
      { stat: 'maxRam', op: 'add', value: 2 },
    ],
    abilities: ['wire_upload'],
    desc: 'A whip one molecule thick that also happens to be a data cable.',
  },

  // ------------------------------------------------------------ SKELETON ----
  {
    id: 'cw_subdermal', name: 'Subdermal Armour', corp: 'Militech', slot: 'skeleton',
    tier: 1, capacity: 3, value: 3200, weight: 2.4,
    requires: { attribute: { body: 6 } },
    mods: [{ stat: 'armor', op: 'add', value: 18 }, { stat: 'stealth', op: 'add', value: -3 }],
    desc: 'Woven plate under the skin. Reads as a bad rash on a cheap scanner.',
  },
  {
    id: 'cw_titanium_bones', name: 'Titanium Bones', corp: 'Militech', slot: 'skeleton',
    tier: 2, capacity: 4, value: 7600, weight: 6.0,
    requires: { attribute: { body: 9 }, level: 6 },
    mods: [
      { stat: 'maxHealth', op: 'add', value: 45 },
      { stat: 'carryCapacity', op: 'add', value: 35 },
      { stat: 'staminaRegen', op: 'add', value: -1.5 },
    ],
    desc: 'Heavier than you were. Harder than you were. Slower to catch your breath.',
  },
  {
    id: 'cw_reinforced_tendons', name: 'Reinforced Tendons', corp: 'Dynalar', slot: 'skeleton',
    tier: 2, capacity: 3, value: 5400, weight: 1.2,
    requires: { attribute: { reflexes: 8 } },
    mods: [{ stat: 'maxStamina', op: 'add', value: 30 }, { stat: 'staminaRegen', op: 'add', value: 2 }],
    abilities: ['double_jump'],
    desc: 'Sprung ankles. Rooftops become a shortcut instead of a hazard.',
  },
  {
    id: 'cw_dense_marrow', name: 'Dense Marrow', corp: 'Biotechnica', slot: 'skeleton',
    tier: 3, capacity: 5, value: 11200, weight: 3.8,
    requires: { attribute: { body: 13 }, level: 14 },
    mods: [
      { stat: 'maxHealth', op: 'mul', value: 0.18 },
      { stat: 'meleeDamage', op: 'add', value: 0.35 },
      { stat: 'maxStamina', op: 'add', value: -20 },
    ],
    desc: 'Your bones make their own blood now. It is a lot of blood.',
  },

  // --------------------------------------------------------- CIRCULATORY ----
  {
    id: 'cw_blood_pump', name: 'Second Heart', corp: 'Biotechnica', slot: 'circulatory',
    tier: 3, capacity: 6, value: 18000, weight: 1.4,
    requires: { attribute: { body: 11, technical: 7 }, level: 15, streetCred: 5 },
    mods: [
      { stat: 'maxHealth', op: 'add', value: 60 },
      { stat: 'healthRegen', op: 'add', value: 2.4 },
    ],
    abilities: ['revive'],
    desc: 'Beats once for every three of yours. Restarts you exactly once per day.',
  },
  {
    id: 'cw_bioconductor', name: 'Bioconductor', corp: 'Zetatech', slot: 'circulatory',
    tier: 2, capacity: 3, value: 5800, weight: 0.6,
    requires: { attribute: { technical: 6 } },
    mods: [
      { stat: 'ramRegen', op: 'add', value: 0.5 },
      { stat: 'healthRegen', op: 'add', value: 0.8 },
    ],
    desc: 'Regulates the current so your chrome stops browning out mid-fight.',
  },
  {
    id: 'cw_detox', name: 'Detoxifier', corp: 'Biotechnica', slot: 'circulatory',
    tier: 1, capacity: 2, value: 1900, weight: 0.4,
    requires: {},
    mods: [{ stat: 'healthRegen', op: 'add', value: 1.1 }, { stat: 'maxStamina', op: 'add', value: 14 }],
    desc: 'Scrubs the cheap stimulants out before they take your kidneys with them.',
  },
  {
    id: 'cw_synaptic_accel', name: 'Synaptic Accelerator', corp: 'Dynalar', slot: 'circulatory',
    tier: 3, capacity: 5, value: 13400, weight: 0.5,
    requires: { attribute: { reflexes: 12, cool: 8 }, level: 13 },
    mods: [
      { stat: 'critChance', op: 'add', value: 0.07 },
      { stat: 'critDamage', op: 'add', value: 0.15 },
      { stat: 'healthRegen', op: 'add', value: -0.6 },
    ],
    abilities: ['threat_sense'],
    desc: 'Floods the synapse when someone decides to kill you. Before they move.',
  },
]);

export const CYBERWARE_BY_ID = Object.freeze(
  Object.fromEntries(CYBERWARE.map((c) => [c.id, c])),
);

export function getCyberware(id) {
  const ware = CYBERWARE_BY_ID[id];
  if (!ware) throw new RangeError(`Unknown cyberware id "${id}"`);
  return ware;
}

export function describeCyberwareRequires(ware) {
  const out = [];
  for (const [attr, min] of Object.entries(ware.requires.attribute ?? {})) {
    out.push(`${ATTRIBUTE_META[attr].label.toUpperCase()} ${min}`);
  }
  if (ware.requires.level) out.push(`LEVEL ${ware.requires.level}`);
  if (ware.requires.streetCred) out.push(`STREET CRED ${ware.requires.streetCred}`);
  return out;
}

(function validateTable() {
  const seen = new Set();
  for (const c of CYBERWARE) {
    if (seen.has(c.id)) throw new Error(`Duplicate cyberware id "${c.id}"`);
    seen.add(c.id);
    if (!CYBERWARE_SLOTS[c.slot]) throw new Error(`Cyberware "${c.id}" has unknown slot "${c.slot}"`);
    if (!Number.isFinite(c.capacity) || c.capacity <= 0) {
      throw new Error(`Cyberware "${c.id}" needs a positive capacity cost`);
    }
    for (const attr of Object.keys(c.requires.attribute ?? {})) {
      if (!ATTRIBUTES.includes(attr)) throw new Error(`Cyberware "${c.id}" requires unknown attribute "${attr}"`);
    }
    for (const m of c.mods) {
      if (m.stat === 'cyberCapacity') {
        throw new Error(`Cyberware "${c.id}" may not modify cyberCapacity (feedback loop)`);
      }
    }
  }
})();

/**
 * The installed rig. Enforces per-slot counts and the global capacity budget.
 */
export class CyberwareRig {
  constructor(installed = []) {
    /** @type {string[]} installed cyberware ids, in install order */
    this.installed = [];
    for (const id of installed) {
      getCyberware(id);
      if (this.installed.includes(id)) throw new Error(`Cyberware "${id}" installed twice`);
      this.installed.push(id);
    }
  }

  list() { return this.installed.map(getCyberware); }
  has(id) { getCyberware(id); return this.installed.includes(id); }

  /** @returns {Record<string, string[]>} slot -> installed ids */
  bySlot() {
    const out = Object.fromEntries(CYBERWARE_SLOT_KEYS.map((k) => [k, []]));
    for (const id of this.installed) out[getCyberware(id).slot].push(id);
    return out;
  }

  usedCapacity() {
    return this.installed.reduce((sum, id) => sum + getCyberware(id).capacity, 0);
  }

  slotUsage(slot) {
    if (!CYBERWARE_SLOTS[slot]) throw new RangeError(`Unknown cyberware slot "${slot}"`);
    return this.installed.filter((id) => getCyberware(id).slot === slot).length;
  }

  /**
   * @param {string} id
   * @param {{attributes:object, level:number, streetCred:number, cyberCapacity:number}} stats
   * @returns {{ok:boolean, reason?:string, missing?:string[], need?:number, free?:number}}
   */
  canInstall(id, stats) {
    const ware = getCyberware(id);
    if (this.has(id)) return { ok: false, reason: 'already-installed' };

    const missing = [];
    for (const [attr, min] of Object.entries(ware.requires.attribute ?? {})) {
      if ((stats.attributes?.[attr] ?? 0) < min) missing.push(`${ATTRIBUTE_META[attr].label.toUpperCase()} ${min}`);
    }
    if (ware.requires.level && (stats.level ?? 1) < ware.requires.level) missing.push(`LEVEL ${ware.requires.level}`);
    if (ware.requires.streetCred && (stats.streetCred ?? 1) < ware.requires.streetCred) {
      missing.push(`STREET CRED ${ware.requires.streetCred}`);
    }
    if (missing.length) return { ok: false, reason: 'requirements', missing };

    if (this.slotUsage(ware.slot) >= CYBERWARE_SLOTS[ware.slot].capacity) {
      return { ok: false, reason: 'slot-full', free: 0 };
    }
    const free = (stats.cyberCapacity ?? 0) - this.usedCapacity();
    if (free < ware.capacity) return { ok: false, reason: 'no-capacity', need: ware.capacity, free };
    return { ok: true, need: ware.capacity, free };
  }

  install(id, stats) {
    const check = this.canInstall(id, stats);
    if (!check.ok) return check;
    this.installed.push(id);
    return { ok: true, ware: getCyberware(id) };
  }

  remove(id) {
    const ware = getCyberware(id);
    const idx = this.installed.indexOf(id);
    if (idx < 0) return { ok: false, reason: 'not-installed' };
    this.installed.splice(idx, 1);
    return { ok: true, ware };
  }

  /** Push modifiers into a ModifierSet keyed `cyber:<id>`. */
  applyTo(modifierSet) {
    for (const source of modifierSet.sources()) {
      if (source.startsWith('cyber:')) modifierSet.remove(source);
    }
    for (const id of this.installed) modifierSet.set(`cyber:${id}`, getCyberware(id).mods);
    return modifierSet;
  }

  abilities() {
    const out = new Set();
    for (const id of this.installed) for (const a of getCyberware(id).abilities ?? []) out.add(a);
    return [...out];
  }

  serialize() { return [...this.installed]; }
  static deserialize(data) { return new CyberwareRig(data ?? []); }
}
