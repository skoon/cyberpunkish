/**
 * ============================================================================
 *  RPG SYSTEM — PUBLIC CONTRACT
 * ============================================================================
 *
 * This System owns progression, inventory, quests, dialogue, quickhacking,
 * vendors and saves as *state and logic*. It creates no meshes, no materials
 * and no DOM, and it never touches the camera. The HUD renders it.
 *
 * The system publishes itself on `ctx.rpg` during `init`, and every method
 * below is callable from there:
 *
 *     const rpg = ctx.rpg;
 *     rpg.getSnapshot();            // everything, for a cold paint
 *     ctx.events.on('rpg:statsChanged', (s) => …);
 *
 * `ctx.rpg.core` is the underlying `RpgCore` (src/rpg/Core.js) if you need
 * something not surfaced here. Prefer the methods and the event stream.
 *
 * ---------------------------------------------------------------------------
 *  READ API  (all return plain, freshly-built objects — safe to keep/diff)
 * ---------------------------------------------------------------------------
 *  getSnapshot()        -> { stats, vitals, inventory, cyberware, quests,
 *                            perkTrees, dialogue, breach, vendor, flags,
 *                            locations, money, interactable }
 *  getStats()           -> { attributes:{body,reflexes,intelligence,technical,cool},
 *                            attributeMeta, derived:{…}, derivedMeta,
 *                            level, levelCap, xp, xpInto, xpToNext,
 *                            streetCred, credInto, credToNext,
 *                            attributePoints, perkPoints, abilities[] }
 *  getVitals()          -> { health, maxHealth, stamina, maxStamina,
 *                            ram, maxRam, buffs[], activeHacks[] }
 *  getPerkTrees()       -> [{ tree, label, perks:[{ id,name,tier,cost,desc,
 *                            maxRank,rank,owned,canBuy,reason,missing[],requires[] }] }]
 *  getCyberware()       -> { capacity, used, free, slots:[{key,label,capacity,
 *                            blurb,installed[]}], catalogue:[{…,canInstall,
 *                            reason,missing[],requires[]}] }
 *  getInventory()       -> { items[], weight, capacity, free, overweight,
 *                            equipped:{slot:item|null}, deck[], money }
 *  getQuests()          -> { active[], available[], finished[], tracked, markers[] }
 *  getQuest(id)         -> quest snapshot (see below)
 *  getDialogueNode()    -> { graphId,nodeId,title,speaker,text,options[] } | null
 *  getBreach()          -> breach session view | null
 *  getVendor(id)        -> { id,name,kind,greeting,discount,markup,buyRate,
 *                            money, stock:[{item,price,rarityColor,affordable}] }
 *  getOpenVendor()      -> vendor snapshot | null
 *  getFlags()           -> { flagName: value }
 *  getLocationList()    -> [{ key,name,kind,blurb,x,y,z,radius }]
 *  getLocation(key)     -> location | null   (throws on an unknown key)
 *  getNearbyInteractable(range?) -> { locationKey,name,distance,kind,id,prompt } | null
 *  getBuffs()           -> [{ id, label, timeLeft }]
 *
 *  A quest snapshot is:
 *    { id,title,type,giver,summary,recommendedLevel,state,stageId,stageTitle,
 *      journal,stageIndex,stageCount,timeLeft,outcome,outcomeTitle,
 *      outcomeSummary,tracked,
 *      objectives:[{ id,text,optional,done,count,need,trigger,
 *                    locationKey,location,visible }] }
 *
 *  A dialogue option is:
 *    { id, text, gateLabel, label, locked, missing[], ends }
 *    `label` is already prefixed, e.g. "[INTELLIGENCE 6] You are not scared…".
 *    `locked` options are meant to be shown greyed out, not hidden.
 *
 * ---------------------------------------------------------------------------
 *  WRITE API
 * ---------------------------------------------------------------------------
 *  Progression
 *    addXp(amount, source?)              addCred(amount)     addMoney(amount, reason?)
 *    spendAttributePoint('body'|…)       -> {ok,reason?,value,remaining}
 *    canBuyPerk(id) / buyPerk(id)        -> {ok,reason?,missing?[],rank?}
 *    respecPerks()                       -> refunded points
 *
 *  Cyberware
 *    canInstallCyberware(id) / installCyberware(id) -> {ok,reason?,missing?[]}
 *    removeCyberware(id)
 *
 *  Inventory
 *    addItem(item) / giveItem(templateId,{rarity,level,qty}) / giveCyberware(id)
 *    removeItem(uid,qty) / removeItemByTemplate(templateId,qty)
 *    equipItem(uid) / unequipSlot(slot) / equipHack(uid,index) / unequipHack(index)
 *    useItem(uid)
 *    dropLoot({level,tier,count,source,position,autoPickup}) -> {items,money}
 *
 *  Quests
 *    startQuest(id,{force}) / completeObjective(qid,oid) /
 *    advanceObjective(qid,oid,n) / trackQuest(id) / failQuest(id,outcome)
 *    notifyKill(tag,n)
 *
 *  Dialogue
 *    startDialogue(graphId) / chooseDialogueOption(optionId) / endDialogue()
 *
 *  Hacking
 *    startBreach(targetId,{seed}) / breachSelect(row,col) / breachUpload() /
 *    cancelBreach() / uploadQuickhack(deckIndex, targetId)
 *
 *  Economy
 *    openVendor(id) / closeVendor() / buyFrom(vendorId,uid) / sellTo(vendorId,uid,qty)
 *
 *  World state
 *    setFlag(name,value) / clearFlag(name) / getFlag(name)
 *    damage(amount,source) / heal(amount) / spendStamina(amount)
 *    interact()                          triggers the nearby interactable
 *
 *  Saves (localStorage, key `nightsector:save:<slot>`)
 *    save(slot='auto') / load(slot='auto') / hasSave(slot) /
 *    deleteSave(slot) / listSaves()
 *
 *  Every write method returns a `{ ok: boolean, reason?: string, … }` result for
 *  rule failures (not enough RAM, perk locked, too heavy). Programmer errors —
 *  an unknown perk id, an unknown stat, a corrupt save — throw.
 *
 * ---------------------------------------------------------------------------
 *  EVENTS  (all on ctx.events)
 * ---------------------------------------------------------------------------
 *  rpg:ready              { snapshot }                     once, after init
 *  rpg:statsChanged       getStats() payload               attributes/perks/gear changed
 *  rpg:vitalsChanged      getVitals() payload              health/stamina/RAM moved
 *  rpg:xpGained           { amount, total, source, level, into, toNext }
 *  rpg:levelUp            { level, attributePoints, perkPoints, capped }
 *  rpg:credGained         { amount, level, into, toNext }
 *  rpg:streetCred         { level }
 *  rpg:attributeChanged   { attribute, value, remaining }
 *  rpg:perkUnlocked       { perk:{id,name,tree}, rank, perkPoints }
 *  rpg:perksReset         { refunded, perkPoints }
 *  rpg:cyberwareInstalled { ware, slot, used, capacity }
 *  rpg:cyberwareRemoved   { ware, slot, returned, used, capacity }
 *  rpg:itemAdded          { item, qty, merged }
 *  rpg:itemRejected       { item, reason }                 e.g. 'overweight'
 *  rpg:itemRemoved        { item?, templateId?, qty }
 *  rpg:itemEquipped       { item, slot, replaced }
 *  rpg:itemUnequipped     { item, slot }
 *  rpg:itemUsed           { item }
 *  rpg:deckChanged        { deck }
 *  rpg:inventoryChanged   getInventory() payload
 *  rpg:lootDropped        { items, money, source, position }
 *  rpg:moneyChanged       { money, delta, reason }
 *  rpg:questStarted       { quest }
 *  rpg:questUpdated       { quest, stage, objective? }
 *  rpg:objectiveCompleted { questId, objectiveId, text, optional, quest }
 *  rpg:questCompleted     { quest, outcome, outcomeTitle, summary, rewards }
 *  rpg:questFailed        { quest, outcome, outcomeTitle, summary, rewards }
 *  rpg:questTracked       { questId }
 *  rpg:locationReached    { key, name, questId }
 *  rpg:locationsReady     { locations }
 *  rpg:dialogueStart      { graphId, title, speaker }
 *  rpg:dialogueNode       { node }
 *  rpg:dialogueChoice     { graphId, nodeId, optionId, text }
 *  rpg:dialogueEnd        { graphId }
 *  rpg:hackStart          { session, target }
 *  rpg:hackSelect         { session, code, solved[] }
 *  rpg:hackEnd            { result, target }
 *  rpg:daemonUploaded     { daemon:{id,name}, target }
 *  rpg:subnetEffect       { subnet, effect, duration }
 *  rpg:quickhackApplied   { hack, targetId, cost }
 *  rpg:quickhackExpired   { hack, targetId }
 *  rpg:ramChanged         { ram, max }
 *  rpg:buffAdded          { id, label, duration }
 *  rpg:buffExpired        { id }
 *  rpg:vendorOpened       vendor snapshot
 *  rpg:vendorClosed       { vendorId }
 *  rpg:vendorRestocked    { vendorId, count }
 *  rpg:tradeCompleted     { vendorId, kind:'buy'|'sell', item, price, qty? }
 *  rpg:flagSet            { flag, value, previous }
 *  rpg:damaged            { amount, raw, health, source }
 *  rpg:playerDied         { source }
 *  rpg:promptChanged      { text, key, targetId, kind } | { text:null }
 *  rpg:saved              { slot, version, bytes }
 *  rpg:loaded             { slot, version }
 *  rpg:notify             { text, kind }   kind: info|good|bad|quest|level|
 *                                                cred|perk|chrome|hack|system|warning
 *
 *  EVENTS CONSUMED (emit these and the RPG reacts):
 *    combat:kill   { xp?, cred?, tag?, tier?, position? }  -> XP, cred, loot drop
 *    player:damage { amount, source? }                      -> health loss
 *    city:ready    (City metadata)                          -> resolves locations
 *
 * ---------------------------------------------------------------------------
 *  NOTES FOR THE HUD
 * ---------------------------------------------------------------------------
 *  - This system does NOT set `ctx.state.inMenu`. If you open a full-screen
 *    panel (inventory, breach, dialogue) you own that flag.
 *  - The only key this system reads is `interact` (E), and only when no
 *    dialogue is running and `ctx.state.inMenu` is false. Set
 *    `ctx.rpg.interactionEnabled = false` to take it over entirely.
 *  - `rpg:promptChanged` fires when the "press E to …" target changes, so you
 *    can render an interaction prompt without polling.
 *  - All gameplay logic runs in `fixedUpdate`, so nothing here is framerate
 *    dependent.
 */

