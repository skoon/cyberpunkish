/**
 * RpgCore — the whole RPG state machine in one pure object.
 *
 * Everything the game needs (stats, perks, chrome, inventory, quests,
 * dialogue, breach protocol, vendors, saves) lives here. There is deliberately
 * no THREE, no DOM and no engine coupling: `src/rpg/Systems.js` is a thin
 * System wrapper that constructs one of these, feeds it the fixed tick and the
 * player position, and forwards its events onto `ctx.events`.
 *
 * That split is what makes `tests/rpg.test.mjs` possible.
 *
 * The full public method and event contract is documented at the top of
 * `src/rpg/Systems.js` — the HUD reads that file.
 */

import {
  ATTRIBUTES, StatBlock, DERIVED_META, ATTRIBUTE_META, LEVEL_CAP,
} from './Stats.js';
import { PerkTree, PERK_TREES, describePerkRequires } from './Perks.js';
import {
  CyberwareRig, CYBERWARE, CYBERWARE_SLOTS, getCyberware, describeCyberwareRequires,
} from './Cyberware.js';
import {
  LootGenerator, makeItem, makeCyberwareItem, getTemplate, RARITIES, EQUIP_SLOTS,
} from './Items.js';
import { Inventory } from './Inventory.js';
import { QuestLog, QUESTS } from './Quests.js';
import { DialogueRunner, DIALOGUES } from './Dialogue.js';
import { Economy, VENDORS } from './Economy.js';
import {
  BreachSession, QuickhackDeck, generateBreach, getBreachTarget, BREACH_TARGETS,
} from './Hacking.js';
import { buildLocations, nearestLocation, LOCATION_DEFS } from './Locations.js';
import { checkCondition } from './Conditions.js';
import { assertEffect } from './Effects.js';
import { SaveManager, SAVE_VERSION, MemoryStorage } from './Save.js';

const AUTOSAVE_SECONDS = 120;
const EFFECT_DEPTH_LIMIT = 32;

/** Daemon rewards that install a timed buff. */
const DAEMON_BUFFS = Object.freeze({
  icepick: { mods: [], data: { discount: 1 }, label: 'ICEPICK — uploads discounted' },
  ghostwalk: { mods: [{ stat: 'stealth', op: 'add', value: 25 }], data: {}, label: 'GHOSTWALK — presence rewritten' },
});

export class RpgCore {
  /**
   * @param {{emit?:Function, seed?:number, storage?:object, save?:object,
   *          quests?:Array, dialogues?:Array, vendors?:Array}} [opts]
   */
  constructor({
    emit = null, seed = 20771, storage = null,
    quests = QUESTS, dialogues = DIALOGUES, vendors = VENDORS,
  } = {}) {
    this._emit = emit ?? (() => {});
    this.seed = seed >>> 0;
    this._uidSeq = 0;
    this._effectDepth = 0;
    this._suspendStatEvents = 0;

    this.stats = new StatBlock({
      attributes: { body: 4, reflexes: 4, intelligence: 4, technical: 4, cool: 4 },
      attributePoints: 7,
      perkPoints: 1,
    });
    this.perks = new PerkTree();
    this.cyber = new CyberwareRig();
    this.inventory = new Inventory({ capacity: 100, deckSize: 4 });
    this.deck = new QuickhackDeck();
    this.gen = new LootGenerator(this.seed, { nextUid: () => this.nextUid() });

    /** @type {Map<string, any>} world + story flags */
    this.flags = new Map();
    /** @type {Map<string, {id:string,label:string,timeLeft:number,mods:Array,data:object}>} */
    this.buffs = new Map();
    /** @type {Map<string, object>} location key -> resolved landmark */
    this.locations = new Map();
    /** @type {Map<string, {effect:string, timeLeft:number}>} subnet -> daemon effect */
    this.subnets = new Map();

    this.quests = new QuestLog(this, quests);
    this.dialogue = new DialogueRunner(this, dialogues);
    this.economy = new Economy(this, { money: 1250, defs: vendors });
    this.saves = new SaveManager(storage ?? new MemoryStorage());

    this.breach = null;
    this.health = 1;
    this.stamina = 1;
    this.gameTime = 0;
    this.playerPos = { x: 0, y: 0, z: 0 };
    this.autosaveTimer = AUTOSAVE_SECONDS;
    this.autosaveEnabled = true;
    this._lastVitals = { health: -1, stamina: -1, ram: -1 };

    this._recompute({ silent: true });
    this.health = this.derived.maxHealth;
    this.stamina = this.derived.maxStamina;
    this.deck.fill();

    // Quests flagged `autoStart` open immediately so the journal is never empty.
    for (const def of this.quests.defs) {
      if (def.autoStart) this.quests.start(def.id);
    }
  }

  /* ====================================================================== */
  /*  PLUMBING                                                              */
  /* ====================================================================== */

  emit(type, payload) { this._emit(type, payload); }

  notify(text, kind = 'info') { this.emit('rpg:notify', { text, kind }); }

  nextUid() { this._uidSeq += 1; return `it${this._uidSeq}`; }

  get derived() { return this.stats.derived; }

  /** Ability tags from perks + cyberware, used by gates and other systems. */
  get abilities() {
    return [...new Set([...this.perks.abilities(), ...this.cyber.abilities()])];
  }

