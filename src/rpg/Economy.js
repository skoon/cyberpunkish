/**
 * Eddies, vendors, stock and price modifiers.
 *
 * Buy price  = value * markup * (1 - discount)
 * Sell price = value * buyRate * (1 + sellBonus)
 *
 * `discount` and `sellBonus` are derived stats driven by Cool and Technical
 * (see Stats.baseDerived) plus perks and per-vendor relationship flags — so
 * talking your way into Marlene's counter prices is worth as much as a perk.
 *
 * Stock is rolled with the seeded LootGenerator and restocks on a game-time
 * clock, so a vendor's shelf is reproducible for a given save.
 *
 * Pure logic — no DOM, no engine imports beyond the loot roller.
 */

import { LootGenerator, makeCyberwareItem, RARITIES } from './Items.js';
import { CYBERWARE } from './Cyberware.js';
import { checkCondition } from './Conditions.js';

/**
 * @typedef {object} VendorDef
 * @property {string} id
 * @property {string} name
 * @property {string} kind
 * @property {string} locationKey
 * @property {number} markup      multiplier on buy price
 * @property {number} buyRate     fraction of value paid when you sell
 * @property {number} restockHours
 * @property {number} stockSeed
 * @property {Array} plan         stock recipe entries
 * @property {object} [requires]  condition to trade at all
 * @property {Record<string, number>} [flagDiscounts] extra discount per world flag
 */
export const VENDORS = Object.freeze([
  {
    id: 'v_vey', name: 'Doc Vey', kind: 'ripperdoc', locationKey: 'ripperdoc',
    markup: 1.15, buyRate: 0.3, restockHours: 24, stockSeed: 90210,
    greeting: 'Cash first. Anaesthetic is extra.',
    flagDiscounts: { vey_discount: 0.1, vey_trusts: 0.05, vey_burned: -0.5 },
    requires: { notFlag: 'vey_burned' },
    plan: [
      { kind: 'cyberware', count: 4, maxTier: 3 },
      { kind: 'roll', type: 'consumable', count: 3 },
    ],
  },
  {
    id: 'v_marlene', name: 'Tin Marlene', kind: 'pawn', locationKey: 'pawn',
    markup: 1.42, buyRate: 0.38, restockHours: 12, stockSeed: 31337,
    greeting: 'Window prices are for tourists.',
    flagDiscounts: { marlene_counter_prices: 0.3, marlene_trusts: 0.06, marlene_enemy: -1 },
    requires: { notFlag: 'marlene_enemy' },
    plan: [
      { kind: 'roll', type: 'weapon', count: 3 },
      { kind: 'roll', type: 'clothing', count: 3 },
      { kind: 'roll', type: 'junk', count: 2 },
    ],
  },
  {
    id: 'v_kaz', name: 'Mama Kaz', kind: 'fixer', locationKey: 'noodle',
    markup: 1.0, buyRate: 0.42, restockHours: 8, stockSeed: 4242,
    greeting: 'Eat something. Then buy something.',
    flagDiscounts: { kaz_honest: 0.08, kaz_haggled: 0.05 },
    plan: [
      { kind: 'roll', type: 'consumable', count: 4 },
      { kind: 'fixed', templateId: 'qh_ping' },
      { kind: 'roll', type: 'quickhack', count: 1 },
    ],
  },
  {
    id: 'v_market', name: 'Night Market Stalls', kind: 'market', locationKey: 'market',
    markup: 1.1, buyRate: 0.34, restockHours: 6, stockSeed: 5150,
    greeting: 'Everything is fresh. Nothing is legal.',
    plan: [
      { kind: 'roll', type: 'consumable', count: 3 },
      { kind: 'roll', type: 'clothing', count: 2 },
      { kind: 'roll', type: 'weapon', count: 2 },
      { kind: 'roll', type: 'junk', count: 3 },
    ],
  },
  {
    id: 'v_static', name: 'Static Marta', kind: 'netrunner', locationKey: 'relay',
    markup: 1.25, buyRate: 0.45, restockHours: 24, stockSeed: 6161,
    greeting: 'Software only. I do not touch meat.',
    requires: { streetCred: 2 },
    flagDiscounts: { marta_owes: 0.15, deadair_clean: 0.05 },
    plan: [
      { kind: 'roll', type: 'quickhack', count: 4 },
      { kind: 'roll', type: 'consumable', count: 2 },
    ],
  },
]);

export const VENDOR_BY_ID = Object.freeze(Object.fromEntries(VENDORS.map((v) => [v.id, v])));

export function getVendor(id) {
  const v = VENDOR_BY_ID[id];
  if (!v) throw new RangeError(`Unknown vendor id "${id}"`);
  return v;
}

