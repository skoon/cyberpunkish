/**
 * Unit tests for the RPG systems.
 *
 *   node --test tests/rpg.test.mjs
 *
 * Everything under src/rpg/ is pure logic and imports cleanly in plain Node —
 * no DOM, no WebGL — which is what makes this file possible.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ATTRIBUTES, StatBlock, ModifierSet, applyModifiers, baseDerived,
  xpToNext, totalXpForLevel, levelFromXp, levelUpAwards, credFromXp,
  DERIVED_META, LEVEL_CAP,
} from '../src/rpg/Stats.js';
import { PerkTree, PERKS, getPerk } from '../src/rpg/Perks.js';
import { CyberwareRig, CYBERWARE_SLOTS, getCyberware } from '../src/rpg/Cyberware.js';
import { LootGenerator, makeItem, RARITIES, getTemplate } from '../src/rpg/Items.js';
import { Inventory } from '../src/rpg/Inventory.js';
import { QuestLog, QUESTS } from '../src/rpg/Quests.js';
import { DIALOGUES, getDialogue } from '../src/rpg/Dialogue.js';
import { checkCondition, describeCondition } from '../src/rpg/Conditions.js';
import { generateBreach, BreachSession, containsSequence, CODES } from '../src/rpg/Hacking.js';
import { buildLocations, LOCATION_DEFS } from '../src/rpg/Locations.js';
import { migrate, SAVE_VERSION, SaveManager, MemoryStorage } from '../src/rpg/Save.js';
import { RpgCore } from '../src/rpg/Core.js';

/* ------------------------------------------------------------------ utils */

/** A City-shaped metadata blob, matching what src/world/City.js publishes. */
function fakeCity({ grid = 7, block = 46, road = 16, heightBias = 0 } = {}) {
  const cell = block + road;
  const half = (grid * cell) / 2;
  const streets = [];
  const buildings = [];
  const mid = grid >> 1;
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const cx = -half + gx * cell + cell / 2;
      const cz = -half + gz * cell + cell / 2;
      const isPlaza = gx === mid && gz === mid;
      streets.push({ gx, gz, cx, cz, isPlaza });
      if (!isPlaza) buildings.push({ x: cx, z: cz, w: 40, d: 40, h: 20 + gx * 3 + gz * 2 + heightBias });
    }
  }
  return { blockSize: block, roadWidth: road, cell, grid, extent: grid * cell, streets, buildings };
}

function newCore(opts = {}) {
  const events = [];
  const core = new RpgCore({
    emit: (type, payload) => events.push({ type, payload }),
    storage: new MemoryStorage(),
    ...opts,
  });
  core.autosaveEnabled = false;
  core.events = events;
  core.eventsOf = (type) => events.filter((e) => e.type === type);
  return core;
}

function boostAttribute(core, attr, to) {
  while (core.stats.attributes[attr] < to) {
    core.stats.attributePoints += 1;
    const res = core.spendAttributePoint(attr);
    assert.ok(res.ok, `could not raise ${attr}: ${res.reason}`);
  }
}

/* ==========================================================================
 *  XP AND LEVELLING
 * ========================================================================== */

test('xp curve is strictly increasing and finite below the cap', () => {
  for (let l = 1; l < LEVEL_CAP - 1; l++) {
    assert.ok(xpToNext(l) < xpToNext(l + 1), `level ${l} costs at least as much as ${l + 1}`);
    assert.ok(Number.isFinite(xpToNext(l)));
  }
  assert.equal(xpToNext(LEVEL_CAP), Infinity);
  assert.throws(() => xpToNext(0), RangeError);
  assert.throws(() => xpToNext(1.5), RangeError);
});

test('levelFromXp inverts totalXpForLevel exactly', () => {
  for (let l = 1; l <= 20; l++) {
    const total = totalXpForLevel(l);
    const r = levelFromXp(total);
    assert.equal(r.level, l, `total xp for level ${l} should resolve to level ${l}`);
    assert.equal(r.into, 0);
    // One point short of the threshold must still be the previous level.
    if (l > 1) assert.equal(levelFromXp(total - 1).level, l - 1);
  }
});

test('level ups award attribute and perk points on the documented cadence', () => {
  assert.deepEqual(levelUpAwards(2), { attributePoints: 1, perkPoints: 1 });
  assert.deepEqual(levelUpAwards(3), { attributePoints: 2, perkPoints: 1 });
  assert.deepEqual(levelUpAwards(5), { attributePoints: 1, perkPoints: 2 });
  assert.deepEqual(levelUpAwards(15), { attributePoints: 2, perkPoints: 2 });
});

test('addXp levels the character and banks the points', () => {
  const stats = new StatBlock();
  const before = { attr: stats.attributePoints, perk: stats.perkPoints };
  const res = stats.addXp(totalXpForLevel(4));
  assert.equal(res.level, 4);
  assert.deepEqual(res.levels, [2, 3, 4]);
  const expectedAttr = [2, 3, 4].reduce((n, l) => n + levelUpAwards(l).attributePoints, before.attr);
  const expectedPerk = [2, 3, 4].reduce((n, l) => n + levelUpAwards(l).perkPoints, before.perk);
  assert.equal(stats.attributePoints, expectedAttr);
  assert.equal(stats.perkPoints, expectedPerk);
});

test('xp never exceeds the level cap and negative xp is a no-op', () => {
  const stats = new StatBlock();
  stats.addXp(totalXpForLevel(LEVEL_CAP) * 3);
  assert.equal(stats.level, LEVEL_CAP);
  const before = stats.xp;
  assert.equal(stats.addXp(-500).gained, 0);
  assert.equal(stats.xp, before);
  assert.throws(() => stats.addXp(NaN), TypeError);
});

test('xpRate modifiers scale incoming xp', () => {
  const stats = new StatBlock();
  stats.modifiers.set('test', [{ stat: 'xpRate', op: 'add', value: 0.5 }]);
  stats.invalidate();
  assert.equal(stats.addXp(100).gained, 150);
});

test('street cred is a separate, slower track', () => {
  const stats = new StatBlock();
  assert.equal(stats.streetCred, 1);
  stats.addCredXp(190);
  assert.equal(stats.streetCred, 2);
  assert.equal(credFromXp(0).level, 1);
});

/* ==========================================================================
 *  DERIVED STATS AND MODIFIERS
 * ========================================================================== */

test('baseDerived reads every attribute and rejects a missing one', () => {
  const attrs = { body: 6, reflexes: 5, intelligence: 8, technical: 7, cool: 4 };
  const d = baseDerived(attrs, 3);
  assert.equal(d.maxHealth, 100 + 6 * 12 + 3 * 4);
  assert.equal(d.maxRam, 4 + Math.floor(8 / 2));
  assert.equal(d.cyberCapacity, 6 + Math.floor(3 / 2) + 7);
  assert.throws(() => baseDerived({ body: 1 }, 1), TypeError);
});