import { System } from '../engine/Engine.js';
import { RpgCore } from './Core.js';

/** Items the player starts the run with, in order. */
const STARTING_KIT = [
  { templateId: 'w_pistol', rarity: 'uncommon', equip: true },
  { templateId: 'w_baton', rarity: 'common', equip: true },
  { templateId: 'a_jacket', rarity: 'common', equip: true },
  { templateId: 'a_boots', rarity: 'common', equip: true },
  { templateId: 'c_maxdoc', qty: 3 },
  { templateId: 'qh_ping', deck: 0 },
];

export class RPG extends System {
  static id = 'rpg';
  order = 70;

  constructor({ seed = 20771 } = {}) {
    super();
    this.seed = seed;
    /** @type {RpgCore|null} */
    this.core = null;
    this.interactionEnabled = true;
    this._prompt = null;
    this._lastTimeOfDay = null;
  }

  async init(ctx) {
    this.ctx = ctx;

    const storage = typeof localStorage !== 'undefined' ? localStorage : null;
    this.core = new RpgCore({
      emit: (type, payload) => ctx.events.emit(type, payload),
      seed: this.seed,
      storage,
    });

    // City may already be up (City is order 40, we are 70); otherwise wait.
    if (ctx.city) this.core.setCity(ctx.city);
    else this._offCity = ctx.events.once('city:ready', (city) => this.core.setCity(city));

    this._grantStartingKit();

    // --- events we consume -------------------------------------------------
    this._offKill = ctx.events.on('combat:kill', (e = {}) => {
      this.core.addXp(e.xp ?? 45, 'combat');
      if (e.cred) this.core.addCred(e.cred);
      if (e.tag) this.core.notifyKill(e.tag, 1);
      this.core.dropLoot({ tier: e.tier ?? 1, source: 'kill', position: e.position ?? null });
    });
    this._offHurt = ctx.events.on('player:damage', (e = {}) => {
      this.core.damage(e.amount ?? 10, e.source ?? 'world');
    });

    ctx.rpg = this;
    this._lastTimeOfDay = ctx.state.timeOfDay;
    ctx.events.emit('rpg:ready', { snapshot: this.core.getSnapshot() });
  }

