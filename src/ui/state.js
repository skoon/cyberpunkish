import { ITEMS, QUESTS, STATUSES, ATTRIBUTES } from './data.js';

/**
 * The HUD's view of the world. When `ctx.rpg` exists we mirror its numbers in
 * here through events; when it does not, these placeholder values keep every
 * panel populated so the interface is always visible and testable.
 */
export function createState() {
  return {
    /** Flips to true the first time a real rpg:* payload lands. */
    live: false,

    health: 78, healthMax: 100,
    armor: 214, armorMax: 320,
    stamina: 100, staminaMax: 100,
    ram: 6, ramMax: 9,
    oxygen: 1,

    level: 12, streetCred: 34,
    xp: 3420, xpNext: 5200,
    eddies: 14290,
    attributes: ATTRIBUTES.map((a) => ({ ...a })),
    perkPoints: 3, attrPoints: 1,

    weapon: {
      name: 'KANG TAO G-58 "DIAN"',
      kind: 'SMART PISTOL',
      icon: 'pistol',
      mode: 'SEMI',
      modes: ['SEMI', 'BURST', 'FULL AUTO'],
      ammo: 11, mag: 12, reserve: 312,
      spread: 0.14,
      slot: 1,
    },

    statuses: STATUSES.map((s) => ({ ...s })),
    quests: QUESTS.map((q) => ({ ...q, steps: q.steps.map((s) => ({ ...s })) })),
    trackedQuest: 'wire',
    inventory: ITEMS.map((i) => ({ ...i })),
    carry: 62.4, carryMax: 240,

    /** Populated by the scanner each time it opens. */
    scanTargets: [],
  };
}

/**
 * `rpg:vitalsChanged` — { health, maxHealth, stamina, maxStamina, ram, maxRam,
 * buffs, activeHacks }. Buffs become the status row.
 */
export function mergeVitals(state, p) {
  if (!p || typeof p !== 'object') return false;
  const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  state.health = num(p.health, state.health);
  state.healthMax = num(p.maxHealth ?? p.healthMax, state.healthMax);
  state.stamina = num(p.stamina, state.stamina);
  state.staminaMax = num(p.maxStamina ?? p.staminaMax, state.staminaMax);
  state.ram = num(p.ram, state.ram);
  state.ramMax = num(p.maxRam ?? p.ramMax, state.ramMax);

  const list = [];
  for (const b of p.buffs ?? []) {
    list.push({
      id: b.id ?? b.label ?? `buff${list.length}`,
      label: String(b.label ?? b.id ?? 'BUFF').toUpperCase(),
      icon: b.icon ?? 'bolt',
      tone: b.hostile ? 'bad' : 'good',
      t: Number(b.timeLeft ?? b.duration ?? 0) || 0,
      max: Number(b.duration ?? b.timeLeft ?? 0) || 0,
    });
  }
  for (const h of p.activeHacks ?? []) {
    list.push({
      id: `hk:${h.id ?? h.hack ?? list.length}`,
      label: String(h.name ?? h.id ?? 'QUICKHACK').toUpperCase(),
      icon: 'hack',
      tone: 'warn',
      t: Number(h.timeLeft ?? 0) || 0,
      max: Number(h.duration ?? h.timeLeft ?? 0) || 0,
    });
  }
  if (list.length) state.statuses = list;
  state.live = true;
  return true;
}

/** `rpg:inventoryChanged` — { items, weight, capacity, money }. */
export function mergeInventory(state, p) {
  if (!p || !Array.isArray(p.items)) return false;
  state.inventory = p.items.map(fromRpgItem);
  if (typeof p.capacity === 'number') state.carryMax = p.capacity;
  if (typeof p.money === 'number') state.eddies = p.money;
  state.live = true;
  return true;
}

const ICON_BY_TYPE = {
  weapon: 'pistol', melee: 'blade', ranged: 'pistol', gun: 'pistol',
  cyberware: 'chip', clothing: 'cloth', armor: 'armor',
  consumable: 'med', ammo: 'ammo', grenade: 'grenade',
  quickhack: 'hack', program: 'hack', junk: 'junk', quest: 'shard', mod: 'chip',
};