  /** Read-only view handed to the condition evaluator. */
  get view() {
    const core = this;
    return {
      get level() { return core.stats.level; },
      get streetCred() { return core.stats.streetCred; },
      get money() { return core.economy.money; },
      attribute: (name) => core.stats.attributes[name] ?? 0,
      hasPerk: (id, rank = 1) => core.perks.rankOf(id) >= rank,
      hasCyberware: (id) => core.cyber.has(id),
      hasAbility: (tag) => core.abilities.includes(tag),
      flag: (name) => core.flags.get(name),
      countItem: (templateId) => core.inventory.count(templateId),
      questState: (id) => core.quests.getState(id),
    };
  }

  check(cond) { return checkCondition(cond, this.view); }

  /** Host hooks used by QuestLog / Economy. */
  getLocations() { return this.locations; }
  countItem(templateId) { return this.inventory.count(templateId); }
  getFlag(name) { return this.flags.get(name); }
  getDerived() { return this.derived; }
  getLevel() { return this.stats.level; }

  /**
   * Rebuild the modifier stack from every source and re-derive stats.
   * Called after any change to perks, chrome, equipment or buffs.
   */
  _recompute({ silent = false } = {}) {
    const mods = this.stats.modifiers;
    this.perks.applyTo(mods);
    this.cyber.applyTo(mods);
    for (const source of mods.sources()) {
      if (source.startsWith('item:') || source.startsWith('buff:')) mods.remove(source);
    }
    for (const entry of this.inventory.equippedModifiers()) mods.set(entry.source, entry.mods);
    for (const buff of this.buffs.values()) {
      if (buff.mods.length) mods.set(`buff:${buff.id}`, buff.mods);
    }
    this.stats.invalidate();
    const d = this.stats.derived;

    this.inventory.capacity = d.carryCapacity;
    this.inventory.setDeckSize(Math.max(3, Math.min(8, 2 + Math.floor(d.maxRam / 3))));
    this.deck.setMaxRam(d.maxRam);
    this.health = Math.min(this.health, d.maxHealth);
    this.stamina = Math.min(this.stamina, d.maxStamina);

    if (!silent && this._suspendStatEvents === 0) this.emit('rpg:statsChanged', this.getStats());
    return d;
  }

  /* ====================================================================== */
  /*  WORLD BINDING                                                         */
  /* ====================================================================== */

  /** Resolve the named landmark table from City metadata. */
  setCity(cityMeta) {
    this.locations = buildLocations(cityMeta, this.seed ^ 0x5f37);
    this.emit('rpg:locationsReady', { locations: this.getLocationList() });
    this.quests.notifyStateChanged();
    return this.locations;
  }

  getLocationList() { return [...this.locations.values()]; }

  getLocation(key) {
    // An unknown key is a content bug; a key that is merely unresolved because
    // the city has not been published yet is not.
    if (!LOCATION_DEFS.some((d) => d.key === key)) throw new RangeError(`Unknown location key "${key}"`);
    return this.locations.get(key) ?? null;
  }

  setPlayerPosition(x, y, z) {
    this.playerPos.x = x; this.playerPos.y = y; this.playerPos.z = z;
  }

  /* ====================================================================== */
  /*  PROGRESSION                                                           */
  /* ====================================================================== */

  addXp(amount, source = 'world') {
    const res = this.stats.addXp(amount);
    if (!res.gained) return res;
    this.emit('rpg:xpGained', {
      amount: res.gained, total: res.total, source,
      level: res.level, into: this.stats.xpInto, toNext: this.stats.xpToNext,
    });
    for (const level of res.levels) {
      this.emit('rpg:levelUp', {
        level,
        attributePoints: this.stats.attributePoints,
        perkPoints: this.stats.perkPoints,
        capped: level >= LEVEL_CAP,
      });
      this.notify(`Level ${level}`, 'level');
    }
    if (res.levels.length) {
      this.health = this.derived.maxHealth;
      this._recompute();
    }
    return res;
  }

  addCred(amount) {
    const res = this.stats.addCredXp(amount);
    if (!res.gained) return res;
    this.emit('rpg:credGained', {
      amount: res.gained, level: res.level,
      into: this.stats.credInto, toNext: this.stats.credToNext,
    });
    for (const level of res.levels) {
      this.emit('rpg:streetCred', { level });
      this.notify(`Street cred ${level}`, 'cred');
    }
    return res;
  }

  addMoney(amount, reason = 'script') { return this.economy.addMoney(amount, reason); }

  spendAttributePoint(attr) {
    const res = this.stats.spendAttributePoint(attr);
    if (res.ok) {
      this._recompute();
      this.emit('rpg:attributeChanged', {
        attribute: attr, value: res.value, remaining: res.remaining,
      });
    }
    return res;
  }

  canBuyPerk(id) {
    return this.perks.canBuy(id, this.stats);
  }

  buyPerk(id) {
    // StatBlock exposes attributes/level/perkPoints, so PerkTree debits the
    // real point pool rather than a copy.
    const res = this.perks.buy(id, this.stats);
    if (!res.ok) return res;
    this._recompute();
    this.emit('rpg:perkUnlocked', {
      perk: { id, name: res.perk.name, tree: res.perk.tree },
      rank: res.rank,
      perkPoints: this.stats.perkPoints,
    });
    this.notify(`${res.perk.name} ${res.rank > 1 ? `rank ${res.rank}` : ''}`.trim(), 'perk');
    return res;
  }

