import * as THREE from 'three';
import { System } from '../engine/Engine.js';
import { el, setClass, setStyle, clamp, damp, commas } from './dom.js';
import {
  createState, mergeStats, mergeVitals, mergeInventory, mergeQuest, mergeItem, trackedQuest,
} from './state.js';
import { Vitals } from './hud/Vitals.js';
import { WeaponPanel } from './hud/WeaponPanel.js';
import { Compass, Minimap, Waypoint } from './hud/Nav.js';
import { QuestTracker, StatusRow } from './hud/QuestTracker.js';
import { Crosshair } from './hud/Crosshair.js';
import { DamageFx } from './hud/DamageFx.js';
import { Toasts } from './hud/Toasts.js';
import { Scanner } from './Scanner.js';
import { Dialogue } from './Dialogue.js';
import { Breach } from './Breach.js';
import { Menus, PauseMenu } from './Menus.js';

const DEG = 180 / Math.PI;

/** Scratch for reading the drawing buffer size when a probe reports itself. */
const _bufSize = new THREE.Vector2();

const MODE_LABELS = { auto: 'FULL AUTO', semi: 'SEMI', burst: 'BURST', charge: 'CHARGE', single: 'SINGLE' };
const MODE_SETS = {
  auto: ['SEMI', 'BURST', 'FULL AUTO'],
  semi: ['SEMI', 'BURST'],
  burst: ['SEMI', 'BURST', 'FULL AUTO'],
  charge: ['TAP', 'CHARGE'],
};
/** Known weapon ids from the Weapons system, mapped to a glyph and a class. */
const WEAPON_ICONS = { wasp: 'rifle', magnat: 'pistol', voltline: 'shotgun' };
const WEAPON_KINDS = { wasp: 'SMG // KINETIC', magnat: 'POWER REVOLVER', voltline: 'TECH RAILGUN' };

/**
 * Diegetic HUD, menus, scanner overlay, dialogue and inventory UI.
 *
 * Everything is DOM inside `#ui-root`, built once at init and mutated in place;
 * no panel is rebuilt per frame. The whole interface is written to survive the
 * RPG and Weapons systems not existing yet — it subscribes to their events, and
 * falls back to a self-driving placeholder simulation when nothing answers.
 *
 * Events consumed (all optional):
 *   rpg:statsChanged, rpg:xpGained, rpg:levelUp, rpg:itemAdded, rpg:questUpdated,
 *   rpg:dialogueStart, rpg:dialogueNode, rpg:dialogueEnd, rpg:hackStart, rpg:notify,
 *   player:damage / rpg:damage, player:land, input:pointerlock,
 *   weapon:fire, weapon:reload, weapon:switch, weapon:hit
 *
 * Events emitted:
 *   ui:menu {open, id}         — a full-screen panel opened or closed
 *   ui:scanner {active}        — optical scanner toggled
 *   ui:dialogueChoice {choice} — the player picked a conversation line
 *   ui:breachResult {result, daemons}
 */
export class HUD extends System {
  static id = 'hud';
  order = 90;

  constructor() {
    super();
    this.state = createState();
    this._offs = [];
    this._menu = null;        // 'inventory' | 'character' | 'journal' | null
    this._paused = false;
    this._wasLocked = false;
    this._drift = { x: 0, y: 0, vx: 0, vy: 0 };
    this._lastYaw = 0;
    this._lastPitch = 0;
    this._w = 1600;
    this._h = 900;
    this._weaponLive = false;
    this._rpgLive = false;
    this._fireCooldown = 0;
    this._reloadT = 0;
    this._critT = 0;
    this._mockT = 0;
    this._elapsed = 0;
    this._v = new THREE.Vector3();
  }

  async init(ctx) {
    this.ctx = ctx;
    const host = document.getElementById('ui-root');
    if (!host) return;

    this.root = el('div', 'hud-root', { parent: host });

    // --- optical layer: scanlines, curvature, chromatic edge, vignette -------
    this.optic = el('div', 'optic', { parent: this.root });
    this.optic.innerHTML = '<span class="op-scan"></span><span class="op-roll"></span>'
      + '<span class="op-vig"></span><span class="op-fringe"></span><span class="op-grain"></span>'
      + '<span class="op-flick"></span>';

    // --- the HUD proper (drifts with head movement) -------------------------
    this.hud = el('div', 'hud', { parent: this.root });
    this.tl = el('div', 'cluster tl', { parent: this.hud });
    this.tc = el('div', 'cluster tc', { parent: this.hud });
    this.tr = el('div', 'cluster tr', { parent: this.hud });
    this.bl = el('div', 'cluster bl', { parent: this.hud });
    this.br = el('div', 'cluster br', { parent: this.hud });
    this.mr = el('div', 'cluster mr', { parent: this.hud });

    this.tracker = new QuestTracker(this.tl);
    this.compass = new Compass(this.tc);
    this.statusRow = new StatusRow(this.tc);
    this.minimap = new Minimap(this.tr);
    this.vitals = new Vitals(this.bl);
    this.weapon = new WeaponPanel(this.br);
    this.toasts = new Toasts(this.mr);

    this.waypoint = new Waypoint(this.root);
    this.crosshair = new Crosshair(this.root);
    this.damage = new DamageFx(this.root);

    // System readout in the corner — pure flavour, but it sells the implant.
    this.sysline = el('div', 'sysline', { parent: this.hud });
    this.sysline.innerHTML = '<span class="sl-a">KIROSHI OPTICS MK.3</span>'
      + '<span class="sl-b">FW 4.2.11</span><span class="sl-c">◈ LINK</span>';

    this.scanner = new Scanner(this.root, ctx);
    this.dialogue = new Dialogue(this.root, this);
    this.breach = new Breach(this.root, this);
    this.menus = new Menus(this.root, this);
    this.pause = new PauseMenu(this.root, this);

    this._ads = false;
    this._waypoints = this._makeWaypoints(ctx);
    this.compass.pois = this._waypoints.map((w) => ({ bearing: 0, color: w.color }));
    this.minimap.markers = this._waypoints.map((w) => ({ x: w.x, z: w.z, color: w.color }));

    this._wire(ctx);
    this._greet();

    // Trigger the boot-in animation while the loading curtain is still up.
    requestAnimationFrame(() => this.root.classList.add('booted'));
  }

