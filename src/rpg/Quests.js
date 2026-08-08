/**
 * Quest definitions and the quest log engine.
 *
 * A quest is a list of stages. A stage is a list of objectives; when every
 * non-optional objective is done the stage resolves — either to a named next
 * stage, to the first branch whose condition passes, or to an outcome that
 * completes the quest. Stages may carry a time limit that fails the quest.
 *
 * Objective triggers:
 *   reach   — player enters `location`'s radius (checked in the fixed tick)
 *   item    — inventory holds `item: { templateId: qty }`
 *   flag    — a world flag is set
 *   kill    — `count` kills tagged `tag`, via QuestLog.notifyKill
 *   hack    — a successful breach on `target`, via QuestLog.notifyHack
 *   talk    — a dialogue graph finishes, via QuestLog.notifyTalk
 *   manual  — completed explicitly by script or effect
 *
 * All location references are keys into the City-derived location table
 * (see Locations.js) — no coordinates appear anywhere in this file.
 *
 * Pure logic — no DOM, no engine imports.
 */

import { assertCondition } from './Conditions.js';
import { assertEffects } from './Effects.js';
import { getLocationDef } from './Locations.js';

export const QUEST_STATES = Object.freeze(['inactive', 'active', 'completed', 'failed']);
const OBJECTIVE_TRIGGERS = new Set(['reach', 'item', 'flag', 'kill', 'hack', 'talk', 'manual']);

/* ========================================================================== */
/*  QUEST CONTENT                                                             */
/* ========================================================================== */

