/**
 * Placeholder game content. The RPG system owns all of this once it exists —
 * until then the HUD drives itself from here so every panel is populated,
 * testable and screenshot-stable.
 */

export const RARITY = {
  common: { label: 'COMMON', color: '#9fb4c4' },
  uncommon: { label: 'UNCOMMON', color: '#5ce68a' },
  rare: { label: 'RARE', color: '#3fb6ff' },
  epic: { label: 'EPIC', color: '#c46bff' },
  legendary: { label: 'LEGENDARY', color: '#ffb03a' },
};

export const ITEMS = [
  {
    id: 'g58', name: 'KANG TAO G-58 "DIAN"', kind: 'SMART PISTOL', icon: 'pistol',
    rarity: 'legendary', qty: 1, equipped: true, level: 12, weight: 2.4, value: 14250,
    stats: [['DPS', '184.6'], ['DMG', '42-61'], ['RPM', '310'], ['ACC', '68%'], ['CRIT', '19% / 2.1x']],
    mods: ['SMART-LINK TARGETING', 'RICOCHET CHAMBER'],
    desc: 'Kang Tao\'s smart-link platform. Rounds curve to the target once the '
      + 'optical implant has painted it. Illegal in four districts, sold openly in six.',
  },
  {
    id: 'lex', name: 'MILITECH M-10AF LEXINGTON', kind: 'POWER PISTOL', icon: 'pistol',
    rarity: 'rare', qty: 1, level: 9, weight: 2.1, value: 3120,
    stats: [['DPS', '121.0'], ['DMG', '38-44'], ['RPM', '260'], ['ACC', '74%'], ['CRIT', '11% / 1.8x']],
    mods: ['RICOCHET +1'],
    desc: 'Militech surplus. Bounces rounds off ferroconcrete like it was designed to — '
      + 'because it was.',
  },
  {
    id: 'satori', name: 'SATORI', kind: 'MONO-KATANA', icon: 'blade',
    rarity: 'epic', qty: 1, level: 11, weight: 3.0, value: 8800,
    stats: [['DPS', '241.3'], ['DMG', '96-140'], ['ATK/S', '1.9'], ['BLEED', '38%'], ['CRIT', '31% / 2.4x']],
    mods: ['MONOMOLECULAR EDGE'],
    desc: 'A single molecule wide at the edge. It does not cut so much as decline to '
      + 'acknowledge the thing in its way.',
  },
  {
    id: 'camo', name: 'OPTICAL CAMO MK.3', kind: 'CYBERWARE / INTEGUMENTARY', icon: 'optic',
    rarity: 'epic', qty: 1, equipped: true, level: 10, weight: 0, value: 12000,
    stats: [['DURATION', '9.5s'], ['COOLDOWN', '38s'], ['STEALTH', '+42%']],
    mods: [],
    desc: 'Refractive dermal weave. Nine and a half seconds of not existing, then a '
      + 'thirty-eight second reminder that you do.',
  },
  {
    id: 'synap', name: 'SYNAPTIC ACCELERATOR', kind: 'CYBERWARE / FRONTAL CORTEX', icon: 'chip',
    rarity: 'rare', qty: 1, equipped: true, level: 8, weight: 0, value: 6400,
    stats: [['TIME DILATION', '0.32x'], ['TRIGGER', 'DETECTED'], ['DURATION', '4.0s']],
    mods: [],
    desc: 'Slows your perception when someone paints you. Does nothing at all for '
      + 'the bill afterwards.',
  },
  {
    id: 'subd', name: 'SUBDERMAL ARMOR MK.2', kind: 'CYBERWARE / INTEGUMENTARY', icon: 'armor',
    rarity: 'uncommon', qty: 1, equipped: true, level: 6, weight: 0, value: 2200,
    stats: [['ARMOR', '+128'], ['MITIGATION', '+9%']],
    mods: [],
    desc: 'Woven titanium mesh under the skin. Turns a fatal round into a bruise and '
      + 'a very expensive follow-up appointment.',
  },
  {
    id: 'ice', name: 'BLACK ICE SHARD', kind: 'QUICKHACK / ULTIMATE', icon: 'hack',
    rarity: 'legendary', qty: 1, level: 12, weight: 0, value: 21000,
    stats: [['RAM COST', '6'], ['DURATION', '12s'], ['RANGE', '32m'], ['UPLOAD', '2.4s']],
    mods: [],
    desc: 'Feeds a hostile daemon back up the netrunner\'s own link. What it leaves '
      + 'behind is technically still a person.',
  },
  {
    id: 'overheat', name: 'OVERHEAT', kind: 'QUICKHACK / COVERT', icon: 'bolt',
    rarity: 'rare', qty: 1, level: 7, weight: 0, value: 1800,
    stats: [['RAM COST', '3'], ['DURATION', '8s'], ['RANGE', '28m'], ['THERMAL', '124/s']],
    mods: [],
    desc: 'Runs the target\'s cooling loop backwards. Cheap, loud, and impossible to '
      + 'mistake for an accident.',
  },
  {
    id: 'maxdoc', name: 'MAXDOC MK.II', kind: 'CONSUMABLE / TRAUMA', icon: 'med',
    rarity: 'uncommon', qty: 7, level: 1, weight: 0.1, value: 220,
    stats: [['HEAL', '60%'], ['OVER', '4s'], ['CHARGES', '7']],
    mods: [],
    desc: 'Autoinjector. Sixty percent of you, back, in four seconds.',
  },
  {
    id: 'bounce', name: 'BOUNCE BACK MK.I', kind: 'CONSUMABLE / TRAUMA', icon: 'med',
    rarity: 'common', qty: 3, level: 1, weight: 0.1, value: 90,
    stats: [['HEAL', '25%'], ['OVER', '10s']],
    mods: [],
    desc: 'Street-grade regenerative. Tastes like copper and old promises.',
  },
  {
    id: 'ammo-p', name: 'PISTOL ROUNDS', kind: 'AMMUNITION', icon: 'ammo',
    rarity: 'common', qty: 312, level: 1, weight: 0, value: 3,
    stats: [['CALIBER', '10MM'], ['STACK', '312 / 500']],
    mods: [],
    desc: 'Standard 10mm caseless. Everyone in the Sector takes it as currency.',
  },
  {
    id: 'grenade', name: 'THERMAL GRENADE', kind: 'THROWABLE', icon: 'grenade',
    rarity: 'uncommon', qty: 4, level: 5, weight: 0.4, value: 400,
    stats: [['DMG', '480'], ['RADIUS', '5.2m'], ['THERMAL', '100%']],
    mods: [],
    desc: 'Burns at 2400K for a little under two seconds. Nothing organic argues.',
  },
  {
    id: 'jacket', name: 'SAMURAI TOUR JACKET', kind: 'OUTER TORSO', icon: 'cloth',
    rarity: 'epic', qty: 1, equipped: true, level: 10, weight: 1.2, value: 9600,
    stats: [['ARMOR', '214'], ['THERMAL RES', '+18%'], ['SLOTS', '3']],
    mods: ['ARMADILLO', 'ARMADILLO', '— EMPTY —'],
    desc: 'Genuine 2013 tour jacket. The bloodstain on the lining is not yours and '
      + 'was not cheap to keep.',
  },
  {
    id: 'shard1', name: 'ENCRYPTED SHARD :: "WIRE"', kind: 'QUEST ITEM', icon: 'shard',
    rarity: 'rare', qty: 1, level: 1, weight: 0, value: 0,
    stats: [['ENCRYPTION', 'ARASAKA T-4'], ['SIZE', '840 EB']],
    mods: [],
    desc: 'Whatever is on this got four people killed in Kabuki last night. '
      + 'The encryption is military. So was the courier.',
  },
  {
    id: 'scrap', name: 'SCAVENGER DATASHARD', kind: 'JUNK', icon: 'junk',
    rarity: 'common', qty: 12, level: 1, weight: 0.05, value: 12,
    stats: [['SALVAGE', '3x COMPONENTS']],
    mods: [],
    desc: 'Wiped, cracked, worthless. Disassembles into something marginally less so.',
  },
  {
    id: 'creds', name: 'MILITECH CREDCHIP', kind: 'JUNK', icon: 'eddie',
    rarity: 'common', qty: 2, level: 1, weight: 0, value: 500,
    stats: [['VALUE', '500 €$']],
    mods: [],
    desc: 'Anonymous, untraceable, and worth exactly what it says until it isn\'t.',
  },
];

