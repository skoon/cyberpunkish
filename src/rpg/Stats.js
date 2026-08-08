/**
 * Attributes, derived stats, the XP curve and the modifier pipeline.
 *
 * Pure logic: no DOM, no THREE, no engine imports. Importable in plain Node so
 * the unit tests can exercise it directly.
 *
 * Derived stats are computed as:
 *     value = (base + SUM(add)) * (1 + SUM(mul))
 * then clamped and (for integer stats) rounded. Perks and cyberware both feed
 * the same modifier registry, keyed by source id, so removing a source is a
 * single delete rather than an inverse operation.
 */

export const ATTRIBUTES = Object.freeze([
  'body', 'reflexes', 'intelligence', 'technical', 'cool',
]);

export const ATTRIBUTE_META = Object.freeze({
  body: { label: 'Body', blurb: 'Meat and bone. Health, carry weight, melee.' },
  reflexes: { label: 'Reflexes', blurb: 'Twitch speed. Crit chance, stamina, gunplay.' },
  intelligence: { label: 'Intelligence', blurb: 'Net presence. RAM, hack strength, breach buffer.' },
  technical: { label: 'Technical', blurb: 'Hands and schematics. Armour, crafting, cyber-capacity.' },
  cool: { label: 'Cool', blurb: 'Composure. Crit damage, stealth, how hard vendors squeeze you.' },
});

export const ATTR_MIN = 3;
export const ATTR_MAX = 20;
export const LEVEL_CAP = 50;
export const CRED_CAP = 20;

/** Derived stat catalogue. `int` = rounded to a whole number after modifiers. */
export const DERIVED_META = Object.freeze({
  maxHealth: { label: 'Health', int: true, min: 1 },
  healthRegen: { label: 'Health Regen/s', min: 0 },
  maxStamina: { label: 'Stamina', int: true, min: 1 },
  staminaRegen: { label: 'Stamina Regen/s', min: 0 },
  carryCapacity: { label: 'Carry Capacity', int: true, min: 1 },
  critChance: { label: 'Crit Chance', min: 0, max: 0.85 },
  critDamage: { label: 'Crit Damage', min: 1 },
  meleeDamage: { label: 'Melee Damage', min: 0.1 },
  rangedDamage: { label: 'Ranged Damage', min: 0.1 },
  armor: { label: 'Armour', min: 0 },
  maxRam: { label: 'RAM', int: true, min: 1, max: 32 },
  ramRegen: { label: 'RAM Regen/s', min: 0 },
  hackStrength: { label: 'Hack Strength', min: 0 },
  hackDuration: { label: 'Hack Duration', min: 0.25 },
  hackRange: { label: 'Hack Range', min: 1 },
  breachBuffer: { label: 'Breach Buffer', int: true, min: 4, max: 12 },
  breachTime: { label: 'Breach Timer', min: 4 },
  stealth: { label: 'Stealth', min: 0 },
  vendorDiscount: { label: 'Vendor Discount', min: 0, max: 0.45 },
  sellBonus: { label: 'Sell Bonus', min: 0, max: 0.5 },
  craftQuality: { label: 'Craft Quality', min: 0 },
  cyberCapacity: { label: 'Cyber Capacity', int: true, min: 0 },
  xpRate: { label: 'XP Rate', min: 0.1 },
  lootLuck: { label: 'Loot Luck', min: 0 },
});

export const DERIVED_KEYS = Object.freeze(Object.keys(DERIVED_META));

const VALID_OPS = new Set(['add', 'mul']);

/** XP required to go from `level` to `level + 1`. Infinite at the cap. */
export function xpToNext(level) {
  if (!Number.isInteger(level) || level < 1) {
    throw new RangeError(`xpToNext: level must be an integer >= 1, got ${level}`);
  }
  if (level >= LEVEL_CAP) return Infinity;
  return Math.round(180 + 95 * Math.pow(level, 1.42));
}

/** Cumulative XP needed to reach `level` from level 1. */
export function totalXpForLevel(level) {
  if (!Number.isInteger(level) || level < 1) {
    throw new RangeError(`totalXpForLevel: level must be an integer >= 1, got ${level}`);
  }
  let sum = 0;
  for (let i = 1; i < Math.min(level, LEVEL_CAP); i++) sum += xpToNext(i);
  return sum;
}

/** Resolve a cumulative XP total into { level, into, toNext }. */
export function levelFromXp(xp) {
  if (!Number.isFinite(xp) || xp < 0) throw new RangeError(`levelFromXp: bad xp ${xp}`);
  let level = 1;
  let rest = xp;
  while (level < LEVEL_CAP) {
    const need = xpToNext(level);
    if (rest < need) break;
    rest -= need;
    level++;
  }
  return { level, into: rest, toNext: xpToNext(level) };
}