/** Normalise one RPG inventory item into the shape the menus render. */
export function fromRpgItem(it) {
  const type = String(it.type ?? 'misc').toLowerCase();
  const stats = Array.isArray(it.stats)
    ? it.stats
    : Object.entries(it.stats ?? {}).map(([k, v]) => [
      k.replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase(),
      typeof v === 'number' ? (v < 1 && v > 0 ? `${Math.round(v * 100)}%` : String(Math.round(v * 10) / 10)) : String(v),
    ]);
  return {
    id: it.uid ?? it.id ?? it.templateId ?? it.name,
    name: String(it.name ?? 'UNKNOWN').toUpperCase(),
    kind: String(it.slot ?? it.type ?? 'MISC').replace(/[-_]/g, ' ').toUpperCase(),
    icon: it.icon ?? ICON_BY_TYPE[type] ?? 'chip',
    rarity: it.rarity ?? 'common',
    qty: Number(it.qty ?? 1) || 1,
    equipped: !!it.equipped,
    level: it.level ?? 1,
    weight: it.weight ?? 0,
    value: it.value ?? 0,
    stats,
    mods: (it.affixes ?? it.mods ?? []).map((m) => (typeof m === 'string'
      ? m
      : `${String(m.stat ?? m.name ?? 'MOD').toUpperCase()} ${m.op === 'mul' ? '×' : '+'}${m.value ?? ''}`)),
    desc: it.desc ?? it.description ?? '',
  };
}

/** Accepts both spellings of armour and a handful of plausible aliases. */
const STAT_ALIASES = {
  hp: 'health', health: 'health', hpMax: 'healthMax', healthMax: 'healthMax', maxHealth: 'healthMax',
  armor: 'armor', armour: 'armor', armorMax: 'armorMax', armourMax: 'armorMax', maxArmor: 'armorMax',
  stamina: 'stamina', staminaMax: 'staminaMax', maxStamina: 'staminaMax',
  ram: 'ram', ramMax: 'ramMax', maxRam: 'ramMax',
  level: 'level', xp: 'xp', xpNext: 'xpNext', xpToNext: 'xpNext',
  eddies: 'eddies', money: 'eddies', credits: 'eddies', streetCred: 'streetCred',
};

/**
 * Fold an arbitrary rpg:statsChanged payload into our state. We never assume a
 * shape — anything we recognise is copied, anything else is ignored.
 */
