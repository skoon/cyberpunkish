/**
 * One condition grammar, shared by quest prerequisites, stage branches and
 * dialogue gates. Keeping a single evaluator means a `[TECHNICAL 8]` gate reads
 * and behaves identically wherever it appears.
 *
 * Condition shape (every field optional; all present fields must pass):
 * ```js
 * {
 *   level: 5,
 *   streetCred: 3,
 *   attribute: { intelligence: 6, cool: 4 },
 *   perk: 'ghost' | ['ghost','haggler'] | { ghost: 2 },
 *   cyberware: 'cw_netdriver' | [ids],
 *   ability: 'remote_breach' | [tags],
 *   flag: 'kaz_trusted' | { kaz_trusted: true, burned_wire: false },
 *   notFlag: 'burned_wire' | [names],
 *   item: { q_ghost_shard: 1 },
 *   money: 5000,
 *   quest: { id: 'q_main_ghost', state: 'active', stage: 's_datacore' } | [ ... ],
 *   all: [cond, …], any: [cond, …], not: cond,
 * }
 * ```
 *
 * The evaluator reads game state through a small view interface so it stays
 * pure and testable:
 * ```js
 * { level, streetCred, money, attribute(name), hasPerk(id, rank),
 *   hasCyberware(id), hasAbility(tag), flag(name), countItem(templateId),
 *   questState(id) -> { state, stage, outcome } }
 * ```
 */

import { ATTRIBUTES, ATTRIBUTE_META } from './Stats.js';

const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

const KNOWN_KEYS = new Set([
  'level', 'streetCred', 'attribute', 'perk', 'cyberware', 'ability',
  'flag', 'notFlag', 'item', 'money', 'quest', 'all', 'any', 'not',
]);

export function assertCondition(cond, where = 'condition') {
  if (cond === undefined || cond === null) return cond;
  if (typeof cond !== 'object') throw new TypeError(`${where}: must be an object`);
  for (const key of Object.keys(cond)) {
    if (!KNOWN_KEYS.has(key)) throw new RangeError(`${where}: unknown condition key "${key}"`);
  }
  for (const attr of Object.keys(cond.attribute ?? {})) {
    if (!ATTRIBUTES.includes(attr)) throw new RangeError(`${where}: unknown attribute "${attr}"`);
  }
  for (const sub of [...asList(cond.all), ...asList(cond.any)]) assertCondition(sub, `${where}.sub`);
  if (cond.not) assertCondition(cond.not, `${where}.not`);
  return cond;
}

/**
 * @returns {{ok: boolean, missing: string[]}}
 */
export function checkCondition(cond, view) {
  if (!cond) return { ok: true, missing: [] };
  assertCondition(cond);
  const missing = [];

  if (cond.level !== undefined && view.level < cond.level) missing.push(`LEVEL ${cond.level}`);
  if (cond.streetCred !== undefined && view.streetCred < cond.streetCred) {
    missing.push(`STREET CRED ${cond.streetCred}`);
  }
  if (cond.money !== undefined && view.money < cond.money) missing.push(`${cond.money}€$`);

  for (const [attr, min] of Object.entries(cond.attribute ?? {})) {
    if (view.attribute(attr) < min) missing.push(`${ATTRIBUTE_META[attr].label.toUpperCase()} ${min}`);
  }

  if (cond.perk !== undefined) {
    if (Array.isArray(cond.perk) || typeof cond.perk === 'string') {
      for (const id of asList(cond.perk)) if (!view.hasPerk(id, 1)) missing.push(`PERK ${id}`);
    } else {
      for (const [id, rank] of Object.entries(cond.perk)) {
        if (!view.hasPerk(id, rank)) missing.push(`PERK ${id} ${rank}`);
      }
    }
  }

  for (const id of asList(cond.cyberware)) {
    if (!view.hasCyberware(id)) missing.push(`CYBERWARE ${id}`);
  }
  for (const tag of asList(cond.ability)) {
    if (!view.hasAbility(tag)) missing.push(`ABILITY ${tag}`);
  }

  if (cond.flag !== undefined) {
    if (typeof cond.flag === 'string' || Array.isArray(cond.flag)) {
      for (const name of asList(cond.flag)) if (!view.flag(name)) missing.push(`FLAG ${name}`);
    } else {
      for (const [name, want] of Object.entries(cond.flag)) {
        const have = view.flag(name);
        const match = typeof want === 'boolean' ? Boolean(have) === want : have === want;
        if (!match) missing.push(`FLAG ${name}=${want}`);
      }
    }
  }
  for (const name of asList(cond.notFlag)) {
    if (view.flag(name)) missing.push(`NOT FLAG ${name}`);
  }

  for (const [templateId, qty] of Object.entries(cond.item ?? {})) {
    if (view.countItem(templateId) < qty) missing.push(`ITEM ${templateId} x${qty}`);
  }

  for (const q of asList(cond.quest)) {
    const st = view.questState(q.id);
    if (q.state && st.state !== q.state) missing.push(`QUEST ${q.id} ${q.state}`);
    if (q.stage && st.stage !== q.stage) missing.push(`QUEST ${q.id} @${q.stage}`);
    if (q.outcome && st.outcome !== q.outcome) missing.push(`QUEST ${q.id} -> ${q.outcome}`);
  }

  for (const sub of asList(cond.all)) {
    const r = checkCondition(sub, view);
    if (!r.ok) missing.push(...r.missing);
  }
  if (cond.any !== undefined) {
    const options = asList(cond.any);
    if (options.length && !options.some((sub) => checkCondition(sub, view).ok)) {
      missing.push(`ANY OF ${options.length}`);
    }
  }
  if (cond.not !== undefined && checkCondition(cond.not, view).ok) missing.push('NOT');

  return { ok: missing.length === 0, missing };
}

/**
 * Short label for a gate, e.g. `INTELLIGENCE 6` or `5000€$`. Used verbatim by
 * the dialogue system to build `[INTELLIGENCE 6] …` option prefixes.
 */
export function describeCondition(cond) {
  if (!cond) return '';
  const parts = [];
  for (const [attr, min] of Object.entries(cond.attribute ?? {})) {
    parts.push(`${ATTRIBUTE_META[attr].label.toUpperCase()} ${min}`);
  }
  if (cond.level !== undefined) parts.push(`LEVEL ${cond.level}`);
  if (cond.streetCred !== undefined) parts.push(`STREET CRED ${cond.streetCred}`);
  if (cond.money !== undefined) parts.push(`${cond.money}€$`);
  if (cond.perk !== undefined) {
    if (typeof cond.perk === 'string' || Array.isArray(cond.perk)) {
      for (const id of asList(cond.perk)) parts.push(`PERK: ${id}`);
    } else {
      for (const [id, rank] of Object.entries(cond.perk)) parts.push(`PERK: ${id} ${rank}`);
    }
  }
  for (const id of asList(cond.cyberware)) parts.push(`CHROME: ${id}`);
  for (const tag of asList(cond.ability)) parts.push(tag.toUpperCase().replace(/_/g, ' '));
  for (const [templateId, qty] of Object.entries(cond.item ?? {})) parts.push(`${templateId} x${qty}`);
  return parts.join(' + ');
}