/** Street cred is a second, slower track that gates vendors and gigs. */
export function credToNext(credLevel) {
  if (!Number.isInteger(credLevel) || credLevel < 1) {
    throw new RangeError(`credToNext: bad cred level ${credLevel}`);
  }
  if (credLevel >= CRED_CAP) return Infinity;
  return Math.round(120 + 70 * Math.pow(credLevel, 1.3));
}

export function credFromXp(xp) {
  if (!Number.isFinite(xp) || xp < 0) throw new RangeError(`credFromXp: bad xp ${xp}`);
  let level = 1;
  let rest = xp;
  while (level < CRED_CAP) {
    const need = credToNext(level);
    if (rest < need) break;
    rest -= need;
    level++;
  }
  return { level, into: rest, toNext: credToNext(level) };
}

/** Points awarded when crossing into `level`. */
export function levelUpAwards(level) {
  return {
    attributePoints: 1 + (level % 3 === 0 ? 1 : 0),
    perkPoints: 1 + (level % 5 === 0 ? 1 : 0),
  };
}

/** Raw derived stats from attributes alone, before any modifier is applied. */
export function baseDerived(attr, level = 1) {
  for (const key of ATTRIBUTES) {
    if (!Number.isFinite(attr[key])) {
      throw new TypeError(`baseDerived: missing attribute "${key}"`);
    }
  }
  const { body, reflexes, intelligence, technical, cool } = attr;
  return {
    maxHealth: 100 + body * 12 + level * 4,
    healthRegen: 0.8 + body * 0.12,
    maxStamina: 70 + body * 3 + reflexes * 5,
    staminaRegen: 8 + reflexes * 0.7,
    carryCapacity: 45 + body * 7,
    critChance: 0.05 + reflexes * 0.012 + cool * 0.006,
    critDamage: 1.5 + cool * 0.035,
    meleeDamage: 1 + body * 0.06,
    rangedDamage: 1 + reflexes * 0.05,
    armor: 4 + technical * 2.2,
    maxRam: 4 + Math.floor(intelligence / 2),
    ramRegen: 0.35 + intelligence * 0.03,
    hackStrength: intelligence * 1.6 + technical * 0.6,
    hackDuration: 1 + intelligence * 0.02,
    hackRange: 12 + intelligence * 0.8,
    breachBuffer: 4 + Math.floor(intelligence / 4) + Math.floor(technical / 6),
    breachTime: 12 + intelligence * 0.6,
    stealth: cool * 2.2,
    vendorDiscount: cool * 0.012 + technical * 0.008,
    sellBonus: cool * 0.015 + technical * 0.005,
    craftQuality: technical * 1.4,
    cyberCapacity: 6 + Math.floor(level / 2) + technical,
    xpRate: 1,
    lootLuck: 0,
  };
}

/**
 * A modifier is `{ stat, op, value }` where op is 'add' or 'mul'.
 * Throws on an unknown stat or op — a typo in a perk table is a bug, not a
 * silently ignored no-op.
 */
export function assertModifier(mod, source = '?') {
  if (!mod || typeof mod !== 'object') {
    throw new TypeError(`modifier from "${source}" is not an object`);
  }
  if (!DERIVED_META[mod.stat]) {
    throw new RangeError(`modifier from "${source}" targets unknown stat "${mod.stat}"`);
  }
  if (!VALID_OPS.has(mod.op)) {
    throw new RangeError(`modifier from "${source}" has unknown op "${mod.op}"`);
  }
  if (!Number.isFinite(mod.value)) {
    throw new TypeError(`modifier from "${source}" has non-finite value`);
  }
  return mod;
}

/** Registry of modifier lists keyed by source id (perk:x, cyber:y, buff:z). */
export class ModifierSet {
  constructor() {
    /** @type {Map<string, Array<{stat:string,op:string,value:number}>>} */
    this._bySource = new Map();
  }

  set(source, modifiers) {
    if (typeof source !== 'string' || !source) {
      throw new TypeError('ModifierSet.set: source must be a non-empty string');
    }
    const list = modifiers ?? [];
    if (!Array.isArray(list)) throw new TypeError(`ModifierSet.set: ${source} modifiers must be an array`);
    for (const m of list) assertModifier(m, source);
    if (list.length === 0) this._bySource.delete(source);
    else this._bySource.set(source, list.map((m) => ({ ...m })));
    return this;
  }

  remove(source) { return this._bySource.delete(source); }
  has(source) { return this._bySource.has(source); }
  clear() { this._bySource.clear(); }
  sources() { return [...this._bySource.keys()]; }

  /** Flat list of every active modifier, each tagged with its source. */
  all() {
    const out = [];
    for (const [source, list] of this._bySource) {
      for (const m of list) out.push({ ...m, source });
    }
    return out;
  }