  // ------------------------------------------------------------------ wiring
  _on(type, fn) {
    this._offs.push(this.ctx.events.on(type, fn));
  }

  _wire(ctx) {
    const s = this.state;

    // ---- RPG (may never fire) ----
    this._on('rpg:statsChanged', (p) => { this._rpgLive = true; mergeStats(s, p); });
    this._on('rpg:vitalsChanged', (p) => { this._rpgLive = true; mergeVitals(s, p); });
    this._on('rpg:ramChanged', (p) => {
      this._rpgLive = true;
      if (typeof p?.ram === 'number') s.ram = p.ram;
      if (typeof p?.max === 'number') s.ramMax = p.max;
    });
    this._on('rpg:moneyChanged', (p) => {
      const money = Number(p?.money);
      if (!Number.isFinite(money)) return;
      const delta = Number(p?.delta) || 0;
      s.eddies = money;
      if (delta) {
        this.toasts.push('cred', `${delta > 0 ? '+' : '−'}${commas(Math.abs(delta))} €$`,
          String(p?.reason ?? 'TRANSFER').toUpperCase());
      }
    });
    this._on('rpg:inventoryChanged', (p) => {
      this._rpgLive = true;
      if (mergeInventory(s, p) && this._menu === 'inventory') this.menus.setTab('inventory');
    });
    this._on('rpg:questTracked', (p) => {
      if (p?.questId) s.trackedQuest = p.questId;
    });
    this._on('rpg:credGained', (p) => {
      if (typeof p?.level === 'number') s.streetCred = p.level;
    });
    this._on('rpg:perkUnlocked', (p) => {
      this.toasts.push('level', String(p?.perk?.name ?? p?.name ?? 'PERK UNLOCKED').toUpperCase(), 'PERK ACQUIRED');
    });
    this._on('rpg:playerDied', () => {
      this.damage.glitchBurst(1);
      this.toasts.push('warn', 'FLATLINED', 'TRAUMA TEAM DISPATCHED');
    });
    this._on('rpg:daemonUploaded', (p) => this.onDaemonUploaded(p?.daemon ?? p));
    this._on('rpg:xpGained', (p) => {
      this._rpgLive = true;
      const amt = Number(p?.amount ?? p?.xp ?? p) || 0;
      if (typeof p?.into === 'number') s.xp = p.into;
      else if (typeof p?.total === 'number') s.xp = p.total;
      else s.xp += amt;
      if (typeof p?.toNext === 'number') s.xpNext = s.xp + p.toNext;
      if (amt > 0) this.toasts.xp(amt, p?.source ? String(p.source).toUpperCase() : null);
    });
    this._on('rpg:levelUp', (p) => {
      this._rpgLive = true;
      s.level = Number(p?.level ?? s.level + 1) || s.level + 1;
      s.xp = 0;
      s.xpNext = Number(p?.xpNext ?? Math.round(s.xpNext * 1.35));
      this.toasts.levelUp(s.level);
      this._flash('level');
    });
    this._on('rpg:itemAdded', (p) => {
      this._rpgLive = true;
      const it = mergeItem(s, p);
      if (it) this.toasts.item(it);
    });
    this._on('rpg:questUpdated', (p) => {
      this._rpgLive = true;
      if (mergeQuest(s, p)) {
        const q = trackedQuest(s);
        this.toasts.quest(q?.title ?? 'JOB UPDATED', p?.note ?? null);
      }
    });
    this._on('rpg:notify', (p) => {
      const text = typeof p === 'string' ? p : (p?.text ?? p?.message ?? '');
      if (text) this.toasts.push(p?.kind ?? 'warn', String(text).toUpperCase(), p?.sub ?? null);
    });
    this._on('rpg:dialogueStart', (p) => {
      this._rpgLive = true;
      this._speaker = { speaker: p?.speaker, role: p?.title };
      this.startDialogue(this._mapDialogue(p));
    });
    this._on('rpg:dialogueNode', (p) => {
      this._rpgLive = true;
      const mapped = this._mapDialogue(p);
      if (this.dialogue.open) this.dialogue.show(mapped);
      else this.startDialogue(mapped);
    });
    this._on('rpg:dialogueEnd', () => this.closeDialogue());

    this._on('rpg:hackStart', (p) => this.openBreach(p));
    this._on('rpg:hackSelect', (p) => { if (p?.session) this.breach.sync(p.session); });
    this._on('rpg:hackEnd', (p) => {
      this.onBreachEnd(p?.result ?? 'fail', []);
      setTimeout(() => this.closeBreach(), 1400);
    });

    // ---- damage, under whichever name the combat system settles on ----
    const hurt = (p) => this._takeDamage(p);
    this._on('player:damage', hurt);
    this._on('rpg:damage', hurt);
    this._on('rpg:damaged', hurt);
    this._on('player:hurt', hurt);

    this._on('player:land', ({ impact = 0 }) => {
      if (impact > 0.55) this.damage.hit(180, impact * 0.3);
    });

    // ---- weapons (may never fire) ----
    const ammoFrom = (p) => {
      this._weaponLive = true;
      this._applyWeapon(p);
    };
    this._on('weapon:switch', ammoFrom);
    this._on('weapon:ammo', ammoFrom);
    this._on('weapon:reloaded', (p) => { ammoFrom(p); s.weapon.reloading = false; });
    this._on('weapon:fire', (p) => {
      ammoFrom(p);
      if (typeof p?.ammo !== 'number') s.weapon.ammo = Math.max(0, s.weapon.ammo - 1);
      this.crosshair.kick(1);
    });
    this._on('weapon:reload', (p) => {
      ammoFrom(p);
      s.weapon.reloading = true;
      s.weapon.reloadTime = Number(p?.duration ?? p?.time ?? 1.6) || 1.6;
      this._reloadT = s.weapon.reloadTime;
    });
    this._on('weapon:dryfire', () => { this.crosshair.kick(0.35); });
    this._on('weapon:ads', (p) => { this._ads = !!p?.active; });
    this._on('weapon:hit', (p) => {
      this._weaponLive = true;
      const mat = String(p?.material ?? '');
      this.crosshair.hitmarker(
        p?.headshot || /head|crit/i.test(mat) ? 'crit'
          : p?.killed || /kill/i.test(mat) ? 'kill' : 'hit',
      );
    });

    this._on('input:pointerlock', (locked) => {
      document.body.classList.toggle('locked', !!locked);
    });

    // Once everything has booted, take a snapshot of whatever the RPG already
    // knows so the HUD starts on real numbers rather than placeholders.
    this._on('game:ready', () => this._pullInitial());

    // Dialogue shortcuts ride the existing key stream — no extra listeners.
    this._on('input:keydown', (code) => {
      if (this.dialogue.open) {
        if (code === 'Space') { this.dialogue.skip(); return; }
        const m = /^Digit([1-9])$/.exec(code);
        if (m) this.dialogue.pickIndex(Number(m[1]) - 1);
        return;
      }
      if (this._menu && code === 'KeyC') this.menus.setTab('character');
      if (this._menu && code === 'KeyI') this.menus.setTab('inventory');
    });
  }

