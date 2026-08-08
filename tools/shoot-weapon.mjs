/**
 * Viewmodel capture harness.
 *
 * tools/shoot.mjs disables the Player system and drives the camera manually, so
 * the weapon viewmodel — which mirrors the Player-owned camera — is not what
 * that harness is looking at. This one keeps Player enabled, synthesises real
 * input events (movement keys, mouse buttons, weapon select, reload), and grabs
 * the viewmodel mid-animation.
 *
 *   node tools/shoot-weapon.mjs                    # all poses
 *   node tools/shoot-weapon.mjs --shots wasp-fire  # subset
 *   node tools/shoot-weapon.mjs --full             # boot the whole game instead
 *                                                  # of the isolated bench
 */
import { chromium } from 'playwright';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import process from 'node:process';

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};

const WIDTH = Number(arg('w', 1440));
const HEIGHT = Number(arg('h', 810));
const OUT = path.resolve(arg('out', 'shots/weapons'));
const ONLY = arg('shots', '').split(',').filter(Boolean);
const PORT = Number(arg('port', 5233));
const FULL = argv.includes('--full');
const PAGE = FULL ? '/' : '/tools/weapon-harness.html';

/**
 * Each shot: pick a weapon, optionally hold inputs for a while, wait, capture.
 * `hold` keys/buttons are pressed at the start of the sequence and released at
 * the end. `wait` is in frames.
 */
const SHOTS = [
  { name: 'wasp-idle', weapon: 1, wait: 40 },
  { name: 'wasp-ads', weapon: 1, hold: ['mouse:right'], wait: 40 },
  { name: 'wasp-fire', weapon: 1, hold: ['mouse:left'], wait: 14, tail: 2 },
  { name: 'wasp-sprint', weapon: 1, hold: ['KeyW', 'ShiftLeft'], wait: 55 },
  { name: 'wasp-reload', weapon: 1, tap: ['KeyR'], wait: 26 },
  { name: 'wasp-reload-late', weapon: 1, tap: ['KeyR'], wait: 62 },
  { name: 'magnat-idle', weapon: 2, wait: 45 },
  { name: 'magnat-ads', weapon: 2, hold: ['mouse:right'], wait: 45 },
  { name: 'magnat-fire', weapon: 2, hold: ['mouse:left'], wait: 5, tail: 1 },
  { name: 'magnat-inspect', weapon: 2, tap: ['KeyR'], wait: 40 },
  { name: 'magnat-reload', weapon: 2, pre: 'empty', tap: ['KeyR'], wait: 34 },
  { name: 'voltline-idle', weapon: 3, wait: 45 },
  { name: 'voltline-charge', weapon: 3, hold: ['mouse:left'], wait: 52 },
  { name: 'voltline-fire', weapon: 3, hold: ['mouse:left'], wait: 62, release: true, tail: 4 },
  { name: 'voltline-reload', weapon: 3, pre: 'empty', tap: ['KeyR'], wait: 40 },
  { name: 'impacts', weapon: 1, hold: ['mouse:left'], wait: 90, sweep: true, tail: 8 },
];