  respecPerks() {
    const refund = this.perks.respec(this.stats);
    this._recompute();
    this.emit('rpg:perksReset', { refunded: refund, perkPoints: this.stats.perkPoints });
    return refund;
  }

  /* ====================================================================== */
  /*  CYBERWARE                                                             */
  /* ====================================================================== */

  canInstallCyberware(id) {
    return this.cyber.canInstall(id, {
      attributes: this.stats.attributes,
      level: this.stats.level,
      streetCred: this.stats.streetCred,
      cyberCapacity: this.derived.cyberCapacity,
    });
  }

  /**
   * Install chrome. If a matching cyberware item is in the inventory it is
   * consumed.
   */
  installCyberware(id) {
    const res = this.cyber.install(id, {
      attributes: this.stats.attributes,
      level: this.stats.level,
      streetCred: this.stats.streetCred,
      cyberCapacity: this.derived.cyberCapacity,
    });
    if (!res.ok) return res;
    const carried = this.inventory.items.find((i) => i.cyberwareId === id);
    if (carried) this.inventory.remove(carried.uid, 1);
    this._recompute();
    this.emit('rpg:cyberwareInstalled', {
      ware: res.ware, slot: res.ware.slot,
      used: this.cyber.usedCapacity(), capacity: this.derived.cyberCapacity,
    });
    this.notify(`${res.ware.name} installed`, 'chrome');
    return res;
  }

  /** Remove chrome; it goes back into the inventory if there is room. */
  removeCyberware(id) {
    const res = this.cyber.remove(id);
    if (!res.ok) return res;
    this._recompute();
    const item = makeCyberwareItem(id, this.nextUid());
    const added = this.inventory.add(item);
    this.emit('rpg:cyberwareRemoved', {
      ware: res.ware, slot: res.ware.slot, returned: added.ok,
      used: this.cyber.usedCapacity(), capacity: this.derived.cyberCapacity,
    });
    return { ...res, returned: added.ok };
  }

  /* ====================================================================== */
  /*  INVENTORY + LOOT                                                      */
  /* ====================================================================== */

  addItem(item) {
    const res = this.inventory.add(item);
    if (!res.ok) {
      this.notify(`Too heavy: ${item.name}`, 'bad');
      this.emit('rpg:itemRejected', { item, reason: res.reason });
      return res;
    }
    this.emit('rpg:itemAdded', { item: res.item ?? item, qty: item.qty, merged: Boolean(res.merged) });
    this._afterInventoryChange();
    return res;
  }

  /** Build and grant an item from a template. */
  giveItem(templateId, { rarity = null, level = null, qty = 1 } = {}) {
    getTemplate(templateId); // throws on a bad id rather than rolling nothing
    const item = makeItem(this.gen.rng, {
      templateId,
      rarity: rarity ?? 'common',
      level: level ?? this.stats.level,
      uid: this.nextUid(),
      qty,
    });
    return this.addItem(item);
  }

  giveCyberware(cyberwareId) {
    getCyberware(cyberwareId);
    return this.addItem(makeCyberwareItem(cyberwareId, this.nextUid()));
  }

  removeItem(uid, qty = 1) {
    const item = this.inventory.find(uid);
    const res = this.inventory.remove(uid, qty);
    if (res.ok) {
      this.emit('rpg:itemRemoved', { item, qty });
      this._afterInventoryChange();
    }
    return res;
  }

  removeItemByTemplate(templateId, qty = 1) {
    const res = this.inventory.removeByTemplate(templateId, qty);
    if (res.ok) {
      this.emit('rpg:itemRemoved', { templateId, qty });
      this._afterInventoryChange();
    }
    return res;
  }

  equipItem(uid) {
    const res = this.inventory.equip(uid);
    if (!res.ok) return res;
    this._recompute();
    this.emit('rpg:itemEquipped', { item: res.item, slot: res.slot, replaced: res.replaced ?? null });
    this._afterInventoryChange();
    return res;
  }

  unequipSlot(slot) {
    const res = this.inventory.unequip(slot);
    if (!res.ok) return res;
    this._recompute();
    this.emit('rpg:itemUnequipped', { item: res.item, slot });
    this._afterInventoryChange();
    return res;
  }

  equipHack(uid, index) {
    const res = this.inventory.equipHack(uid, index);
    if (res.ok) this.emit('rpg:deckChanged', { deck: this.inventory.deckItems() });
    return res;
  }

  unequipHack(index) {
    const res = this.inventory.unequipHack(index);
    if (res.ok) this.emit('rpg:deckChanged', { deck: this.inventory.deckItems() });
    return res;
  }

  /** Consume a consumable: heal, restore RAM/stamina, apply a buff. */
  useItem(uid) {
    const item = this.inventory.find(uid);
    if (!item) return { ok: false, reason: 'not-found' };
    if (!item.use) return { ok: false, reason: 'not-usable' };
    const u = item.use;
    if (u.heal) this.heal(u.heal);
    if (u.ram) {
      this.deck.ram = Math.min(this.deck.maxRam, this.deck.ram + u.ram);
      this.emit('rpg:ramChanged', { ram: this.deck.ram, max: this.deck.maxRam });
    }
    if (u.stamina) this.stamina = Math.min(this.derived.maxStamina, this.stamina + u.stamina);
    if (u.buff) this.addBuff({ id: u.buff.id, label: item.name, duration: u.buff.duration, mods: u.buff.mods ?? [] });
    this.removeItem(uid, 1);
    this.emit('rpg:itemUsed', { item });
    return { ok: true, item };
  }