export const QUESTS = Object.freeze([
  /* ------------------------------------------------------------ MAIN ---- */
  {
    id: 'q_main_ghost',
    title: 'Ghost in the Rain',
    type: 'main',
    giver: 'Mama Kaz',
    recommendedLevel: 1,
    autoStart: true,
    summary:
      'A shard nobody will claim, a data core nobody will admit owning, and a '
      + 'voice on the other end that knows your name. Kaz says it is a courier job. '
      + 'Kaz says a lot of things.',
    requires: {},
    stages: [
      {
        id: 's_meet',
        title: 'Find Mama Kaz',
        journal:
          'Kaz left a message on your deck at 03:40: "Come eat. Bring an appetite and no friends."',
        objectives: [
          { id: 'o_find_kaz', text: 'Get to the noodle bar', trigger: 'reach', location: 'noodle' },
          { id: 'o_talk_kaz', text: 'Hear Kaz out', trigger: 'talk', dialogue: 'dlg_kaz' },
        ],
        next: 's_drop',
      },
      {
        id: 's_drop',
        title: 'Pull the shard',
        journal:
          'Rain Alley. Loose panel behind a dead vending machine. Kaz says the courier '
          + 'dropped it there before whoever wanted it caught up with him.',
        onEnter: [{ type: 'notify', text: 'Dead drop marked — Rain Alley', kind: 'quest' }],
        objectives: [
          { id: 'o_drop', text: 'Reach the dead drop', trigger: 'reach', location: 'drop',
            onComplete: [{ type: 'giveItem', templateId: 'q_ghost_shard' }] },
          { id: 'o_shard', text: 'Recover the unmarked shard', trigger: 'item', item: { q_ghost_shard: 1 } },
          { id: 'o_courier', text: 'Ask around the Night Market about the courier', optional: true,
            trigger: 'reach', location: 'market',
            onComplete: [
              { type: 'setFlag', flag: 'ghost_courier_traced', value: true },
              { type: 'addXp', amount: 120 },
            ] },
        ],
        next: 's_datacore',
      },
      {
        id: 's_datacore',
        title: 'Breach the Sector Data Core',
        journal:
          'The shard is keyed to something inside the sector core. Kaz will not say what. '
          + 'You will need to be standing in front of the box to ask it yourself.',
        objectives: [
          { id: 'o_reach_core', text: 'Get to the Sector Data Core', trigger: 'reach', location: 'datacore' },
          { id: 'o_breach', text: 'Breach the core', trigger: 'hack', target: 'datacore' },
          { id: 'o_datamine', text: 'Upload DATAMINE while you are inside', optional: true,
            trigger: 'flag', flag: 'daemon_datamine_v1' },
        ],
        next: 's_wire',
      },
      {
        id: 's_wire',
        title: 'Talk to whatever answered',
        journal:
          'Something in the core said your name before you typed it. It calls itself Wire. '
          + 'It wants out, and it is being very polite about it.',
        objectives: [
          { id: 'o_talk_wire', text: 'Talk to Wire', trigger: 'talk', dialogue: 'dlg_wire' },
        ],
        branches: [
          { when: { flag: 'ghost_sold' }, to: 's_end_corpo' },
          { when: { flag: 'ghost_burned' }, to: 's_end_burn' },
        ],
        next: 's_end_keep',
      },
      {
        id: 's_end_corpo',
        title: 'Deliver Wire to the Spire',
        journal: 'Arasaka pays on receipt. They always have. That is the whole problem with them.',
        objectives: [
          { id: 'o_spire', text: 'Take the shard to the Nakamura-Arasaka Spire', trigger: 'reach', location: 'spire' },
        ],
        complete: 'corpo',
      },
      {
        id: 's_end_burn',
        title: 'Burn it',
        journal: 'Substation 7. Enough current to erase a mind, or whatever a mind is when it is a file.',
        objectives: [
          { id: 'o_burn', text: 'Push the shard into the grid at Substation 7', trigger: 'reach', location: 'substation' },
        ],
        complete: 'burn',
      },
      {
        id: 's_end_keep',
        title: 'Keep it',
        journal: 'Wire is on your deck now. It says it will be quiet. It says that a lot.',
        objectives: [
          { id: 'o_keep', text: 'Decide what Wire is worth', trigger: 'manual' },
        ],
        complete: 'keep',
      },
    ],
    outcomes: {
      corpo: {
        title: 'Sold to the Spire',
        summary: 'You handed Wire to a receptionist who did not look up. The transfer cleared before the lift doors closed.',
        rewards: {
          xp: 1200, cred: 30, money: 9000,
          items: [{ templateId: 'w_pistol', rarity: 'epic' }],
          flags: { sector_corpo_favour: true, wire_free: false },
        },
      },
      burn: {
        title: 'Burned',
        summary: 'Eleven thousand volts and a smell like hot sugar. Nothing screamed. You keep telling people that.',
        rewards: {
          xp: 1500, cred: 90, money: 500,
          items: [{ templateId: 'qh_contagion' }],
          flags: { wire_free: true, sector_corpo_favour: false },
        },
      },
      keep: {
        title: 'Passenger',
        summary: 'It lives in the spare partition behind your quickhacks now. Sometimes it finishes your sentences.',
        rewards: {
          xp: 1000, cred: 50, money: 0, perkPoints: 1,
          items: [{ templateId: 'qh_short_circuit' }],
          flags: { wire_in_deck: true },
        },
      },
    },
  },

  /* ------------------------------------------------------------ SIDE ---- */
  {
    id: 'q_side_chrometax',
    title: 'Chrome Tax',
    type: 'side',
    giver: 'Doc Vey',
    recommendedLevel: 3,
    summary:
      'Sixth Street took a delivery that was already paid for. Doc Vey wants her crates '
      + 'back and does not much care what condition the garage is in afterwards.',
    requires: { level: 2 },
    stages: [
      {
        id: 's_brief',
        title: 'Hear the job from Doc Vey',
        journal: 'Vey is between patients, which means someone is bleeding in the back room and can wait.',
        objectives: [
          { id: 'o_clinic', text: "Get to Doc Vey's clinic", trigger: 'reach', location: 'ripperdoc' },
          { id: 'o_talk_vey', text: 'Take the job', trigger: 'talk', dialogue: 'dlg_vey' },
        ],
        next: 's_garage',
      },
      {
        id: 's_garage',
        title: 'Hit the Chrome Cathedral',
        journal:
          'Sixth Street run the garage like a chapel. Two crates of Biotechnica stock are in '
          + 'the back, under a lock that phones home.',
        objectives: [
          { id: 'o_garage', text: 'Reach the Chrome Cathedral Garage', trigger: 'reach', location: 'garage' },
          { id: 'o_locker', text: 'Breach the stock locker', trigger: 'hack', target: 'garage_locker',
            onComplete: [{ type: 'giveCyberware', cyberwareId: 'cw_subdermal' }] },
          { id: 'o_quiet', text: 'Get in and out without tripping the alarm', optional: true,
            trigger: 'flag', flag: 'chrometax_silent',
            onComplete: [{ type: 'addCred', amount: 60 }] },
          { id: 'o_holo', text: 'Grab the garage camera feed', optional: true,
            trigger: 'item', item: { q_evidence_holo: 1 } },
        ],
        next: 's_return',
      },
      {
        id: 's_return',
        title: 'Take the stock back',
        journal: 'Vey pays in eddies or in chrome. She will pretend the second option is a favour.',
        objectives: [
          { id: 'o_back', text: 'Return to the clinic', trigger: 'reach', location: 'ripperdoc' },
          { id: 'o_hand_over', text: 'Settle up with Vey', trigger: 'talk', dialogue: 'dlg_vey' },
        ],
        branches: [
          { when: { flag: 'chrometax_kept' }, to: 's_kept' },
        ],
        complete: 'returned',
      },
      {
        id: 's_kept',
        title: 'Keep the stock',
        journal: 'Vey will hear about it in a day. Maybe two, if the rain keeps people indoors.',
        objectives: [{ id: 'o_walk', text: 'Walk away', trigger: 'manual' }],
        complete: 'kept',
      },
    ],
    outcomes: {
      returned: {
        title: 'Paid in chrome',
        summary: 'Vey counted the crates twice, then put something warm in your hand and told you not to scratch it.',
        rewards: {
          xp: 450, cred: 20, money: 2200,
          items: [{ cyberware: 'cw_bioconductor' }],
          flags: { vey_trusts: true },
        },
      },
      kept: {
        title: 'Chrome tax',
        summary: 'Two crates of Biotechnica stock and a ripperdoc who will never work on you again.',
        rewards: {
          xp: 450, cred: 10, money: 0,
          items: [{ cyberware: 'cw_titanium_bones' }],
          flags: { vey_burned: true },
        },
      },
    },
  },

  {
    id: 'q_side_deadair',
    title: 'Dead Air',
    type: 'side',
    giver: 'Static Marta',
    recommendedLevel: 5,
    summary:
      'The only station in the sector that plays music instead of adverts went quiet '
      + 'nine days ago. Marta says it is a power problem. Marta is lying by omission.',
    requires: { streetCred: 2 },
    stages: [
      {
        id: 's_signal',
        title: 'Find the relay',
        journal: 'Marta broadcasts from a rooftop mast that is not on any grid map, which is the point.',
        objectives: [
          { id: 'o_relay', text: 'Climb to the pirate relay tower', trigger: 'reach', location: 'relay' },
        ],
        next: 's_power',
      },
      {
        id: 's_power',
        title: 'Get the mast its current back',
        journal:
          'The mast is siphoning from Substation 7 and the grid finally noticed. '
          + 'You can cut the breaker and steal it back, or reroute the load so nobody notices at all.',
        objectives: [
          { id: 'o_sub', text: 'Reach Grid Substation 7', trigger: 'reach', location: 'substation' },
          { id: 'o_breaker', text: 'Breach the breaker controller', trigger: 'hack', target: 'substation_breaker' },
          { id: 'o_reroute', text: 'Reroute the load instead of cutting it', optional: true,
            hidden: { attribute: { technical: 6 } },
            trigger: 'flag', flag: 'deadair_rerouted',
            onComplete: [{ type: 'addXp', amount: 200 }] },
        ],
        next: 's_broadcast',
      },
      {
        id: 's_broadcast',
        title: 'Put her back on air',
        journal: 'Marta has ninety seconds of dead air to fill and forty years of things to say.',
        objectives: [
          { id: 'o_back_relay', text: 'Return to the relay tower', trigger: 'reach', location: 'relay' },
          { id: 'o_air', text: 'Bring the transmitter up', trigger: 'manual' },
        ],
        branches: [
          { when: { flag: 'deadair_rerouted' }, to: 's_clean' },
        ],
        complete: 'blackout',
      },
      {
        id: 's_clean',
        title: 'Nobody noticed',
        journal: 'The grid logged a rounding error. Marta logged a new intro track.',
        objectives: [{ id: 'o_listen', text: 'Listen to the first song', trigger: 'manual' }],
        complete: 'clean',
      },
    ],
    outcomes: {
      blackout: {
        title: 'Four blocks dark',
        summary: 'She is back on air. Four blocks of tenements are not. Marta plays something loud to cover it.',
        rewards: { xp: 600, cred: 30, money: 900, flags: { sector_dark: true, marta_owes: true } },
      },
      clean: {
        title: 'Clean feed',
        summary: 'A perfect siphon. Marta dedicates the graveyard slot to "the tech who reads schematics".',
        rewards: {
          xp: 700, cred: 45, money: 1800,
          items: [{ templateId: 'qh_reboot_optics' }],
          flags: { marta_owes: true, deadair_clean: true },
        },
      },
    },
  },

  /* ------------------------------------------------------------- GIG ---- */
  {
    id: 'q_gig_ledger',
    title: "Tin Man's Ledger",
    type: 'gig',
    giver: 'Tin Marlene',
    recommendedLevel: 6,
    summary:
      'Marlene keeps her debts on paper because paper cannot be breached. Someone took '
      + 'the paper. She would like it back before her clients find out it can be lost.',
    requires: {
      streetCred: 2,
      quest: { id: 'q_side_chrometax', state: 'completed' },
    },
    stages: [
      {
        id: 's_ask',
        title: 'Hear it from Marlene',
        journal: 'She will not say what is in the ledger. That is the interesting part.',
        objectives: [
          { id: 'o_shop', text: 'Get to the pawn shop', trigger: 'reach', location: 'pawn' },
          { id: 'o_talk', text: 'Take the gig', trigger: 'talk', dialogue: 'dlg_marlene' },
        ],
        next: 's_find',
      },
      {
        id: 's_find',
        title: 'Find the ledger',
        journal:
          'The kid who took it sleeps under the Sixth Street overpass with two hundred other people '
          + 'and one very distinctive coat.',
        objectives: [
          { id: 'o_overpass', text: 'Search the Sixth Street overpass', trigger: 'reach', location: 'overpass',
            onComplete: [{ type: 'giveItem', templateId: 'q_ledger' }] },
          { id: 'o_have', text: 'Recover the ledger', trigger: 'item', item: { q_ledger: 1 } },
        ],
        next: 's_choice',
      },
      {
        id: 's_choice',
        title: 'Decide what it is worth',
        journal: 'Nine names in the back that nobody is supposed to be able to read. You can read.',
        objectives: [
          { id: 'o_decide', text: 'Return the ledger — or find a better buyer', trigger: 'manual' },
        ],
        branches: [
          { when: { flag: 'ledger_blackmail' }, to: 's_blackmail' },
        ],
        complete: 'returned',
      },
      {
        id: 's_blackmail',
        title: 'Sell the names',
        journal: 'Nine names. Nine people who would rather pay than be a tenth.',
        objectives: [{ id: 'o_sell', text: 'Make the calls', trigger: 'manual' }],
        complete: 'blackmail',
      },
    ],
    outcomes: {
      returned: {
        title: 'Returned',
        summary: 'Marlene did not thank you. She did open the good cabinet, which is the same thing.',
        rewards: {
          xp: 500, cred: 25, money: 3200,
          items: [{ templateId: 'a_jacket', rarity: 'rare' }],
          flags: { marlene_trusts: true },
        },
      },
      blackmail: {
        title: 'Nine names',
        summary: 'Seven paid inside the hour. One threatened you. One was already dead, which is its own problem.',
        rewards: { xp: 500, cred: 5, money: 7000, flags: { marlene_enemy: true, ledger_sold: true } },
      },
    },
  },

  {
    id: 'q_gig_cardiac',
    title: 'Cardiac Arrest',
    type: 'gig',
    giver: 'Doc Vey',
    recommendedLevel: 4,
    summary:
      'A perfusion case with a live heart in it and four minutes of battery. The buyer is '
      + 'at the Night Market and will not wait, and neither will the heart.',
    requires: { level: 3 },
    stages: [
      {
        id: 's_pickup',
        title: 'Collect the case',
        journal: 'Vey seals it, hands it over, and starts the timer without telling you the number.',
        objectives: [
          { id: 'o_pick', text: 'Collect the perfusion case from the clinic', trigger: 'reach', location: 'ripperdoc',
            onComplete: [
              { type: 'giveItem', templateId: 'q_bloodpump' },
              { type: 'notify', text: 'Perfusion case sealed — battery live', kind: 'warning' },
            ] },
          { id: 'o_case', text: 'Carry the case', trigger: 'item', item: { q_bloodpump: 1 } },
        ],
        next: 's_deliver',
      },
      {
        id: 's_deliver',
        title: 'Get it to the Night Market',
        journal: 'Four minutes. Do not take the scenic route. Do not take a call.',
        timeLimit: 240,
        onTimeout: { fail: 'late' },
        objectives: [
          { id: 'o_market', text: 'Deliver the case to the Night Market', trigger: 'reach', location: 'market' },
        ],
        complete: 'ontime',
      },
    ],
    outcomes: {
      ontime: {
        title: 'Still beating',
        summary: 'The buyer checked the seal, checked the timer, and paid without a word. Somebody lives another decade.',
        rewards: { xp: 650, cred: 30, money: 4000, flags: { cardiac_ontime: true } },
      },
      late: {
        title: 'Cold',
        summary: 'The case chimed once, then stopped. Vey paid you for your time and did not look at you.',
        failed: true,
        rewards: { xp: 150, cred: 0, money: 400, flags: { cardiac_failed: true } },
      },
    },
  },
]);

