import { el, setText, setClass, setStyle } from './dom.js';
import { icon } from './icons.js';
import { DIALOGUE } from './data.js';

const CPS = 62; // characters per second for the typewriter reveal

/**
 * Conversation UI: speaker plate, procedural portrait, typewriter body copy and
 * a branching choice list where skill-gated lines read differently depending on
 * whether the player actually clears the check.
 */
export class Dialogue {
  constructor(parent, hud) {
    this.hud = hud;
    this.open = false;
    this.reveal = 0;
    this.full = '';
    this._choiceNodes = [];

    this.root = el('div', 'dialogue', { parent });
    this.root.innerHTML = `
      <div class="dl-scrim"></div>
      <div class="dl-panel">
        <div class="dl-left">
          <div class="dl-portrait">${portraitSVG()}</div>
          <div class="dl-affinity"><i></i><span>ALLY</span></div>
        </div>
        <div class="dl-right">
          <div class="dl-speaker">
            <span class="dl-name">VIKTORIA "SPARK" MALDONADO</span>
            <span class="dl-role">RIPPERDOC // KABUKI MARKET</span>
          </div>
          <div class="dl-text">
            <span class="dl-ghost"></span>
            <span class="dl-shown"></span>
            <i class="dl-caret"></i>
          </div>
          <ul class="dl-choices"></ul>
          <div class="dl-foot">
            <span class="dl-hint"><span class="key">1-5</span> SELECT · <span class="key">SPACE</span> SKIP</span>
            <span class="dl-sig">LINK ENCRYPTED // AES-2077</span>
          </div>
        </div>
      </div>`;

    this.nameEl = this.root.querySelector('.dl-name');
    this.roleEl = this.root.querySelector('.dl-role');
    this.ghostEl = this.root.querySelector('.dl-ghost');
    this.shownEl = this.root.querySelector('.dl-shown');
    this.choicesEl = this.root.querySelector('.dl-choices');
    this.affEl = this.root.querySelector('.dl-affinity span');
  }

  /** @param {{speaker?:string, role?:string, text?:string, choices?:Array}} node */
  show(node = {}) {
    const d = DIALOGUE;
    setText(this.nameEl, String(node.speaker ?? d.speaker).toUpperCase());
    setText(this.roleEl, String(node.role ?? d.role).toUpperCase());
    setText(this.affEl, String(node.affinity ?? d.affinity).toUpperCase());

    this.full = String(node.text ?? d.nodes.start.text);
    this.reveal = 0;
    this.ghostEl.textContent = this.full;
    this.shownEl.textContent = '';

    const choices = (node.choices ?? d.nodes.start.choices) || [];
    this._buildChoices(choices);

    this.open = true;
    setClass(this.root, 'on', true);
  }

  _buildChoices(choices) {
    this.choicesEl.textContent = '';
    this._choiceNodes = choices.map((c, i) => {
      const gate = c.gate;
      const locked = c.locked ?? (gate ? (gate.have ?? 0) < (gate.need ?? 0) : false);
      const li = el('li', `dl-choice${gate ? ' gated' : ''}${locked ? ' locked' : ''}`
        + `${c.tone === 'exit' ? ' exit' : ''}`, { parent: this.choicesEl });
      li.innerHTML = `
        <span class="dc-n">${i + 1}</span>
        <span class="dc-body">
          ${gate ? `<span class="dc-gate">${icon(locked ? 'lock' : 'chev', 'ic', 10)}`
    + `<b>${`${gate.attr} ${gate.need ?? ''}`.trim()}</b>`
    + `${locked ? '<u>INSUFFICIENT</u>' : '<u>PASSED</u>'}</span>` : ''}
          <span class="dc-text">${c.text}</span>
        </span>
        <span class="dc-arrow">${icon('chev', 'ic', 11)}</span>`;
      li.addEventListener('click', () => this._pick(c, locked));
      return li;
    });
  }

  _pick(choice, locked) {
    if (locked) return;
    this.hud.onDialogueChoice(choice);
  }