  /**
   * Roll a loot drop at a world position and hand it to the player.
   * Deterministic: the roller is the core's seeded stream.
   */
  dropLoot({ level = null, tier = 1, count = null, source = 'world', position = null, autoPickup = true } = {}) {
    const drop = this.gen.rollDrop({
      level: level ?? this.stats.level,
      luck: this.derived.lootLuck,
      tier,
      count,
    });
    this.emit('rpg:lootDropped', { items: drop.items, money: drop.money, source, position });
    if (!autoPickup) return drop;
    for (const item of drop.items) this.addItem(item);
    if (drop.money) this.economy.addMoney(drop.money, `loot:${source}`);
    return drop;
  }

  _afterInventoryChange() {
    this.emit('rpg:inventoryChanged', this.getInventory());
    this.quests.notifyStateChanged();
  }

  /* ====================================================================== */
  /*  FLAGS + EFFECTS                                                       */
  /* ====================================================================== */

  setFlag(name, value = true) {
    if (typeof name !== 'string' || !name) throw new TypeError('setFlag: name must be a non-empty string');
    const previous = this.flags.get(name);
    if (previous === value) return value;
    this.flags.set(name, value);
    this.emit('rpg:flagSet', { flag: name, value, previous });
    this.quests.notifyStateChanged();
    return value;
  }

  clearFlag(name) { return this.setFlag(name, false); }

  getFlags() { return Object.fromEntries(this.flags); }

  /** Execute a validated effect list. See Effects.js for the grammar. */
  applyEffects(effects, ctx = {}) {
    if (!effects?.length) return;
    this._effectDepth += 1;
    if (this._effectDepth > EFFECT_DEPTH_LIMIT) {
      this._effectDepth = 0;
      throw new Error('applyEffects: effect recursion limit exceeded — a quest or dialogue loops');
    }
    try {
      for (const effect of effects) {
        assertEffect(effect, `effect from ${JSON.stringify(ctx)}`);
        this._applyEffect(effect, ctx);
      }
    } finally {
      this._effectDepth -= 1;
    }
  }

  _applyEffect(e, ctx) {
    switch (e.type) {
      case 'setFlag': this.setFlag(e.flag, e.value ?? true); break;
      case 'clearFlag': this.setFlag(e.flag, false); break;
      case 'addXp': this.addXp(e.amount, ctx.questId ?? ctx.dialogueId ?? 'script'); break;
      case 'addCred': this.addCred(e.amount); break;
      case 'addMoney': this.economy.addMoney(e.amount, ctx.questId ?? ctx.dialogueId ?? 'script'); break;
      case 'giveItem':
      case 'giveQuickhack':
        this.giveItem(e.templateId, { rarity: e.rarity ?? null, level: e.level ?? null, qty: e.qty ?? 1 });
        break;
      case 'giveCyberware': this.giveCyberware(e.cyberwareId); break;
      case 'removeItem': this.removeItemByTemplate(e.templateId, e.qty ?? 1); break;
      case 'startQuest': this.startQuest(e.questId, { force: true }); break;
      case 'completeObjective': this.quests.completeObjective(e.questId, e.objectiveId); break;
      case 'advanceQuest': this.quests.evaluate(e.questId); break;
      case 'failQuest': this.quests.fail(e.questId, e.outcome); break;
      case 'trackQuest': this.quests.setTracked(e.questId); break;
      case 'notify': this.notify(e.text, e.kind ?? 'info'); break;
      case 'startHack': this.startBreach(e.targetId); break;
      case 'openVendor': this.economy.open(e.vendorId); break;
      case 'endDialogue': if (this.dialogue.active) this.dialogue.end(); break;
      default:
        throw new RangeError(`applyEffect: unhandled effect type "${e.type}"`);
    }
  }

  /* ====================================================================== */
  /*  QUESTS                                                                */
  /* ====================================================================== */

  startQuest(id, opts = {}) { return this.quests.start(id, opts); }
  completeObjective(questId, objectiveId) { return this.quests.completeObjective(questId, objectiveId); }
  advanceObjective(questId, objectiveId, n = 1) { return this.quests.advanceObjective(questId, objectiveId, n); }
  trackQuest(id) { return this.quests.setTracked(id); }
  failQuest(id, outcome) { return this.quests.fail(id, outcome); }
  notifyKill(tag, n = 1) { return this.quests.notifyKill(tag, n); }

  /** Rewards executor — QuestLog calls this on completion. */
  grantRewards(rewards, meta = {}) {
    const granted = { xp: 0, cred: 0, money: 0, items: [], perkPoints: 0, attributePoints: 0 };
    if (rewards.xp) { this.addXp(rewards.xp, meta.questId ?? 'quest'); granted.xp = rewards.xp; }
    if (rewards.cred) { this.addCred(rewards.cred); granted.cred = rewards.cred; }
    if (rewards.money) { this.economy.addMoney(rewards.money, meta.questId ?? 'quest'); granted.money = rewards.money; }
    if (rewards.perkPoints) { this.stats.perkPoints += rewards.perkPoints; granted.perkPoints = rewards.perkPoints; }
    if (rewards.attributePoints) {
      this.stats.attributePoints += rewards.attributePoints;
      granted.attributePoints = rewards.attributePoints;
    }
    for (const entry of rewards.items ?? []) {
      if (entry.cyberware) {
        this.giveCyberware(entry.cyberware);
        granted.items.push({ cyberware: entry.cyberware });
      } else {
        const res = this.giveItem(entry.templateId, {
          rarity: entry.rarity ?? null, level: entry.level ?? null, qty: entry.qty ?? 1,
        });
        granted.items.push(res.item ?? { templateId: entry.templateId });
      }
    }
    for (const [flag, value] of Object.entries(rewards.flags ?? {})) this.setFlag(flag, value);
    return granted;
  }