/**
 * @typedef {object} EconomyHost
 * @property {(type:string, payload:object) => void} emit
 * @property {object} inventory
 * @property {() => object} getDerived
 * @property {(flag:string) => any} getFlag
 * @property {() => number} getLevel
 * @property {() => string} nextUid
 * @property {object} view  condition view
 */
export class Economy {
  constructor(host, { money = 1250, defs = VENDORS } = {}) {
    if (!host) throw new TypeError('Economy: host is required');
    this.host = host;
    this.defs = defs;
    this.money = money;
    /** @type {Map<string, {id:string, stock:object[], restocks:number, nextRestockHours:number}>} */
    this.vendors = new Map();
    for (const def of defs) {
      this.vendors.set(def.id, { id: def.id, stock: [], restocks: 0, nextRestockHours: 0 });
    }
    this.openVendorId = null;
  }

  def(id) {
    const d = this.defs.find((v) => v.id === id);
    if (!d) throw new RangeError(`Unknown vendor id "${id}"`);
    return d;
  }

  state(id) {
    const s = this.vendors.get(id);
    if (!s) throw new RangeError(`Unknown vendor id "${id}"`);
    return s;
  }

  /* ---------------------------------------------------------- currency -- */

  /** @returns {{ok:boolean, reason?:string, money:number, delta:number}} */
  addMoney(amount, reason = 'unknown') {
    if (!Number.isFinite(amount)) throw new TypeError(`addMoney: bad amount ${amount}`);
    const delta = Math.round(amount);
    if (delta < 0 && this.money + delta < 0) {
      return { ok: false, reason: 'insufficient-funds', money: this.money, delta: 0 };
    }
    this.money += delta;
    this.host.emit('rpg:moneyChanged', { money: this.money, delta, reason });
    return { ok: true, money: this.money, delta };
  }

  canAfford(amount) { return this.money >= amount; }

  /* ------------------------------------------------------------ pricing -- */

  /** Total buy discount for a vendor: derived stat + relationship flags. */
  discountFor(vendorId) {
    const def = this.def(vendorId);
    let d = this.host.getDerived().vendorDiscount;
    for (const [flag, bonus] of Object.entries(def.flagDiscounts ?? {})) {
      if (this.host.getFlag(flag)) d += bonus;
    }
    return Math.max(-0.5, Math.min(0.6, d));
  }

  buyPrice(vendorId, item) {
    const def = this.def(vendorId);
    const price = item.value * def.markup * (1 - this.discountFor(vendorId));
    return Math.max(1, Math.round(price)) * (item.qty ?? 1);
  }

  sellPrice(vendorId, item, qty = 1) {
    const def = this.def(vendorId);
    const bonus = this.host.getDerived().sellBonus;
    return Math.max(1, Math.round(item.value * def.buyRate * (1 + bonus))) * qty;
  }

  /* -------------------------------------------------------------- stock -- */

  /** Roll a vendor's shelf. Deterministic for (stockSeed, restock count, level). */
  restock(vendorId, { force = false } = {}) {
    const def = this.def(vendorId);
    const st = this.state(vendorId);
    if (!force && st.stock.length && st.nextRestockHours > 0) return st.stock;
    const level = this.host.getLevel();
    const gen = new LootGenerator(def.stockSeed + st.restocks * 7919, {
      nextUid: () => this.host.nextUid(),
    });
    const stock = [];
    for (const entry of def.plan) {
      if (entry.kind === 'fixed') {
        stock.push(gen.rollItem({ templateId: entry.templateId, level, rarity: entry.rarity ?? 'common' }));
      } else if (entry.kind === 'cyberware') {
        const pool = CYBERWARE.filter((c) => (c.tier ?? 1) <= (entry.maxTier ?? 3));
        for (let i = 0; i < entry.count; i++) {
          const ware = pool[Math.floor(gen.rng() * pool.length) % pool.length];
          if (stock.some((s) => s.cyberwareId === ware.id)) continue;
          stock.push(makeCyberwareItem(ware.id, this.host.nextUid()));
        }
      } else {
        for (let i = 0; i < entry.count; i++) {
          stock.push(gen.rollItem({
            level, type: entry.type, tier: entry.tier ?? 1,
            rarity: entry.rarity ?? null,
          }));
        }
      }
    }
    st.stock = stock;
    st.restocks += 1;
    st.nextRestockHours = def.restockHours;
    this.host.emit('rpg:vendorRestocked', { vendorId, count: stock.length });
    return stock;
  }

