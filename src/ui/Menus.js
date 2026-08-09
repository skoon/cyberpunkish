import { el, setText, setClass, setStyle, commas, clamp, hex } from './dom.js';
import { icon } from './icons.js';
import { RARITY, PERKS } from './data.js';

const CATEGORIES = [
  { id: 'all', label: 'ALL', match: () => true },
  { id: 'weapon', label: 'WEAPONS', match: (i) => /PISTOL|RIFLE|KATANA|SHOTGUN|THROWABLE/.test(i.kind) },
  { id: 'cyber', label: 'CYBERWARE', match: (i) => i.kind.includes('CYBERWARE') },
  { id: 'hack', label: 'QUICKHACKS', match: (i) => i.kind.includes('QUICKHACK') },
  { id: 'gear', label: 'APPAREL', match: (i) => /TORSO|HEAD|LEGS|FEET|OUTER/.test(i.kind) },
  { id: 'use', label: 'CONSUMABLES', match: (i) => i.kind.includes('CONSUMABLE') || i.kind === 'AMMUNITION' },
  { id: 'junk', label: 'JUNK / QUEST', match: (i) => i.kind === 'JUNK' || i.kind === 'QUEST ITEM' },
];

const TABS = [
  { id: 'inventory', label: 'INVENTORY', key: 'TAB' },
  { id: 'character', label: 'CHARACTER', key: 'C' },
  { id: 'journal', label: 'JOURNAL', key: 'J' },
];

/**
 * The full-screen menu shell: inventory, character sheet with perk tree, and
 * the job log. Built once, shown by class; only the detail panes re-render.
 */
export class Menus {
  constructor(parent, hud) {
    this.hud = hud;
    this.open = false;
    this.tab = 'inventory';
    this.cat = 'all';
    this.selected = null;
    this.selectedPerk = null;
    this.selectedQuest = null;

    this.root = el('div', 'menu', { parent });
    this.root.innerHTML = `
      <div class="mn-scrim"></div>
      <div class="mn-shell">
        <header class="mn-top">
          <span class="mn-logo">NIGHT<b>SECTOR</b></span>
          <nav class="mn-tabs"></nav>
          <span class="mn-meta">
            <span class="mm-item"><i>${icon('level', 'ic', 12)}</i>LV <b class="mn-lvl">12</b></span>
            <span class="mm-item"><i>${icon('eddie', 'ic', 12)}</i><b class="mn-eddies">14,290</b> €$</span>
            <span class="mm-item"><i>${icon('time', 'ic', 12)}</i><b class="mn-clock">21:30</b></span>
          </span>
        </header>
        <div class="mn-body">
          <section class="mn-page" data-page="inventory"></section>
          <section class="mn-page" data-page="character"></section>
          <section class="mn-page" data-page="journal"></section>
        </div>
        <footer class="mn-foot">
          <span><span class="key">TAB</span> CLOSE</span>
          <span><span class="key">ESC</span> PAUSE</span>
          <span class="mn-sig">SESSION <b class="mn-sess">A31F</b> // LOCAL NET SECURE</span>
        </footer>
      </div>`;

    this.tabsEl = this.root.querySelector('.mn-tabs');
    this.pages = {};
    for (const p of this.root.querySelectorAll('.mn-page')) this.pages[p.dataset.page] = p;
    this.lvlEl = this.root.querySelector('.mn-lvl');
    this.eddiesEl = this.root.querySelector('.mn-eddies');
    this.clockEl = this.root.querySelector('.mn-clock');
    this.root.querySelector('.mn-sess').textContent = hex(0xa31f, 4);

    for (const t of TABS) {
      const b = el('button', 'mn-tab', { parent: this.tabsEl });
      b.type = 'button';
      b.innerHTML = `<span>${t.label}</span><u>${t.key}</u>`;
      b.addEventListener('click', () => this.setTab(t.id));
      t.node = b;
    }
    this.tabNodes = TABS;

    this._buildInventory();
    this._buildCharacter();
    this._buildJournal();
  }

