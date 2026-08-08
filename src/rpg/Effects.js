/**
 * The effect grammar shared by quest stages, objective completions, quest
 * rewards and dialogue options. `RpgCore.applyEffects` is the single executor.
 *
 * Every effect is `{ type, ...args }`. Unknown types throw at table-load time
 * so a typo in a quest never silently does nothing.
 */

export const EFFECT_TYPES = Object.freeze({
  setFlag: ['flag'],
  clearFlag: ['flag'],
  addXp: ['amount'],
  addCred: ['amount'],
  addMoney: ['amount'],
  giveItem: ['templateId'],
  giveCyberware: ['cyberwareId'],
  removeItem: ['templateId'],
  startQuest: ['questId'],
  completeObjective: ['questId', 'objectiveId'],
  advanceQuest: ['questId'],
  failQuest: ['questId', 'outcome'],
  trackQuest: ['questId'],
  notify: ['text'],
  startHack: ['targetId'],
  openVendor: ['vendorId'],
  giveQuickhack: ['templateId'],
  endDialogue: [],
});

export function assertEffect(effect, where = 'effect') {
  if (!effect || typeof effect !== 'object') throw new TypeError(`${where}: must be an object`);
  const spec = EFFECT_TYPES[effect.type];
  if (!spec) throw new RangeError(`${where}: unknown effect type "${effect.type}"`);
  for (const field of spec) {
    if (effect[field] === undefined) {
      throw new TypeError(`${where}: effect "${effect.type}" is missing "${field}"`);
    }
  }
  return effect;
}

export function assertEffects(list, where = 'effects') {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new TypeError(`${where}: must be an array`);
  list.forEach((e, i) => assertEffect(e, `${where}[${i}]`));
  return list;
}
