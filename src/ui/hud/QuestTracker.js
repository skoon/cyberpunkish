import { el, setText, setClass } from '../dom.js';
import { icon } from '../icons.js';

/** Top-left objective tracker. Rebuilds its step list only when it changes. */
export class QuestTracker {
  constructor(parent) {
    this.root = el('div', 'panel tracker', { parent });
    this.root.innerHTML = `
      <div class="tk-head">
        <span class="tk-ic">${icon('quest', 'ic', 13)}</span>
        <span class="tk-type">MAIN JOB</span>
        <span class="tk-lvl">LV 12</span>
      </div>
      <div class="tk-title">GHOST IN THE ARASAKA WIRE</div>
      <ul class="tk-steps"></ul>`;
    this.typeEl = this.root.querySelector('.tk-type');
    this.lvlEl = this.root.querySelector('.tk-lvl');
    this.titleEl = this.root.querySelector('.tk-title');
    this.stepsEl = this.root.querySelector('.tk-steps');
    this._sig = '';
  }

  update(q) {
    setClass(this.root, 'hidden', !q);
    if (!q) return;
    setText(this.typeEl, q.type ?? 'JOB');
    setText(this.lvlEl, `LV ${q.level ?? '--'}`);
    setText(this.titleEl, q.title ?? '');

    const steps = (q.steps ?? []).filter((s) => !s.done || s.recent).slice(0, 4);
    const sig = steps.map((s) => `${s.text}|${s.done}|${s.active}|${s.dist ?? ''}`).join('~');
    if (sig === this._sig) return;
    this._sig = sig;
    this.stepsEl.textContent = '';
    for (const s of steps) {
      const li = el('li', `tk-step${s.done ? ' done' : ''}${s.active ? ' active' : ''}${s.optional ? ' opt' : ''}`, {
        parent: this.stepsEl,
      });
      el('span', 'tk-box', { parent: li });
      el('span', 'tk-text', { text: s.text, parent: li });
      if (s.dist != null) {
        el('span', 'tk-dist', {
          text: s.dist >= 1000 ? `${(s.dist / 1000).toFixed(1)}KM` : `${Math.round(s.dist)}M`,
          parent: li,
        });
      }
    }
  }

  dispose() { this.root.remove(); }
}

/** Centre-top row of active status effects, each with a drain ring. */
export class StatusRow {
  constructor(parent) {
    this.root = el('div', 'statusrow', { parent });
    this._nodes = new Map();
  }

  update(list) {
    const seen = new Set();
    for (const s of list) {
      seen.add(s.id);
      let n = this._nodes.get(s.id);
      if (!n) {
        const node = el('div', `stat-chip ${s.tone ?? 'good'}`, { parent: this.root });
        node.innerHTML = `<span class="sc-ring"></span><span class="sc-ic">${icon(s.icon ?? 'chip', 'ic', 13)}</span>`
          + `<span class="sc-lab">${s.label}</span><span class="sc-t">0.0</span>`;
        n = { node, t: node.querySelector('.sc-t'), ring: node.querySelector('.sc-ring') };
        this._nodes.set(s.id, n);
      }
      setText(n.t, s.max ? `${Math.max(0, s.t).toFixed(1)}` : '∞');
      const pct = s.max ? Math.max(0, Math.min(1, s.t / s.max)) : 1;
      n.ring.style.setProperty('--p', pct.toFixed(3));
      setClass(n.node, 'fading', s.max > 0 && s.t < 2);
    }
    for (const [id, n] of this._nodes) {
      if (!seen.has(id)) { n.node.remove(); this._nodes.delete(id); }
    }
  }

  dispose() {
    this._nodes.clear();
    this.root.remove();
  }
}