  /** Advance restock clocks. `hours` is elapsed *game* hours. */
  tick(hours) {
    if (hours <= 0) return;
    for (const st of this.vendors.values()) {
      if (st.nextRestockHours <= 0) continue;
      st.nextRestockHours -= hours;
      if (st.nextRestockHours <= 0) this.restock(st.id, { force: true });
    }
  }

  /* -------------------------------------------------------------- trade -- */

  /** @returns {{ok:boolean, reason?:string, missing?:string[], vendor?:object}} */
  open(vendorId) {
    const def = this.def(vendorId);
    if (def.requires) {
      const check = checkCondition(def.requires, this.host.view);
      if (!check.ok) return { ok: false, reason: 'refused', missing: check.missing };
    }
    this.restock(vendorId);
    this.openVendorId = vendorId;
    const payload = this.snapshot(vendorId);
    this.host.emit('rpg:vendorOpened', payload);
    return { ok: true, vendor: payload };
  }

  close() {
    if (!this.openVendorId) return { ok: false, reason: 'none-open' };
    const vendorId = this.openVendorId;
    this.openVendorId = null;
    this.host.emit('rpg:vendorClosed', { vendorId });
    return { ok: true, vendorId };
  }

  /** Everything the HUD needs to draw a shop window. */
  snapshot(vendorId) {
    const def = this.def(vendorId);
    const st = this.state(vendorId);
    return {
      id: def.id,
      name: def.name,
      kind: def.kind,
      greeting: def.greeting,
      locationKey: def.locationKey,
      discount: Math.round(this.discountFor(vendorId) * 1000) / 1000,
      markup: def.markup,
      buyRate: def.buyRate,
      money: this.money,
      stock: st.stock.map((item) => ({
        item,
        price: this.buyPrice(vendorId, item),
        rarityColor: RARITIES[item.rarity].color,
        affordable: this.money >= this.buyPrice(vendorId, item),
      })),
    };
  }

  /**
   * @returns {{ok:boolean, reason?:string, item?:object, price?:number}}
   */
  buy(vendorId, uid) {
    const st = this.state(vendorId);
    const idx = st.stock.findIndex((i) => i.uid === uid);
    if (idx < 0) return { ok: false, reason: 'not-in-stock' };
    const item = st.stock[idx];
    const price = this.buyPrice(vendorId, item);
    if (this.money < price) return { ok: false, reason: 'cannot-afford', price };
    if (!this.host.inventory.canFit(item)) return { ok: false, reason: 'overweight', price };
    this.addMoney(-price, `buy:${item.templateId}`);
    st.stock.splice(idx, 1);
    const added = this.host.inventory.add(item);
    if (!added.ok) {
      // Refund rather than eat the item — silent loss would be a real bug.
      this.addMoney(price, 'refund');
      st.stock.splice(idx, 0, item);
      return { ok: false, reason: added.reason, price };
    }
    this.host.emit('rpg:tradeCompleted', { vendorId, kind: 'buy', item, price });
    return { ok: true, item, price };
  }

  /**
   * @returns {{ok:boolean, reason?:string, price?:number, item?:object}}
   */
  sell(vendorId, uid, qty = 1) {
    this.def(vendorId);
    const item = this.host.inventory.find(uid);
    if (!item) return { ok: false, reason: 'not-found' };
    if (item.type === 'quest') return { ok: false, reason: 'quest-item' };
    if (item.qty < qty) return { ok: false, reason: 'not-enough' };
    const price = this.sellPrice(vendorId, item, qty);
    const removed = this.host.inventory.remove(uid, qty);
    if (!removed.ok) return { ok: false, reason: removed.reason };
    this.addMoney(price, `sell:${item.templateId}`);
    // Sold stock goes back on the shelf at the vendor's markup.
    const st = this.state(vendorId);
    st.stock.push({ ...item, qty });
    this.host.emit('rpg:tradeCompleted', { vendorId, kind: 'sell', item, price, qty });
    return { ok: true, item, price, qty };
  }

  serialize() {
    return {
      money: this.money,
      vendors: [...this.vendors.values()].map((s) => ({
        id: s.id, restocks: s.restocks, nextRestockHours: s.nextRestockHours,
        stock: s.stock.map((i) => ({ ...i })),
      })),
    };
  }

  deserialize(data) {
    if (!data) return this;
    this.money = data.money ?? this.money;
    for (const s of data.vendors ?? []) {
      if (!this.vendors.has(s.id)) continue; // vendor removed in a later build
      this.vendors.set(s.id, {
        id: s.id,
        restocks: s.restocks ?? 0,
        nextRestockHours: s.nextRestockHours ?? 0,
        stock: (s.stock ?? []).map((i) => ({ ...i })),
      });
    }
    return this;
  }
}