  // ---------------------------------------------------------------- inventory
  _buildInventory() {
    const p = this.pages.inventory;
    p.innerHTML = `
      <div class="inv-side">
        <div class="mn-sub">FILTER</div>
        <ul class="inv-cats"></ul>
        <div class="mn-sub">CARRY</div>
        <div class="inv-carry">
          <span class="bar"><i class="fill"></i></span>
          <span class="inv-carry-n"><b>62.4</b> / 240.0</span>
        </div>
        <div class="inv-stats">
          <div><span>ARMOR</span><b>214</b></div>
          <div><span>DPS</span><b>184.6</b></div>
          <div><span>CRIT</span><b>19%</b></div>
          <div><span>RAM</span><b>9</b></div>
        </div>
      </div>
      <div class="inv-main">
        <div class="mn-sub inv-count">ITEMS <b>0</b></div>
        <div class="inv-grid"></div>
      </div>
      <div class="inv-detail"></div>`;
    this.catsEl = p.querySelector('.inv-cats');
    this.gridEl = p.querySelector('.inv-grid');
    this.detailEl = p.querySelector('.inv-detail');
    this.countEl = p.querySelector('.inv-count b');
    this.carryFill = p.querySelector('.inv-carry .fill');
    this.carryNum = p.querySelector('.inv-carry-n b');

    for (const c of CATEGORIES) {
      const li = el('li', 'inv-cat', { parent: this.catsEl });
      li.innerHTML = `<span>${c.label}</span><b>0</b>`;
      li.addEventListener('click', () => { this.cat = c.id; this._renderGrid(); });
      c.node = li;
      c.countNode = li.querySelector('b');
    }

    this.gridEl.addEventListener('click', (e) => {
      const slot = e.target.closest('.inv-slot');
      if (!slot) return;
      const it = this.state.inventory.find((x) => x.id === slot.dataset.id);
      if (it) { this.selected = it.id; this._renderGrid(); this._renderDetail(it); }
    });
  }

  _renderGrid() {
    const s = this.state;
    const cat = CATEGORIES.find((c) => c.id === this.cat) ?? CATEGORIES[0];
    for (const c of CATEGORIES) {
      setText(c.countNode, String(s.inventory.filter(c.match).length));
      setClass(c.node, 'on', c.id === this.cat);
    }
    const list = s.inventory.filter(cat.match);
    setText(this.countEl, String(list.length));

    this.gridEl.textContent = '';
    for (const it of list) {
      const r = RARITY[it.rarity] ?? RARITY.common;
      const slot = el('div', `inv-slot${it.id === this.selected ? ' sel' : ''}${it.equipped ? ' eq' : ''}`, {
        parent: this.gridEl,
      });
      slot.dataset.id = it.id;
      slot.style.setProperty('--rare', r.color);
      slot.innerHTML = `
        <span class="is-glow"></span>
        <span class="is-ic">${icon(it.icon, 'ic', 30)}</span>
        ${it.qty > 1 ? `<span class="is-qty">${it.qty > 999 ? '999+' : it.qty}</span>` : ''}
        ${it.equipped ? '<span class="is-eq">EQ</span>' : ''}
        <span class="is-name">${it.name}</span>`;
    }
    // Pad the grid out so the layout keeps its shape with a light inventory.
    const padCount = Math.max(0, 24 - list.length);
    for (let i = 0; i < padCount; i++) el('div', 'inv-slot empty', { parent: this.gridEl });

    const total = s.inventory.reduce((a, i) => a + (i.weight ?? 0) * i.qty, 0);
    setStyle(this.carryFill, 'width', `${clamp((total / s.carryMax) * 100, 0, 100).toFixed(1)}%`);
    setText(this.carryNum, total.toFixed(1));

    if (!list.find((i) => i.id === this.selected)) {
      this.selected = list[0]?.id ?? null;
    }
    const sel = s.inventory.find((i) => i.id === this.selected);
    this._renderDetail(sel);
  }