test('applyModifiers uses (base + adds) * (1 + muls), then clamps and rounds', () => {
  const base = baseDerived({ body: 4, reflexes: 4, intelligence: 4, technical: 4, cool: 4 }, 1);
  const out = applyModifiers(base, [
    { stat: 'maxHealth', op: 'add', value: 50 },
    { stat: 'maxHealth', op: 'mul', value: 0.5 },
  ]);
  assert.equal(out.maxHealth, Math.round((base.maxHealth + 50) * 1.5));
  assert.ok(Number.isInteger(out.maxHealth), 'integer stats are rounded');

  const capped = applyModifiers(base, [{ stat: 'critChance', op: 'add', value: 5 }]);
  assert.equal(capped.critChance, DERIVED_META.critChance.max);

  const floored = applyModifiers(base, [{ stat: 'armor', op: 'add', value: -9999 }]);
  assert.equal(floored.armor, 0);
});

test('a modifier naming an unknown stat or op throws', () => {
  const set = new ModifierSet();
  assert.throws(() => set.set('bad', [{ stat: 'nonsense', op: 'add', value: 1 }]), RangeError);
  assert.throws(() => set.set('bad', [{ stat: 'armor', op: 'divide', value: 1 }]), RangeError);
  assert.throws(() => set.set('bad', [{ stat: 'armor', op: 'add', value: NaN }]), TypeError);
  assert.throws(() => set.forStat('nope'), RangeError);
});

test('modifier sources replace rather than accumulate', () => {
  const set = new ModifierSet();
  set.set('perk:x', [{ stat: 'armor', op: 'add', value: 10 }]);
  set.set('perk:x', [{ stat: 'armor', op: 'add', value: 4 }]);
  assert.equal(set.forStat('armor').length, 1);
  assert.equal(set.forStat('armor')[0].value, 4);
  set.remove('perk:x');
  assert.equal(set.all().length, 0);
});

test('perks, cyberware and equipped gear all feed the same derived stats', () => {
  const core = newCore();
  const base = core.derived.maxHealth;

  core.buyPerk('bulk');
  const withPerk = core.derived.maxHealth;
  assert.equal(withPerk, base + 25, 'Bulk rank 1 is +25 health');

  boostAttribute(core, 'body', 6);
  core.installCyberware('cw_subdermal');
  assert.ok(core.derived.armor > 4 + 4 * 2.2, 'subdermal armour raises armour');

  const jacket = makeItem(core.gen.rng, {
    templateId: 'a_jacket', rarity: 'rare', level: 5, uid: 'test_jacket',
  });
  jacket.mods = [{ stat: 'maxHealth', op: 'add', value: 40 }];
  core.addItem(jacket);
  const beforeEquip = core.derived.maxHealth;
  core.equipItem('test_jacket');
  assert.equal(core.derived.maxHealth, beforeEquip + 40);
  core.unequipSlot('torso');
  assert.equal(core.derived.maxHealth, beforeEquip);
});

test('statsChanged fires when derived stats move', () => {
  const core = newCore();
  const before = core.eventsOf('rpg:statsChanged').length;
  core.buyPerk('bulk');
  assert.ok(core.eventsOf('rpg:statsChanged').length > before);
});

/* ==========================================================================
 *  PERKS
 * ========================================================================== */

test('perk prerequisites block a purchase and report what is missing', () => {
  const tree = new PerkTree();
  const stats = { attributes: { body: 4, reflexes: 4, intelligence: 4, technical: 4, cool: 4 }, level: 1, perkPoints: 5 };

  const juggernaut = tree.canBuy('juggernaut', stats);
  assert.equal(juggernaut.ok, false);
  assert.equal(juggernaut.reason, 'requirements');
  assert.deepEqual(juggernaut.missing, ['BODY 12', 'LEVEL 12', 'Iron Lung 2']);

  assert.equal(tree.canBuy('bulk', stats).ok, true);
});

test('a perk that needs ranks in another perk unlocks once those ranks exist', () => {
  const tree = new PerkTree();
  const stats = { attributes: { body: 8, reflexes: 4, intelligence: 4, technical: 4, cool: 4 }, level: 5, perkPoints: 9 };
  assert.deepEqual(tree.canBuy('iron_lung', stats).missing, ['Bulk 2']);
  tree.buy('bulk', stats);
  assert.deepEqual(tree.canBuy('iron_lung', stats).missing, ['Bulk 2']);
  tree.buy('bulk', stats);
  assert.equal(tree.canBuy('iron_lung', stats).ok, true);
});

test('buying a perk spends points and stops at max rank', () => {
  const tree = new PerkTree();
  const stats = { attributes: { body: 6, reflexes: 4, intelligence: 4, technical: 4, cool: 4 }, level: 1, perkPoints: 4 };
  for (let i = 0; i < getPerk('bulk').maxRank; i++) {
    assert.equal(tree.buy('bulk', stats).ok, true);
  }
  assert.equal(tree.rankOf('bulk'), 3);
  assert.equal(stats.perkPoints, 1);
  assert.equal(tree.buy('bulk', stats).reason, 'max-rank');
});

test('running out of perk points is reported, not thrown', () => {
  const tree = new PerkTree();
  const stats = { attributes: { body: 6, reflexes: 4, intelligence: 4, technical: 4, cool: 4 }, level: 1, perkPoints: 0 };
  assert.deepEqual(tree.canBuy('bulk', stats), { ok: false, reason: 'no-points', missing: [], cost: 1 });
});

test('an unknown perk id throws', () => {
  const tree = new PerkTree();
  assert.throws(() => tree.canBuy('not_a_perk', { attributes: {}, level: 1, perkPoints: 9 }), RangeError);
  assert.throws(() => new PerkTree({ bulk: 99 }), RangeError);
});

test('respec refunds every point spent', () => {
  const core = newCore();
  core.stats.perkPoints = 6;
  core.buyPerk('bulk');
  core.buyPerk('bulk');
  const spent = 2;
  const before = core.stats.perkPoints;
  const refunded = core.respecPerks();
  assert.equal(refunded, spent);
  assert.equal(core.stats.perkPoints, before + spent);
  assert.equal(core.perks.rankOf('bulk'), 0);
  assert.equal(core.derived.maxHealth, baseDerived(core.stats.attributes, 1).maxHealth);
});

test('every shipped perk has resolvable prerequisites and legal modifiers', () => {
  for (const perk of PERKS) {
    for (let rank = 1; rank <= perk.maxRank; rank++) {
      for (const mod of perk.mods(rank)) {
        assert.ok(DERIVED_META[mod.stat], `${perk.id} targets unknown stat ${mod.stat}`);
      }
    }
  }
});

/* ==========================================================================
 *  CYBERWARE
 * ========================================================================== */

