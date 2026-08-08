/**
 * Quickhacking: the breach protocol puzzle plus the RAM-driven quickhack queue.
 *
 * BREACH PROTOCOL
 * ---------------
 * A square code matrix and a buffer of N slots. Selection alternates axis: the
 * first pick is anywhere in row 0, the next is anywhere in that pick's column,
 * the next anywhere in that pick's row, and so on. A cell can only be used once.
 * A daemon uploads when its code sequence appears as a *contiguous* run inside
 * the buffer.
 *
 * Every generated matrix is guaranteed solvable: the generator first walks a
 * legal path of `bufferSize` cells, then carves the daemon sequences out of
 * contiguous windows of that path. There is always at least one line through
 * the grid that uploads everything.
 *
 * Seeded: `generateBreach({ seed })` is fully deterministic.
 *
 * QUICKHACKS
 * ----------
 * Equipped quickhacks cost RAM. RAM regenerates over time (derived.ramRegen).
 * An applied hack lives for `duration * derived.hackDuration` seconds and then
 * expires. `ICEPICK` from a breach discounts the next uploads.
 *
 * Pure logic — no DOM, no engine imports beyond the seeded RNG.
 */

import { makeRng } from '../engine/Assets.js';

/** Hex codes used on the grid — the classic six. */
export const CODES = Object.freeze(['1C', '55', 'BD', 'E9', '7A', 'FF']);

/**
 * @typedef {object} DaemonDef
 * @property {string} id
 * @property {string} name
 * @property {number} length   sequence length (2-4); longer = better reward
 * @property {string} desc
 * @property {object} reward   consumed by RpgCore.onDaemonSolved
 */
export const DAEMONS = Object.freeze([
  { id: 'datamine_v1', name: 'DATAMINE_V1', length: 2, tierMin: 0,
    desc: 'Siphon loose eddies out of the local wallet cache.',
    reward: { type: 'money', amount: 350 } },
  { id: 'datamine_v2', name: 'DATAMINE_V2', length: 3, tierMin: 0,
    desc: 'Pull component scrap and a shard fragment.',
    reward: { type: 'loot', tier: 1, count: 2 } },
  { id: 'datamine_v3', name: 'DATAMINE_V3', length: 4, tierMin: 1,
    desc: 'Deep pull: quickhack blueprint fragments and hard currency.',
    reward: { type: 'loot', tier: 2, count: 3, money: 900 } },
  { id: 'icepick', name: 'ICEPICK', length: 3, tierMin: 0,
    desc: 'Cheaper uploads for the next 60 seconds.',
    reward: { type: 'buff', id: 'icepick', duration: 60, discount: 1 } },
  { id: 'mass_vuln', name: 'MASS_VULNERABILITY', length: 3, tierMin: 1,
    desc: 'Flags every device on this subnet as vulnerable.',
    reward: { type: 'subnet', effect: 'vulnerable', duration: 90 } },
  { id: 'camera_shutdown', name: 'CAMERA_SHUTDOWN', length: 2, tierMin: 0,
    desc: 'Loops every camera feed on the subnet.',
    reward: { type: 'subnet', effect: 'cameras_down', duration: 120 } },
  { id: 'turret_shutdown', name: 'TURRET_SHUTDOWN', length: 4, tierMin: 2,
    desc: 'Drops the turret grid off the subnet entirely.',
    reward: { type: 'subnet', effect: 'turrets_down', duration: 120 } },
  { id: 'ghostwalk', name: 'GHOSTWALK', length: 4, tierMin: 2,
    desc: 'Rewrites your presence out of the subnet log.',
    reward: { type: 'buff', id: 'ghostwalk', duration: 45, stealth: 25 } },
]);

export const DAEMON_BY_ID = Object.freeze(Object.fromEntries(DAEMONS.map((d) => [d.id, d])));