  /* ====================================================================== */
  /*  DIALOGUE                                                              */
  /* ====================================================================== */

  startDialogue(graphId, opts = {}) { return this.dialogue.start(graphId, opts); }

  chooseDialogueOption(optionId) { return this.dialogue.choose(optionId); }

  endDialogue() {
    if (!this.dialogue.active) return { ok: false, reason: 'no-dialogue' };
    return this.dialogue.end();
  }

  /** DialogueRunner hook — fires however the conversation ended. */
  onDialogueEnd(graphId) { this.quests.notifyTalk(graphId); }

  getDialogueNode() { return this.dialogue.current(); }

  /* ====================================================================== */
  /*  HACKING                                                               */
  /* ====================================================================== */

  /**
   * Start a breach. Seed is derived from the target and the run seed, so the
   * same device always presents the same matrix within one save.
   * @returns {{ok:boolean, reason?:string, session?:object}}
   */
  startBreach(targetId, { seed = null } = {}) {
    if (this.breach && !this.breach.done) return { ok: false, reason: 'already-breaching' };
    const target = getBreachTarget(targetId);
    const d = this.derived;
    let hash = this.seed >>> 0;
    for (let i = 0; i < targetId.length; i++) hash = (Math.imul(hash, 31) + targetId.charCodeAt(i)) >>> 0;
    const state = generateBreach({
      seed: seed ?? hash,
      size: target.size,
      bufferSize: d.breachBuffer,
      timeLimit: d.breachTime / target.difficulty,
      tier: target.tier,
      targetId: target.id,
      targetName: target.name,
    });
    this.breach = new BreachSession(state, {
      onDaemon: (daemon) => this._onDaemonSolved(daemon, target),
      onEnd: (result) => this._onBreachEnd(result, target),
    });
    this.emit('rpg:hackStart', { session: this.getBreach(), target });
    return { ok: true, session: this.getBreach() };
  }

  breachSelect(row, col) {
    if (!this.breach || this.breach.done) return { ok: false, reason: 'no-breach' };
    const res = this.breach.select(row, col);
    if (res.ok) this.emit('rpg:hackSelect', { session: this.getBreach(), code: res.code, solved: res.solved });
    return res;
  }

  /** Upload early with whatever is in the buffer. */
  breachUpload() {
    if (!this.breach || this.breach.done) return { ok: false, reason: 'no-breach' };
    return this.breach.finish('uploaded');
  }

  cancelBreach() {
    if (!this.breach || this.breach.done) return { ok: false, reason: 'no-breach' };
    return this.breach.finish('cancelled');
  }

  getBreach() {
    if (!this.breach) return null;
    const s = this.breach.s;
    return {
      targetId: s.targetId,
      targetName: s.targetName,
      size: s.size,
      matrix: s.matrix,
      buffer: [...s.buffer],
      bufferSize: s.bufferSize,
      axis: s.axis,
      lock: s.lock,
      used: [...s.used],
      picks: s.picks.map((p) => ({ ...p })),
      legal: this.breach.legalCells(),
      timeLeft: Math.round(s.timeLeft * 100) / 100,
      timeLimit: s.timeLimit,
      state: s.state,
      daemons: s.daemons.map((d) => ({ id: d.id, name: d.name, desc: d.desc, sequence: [...d.sequence], solved: d.solved })),
    };
  }

  _onDaemonSolved(daemon, target) {
    const r = daemon.reward;
    if (r.type === 'money') this.economy.addMoney(r.amount, `daemon:${daemon.id}`);
    else if (r.type === 'loot') {
      this.dropLoot({ tier: r.tier, count: r.count, source: `daemon:${daemon.id}` });
      if (r.money) this.economy.addMoney(r.money, `daemon:${daemon.id}`);
    } else if (r.type === 'buff') {
      const spec = DAEMON_BUFFS[r.id] ?? { mods: [], data: {}, label: daemon.name };
      this.addBuff({ id: r.id, label: spec.label, duration: r.duration, mods: spec.mods, data: { ...spec.data, ...r } });
    } else if (r.type === 'subnet') {
      this.subnets.set(target.subnet, { effect: r.effect, timeLeft: r.duration });
      this.emit('rpg:subnetEffect', { subnet: target.subnet, effect: r.effect, duration: r.duration });
    }
    this.setFlag(`daemon_${daemon.id}`, true);
    this.emit('rpg:daemonUploaded', { daemon: { id: daemon.id, name: daemon.name }, target: target.id });
    this.notify(`${daemon.name} uploaded`, 'hack');
  }

