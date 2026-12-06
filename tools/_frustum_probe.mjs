/**
 * One-off A/B probe for the frustum culler.
 *
 * Boots the game once, parks the camera at each of shoot.mjs's six poses, and
 * records triangles / draw calls / culler survival plus a screenshot — first
 * with the frustum test live, then with it disabled at runtime so the culler
 * falls back to the distance-only behaviour it had before this change. Both
 * halves come from the same build, the same session and the same poses, which
 * `shots/rain45` cannot offer: it was captured before weather went off by
 * default, so it differs by more than the culling.
 *
 *   node tools/_frustum_probe.mjs
 *
 * Writes shots/frustum-on/ and shots/frustum-off/.
 */
import { chromium } from 'playwright';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { startVite, waitForServer } from './_devserver.mjs';

const PORT = 5203;
const SETTLE = 10;
const WIDTH = 1600;
const HEIGHT = 900;

const SHOTS = [
  { name: 'street', pos: [0, 1.7, 30], look: [0, 12, -60] },
  { name: 'lookup', pos: [8, 1.7, 8], look: [40, 90, -40] },
  { name: 'plaza', pos: [0, 1.7, 0], look: [60, 8, 60] },
  { name: 'alley', pos: [-52, 1.7, -8], look: [-52, 4, -80] },
  { name: 'roof', pos: [0, 78, 40], look: [0, 30, -80] },
  { name: 'ground', pos: [0, 0.45, 18], look: [0, 0.3, -40] },
];

const log = (m) => process.stdout.write(`${m}\n`);

async function sample(page, shot, outDir) {
  const stats = await page.evaluate(async ({ pos, look, settle }) => {
    const ctx = window.__GAME__.ctx;
    if (ctx.player) ctx.player.enabled = false;
    if (ctx.sys.player) ctx.sys.player.enabled = false;

    const cullers = ['facades', 'props'].map((id) => ctx.sys[id]?._culler).filter(Boolean);

    ctx.camera.position.set(pos[0], pos[1], pos[2]);
    ctx.camera.rotation.set(0, 0, 0);
    ctx.camera.lookAt(look[0], look[1], look[2]);
    ctx.camera.updateMatrixWorld(true);
    // Force a repack at the new pose rather than inheriting the last one.
    for (const c of cullers) c._primed = false;

    await new Promise((resolve) => {
      let n = 0;
      const tick = () => {
        ctx.camera.position.set(pos[0], pos[1], pos[2]);
        ctx.camera.lookAt(look[0], look[1], look[2]);
        if (++n >= settle) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    const info = ctx.renderer.info;
    return {
      triangles: info.render.triangles,
      drawCalls: info.render.calls,
      visible: cullers.reduce((s, c) => s + c.visible, 0),
      total: cullers.reduce((s, c) => s + c.total, 0),
    };
  }, { ...shot, settle: SETTLE });

  await page.screenshot({ path: path.join(outDir, `${shot.name}.png`), type: 'png' });
  return stats;
}

async function runPass(page, label, outDir) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const rows = [];
  for (const s of SHOTS) {
    const t0 = Date.now();
    rows.push({ name: s.name, ...await sample(page, s, outDir) });
    log(`  ${label} ${s.name} (${Date.now() - t0}ms)`);
  }
  return rows;
}

async function main() {
  log('starting vite...');
  const { stop: stopServer, url } = startVite(PORT, {
    onStderr: (d) => process.stderr.write(`[vite] ${d}`),
  });

  let browser;
  try {
    await waitForServer(url);
    log('vite up, launching chromium...');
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
    page.on('pageerror', (e) => log(`[pageerror] ${e.message}`));

    log('loading page...');
    await page.goto(`${url}?adaptive=0`, { waitUntil: 'domcontentloaded' });
    // Boot compiles every shader and runs ~100s on this hardware, close enough
    // to shoot.mjs's 120s that it trips it intermittently.
    await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 300000 });
    const bootError = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
    if (bootError) throw new Error(`boot failed:\n${bootError}`);
    log('booted.');

    const on = await runPass(page, 'frustum-on ', 'shots/frustum-on');

    // Drop the matrix argument: the culler falls back to distance only.
    await page.evaluate(() => {
      const ctx = window.__GAME__.ctx;
      for (const id of ['facades', 'props']) {
        const c = ctx.sys[id]?._culler;
        if (!c) continue;
        const orig = Object.getPrototypeOf(c).update;
        c.update = function patched(cam) { return orig.call(this, cam); };
      }
    });
    log('frustum test disabled.');

    const off = await runPass(page, 'frustum-off', 'shots/frustum-off');

    const pad = (s, n) => String(s).padStart(n);
    log('\nangle    | distance-only |   + frustum |  cut | calls off->on | instances kept');
    log('---------|---------------|-------------|------|---------------|---------------');
    for (let i = 0; i < SHOTS.length; i++) {
      const d = off[i];
      const f = on[i];
      const cut = ((1 - f.triangles / d.triangles) * 100).toFixed(0);
      const kept = `${((f.visible / d.visible) * 100).toFixed(0)}%`;
      log(
        `${d.name.padEnd(8)} | ${pad(d.triangles.toLocaleString(), 13)} | ${pad(f.triangles.toLocaleString(), 11)} | `
        + `${pad(`${cut}%`, 4)} | ${pad(`${d.drawCalls}->${f.drawCalls}`, 13)} | ${pad(kept, 14)}`,
      );
    }
    const mean = (rows) => Math.round(rows.reduce((s, r) => s + r.triangles, 0) / rows.length);
    log(`\nmean triangles: ${mean(off).toLocaleString()} -> ${mean(on).toLocaleString()}`
      + `  (${((1 - mean(on) / mean(off)) * 100).toFixed(0)}% cut)`);
    log(`registered instances: ${on[0].total}`);
  } finally {
    await browser?.close();
    stopServer();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
