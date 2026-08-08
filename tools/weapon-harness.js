/**
 * Isolated bench for the Weapons system.
 *
 * The full game boots every subsystem; while sibling systems are mid-rewrite a
 * single throw in any of them stops the engine before `weapons` ever inits.
 * This page registers only the engine + world minimum needed to judge gunplay,
 * so viewmodel iteration never depends on anyone else's build being green.
 *
 * Served by the normal dev server: http://127.0.0.1:PORT/tools/weapon-harness.html
 */
import { Engine } from '../src/engine/Engine.js';
import { Renderer } from '../src/engine/Renderer.js';
import { Assets } from '../src/engine/Assets.js';
import { Input } from '../src/engine/Input.js';
import { Physics } from '../src/engine/Physics.js';
import { Sky } from '../src/world/Sky.js';
import { City } from '../src/world/City.js';
import { Player } from '../src/player/Player.js';
import { Weapons } from '../src/player/Weapons.js';

const canvas = document.getElementById('viewport');
const engine = new Engine({ canvas });
window.__GAME__ = engine;

for (const S of [Input, Renderer, Assets, Physics, Sky, City, Player, Weapons]) {
  engine.register(new S());
}

engine.init()
  .then(async () => {
    engine.start();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.__READY__ = true;
  })
  .catch((err) => {
    window.__BOOT_ERROR__ = String(err?.stack || err);
  });