export const QUEST_BY_ID = Object.freeze(Object.fromEntries(QUESTS.map((q) => [q.id, q])));

export function getQuest(id) {
  const q = QUEST_BY_ID[id];
  if (!q) throw new RangeError(`Unknown quest id "${id}"`);
  return q;
}

/** Static validation of the whole quest table — runs once at import. */
(function validateQuests() {
  const seen = new Set();
  for (const q of QUESTS) {
    if (seen.has(q.id)) throw new Error(`Duplicate quest id "${q.id}"`);
    seen.add(q.id);
    assertCondition(q.requires, `${q.id}.requires`);
    if (!q.stages?.length) throw new Error(`Quest "${q.id}" has no stages`);
    const stageIds = new Set(q.stages.map((s) => s.id));
    const outcomeIds = new Set(Object.keys(q.outcomes ?? {}));
    if (!outcomeIds.size) throw new Error(`Quest "${q.id}" has no outcomes`);
    for (const s of q.stages) {
      assertEffects(s.onEnter, `${q.id}.${s.id}.onEnter`);
      if (!s.objectives?.length) throw new Error(`Stage "${q.id}.${s.id}" has no objectives`);
      const objIds = new Set();
      for (const o of s.objectives) {
        if (objIds.has(o.id)) throw new Error(`Duplicate objective "${o.id}" in "${q.id}.${s.id}"`);
        objIds.add(o.id);
        const trigger = o.trigger ?? 'manual';
        if (!OBJECTIVE_TRIGGERS.has(trigger)) {
          throw new Error(`Objective "${q.id}.${s.id}.${o.id}" has unknown trigger "${trigger}"`);
        }
        if (trigger === 'reach') getLocationDef(o.location);
        if (trigger === 'item' && !o.item) throw new Error(`Objective "${o.id}" needs an item spec`);
        if (trigger === 'flag' && !o.flag) throw new Error(`Objective "${o.id}" needs a flag name`);
        if (trigger === 'kill' && !o.tag) throw new Error(`Objective "${o.id}" needs a kill tag`);
        if (trigger === 'hack' && !o.target) throw new Error(`Objective "${o.id}" needs a hack target`);
        if (trigger === 'talk' && !o.dialogue) throw new Error(`Objective "${o.id}" needs a dialogue id`);
        if (o.hidden) assertCondition(o.hidden, `${q.id}.${s.id}.${o.id}.hidden`);
        assertEffects(o.onComplete, `${q.id}.${s.id}.${o.id}.onComplete`);
      }
      for (const b of s.branches ?? []) {
        assertCondition(b.when, `${q.id}.${s.id}.branch`);
        if (!stageIds.has(b.to)) throw new Error(`Branch in "${q.id}.${s.id}" points at missing stage "${b.to}"`);
      }
      if (s.next && !stageIds.has(s.next)) throw new Error(`Stage "${q.id}.${s.id}" points at missing stage "${s.next}"`);
      if (s.complete && !outcomeIds.has(s.complete)) {
        throw new Error(`Stage "${q.id}.${s.id}" completes into unknown outcome "${s.complete}"`);
      }
      if (s.onTimeout) {
        const target = s.onTimeout.fail ?? s.onTimeout.to;
        if (!outcomeIds.has(target) && !stageIds.has(target)) {
          throw new Error(`Stage "${q.id}.${s.id}" times out into unknown target "${target}"`);
        }
      }
      if (!s.next && !s.complete && !s.branches?.length) {
        throw new Error(`Stage "${q.id}.${s.id}" is a dead end (no next, branches or complete)`);
      }
    }
  }
})();

