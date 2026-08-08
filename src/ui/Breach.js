import { el, setText, setClass, setStyle, rng, hex, clamp } from './dom.js';
import { icon } from './icons.js';
import { BREACH_CODES, BREACH_DAEMONS } from './data.js';

const SIZE = 6;
const BUFFER = 7;
const TIME = 32;

/**
 * Breach protocol: the code-matrix minigame.
 *
 * The grid is generated first, then a legal alternating row/column path is
 * walked through it and the daemon sequences are read *off that path* — which
 * guarantees every puzzle the UI ever shows is actually solvable.
 */
export class Breach {
  constructor(parent, hud) {
    this.hud = hud;
    this.open = false;
    this.seed = 0x1CE9;

    this.root = el('div', 'breach', { parent });
    this.root.innerHTML = `
      <div class="br-scrim"></div>
      <div class="br-panel">
        <div class="br-head">
          <span class="br-ic">${icon('hack', 'ic', 16)}</span>
          <span class="br-title">BREACH PROTOCOL</span>
          <span class="br-target">// ARASAKA RELAY NODE <b>0x1CE9</b></span>
          <span class="br-esc"><span class="key">ESC</span> ABORT</span>
        </div>
        <div class="br-timer">
          <span class="br-tlab">BREACH TIME REMAINING</span>
          <span class="br-tbar"><i></i></span>
          <span class="br-tnum">32.00</span>
        </div>
        <div class="br-body">
          <div class="br-col br-left">
            <div class="br-sub">BUFFER <b class="br-bufn">0/7</b></div>
            <div class="br-buffer"></div>
            <div class="br-sub">CODE MATRIX</div>
            <div class="br-matrix"></div>
          </div>
          <div class="br-col br-right">
            <div class="br-sub">SEQUENCE REQUIRED TO UPLOAD</div>
            <div class="br-seqs"></div>
            <div class="br-log"></div>
          </div>
        </div>
      </div>`;

    this.bufEl = this.root.querySelector('.br-buffer');
    this.bufN = this.root.querySelector('.br-bufn');
    this.matEl = this.root.querySelector('.br-matrix');
    this.seqEl = this.root.querySelector('.br-seqs');
    this.logEl = this.root.querySelector('.br-log');
    this.tBar = this.root.querySelector('.br-tbar i');
    this.tNum = this.root.querySelector('.br-tnum');
    this.targetEl = this.root.querySelector('.br-target b');

    this.matEl.addEventListener('click', (e) => {
      const cell = e.target.closest('.br-cell');
      if (cell) this._select(Number(cell.dataset.r), Number(cell.dataset.c));
    });
    this.matEl.addEventListener('mousemove', (e) => {
      const cell = e.target.closest('.br-cell');
      this._hover(cell ? Number(cell.dataset.r) : -1, cell ? Number(cell.dataset.c) : -1);
    });
    this.matEl.addEventListener('mouseleave', () => this._hover(-1, -1));
  }

  /**
   * Drive the grid from an RPG-owned breach session instead of generating one.
   * Every field is optional: whatever is missing simply is not drawn.
   */
  startExternal(session, onSelect) {
    this.external = true;
    this.onSelect = onSelect;
    const n = session.matrix?.length ?? SIZE;
    this.gridSize = n;
    this.grid = session.matrix ?? [];
    this.bufferSize = session.bufferSize ?? BUFFER;
    this.daemons = (session.daemons ?? []).map((d) => ({
      name: String(d.name ?? d.id ?? 'DAEMON').toUpperCase(),
      desc: d.desc ?? '',
      seq: d.sequence ?? d.seq ?? [],
      solved: !!d.solved,
      failed: false,
    }));
    setText(this.targetEl, String(session.targetName ?? session.targetId ?? 'UNKNOWN NODE').toUpperCase());
    this._buildMatrix(n);
    this._buildBuffer(this.bufferSize);
    this._buildSeqs();
    this.logEl.textContent = '';
    this._log('CONNECTION ESTABLISHED', 'ok');
    this.result = null;
    this.open = true;
    setClass(this.root, 'on', true);
    this.sync(session);
  }

  /** Re-render from a session snapshot (rpg:hackSelect / rpg:hackEnd). */
  sync(session) {
    if (!this.external || !session) return;
    this.buffer = [...(session.buffer ?? [])];
    this.time = Number(session.timeLeft ?? this.time ?? 0) || 0;
    this.timeMax = Number(session.timeLimit ?? this.timeMax ?? 1) || 1;
    this.started = this.buffer.length > 0;
    this.axis = session.axis ?? 'row';
    this.line = Number(session.lock ?? 0) || 0;
    this.used = new Set();
    for (const p of session.picks ?? []) {
      const r = p.row ?? p.r ?? p[0];
      const c = p.col ?? p.c ?? p[1];
      if (r != null && c != null) this.used.add(`${r},${c}`);
    }
    for (let i = 0; i < this.daemons.length; i++) {
      const d = session.daemons?.[i];
      if (d) this.daemons[i].solved = !!d.solved;
    }
    this._refresh();
  }