export const ATTRIBUTES = [
  { id: 'body', label: 'BODY', value: 8, desc: 'Health, stamina, melee force, grapples.' },
  { id: 'reflexes', label: 'REFLEXES', value: 12, desc: 'Movement, evasion, mantis blades, crit chance.' },
  { id: 'technical', label: 'TECHNICAL', value: 9, desc: 'Crafting, armour, tech weapons, locked doors.' },
  { id: 'intelligence', label: 'INTELLIGENCE', value: 14, desc: 'Quickhacks, RAM capacity, breach protocol.' },
  { id: 'cool', label: 'COOL', value: 7, desc: 'Stealth, crit damage, resistance, cold blood.' },
];

/** Perk trees, one branch list per attribute. col/row lay the node graph out. */
export const PERKS = {
  intelligence: {
    branches: ['BREACH PROTOCOL', 'QUICKHACKING', 'BLOODWARE'],
    nodes: [
      { id: 'bp1', col: 0, row: 0, name: 'BIG SLEEP', rank: 1, max: 1, unlocked: true, desc: 'Disables cameras in a breached network for 3 minutes.' },
      { id: 'bp2', col: 0, row: 1, name: 'MASS VULNERABILITY', rank: 2, max: 3, unlocked: true, desc: 'Reduces resistance of all enemies in the network by 30%.' },
      { id: 'bp3', col: 0, row: 2, name: 'TOTAL RECALL', rank: 0, max: 2, unlocked: false, desc: 'Extends buffer memory by 2 slots.' },
      { id: 'bp4', col: 0, row: 3, name: 'HEAD START', rank: 0, max: 1, unlocked: false, desc: 'Installs the first daemon automatically on entry.' },
      { id: 'qh1', col: 1, row: 0, name: 'BIOSYNERGY', rank: 3, max: 3, unlocked: true, desc: 'RAM recovers during combat.' },
      { id: 'qh2', col: 1, row: 1, name: 'BARTMOSS LEGACY', rank: 1, max: 2, unlocked: true, desc: 'Ultimate quickhacks cost 2 less RAM.' },
      { id: 'qh3', col: 1, row: 2, name: 'DAISY CHAIN', rank: 0, max: 2, unlocked: false, desc: 'Spreads a quickhack to one further target.' },
      { id: 'qh4', col: 1, row: 3, name: 'SUBLIMINAL MESSAGE', rank: 0, max: 1, unlocked: false, desc: '+30% damage to enemies unaware of your position.' },
      { id: 'bw1', col: 2, row: 0, name: 'HEMATOLOGIC', rank: 2, max: 2, unlocked: true, desc: 'Quickhacks restore health on kill.' },
      { id: 'bw2', col: 2, row: 1, name: 'BLOOD DAEMON', rank: 0, max: 3, unlocked: false, desc: 'Combat quickhacks apply bleed.' },
      { id: 'bw3', col: 2, row: 2, name: 'NERVE RUSH', rank: 0, max: 2, unlocked: false, desc: '+15% quickhack duration after a takedown.' },
      { id: 'bw4', col: 2, row: 3, name: 'BLACKWALL GATEWAY', rank: 0, max: 1, unlocked: false, locked: true, desc: 'REQUIRES INTELLIGENCE 20. Grants the Blackwall daemon.' },
    ],
  },
};