  _onBreachEnd(result, target) {
    this.emit('rpg:hackEnd', { result, target: target.id });
    if (result.success) {
      this.addXp(60 + target.tier * 45, 'breach');
      this.quests.notifyHack(target.id);
      if (target.id === 'garage_locker' && result.solved.some((d) => d.id === 'camera_shutdown')) {
        this.setFlag('chrometax_silent', true);
      }
      if (target.id === 'substation_breaker' && this.stats.attributes.technical >= 6) {
        this.setFlag('deadair_rerouted', true);
      }
    } else {
      this.notify('Breach failed — connection dropped', 'bad');
    }
  }

  /** Upload a quickhack from deck slot `index` onto a target. */
  uploadQuickhack(index, targetId) {
    const item = this.inventory.deckItems()[index];
    if (!item) return { ok: false, reason: 'empty-slot' };
    const discount = this.buffs.get('icepick')?.data.discount ?? 0;
    const res = this.deck.upload(item, targetId, {
      durationScale: this.derived.hackDuration,
      discount,
    });
    if (!res.ok) {
      if (res.reason === 'no-ram') this.notify('Not enough RAM', 'bad');
      return res;
    }
    this.emit('rpg:ramChanged', { ram: this.deck.ram, max: this.deck.maxRam });
    this.emit('rpg:quickhackApplied', { hack: res.hack, targetId, cost: res.cost });
    this.addXp(12, 'quickhack');
    return res;
  }

  addBuff({ id, label = id, duration, mods = [], data = {} }) {
    if (!Number.isFinite(duration) || duration <= 0) throw new RangeError(`addBuff: bad duration for "${id}"`);
    this.buffs.set(id, { id, label, timeLeft: duration, mods, data });
    this._recompute();
    this.emit('rpg:buffAdded', { id, label, duration });
    return this.buffs.get(id);
  }

  getBuffs() {
    return [...this.buffs.values()].map((b) => ({
      id: b.id, label: b.label, timeLeft: Math.round(b.timeLeft * 10) / 10,
    }));
  }

  /* ====================================================================== */
  /*  VITALS                                                                */
  /* ====================================================================== */

  damage(amount, source = 'world') {
    if (!Number.isFinite(amount) || amount < 0) throw new RangeError(`damage: bad amount ${amount}`);
    const mitigated = amount * (100 / (100 + this.derived.armor));
    this.health = Math.max(0, this.health - mitigated);
    this.emit('rpg:damaged', { amount: mitigated, raw: amount, health: this.health, source });
    if (this.health <= 0) this.emit('rpg:playerDied', { source });
    return this.health;
  }

  heal(amount) {
    this.health = Math.min(this.derived.maxHealth, this.health + amount);
    return this.health;
  }

  /** @returns {boolean} false when there was not enough stamina. */
  spendStamina(amount) {
    if (this.stamina < amount) return false;
    this.stamina -= amount;
    return true;
  }

  /* ====================================================================== */
  /*  VENDORS                                                               */
  /* ====================================================================== */

  openVendor(id) { return this.economy.open(id); }
  closeVendor() { return this.economy.close(); }
  buyFrom(vendorId, uid) {
    const res = this.economy.buy(vendorId, uid);
    if (res.ok) this._afterInventoryChange();
    return res;
  }
  sellTo(vendorId, uid, qty = 1) {
    const res = this.economy.sell(vendorId, uid, qty);
    if (res.ok) this._afterInventoryChange();
    return res;
  }
  getVendor(id) {
    this.economy.restock(id); // no-op unless the shelf is empty or the clock ran out
    return this.economy.snapshot(id);
  }
  getOpenVendor() { return this.economy.openVendorId ? this.economy.snapshot(this.economy.openVendorId) : null; }

  /* ====================================================================== */
  /*  INTERACTION                                                           */
  /* ====================================================================== */

  /** locationKey -> the thing you can do standing there. */
  get interactions() {
    if (!this._interactions) {
      const map = new Map();
      for (const g of this.dialogue.graphs ? Object.values(this.dialogue.graphs) : []) {
        if (g.location) map.set(g.location, { kind: 'dialogue', id: g.id, label: `Talk to ${g.title}` });
      }
      for (const t of Object.values(BREACH_TARGETS)) {
        if (!map.has(t.locationKey)) map.set(t.locationKey, { kind: 'breach', id: t.id, label: `Breach ${t.name}` });
      }
      for (const v of this.economy.defs) {
        if (!map.has(v.locationKey)) map.set(v.locationKey, { kind: 'vendor', id: v.id, label: `Trade with ${v.name}` });
      }
      this._interactions = map;
    }
    return this._interactions;
  }

  /** Nearest interactable within range of the player, or null. */
  getNearbyInteractable(range = 4.5) {
    if (!this.locations.size) return null;
    const near = nearestLocation(this.locations, this.playerPos.x, this.playerPos.z);
    if (!near) return null;
    const limit = Math.max(range, near.location.radius * 0.6);
    if (near.distance > limit) return null;
    const action = this.interactions.get(near.location.key);
    if (!action) return null;
    return {
      locationKey: near.location.key,
      name: near.location.name,
      distance: Math.round(near.distance * 100) / 100,
      kind: action.kind,
      id: action.id,
      prompt: action.label,
    };
  }