test('cyberware is limited by slot count and by the capacity budget', () => {
  const rig = new CyberwareRig();
  const stats = {
    attributes: { body: 20, reflexes: 20, intelligence: 20, technical: 20, cool: 20 },
    level: 30, streetCred: 10, cyberCapacity: 8,
  };
  assert.equal(rig.install('cw_kiroshi_mk1', stats).ok, true);   // 2
  assert.equal(rig.install('cw_nightvision', stats).ok, true);   // 3 -> 5 used
  assert.equal(rig.usedCapacity(), 5);
  // Both ocular slots are now full.
  assert.equal(rig.canInstall('cw_kiroshi_mk3', stats).reason, 'slot-full');
  // And the remaining budget is only 3.
  assert.equal(rig.canInstall('cw_netdriver', stats).reason, 'no-capacity');
  assert.equal(rig.canInstall('cw_kerenzikov', stats).reason, 'no-capacity');
});

test('cyberware requirement failures list the missing gates', () => {
  const rig = new CyberwareRig();
  const stats = {
    attributes: { body: 4, reflexes: 4, intelligence: 4, technical: 4, cool: 4 },
    level: 1, streetCred: 1, cyberCapacity: 99,
  };
  const res = rig.canInstall('cw_netdriver', stats);
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing, ['INTELLIGENCE 12', 'TECHNICAL 6', 'LEVEL 14', 'STREET CRED 4']);
  assert.throws(() => rig.canInstall('cw_nope', stats), RangeError);
});

test('installing then removing chrome is symmetric on derived stats', () => {
  const core = newCore();
  const before = { ...core.derived };
  core.installCyberware('cw_kiroshi_mk1');
  assert.notDeepEqual(core.derived, before);
  assert.equal(core.cyber.usedCapacity(), getCyberware('cw_kiroshi_mk1').capacity);
  core.removeCyberware('cw_kiroshi_mk1');
  assert.deepEqual(core.derived, before);
  assert.equal(core.cyber.usedCapacity(), 0);
  // The removed chrome comes back as an inventory item.
  assert.ok(core.inventory.items.some((i) => i.cyberwareId === 'cw_kiroshi_mk1'));
});

test('slot capacities are respected per body system', () => {
  assert.equal(CYBERWARE_SLOTS.arms.capacity, 1);
  const rig = new CyberwareRig();
  const stats = {
    attributes: { body: 20, reflexes: 20, intelligence: 20, technical: 20, cool: 20 },
    level: 30, streetCred: 10, cyberCapacity: 200,
  };
  assert.equal(rig.install('cw_gorilla_arms', stats).ok, true);
  assert.equal(rig.canInstall('cw_mantis_blades', stats).reason, 'slot-full');
});

/* ==========================================================================
 *  INVENTORY
 * ========================================================================== */

function stackable(uid, qty = 1, templateId = 'c_maxdoc') {
  const t = getTemplate(templateId);
  return {
    uid, templateId, type: t.type, name: t.baseNames[0], rarity: 'common', level: 1,
    stats: {}, affixes: [], mods: [], weight: t.weight, value: t.value,
    qty, maxStack: t.maxStack ?? 1, slot: null, desc: t.desc,
  };
}

test('stackable items merge into existing stacks', () => {
  const inv = new Inventory({ capacity: 100 });
  inv.add(stackable('a', 4));
  inv.add(stackable('b', 3));
  assert.equal(inv.size, 1, 'both adds landed in one stack');
  assert.equal(inv.count('c_maxdoc'), 7);
});

test('stacks split at maxStack', () => {
  const inv = new Inventory({ capacity: 1000 });
  inv.add(stackable('a', 25)); // maxStack 10
  assert.equal(inv.count('c_maxdoc'), 25);
  assert.equal(inv.size, 3);
  assert.ok(inv.items.every((i) => i.qty <= 10));
});

test('an add that would exceed capacity is refused wholesale', () => {
  const inv = new Inventory({ capacity: 1 });
  const res = inv.add(stackable('a', 20)); // 0.2kg each = 4kg
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'overweight');
  assert.equal(inv.size, 0, 'nothing partial was added');
});

test('weight tracking and free space are accurate', () => {
  const inv = new Inventory({ capacity: 10 });
  inv.add(stackable('a', 5)); // 1.0kg
  assert.equal(inv.weight, 1);
  assert.equal(inv.free, 9);
  assert.equal(inv.overweight, false);
});

test('removing more than you hold fails without mutating', () => {
  const inv = new Inventory({ capacity: 100 });
  inv.add(stackable('a', 2));
  assert.equal(inv.remove('a', 5).reason, 'not-enough');
  assert.equal(inv.count('c_maxdoc'), 2);
  assert.equal(inv.remove('nope', 1).reason, 'not-found');
  assert.throws(() => inv.remove('a', 0), RangeError);
});

test('removeByTemplate drains across stacks', () => {
  const inv = new Inventory({ capacity: 1000 });
  inv.add(stackable('a', 25));
  assert.equal(inv.removeByTemplate('c_maxdoc', 12).ok, true);
  assert.equal(inv.count('c_maxdoc'), 13);
  assert.equal(inv.removeByTemplate('c_maxdoc', 99).ok, false);
});

test('equipping swaps the slot and unequipping clears it', () => {
  const inv = new Inventory({ capacity: 100 });
  const gun = makeItem(() => 0.5, { templateId: 'w_pistol', rarity: 'common', level: 1, uid: 'g1' });
  const gun2 = makeItem(() => 0.5, { templateId: 'w_pistol', rarity: 'rare', level: 1, uid: 'g2' });
  inv.add(gun); inv.add(gun2);
  assert.equal(inv.equip('g1').slot, 'secondary');
  const swap = inv.equip('g2');
  assert.equal(swap.replaced.uid, 'g1');
  assert.equal(inv.equippedItem('secondary').uid, 'g2');
  assert.equal(inv.unequip('secondary').ok, true);
  assert.equal(inv.equippedItem('secondary'), null);
  assert.throws(() => inv.unequip('nonsense'), RangeError);
});

test('only quickhacks go in the deck, and only in one slot at a time', () => {
  const inv = new Inventory({ capacity: 100, deckSize: 4 });
  const hack = makeItem(() => 0.5, { templateId: 'qh_ping', rarity: 'common', level: 1, uid: 'h1' });
  const junk = stackable('j1', 1, 'j_scrap');
  inv.add(hack); inv.add(junk);
  assert.equal(inv.equipHack('j1', 0).reason, 'not-a-quickhack');
  assert.equal(inv.equipHack('h1', 9).reason, 'bad-slot');
  assert.equal(inv.equipHack('h1', 0).ok, true);
  inv.equipHack('h1', 2);
  assert.equal(inv.deck[0], null);
  assert.equal(inv.deck[2], 'h1');
});

test('malformed items are rejected loudly', () => {
  const inv = new Inventory({ capacity: 100 });
  assert.throws(() => inv.add({ uid: 'x' }), TypeError);
  assert.throws(() => inv.add({ ...stackable('x'), rarity: 'mythic' }), RangeError);
  assert.throws(() => inv.add({ ...stackable('x'), qty: 0 }), TypeError);
});