export const QUESTS = [
  {
    id: 'wire', title: 'GHOST IN THE ARASAKA WIRE', type: 'MAIN JOB', level: 12, active: true,
    district: 'KABUKI // NIGHT SECTOR', client: 'V. MALDONADO',
    summary: 'A courier went into the Arasaka relay under Kabuki with 840 exabytes '
      + 'and came out as a smear on the platform. The shard is still down there, '
      + 'still broadcasting, and now half the Sector is listening.',
    steps: [
      { text: 'Meet Spark at the ripperdoc', done: true },
      { text: 'Reach the Kabuki dead-drop', done: false, active: true, dist: 214 },
      { text: 'Breach the Arasaka relay', done: false },
      { text: 'Extract before the netwatch sweep', done: false, optional: true },
    ],
  },
  {
    id: 'redneon', title: 'NEON RUNS RED', type: 'SIDE JOB', level: 10, active: false,
    district: 'WATSON STRIP', client: 'ANONYMOUS FIXER',
    summary: 'Six Maelstrom bodies in a noodle bar and nobody called it in. '
      + 'Someone paid for the silence — find out who, and what it cost.',
    steps: [
      { text: 'Scan the noodle bar', done: true },
      { text: 'Trace the payment shard', done: false, active: true, dist: 890 },
    ],
  },
  {
    id: 'debts', title: 'DEBTS OF THE FLESH', type: 'SIDE JOB', level: 8, active: false,
    district: 'THE STACKS', client: 'RIPPERDOC "GLASS"', done: true,
    summary: 'Glass wanted his chrome back from a client who stopped paying. '
      + 'The client stopped a lot of things.',
    steps: [
      { text: 'Recover the cyberware', done: true },
      { text: 'Return to Glass', done: true },
    ],
  },
  {
    id: 'static', title: 'STATIC PRAYER', type: 'GIG', level: 14, active: false,
    district: 'CATHEDRAL BLOCK', client: 'UNKNOWN',
    summary: 'A dead broadcast tower on Cathedral Block started transmitting again '
      + 'four nights ago. It is transmitting a name. It is transmitting yours.',
    steps: [{ text: 'Investigate the signal', done: false, active: true, dist: 1420 }],
  },
];

/** Status effects the HUD can show. `t` is remaining seconds. */
export const STATUSES = [
  { id: 'camo', label: 'OPTICAL CAMO', icon: 'optic', tone: 'good', t: 6.4, max: 9.5 },
  { id: 'thermal', label: 'THERMAL BURN', icon: 'bolt', tone: 'bad', t: 4.1, max: 8 },
  { id: 'ram', label: 'RAM REGEN', icon: 'ram', tone: 'good', t: 12.0, max: 20 },
  { id: 'traced', label: 'TRACED', icon: 'net', tone: 'warn', t: 9.0, max: 12 },
];