async function waitForServer(url, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return true; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`dev server never came up at ${url}`);
}

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  const server = spawn(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['vite', '--port', String(PORT), '--host', '127.0.0.1', '--strictPort'],
    { stdio: 'pipe', shell: process.platform === 'win32' },
  );
  server.stdout.on('data', () => {});
  server.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));

  const base = `http://127.0.0.1:${PORT}`;
  const logs = [];
  let browser;
  try {
    await waitForServer(`${base}/`);
    browser = await chromium.launch({
      args: [
        '--use-angle=d3d11',
        '--ignore-gpu-blocklist',
        '--enable-gpu-rasterization',
        '--enable-zero-copy',
        '--disable-frame-rate-limit',
      ],
    });
    const page = await browser.newPage({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 1,
    });
    page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`));

    // Stub out the HMR client. Other agents edit this repo while captures run,
    // and a hot reload halfway through a sequence destroys the page context.
    await page.route('**/@vite/client', (route) => route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: [
        'const noop = () => {};',
        'const ctxStub = { accept: noop, acceptExports: noop, dispose: noop, prune: noop,',
        '  invalidate: noop, on: noop, off: noop, send: noop, data: {} };',
        'export const createHotContext = () => ctxStub;',
        'export const updateStyle = noop;',
        'export const removeStyle = noop;',
        'export const injectQuery = (u) => u;',
      ].join('\n'),
    }));

    await page.goto(`${base}${PAGE}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => window.__READY__ === true || window.__BOOT_ERROR__,
      null,
      { timeout: 180000 },
    );
    const bootError = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
    if (bootError) throw new Error(`boot failed:\n${bootError}`);

    // Face down the main street from the plaza so shots have something to hit.
    await page.evaluate(() => {
      const p = window.__GAME__.ctx.player;
      p.position.set(0, 2.0, 26);
      p.body.setNextKinematicTranslation({ x: 0, y: 2.0, z: 26 });
      p.yaw = 0;
      p.pitch = -0.02;
    });

    // Helper installed once; drives the engine through synthetic DOM events.
    await page.evaluate(() => {
      window.__BENCH__ = {
        key(code, down) {
          window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
        },
        mouse(button, down) {
          window.dispatchEvent(new MouseEvent(down ? 'mousedown' : 'mouseup', { button }));
        },
        frames(n) {
          return new Promise((resolve) => {
            let i = 0;
            const tick = () => (++i >= n ? resolve() : requestAnimationFrame(tick));
            requestAnimationFrame(tick);
          });
        },
        look(dx, dy) {
          const w = window.__GAME__.ctx.sys.player;
          w.yaw -= dx;
          w.pitch -= dy;
        },
        reset() {
          for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'KeyR', 'ControlLeft']) {
            window.dispatchEvent(new KeyboardEvent('keyup', { code: c }));
          }
          window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
          window.dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
        },
      };
    });

    const shots = SHOTS.filter((s) => !ONLY.length || ONLY.includes(s.name));
    for (const shot of shots) {
      await page.evaluate(async (s) => {
        const B = window.__BENCH__;
        const g = window.__GAME__;
        const weapons = g.ctx.sys.weapons;
        B.reset();
        // Snap to the requested weapon and let the draw finish.
        g.ctx.events.emit('weapon:request', { slot: s.weapon });
        await B.frames(50);
        if (s.pre === 'empty') {
          weapons.current.ammo = 0;
        }
        for (const h of s.hold ?? []) {
          if (h === 'mouse:left') B.mouse(0, true);
          else if (h === 'mouse:right') B.mouse(2, true);
          else B.key(h, true);
        }
        for (const t of s.tap ?? []) { B.key(t, true); await B.frames(2); B.key(t, false); }

        if (s.sweep) {
          for (let i = 0; i < s.wait; i++) {
            B.look(0.010, Math.sin(i * 0.2) * 0.004);
            await B.frames(1);
          }
        } else {
          await B.frames(s.wait);
        }

        if (s.release) {
          B.mouse(0, false);
          await B.frames(s.tail ?? 2);
        } else if (s.tail) {
          await B.frames(s.tail);
        }
      }, shot);

      const file = path.join(OUT, `${shot.name}.png`);
      await page.screenshot({ path: file, type: 'png' });
      process.stdout.write(`captured ${shot.name}\n`);

      await page.evaluate(() => window.__BENCH__.reset());
      await page.evaluate(() => window.__BENCH__.frames(6));
    }

    const perf = await page.evaluate(() => {
      const info = window.__GAME__.ctx.renderer.info;
      const w = window.__GAME__.ctx.sys.weapons;
      let vmCalls = 0;
      let vmTris = 0;
      w.viewRoot.traverse((o) => {
        if (!o.isMesh || !o.visible) return;
        let p = o.parent;
        let shown = true;
        while (p) { if (!p.visible) { shown = false; break; } p = p.parent; }
        if (!shown) return;
        vmCalls++;
        const g = o.geometry;
        const n = g.index ? g.index.count : g.attributes.position.count;
        vmTris += (n / 3) * (o.isInstancedMesh ? o.count : 1);
      });
      let vfxCalls = 0;
      w.impacts.group.traverse((o) => { if (o.isMesh || o.isPoints) vfxCalls++; });
      return {
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        textures: info.memory.textures,
        geometries: info.memory.geometries,
        viewmodelMeshes: vmCalls,
        viewmodelTris: Math.round(vmTris),
        vfxMeshes: vfxCalls,
      };
    });
    logs.push(`[perf] ${JSON.stringify(perf)}`);
    await writeFile(path.join(OUT, 'console.log'), logs.join('\n'));
    process.stdout.write(`\nperf: ${JSON.stringify(perf, null, 2)}\n`);

    const errors = logs.filter((l) => l.startsWith('[pageerror]') || l.startsWith('[error]'));
    if (errors.length) {
      process.stdout.write(`\n!! ${errors.length} errors:\n${errors.slice(0, 10).join('\n')}\n`);
      process.exitCode = 2;
    }
  } finally {
    await browser?.close();
    server.kill();
    if (process.platform === 'win32' && server.pid) {
      try { spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
    }
    setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
  }
}

main().catch(async (err) => {
  console.error(err);
  await mkdir(OUT, { recursive: true }).catch(() => {});
  await writeFile(path.join(OUT, 'FAILED.txt'), String(err?.stack ?? err)).catch(() => {});
  process.exit(1);
});