  /** Every modifier affecting one stat — used by the HUD stat breakdown. */
  forStat(stat) {
    if (!DERIVED_META[stat]) throw new RangeError(`forStat: unknown stat "${stat}"`);
    return this.all().filter((m) => m.stat === stat);
  }
}

/** Apply a modifier list to a base stat object and clamp/round the result. */
export function applyModifiers(base, modifiers) {
  const adds = Object.create(null);
  const muls = Object.create(null);
  for (const m of modifiers) {
    assertModifier(m, m.source ?? 'runtime');
    if (m.op === 'add') adds[m.stat] = (adds[m.stat] ?? 0) + m.value;
    else muls[m.stat] = (muls[m.stat] ?? 0) + m.value;
  }
  const out = {};
  for (const key of DERIVED_KEYS) {
    const meta = DERIVED_META[key];
    let v = (base[key] ?? 0) + (adds[key] ?? 0);
    v *= 1 + (muls[key] ?? 0);
    if (meta.min !== undefined) v = Math.max(meta.min, v);
    if (meta.max !== undefined) v = Math.min(meta.max, v);
    out[key] = meta.int ? Math.round(v) : Math.round(v * 1000) / 1000;
  }
  return out;
}

/**
 * Attributes + level + XP + spendable points. Owns no events; the RPG core
 * observes return values and emits.
 */
export class StatBlock {
  constructor(init = {}) {
    this.attributes = {};
    for (const key of ATTRIBUTES) {
      const v = init.attributes?.[key] ?? ATTR_MIN;
      if (!Number.isInteger(v) || v < ATTR_MIN || v > ATTR_MAX) {
        throw new RangeError(`StatBlock: attribute ${key} must be an integer ${ATTR_MIN}-${ATTR_MAX}, got ${v}`);
      }
      this.attributes[key] = v;
    }
    this.xp = init.xp ?? 0;
    this.credXp = init.credXp ?? 0;
    this.attributePoints = init.attributePoints ?? 7;
    this.perkPoints = init.perkPoints ?? 1;
    this.modifiers = new ModifierSet();
    this._derived = null;
  }

  get level() { return levelFromXp(this.xp).level; }
  get xpInto() { return levelFromXp(this.xp).into; }
  get xpToNext() { return levelFromXp(this.xp).toNext; }
  get streetCred() { return credFromXp(this.credXp).level; }
  get credInto() { return credFromXp(this.credXp).into; }
  get credToNext() { return credFromXp(this.credXp).toNext; }

  /** Invalidate the derived cache — call after any modifier/attribute change. */
  invalidate() { this._derived = null; return this; }

  get derived() {
    if (!this._derived) {
      this._derived = applyModifiers(baseDerived(this.attributes, this.level), this.modifiers.all());
    }
    return this._derived;
  }

  /** @returns {{gained:number, levels:number[], level:number, total:number}} */
  addXp(amount) {
    if (!Number.isFinite(amount)) throw new TypeError(`addXp: bad amount ${amount}`);
    if (amount <= 0) return { gained: 0, levels: [], level: this.level, total: this.xp };
    const scaled = Math.round(amount * this.derived.xpRate);
    const before = this.level;
    this.xp += scaled;
    const after = this.level;
    const levels = [];
    for (let l = before + 1; l <= after; l++) {
      const award = levelUpAwards(l);
      this.attributePoints += award.attributePoints;
      this.perkPoints += award.perkPoints;
      levels.push(l);
    }
    if (levels.length) this.invalidate();
    return { gained: scaled, levels, level: after, total: this.xp };
  }

  addCredXp(amount) {
    if (!Number.isFinite(amount)) throw new TypeError(`addCredXp: bad amount ${amount}`);
    if (amount <= 0) return { gained: 0, levels: [], level: this.streetCred };
    const before = this.streetCred;
    this.credXp += Math.round(amount);
    const after = this.streetCred;
    const levels = [];
    for (let l = before + 1; l <= after; l++) levels.push(l);
    return { gained: Math.round(amount), levels, level: after };
  }

  /** @returns {{ok:boolean, reason?:string, value?:number, remaining?:number}} */
  spendAttributePoint(attr) {
    if (!ATTRIBUTES.includes(attr)) throw new RangeError(`spendAttributePoint: unknown attribute "${attr}"`);
    if (this.attributePoints <= 0) return { ok: false, reason: 'no-points' };
    if (this.attributes[attr] >= ATTR_MAX) return { ok: false, reason: 'at-max' };
    this.attributes[attr] += 1;
    this.attributePoints -= 1;
    this.invalidate();
    return { ok: true, value: this.attributes[attr], remaining: this.attributePoints };
  }

  serialize() {
    return {
      attributes: { ...this.attributes },
      xp: this.xp,
      credXp: this.credXp,
      attributePoints: this.attributePoints,
      perkPoints: this.perkPoints,
    };
  }

  static deserialize(data) {
    return new StatBlock(data ?? {});
  }
}