export function mergeStats(state, payload) {
  if (!payload || typeof payload !== 'object') return false;
  const src = payload.stats && typeof payload.stats === 'object' ? payload.stats : payload;
  let changed = false;
  for (const key in src) {
    const target = STAT_ALIASES[key];
    const v = src[key];
    if (!target || typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (state[target] !== v) { state[target] = v; changed = true; }
  }
  if (Array.isArray(src.statuses)) {
    state.statuses = src.statuses.map(normaliseStatus).filter(Boolean);
    changed = true;
  }

  // The shipped RPG splits progression like this; mirror it when present.
  if (typeof src.xpInto === 'number') { state.xp = src.xpInto; changed = true; }
  if (typeof src.xpToNext === 'number') { state.xpNext = src.xpInto != null ? src.xpInto + src.xpToNext : src.xpToNext; changed = true; }
  if (typeof src.perkPoints === 'number') { state.perkPoints = src.perkPoints; changed = true; }
  if (typeof src.attributePoints === 'number') { state.attrPoints = src.attributePoints; changed = true; }
  if (src.derived && typeof src.derived === 'object') {
    const d = src.derived;
    if (typeof d.armor === 'number') {
      state.armor = Math.round(d.armor);
      state.armorMax = Math.max(state.armorMax, Math.round(d.armor));
      changed = true;
    }
    if (typeof d.maxHealth === 'number') { state.healthMax = d.maxHealth; changed = true; }
    if (typeof d.maxStamina === 'number') { state.staminaMax = d.maxStamina; changed = true; }
    if (typeof d.maxRam === 'number') { state.ramMax = d.maxRam; changed = true; }
  }
  if (src.attributes && typeof src.attributes === 'object' && !Array.isArray(src.attributes)) {
    for (const a of state.attributes) {
      const v = src.attributes[a.id];
      if (typeof v === 'number') { a.value = v; changed = true; }
    }
  }

  if (changed) state.live = true;
  return changed;
}

function normaliseStatus(s) {
  if (!s) return null;
  if (typeof s === 'string') return { id: s, label: s.toUpperCase(), icon: 'chip', tone: 'good', t: 0, max: 0 };
  return {
    id: s.id ?? s.name ?? 'fx',
    label: String(s.label ?? s.name ?? 'EFFECT').toUpperCase(),
    icon: s.icon ?? 'chip',
    tone: s.tone ?? (s.hostile ? 'bad' : 'good'),
    t: Number(s.t ?? s.remaining ?? 0) || 0,
    max: Number(s.max ?? s.duration ?? 0) || 0,
  };
}

/** Fold an rpg:questUpdated payload in, inserting the quest if it is new. */
export function mergeQuest(state, payload) {
  const q = payload?.quest ?? payload;
  if (!q || typeof q !== 'object' || !q.id) return false;
  const raw = q.steps ?? q.objectives;
  let firstOpen = true;
  const steps = Array.isArray(raw)
    ? raw.filter((s) => typeof s === 'string' || s.visible !== false).map((s) => {
      if (typeof s === 'string') return { text: s, done: false };
      const done = !!s.done;
      const active = s.active ?? (!done && firstOpen);
      if (!done && firstOpen) firstOpen = false;
      const count = s.need > 1 ? ` (${s.count ?? 0}/${s.need})` : '';
      return {
        text: `${s.text ?? s.label ?? ''}${count}`,
        done,
        active,
        optional: !!s.optional,
        dist: s.dist,
      };
    })
    : [];
  const finished = q.done ?? q.completed
    ?? (typeof q.state === 'string' ? /done|complete|finish|closed/i.test(q.state) : false);
  const existing = state.quests.find((x) => x.id === q.id);
  const merged = {
    id: q.id,
    title: String(q.title ?? q.name ?? existing?.title ?? 'UNTITLED JOB').toUpperCase(),
    type: String(q.type ?? existing?.type ?? 'JOB').toUpperCase(),
    level: q.level ?? q.recommendedLevel ?? existing?.level ?? state.level,
    district: String(q.district ?? q.stageTitle ?? existing?.district ?? 'NIGHT SECTOR').toUpperCase(),
    client: String(q.client ?? q.giver ?? existing?.client ?? 'UNKNOWN').toUpperCase(),
    summary: q.summary ?? q.description ?? existing?.summary ?? '',
    done: !!finished,
    active: q.active ?? true,
    steps: steps.length ? steps : (existing?.steps ?? []),
  };
  if (existing) Object.assign(existing, merged);
  else state.quests.unshift(merged);
  if (merged.active && !merged.done) state.trackedQuest = merged.id;
  state.live = true;
  return true;
}

/** Fold an rpg:itemAdded payload into the inventory. */
export function mergeItem(state, payload) {
  const it = payload?.item ?? payload;
  if (!it || typeof it !== 'object') return null;
  const id = it.id ?? it.name;
  if (!id) return null;
  const qty = Number(it.qty ?? it.count ?? 1) || 1;
  const existing = state.inventory.find((x) => x.id === id);
  if (existing) {
    existing.qty += qty;
    state.live = true;
    return existing;
  }
  const entry = fromRpgItem({ ...it, qty });
  state.inventory.unshift(entry);
  state.live = true;
  return entry;
}

export function trackedQuest(state) {
  return state.quests.find((q) => q.id === state.trackedQuest)
    ?? state.quests.find((q) => !q.done)
    ?? state.quests[0]
    ?? null;
}
