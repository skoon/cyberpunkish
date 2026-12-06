/**
 * One-off CPU cost check for the frustum culler.
 *
 * The plan's verification asks explicitly whether the repack has become a
 * per-frame tax. This drives the settings panel's CPU BY SYSTEM probe twice in
 * one session at `low` — once with the frustum test live, once with it patched
 * back to distance-only — and prints the facades/props rows side by side.
 *
 * JS timings here are real CPU (the GPU is d3d11 ANGLE, not SwiftShader), and
 * both halves come from the same session, so the delta is meaningful even
 * though the absolute frame pacing is not.
 *
 *   node tools/_cull_cpucost.mjs
 */
import { chromium } from 'playwright';
import process from 'node:process';
import { startVite, waitForServer } from './_devserver.mjs';

const PORT = 5206;
const log = (m) => process.stdout.write(`${m}\n`);

const { stop: stopServer, url } = startVite(PORT);

async function cpuPass(page, label) {
  const out = await page.evaluate(async () => {
    document.querySelector('[data-act="probeCpu"]').click();
    await new Promise((r) => setTimeout(r, 7000));
    const rows = window.__GAME__.profileReport();
    const pick = (id) => (rows.find(([k]) => k === id)?.[1] ?? 0);
    return {
      facades: pick('facades'),
      props: pick('props'),
      crowd: pick('crowd'),
      total: rows.reduce((s, [, ms]) => s + ms, 0),
      top: rows.slice(0, 6).map(([id, ms]) => `${id} ${ms.toFixed(2)}`),
      conditions: document.querySelector('.pz-diagout').textContent.split('\n')[0],
    };
  });
  log(`${label}: facades ${out.facades.toFixed(2)}ms | props ${out.props.toFixed(2)}ms `
    + `| crowd ${out.crowd.toFixed(2)}ms | all systems ${out.total.toFixed(2)}ms`);
  log(`  top: ${out.top.join(' | ')}`);
  log(`  conditions: ${out.conditions}`);
  return out;
}

let browser;
try {
  await waitForServer(url);
  browser = await chromium.launch({
    args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
      '--enable-zero-copy', '--disable-frame-rate-limit'],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => log(`[pageerror] ${e.message}`));
  await page.goto(`${url}?adaptive=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 300000 });
  log('booted.');

  await page.evaluate(async () => {
    const hud = window.__GAME__.sys.hud;
    hud.openPause();
    hud.onPauseAction('settings');
    document.querySelector('.pz-tier[data-tier="low"]').click();
    await new Promise((r) => setTimeout(r, 500));
  });
  log('pinned to low.\n');

  const on = await cpuPass(page, 'frustum on ');

  await page.evaluate(() => {
    const ctx = window.__GAME__.ctx;
    for (const id of ['facades', 'props']) {
      const c = ctx.sys[id]?._culler;
      if (!c) continue;
      const orig = Object.getPrototypeOf(c).update;
      c.update = function patched(cam) { return orig.call(this, cam); };
    }
  });
  log('');
  const off = await cpuPass(page, 'frustum off');

  log(`\ndelta from the frustum test: facades ${(on.facades - off.facades).toFixed(2)}ms, `
    + `props ${(on.props - off.props).toFixed(2)}ms, `
    + `all systems ${(on.total - off.total).toFixed(2)}ms`);
} catch (e) {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  stopServer();
}