  start(opts = {}) {
    this.external = false;
    this.gridSize = SIZE;
    this.bufferSize = BUFFER;
    const seed = (opts.seed ?? this.seed) >>> 0;
    const r = rng(seed);
    setText(this.targetEl, `0x${hex(seed, 4)}`);

    this.grid = [];
    for (let i = 0; i < SIZE; i++) {
      const row = [];
      for (let j = 0; j < SIZE; j++) row.push(BREACH_CODES[(r() * BREACH_CODES.length) | 0]);
      this.grid.push(row);
    }

    // Walk a legal path so the daemons below are guaranteed solvable.
    const path = [];
    const used = new Set();
    let axis = 'row';
    let line = 0;
    for (let n = 0; n < BUFFER; n++) {
      const opts2 = [];
      for (let k = 0; k < SIZE; k++) {
        const rr = axis === 'row' ? line : k;
        const cc = axis === 'row' ? k : line;
        if (!used.has(`${rr},${cc}`)) opts2.push([rr, cc]);
      }
      if (!opts2.length) break;
      const [rr, cc] = opts2[(r() * opts2.length) | 0];
      used.add(`${rr},${cc}`);
      path.push([rr, cc]);
      line = axis === 'row' ? cc : rr;
      axis = axis === 'row' ? 'col' : 'row';
    }
    const codes = path.map(([rr, cc]) => this.grid[rr][cc]);

    const slices = [[0, 3], [2, 5], [3, 7]];
    this.daemons = BREACH_DAEMONS.map((d, i) => {
      const [a, b] = slices[i] ?? [0, 3];
      return { ...d, seq: codes.slice(a, Math.min(b, codes.length)), solved: false, failed: false };
    }).filter((d) => d.seq.length >= 2);

    this.buffer = [];
    this.used = new Set();
    this.axis = 'row';
    this.line = 0;
    this.time = opts.time ?? TIME;
    this.timeMax = this.time;
    this.started = false;
    this.result = null;

    this._buildMatrix();
    this._buildBuffer();
    this._buildSeqs();
    this.logEl.textContent = '';
    this._log('CONNECTION ESTABLISHED', 'ok');
    this._log(`DAEMONS AVAILABLE: ${this.daemons.length}`, '');
    this._refresh();

    this.open = true;
    setClass(this.root, 'on', true);
  }

  _buildMatrix(n = this.gridSize) {
    this.matEl.textContent = '';
    this.matEl.style.setProperty('--n', String(n));
    this.cells = [];
    for (let i = 0; i < n; i++) {
      const row = [];
      for (let j = 0; j < n; j++) {
        const c = el('button', 'br-cell', { parent: this.matEl, text: this.grid[i]?.[j] ?? '--' });
        c.dataset.r = String(i);
        c.dataset.c = String(j);
        c.type = 'button';
        row.push(c);
      }
      this.cells.push(row);
    }
  }

  _buildBuffer(n = this.bufferSize) {
    this.bufEl.textContent = '';
    this.bufCells = [];
    for (let i = 0; i < n; i++) {
      this.bufCells.push(el('span', 'br-bcell', { parent: this.bufEl, text: '' }));
    }
  }

  _buildSeqs() {
    this.seqEl.textContent = '';
    this.seqNodes = this.daemons.map((d) => {
      const n = el('div', 'br-seq', { parent: this.seqEl });
      n.innerHTML = `<span class="bs-codes">${d.seq.map((s) => `<i>${s}</i>`).join('')}</span>`
        + `<span class="bs-meta"><b>${d.name}</b><u>${d.desc}</u></span>`;
      return { node: n, codes: [...n.querySelectorAll('.bs-codes i')] };
    });
  }

  _log(text, tone) {
    const line = el('div', `br-line ${tone}`, { text: `> ${text}`, parent: this.logEl });
    while (this.logEl.childElementCount > 7) this.logEl.firstElementChild.remove();
    requestAnimationFrame(() => line.classList.add('in'));
  }

  _hover(r, c) {
    if (!this.cells || this.result) return;
    for (let i = 0; i < this.cells.length; i++) {
      for (let j = 0; j < this.cells[i].length; j++) {
        setClass(this.cells[i][j], 'hov', r >= 0 && i === r && j === c);
      }
    }
  }