/* ========================================================================== */
/*  ENGINE                                                                    */
/* ========================================================================== */

/**
 * @typedef {object} QuestHost
 * @property {(type:string, payload:object) => void} emit
 * @property {(effects:Array, ctx:object) => void} applyEffects
 * @property {(rewards:object, meta:object) => object} grantRewards
 * @property {(cond:object) => {ok:boolean, missing:string[]}} check
 * @property {() => Map<string, object>} getLocations
 * @property {(templateId:string) => number} countItem
 * @property {(flag:string) => any} getFlag
 */

export class QuestLog {
  /**
   * @param {QuestHost} host
   * @param {object[]} [defs] quest definitions (defaults to the shipped table)
   */
  constructor(host, defs = QUESTS) {
    if (!host) throw new TypeError('QuestLog: host is required');
    this.host = host;
    this.defs = defs;
    this.byId = Object.fromEntries(defs.map((q) => [q.id, q]));
    /** @type {Map<string, object>} questId -> runtime state */
    this.states = new Map();
    this.tracked = null;
  }

  def(id) {
    const q = this.byId[id];
    if (!q) throw new RangeError(`Unknown quest id "${id}"`);
    return q;
  }

  /* ---------------------------------------------------------- reads ---- */

  /** Runtime state for a quest; always returns an object. */
  getState(id) {
    this.def(id);
    return this.states.get(id) ?? { id, state: 'inactive', stage: null, objectives: {}, outcome: null, timeLeft: null };
  }

