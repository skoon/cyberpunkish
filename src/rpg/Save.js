/**
 * Save/load with a version field and a migration guard.
 *
 * A save is a plain JSON object:
 * ```
 * { version, savedAt, slot, stats, perks, cyberware, inventory, quests,
 *   dialogue, flags, economy, hacking, vitals, world }
 * ```
 *
 * `migrate()` walks the MIGRATIONS chain from the file's version up to
 * SAVE_VERSION. A save from a *newer* build than the running code throws — a
 * half-understood save is worse than no save.
 *
 * Storage is injected (`localStorage` in the browser, `MemoryStorage` in tests),
 * so nothing here touches the DOM.
 */

export const SAVE_VERSION = 2;
export const SAVE_KEY_PREFIX = 'nightsector:save:';

/** Minimal localStorage-compatible store, used by the unit tests. */
export class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  clear() { this.map.clear(); }
  key(i) { return [...this.map.keys()][i] ?? null; }
  get length() { return this.map.size; }
}

/**
 * version -> function that upgrades a payload of that version to version + 1.
 * Migrations mutate and return the payload.
 */
export const MIGRATIONS = Object.freeze({
  // v1 kept eddies at the top level and had no street-cred track.
  1: (data) => {
    data.economy = data.economy ?? { money: data.money ?? 0, vendors: [] };
    delete data.money;
    data.stats = data.stats ?? {};
    if (data.stats.credXp === undefined) data.stats.credXp = 0;
    data.hacking = data.hacking ?? { ram: null, active: [], buffs: [] };
    return data;
  },
});

export function migrate(data) {
  if (!data || typeof data !== 'object') throw new TypeError('migrate: save payload must be an object');
  const version = data.version;
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`Save has an invalid version field: ${JSON.stringify(version)}`);
  }
  if (version > SAVE_VERSION) {
    throw new Error(
      `Save version ${version} is newer than this build (${SAVE_VERSION}). Refusing to load.`,
    );
  }
  let out = data;
  for (let v = version; v < SAVE_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`No migration from save version ${v} to ${v + 1}`);
    out = step(out);
    out.version = v + 1;
  }
  return out;
}

export class SaveManager {
  /**
   * @param {{getItem:Function,setItem:Function,removeItem:Function}} storage
   * @param {{prefix?:string}} [opts]
   */
  constructor(storage, { prefix = SAVE_KEY_PREFIX } = {}) {
    if (!storage || typeof storage.getItem !== 'function') {
      throw new TypeError('SaveManager: storage must implement getItem/setItem/removeItem');
    }
    this.storage = storage;
    this.prefix = prefix;
  }

  key(slot) { return `${this.prefix}${slot}`; }

  /** @returns {{ok:true, slot:string, version:number, bytes:number}} */
  write(slot, payload) {
    if (typeof slot !== 'string' || !slot) throw new TypeError('SaveManager.write: slot must be a non-empty string');
    const body = { ...payload, version: SAVE_VERSION, slot, savedAt: Date.now() };
    const json = JSON.stringify(body);
    this.storage.setItem(this.key(slot), json);
    return { ok: true, slot, version: SAVE_VERSION, bytes: json.length };
  }

  /** @returns {object|null} migrated payload, or null when the slot is empty */
  read(slot) {
    const raw = this.storage.getItem(this.key(slot));
    if (raw === null || raw === undefined) return null;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      // Corrupt JSON is a real failure — do not pretend the slot is empty.
      throw new Error(`Save slot "${slot}" is corrupt: ${err.message}`);
    }
    return migrate(parsed);
  }

  has(slot) { return this.storage.getItem(this.key(slot)) !== null; }

  remove(slot) {
    this.storage.removeItem(this.key(slot));
    return { ok: true, slot };
  }

  /** Slot names present in storage, with their metadata. */
  list() {
    const out = [];
    const len = this.storage.length ?? 0;
    for (let i = 0; i < len; i++) {
      const key = this.storage.key(i);
      if (!key || !key.startsWith(this.prefix)) continue;
      const slot = key.slice(this.prefix.length);
      try {
        const parsed = JSON.parse(this.storage.getItem(key));
        out.push({ slot, version: parsed.version, savedAt: parsed.savedAt ?? 0, level: parsed.summary?.level ?? null });
      } catch {
        out.push({ slot, version: null, savedAt: 0, corrupt: true });
      }
    }
    return out.sort((a, b) => b.savedAt - a.savedAt);
  }
}