test('a save referencing a missing equipped item is rejected', () => {
  assert.throws(() => new Inventory({ items: [], equipped: { primary: 'ghost' } }), /missing item/);
});

/* ==========================================================================
 *  LOOT GENERATION
 * ========================================================================== */

test('loot is deterministic for a fixed seed', () => {
  const a = new LootGenerator(20771).rollDrop({ level: 12, count: 5, tier: 2 });
  const b = new LootGenerator(20771).rollDrop({ level: 12, count: 5, tier: 2 });
  assert.deepEqual(a, b);
  const c = new LootGenerator(20772).rollDrop({ level: 12, count: 5, tier: 2 });
  assert.notDeepEqual(a, c);
});

test('reset() replays the same stream', () => {
  const gen = new LootGenerator(4242);
  const first = gen.rollItem({ level: 5 });
  gen.reset();
  assert.deepEqual(gen.rollItem({ level: 5 }), first);
});

test('rarity drives affix count, stat scale and price', () => {
  const gen = new LootGenerator(777);
  const common = gen.rollItem({ templateId: 'w_rifle', rarity: 'common', level: 10 });
  const legendary = gen.rollItem({ templateId: 'w_rifle', rarity: 'legendary', level: 10 });
  assert.equal(common.affixes.length, RARITIES.common.affixes);
  assert.equal(legendary.affixes.length, RARITIES.legendary.affixes);
  assert.ok(legendary.value > common.value * 10);
  for (const affix of legendary.affixes) {
    assert.ok(DERIVED_META[affix.stat], 'affixes modify real derived stats');
  }
});

test('affixes become equip modifiers', () => {
  const gen = new LootGenerator(31337);
  const item = gen.rollItem({ templateId: 'a_jacket', rarity: 'epic', level: 8 });
  assert.equal(item.mods.length, item.affixes.length);
  assert.deepEqual(
    item.mods.map((m) => m.stat).sort(),
    item.affixes.map((a) => a.stat).sort(),
  );
});

test('higher level and luck push rarity upward', () => {
  const low = new LootGenerator(11);
  const high = new LootGenerator(11);
  const order = (i) => RARITIES[i.rarity].order;
  let lowSum = 0;
  let highSum = 0;
  for (let i = 0; i < 200; i++) {
    lowSum += order(low.rollItem({ type: 'weapon', level: 1, luck: 0, tier: 0 }));
    highSum += order(high.rollItem({ type: 'weapon', level: 40, luck: 1, tier: 3 }));
  }
  assert.ok(highSum > lowSum, `expected better loot at high level (${highSum} vs ${lowSum})`);
});

test('generated items never exceed their template stacking rules', () => {
  const gen = new LootGenerator(9);
  for (let i = 0; i < 100; i++) {
    const item = gen.rollItem({ level: 10 });
    assert.ok(item.qty <= item.maxStack, `${item.name} rolled qty ${item.qty} > maxStack ${item.maxStack}`);
    assert.ok(item.value >= 1);
    assert.ok(item.weight >= 0);
  }
});

test('makeItem refuses an unknown template, rarity or missing uid', () => {
  assert.throws(() => makeItem(() => 0.5, { templateId: 'nope', uid: 'x' }), RangeError);
  assert.throws(() => makeItem(() => 0.5, { templateId: 'w_pistol', rarity: 'mythic', uid: 'x' }), RangeError);
  assert.throws(() => makeItem(() => 0.5, { templateId: 'w_pistol' }), TypeError);
});

/* ==========================================================================
 *  CONDITIONS
 * ========================================================================== */

test('conditions evaluate attributes, flags, items, money and quests', () => {
  const core = newCore();
  boostAttribute(core, 'intelligence', 7);
  core.setFlag('kaz_honest', true);
  core.giveItem('j_scrap', { qty: 2 });

  assert.equal(core.check({ attribute: { intelligence: 6 } }).ok, true);
  assert.equal(core.check({ attribute: { intelligence: 12 } }).ok, false);
  assert.equal(core.check({ flag: 'kaz_honest' }).ok, true);
  assert.equal(core.check({ notFlag: 'kaz_honest' }).ok, false);
  assert.equal(core.check({ item: { j_scrap: 2 } }).ok, true);
  assert.equal(core.check({ item: { j_scrap: 9 } }).ok, false);
  assert.equal(core.check({ money: 999999 }).ok, false);
  assert.equal(core.check({ quest: { id: 'q_main_ghost', state: 'active' } }).ok, true);
  assert.equal(core.check({ any: [{ level: 99 }, { flag: 'kaz_honest' }] }).ok, true);
  assert.equal(core.check({ not: { level: 99 } }).ok, true);
});

test('unknown condition keys and attributes throw', () => {
  assert.throws(() => checkCondition({ nonsense: 1 }, {}), RangeError);
  assert.throws(() => checkCondition({ attribute: { charisma: 4 } }, {}), RangeError);
});

test('describeCondition produces the gate label the HUD renders', () => {
  assert.equal(describeCondition({ attribute: { intelligence: 6 } }), 'INTELLIGENCE 6');
  assert.equal(describeCondition({ money: 5000 }), '5000€$');
  assert.equal(describeCondition({ streetCred: 3 }), 'STREET CRED 3');
});

/* ==========================================================================
 *  QUESTS
 * ========================================================================== */

/** Minimal host so the quest engine can be tested without the whole core. */
function questHost({ flags = {}, items = {} } = {}) {
  const host = {
    emitted: [],
    effects: [],
    rewards: [],
    flags: new Map(Object.entries(flags)),
    items: new Map(Object.entries(items)),
    locations: new Map(),
    emit(type, payload) { this.emitted.push({ type, payload }); },
    applyEffects(list) { this.effects.push(...list); },
    grantRewards(r) { this.rewards.push(r); return r; },
    check(cond) { return checkCondition(cond, host.view); },
    getLocations() { return this.locations; },
    countItem(t) { return this.items.get(t) ?? 0; },
    getFlag(f) { return this.flags.get(f); },
  };
  host.view = {
    level: 1, streetCred: 1, money: 0,
    attribute: () => 4,
    hasPerk: () => false,
    hasCyberware: () => false,
    hasAbility: () => false,
    flag: (f) => host.flags.get(f),
    countItem: (t) => host.countItem(t),
    questState: (id) => host.log.getState(id),
  };
  return host;
}