  _valid(r, c) {
    if (this.used.has(`${r},${c}`)) return false;
    return this.axis === 'row' ? r === this.line : c === this.line;
  }

  _select(r, c) {
    if (!this.open || this.result || !this._valid(r, c)) return;
    if (this.external) { this.onSelect?.(r, c); return; }
    this.started = true;
    const code = this.grid[r][c];
    this.buffer.push(code);
    this.used.add(`${r},${c}`);
    this.line = this.axis === 'row' ? c : r;
    this.axis = this.axis === 'row' ? 'col' : 'row';
    this._log(`INJECT ${code} @ ${r}${c}`, '');
    this._evaluate();
    this._refresh();
    if (this.buffer.length >= this.bufferSize) this._finish();
  }

  _evaluate() {
    for (const d of this.daemons) {
      if (d.solved || d.failed) continue;
      if (contains(this.buffer, d.seq)) {
        d.solved = true;
        this._log(`${d.name} :: UPLOADED`, 'ok');
        this.hud.onDaemonUploaded?.(d);
      } else if (!canStillFit(this.buffer, d.seq, this.bufferSize)) {
        d.failed = true;
        this._log(`${d.name} :: BUFFER OVERFLOW`, 'bad');
      }
    }
  }

  _refresh() {
    setText(this.bufN, `${this.buffer.length}/${this.bufferSize}`);
    for (let i = 0; i < this.bufCells.length; i++) {
      setText(this.bufCells[i], this.buffer[i] ?? '');
      setClass(this.bufCells[i], 'filled', i < this.buffer.length);
      setClass(this.bufCells[i], 'next', i === this.buffer.length && !this.result);
    }
    for (let i = 0; i < this.cells.length; i++) {
      for (let j = 0; j < this.cells[i].length; j++) {
        const cell = this.cells[i][j];
        const spent = this.used.has(`${i},${j}`);
        setClass(cell, 'spent', spent);
        setClass(cell, 'live', !spent && !this.result && this._valid(i, j));
        setClass(cell, 'dim', !spent && !this._valid(i, j));
      }
    }
    setClass(this.root, 'axis-row', this.axis === 'row');
    for (let i = 0; i < this.daemons.length; i++) {
      const d = this.daemons[i];
      const n = this.seqNodes[i];
      setClass(n.node, 'solved', d.solved);
      setClass(n.node, 'failed', d.failed);
      const off = matchOffset(this.buffer, d.seq);
      n.codes.forEach((cn, k) => setClass(cn, 'hot', !d.solved && off >= 0 && k < off));
    }
  }

  _finish() {
    const solved = this.daemons.filter((d) => d.solved);
    this.result = solved.length ? 'success' : 'fail';
    setClass(this.root, 'done', true);
    setClass(this.root, 'won', this.result === 'success');
    this._log(solved.length ? `BREACH COMPLETE // ${solved.length} DAEMON(S) LIVE` : 'BREACH FAILED',
      solved.length ? 'ok' : 'bad');
    this.hud.onBreachEnd?.(this.result, solved);
    clearTimeout(this._closeT);
    this._closeT = setTimeout(() => this.hud.closeBreach(), 1800);
  }

  close() {
    clearTimeout(this._closeT);
    this.open = false;
    setClass(this.root, 'on', false);
    setClass(this.root, 'done', false);
    setClass(this.root, 'won', false);
  }

  update(dt) {
    if (!this.open || this.result) return;
    if (this.started) this.time = Math.max(0, this.time - dt);
    const k = clamp(this.time / this.timeMax, 0, 1);
    setStyle(this.tBar, 'width', `${(k * 100).toFixed(1)}%`);
    setText(this.tNum, this.time.toFixed(2));
    setClass(this.root, 'urgent', k < 0.25);
    if (this.started && this.time <= 0) this._finish();
  }

  dispose() {
    clearTimeout(this._closeT);
    this.root.remove();
  }
}

function contains(buffer, seq) {
  outer: for (let i = 0; i + seq.length <= buffer.length; i++) {
    for (let j = 0; j < seq.length; j++) if (buffer[i + j] !== seq[j]) continue outer;
    return true;
  }
  return false;
}

/** How many leading codes of `seq` the tail of the buffer currently matches. */
function matchOffset(buffer, seq) {
  for (let start = 0; start < buffer.length; start++) {
    let k = 0;
    while (start + k < buffer.length && k < seq.length && buffer[start + k] === seq[k]) k++;
    if (start + k === buffer.length && k > 0) return k;
  }
  return 0;
}

function canStillFit(buffer, seq, size) {
  const matched = matchOffset(buffer, seq);
  const remaining = size - buffer.length;
  return remaining >= seq.length - matched;
}
