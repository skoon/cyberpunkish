/**
 * Frame-time and CPU readout at a pinned preset.
 *
 * Drives the pause menu's own CPU BY SYSTEM probe, so the numbers come from the
 * instrument the project already trusts and carry its conditions prefix. Also
 * takes a blocking GPU frame time via `Renderer.measureFrameMs` (1-pixel
 * readPixels — the only thing on this stack that actually syncs).
 *
 * Preset is pinned by writing localStorage in an init script and letting the
 * page boot with it: `loadGraphicsSettings()` runs before systems init and
 * `Crowd` sizes its population from it, so switching quality at runtime would
 * not resize the crowd.
 *
 *   node tools/_perf.mjs                 # low + medium
 *   node tools/_perf.mjs --presets low
 *
 * The hardware throttles ~40% over seconds, so single readings are noise.
 * Reports the median of repeated samples plus quartiles; treat a difference
 * smaller than the quartile spread as no difference.
 */
import { chromium } from 'playwright';
import process from 'node:process';
import { startVite, waitForServer } from './_devserver.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('port', 5208));
const PRESETS = arg('presets', 'low,medium').split(',').filter(Boolean);
const POSE = { pos: [0, 1.7, 30], look: [0, 12, -60] };   // shoot.mjs `street`

const log = (m) => process.stdout.write(`${m}\n`);

let browser;
const { stop: stopServer, url } = startVite(PORT);
try {
  await waitForServer(url);
  browser = await chromium.launch({
    args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
      '--enable-zero-copy', '--disable-frame-rate-limit'],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => log(`[pageerror] ${e.message}`));

  for (const preset of PRESETS) {
    await page.addInitScript((q) => {
      try {
        localStorage.setItem('nightsector:graphics', JSON.stringify({ quality: q, adaptive: false }));
      } catch { /* privacy mode */ }
    }, preset);
    await page.goto(`${url}?adaptive=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 300000 });
    const err = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
    if (err) throw new Error(`boot failed at ${preset}:\n${err}`);

    const out = await page.evaluate(async (pose) => {
      const ctx = window.__GAME__.ctx;
      if (ctx.player) ctx.player.enabled = false;
      if (ctx.sys.player) ctx.sys.player.enabled = false;
      ctx.camera.position.set(...pose.pos);
      ctx.camera.rotation.set(0, 0, 0);
      ctx.camera.lookAt(...pose.look);
      ctx.camera.updateMatrixWorld(true);
      const settle = (n) => new Promise((resolve) => {
        let i = 0;
        const tick = () => {
          ctx.camera.position.set(...pose.pos);
          ctx.camera.lookAt(...pose.look);
          if (++i >= n) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await settle(10);

      // Blocking GPU frame time, repeated — the first samples run hot.
      const gpu = [];
      for (let i = 0; i < 9; i++) { await settle(2); gpu.push(ctx.sys.renderer.measureFrameMs(2)); }

      // The project's own CPU probe, driven through the real button.
      const hud = window.__GAME__.sys.hud;
      hud.openPause();
      hud.onPauseAction('settings');
      await new Promise((r) => setTimeout(r, 300));
      document.querySelector('[data-act="probeCpu"]').click();
      await new Promise((r) => setTimeout(r, 7000));
      const rows = window.__GAME__.profileReport();
      const info = ctx.renderer.info;

      return {
        gpu,
        quality: ctx.state.quality,
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        cpuTotal: rows.reduce((s, [, ms]) => s + ms, 0),
        rows: rows.slice(0, 7).map(([id, ms]) => `${id} ${ms.toFixed(1)}`),
        conditions: document.querySelector('.pz-diagout').textContent.split('//').slice(0, 1).join(''),
      };
    }, POSE);

    const s = out.gpu.slice().sort((a, b) => a - b);
    const q = (f) => s[Math.min(s.length - 1, Math.floor(s.length * f))];
    log(`\n=== ${out.quality.toUpperCase()} ${out.conditions.trim()} ===`);
    log(`  GPU frame  : median ${q(0.5).toFixed(1)}ms  (${(1000 / q(0.5)).toFixed(0)} fps)  `
      + `quartiles ${q(0.25).toFixed(1)} .. ${q(0.75).toFixed(1)}ms`);
    log(`  CPU systems: ${out.cpuTotal.toFixed(1)}ms  -> ${out.rows.join(' | ')}`);
    log(`  submitted  : ${out.triangles.toLocaleString()} triangles, ${out.drawCalls} draw calls`);
  }
} catch (e) {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  stopServer();
}