  _grantStartingKit() {
    for (const entry of STARTING_KIT) {
      const res = this.core.giveItem(entry.templateId, {
        rarity: entry.rarity ?? null,
        level: 1,
        qty: entry.qty ?? 1,
      });
      if (!res.ok || !res.item) continue;
      if (entry.equip) this.core.equipItem(res.item.uid);
      if (entry.deck !== undefined) this.core.equipHack(res.item.uid, entry.deck);
    }
    this.core.deck.fill();
  }

  fixedUpdate(dt, ctx) {
    const core = this.core;
    if (!core) return;

    const p = ctx.player?.position;
    if (p) core.setPlayerPosition(p.x, p.y, p.z);

    // Convert the sky clock into elapsed game hours, handling midnight wrap.
    const tod = ctx.state.timeOfDay;
    let hours = 0;
    if (this._lastTimeOfDay !== null) {
      hours = tod - this._lastTimeOfDay;
      if (hours < 0) hours += 24;
      if (hours > 6) hours = 0; // a teleporting clock is not elapsed time
    }
    this._lastTimeOfDay = tod;

    core.tick(dt, { gameHours: hours });
    this._syncPrompt(ctx);
  }

  _syncPrompt(ctx) {
    const target = this.core.getNearbyInteractable();
    const key = target ? `${target.kind}:${target.id}` : null;
    if (key === this._prompt) return;
    this._prompt = key;
    ctx.events.emit('rpg:promptChanged', target
      ? { text: target.prompt, key: 'E', targetId: target.id, kind: target.kind }
      : { text: null, key: null, targetId: null, kind: null });
  }

