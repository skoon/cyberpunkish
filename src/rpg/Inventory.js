/**
 * Inventory: stacking, weight/capacity, equip slots and the quickhack deck.
 *
 * Weight counts everything you are carrying, equipped items included. An add
 * that would push you over `capacity` is refused wholesale (partial stacking is
 * a UX trap — you end up with half a stack and no idea why).
 *
 * Pure logic — no DOM, no engine imports.
 */

import { EQUIP_SLOTS, RARITIES, compareItems } from './Items.js';

const STACK_KEY = (item) => `${item.templateId}|${item.rarity}|${item.level}`;

function assertItem(item) {
  if (!item || typeof item !== 'object') throw new TypeError('Inventory: item must be an object');
  for (const key of ['uid', 'templateId', 'type', 'name', 'rarity']) {
    if (item[key] === undefined || item[key] === null) {
      throw new TypeError(`Inventory: item is missing "${key}"`);
    }
  }
  if (!RARITIES[item.rarity]) throw new RangeError(`Inventory: item "${item.uid}" has unknown rarity "${item.rarity}"`);
  if (!Number.isFinite(item.weight) || item.weight < 0) {
    throw new TypeError(`Inventory: item "${item.uid}" has bad weight ${item.weight}`);
  }
  if (!Number.isInteger(item.qty) || item.qty < 1) {
    throw new TypeError(`Inventory: item "${item.uid}" has bad qty ${item.qty}`);
  }
  return item;
}

export class Inventory {
  /**
   * @param {{capacity?:number, deckSize?:number, items?:object[],
   *          equipped?:Record<string,string>, deck?:(string|null)[]}} init
   */
  constructor({ capacity = 100, deckSize = 4, items = [], equipped = {}, deck = [] } = {}) {
    this.capacity = capacity;
    this.deckSize = deckSize;
    /** @type {object[]} */
    this.items = [];
    for (const it of items) this.items.push(assertItem({ ...it }));
    /** @type {Record<string, string|null>} slot -> item uid */
    this.equipped = Object.fromEntries(EQUIP_SLOTS.map((s) => [s, equipped[s] ?? null]));
    /** @type {(string|null)[]} quickhack uids by deck index */
    this.deck = Array.from({ length: deckSize }, (_, i) => deck[i] ?? null);
    this._validateReferences();
  }

  _validateReferences() {
    for (const [slot, uid] of Object.entries(this.equipped)) {
      if (uid && !this.find(uid)) throw new Error(`Inventory: equipped slot "${slot}" references missing item "${uid}"`);
    }
    for (const uid of this.deck) {
      if (uid && !this.find(uid)) throw new Error(`Inventory: deck references missing item "${uid}"`);
    }
  }

  /* --------------------------------------------------------------- reads -- */

  find(uid) { return this.items.find((i) => i.uid === uid) ?? null; }

  /** Total units of a template held (sums stacks). */
  count(templateId) {
    return this.items.reduce((n, i) => (i.templateId === templateId ? n + i.qty : n), 0);
  }

  has(templateId, qty = 1) { return this.count(templateId) >= qty; }

  get weight() {
    return Math.round(this.items.reduce((w, i) => w + i.weight * i.qty, 0) * 100) / 100;
  }

  get free() { return Math.round((this.capacity - this.weight) * 100) / 100; }

  get overweight() { return this.weight > this.capacity; }

  /** @returns {number} number of distinct stacks */
  get size() { return this.items.length; }

  byType(type) { return this.items.filter((i) => i.type === type).sort(compareItems); }

  equippedItem(slot) {
    if (!EQUIP_SLOTS.includes(slot)) throw new RangeError(`Unknown equip slot "${slot}"`);
    const uid = this.equipped[slot];
    return uid ? this.find(uid) : null;
  }

  isEquipped(uid) {
    return Object.values(this.equipped).includes(uid) || this.deck.includes(uid);
  }

  deckItems() { return this.deck.map((uid) => (uid ? this.find(uid) : null)); }

  /** Modifiers contributed by everything currently equipped, keyed by source. */
  equippedModifiers() {
    const out = [];
    for (const slot of EQUIP_SLOTS) {
      const item = this.equippedItem(slot);
      if (item?.mods?.length) out.push({ source: `item:${item.uid}`, mods: item.mods });
    }
    return out;
  }

  /* -------------------------------------------------------------- writes -- */

  /** Would this item fit by weight? */
  canFit(item) {
    assertItem(item);
    return this.weight + item.weight * item.qty <= this.capacity + 1e-6;
  }