  /** Number-key selection while the panel has focus. */
  pickIndex(i) {
    const node = this._choiceNodes[i];
    if (node && !node.classList.contains('locked')) node.click();
  }

  skip() {
    this.reveal = this.full.length;
    this.shownEl.textContent = this.full;
  }

  hide() {
    this.open = false;
    setClass(this.root, 'on', false);
  }

  update(dt) {
    if (!this.open) return;
    if (this.reveal < this.full.length) {
      this.reveal = Math.min(this.full.length, this.reveal + CPS * dt);
      this.shownEl.textContent = this.full.slice(0, Math.floor(this.reveal));
      setClass(this.root, 'typing', true);
    } else {
      setClass(this.root, 'typing', false);
    }
    setStyle(this.root, '--rev', (this.reveal / Math.max(1, this.full.length)).toFixed(3));
  }

  dispose() {
    this._choiceNodes.length = 0;
    this.root.remove();
  }
}

/**
 * Portrait frames are generated, not loaded: a hexagonal bezel, a stylised head
 * built from gradients, and an implant highlight over one eye.
 */
function portraitSVG() {
  return `
<svg viewBox="0 0 160 200" class="pt" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="ptSkin" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2ff3ff" stop-opacity=".92"/>
      <stop offset=".55" stop-color="#1d7f9c" stop-opacity=".72"/>
      <stop offset="1" stop-color="#ff2d95" stop-opacity=".38"/>
    </linearGradient>
    <linearGradient id="ptBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#08131d"/>
      <stop offset="1" stop-color="#120a18"/>
    </linearGradient>
    <clipPath id="ptClip">
      <path d="M16 6h128l10 10v168l-10 10H16L6 184V16Z"/>
    </clipPath>
  </defs>
  <g clip-path="url(#ptClip)">
    <rect width="160" height="200" fill="url(#ptBg)"/>
    <g opacity=".5">
      <path d="M0 150h160M0 168h160M0 186h160" stroke="#2ff3ff" stroke-width=".6" opacity=".25"/>
    </g>
    <!-- shoulders -->
    <path d="M12 200c4-30 24-44 68-44s64 14 68 44Z" fill="url(#ptSkin)" opacity=".55"/>
    <!-- head -->
    <path d="M80 34c22 0 34 15 34 38 0 26-14 48-34 48s-34-22-34-48c0-23 12-38 34-38Z"
          fill="url(#ptSkin)"/>
    <!-- hair / crop -->
    <path d="M46 66c2-22 14-34 34-34s32 12 34 34c-8-10-18-14-34-14S54 56 46 66Z"
          fill="#04070d" opacity=".85"/>
    <!-- optic implant -->
    <rect x="88" y="70" width="26" height="12" fill="#ff2d95" opacity=".85"/>
    <rect x="88" y="70" width="26" height="12" fill="none" stroke="#ffd0e8" stroke-width="1"/>
    <circle cx="98" cy="76" r="2.6" fill="#ffeaf5"/>
    <path d="M46 76h22" stroke="#04070d" stroke-width="4" opacity=".8"/>
    <!-- jaw plating -->
    <path d="M58 106c8 8 36 8 44 0l-6 14c-10 6-22 6-32 0Z" fill="#0a1620" opacity=".8"/>
    <path d="M62 120h36" stroke="#2ff3ff" stroke-width="1" opacity=".5"/>
    <!-- neural ports -->
    <g fill="#2ff3ff" opacity=".9">
      <rect x="44" y="92" width="5" height="5"/><rect x="44" y="100" width="5" height="5"/>
    </g>
  </g>
  <path d="M16 6h128l10 10v168l-10 10H16L6 184V16Z" fill="none" stroke="#2ff3ff"
        stroke-opacity=".55" stroke-width="1.4"/>
  <path d="M6 60V16L16 6h40" fill="none" stroke="#ff2d95" stroke-width="2.4" stroke-opacity=".9"/>
  <path d="M154 140v44l-10 10h-40" fill="none" stroke="#2ff3ff" stroke-width="2.4" stroke-opacity=".9"/>
</svg>`;
}
