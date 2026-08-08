/**
 * TEMPORARY weather-authoring harness. Identical to tools/shoot.mjs except it
 * can stub out sibling systems that are mid-rewrite by another agent, so the
 * atmosphere work can be captured while the city/neon rebuild is in flight.
 *
 *   node tools/_wx_shoot.mjs --port 5212 --out shots/weather --stub Neon,Props
 *
 * Delete once the concurrent rebuilds land.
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
const OUT = path.resolve(arg('out', 'shots/weather'));
const ONLY = arg('shots', '').split(',').filter(Boolean);
const PORT = Number(arg('port', 5213));
const SETTLE = Number(arg('settle', 24));
const STUBS = arg('stub', '').split(',').filter(Boolean);
// Reuse an already-running dev server; spinning a fresh Vite per capture is the
// slow part when several agents are building against the same tree.
const REUSE = argv.includes('--reuse');

const SHOTS = [
  { name: 'street', pos: [0, 1.7, 30], look: [0, 12, -60] },
  { name: 'lookup', pos: [8, 1.7, 8], look: [40, 90, -40] },
  { name: 'plaza', pos: [0, 1.7, 0], look: [60, 8, 60] },
  { name: 'alley', pos: [-52, 1.7, -8], look: [-52, 4, -80] },
  { name: 'roof', pos: [0, 78, 40], look: [0, 30, -80] },
  { name: 'ground', pos: [0, 0.45, 18], look: [0, 0.3, -40] },
].map((s) => ({ settle: SETTLE, ...s }));

async function waitForServer(url, timeoutMs = 60000) {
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

  const server = REUSE ? null : spawn(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['vite', '--port', String(PORT), '--host', '127.0.0.1', '--strictPort'],
    { stdio: 'pipe', shell: process.platform === 'win32' },
  );
  server?.stdout.on('data', () => {});
  server?.stderr.on('data', () => {});

  const url = `http://127.0.0.1:${PORT}/`;
  const logs = [];
  let browser;
  try {
    await waitForServer(url);
    browser = await chromium.launch({
      args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy'],
    });
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(180000);
    page.setDefaultNavigationTimeout(180000);
    // Other agents are saving files constantly; HMR would reload the page mid-boot.
    await page.route('**/@vite/client', (r) => r.fulfill({
      status: 200, contentType: 'application/javascript', body: 'export {}',
    }));

    for (const name of STUBS) {
      const id = name.toLowerCase();
      await page.route(`**/src/**/${name}.js*`, (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `export class ${name} { static id = '${id}'; order = 46; async init() {} }`,
      }));
    }

    page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`));

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 300000 });
    const bootError = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
    if (bootError) throw new Error(`boot failed:\n${bootError}`);

    for (const shot of SHOTS.filter((s) => !ONLY.length || ONLY.includes(s.name))) {
      await page.evaluate(async ({ pos, look, settle }) => {
        const ctx = window.__GAME__.ctx;
        if (ctx.player) ctx.player.enabled = false;
        if (ctx.sys.player) ctx.sys.player.enabled = false;
        await new Promise((resolve) => {
          let n = 0;
          const tick = () => {
            ctx.camera.position.set(pos[0], pos[1], pos[2]);
            ctx.camera.rotation.set(0, 0, 0);
            ctx.camera.lookAt(look[0], look[1], look[2]);
            if (++n >= settle) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }, shot);
      await page.screenshot({ path: path.join(OUT, `${shot.name}.png`), type: 'png' });
      process.stdout.write(`captured ${shot.name}\n`);
    }

    const perf = await page.evaluate(() => {
      const i = window.__GAME__.ctx.renderer.info;
      return { drawCalls: i.render.calls, triangles: i.render.triangles, textures: i.memory.textures };
    });
    await writeFile(path.join(OUT, 'console.log'), logs.join('\n'));
    process.stdout.write(`\nperf: ${JSON.stringify(perf)}\n`);

    const errors = logs.filter((l) => l.startsWith('[pageerror]') || l.startsWith('[error]'));
    if (errors.length) {
      process.stdout.write(`\n!! ${errors.length} console errors:\n${errors.slice(0, 10).join('\n')}\n`);
      process.exitCode = 2;
    }
  } finally {
    await browser?.close();
    server?.kill();
    if (process.platform === 'win32' && server?.pid) {
      try { spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
    }
    setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
  }
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