  /**
   * Add an item, merging into an existing stack when the template allows it.
   * @returns {{ok:boolean, reason?:string, item?:object, merged?:boolean, overflow?:object}}
   */
  add(item) {
    assertItem(item);
    if (!this.canFit(item)) {
      return { ok: false, reason: 'overweight', item };
    }
    if ((item.maxStack ?? 1) > 1) {
      const key = STACK_KEY(item);
      let remaining = item.qty;
      let merged = false;
      for (const existing of this.items) {
        if (remaining <= 0) break;
        if (STACK_KEY(existing) !== key) continue;
        const room = existing.maxStack - existing.qty;
        if (room <= 0) continue;
        const move = Math.min(room, remaining);
        existing.qty += move;
        remaining -= move;
        merged = true;
      }
      if (remaining <= 0) return { ok: true, merged, item };
      // Leftover starts new stacks, splitting at maxStack.
      let first = null;
      while (remaining > 0) {
        const take = Math.min(item.maxStack, remaining);
        const copy = { ...item, uid: remaining === item.qty ? item.uid : `${item.uid}s${remaining}`, qty: take };
        this.items.push(copy);
        first ??= copy;
        remaining -= take;
      }
      return { ok: true, merged, item: first };
    }
    this.items.push(item);
    return { ok: true, merged: false, item };
  }

  /**
   * @returns {{ok:boolean, reason?:string, removed?:number, item?:object}}
   */
  remove(uid, qty = 1) {
    if (!Number.isInteger(qty) || qty < 1) throw new RangeError(`remove: bad qty ${qty}`);
    const idx = this.items.findIndex((i) => i.uid === uid);
    if (idx < 0) return { ok: false, reason: 'not-found' };
    const item = this.items[idx];
    if (item.qty < qty) return { ok: false, reason: 'not-enough', removed: 0 };
    item.qty -= qty;
    if (item.qty === 0) {
      this.items.splice(idx, 1);
      for (const slot of EQUIP_SLOTS) if (this.equipped[slot] === uid) this.equipped[slot] = null;
      for (let i = 0; i < this.deck.length; i++) if (this.deck[i] === uid) this.deck[i] = null;
    }
    return { ok: true, removed: qty, item };
  }

  /** Remove `qty` units of a template across stacks (consumables, junk, crafting). */
  removeByTemplate(templateId, qty = 1) {
    if (this.count(templateId) < qty) return { ok: false, reason: 'not-enough' };
    let left = qty;
    for (const item of [...this.items]) {
      if (left <= 0) break;
      if (item.templateId !== templateId) continue;
      const take = Math.min(item.qty, left);
      this.remove(item.uid, take);
      left -= take;
    }
    return { ok: true, removed: qty };
  }

  /**
   * @returns {{ok:boolean, reason?:string, slot?:string, item?:object, replaced?:object}}
   */
  equip(uid) {
    const item = this.find(uid);
    if (!item) return { ok: false, reason: 'not-found' };
    if (!item.slot) return { ok: false, reason: 'not-equippable' };
    const prevUid = this.equipped[item.slot];
    const replaced = prevUid ? this.find(prevUid) : null;
    this.equipped[item.slot] = uid;
    return { ok: true, slot: item.slot, item, replaced };
  }

  unequip(slot) {
    if (!EQUIP_SLOTS.includes(slot)) throw new RangeError(`Unknown equip slot "${slot}"`);
    const uid = this.equipped[slot];
    if (!uid) return { ok: false, reason: 'empty' };
    this.equipped[slot] = null;
    return { ok: true, slot, item: this.find(uid) };
  }

  /** Slot a quickhack into the deck. */
  equipHack(uid, index) {
    const item = this.find(uid);
    if (!item) return { ok: false, reason: 'not-found' };
    if (item.type !== 'quickhack') return { ok: false, reason: 'not-a-quickhack' };
    if (!Number.isInteger(index) || index < 0 || index >= this.deck.length) {
      return { ok: false, reason: 'bad-slot' };
    }
    const replacedUid = this.deck[index];
    // A hack may only sit in one slot.
    for (let i = 0; i < this.deck.length; i++) if (this.deck[i] === uid) this.deck[i] = null;
    this.deck[index] = uid;
    return { ok: true, index, item, replaced: replacedUid ? this.find(replacedUid) : null };
  }

  unequipHack(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.deck.length) {
      return { ok: false, reason: 'bad-slot' };
    }
    const uid = this.deck[index];
    if (!uid) return { ok: false, reason: 'empty' };
    this.deck[index] = null;
    return { ok: true, index, item: this.find(uid) };
  }

  /** Grow/shrink the deck when cyberware changes RAM slots. */
  setDeckSize(n) {
    if (!Number.isInteger(n) || n < 1) throw new RangeError(`setDeckSize: bad size ${n}`);
    const next = Array.from({ length: n }, (_, i) => this.deck[i] ?? null);
    this.deck = next;
    this.deckSize = n;
    return this;
  }

  /* ------------------------------------------------------ serialisation -- */

  serialize() {
    return {
      capacity: this.capacity,
      deckSize: this.deckSize,
      items: this.items.map((i) => ({ ...i })),
      equipped: { ...this.equipped },
      deck: [...this.deck],
    };
  }

  static deserialize(data) {
    return new Inventory(data ?? {});
  }
}