  isActive(id) { return this.getState(id).state === 'active'; }
  isCompleted(id) { return this.getState(id).state === 'completed'; }

  active() {
    return [...this.states.values()].filter((s) => s.state === 'active').map((s) => this.snapshot(s.id));
  }

  finished() {
    return [...this.states.values()]
      .filter((s) => s.state === 'completed' || s.state === 'failed')
      .map((s) => this.snapshot(s.id));
  }

  /** Quests not yet started whose prerequisites currently pass. */
  available() {
    return this.defs
      .filter((q) => this.getState(q.id).state === 'inactive' && this.host.check(q.requires).ok)
      .map((q) => ({ id: q.id, title: q.title, type: q.type, giver: q.giver, summary: q.summary }));
  }

  /** A fully-resolved view of a quest for the journal UI. */
  snapshot(id) {
    const def = this.def(id);
    const st = this.getState(id);
    const stageDef = st.stage ? def.stages.find((s) => s.id === st.stage) : null;
    const locations = this.host.getLocations();
    const objectives = (stageDef?.objectives ?? []).map((o) => {
      const os = st.objectives[o.id] ?? { done: false, count: 0 };
      const loc = o.location ? locations.get(o.location) ?? null : null;
      return {
        id: o.id,
        text: o.text,
        optional: Boolean(o.optional),
        done: os.done,
        count: os.count,
        need: o.count ?? 1,
        trigger: o.trigger ?? 'manual',
        locationKey: o.location ?? null,
        location: loc,
        visible: !o.hidden || this.host.check(o.hidden).ok,
      };
    });
    return {
      id: def.id,
      title: def.title,
      type: def.type,
      giver: def.giver,
      summary: def.summary,
      recommendedLevel: def.recommendedLevel ?? 1,
      state: st.state,
      stageId: st.stage,
      stageTitle: stageDef?.title ?? null,
      journal: stageDef?.journal ?? null,
      stageIndex: stageDef ? def.stages.indexOf(stageDef) : -1,
      stageCount: def.stages.length,
      timeLeft: st.timeLeft,
      outcome: st.outcome,
      outcomeTitle: st.outcome ? def.outcomes[st.outcome].title : null,
      outcomeSummary: st.outcome ? def.outcomes[st.outcome].summary : null,
      tracked: this.tracked === def.id,
      objectives,
    };
  }