/** Devices you can breach. `subnet` groups them for MASS_VULNERABILITY. */
export const BREACH_TARGETS = Object.freeze({
  datacore: { id: 'datacore', name: 'Sector Data Core', tier: 2, size: 6, subnet: 'sector', locationKey: 'datacore', difficulty: 1.25 },
  garage_locker: { id: 'garage_locker', name: 'Sixth Street Stock Locker', tier: 1, size: 5, subnet: 'garage', locationKey: 'garage', difficulty: 1.0 },
  substation_breaker: { id: 'substation_breaker', name: 'Substation 7 Breaker', tier: 1, size: 5, subnet: 'grid', locationKey: 'substation', difficulty: 1.1 },
  relay_mast: { id: 'relay_mast', name: 'Pirate Relay Mast', tier: 0, size: 5, subnet: 'grid', locationKey: 'relay', difficulty: 0.9 },
  market_terminal: { id: 'market_terminal', name: 'Night Market Payment Terminal', tier: 0, size: 5, subnet: 'market', locationKey: 'market', difficulty: 0.85 },
  spire_lobby: { id: 'spire_lobby', name: 'Spire Lobby Access Node', tier: 3, size: 7, subnet: 'arasaka', locationKey: 'spire', difficulty: 1.5 },
});

export function getBreachTarget(id) {
  const t = BREACH_TARGETS[id];
  if (!t) throw new RangeError(`Unknown breach target "${id}"`);
  return t;
}

/** Does `seq` appear as a contiguous run inside `buffer`? */
export function containsSequence(buffer, seq) {
  if (!seq.length || seq.length > buffer.length) return false;
  for (let i = 0; i <= buffer.length - seq.length; i++) {
    let match = true;
    for (let j = 0; j < seq.length; j++) {
      if (buffer[i + j] !== seq[j]) { match = false; break; }
    }
    if (match) return true;
  }
  return false;
}

/**
 * Build a solvable breach puzzle.
 *
 * @param {object} opts
 * @param {number} opts.seed
 * @param {number} [opts.size]        matrix edge length
 * @param {number} [opts.bufferSize]  buffer slots (derived.breachBuffer)
 * @param {number} [opts.timeLimit]   seconds (derived.breachTime)
 * @param {number} [opts.tier]        target tier; gates which daemons appear
 * @param {string} [opts.targetId]
 * @param {string} [opts.targetName]
 * @returns {object} breach session state
 */
export function generateBreach({
  seed = 1, size = 5, bufferSize = 6, timeLimit = 20, tier = 1,
  targetId = 'device', targetName = 'Unknown Device', daemonCount = null,
} = {}) {
  if (!Number.isFinite(seed)) throw new TypeError(`generateBreach: bad seed ${seed}`);
  if (size < 3 || size > 8) throw new RangeError(`generateBreach: size ${size} out of range 3-8`);
  const buffer = Math.max(4, Math.min(12, Math.round(bufferSize)));
  const rng = makeRng(seed >>> 0);

  const matrix = Array.from({ length: size }, () => (
    Array.from({ length: size }, () => CODES[Math.floor(rng() * CODES.length) % CODES.length])
  ));

  // --- walk a legal path so the puzzle is guaranteed solvable -------------
  const used = new Set();
  const path = [];
  let axis = 'row';       // first pick is constrained to a row
  let lock = 0;           // row 0
  for (let step = 0; step < buffer; step++) {
    const options = [];
    for (let i = 0; i < size; i++) {
      const r = axis === 'row' ? lock : i;
      const c = axis === 'row' ? i : lock;
      if (!used.has(`${r},${c}`)) options.push({ r, c });
    }
    if (!options.length) break; // dead end — path is shorter, still solvable
    const cell = options[Math.floor(rng() * options.length) % options.length];
    used.add(`${cell.r},${cell.c}`);
    path.push(cell);
    lock = axis === 'row' ? cell.c : cell.r;
    axis = axis === 'row' ? 'col' : 'row';
  }
  const pathCodes = path.map((p) => matrix[p.r][p.c]);

  // --- carve daemons out of windows of that path -------------------------
  const pool = DAEMONS.filter((d) => (d.tierMin ?? 0) <= tier && d.length <= pathCodes.length);
  const wanted = daemonCount ?? Math.max(2, Math.min(4, 2 + tier));
  const daemons = [];
  const chosenIds = new Set();
  for (let i = 0; i < wanted && chosenIds.size < pool.length; i++) {
    let def;
    let guard = 0;
    do {
      def = pool[Math.floor(rng() * pool.length) % pool.length];
      guard++;
    } while (chosenIds.has(def.id) && guard < 64);
    if (chosenIds.has(def.id)) break;
    chosenIds.add(def.id);
    const maxStart = pathCodes.length - def.length;
    const start = maxStart <= 0 ? 0 : Math.floor(rng() * (maxStart + 1)) % (maxStart + 1);
    daemons.push({
      id: def.id,
      name: def.name,
      desc: def.desc,
      sequence: pathCodes.slice(start, start + def.length),
      reward: def.reward,
      solved: false,
    });
  }

  return {
    targetId,
    targetName,
    tier,
    size,
    matrix,
    daemons,
    bufferSize: buffer,
    buffer: [],
    picks: [],
    used: [],
    axis: 'row',
    lock: 0,
    timeLimit,
    timeLeft: timeLimit,
    state: 'running',
    solution: pathCodes,
    // The cells `solution` was read from. Codes alone are ambiguous — several
    // legal cells can carry the same code — so anything that needs to *replay*
    // the guaranteed path (tests, hints, auto-solve) must walk these.
    solutionPath: path,
  };
}