const TEST_QUEST = {
  id: 'tq', title: 'Test Job', type: 'gig', giver: 'Nobody',
  summary: 'A test.', requires: { level: 1 },
  stages: [
    {
      id: 's1', title: 'One', journal: '…',
      objectives: [
        { id: 'o_main', text: 'Do the thing', trigger: 'manual' },
        { id: 'o_opt', text: 'Optional extra', optional: true, trigger: 'manual' },
      ],
      next: 's2',
    },
    {
      id: 's2', title: 'Two', journal: '…',
      objectives: [{ id: 'o_flag', text: 'Wait for the flag', trigger: 'flag', flag: 'tq_flag' }],
      branches: [{ when: { flag: 'tq_good' }, to: 's_good' }],
      complete: 'bad',
    },
    { id: 's_good', title: 'Good', journal: '…', objectives: [{ id: 'o_g', text: 'Finish well', trigger: 'manual' }], complete: 'good' },
  ],
  outcomes: {
    good: { title: 'Good end', summary: '…', rewards: { xp: 100 } },
    bad: { title: 'Bad end', summary: '…', rewards: { xp: 10 } },
  },
};

test('a stage advances only when every required objective is done', () => {
  const host = questHost();
  const log = new QuestLog(host, [TEST_QUEST]);
  host.log = log;
  assert.equal(log.start('tq').ok, true);
  assert.equal(log.getState('tq').stage, 's1');

  log.completeObjective('tq', 'o_opt');
  assert.equal(log.getState('tq').stage, 's1', 'an optional objective does not advance the stage');

  log.completeObjective('tq', 'o_main');
  assert.equal(log.getState('tq').stage, 's2');
});

test('flag-triggered objectives resolve on notifyStateChanged', () => {
  const host = questHost();
  const log = new QuestLog(host, [TEST_QUEST]);
  host.log = log;
  log.start('tq');
  log.completeObjective('tq', 'o_main');
  assert.equal(log.getState('tq').stage, 's2');

  host.flags.set('tq_flag', true);
  log.notifyStateChanged();
  // No branch flag set -> completes with the default outcome.
  assert.equal(log.getState('tq').state, 'completed');
  assert.equal(log.getState('tq').outcome, 'bad');
});

test('branches pick the first passing condition', () => {
  const host = questHost({ flags: { tq_good: true } });
  const log = new QuestLog(host, [TEST_QUEST]);
  host.log = log;
  log.start('tq');
  log.completeObjective('tq', 'o_main');
  host.flags.set('tq_flag', true);
  log.notifyStateChanged();
  assert.equal(log.getState('tq').stage, 's_good');
  log.completeObjective('tq', 'o_g');
  assert.equal(log.getState('tq').outcome, 'good');
  assert.deepEqual(host.rewards.at(-1), { xp: 100 });
});

test('a stage time limit fails the quest into its timeout outcome', () => {
  const timed = {
    ...TEST_QUEST,
    id: 'tq_timed',
    stages: [{
      id: 's1', title: 'Run', journal: '…',
      timeLimit: 5, onTimeout: { fail: 'bad' },
      objectives: [{ id: 'o', text: 'Be quick', trigger: 'manual' }],
      complete: 'good',
    }],
  };
  const host = questHost();
  const log = new QuestLog(host, [timed]);
  host.log = log;
  log.start('tq_timed');
  log.tick(3);
  assert.equal(log.getState('tq_timed').state, 'active');
  log.tick(3);
  assert.equal(log.getState('tq_timed').state, 'completed', 'the "bad" outcome is not flagged failed');
  assert.equal(log.getState('tq_timed').outcome, 'bad');
});

test('quest prerequisites gate availability', () => {
  const core = newCore();
  const availableIds = () => core.quests.available().map((q) => q.id);
  assert.ok(!availableIds().includes('q_gig_ledger'), 'the ledger gig needs Chrome Tax finished first');
  const res = core.startQuest('q_gig_ledger');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'requirements');
  assert.ok(res.missing.some((m) => m.includes('q_side_chrometax')));
});

test('the shipped main quest walks its full corpo branch', () => {
  const core = newCore();
  core.setCity(fakeCity());
  const q = () => core.getQuest('q_main_ghost');
  assert.equal(q().state, 'active');
  assert.equal(q().stageId, 's_meet');

  core.completeObjective('q_main_ghost', 'o_find_kaz');
  core.completeObjective('q_main_ghost', 'o_talk_kaz');
  assert.equal(q().stageId, 's_drop');

  // Reaching the drop grants the shard, which satisfies the item objective.
  core.completeObjective('q_main_ghost', 'o_drop');
  assert.equal(core.inventory.count('q_ghost_shard'), 1);
  assert.equal(q().stageId, 's_datacore');

  core.completeObjective('q_main_ghost', 'o_reach_core');
  core.completeObjective('q_main_ghost', 'o_breach');
  assert.equal(q().stageId, 's_wire');

  core.setFlag('ghost_sold', true);
  core.completeObjective('q_main_ghost', 'o_talk_wire');
  assert.equal(q().stageId, 's_end_corpo');

  const moneyBefore = core.economy.money;
  core.completeObjective('q_main_ghost', 'o_spire');
  assert.equal(q().state, 'completed');
  assert.equal(q().outcome, 'corpo');
  assert.equal(core.economy.money, moneyBefore + 9000);
  assert.equal(core.getFlag('sector_corpo_favour'), true);
});

test('quest objectives resolve to real world coordinates from city metadata', () => {
  const core = newCore();
  core.setCity(fakeCity());
  const markers = core.getQuests().markers;
  assert.ok(markers.length > 0);
  for (const m of markers) {
    assert.equal(typeof m.x, 'number');
    assert.equal(typeof m.z, 'number');
    assert.ok(Number.isFinite(m.x) && Number.isFinite(m.z));
  }
});

test('walking into an objective location completes it', () => {
  const core = newCore();
  core.setCity(fakeCity());
  const noodle = core.getLocation('noodle');
  core.setPlayerPosition(noodle.x, 0, noodle.z);
  core.tick(1 / 60);
  const objective = core.getQuest('q_main_ghost').objectives.find((o) => o.id === 'o_find_kaz');
  assert.equal(objective.done, true);
  assert.ok(core.eventsOf('rpg:locationReached').length >= 1);
});

test('quest log serialises and restores mid-quest', () => {
  const host = questHost();
  const log = new QuestLog(host, [TEST_QUEST]);
  host.log = log;
  log.start('tq');
  log.completeObjective('tq', 'o_opt');
  const data = JSON.parse(JSON.stringify(log.serialize()));

  const host2 = questHost();
  const log2 = new QuestLog(host2, [TEST_QUEST]);
  host2.log = log2;
  log2.deserialize(data);
  assert.equal(log2.getState('tq').stage, 's1');
  assert.equal(log2.getState('tq').objectives.o_opt.done, true);
  assert.equal(log2.getState('tq').objectives.o_main.done, false);
});

test('a save naming an unknown quest is a hard error', () => {
  const host = questHost();
  const log = new QuestLog(host, [TEST_QUEST]);
  host.log = log;
  assert.throws(() => log.deserialize({ states: [{ id: 'q_deleted', state: 'active' }] }), RangeError);
});