  /**
   * Folds a weapon payload in. The shipped Weapons system sends
   * { weapon (id), name, slot, ammo, reserve, magSize, mode }; older/other
   * shapes are tolerated.
   */
  _applyWeapon(w) {
    if (!w || typeof w !== 'object') return;
    const t = this.state.weapon;
    if (w.name) t.name = String(w.name).toUpperCase();
    if (w.kind ?? w.class) t.kind = String(w.kind ?? w.class).toUpperCase();
    if (typeof w.ammo === 'number') t.ammo = w.ammo;
    const mag = w.magSize ?? w.mag ?? w.magazine;
    if (typeof mag === 'number' && mag > 0) t.mag = mag;
    if (typeof w.reserve === 'number') t.reserve = w.reserve;
    if (typeof w.spread === 'number') t.spread = w.spread;
    if (w.mode) {
      const mode = MODE_LABELS[String(w.mode).toLowerCase()] ?? String(w.mode).toUpperCase();
      if (mode !== t.mode) {
        t.mode = mode;
        t.modes = MODE_SETS[String(w.mode).toLowerCase()] ?? [mode];
      }
    }
    if (Array.isArray(w.modes)) t.modes = w.modes.map((m) => String(m).toUpperCase());
    if (w.icon) t.icon = w.icon;
    else if (w.weapon) t.icon = WEAPON_ICONS[String(w.weapon)] ?? t.icon;
    if (w.weapon && !w.kind) t.kind = WEAPON_KINDS[String(w.weapon)] ?? t.kind;
    if (typeof w.slot === 'number') t.slot = w.slot;
  }

  _makeWaypoints(ctx) {
    const city = ctx.city;
    const pick = (i, color, label) => {
      const st = city?.streets?.[i];
      return { x: st?.cx ?? 40, z: st?.cz ?? -60, color, label };
    };
    return [
      pick(31, '#ffb03a', 'DEAD DROP'),
      pick(10, '#2ff3ff', 'RIPPERDOC'),
      pick(38, '#ff2d95', 'BREACH POINT'),
    ];
  }

  _greet() {
    // A short opening burst so the interface introduces itself.
    this.toasts.quest('GHOST IN THE ARASAKA WIRE', 'JOB TRACKED');
    this.toasts.push('cred', `${commas(this.state.eddies)} €$`, 'WALLET SYNCED');
    this.toasts.push('hack', 'KIROSHI OPTICS ONLINE', 'MK.3 // FW 4.2.11');
  }

  // ------------------------------------------------------------------ public
  /** @param {'inventory'|'character'|'journal'} tab */
  openMenu(tab = 'inventory') {
    this.closeDialogue(true);
    this.pause.hide();
    this._paused = false;
    this._menu = tab;
    this.menus.show(this.state, tab);
    this._setBlocking(true, tab);
  }