export const DIALOGUE = {
  speaker: 'VIKTORIA "SPARK" MALDONADO',
  role: 'RIPPERDOC // KABUKI MARKET',
  affinity: 'ALLY',
  nodes: {
    start: {
      text: 'You look like six kilometres of bad road, choom. Sit. '
        + 'That shard you\'re carrying — it\'s been screaming on the local net since '
        + 'you walked in. Arasaka military encryption. Whoever you took it from is '
        + 'already halfway to finding you.',
      choices: [
        { id: 'a', text: 'Then crack it. Fast.', tone: 'push' },
        { id: 'b', text: 'Who else is listening?', tone: 'ask' },
        { id: 'c', text: '[INTELLIGENCE 12] The encryption\'s T-4. I can spoof the handshake.', gate: { attr: 'INTELLIGENCE', need: 12, have: 14 } },
        { id: 'd', text: '[BODY 14] Nobody finds me. Let them try.', gate: { attr: 'BODY', need: 14, have: 8 } },
        { id: 'e', text: 'I need to go. Now.', tone: 'exit' },
      ],
    },
  },
};

/** Archetypes the scanner attaches to world entities. */
export const SCAN_ARCHETYPES = [
  { name: 'MAELSTROM ENFORCER', faction: 'MAELSTROM', threat: 'HIGH', type: 'HOSTILE', hp: 620, armor: 180 },
  { name: 'MAELSTROM RUNNER', faction: 'MAELSTROM', threat: 'MODERATE', type: 'HOSTILE', hp: 340, armor: 60 },
  { name: 'TYGER CLAW SOLO', faction: 'TYGER CLAWS', threat: 'HIGH', type: 'HOSTILE', hp: 710, armor: 240 },
  { name: 'NCPD PATROL', faction: 'NCPD', threat: 'LOW', type: 'NEUTRAL', hp: 400, armor: 120 },
  { name: 'CIVILIAN', faction: 'NIGHT SECTOR', threat: 'NONE', type: 'CIVILIAN', hp: 90, armor: 0 },
  { name: 'STREET VENDOR', faction: 'NIGHT SECTOR', threat: 'NONE', type: 'CIVILIAN', hp: 90, armor: 0 },
  { name: 'ARASAKA DRONE', faction: 'ARASAKA', threat: 'EXTREME', type: 'HOSTILE', hp: 980, armor: 420 },
  { name: 'ACCESS POINT', faction: 'NET', threat: 'NONE', type: 'DEVICE', hp: 0, armor: 0, hackable: true },
  { name: 'SECURITY CAMERA', faction: 'NET', threat: 'NONE', type: 'DEVICE', hp: 40, armor: 0, hackable: true },
  { name: 'VENDING UNIT KX-9', faction: 'NET', threat: 'NONE', type: 'DEVICE', hp: 60, armor: 0, hackable: true },
];

export const QUICKHACKS = [
  { id: 'overheat', name: 'OVERHEAT', ram: 3 },
  { id: 'shortcircuit', name: 'SHORT CIRCUIT', ram: 4 },
  { id: 'ping', name: 'PING', ram: 1 },
  { id: 'reboot', name: 'REBOOT OPTICS', ram: 3 },
  { id: 'contagion', name: 'CONTAGION', ram: 5 },
  { id: 'blackice', name: 'BLACK ICE', ram: 6 },
];

export const BREACH_CODES = ['1C', '55', 'BD', 'E9', 'FF', '7A'];

export const BREACH_DAEMONS = [
  { name: 'DATAMINE_V1', seq: ['1C', '1C', '55'], desc: 'Extracts 15% more eddies from the access point.' },
  { name: 'ICEPICK', seq: ['55', 'BD', 'BD'], desc: 'Reduces quickhack upload time by 1s for 5 minutes.' },
  { name: 'MASS VULNERABILITY', seq: ['E9', '1C', 'FF', '7A'], desc: 'All enemies on the network lose 30% resistance.' },
];

export const TOAST_KINDS = {
  xp: { icon: 'xp', tone: 'cyan', label: 'EXPERIENCE' },
  level: { icon: 'level', tone: 'amber', label: 'LEVEL UP' },
  item: { icon: 'shard', tone: 'lime', label: 'ACQUIRED' },
  quest: { icon: 'quest', tone: 'amber', label: 'JOB UPDATED' },
  cred: { icon: 'eddie', tone: 'lime', label: 'TRANSFER' },
  warn: { icon: 'warn', tone: 'magenta', label: 'ALERT' },
  hack: { icon: 'hack', tone: 'magenta', label: 'DAEMON' },
};