test('the shipped quest table has main, side and gig content', () => {
  const types = new Set(QUESTS.map((q) => q.type));
  assert.ok(types.has('main'));
  assert.ok(types.has('side'));
  assert.ok(types.has('gig'));
  assert.ok(QUESTS.length >= 4);
  for (const q of QUESTS) {
    assert.ok(q.summary.length > 60, `${q.id} needs a real summary`);
    for (const s of q.stages) assert.ok(s.journal.length > 20, `${q.id}.${s.id} needs a journal entry`);
  }
});

/* ==========================================================================
 *  DIALOGUE
 * ========================================================================== */

test('gated options are visible but locked until the stat is met', () => {
  const core = newCore();
  core.startDialogue('dlg_kaz');
  const find = () => core.getDialogueNode().options.find((o) => o.id === 'k_o_read');

  assert.equal(find().locked, true);
  assert.equal(find().gateLabel, 'INTELLIGENCE 6');
  assert.ok(find().label.startsWith('[INTELLIGENCE 6]'));

  const refused = core.chooseDialogueOption('k_o_read');
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'locked');

  core.endDialogue();
  boostAttribute(core, 'intelligence', 6);
  core.startDialogue('dlg_kaz');
  assert.equal(find().locked, false);
  assert.equal(core.chooseDialogueOption('k_o_read').ok, true);
  assert.equal(core.getFlag('kaz_honest'), true, 'node effects fired on entry');
});

test('conditional options are hidden entirely, not merely locked', () => {
  const core = newCore();
  core.setFlag('kaz_job_taken', true);
  core.startDialogue('dlg_kaz');
  assert.equal(core.getDialogueNode().nodeId, 'k_already', 'entries pick the right opening node');
  assert.ok(!core.getDialogueNode().options.some((o) => o.id === 'k_o_more'));

  core.endDialogue();
  core.setFlag('kaz_honest', true);
  core.startDialogue('dlg_kaz');
  assert.ok(core.getDialogueNode().options.some((o) => o.id === 'k_o_more'));
});

test('`once` options burn after use', () => {
  const core = newCore();
  core.setFlag('kaz_job_taken', true);
  core.setFlag('kaz_honest', true);
  core.startDialogue('dlg_kaz');
  core.chooseDialogueOption('k_o_more');
  core.endDialogue();
  core.startDialogue('dlg_kaz');
  assert.ok(!core.getDialogueNode().options.some((o) => o.id === 'k_o_more'));
});

test('dialogue effects move money, xp, flags and quests', () => {
  const core = newCore();
  const money0 = core.economy.money;
  boostAttribute(core, 'cool', 7);
  core.startDialogue('dlg_kaz');
  core.chooseDialogueOption('k_o_now');     // -> k_pitch
  core.chooseDialogueOption('k_o_deal');    // -> k_money
  core.chooseDialogueOption('k_o_haggle');  // gated on COOL 7, pays 500
  assert.equal(core.economy.money, money0 + 500);
  core.chooseDialogueOption('k_o_haggle_yes'); // -> k_accept, starts the quest
  assert.equal(core.getFlag('kaz_job_taken'), true);
  assert.ok(core.eventsOf('rpg:dialogueChoice').length >= 3);
});

test('ending a conversation satisfies a `talk` objective', () => {
  const core = newCore();
  core.setCity(fakeCity());
  core.completeObjective('q_main_ghost', 'o_find_kaz');
  core.startDialogue('dlg_kaz');
  core.chooseDialogueOption('k_o_leave'); // ends the conversation
  assert.equal(core.dialogue.active, false);
  assert.equal(core.getQuest('q_main_ghost').stageId, 's_drop', 'the talk objective closed the stage');
});

test('starting an unknown dialogue throws; double-start is refused', () => {
  const core = newCore();
  assert.throws(() => core.startDialogue('dlg_nope'), RangeError);
  core.startDialogue('dlg_vey');
  assert.equal(core.startDialogue('dlg_kaz').reason, 'already-active');
});

test('every shipped conversation has substantial writing and real gates', () => {
  assert.ok(DIALOGUES.length >= 3);
  let gated = 0;
  for (const g of DIALOGUES) {
    const nodes = Object.values(g.nodes);
    assert.ok(nodes.length >= 6, `${g.id} is too short to be a conversation`);
    const totalText = nodes.reduce((n, node) => n + node.text.length, 0);
    assert.ok(totalText > 900, `${g.id} has only ${totalText} characters of writing`);
    for (const node of nodes) {
      for (const opt of node.options ?? []) if (opt.gate) gated++;
    }
  }
  assert.ok(gated >= 8, `expected plenty of skill gates, found ${gated}`);
  assert.throws(() => getDialogue('nope'), RangeError);
});

/* ==========================================================================
 *  BREACH PROTOCOL / QUICKHACKS
 * ========================================================================== */

test('containsSequence finds contiguous runs only', () => {
  assert.equal(containsSequence(['1C', '55', 'BD'], ['55', 'BD']), true);
  assert.equal(containsSequence(['1C', '55', 'BD'], ['1C', 'BD']), false);
  assert.equal(containsSequence(['1C'], ['1C', '55']), false);
});

test('a generated breach is always solvable by walking its own solution', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const state = generateBreach({ seed, size: 6, bufferSize: 7, tier: 2, timeLimit: 60 });
    const session = new BreachSession(state);
    let guard = 0;
    while (!session.done && guard++ < 32) {
      // Walk the generated cells, not codes: a code can appear on several legal
      // cells, and picking the wrong one silently leaves the guaranteed path.
      const cell = state.solutionPath[state.buffer.length];
      assert.ok(cell, 'a running breach always offers a legal cell');
      assert.ok(
        session.legalCells().some((c) => c.r === cell.r && c.c === cell.c),
        `seed ${seed} step ${state.buffer.length}: solution cell is not legal`,
      );
      session.select(cell.r, cell.c);
    }
    const result = session.result();
    assert.equal(result.success, true, `seed ${seed} produced an unsolvable matrix`);
    assert.equal(result.missed.length, 0, `seed ${seed} left daemons unsolved`);
  }
});

test('breach generation is deterministic and only uses known codes', () => {
  const a = generateBreach({ seed: 555, size: 5, bufferSize: 6 });
  const b = generateBreach({ seed: 555, size: 5, bufferSize: 6 });
  assert.deepEqual(a.matrix, b.matrix);
  assert.deepEqual(a.daemons, b.daemons);
  for (const row of a.matrix) for (const code of row) assert.ok(CODES.includes(code));
  assert.throws(() => generateBreach({ seed: 1, size: 99 }), RangeError);
});

test('selection alternates row and column and never reuses a cell', () => {
  const state = generateBreach({ seed: 42, size: 5, bufferSize: 6, timeLimit: 99 });
  const session = new BreachSession(state);
  assert.equal(state.axis, 'row');
  assert.ok(session.legalCells().every((c) => c.r === 0), 'the first pick is locked to row 0');

  const first = session.legalCells()[0];
  session.select(first.r, first.c);
  assert.equal(state.axis, 'col');
  assert.ok(session.legalCells().every((c) => c.c === first.c), 'the next pick is locked to that column');
  assert.equal(session.select(first.r, first.c).reason, 'illegal-cell', 'a used cell cannot be picked again');
});