  update(dt, ctx) {
    if (!this.core || !this.interactionEnabled) return;
    const input = ctx.sys.input;
    if (!input || ctx.state.inMenu) return;
    if (this.core.dialogue.active) return;
    if (input.pressed('interact')) this.core.interact();
  }

  dispose() {
    this._offCity?.();
    this._offKill?.();
    this._offHurt?.();
    this.core = null;
  }

  /* ======================================================================= */
  /*  DELEGATED PUBLIC API — see the contract block at the top of this file.  */
  /* ======================================================================= */

  // reads
  getSnapshot() { return this.core.getSnapshot(); }
  getStats() { return this.core.getStats(); }
  getVitals() { return this.core.getVitals(); }
  getPerkTrees() { return this.core.getPerkTrees(); }
  getCyberware() { return this.core.getCyberware(); }
  getInventory() { return this.core.getInventory(); }
  getQuests() { return this.core.getQuests(); }
  getQuest(id) { return this.core.getQuest(id); }
  getDialogueNode() { return this.core.getDialogueNode(); }
  getBreach() { return this.core.getBreach(); }
  getVendor(id) { return this.core.getVendor(id); }
  getOpenVendor() { return this.core.getOpenVendor(); }
  getFlags() { return this.core.getFlags(); }
  getLocationList() { return this.core.getLocationList(); }
  getLocation(key) { return this.core.getLocation(key); }
  getNearbyInteractable(range) { return this.core.getNearbyInteractable(range); }
  getBuffs() { return this.core.getBuffs(); }

