import { el, commas } from '../dom.js';
import { icon } from '../icons.js';
import { TOAST_KINDS } from '../data.js';

const MAX = 5;
const LIFE = 4.6;

/** Right-hand notification stack: XP, loot, job updates, level ups. */
export class Toasts {
  constructor(parent) {
    this.root = el('div', 'toasts', { parent });
    this.items = [];
  }

  push(kind, title, sub, big = false) {
    const meta = TOAST_KINDS[kind] ?? TOAST_KINDS.xp;
    const node = el('div', `toast ${meta.tone}${big ? ' big' : ''}`, {});
    node.innerHTML = `
      <span class="t-bar"></span>
      <span class="t-ic">${icon(meta.icon, 'ic', big ? 20 : 15)}</span>
      <span class="t-body">
        <span class="t-kind">${meta.label}</span>
        <span class="t-title">${title}</span>
        ${sub ? `<span class="t-sub">${sub}</span>` : ''}
      </span>`;
    this.root.insertBefore(node, this.root.firstChild);
    const item = { node, t: LIFE };
    this.items.unshift(item);
    // Kick the entry animation on the next frame so the transform actually runs.
    requestAnimationFrame(() => node.classList.add('in'));

    while (this.items.length > MAX) {
      const old = this.items.pop();
      old.node.remove();
    }
    return item;
  }

  xp(amount, source) {
    this.push('xp', `+${commas(amount)} XP`, source ?? null);
  }

  levelUp(level) {
    this.push('level', `LEVEL ${level}`, 'ATTRIBUTE + PERK POINT AWARDED', true);
  }

  item(it) {
    this.push('item', it.name ?? 'UNKNOWN ITEM',
      `${it.kind ?? 'ITEM'}${it.qty > 1 ? ` ×${it.qty}` : ''}`);
  }

  quest(title, note) {
    this.push('quest', title, note ?? 'NEW OBJECTIVE');
  }

  update(dt) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.t -= dt;
      if (it.t <= 0.55 && !it.leaving) {
        it.leaving = true;
        it.node.classList.add('out');
      }
      if (it.t <= 0) {
        it.node.remove();
        this.items.splice(i, 1);
      }
    }
  }

  dispose() {
    this.items.length = 0;
    this.root.remove();
  }
}