  /** Trigger the nearby interactable. */
  interact() {
    const target = this.getNearbyInteractable();
    if (!target) return { ok: false, reason: 'nothing-nearby' };
    if (target.kind === 'dialogue') return this.startDialogue(target.id);
    if (target.kind === 'breach') return this.startBreach(target.id);
    if (target.kind === 'vendor') return this.openVendor(target.id);
    return { ok: false, reason: 'unknown-interaction' };
  }

  /* ====================================================================== */
  /*  TICK                                                                  */
  /* ====================================================================== */

  /**
   * Fixed-step update. dt is always 1/60 in game; tests call it directly.
   * @param {number} dt seconds
   * @param {{gameHours?:number}} [opts] elapsed game-clock hours this tick
   */
  tick(dt, { gameHours = 0 } = {}) {
    if (!Number.isFinite(dt) || dt <= 0) throw new RangeError(`tick: bad dt ${dt}`);
    this.gameTime += dt;
    const d = this.derived;

    if (this.health > 0 && this.health < d.maxHealth) {
      this.health = Math.min(d.maxHealth, this.health + d.healthRegen * dt);
    }
    if (this.stamina < d.maxStamina) {
      this.stamina = Math.min(d.maxStamina, this.stamina + d.staminaRegen * dt);
    }

    const { expired } = this.deck.tick(dt, d.ramRegen);
    for (const hack of expired) this.emit('rpg:quickhackExpired', { hack, targetId: hack.targetId });

    let buffsChanged = false;
    for (const [id, b] of [...this.buffs]) {
      b.timeLeft -= dt;
      if (b.timeLeft <= 0) {
        this.buffs.delete(id);
        buffsChanged = true;
        this.emit('rpg:buffExpired', { id });
      }
    }
    if (buffsChanged) this._recompute();

    for (const [subnet, s] of [...this.subnets]) {
      s.timeLeft -= dt;
      if (s.timeLeft <= 0) this.subnets.delete(subnet);
    }

    if (this.breach && !this.breach.done) this.breach.tick(dt);

    this.quests.tick(dt);
    this.quests.checkProximity(this.playerPos.x, this.playerPos.z);

    if (gameHours > 0) this.economy.tick(gameHours);

    this._emitVitalsIfChanged();

    if (this.autosaveEnabled) {
      this.autosaveTimer -= dt;
      if (this.autosaveTimer <= 0) {
        this.autosaveTimer = AUTOSAVE_SECONDS;
        this.save('auto');
      }
    }
  }

  _emitVitalsIfChanged() {
    const h = Math.round(this.health);
    const s = Math.round(this.stamina);
    const r = Math.round(this.deck.ram * 10) / 10;
    const last = this._lastVitals;
    if (h === last.health && s === last.stamina && r === last.ram) return;
    last.health = h; last.stamina = s; last.ram = r;
    this.emit('rpg:vitalsChanged', this.getVitals());
  }

  /* ====================================================================== */
  /*  READ API                                                              */
  /* ====================================================================== */

  getStats() {
    return {
      attributes: { ...this.stats.attributes },
      attributeMeta: ATTRIBUTE_META,
      derived: { ...this.derived },
      derivedMeta: DERIVED_META,
      level: this.stats.level,
      levelCap: LEVEL_CAP,
      xp: this.stats.xp,
      xpInto: this.stats.xpInto,
      xpToNext: this.stats.xpToNext,
      streetCred: this.stats.streetCred,
      credInto: this.stats.credInto,
      credToNext: this.stats.credToNext,
      attributePoints: this.stats.attributePoints,
      perkPoints: this.stats.perkPoints,
      abilities: this.abilities,
    };
  }

  getVitals() {
    const d = this.derived;
    return {
      health: Math.round(this.health * 10) / 10,
      maxHealth: d.maxHealth,
      stamina: Math.round(this.stamina * 10) / 10,
      maxStamina: d.maxStamina,
      ram: Math.round(this.deck.ram * 10) / 10,
      maxRam: d.maxRam,
      buffs: this.getBuffs(),
      activeHacks: this.deck.active.map((a) => ({ ...a, timeLeft: Math.round(a.timeLeft * 10) / 10 })),
    };
  }

  getPerkTrees() {
    return Object.values(PERK_TREES).map((tree) => ({
      tree: tree.tree,
      label: tree.label,
      perks: tree.perks.map((p) => {
        const rank = this.perks.rankOf(p.id);
        const check = this.canBuyPerk(p.id);
        return {
          id: p.id, name: p.name, tier: p.tier, cost: p.cost,
          desc: p.desc, maxRank: p.maxRank, rank,
          owned: rank > 0,
          canBuy: check.ok,
          reason: check.reason ?? null,
          missing: check.missing ?? [],
          requires: describePerkRequires(p),
        };
      }),
    }));
  }

  getCyberware() {
    const used = this.cyber.usedCapacity();
    const bySlot = this.cyber.bySlot();
    return {
      capacity: this.derived.cyberCapacity,
      used,
      free: this.derived.cyberCapacity - used,
      slots: Object.values(CYBERWARE_SLOTS).map((s) => ({
        ...s,
        installed: bySlot[s.key].map((id) => {
          const w = getCyberware(id);
          return { id: w.id, name: w.name, corp: w.corp, tier: w.tier, capacity: w.capacity, desc: w.desc };
        }),
      })),
      catalogue: CYBERWARE.map((w) => {
        const check = this.canInstallCyberware(w.id);
        return {
          id: w.id, name: w.name, corp: w.corp, slot: w.slot, tier: w.tier,
          capacity: w.capacity, value: w.value, desc: w.desc,
          installed: this.cyber.has(w.id),
          canInstall: check.ok,
          reason: check.reason ?? null,
          missing: check.missing ?? [],
          requires: describeCyberwareRequires(w),
        };
      }),
    };
  }