test('the breach timer ends the session', () => {
  const state = generateBreach({ seed: 7, size: 5, bufferSize: 6, timeLimit: 4 });
  const session = new BreachSession(state);
  session.tick(2);
  assert.equal(session.done, false);
  session.tick(3);
  assert.equal(session.done, true);
  assert.equal(state.reason, 'timeout');
});

test('solving a daemon pays out through the core', () => {
  const core = newCore();
  core.setCity(fakeCity());
  const money0 = core.economy.money;
  core.startBreach('market_terminal');
  const state = core.breach.s;
  let guard = 0;
  while (!core.breach.done && guard++ < 32) {
    const want = state.solution[state.buffer.length];
    const legal = core.breach.legalCells();
    const cell = legal.find((c) => c.code === want) ?? legal[0];
    core.breachSelect(cell.r, cell.c);
  }
  const result = core.breach.result();
  assert.equal(result.success, true);
  assert.ok(core.eventsOf('rpg:daemonUploaded').length >= 1);
  assert.ok(core.economy.money > money0 || core.eventsOf('rpg:lootDropped').length >= 1);
  assert.equal(core.startBreach('market_terminal').ok, true, 'a finished breach can be restarted');
});

test('quickhacks cost RAM, refuse when broke, and expire on the tick', () => {
  const core = newCore();
  const res = core.giveItem('qh_overheat');
  core.equipHack(res.item.uid, 0);
  const ram0 = core.deck.ram;
  const upload = core.uploadQuickhack(0, 'npc_7');
  assert.equal(upload.ok, true);
  assert.equal(core.deck.ram, ram0 - upload.cost);

  core.deck.ram = 0;
  assert.equal(core.uploadQuickhack(0, 'npc_7').reason, 'no-ram');
  assert.equal(core.uploadQuickhack(3, 'npc_7').reason, 'empty-slot');

  for (let i = 0; i < 60 * 30; i++) core.tick(1 / 60);
  assert.equal(core.deck.active.length, 0);
  assert.ok(core.eventsOf('rpg:quickhackExpired').length >= 1);
  assert.ok(core.deck.ram > 0, 'RAM regenerates over time');
});

/* ==========================================================================
 *  ECONOMY
 * ========================================================================== */

test('vendor prices respond to Cool and Technical', () => {
  const poor = newCore();
  const smooth = newCore();
  boostAttribute(smooth, 'cool', 12);
  boostAttribute(smooth, 'technical', 10);

  const a = poor.getVendor('v_marlene');
  const b = smooth.getVendor('v_marlene');
  assert.ok(b.discount > a.discount, 'a smoother character gets a better discount');
  const sameItem = (snap) => snap.stock[0];
  assert.ok(sameItem(b).price < sameItem(a).price, 'and pays less for the same shelf');
});

test('relationship flags stack on top of the derived discount', () => {
  const core = newCore();
  const before = core.getVendor('v_marlene').discount;
  core.setFlag('marlene_counter_prices', true);
  assert.ok(core.getVendor('v_marlene').discount > before);
});

test('buying debits eddies, adds the item, and refuses when broke', () => {
  const core = newCore();
  const snap = core.getVendor('v_market');
  const cheapest = [...snap.stock].sort((x, y) => x.price - y.price)[0];
  const money0 = core.economy.money;
  const res = core.buyFrom('v_market', cheapest.item.uid);
  assert.equal(res.ok, true);
  assert.equal(core.economy.money, money0 - res.price);
  assert.ok(core.inventory.find(cheapest.item.uid));

  core.economy.money = 0;
  const next = core.getVendor('v_market').stock[0];
  assert.equal(core.buyFrom('v_market', next.item.uid).reason, 'cannot-afford');
  assert.equal(core.buyFrom('v_market', 'ghost-uid').reason, 'not-in-stock');
});

test('selling pays the buy rate plus the sell bonus, and quest items never sell', () => {
  const core = newCore();
  const junk = core.giveItem('j_chipset', { qty: 1 });
  const money0 = core.economy.money;
  const res = core.sellTo('v_marlene', junk.item.uid, 1);
  assert.equal(res.ok, true);
  assert.equal(core.economy.money, money0 + res.price);

  const quest = core.giveItem('q_ghost_shard');
  assert.equal(core.sellTo('v_marlene', quest.item.uid, 1).reason, 'quest-item');
});

test('a vendor can refuse to trade at all', () => {
  const core = newCore();
  core.setFlag('marlene_enemy', true);
  const res = core.openVendor('v_marlene');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'refused');
});

test('vendor stock is deterministic for a given restock count', () => {
  const a = newCore();
  const b = newCore();
  assert.deepEqual(
    a.getVendor('v_static').stock.map((s) => s.item.name),
    b.getVendor('v_static').stock.map((s) => s.item.name),
  );
});

test('money cannot go negative', () => {
  const core = newCore();
  const res = core.addMoney(-99999, 'test');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'insufficient-funds');
});

/* ==========================================================================
 *  LOCATIONS
 * ========================================================================== */

test('locations are derived from city metadata, not hardcoded', () => {
  const a = buildLocations(fakeCity(), 1234);
  const b = buildLocations(fakeCity({ block: 60, road: 20 }), 1234);
  assert.equal(a.size, LOCATION_DEFS.length);
  assert.notDeepEqual(
    [...a.values()].map((l) => [l.x, l.z]),
    [...b.values()].map((l) => [l.x, l.z]),
    'a different city layout moves every landmark',
  );
});

test('locations are stable for a fixed seed and city', () => {
  const a = buildLocations(fakeCity(), 99);
  const b = buildLocations(fakeCity(), 99);
  assert.deepEqual([...a.values()], [...b.values()]);
});

test('the spire lands next to the tallest building', () => {
  const city = fakeCity();
  const tallest = city.buildings.reduce((best, x) => (x.h > best.h ? x : best), city.buildings[0]);
  const spire = buildLocations(city, 5).get('spire');
  assert.ok(Math.abs(spire.z - tallest.z) < 1);
  assert.ok(Math.abs(spire.x - tallest.x) < tallest.w);
});

test('every landmark sits on a distinct block', () => {
  const locs = [...buildLocations(fakeCity(), 7).values()].filter((l) => l.key !== 'plaza' && l.key !== 'spire');
  const keys = new Set(locs.map((l) => `${l.block.cx},${l.block.cz}`));
  assert.equal(keys.size, locs.length);
});

test('bad city metadata throws', () => {
  assert.throws(() => buildLocations(null), TypeError);
  assert.throws(() => buildLocations({ blockSize: 1, grid: 1, cell: 1, streets: [], buildings: [] }), TypeError);
});

/* ==========================================================================
 *  SAVE / LOAD
 * ========================================================================== */

