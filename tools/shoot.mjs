/**
 * Headless capture harness. Boots the game in Chromium with a real GPU-backed
 * WebGL context (SwiftShader fallback), drives the camera to a set of scripted
 * vantage points, and writes PNGs plus a console/error log.
 *
 *   node tools/shoot.mjs                     # all shots, default 1600x900
 *   node tools/shoot.mjs --shots street,roof # subset
 *   node tools/shoot.mjs --w 2560 --h 1440   # resolution
 *   node tools/shoot.mjs --out shots/round2  # output dir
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

const WIDTH = Number(arg('w', 1600));
const HEIGHT = Number(arg('h', 900));
const OUT = path.resolve(arg('out', 'shots/latest'));
const ONLY = arg('shots', '').split(',').filter(Boolean);
const PORT = Number(arg('port', 5199));
// Headless runs on SwiftShader, where a frame costs ~1s. Settle only as long as
// the temporal effects actually need, and allow an override for hero captures.
const SETTLE = Number(arg('settle', 14));
const MEASURE_FPS = argv.includes('--fps');
// Judge the raw render without the HUD compositing over it.
const HIDE_UI = argv.includes('--hide-ui');

/**
 * Each shot places the camera explicitly. `settle` frames let temporal effects
 * (tone-map adaptation, bloom, rain) reach steady state before capture.
 */
const SHOTS = [
  { name: 'street', pos: [0, 1.7, 30],   look: [0, 12, -60],  desc: 'Eye-level street canyon looking down the main drag' },
  { name: 'lookup', pos: [8, 1.7, 8],    look: [40, 90, -40], desc: 'Looking up a tower face from the sidewalk' },
  { name: 'plaza',  pos: [0, 1.7, 0],    look: [60, 8, 60],   desc: 'Centre plaza, wide view across the open block' },
  { name: 'alley',  pos: [-52, 1.7, -8], look: [-52, 4, -80], desc: 'Tight alley between two blocks' },
  { name: 'roof',   pos: [0, 78, 40],    look: [0, 30, -80],  desc: 'Rooftop skyline overview' },
  { name: 'ground', pos: [0, 0.45, 18],  look: [0, 0.3, -40], desc: 'Near-ground shot to judge wet asphalt + reflections' },
].map((s) => ({ settle: SETTLE, ...s }));

async function waitForServer(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch { /* not up yet */ }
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

  const url = `http://127.0.0.1:${PORT}/`;
  const logs = [];
  let browser;
  try {
    await waitForServer(url);

    // ANGLE/D3D11 puts us on the real GPU. Without this Chromium silently
    // falls back to SwiftShader, where a frame costs ~1s instead of ~14ms.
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

    // Pin the quality preset. Headless frames are far slower than the 30fps
    // floor, so the adaptive guard would otherwise step the world down to `low`
    // mid-run and every shot after that would be of a preset we did not ask for.
    await page.goto(`${url}?adaptive=0`, { waitUntil: 'domcontentloaded' });

    await page.waitForFunction(
      () => window.__READY__ === true || window.__BOOT_ERROR__,
      null,
      { timeout: 120000 },
    );

    const bootError = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
    if (bootError) throw new Error(`boot failed:\n${bootError}`);

    const renderInfo = await page.evaluate(() => {
      const g = window.__GAME__;
      const r = g.ctx.renderer;
      return {
        webgl2: r.capabilities.isWebGL2,
        maxAniso: r.capabilities.getMaxAnisotropy(),
        renderer: r.getContext().getParameter(
          r.getContext().getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? 0x1F01,
        ),
      };
    });
    logs.push(`[info] ${JSON.stringify(renderInfo)}`);

    if (HIDE_UI) {
      await page.addStyleTag({ content: '#ui-root, #boot { display: none !important; }' });
    }

    const shots = SHOTS.filter((s) => !ONLY.length || ONLY.includes(s.name));
    const manifest = [];

    for (const shot of shots) {
      await page.evaluate(async ({ pos, look, settle }) => {
        const g = window.__GAME__;
        const ctx = g.ctx;
        // Park the player controller so it stops driving the camera, then take
        // manual control of the transform for the duration of the shot.
        const player = ctx.player;
        if (player) player.enabled = false;
        const p = ctx.sys.player;
        if (p) p.enabled = false;

        ctx.camera.position.set(pos[0], pos[1], pos[2]);
        ctx.camera.rotation.set(0, 0, 0);
        ctx.camera.lookAt(look[0], look[1], look[2]);
        ctx.camera.updateMatrixWorld(true);

        await new Promise((resolve) => {
          let n = 0;
          const tick = () => {
            // Re-assert every frame in case a system fights us for the camera.
            ctx.camera.position.set(pos[0], pos[1], pos[2]);
            ctx.camera.lookAt(look[0], look[1], look[2]);
            if (++n >= settle) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }, shot);

      const file = path.join(OUT, `${shot.name}.png`);
      await page.screenshot({ path: file, type: 'png' });
      manifest.push({ ...shot, file });
      process.stdout.write(`captured ${shot.name} -> ${file}\n`);
    }

    const perf = await page.evaluate(() => {
      const g = window.__GAME__;
      const info = g.ctx.renderer.info;
      return {
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        programs: info.programs?.length ?? -1,
        textures: info.memory.textures,
        geometries: info.memory.geometries,
      };
    });
    logs.push(`[perf] ${JSON.stringify(perf)}`);

    // Opt-in: costs a full second of software rendering.
    const fps = MEASURE_FPS
      ? await page.evaluate(() => new Promise((resolve) => {
        let frames = 0;
        const t0 = performance.now();
        const tick = () => {
          frames++;
          if (performance.now() - t0 >= 1000) resolve(Math.round((frames * 1000) / (performance.now() - t0)));
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }))
      : null;
    if (fps !== null) logs.push(`[fps] ${fps} (SwiftShader — not indicative of real GPU perf)`);

    await writeFile(path.join(OUT, 'manifest.json'), JSON.stringify({ manifest, perf, fps, renderInfo }, null, 2));
    await writeFile(path.join(OUT, 'console.log'), logs.join('\n'));
    process.stdout.write(`\nperf: ${JSON.stringify(perf)}\nfps: ${fps}\n`);

    const errors = logs.filter((l) => l.startsWith('[pageerror]') || l.startsWith('[error]'));
    if (errors.length) {
      process.stdout.write(`\n!! ${errors.length} console errors:\n${errors.slice(0, 20).join('\n')}\n`);
      process.exitCode = 2;
    }
  } finally {
    await browser?.close();
    server.kill();
    // On Windows npx spawns Vite under a shell; killing the shell leaves the
    // grandchild holding our stdio pipes, so node would never exit. Kill the
    // whole tree, then force-exit rather than waiting on the pipes.
    if (process.platform === 'win32' && server.pid) {
      try { spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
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