  getInventory() {
    return {
      items: this.inventory.items.map((i) => ({ ...i, equipped: this.inventory.isEquipped(i.uid), rarityColor: RARITIES[i.rarity].color })),
      weight: this.inventory.weight,
      capacity: this.inventory.capacity,
      free: this.inventory.free,
      overweight: this.inventory.overweight,
      equipped: Object.fromEntries(EQUIP_SLOTS.map((s) => [s, this.inventory.equippedItem(s)])),
      deck: this.inventory.deckItems(),
      money: this.economy.money,
    };
  }

  getQuests() {
    return {
      active: this.quests.active(),
      available: this.quests.available(),
      finished: this.quests.finished(),
      tracked: this.quests.tracked,
      markers: this.quests.markers(),
    };
  }

  getQuest(id) { return this.quests.snapshot(id); }

  /** One object with everything the HUD needs for a cold paint. */
  getSnapshot() {
    return {
      stats: this.getStats(),
      vitals: this.getVitals(),
      inventory: this.getInventory(),
      cyberware: this.getCyberware(),
      quests: this.getQuests(),
      perkTrees: this.getPerkTrees(),
      dialogue: this.getDialogueNode(),
      breach: this.getBreach(),
      vendor: this.getOpenVendor(),
      flags: this.getFlags(),
      locations: this.getLocationList(),
      money: this.economy.money,
      interactable: this.getNearbyInteractable(),
    };
  }

  /* ====================================================================== */
  /*  SAVE / LOAD                                                           */
  /* ====================================================================== */

  serialize() {
    return {
      version: SAVE_VERSION,
      seed: this.seed,
      uidSeq: this._uidSeq,
      gameTime: this.gameTime,
      summary: { level: this.stats.level, cred: this.stats.streetCred, money: this.economy.money },
      stats: this.stats.serialize(),
      perks: this.perks.serialize(),
      cyberware: this.cyber.serialize(),
      inventory: this.inventory.serialize(),
      quests: this.quests.serialize(),
      dialogue: this.dialogue.serialize(),
      economy: this.economy.serialize(),
      hacking: this.deck.serialize(),
      flags: Object.fromEntries(this.flags),
      buffs: [...this.buffs.values()].map((b) => ({ id: b.id, label: b.label, timeLeft: b.timeLeft, mods: b.mods, data: b.data })),
      vitals: { health: this.health, stamina: this.stamina },
    };
  }

  /** Restore from a (already migrated) payload. Throws on structurally bad data. */
  deserialize(data) {
    if (!data || typeof data !== 'object') throw new TypeError('deserialize: payload must be an object');
    if (data.version !== SAVE_VERSION) {
      throw new Error(`deserialize: expected version ${SAVE_VERSION}, got ${data.version} — migrate first`);
    }
    this._suspendStatEvents += 1;
    try {
      this.seed = data.seed ?? this.seed;
      this._uidSeq = data.uidSeq ?? 0;
      this.gameTime = data.gameTime ?? 0;
      this.stats = StatBlock.deserialize(data.stats);
      this.perks = PerkTree.deserialize(data.perks);
      this.cyber = CyberwareRig.deserialize(data.cyberware);
      this.inventory = Inventory.deserialize(data.inventory);
      this.quests.deserialize(data.quests);
      this.dialogue.deserialize(data.dialogue);
      this.economy.deserialize(data.economy);
      this.flags = new Map(Object.entries(data.flags ?? {}));
      this.buffs = new Map((data.buffs ?? []).map((b) => [b.id, { ...b }]));
      this.gen = new LootGenerator(this.seed, { nextUid: () => this.nextUid() });
      this._interactions = null;
      this._recompute({ silent: true });
      this.deck.deserialize(data.hacking);
      this.deck.setMaxRam(this.derived.maxRam);
      this.health = Math.min(this.derived.maxHealth, data.vitals?.health ?? this.derived.maxHealth);
      this.stamina = Math.min(this.derived.maxStamina, data.vitals?.stamina ?? this.derived.maxStamina);
      this.breach = null;
    } finally {
      this._suspendStatEvents -= 1;
    }
    this.emit('rpg:statsChanged', this.getStats());
    this.emit('rpg:inventoryChanged', this.getInventory());
    this.emit('rpg:vitalsChanged', this.getVitals());
    return this;
  }

  save(slot = 'auto') {
    const res = this.saves.write(slot, this.serialize());
    this.emit('rpg:saved', { slot, version: res.version, bytes: res.bytes });
    return res;
  }

  load(slot = 'auto') {
    const data = this.saves.read(slot);
    if (!data) return { ok: false, reason: 'empty-slot' };
    this.deserialize(data);
    this.emit('rpg:loaded', { slot, version: data.version });
    this.notify('Save loaded', 'system');
    return { ok: true, slot, version: data.version };
  }

  hasSave(slot = 'auto') { return this.saves.has(slot); }
  deleteSave(slot) { return this.saves.remove(slot); }
  listSaves() { return this.saves.list(); }
}

export { ATTRIBUTES, EQUIP_SLOTS, RARITIES };