/**
 * A live breach. Wraps the generated state with the selection rules.
 * The HUD renders `session.state`; it never mutates it.
 */
export class BreachSession {
  /**
   * @param {object} state from generateBreach
   * @param {{onDaemon?:Function, onEnd?:Function, emit?:Function}} hooks
   */
  constructor(state, hooks = {}) {
    this.s = state;
    this.hooks = hooks;
    this._usedSet = new Set(state.used ?? []);
  }

  get done() { return this.s.state !== 'running'; }

  /** Cells that are legal right now — the HUD highlights these. */
  legalCells() {
    if (this.done) return [];
    const out = [];
    for (let i = 0; i < this.s.size; i++) {
      const r = this.s.axis === 'row' ? this.s.lock : i;
      const c = this.s.axis === 'row' ? i : this.s.lock;
      if (!this._usedSet.has(`${r},${c}`)) out.push({ r, c, code: this.s.matrix[r][c] });
    }
    return out;
  }

  isLegal(r, c) {
    if (this.done) return false;
    if (r < 0 || c < 0 || r >= this.s.size || c >= this.s.size) return false;
    if (this._usedSet.has(`${r},${c}`)) return false;
    return this.s.axis === 'row' ? r === this.s.lock : c === this.s.lock;
  }

  /**
   * @returns {{ok:boolean, reason?:string, code?:string, solved?:object[], done?:boolean}}
   */
  select(r, c) {
    if (this.done) return { ok: false, reason: 'finished' };
    if (!this.isLegal(r, c)) return { ok: false, reason: 'illegal-cell' };

    const code = this.s.matrix[r][c];
    this.s.buffer.push(code);
    this.s.picks.push({ r, c, code });
    this._usedSet.add(`${r},${c}`);
    this.s.used = [...this._usedSet];
    this.s.lock = this.s.axis === 'row' ? c : r;
    this.s.axis = this.s.axis === 'row' ? 'col' : 'row';

    const solved = [];
    for (const d of this.s.daemons) {
      if (d.solved) continue;
      if (containsSequence(this.s.buffer, d.sequence)) {
        d.solved = true;
        solved.push(d);
        this.hooks.onDaemon?.(d, this.s);
      }
    }

    const allSolved = this.s.daemons.every((d) => d.solved);
    const bufferFull = this.s.buffer.length >= this.s.bufferSize;
    const stuck = this.legalCells().length === 0;
    if (allSolved || bufferFull || stuck) {
      this.finish(allSolved ? 'complete' : bufferFull ? 'buffer-full' : 'stuck');
      return { ok: true, code, solved, done: true };
    }
    return { ok: true, code, solved, done: false };
  }