  _renderDetail(it) {
    if (!it) { this.detailEl.textContent = ''; return; }
    const r = RARITY[it.rarity] ?? RARITY.common;
    this.detailEl.style.setProperty('--rare', r.color);
    this.detailEl.innerHTML = `
      <div class="det-head">
        <span class="det-rare">${r.label}</span>
        <span class="det-lvl">REQ LV ${it.level ?? 1}</span>
      </div>
      <div class="det-hero">
        <span class="det-ic">${icon(it.icon, 'ic', 62)}</span>
        <span class="det-scan"></span>
      </div>
      <div class="det-name">${it.name}</div>
      <div class="det-kind">${it.kind}</div>
      <div class="det-stats">
        ${(it.stats ?? []).map(([k, v]) => `<div class="ds"><span>${k}</span><b>${v}</b></div>`).join('')}
      </div>
      ${(it.mods ?? []).length ? `<div class="mn-sub">MODS</div><div class="det-mods">
        ${it.mods.map((m) => `<span class="dm">${icon('chip', 'ic', 10)}${m}</span>`).join('')}
      </div>` : ''}
      <div class="det-desc">${it.desc ?? ''}</div>
      <div class="det-foot">
        <span class="det-val">${icon('eddie', 'ic', 12)} ${commas(it.value ?? 0)}</span>
        <span class="det-wt">${(it.weight ?? 0).toFixed(2)} KG</span>
      </div>
      <div class="det-actions">
        <button type="button" class="btn primary">${it.equipped ? 'UNEQUIP' : 'EQUIP'}</button>
        <button type="button" class="btn">DISASSEMBLE</button>
        <button type="button" class="btn ghost">DROP</button>
      </div>`;
  }

  // ---------------------------------------------------------------- character
  _buildCharacter() {
    const p = this.pages.character;
    p.innerHTML = `
      <div class="ch-side">
        <div class="ch-idcard">
          <div class="ch-ring">
            <svg viewBox="0 0 120 120" class="ch-arc">
              <circle cx="60" cy="60" r="52" class="arc-bg"/>
              <circle cx="60" cy="60" r="52" class="arc-fg"/>
            </svg>
            <span class="ch-lv"><b>12</b><u>LEVEL</u></span>
          </div>
          <div class="ch-xp">
            <span class="ch-xp-lab">XP <b class="ch-xp-n">3,420 / 5,200</b></span>
            <span class="bar"><i class="fill ch-xp-fill"></i></span>
            <span class="ch-cred">STREET CRED <b>34</b></span>
          </div>
        </div>
        <div class="mn-sub">ATTRIBUTES <b class="ch-pts">1 PT</b></div>
        <ul class="ch-attrs"></ul>
      </div>
      <div class="ch-main">
        <div class="ch-tree-head">
          <span class="mn-sub">PERK TREE // <b class="ch-tree-name">INTELLIGENCE</b></span>
          <span class="ch-perkpts">PERK POINTS <b>3</b></span>
        </div>
        <div class="ch-tree"></div>
      </div>
      <div class="ch-detail"></div>`;

    this.attrsEl = p.querySelector('.ch-attrs');
    this.treeEl = p.querySelector('.ch-tree');
    this.perkDetail = p.querySelector('.ch-detail');
    this.xpFill = p.querySelector('.ch-xp-fill');
    this.xpNum = p.querySelector('.ch-xp-n');
    this.chLv = p.querySelector('.ch-lv b');
    this.arcFg = p.querySelector('.arc-fg');
  }

  _renderCharacter() {
    const s = this.state;
    setText(this.chLv, String(s.level));
    setText(this.xpNum, `${commas(s.xp)} / ${commas(s.xpNext)}`);
    const k = clamp(s.xp / Math.max(1, s.xpNext), 0, 1);
    setStyle(this.xpFill, 'width', `${(k * 100).toFixed(1)}%`);
    const circ = 2 * Math.PI * 52;
    setStyle(this.arcFg, 'stroke-dasharray', `${(k * circ).toFixed(1)} ${circ.toFixed(1)}`);

    if (!this._attrNodes) {
      this._attrNodes = s.attributes.map((a) => {
        const li = el('li', 'ch-attr', { parent: this.attrsEl });
        li.innerHTML = `
          <span class="ca-lab">${a.label}</span>
          <span class="ca-pips"></span>
          <span class="ca-val">${a.value}</span>
          <button type="button" class="ca-up">+</button>
          <span class="ca-desc">${a.desc}</span>`;
        const pips = li.querySelector('.ca-pips');
        for (let i = 0; i < 20; i++) el('i', i < a.value ? 'on' : '', { parent: pips });
        li.addEventListener('mouseenter', () => this._showTree(a.id, a.label));
        li.addEventListener('click', () => this._showTree(a.id, a.label));
        return li;
      });
    }
    if (!this._treeAttr) this._showTree('intelligence', 'INTELLIGENCE');
  }

