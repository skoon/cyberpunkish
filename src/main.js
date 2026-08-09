import { Engine } from './engine/Engine.js';
import { loadGraphicsSettings } from './engine/PerfGuard.js';
import { registerGameSystems, BOOT_STEPS } from './game/index.js';

const canvas = document.getElementById('viewport');
const boot = document.getElementById('boot');
const bootBar = boot.querySelector('.boot-bar i');
const bootStatus = boot.querySelector('.boot-status');

const engine = new Engine({ canvas });

// Exposed for the screenshot harness and for debugging from the console.
window.__GAME__ = engine;

let done = 0;
engine.events.on('boot:progress', ({ label }) => {
  done++;
  bootBar.style.width = `${Math.min(100, (done / BOOT_STEPS) * 100)}%`;
  bootStatus.textContent = `${label} online`;
});

async function boot_() {
  // The saved preset has to be on the blackboard before any system initialises.
  // Systems read `ctx.state.quality` during their own init — Renderer builds
  // the post chain from it, Crowd sizes its entire pedestrian population from
  // it — so applying it afterwards leaves them configured for a preset the
  // player is not using, and costs a boot spent building what we then discard.
  const saved = loadGraphicsSettings();
  if (saved.quality) engine.ctx.state.quality = saved.quality;

  registerGameSystems(engine);
  await engine.init();
  bootBar.style.width = '100%';
  bootStatus.textContent = 'neural link established';

  engine.start();

  // One frame of real rendering before we lift the curtain, so the first thing
  // the player sees is the finished image rather than a black flash.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  boot.classList.add('done');

  // Pull the overlay out of the DOM once it has faded — otherwise it keeps
  // compositing over the scene and bleeds into captures.
  await new Promise((r) => setTimeout(r, 950));
  boot.remove();

  window.__READY__ = true;
  engine.events.emit('game:ready');
}

boot_().catch((err) => {
  console.error(err);
  window.__BOOT_ERROR__ = String(err?.stack || err);
  bootStatus.textContent = 'neural link failed';
  const pre = document.createElement('div');
  pre.className = 'boot-error';
  pre.textContent = String(err?.stack || err);
  boot.querySelector('.boot-inner').appendChild(pre);
});