  /** Every objective with a world location across all active quests. */
  markers() {
    const out = [];
    for (const snap of this.active()) {
      for (const o of snap.objectives) {
        if (o.location && !o.done && o.visible) {
          out.push({ questId: snap.id, questTitle: snap.title, objectiveId: o.id, text: o.text, ...o.location, tracked: snap.tracked });
        }
      }
    }
    return out;
  }

  /* --------------------------------------------------------- writes ---- */

  /** @returns {{ok:boolean, reason?:string, missing?:string[], quest?:object}} */
  start(id, { force = false } = {}) {
    const def = this.def(id);
    const st = this.getState(id);
    if (st.state !== 'inactive') return { ok: false, reason: `already-${st.state}` };
    if (!force) {
      const check = this.host.check(def.requires);
      if (!check.ok) return { ok: false, reason: 'requirements', missing: check.missing };
    }
    this.states.set(id, { id, state: 'active', stage: null, objectives: {}, outcome: null, timeLeft: null });
    if (!this.tracked) this.setTracked(id);
    this.host.emit('rpg:questStarted', { quest: this.snapshot(id) });
    this._enterStage(id, def.stages[0].id);
    return { ok: true, quest: this.snapshot(id) };
  }

  setTracked(id) {
    if (id !== null) this.def(id);
    this.tracked = id;
    this.host.emit('rpg:questTracked', { questId: id });
    return id;
  }

  _enterStage(questId, stageId) {
    const def = this.def(questId);
    const stage = def.stages.find((s) => s.id === stageId);
    if (!stage) throw new RangeError(`Quest "${questId}" has no stage "${stageId}"`);
    const st = this.states.get(questId);
    st.stage = stageId;
    st.objectives = {};
    for (const o of stage.objectives) st.objectives[o.id] = { done: false, count: 0 };
    st.timeLeft = stage.timeLimit ?? null;
    this.host.applyEffects(stage.onEnter ?? [], { questId, stageId });
    this.host.emit('rpg:questUpdated', { quest: this.snapshot(questId), stage: stageId });
    // A stage whose objectives are already satisfied (e.g. you were carrying the
    // item) must not stall — re-evaluate immediately.
    this.evaluate(questId);
  }