  closeMenu() {
    if (!this._menu) return;
    this._menu = null;
    this.menus.hide();
    this._setBlocking(this._blockingNeeded(), null);
  }

  toggleMenu(tab) {
    if (this._menu === tab || (this._menu && tab === 'inventory' && this._menu !== 'journal')) {
      this.closeMenu();
    } else if (this._menu) {
      this.menus.setTab(tab);
      this._menu = tab;
    } else {
      this.openMenu(tab);
    }
  }

  openPause() {
    this.closeMenu();
    this.closeDialogue(true);
    this._paused = true;
    this.pause.show(this.ctx);
    this._setBlocking(true, 'pause');
  }

  closePause() {
    if (!this._paused) return;
    this._paused = false;
    this.pause.hide();
    this._setBlocking(this._blockingNeeded(), null);
  }

  onPauseAction(act) {
    if (act === 'resume') this.closePause();
    else if (act === 'settings') this.pause.setPage('settings');
    else if (act === 'quit') this.toasts.push('warn', 'DISCONNECT REFUSED', 'NEURAL LINK IS LOAD BEARING');
    else this.openMenu(act);
  }

  /**
   * Graphics panel. The HUD owns no render state — it asks the renderer and the
   * perf guard, both reached through `ctx.sys` per hard rule 1.
   */
  onGraphicsAction(act, value) {
    const ctx = this.ctx;
    if (act === 'quality') {
      ctx.sys.renderer?.setQuality(value, ctx);
      this.pause.syncGraphics(ctx);
    } else if (act === 'adaptive') {
      const guard = ctx.sys.perfguard;
      if (!guard) return;
      guard.setAdaptive(!guard.adaptive);
      this.pause.syncGraphics(ctx);
    } else if (act === 'weather') {
      const w = ctx.state.weather ?? (ctx.state.weather = {});
      w.enabled = w.enabled === false;
      this.pause.syncGraphics(ctx);
    } else if (act === 'probe') {
      this._runFrameProbe();
    } else if (act === 'probeEffects') {
      this._runEffectProbe();
    } else if (act === 'probeCpu') {
      this._runCpuProbe();
    }
  }

  /**
   * Times the frame with shadows off and with post off, so the split between
   * scene submission, shadow pass and the post chain is readable on the machine
   * that actually has the problem. The headless harness runs on SwiftShader and
   * cannot answer this — see ARCHITECTURE.md "Verifying your work".
   */
  /**
   * Median cost of one pipeline render, in ms.
   *
   * Delegates to the renderer, which times back-to-back renders with a GPU
   * sync. An earlier version sampled requestAnimationFrame deltas and was
   * worthless: those are quantised to the display refresh, so every effect
   * appeared to cost exactly one 16.67ms interval.
   */
  async _medianFrameMs(label) {
    this.pause.setDiagnostic(`MEASURING // ${label}`, true);
    // Yield first so the label paints before the sync renders block the thread.
    await new Promise((r) => requestAnimationFrame(r));
    return this.ctx.sys.renderer?.measureFrameMs() ?? 0;
  }

  /**
   * Per-effect cost breakdown. Removes one effect at a time and re-times the
   * frame, so the post chain stops being a single 133ms blob and becomes a
   * ranked list. Uses the renderer's own add/removeEffect, which rebuilds the
   * chain without disposing anything.
   */
  async _runEffectProbe() {
    if (this._probing) return;
    this._probing = true;
    const ctx = this.ctx;
    const renderer = ctx.sys.renderer;
    if (!renderer) { this._probing = false; return; }

    const restore = [];
    try {
      const full = await this._medianFrameMs('FULL');
      const rows = [];

      // The normal buffer is a second full scene submission, not a shader
      // effect, and only SSAO and SSR consume it — so it is worth its own line.
      if (renderer.normalPass?.enabled) {
        renderer.normalPass.enabled = false;
        rows.push(['normalPass', full - await this._medianFrameMs('NORMALPASS OFF')]);
        renderer.normalPass.enabled = true;
      }

      for (const key of Object.keys(renderer.effects)) {
        const effect = renderer.effects[key];
        if (!effect) continue;
        const slot = renderer.slots[key];
        renderer.removeEffect(key, ctx);
        restore.push([key, effect, slot]);
        rows.push([key, full - await this._medianFrameMs(`${key.toUpperCase()} OFF`)]);
        renderer.addEffect(key, effect, ctx, { slot });
        restore.pop();
      }

      rows.sort((a, b) => b[1] - a[1]);
      const top = rows
        .filter(([, saved]) => saved > 0.5)
        .map(([k, saved]) => `${k} ${saved.toFixed(1)}ms`)
        .join(' // ');
      this.pause.setDiagnostic(
        `${this._conditions()} // FULL ${full.toFixed(1)}ms (${Math.round(1000 / full)}fps) // `
        + (top || 'no single effect above 0.5ms'),
      );
    } catch (err) {
      // Never leave the chain missing an effect because a probe threw.
      for (const [key, effect, slot] of restore) renderer.addEffect(key, effect, ctx, { slot });
      if (renderer.normalPass) renderer.normalPass.enabled = true;
      this.pause.setDiagnostic(`EFFECT PROBE FAILED // ${err?.message ?? err}`);
    } finally {
      this._probing = false;
    }
  }