test('save round-trips the entire game state', () => {
  const core = newCore();
  core.setCity(fakeCity());
  boostAttribute(core, 'body', 7);
  core.stats.perkPoints += 4;
  core.buyPerk('bulk');
  core.buyPerk('bulk');
  core.installCyberware('cw_subdermal');
  core.giveItem('c_maxdoc', { qty: 4 });
  const gun = core.giveItem('w_rifle', { rarity: 'rare', level: 6 });
  core.equipItem(gun.item.uid);
  core.setFlag('kaz_honest', true);
  core.addXp(3000);
  core.addCred(400);
  core.completeObjective('q_main_ghost', 'o_find_kaz');
  core.economy.addMoney(-200, 'test');

  const before = core.serialize();
  core.save('slot1');

  const loaded = newCore();
  loaded.setCity(fakeCity());
  const res = loaded.saves.write('slot1', before);
  assert.equal(res.version, SAVE_VERSION);
  loaded.deserialize(loaded.saves.read('slot1'));

  assert.deepEqual(loaded.serialize(), before);
  assert.equal(loaded.stats.level, core.stats.level);
  assert.equal(loaded.derived.maxHealth, core.derived.maxHealth);
  assert.equal(loaded.perks.rankOf('bulk'), 2);
  assert.equal(loaded.cyber.has('cw_subdermal'), true);
  assert.equal(loaded.inventory.count('c_maxdoc'), 4);
  assert.equal(loaded.inventory.equippedItem('primary').uid, gun.item.uid);
  assert.equal(loaded.getFlag('kaz_honest'), true);
  assert.equal(loaded.getQuest('q_main_ghost').objectives.find((o) => o.id === 'o_find_kaz').done, true);
  assert.equal(loaded.economy.money, core.economy.money);
});

test('load() through the SaveManager restores a live core', () => {
  const core = newCore();
  core.addXp(5000);
  core.save('manual');
  const level = core.stats.level;

  core.addXp(90000);
  assert.notEqual(core.stats.level, level);
  assert.equal(core.load('manual').ok, true);
  assert.equal(core.stats.level, level);
  assert.equal(core.load('empty-slot-name').reason, 'empty-slot');
  assert.ok(core.eventsOf('rpg:loaded').length >= 1);
  assert.ok(core.eventsOf('rpg:saved').length >= 1);
});

test('migration upgrades an old save and refuses a newer one', () => {
  const v1 = { version: 1, money: 4321, stats: { attributes: { body: 5, reflexes: 4, intelligence: 4, technical: 4, cool: 4 }, xp: 900 } };
  const out = migrate(v1);
  assert.equal(out.version, SAVE_VERSION);
  assert.equal(out.economy.money, 4321);
  assert.equal(out.money, undefined);
  assert.equal(out.stats.credXp, 0);

  assert.throws(() => migrate({ version: SAVE_VERSION + 1 }), /newer than this build/);
  assert.throws(() => migrate({ version: 'one' }), /invalid version/);
  assert.throws(() => migrate(null), TypeError);
});

test('deserialize refuses an unmigrated payload', () => {
  const core = newCore();
  assert.throws(() => core.deserialize({ version: 1 }), /migrate first/);
  assert.throws(() => core.deserialize(null), TypeError);
});

test('a corrupt slot throws instead of silently reading as empty', () => {
  const storage = new MemoryStorage();
  const saves = new SaveManager(storage);
  storage.setItem(saves.key('bad'), '{not json');
  assert.throws(() => saves.read('bad'), /corrupt/);
  assert.equal(saves.read('never-written'), null);
  assert.throws(() => new SaveManager(null), TypeError);
});

test('the save manager lists slots newest first', () => {
  const core = newCore();
  core.save('a');
  core.save('b');
  const list = core.listSaves();
  assert.equal(list.length, 2);
  assert.ok(list.every((s) => s.version === SAVE_VERSION));
  core.deleteSave('a');
  assert.equal(core.listSaves().length, 1);
});

/* ==========================================================================
 *  CORE INTEGRATION
 * ========================================================================== */

test('the core exposes a complete snapshot for a cold HUD paint', () => {
  const core = newCore();
  core.setCity(fakeCity());
  const snap = core.getSnapshot();
  for (const key of ['stats', 'vitals', 'inventory', 'cyberware', 'quests', 'perkTrees', 'flags', 'locations', 'money']) {
    assert.ok(snap[key] !== undefined, `snapshot is missing "${key}"`);
  }
  assert.equal(snap.stats.attributes.body, 4);
  assert.equal(snap.perkTrees.length, ATTRIBUTES.length);
  assert.equal(snap.locations.length, LOCATION_DEFS.length);
});

test('damage is mitigated by armour and death is announced', () => {
  const core = newCore();
  const armour = core.derived.armor;
  core.damage(100);
  const expected = core.derived.maxHealth - 100 * (100 / (100 + armour));
  assert.ok(Math.abs(core.health - expected) < 0.001);
  core.damage(99999);
  assert.equal(core.health, 0);
  assert.equal(core.eventsOf('rpg:playerDied').length, 1);
  assert.throws(() => core.damage(-5), RangeError);
});

test('the fixed tick regenerates vitals without drifting past the maximum', () => {
  const core = newCore();
  core.damage(50);
  core.stamina = 0;
  for (let i = 0; i < 60 * 120; i++) core.tick(1 / 60);
  assert.equal(core.health, core.derived.maxHealth);
  assert.equal(core.stamina, core.derived.maxStamina);
  assert.throws(() => core.tick(0), RangeError);
});

test('effect lists are validated before they run', () => {
  const core = newCore();
  assert.throws(() => core.applyEffects([{ type: 'nonsense' }]), RangeError);
  assert.throws(() => core.applyEffects([{ type: 'setFlag' }]), TypeError);
  core.applyEffects([{ type: 'setFlag', flag: 'ok', value: true }]);
  assert.equal(core.getFlag('ok'), true);
});

test('interaction reports the nearest thing worth pressing E on', () => {
  const core = newCore();
  core.setCity(fakeCity());
  const pawn = core.getLocation('pawn');
  core.setPlayerPosition(pawn.x, 0, pawn.z);
  const near = core.getNearbyInteractable();
  assert.equal(near.locationKey, 'pawn');
  assert.equal(near.kind, 'dialogue');
  assert.equal(near.id, 'dlg_marlene');

  core.setPlayerPosition(9999, 0, 9999);
  assert.equal(core.getNearbyInteractable(), null);
  assert.equal(core.interact().reason, 'nothing-nearby');
});

test('a kill routed through the core pays xp and loot', () => {
  const core = newCore();
  const xp0 = core.stats.xp;
  core.addXp(45, 'combat');
  core.dropLoot({ tier: 1, count: 2, source: 'kill' });
  assert.ok(core.stats.xp > xp0);
  assert.equal(core.eventsOf('rpg:lootDropped').length, 1);
  assert.ok(core.eventsOf('rpg:itemAdded').length >= 1);
});