  // progression
  addXp(amount, source) { return this.core.addXp(amount, source); }
  addCred(amount) { return this.core.addCred(amount); }
  addMoney(amount, reason) { return this.core.addMoney(amount, reason); }
  spendAttributePoint(attr) { return this.core.spendAttributePoint(attr); }
  canBuyPerk(id) { return this.core.canBuyPerk(id); }
  buyPerk(id) { return this.core.buyPerk(id); }
  respecPerks() { return this.core.respecPerks(); }

  // cyberware
  canInstallCyberware(id) { return this.core.canInstallCyberware(id); }
  installCyberware(id) { return this.core.installCyberware(id); }
  removeCyberware(id) { return this.core.removeCyberware(id); }

  // inventory
  addItem(item) { return this.core.addItem(item); }
  giveItem(templateId, opts) { return this.core.giveItem(templateId, opts); }
  giveCyberware(id) { return this.core.giveCyberware(id); }
  removeItem(uid, qty) { return this.core.removeItem(uid, qty); }
  removeItemByTemplate(templateId, qty) { return this.core.removeItemByTemplate(templateId, qty); }
  equipItem(uid) { return this.core.equipItem(uid); }
  unequipSlot(slot) { return this.core.unequipSlot(slot); }
  equipHack(uid, index) { return this.core.equipHack(uid, index); }
  unequipHack(index) { return this.core.unequipHack(index); }
  useItem(uid) { return this.core.useItem(uid); }
  dropLoot(opts) { return this.core.dropLoot(opts); }

  // quests
  startQuest(id, opts) { return this.core.startQuest(id, opts); }
  completeObjective(questId, objectiveId) { return this.core.completeObjective(questId, objectiveId); }
  advanceObjective(questId, objectiveId, n) { return this.core.advanceObjective(questId, objectiveId, n); }
  trackQuest(id) { return this.core.trackQuest(id); }
  failQuest(id, outcome) { return this.core.failQuest(id, outcome); }
  notifyKill(tag, n) { return this.core.notifyKill(tag, n); }

  // dialogue
  startDialogue(id, opts) { return this.core.startDialogue(id, opts); }
  chooseDialogueOption(optionId) { return this.core.chooseDialogueOption(optionId); }
  endDialogue() { return this.core.endDialogue(); }

  // hacking
  startBreach(targetId, opts) { return this.core.startBreach(targetId, opts); }
  breachSelect(row, col) { return this.core.breachSelect(row, col); }
  breachUpload() { return this.core.breachUpload(); }
  cancelBreach() { return this.core.cancelBreach(); }
  uploadQuickhack(index, targetId) { return this.core.uploadQuickhack(index, targetId); }

  // economy
  openVendor(id) { return this.core.openVendor(id); }
  closeVendor() { return this.core.closeVendor(); }
  buyFrom(vendorId, uid) { return this.core.buyFrom(vendorId, uid); }
  sellTo(vendorId, uid, qty) { return this.core.sellTo(vendorId, uid, qty); }

  // world state
  setFlag(name, value) { return this.core.setFlag(name, value); }
  clearFlag(name) { return this.core.clearFlag(name); }
  getFlag(name) { return this.core.getFlag(name); }
  damage(amount, source) { return this.core.damage(amount, source); }
  heal(amount) { return this.core.heal(amount); }
  spendStamina(amount) { return this.core.spendStamina(amount); }
  interact() { return this.core.interact(); }

  // saves
  save(slot) { return this.core.save(slot); }
  load(slot) { return this.core.load(slot); }
  hasSave(slot) { return this.core.hasSave(slot); }
  deleteSave(slot) { return this.core.deleteSave(slot); }
  listSaves() { return this.core.listSaves(); }
}
