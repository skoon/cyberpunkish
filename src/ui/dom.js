/**
 * Tiny DOM helpers for the HUD. Everything here is written for the same rule:
 * build nodes once, then only touch a property when its value actually changed.
 */

const CACHE = '__uiv';

/** @returns {HTMLElement} */
export function el(tag, cls, opts = {}) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (opts.text != null) n.textContent = opts.text;
  if (opts.html != null) n.innerHTML = opts.html;
  if (opts.attrs) for (const k in opts.attrs) n.setAttribute(k, opts.attrs[k]);
  if (opts.style) for (const k in opts.style) n.style.setProperty(k, opts.style[k]);
  if (opts.parent) opts.parent.appendChild(n);
  if (opts.children) for (const c of opts.children) if (c) n.appendChild(c);
  return n;
}

/** Build an SVG subtree from markup without touching innerHTML on an SVG node. */
export function svg(markup, cls) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" ${markup}`;
  const node = wrap.firstElementChild;
  if (cls) node.setAttribute('class', cls);
  return node;
}

function cache(node) {
  return node[CACHE] || (node[CACHE] = Object.create(null));
}

/** Write textContent only when it differs from the last write. */
export function setText(node, value) {
  if (!node) return false;
  const c = cache(node);
  const v = String(value);
  if (c.text === v) return false;
  c.text = v;
  node.textContent = v;
  return true;
}

/** Write a style property only when it differs from the last write. */
export function setStyle(node, prop, value) {
  if (!node) return false;
  const c = cache(node);
  const key = `s:${prop}`;
  if (c[key] === value) return false;
  c[key] = value;
  node.style.setProperty(prop, value);
  return true;
}

/** Toggle a class only when the flag flipped. */
export function setClass(node, cls, on) {
  if (!node) return false;
  const c = cache(node);
  const key = `c:${cls}`;
  const v = !!on;
  if (c[key] === v) return false;
  c[key] = v;
  node.classList.toggle(cls, v);
  return true;
}

/** Set an attribute only when it differs. */
export function setAttr(node, name, value) {
  if (!node) return false;
  const c = cache(node);
  const key = `a:${name}`;
  const v = String(value);
  if (c[key] === v) return false;
  c[key] = v;
  node.setAttribute(name, v);
  return true;
}

/** Restart a CSS animation on a node (class toggle + forced reflow). */
export function pulse(node, cls, ms = 600) {
  if (!node) return;
  node.classList.remove(cls);
  // Reading offsetWidth forces the style recalc that makes the re-add animate.
  void node.offsetWidth;
  node.classList.add(cls);
  clearTimeout(node.__pulseT);
  node.__pulseT = setTimeout(() => node.classList.remove(cls), ms);
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
/** Framerate-independent exponential approach. */
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

export function pad(n, w = 2) {
  return String(Math.max(0, Math.round(n))).padStart(w, '0');
}

export function commas(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Deterministic mulberry32 — the UI must look identical in every capture. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Short uppercase hex, the lingua franca of every cyberpunk readout. */
export function hex(n, w = 4) {
  return Math.abs(Math.round(n)).toString(16).toUpperCase().padStart(w, '0');
}