  /**
   * Mark an objective done. Safe to call for objectives already done.
   * @returns {{ok:boolean, reason?:string}}
   */
  completeObjective(questId, objectiveId, { silent = false } = {}) {
    const st = this.states.get(questId);
    if (!st || st.state !== 'active') return { ok: false, reason: 'not-active' };
    const stage = this.def(questId).stages.find((s) => s.id === st.stage);
    const objDef = stage.objectives.find((o) => o.id === objectiveId);
    if (!objDef) return { ok: false, reason: 'no-such-objective' };
    const os = st.objectives[objectiveId];
    if (os.done) return { ok: false, reason: 'already-done' };
    os.done = true;
    os.count = objDef.count ?? 1;
    this.host.applyEffects(objDef.onComplete ?? [], { questId, objectiveId });
    if (!silent) {
      this.host.emit('rpg:objectiveCompleted', {
        questId, objectiveId, text: objDef.text, optional: Boolean(objDef.optional),
        quest: this.snapshot(questId),
      });
    }
    this.evaluate(questId);
    return { ok: true };
  }

  /** Increment a counted objective (kills, pickups). */
  advanceObjective(questId, objectiveId, amount = 1) {
    const st = this.states.get(questId);
    if (!st || st.state !== 'active') return { ok: false, reason: 'not-active' };
    const stage = this.def(questId).stages.find((s) => s.id === st.stage);
    const objDef = stage.objectives.find((o) => o.id === objectiveId);
    if (!objDef) return { ok: false, reason: 'no-such-objective' };
    const os = st.objectives[objectiveId];
    if (os.done) return { ok: false, reason: 'already-done' };
    os.count += amount;
    const need = objDef.count ?? 1;
    if (os.count >= need) return this.completeObjective(questId, objectiveId);
    this.host.emit('rpg:questUpdated', { quest: this.snapshot(questId), stage: st.stage, objective: objectiveId });
    return { ok: true, count: os.count, need };
  }

  /** Re-check state-driven triggers (item/flag) and resolve the stage. */
  evaluate(questId) {
    const st = this.states.get(questId);
    if (!st || st.state !== 'active') return;
    const def = this.def(questId);
    const stage = def.stages.find((s) => s.id === st.stage);
    if (!stage) return;

    for (const o of stage.objectives) {
      const os = st.objectives[o.id];
      if (os.done) continue;
      if (o.trigger === 'item') {
        const satisfied = Object.entries(o.item).every(([tpl, qty]) => this.host.countItem(tpl) >= qty);
        if (satisfied) { this.completeObjective(questId, o.id); return; }
      } else if (o.trigger === 'flag') {
        if (this.host.getFlag(o.flag)) { this.completeObjective(questId, o.id); return; }
      }
    }

    const required = stage.objectives.filter((o) => !o.optional);
    const allDone = required.every((o) => st.objectives[o.id]?.done);
    if (!allDone) return;
    this._resolveStage(questId, stage);
  }

  _resolveStage(questId, stage) {
    const def = this.def(questId);
    for (const b of stage.branches ?? []) {
      if (this.host.check(b.when).ok) { this._enterStage(questId, b.to); return; }
    }
    if (stage.complete) { this.complete(questId, stage.complete); return; }
    if (stage.next) { this._enterStage(questId, stage.next); return; }
    // Validated at load: a stage always has a branch, a next or a complete.
    throw new Error(`Quest "${questId}" stage "${stage.id}" resolved with nowhere to go`);
  }

  complete(questId, outcomeId) {
    const def = this.def(questId);
    const st = this.states.get(questId);
    if (!st || st.state !== 'active') return { ok: false, reason: 'not-active' };
    const outcome = def.outcomes[outcomeId];
    if (!outcome) throw new RangeError(`Quest "${questId}" has no outcome "${outcomeId}"`);
    st.state = outcome.failed ? 'failed' : 'completed';
    st.outcome = outcomeId;
    st.timeLeft = null;
    const granted = this.host.grantRewards(outcome.rewards ?? {}, { questId, outcomeId });
    if (this.tracked === questId) {
      const nextTracked = [...this.states.values()].find((s) => s.state === 'active');
      this.setTracked(nextTracked ? nextTracked.id : null);
    }
    const snapshot = this.snapshot(questId);
    this.host.emit(outcome.failed ? 'rpg:questFailed' : 'rpg:questCompleted', {
      quest: snapshot, outcome: outcomeId, outcomeTitle: outcome.title,
      summary: outcome.summary, rewards: granted,
    });
    return { ok: true, outcome: outcomeId, rewards: granted, quest: snapshot };
  }