  /**
   * The conditions a reading was taken under. Every probe reports these,
   * because comparing two numbers taken at different presets or resolutions —
   * which is easy to do by accident — produces confident nonsense.
   */
  _conditions() {
    const ctx = this.ctx;
    const gl = ctx.renderer;
    const buf = gl?.getDrawingBufferSize?.(_bufSize);
    const weather = ctx.state?.weather?.enabled === false ? 'weather off' : 'weather on';
    return `[${ctx.state?.quality ?? '?'} // `
      + `${buf ? `${buf.x}x${buf.y}` : '?'} @${gl?.getPixelRatio?.().toFixed(2) ?? '?'} // `
      + `${weather}]`;
  }

  /**
   * Per-system CPU cost. Unlike the render probes this must watch real frames
   * go by — the cost being hunted is in the update loop, so blocking the thread
   * to measure would hide exactly what we are looking for.
   */
  async _runCpuProbe() {
    if (this._probing) return;
    this._probing = true;
    const ctx = this.ctx;
    const engine = ctx.engine;
    if (!engine) { this._probing = false; return; }

    try {
      engine.profileMs.clear();
      engine.profile = true;
      this.pause.setDiagnostic('MEASURING // CPU BY SYSTEM', true);

      // Sample the true frame interval alongside the per-system work. The gap
      // between them is time spent outside our JavaScript entirely — browser
      // style/layout/paint of the HUD, compositing, and waiting on GPU work
      // that render() only queued. Reporting only the work we can see would
      // imply a frame rate the game is not achieving.
      const deltas = [];
      await new Promise((resolve) => {
        const t0 = performance.now();
        const tick = () => {
          deltas.push(ctx.time.unscaledDelta);
          if (performance.now() - t0 >= 3000) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      const rows = engine.profileReport();
      const accounted = rows.reduce((a, [, ms]) => a + ms, 0);
      const usable = deltas.filter((d) => d > 0).sort((a, b) => a - b);
      const frame = usable.length ? usable[usable.length >> 1] * 1000 : 0;
      const gap = frame - accounted;

      const top = rows
        .filter(([, ms]) => ms > 0.2)
        .slice(0, 8)
        .map(([id, ms]) => `${id} ${ms.toFixed(1)}ms`)
        .join(' // ');
      this.pause.setDiagnostic(
        `${this._conditions()} // `
        + `FRAME ${frame.toFixed(1)}ms (${frame > 0 ? Math.round(1000 / frame) : 0}fps) // `
        + `ACCOUNTED ${accounted.toFixed(1)}ms // `
        + `OUTSIDE JS ${gap.toFixed(1)}ms // `
        + (top || 'no system above 0.2ms'),
      );
    } catch (err) {
      this.pause.setDiagnostic(`CPU PROBE FAILED // ${err?.message ?? err}`);
    } finally {
      engine.profile = false;
      this._probing = false;
    }
  }

  async _runFrameProbe() {
    if (this._probing) return;
    this._probing = true;
    const ctx = this.ctx;
    this.pause.setDiagnostic('MEASURING // FULL', true);

    const median = (label) => this._medianFrameMs(label);

    const renderer = ctx.sys.renderer;
    const shadowsWere = ctx.renderer.shadowMap.enabled;
    const postWere = renderer?.mainEffectPass?.enabled ?? true;

    try {
      const full = await median('FULL');

      ctx.renderer.shadowMap.enabled = false;
      ctx.renderer.shadowMap.autoUpdate = false;
      const noShadows = await median('NO SHADOWS');
      ctx.renderer.shadowMap.enabled = shadowsWere;
      ctx.renderer.shadowMap.autoUpdate = shadowsWere;

      if (renderer?.mainEffectPass) renderer.mainEffectPass.enabled = false;
      const noPost = await median('NO POST');
      if (renderer?.mainEffectPass) renderer.mainEffectPass.enabled = postWere;

      const ms = (v) => `${v.toFixed(1)}ms`;
      const fps = (v) => (v > 0 ? Math.round(1000 / v) : 0);
      this.pause.setDiagnostic(
        `${this._conditions()} // `
        + `FULL ${ms(full)} (${fps(full)}fps) // `
        + `NO SHADOWS ${ms(noShadows)} (-${ms(Math.max(0, full - noShadows))}) // `
        + `NO POST ${ms(noPost)} (-${ms(Math.max(0, full - noPost))})`,
      );
    } catch (err) {
      // Restore before surfacing, or a failed probe leaves the pipeline off.
      ctx.renderer.shadowMap.enabled = shadowsWere;
      ctx.renderer.shadowMap.autoUpdate = shadowsWere;
      if (renderer?.mainEffectPass) renderer.mainEffectPass.enabled = postWere;
      this.pause.setDiagnostic(`PROBE FAILED // ${err?.message ?? err}`);
    } finally {
      this._probing = false;
    }
  }

  startDialogue(node) {
    this.closeMenu();
    this.closePause();
    this.dialogue.show(node ?? {});
    this._setBlocking(true, 'dialogue');
  }

  closeDialogue(silent = false) {
    if (!this.dialogue.open) return;
    this.dialogue.hide();
    if (!silent) this._setBlocking(this._blockingNeeded(), null);
  }

  onDialogueChoice(choice) {
    this.ctx.events.emit('ui:dialogueChoice', { choice });
    const core = this._core();
    if (choice?.rpgId && typeof core?.chooseDialogueOption === 'function') {
      // The RPG answers with rpg:dialogueNode / rpg:dialogueEnd.
      core.chooseDialogueOption(choice.rpgId);
      return;
    }
    if (choice?.tone === 'exit') { this.closeDialogue(); return; }
    // Without an RPG to answer, acknowledge the pick so the UI still reads.
    this.dialogue.show({
      text: choice?.reply ?? 'Spark leans back, the chrome in her jaw catching the sign outside. '
        + '"Then we do it the loud way. Give me ninety seconds on the relay and don\'t let '
        + 'anything with a Militech badge get behind you."',
      choices: [
        { id: 'go', text: 'Ninety seconds. Counting.', tone: 'push' },
        { id: 'bye', text: 'Later, Spark.', tone: 'exit' },
      ],
    });
  }

  /**
   * Best-effort snapshot of the RPG's current state. Every call is optional and
   * individually guarded — a partially implemented core still works.
   */
  _pullInitial() {
    const core = this._core();
    if (!core) return;
    const s = this.state;
    try {
      if (typeof core.getStats === 'function') { mergeStats(s, core.getStats()); this._rpgLive = true; }
      if (typeof core.getVitals === 'function') { mergeVitals(s, core.getVitals()); this._rpgLive = true; }
      if (typeof core.getInventory === 'function') mergeInventory(s, core.getInventory());
      if (typeof core.getQuests === 'function') {
        const q = core.getQuests();
        const all = [...(q?.active ?? []), ...(q?.finished ?? [])];
        if (all.length) {
          s.quests = [];
          for (const entry of all) mergeQuest(s, entry);
          if (q.tracked) s.trackedQuest = q.tracked;
        }
      }
    } catch { /* the RPG is still settling; placeholders carry the HUD */ }
  }

  /** The RPG core, wherever the RPG system chose to publish it. */
  _core() {
    const c = this.ctx.rpg ?? this.ctx.sys.rpg?.core ?? this.ctx.sys.rpg;
    return c && typeof c === 'object' ? c : null;
  }

  /** Maps an rpg dialogue payload onto the panel's own vocabulary. */
  _mapDialogue(p) {
    const node = p?.node ?? p ?? {};
    const opts = node.options ?? node.choices ?? [];
    return {
      speaker: node.speaker ?? this._speaker?.speaker,
      role: node.title ?? this._speaker?.role,
      text: node.text,
      choices: opts.map((o) => ({
        id: o.id,
        rpgId: o.id,
        text: o.text ?? o.label ?? '',
        gate: o.gateLabel
          ? { attr: String(o.gateLabel).toUpperCase(), need: '', have: o.locked ? 0 : 1 }
          : null,
        locked: !!o.locked,
        tone: o.exit || /leave|later|goodbye|go\.?$/i.test(o.text ?? '') ? 'exit' : undefined,
      })),
    };
  }

  openBreach(opts) {
    this.closeMenu();
    this.closePause();
    const session = opts?.session;
    if (session && Array.isArray(session.matrix)) {
      const core = this._core();
      this.breach.startExternal(session, (r, c) => core?.breachSelect?.(r, c));
    } else {
      this.breach.start(opts ?? {});
    }
    this._setBlocking(true, 'breach');
  }

  closeBreach() {
    if (!this.breach.open) return;
    this.breach.close();
    this._setBlocking(this._blockingNeeded(), null);
  }

  onDaemonUploaded(d) {
    this.toasts.push('hack', d.name, 'DAEMON UPLOADED');
  }

  onBreachEnd(result, daemons) {
    this.ctx.events.emit('ui:breachResult', { result, daemons });
    if (result === 'success') this.toasts.xp(240, 'BREACH PROTOCOL');
  }

  /** Debug/testing entry point used by the capture scripts. */
  setScanner(on) {
    this.scanner.setActive(!!on);
    this.ctx.events.emit('ui:scanner', { active: !!on });
  }

  /** @param {{amount?:number, direction?:number, world?:{x,y,z}, crit?:boolean}} p */
  _takeDamage(p = {}) {
    const s = this.state;
    const amount = Number(p.amount ?? p.damage ?? 12) || 12;
    let angle = Number(p.direction ?? p.angle);
    if (!Number.isFinite(angle)) {
      const cand = p.world ?? p.from ?? p.position ?? p.source;
      const src = cand && typeof cand === 'object' && typeof cand.x === 'number' ? cand : null;
      if (src && this.ctx.camera) {
        const cam = this.ctx.camera;
        const dx = src.x - cam.position.x;
        const dz = src.z - cam.position.z;
        const yaw = cam.rotation.y;
        // Rotate the world offset into view space, then read it as a bearing.
        const rx = dx * Math.cos(yaw) - dz * Math.sin(yaw);
        const rz = dx * Math.sin(yaw) + dz * Math.cos(yaw);
        angle = Math.atan2(rx, -rz) * DEG;
      } else {
        angle = 0;
      }
    }
    const before = s.health / Math.max(1, s.healthMax);
    if (typeof p.health === 'number') {
      s.health = p.health;
    } else if (!this._rpgLive) {
      const soak = Math.min(s.armor, amount * 0.55);
      s.armor = Math.max(0, s.armor - soak);
      s.health = Math.max(0, s.health - (amount - soak * 0.5));
    }
    const after = s.health / Math.max(1, s.healthMax);
    this.damage.hit(angle, clamp(amount / 40, 0.1, 1));
    if (after < 0.26 && before >= 0.26) this.damage.glitchBurst(1);
    else if (after < 0.26) this.damage.glitchBurst(0.5);
  }

  /** Public alias so tools and other systems can exercise the damage feedback. */
  takeDamage(p) { this._takeDamage(p); }

  toast(kind, title, sub, big) { this.toasts.push(kind, title, sub, big); }

  _flash(kind) {
    this.root.classList.remove(`flash-${kind}`);
    void this.root.offsetWidth;
    this.root.classList.add(`flash-${kind}`);
    clearTimeout(this._flashT);
    this._flashT = setTimeout(() => this.root.classList.remove(`flash-${kind}`), 1400);
  }

  _blockingNeeded() {
    return !!(this._menu || this._paused || this.dialogue.open || this.breach.open);
  }

  _setBlocking(on, id) {
    const ctx = this.ctx;
    if (on) {
      if (!ctx.state.inMenu) this._wasLocked = !!ctx.sys.input?.locked;
      ctx.state.inMenu = true;
      ctx.sys.input?.releaseLock();
    } else {
      ctx.state.inMenu = false;
      this._relock();
    }
    document.body.classList.toggle('ui-open', !!on);
    setClass(this.root, 'blocked', !!on);
    ctx.events.emit('ui:menu', { open: !!on, id: id ?? null });
  }

  /**
   * Pointer lock can only be reacquired from a user gesture; asking for it
   * without one throws in the console, which fails the capture harness. Only
   * try when we know the player had it in the first place.
   */
  _relock() {
    const input = this.ctx.sys.input;
    if (!input || input.locked || !this._wasLocked) return;
    this._wasLocked = false;
    try {
      const p = this.ctx.canvas?.requestPointerLock?.();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* lock is a nicety, never a failure */ }
  }

  // ------------------------------------------------------------------- frame
  update(dt, ctx) {
    if (!this.root) return;
    const input = ctx.sys.input;
    const s = this.state;
    this._elapsed += dt;

    if (input) this._handleInput(input);

    this._simulate(dt, ctx, input);

    const cam = ctx.camera;
    const yaw = cam.rotation.y;
    const pitch = cam.rotation.x;

    // --- optical drift: the overlay lags the eye by a few pixels ------------
    const dYaw = shortAngle(yaw - this._lastYaw);
    const dPitch = pitch - this._lastPitch;
    this._lastYaw = yaw;
    this._lastPitch = pitch;
    const d = this._drift;
    d.vx = damp(d.vx - dYaw * 90, 0, 6, dt);
    d.vy = damp(d.vy - dPitch * 70, 0, 6, dt);
    d.x = clamp(damp(d.x + d.vx * dt * 8, 0, 5.5, dt), -22, 22);
    d.y = clamp(damp(d.y + d.vy * dt * 8, 0, 5.5, dt), -16, 16);
    const breathe = Math.sin(this._elapsed * 0.7) * 0.9;
    setStyle(this.hud, 'transform',
      `translate3d(${(d.x).toFixed(2)}px, ${(d.y + breathe).toFixed(2)}px, 0)`);

    // --- navigation --------------------------------------------------------
    const bearing = ((-yaw * DEG) % 360 + 360) % 360;
    for (let i = 0; i < this._waypoints.length; i++) {
      const w = this._waypoints[i];
      const b = ((Math.atan2(w.x - cam.position.x, -(w.z - cam.position.z)) * DEG) % 360 + 360) % 360;
      this.compass.pois[i].bearing = b;
    }
    this.compass.update(bearing);
    this.minimap.update(ctx.city, cam.position.x, cam.position.z, yaw, this._sectorLabel(cam.position));

    this._updateWaypoint(cam);

    // --- panels ------------------------------------------------------------
    this.vitals.update(s, dt);
    this.weapon.update(s);
    this.tracker.update(trackedQuest(s));
    this.statusRow.update(s.statuses);
    this.toasts.update(dt);

    const moving = Math.min(1, Math.hypot(ctx.player?.velocity?.x ?? 0, ctx.player?.velocity?.z ?? 0) / 7.4);
    const scanning = this.scanner.active;
    // Weapons publishes its cone as a half-angle; project it to screen pixels so
    // the reticle opens to the size of the actual spread.
    const halfAngle = ctx.sys.weapons?._spread;
    const spreadPx = typeof halfAngle === 'number' && Number.isFinite(halfAngle)
      ? Math.tan(halfAngle) * (this._h / 2) / Math.tan((cam.fov * Math.PI) / 360)
      : null;
    this.crosshair.update(dt, {
      spreadPx: spreadPx != null ? spreadPx + (s.weapon.reloading ? 24 : 0) : null,
      spread: s.weapon.spread + (s.weapon.reloading ? 0.5 : 0),
      moving,
      aiming: this._ads ?? !!input?.mouse.right,
      scanning,
      hidden: this._blockingNeeded(),
    });

    const hp = s.health / Math.max(1, s.healthMax);
    this.damage.update(dt, hp);
    this.scanner.update(dt, this._w, this._h);
    this.dialogue.update(dt);
    this.breach.update(dt);
    this.pause.update(this._elapsed, ctx);

    setClass(this.root, 'hurt', hp < 0.5);
    setClass(this.root, 'critical', hp < 0.26);
    setClass(this.root, 'scanning', scanning);
  }

  _handleInput(input) {
    if (input.pressed('pause')) {
      if (this.breach.open) this.closeBreach();
      else if (this.dialogue.open) this.closeDialogue();
      else if (this._menu) this.closeMenu();
      // Settings is a page of the pause overlay, so ESC steps back to the
      // menu list rather than unpausing straight out of it.
      else if (this._paused && this.pause.page === 'settings') this.pause.setPage('root');
      else if (this._paused) this.closePause();
      else this.openPause();
    }
    if (input.pressed('inventory')) {
      if (this.dialogue.open || this.breach.open) { /* modal wins */ }
      else if (this._paused) this.closePause();
      else this.toggleMenu('inventory');
    }
    if (input.pressed('journal')) {
      if (this.dialogue.open || this.breach.open) { /* modal wins */ }
      else if (this._menu === 'journal') this.closeMenu();
      else this.openMenu('journal');
    }
    const canScan = !this._blockingNeeded();
    this.scanner.setActive(canScan && !!input.actions.scan);
  }

  /**
   * Keeps the placeholder numbers alive when no RPG system is answering, so the
   * bars, timers and ammo counter behave instead of sitting frozen.
   */
  _simulate(dt, ctx, input) {
    const s = this.state;
    const acting = !ctx.state.inMenu;

    // Status timers always run — the RPG owns the list, we own the countdown.
    for (const st of s.statuses) {
      if (!st.max) continue;
      st.t -= dt;
      if (st.t <= 0) st.t = st.max; // loop the placeholder effects
    }

    if (s.weapon.reloading) {
      this._reloadT -= dt;
      if (this._reloadT <= 0) {
        s.weapon.reloading = false;
        if (!this._weaponLive) {
          const need = s.weapon.mag - s.weapon.ammo;
          const take = Math.min(need, s.weapon.reserve);
          s.weapon.ammo += take;
          s.weapon.reserve -= take;
        }
      }
    }

    if (this._rpgLive) return;

    // --- stamina + RAM ---
    const sprinting = !!ctx.player?.sprinting;
    s.stamina = clamp(sprinting ? s.stamina - dt * 16 : s.stamina + dt * 22, 0, s.staminaMax);
    s.ram = clamp(s.ram + dt * 0.22, 0, s.ramMax);

    // --- health trickle back so the vignette is not permanent ---
    if (s.health < s.healthMax * 0.6) s.health = Math.min(s.healthMax * 0.6, s.health + dt * 1.4);

    if (this._weaponLive || !input) return;

    // --- placeholder gunplay so the ammo counter is not a static prop ---
    this._fireCooldown = Math.max(0, this._fireCooldown - dt);
    if (acting && input.locked && input.mouse.left && !this._fireCooldown && !s.weapon.reloading) {
      if (s.weapon.ammo > 0) {
        s.weapon.ammo--;
        this._fireCooldown = 60 / 310;
        this.crosshair.kick(1);
        if (Math.random() < 0.4) this.crosshair.hitmarker(Math.random() < 0.25 ? 'crit' : 'hit');
      } else {
        this._startReload();
      }
    }
    if (acting && input.pressed('reload')) this._startReload();
  }

  _startReload() {
    const s = this.state;
    if (s.weapon.reloading || s.weapon.reserve <= 0 || s.weapon.ammo >= s.weapon.mag) return;
    s.weapon.reloading = true;
    s.weapon.reloadTime = 1.55;
    this._reloadT = 1.55;
  }

  _updateWaypoint(cam) {
    const w = this._waypoints[0];
    if (!w) return;
    const dist = Math.hypot(w.x - cam.position.x, w.z - cam.position.z);
    this._v.set(w.x, 6.5, w.z).project(cam);
    const behind = this._v.z > 1;
    let x = (this._v.x * 0.5 + 0.5) * this._w;
    let y = (-this._v.y * 0.5 + 0.5) * this._h;
    if (behind) { x = this._w - x; y = this._h * 0.9; }
    const m = 48;
    const off = behind || x < m || x > this._w - m || y < m || y > this._h - m;
    this.waypoint.update(!this._blockingNeeded(), clamp(x, m, this._w - m), clamp(y, m, this._h - m), dist, off);

    const q = trackedQuest(this.state);
    const step = q?.steps?.find((st) => st.active);
    if (step) step.dist = dist;
  }

  _sectorLabel(pos) {
    const city = this.ctx.city;
    if (!city) return 'SECTOR 00-0';
    const half = city.extent / 2;
    const gx = clamp(Math.floor((pos.x + half) / city.cell), 0, city.grid - 1);
    const gz = clamp(Math.floor((pos.z + half) / city.cell), 0, city.grid - 1);
    return `SECTOR ${String(gz + 1).padStart(2, '0')}-${'ABCDEFGH'[gx] ?? 'K'}`;
  }

  resize(w, h) {
    this._w = w;
    this._h = h;
    this.compass?.resize();
    this.minimap?.resize();
  }

  dispose() {
    clearTimeout(this._flashT);
    for (const off of this._offs) off();
    this._offs.length = 0;
    for (const part of [this.tracker, this.compass, this.statusRow, this.minimap, this.vitals,
      this.weapon, this.toasts, this.waypoint, this.crosshair, this.damage, this.scanner,
      this.dialogue, this.breach, this.menus, this.pause]) {
      part?.dispose?.();
    }
    document.body.classList.remove('ui-open', 'locked');
    this.root?.remove();
    if (this.ctx) this.ctx.state.inMenu = false;
  }
}

function shortAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