  /** Give up / upload early with whatever is in the buffer. */
  finish(reason = 'uploaded') {
    if (this.done) return this.result();
    this.s.state = this.s.daemons.some((d) => d.solved) ? 'done' : 'failed';
    this.s.reason = reason;
    const res = this.result();
    this.hooks.onEnd?.(res, this.s);
    return res;
  }

  tick(dt) {
    if (this.done) return;
    this.s.timeLeft = Math.max(0, this.s.timeLeft - dt);
    if (this.s.timeLeft <= 0) this.finish('timeout');
  }

  result() {
    return {
      targetId: this.s.targetId,
      targetName: this.s.targetName,
      state: this.s.state,
      reason: this.s.reason ?? null,
      solved: this.s.daemons.filter((d) => d.solved).map((d) => ({ id: d.id, name: d.name, reward: d.reward })),
      missed: this.s.daemons.filter((d) => !d.solved).map((d) => ({ id: d.id, name: d.name })),
      buffer: [...this.s.buffer],
      success: this.s.state === 'done',
    };
  }
}

/**
 * The RAM pool and the list of quickhacks currently running on targets.
 * Owned by RpgCore; ticked from the fixed update.
 */
export class QuickhackDeck {
  constructor() {
    this.ram = 0;
    this.maxRam = 0;
    /** @type {Array<{uid:string, hackId:string, name:string, targetId:string, effect:string, power:number, timeLeft:number, duration:number}>} */
    this.active = [];
  }

  setMaxRam(max) {
    this.maxRam = max;
    if (this.ram > max) this.ram = max;
    return this.maxRam;
  }

  fill() { this.ram = this.maxRam; return this.ram; }

  /** RAM cost after ICEPICK-style discounts (RpgCore owns the buff timers). */
  costOf(hack, discount = 0) {
    const base = hack?.cost;
    if (!Number.isFinite(base)) throw new TypeError('costOf: quickhack has no numeric cost');
    return Math.max(1, base - discount);
  }

  /**
   * @returns {{ok:boolean, reason?:string, cost?:number, hack?:object}}
   */
  upload(item, targetId, { durationScale = 1, discount = 0 } = {}) {
    if (!item?.hack) return { ok: false, reason: 'not-a-quickhack' };
    const cost = this.costOf(item.hack, discount);
    if (this.ram < cost) return { ok: false, reason: 'no-ram', cost };
    this.ram -= cost;
    const duration = item.hack.duration * durationScale;
    const entry = {
      uid: `${item.templateId}:${targetId}:${this.active.length}`,
      hackId: item.templateId,
      name: item.name,
      targetId,
      effect: item.hack.effect,
      power: item.hack.power,
      duration,
      timeLeft: duration,
    };
    // Re-uploading the same hack on the same target refreshes rather than stacks.
    const existing = this.active.findIndex((a) => a.hackId === entry.hackId && a.targetId === targetId);
    if (existing >= 0) this.active[existing] = entry;
    else this.active.push(entry);
    return { ok: true, cost, hack: entry };
  }

  /** @returns {{expired:object[]}} */
  tick(dt, ramRegen) {
    this.ram = Math.min(this.maxRam, this.ram + ramRegen * dt);
    const expired = [];
    for (let i = this.active.length - 1; i >= 0; i--) {
      const a = this.active[i];
      a.timeLeft -= dt;
      if (a.timeLeft <= 0) { expired.push(a); this.active.splice(i, 1); }
    }
    return { expired };
  }

  activeOn(targetId) { return this.active.filter((a) => a.targetId === targetId); }

  serialize() {
    return {
      ram: Math.round(this.ram * 100) / 100,
      active: this.active.map((a) => ({ ...a })),
    };
  }

  deserialize(data) {
    this.ram = data?.ram ?? this.maxRam;
    this.active = (data?.active ?? []).map((a) => ({ ...a }));
    return this;
  }
}