  fail(questId, outcomeId) {
    const def = this.def(questId);
    if (!def.outcomes[outcomeId]) throw new RangeError(`Quest "${questId}" has no outcome "${outcomeId}"`);
    return this.complete(questId, outcomeId);
  }

  /* -------------------------------------------------------- triggers ---- */

  _forEachActiveObjective(fn) {
    for (const st of [...this.states.values()]) {
      if (st.state !== 'active') continue;
      const stage = this.def(st.id).stages.find((s) => s.id === st.stage);
      if (!stage) continue;
      for (const o of stage.objectives) {
        if (st.objectives[o.id]?.done) continue;
        if (fn(st.id, o) === true) break;
      }
    }
  }

  notifyTalk(dialogueId) {
    this._forEachActiveObjective((questId, o) => {
      if (o.trigger === 'talk' && o.dialogue === dialogueId) {
        this.completeObjective(questId, o.id);
        return true;
      }
      return false;
    });
  }

  notifyHack(target) {
    this._forEachActiveObjective((questId, o) => {
      if (o.trigger === 'hack' && o.target === target) {
        this.completeObjective(questId, o.id);
        return true;
      }
      return false;
    });
  }

  notifyKill(tag, amount = 1) {
    this._forEachActiveObjective((questId, o) => {
      if (o.trigger === 'kill' && o.tag === tag) {
        this.advanceObjective(questId, o.id, amount);
        return true;
      }
      return false;
    });
  }

  /** Called when inventory or flags change. */
  notifyStateChanged() {
    for (const st of [...this.states.values()]) {
      if (st.state === 'active') this.evaluate(st.id);
    }
  }

  /** Proximity check — cheap enough to run every fixed tick. */
  checkProximity(x, z) {
    const locations = this.host.getLocations();
    if (!locations.size) return;
    const hits = [];
    this._forEachActiveObjective((questId, o) => {
      if (o.trigger !== 'reach') return false;
      const loc = locations.get(o.location);
      if (!loc) return false;
      const dx = loc.x - x;
      const dz = loc.z - z;
      if (dx * dx + dz * dz <= loc.radius * loc.radius) hits.push({ questId, objectiveId: o.id, loc });
      return false;
    });
    for (const h of hits) {
      this.host.emit('rpg:locationReached', { key: h.loc.key, name: h.loc.name, questId: h.questId });
      this.completeObjective(h.questId, h.objectiveId);
    }
  }

  /** Fixed-step tick: drives stage time limits. */
  tick(dt) {
    for (const st of [...this.states.values()]) {
      if (st.state !== 'active' || st.timeLeft === null) continue;
      st.timeLeft = Math.max(0, st.timeLeft - dt);
      if (st.timeLeft > 0) continue;
      const stage = this.def(st.id).stages.find((s) => s.id === st.stage);
      st.timeLeft = null;
      const target = stage.onTimeout?.fail ?? stage.onTimeout?.to;
      if (!target) continue;
      if (this.def(st.id).outcomes[target]) this.complete(st.id, target);
      else this._enterStage(st.id, target);
    }
  }

  /* --------------------------------------------------- serialisation ---- */

  serialize() {
    return {
      tracked: this.tracked,
      states: [...this.states.values()].map((s) => ({
        id: s.id, state: s.state, stage: s.stage, outcome: s.outcome,
        timeLeft: s.timeLeft,
        objectives: Object.fromEntries(
          Object.entries(s.objectives).map(([k, v]) => [k, { done: v.done, count: v.count }]),
        ),
      })),
    };
  }

  deserialize(data) {
    this.states.clear();
    this.tracked = null;
    if (!data) return this;
    for (const s of data.states ?? []) {
      // A save that references a quest we no longer ship is corrupt, not "fine".
      this.def(s.id);
      if (!QUEST_STATES.includes(s.state)) throw new Error(`Save has unknown quest state "${s.state}"`);
      this.states.set(s.id, {
        id: s.id, state: s.state, stage: s.stage, outcome: s.outcome,
        timeLeft: s.timeLeft ?? null,
        objectives: Object.fromEntries(
          Object.entries(s.objectives ?? {}).map(([k, v]) => [k, { done: Boolean(v.done), count: v.count ?? 0 }]),
        ),
      });
    }
    if (data.tracked) { this.def(data.tracked); this.tracked = data.tracked; }
    return this;
  }
}
