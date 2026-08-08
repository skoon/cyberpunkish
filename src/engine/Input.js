import { System } from './Engine.js';

const ACTION_KEYS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  jump: ['Space'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  crouch: ['ControlLeft', 'KeyC'],
  interact: ['KeyE'],
  reload: ['KeyR'],
  scan: ['KeyF'],
  inventory: ['Tab'],
  journal: ['KeyJ'],
  pause: ['Escape'],
  weapon1: ['Digit1'],
  weapon2: ['Digit2'],
  weapon3: ['Digit3'],
};

/**
 * Pointer-lock FPS input. Systems read `input.actions.forward` etc. for held
 * state and `input.pressed('jump')` for this-frame edges.
 */
export class Input extends System {
  static id = 'input';
  order = 0;

  constructor() {
    super();
    this.keys = new Set();
    this.actions = {};
    this._edgeDown = new Set();
    this._edgeUp = new Set();
    this.mouse = { dx: 0, dy: 0, wheel: 0, left: false, right: false };
    this._mouseEdge = { left: false, right: false };
    this.locked = false;
    this.sensitivity = 0.0022;
    this.invertY = false;
    for (const a of Object.keys(ACTION_KEYS)) this.actions[a] = false;
  }

  async init(ctx) {
    this.ctx = ctx;
    const canvas = ctx.canvas;

    this._onKeyDown = (e) => {
      // Tab would move focus out of the canvas; Escape is our pause key.
      if (e.code === 'Tab') e.preventDefault();
      if (this.keys.has(e.code)) return;
      this.keys.add(e.code);
      this._edgeDown.add(e.code);
      ctx.events.emit('input:keydown', e.code);
    };
    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
      this._edgeUp.add(e.code);
      ctx.events.emit('input:keyup', e.code);
    };
    this._onMouseMove = (e) => {
      if (!this.locked) return;
      this.mouse.dx += e.movementX ?? 0;
      this.mouse.dy += e.movementY ?? 0;
    };
    this._onMouseDown = (e) => {
      if (e.button === 0) { this.mouse.left = true; this._mouseEdge.left = true; }
      if (e.button === 2) { this.mouse.right = true; this._mouseEdge.right = true; }
    };
    this._onMouseUp = (e) => {
      if (e.button === 0) this.mouse.left = false;
      if (e.button === 2) this.mouse.right = false;
    };
    this._onWheel = (e) => { this.mouse.wheel += Math.sign(e.deltaY); };
    this._onContext = (e) => e.preventDefault();
    this._onLockChange = () => {
      this.locked = document.pointerLockElement === canvas;
      ctx.events.emit('input:pointerlock', this.locked);
    };
    this._onBlur = () => { this.keys.clear(); this.mouse.left = this.mouse.right = false; };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousemove', this._onMouseMove);
    window.addEventListener('mousedown', this._onMouseDown);
    window.addEventListener('mouseup', this._onMouseUp);
    window.addEventListener('wheel', this._onWheel, { passive: true });
    window.addEventListener('blur', this._onBlur);
    canvas.addEventListener('contextmenu', this._onContext);
    document.addEventListener('pointerlockchange', this._onLockChange);

    canvas.addEventListener('click', () => {
      if (!this.locked && !ctx.state.inMenu) canvas.requestPointerLock();
    });
  }

  requestLock() {
    if (!this.locked) this.ctx?.canvas.requestPointerLock();
  }
  releaseLock() {
    if (this.locked) document.exitPointerLock();
  }

  pressed(action) {
    return (ACTION_KEYS[action] ?? []).some((k) => this._edgeDown.has(k));
  }
  released(action) {
    return (ACTION_KEYS[action] ?? []).some((k) => this._edgeUp.has(k));
  }
  clickedLeft() { return this._mouseEdge.left; }
  clickedRight() { return this._mouseEdge.right; }

  update() {
    for (const a of Object.keys(ACTION_KEYS)) {
      this.actions[a] = ACTION_KEYS[a].some((k) => this.keys.has(k));
    }
  }

  /** Clears per-frame edges + accumulated mouse delta. Runs after render. */
  endFrame() {
    this._edgeDown.clear();
    this._edgeUp.clear();
    this._mouseEdge.left = this._mouseEdge.right = false;
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    this.mouse.wheel = 0;
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mousedown', this._onMouseDown);
    window.removeEventListener('mouseup', this._onMouseUp);
    window.removeEventListener('wheel', this._onWheel);
    window.removeEventListener('blur', this._onBlur);
    document.removeEventListener('pointerlockchange', this._onLockChange);
  }
}