  _showTree(attrId, label) {
    const tree = PERKS[attrId] ?? PERKS.intelligence;
    this._treeAttr = attrId;
    setText(this.pages.character.querySelector('.ch-tree-name'), label);
    for (const n of this._attrNodes ?? []) {
      setClass(n, 'on', n.querySelector('.ca-lab').textContent === label);
    }

    const cols = tree.branches.length;
    const rows = 4;
    const W = 100 / cols;
    this.treeEl.textContent = '';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svgEl = document.createElementNS(svgNS, 'svg');
    svgEl.setAttribute('class', 'tree-links');
    svgEl.setAttribute('viewBox', '0 0 100 100');
    svgEl.setAttribute('preserveAspectRatio', 'none');
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows - 1; r++) {
        const a = tree.nodes.find((n) => n.col === c && n.row === r);
        const b = tree.nodes.find((n) => n.col === c && n.row === r + 1);
        if (!a || !b) continue;
        const line = document.createElementNS(svgNS, 'line');
        const x = W * c + W / 2;
        line.setAttribute('x1', String(x));
        line.setAttribute('x2', String(x));
        line.setAttribute('y1', String(16 + r * 26));
        line.setAttribute('y2', String(16 + (r + 1) * 26));
        line.setAttribute('class', a.rank > 0 && b.rank > 0 ? 'lk on' : a.rank > 0 ? 'lk half' : 'lk');
        svgEl.appendChild(line);
      }
    }
    this.treeEl.appendChild(svgEl);

    const head = el('div', 'tree-branches', { parent: this.treeEl });
    for (const b of tree.branches) el('span', 'tb', { text: b, parent: head });

    const grid = el('div', 'tree-grid', { parent: this.treeEl });
    grid.style.setProperty('--cols', String(cols));
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const n = tree.nodes.find((x) => x.col === c && x.row === r);
        if (!n) { el('div', 'perk hollow', { parent: grid }); continue; }
        const node = el('button', `perk${n.rank > 0 ? ' on' : ''}${n.locked ? ' locked' : ''}`, {
          parent: grid,
        });
        node.type = 'button';
        node.innerHTML = `
          <span class="pk-hex">${icon(n.locked ? 'lock' : 'chip', 'ic', 16)}</span>
          <span class="pk-name">${n.name}</span>
          <span class="pk-rank">${n.rank}/${n.max}</span>`;
        node.addEventListener('click', () => this._renderPerk(n));
        node.addEventListener('mouseenter', () => this._renderPerk(n));
        if (!this.selectedPerk) this.selectedPerk = n;
      }
    }
    this._renderPerk(this.selectedPerk ?? tree.nodes[0]);
  }

  _renderPerk(n) {
    if (!n) return;
    this.selectedPerk = n;
    this.perkDetail.innerHTML = `
      <div class="pd-head">${n.locked ? 'LOCKED' : n.rank > 0 ? 'ACTIVE' : 'AVAILABLE'}</div>
      <div class="pd-hex">${icon(n.locked ? 'lock' : 'chip', 'ic', 44)}</div>
      <div class="pd-name">${n.name}</div>
      <div class="pd-rank">RANK <b>${n.rank}</b> / ${n.max}</div>
      <div class="pd-pips">${Array.from({ length: n.max },
    (_, i) => `<i class="${i < n.rank ? 'on' : ''}"></i>`).join('')}</div>
      <div class="pd-desc">${n.desc}</div>
      <button type="button" class="btn primary" ${n.locked || n.rank >= n.max ? 'disabled' : ''}>
        ${n.locked ? 'REQUIREMENTS NOT MET' : n.rank >= n.max ? 'MAXED' : 'UPGRADE — 1 PERK POINT'}
      </button>`;
  }

  // ------------------------------------------------------------------ journal
  _buildJournal() {
    const p = this.pages.journal;
    p.innerHTML = `
      <div class="jl-side">
        <div class="mn-sub">JOBS <b class="jl-count">0</b></div>
        <ul class="jl-list"></ul>
      </div>
      <div class="jl-detail"></div>`;
    this.jlList = p.querySelector('.jl-list');
    this.jlDetail = p.querySelector('.jl-detail');
    this.jlCount = p.querySelector('.jl-count');
    this.jlList.addEventListener('click', (e) => {
      const li = e.target.closest('.jl-item');
      if (!li) return;
      this.selectedQuest = li.dataset.id;
      this._renderJournal();
    });
  }

  _renderJournal() {
    const s = this.state;
    setText(this.jlCount, String(s.quests.length));
    if (!this.selectedQuest || !s.quests.find((q) => q.id === this.selectedQuest)) {
      this.selectedQuest = s.trackedQuest ?? s.quests[0]?.id ?? null;
    }
    this.jlList.textContent = '';
    for (const q of s.quests) {
      const li = el('li', `jl-item${q.id === this.selectedQuest ? ' sel' : ''}${q.done ? ' done' : ''}`
        + `${q.id === s.trackedQuest ? ' tracked' : ''}`, { parent: this.jlList });
      li.dataset.id = q.id;
      const open = (q.steps ?? []).filter((x) => !x.done).length;
      li.innerHTML = `
        <span class="ji-type">${q.type}</span>
        <span class="ji-title">${q.title}</span>
        <span class="ji-meta">LV ${q.level} · ${q.district}</span>
        <span class="ji-prog">${q.done ? 'COMPLETE' : `${open} OBJECTIVE${open === 1 ? '' : 'S'}`}</span>`;
    }

    const q = s.quests.find((x) => x.id === this.selectedQuest);
    if (!q) { this.jlDetail.textContent = ''; return; }
    this.jlDetail.innerHTML = `
      <div class="jd-head">
        <span class="jd-type">${q.type}</span>
        <span class="jd-lvl">LEVEL ${q.level}</span>
        <span class="jd-status ${q.done ? 'done' : ''}">${q.done ? 'CLOSED' : 'ACTIVE'}</span>
      </div>
      <h2 class="jd-title">${q.title}</h2>
      <div class="jd-sub">
        <span>CLIENT // <b>${q.client}</b></span>
        <span>DISTRICT // <b>${q.district}</b></span>
      </div>
      <p class="jd-summary">${q.summary}</p>
      <div class="mn-sub">OBJECTIVES</div>
      <ul class="jd-steps">
        ${(q.steps ?? []).map((st) => `
          <li class="${st.done ? 'done' : ''}${st.active ? ' active' : ''}${st.optional ? ' opt' : ''}">
            <i></i><span>${st.text}</span>
            ${st.dist != null ? `<b>${Math.round(st.dist)}M</b>` : ''}
          </li>`).join('')}
      </ul>
      <div class="mn-sub">REWARDS</div>
      <div class="jd-rewards">
        <span class="jr">${icon('xp', 'ic', 13)} ${commas(q.level * 240)} XP</span>
        <span class="jr">${icon('eddie', 'ic', 13)} ${commas(q.level * 415)} €$</span>
        <span class="jr">${icon('shard', 'ic', 13)} ITEM CACHE</span>
      </div>
      <div class="jd-actions">
        <button type="button" class="btn primary">${q.id === s.trackedQuest ? 'TRACKED' : 'TRACK JOB'}</button>
        <button type="button" class="btn ghost">SHOW ON MAP</button>
      </div>`;
    const track = this.jlDetail.querySelector('.btn.primary');
    track.addEventListener('click', () => {
      s.trackedQuest = q.id;
      this._renderJournal();
    });
  }

  // -------------------------------------------------------------------- shell
  setTab(id) {
    this.tab = id;
    for (const t of this.tabNodes) setClass(t.node, 'on', t.id === id);
    for (const k in this.pages) setClass(this.pages[k], 'on', k === id);
    if (id === 'inventory') this._renderGrid();
    if (id === 'character') this._renderCharacter();
    if (id === 'journal') this._renderJournal();
  }

  show(state, tab) {
    this.state = state;
    this.open = true;
    setClass(this.root, 'on', true);
    const s = state;
    setText(this.lvlEl, String(s.level));
    setText(this.eddiesEl, commas(s.eddies));
    const tod = this.hud.ctx?.state?.timeOfDay ?? 21.5;
    const hh = Math.floor(tod) % 24;
    const mm = Math.floor((tod % 1) * 60);
    setText(this.clockEl, `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
    this.setTab(tab ?? this.tab);
  }

  hide() {
    this.open = false;
    setClass(this.root, 'on', false);
  }

  dispose() { this.root.remove(); }
}

/** Presets, cheapest first — mirrors QUALITY_ORDER in the engine. */
const QUALITY_TIERS = [
  { id: 'low', label: 'LOW', note: 'NO SSR / SSAO / DOF' },
  { id: 'medium', label: 'MEDIUM', note: 'SSR + SSAO, NO DOF' },
  { id: 'high', label: 'HIGH', note: 'FULL CHAIN' },
  { id: 'ultra', label: 'ULTRA', note: 'FULL CHAIN + MSAA' },
];

/** Pause overlay — deliberately sparse next to the density of the other menus. */
export class PauseMenu {
  constructor(parent, hud) {
    this.hud = hud;
    this.open = false;
    this.page = 'root';
    this.root = el('div', 'pause', { parent });
    this.root.innerHTML = `
      <div class="pz-scrim"></div>
      <div class="pz-inner">
        <div class="pz-logo">NIGHT<b>SECTOR</b></div>
        <div class="pz-sub">SIMULATION SUSPENDED // NEURAL BUFFER HELD</div>
        <ul class="pz-list">
          <li data-act="resume"><span>RESUME</span><u>ESC</u></li>
          <li data-act="character"><span>CHARACTER</span><u>C</u></li>
          <li data-act="inventory"><span>INVENTORY</span><u>TAB</u></li>
          <li data-act="journal"><span>JOURNAL</span><u>J</u></li>
          <li data-act="settings"><span>SETTINGS</span><u></u></li>
          <li data-act="quit" class="danger"><span>DISCONNECT</span><u></u></li>
        </ul>
        <div class="pz-settings">
          <div class="pz-sethead">
            <span>OPTICS // RENDER PIPELINE</span>
            <button type="button" class="pz-back" data-act="back">BACK</button>
          </div>

          <div class="pz-setrow">
            <div class="pz-setlabel">FRAME RATE<i>MEDIAN, TARGET ${'30'}</i></div>
            <div class="pz-fps"><b class="pz-fpsval">--</b><span>FPS</span></div>
          </div>

          <div class="pz-setrow">
            <div class="pz-setlabel">ADAPTIVE QUALITY<i>DROPS PRESET TO HOLD THE TARGET</i></div>
            <button type="button" class="pz-toggle" data-act="adaptive"><b></b><span>ON</span></button>
          </div>

          <div class="pz-setrow">
            <div class="pz-setlabel">WEATHER<i>RAIN, MIST, HAZE, SHAFTS — WET STREETS STAY EITHER WAY</i></div>
            <button type="button" class="pz-toggle" data-act="weather"><b></b><span>ON</span></button>
          </div>

          <div class="pz-setrow col">
            <div class="pz-setlabel">PRESET<i>SETS THE CEILING — ADAPTIVE ONLY LOWERS IT</i></div>
            <div class="pz-tiers"></div>
          </div>

          <div class="pz-diag">
            <div class="pz-setlabel">FRAME BREAKDOWN<i>MEASURES THIS MACHINE, ~2s EACH</i></div>
            <div class="pz-probes">
              <button type="button" class="pz-probe" data-act="probe">SHADOWS VS POST</button>
              <button type="button" class="pz-probe" data-act="probeEffects">PER-EFFECT COST</button>
              <button type="button" class="pz-probe" data-act="probeCpu">CPU BY SYSTEM</button>
            </div>
            <div class="pz-diagout">IDLE</div>
          </div>
        </div>

        <div class="pz-stats">
          <div><span>SESSION</span><b class="pz-time">00:00:00</b></div>
          <div><span>DISTRICT</span><b>KABUKI // NIGHT SECTOR</b></div>
          <div><span>LOCAL TIME</span><b class="pz-clock">21:30</b></div>
          <div><span>NET STATUS</span><b class="ok">SECURE</b></div>
        </div>
      </div>`;
    this.timeEl = this.root.querySelector('.pz-time');
    this.clockEl = this.root.querySelector('.pz-clock');
    this.fpsEl = this.root.querySelector('.pz-fpsval');
    this.toggleEl = this.root.querySelector('[data-act="adaptive"]');
    this.weatherEl = this.root.querySelector('[data-act="weather"]');
    this.tiersEl = this.root.querySelector('.pz-tiers');
    this.diagEl = this.root.querySelector('.pz-diagout');
    this.probeEls = [...this.root.querySelectorAll('.pz-probe')];

    for (const t of QUALITY_TIERS) {
      const b = el('button', 'pz-tier', { parent: this.tiersEl });
      b.type = 'button';
      b.dataset.tier = t.id;
      b.innerHTML = `<span>${t.label}</span><i>${t.note}</i>`;
      b.addEventListener('click', () => this.hud.onGraphicsAction('quality', t.id));
      t.node = b;
    }

    this.root.querySelector('.pz-list').addEventListener('click', (e) => {
      const li = e.target.closest('li');
      if (li) this.hud.onPauseAction(li.dataset.act);
    });
    this.root.querySelector('.pz-settings').addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'back') this.setPage('root');
      else if (act === 'adaptive') this.hud.onGraphicsAction('adaptive');
      else if (act === 'weather') this.hud.onGraphicsAction('weather');
      else if (act === 'probe') this.hud.onGraphicsAction('probe');
      else if (act === 'probeEffects') this.hud.onGraphicsAction('probeEffects');
      else if (act === 'probeCpu') this.hud.onGraphicsAction('probeCpu');
    });
  }

  /** 'root' shows the menu list, 'settings' the graphics panel. */
  setPage(page) {
    this.page = page;
    setClass(this.root, 'settings', page === 'settings');
  }

  show(ctx) {
    this.open = true;
    this.setPage('root');
    setClass(this.root, 'on', true);
    const tod = ctx?.state?.timeOfDay ?? 21.5;
    const hh = Math.floor(tod) % 24;
    const mm = Math.floor((tod % 1) * 60);
    setText(this.clockEl, `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
    this.syncGraphics(ctx);
  }

  hide() {
    this.open = false;
    setClass(this.root, 'on', false);
  }

  /** Reflect engine state into the panel; safe to call every frame. */
  syncGraphics(ctx) {
    const state = ctx?.state ?? {};
    const fps = state.fps ?? 0;
    setText(this.fpsEl, fps > 0 ? String(Math.round(fps)) : '--');
    // Colour the readout against the target so the problem is legible at a glance.
    setClass(this.fpsEl, 'bad', fps > 0 && fps < 30);
    setClass(this.fpsEl, 'ok', fps >= 30);

    const adaptive = state.adaptiveQuality !== false;
    setClass(this.toggleEl, 'on', adaptive);
    setText(this.toggleEl.querySelector('span'), adaptive ? 'ON' : 'OFF');

    const weather = state.weather?.enabled !== false;
    setClass(this.weatherEl, 'on', weather);
    setText(this.weatherEl.querySelector('span'), weather ? 'ON' : 'OFF');

    for (const t of QUALITY_TIERS) setClass(t.node, 'on', state.quality === t.id);
  }

  /**
   * Result line from the frame-breakdown probes. `busy` also strips the
   * scrim's backdrop blur, so a reading is not charged for compositing that
   * only happens because this menu is open.
   */
  setDiagnostic(text, busy = false) {
    setText(this.diagEl, text);
    setClass(this.root, 'probing', busy);
    for (const b of this.probeEls) setClass(b, 'busy', busy);
  }

  update(elapsed, ctx) {
    if (!this.open) return;
    const t = Math.max(0, elapsed | 0);
    const h = String((t / 3600) | 0).padStart(2, '0');
    const m = String(((t / 60) | 0) % 60).padStart(2, '0');
    const s = String(t % 60).padStart(2, '0');
    setText(this.timeEl, `${h}:${m}:${s}`);
    if (this.page === 'settings') this.syncGraphics(ctx);
  }

  dispose() { this.root.remove(); }
}
