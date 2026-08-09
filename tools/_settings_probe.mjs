/**
 * One-off probe for the graphics settings panel.
 *
 * The panel is a DOM overlay, so the WebGL canvas is hidden before capture —
 * a full-scene screenshot on this box exceeds Playwright's 30s limit (the
 * failure that produced shots/weapons/FAILED.txt). State is printed before any
 * screenshot so a slow capture cannot cost us the result.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';

const PORT = 5311;
const url = `http://127.0.0.1:${PORT}/`;

await mkdir('shots/settings', { recursive: true });

const server = spawn('npx.cmd', ['vite', '--port', String(PORT), '--host', '127.0.0.1', '--strictPort'], {
  stdio: 'pipe', shell: true,
});
server.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('dev server never came up');
}

const logs = [];
let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`));

  await page.goto(`${url}?adaptive=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 240000 });
  const err = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
  if (err) throw new Error(`boot failed: ${err}`);
  console.log('booted');

  // Drive it through the same entry points the player uses.
  const opened = await page.evaluate(() => {
    const hud = window.__GAME__.sys.hud;
    hud.openPause();
    hud.onPauseAction('settings');
    const css = (s) => getComputedStyle(document.querySelector(s)).display;
    return {
      page: hud.pause.page,
      panelVisible: css('.pz-settings'),
      listHidden: css('.pz-list'),
      tiers: [...document.querySelectorAll('.pz-tier')].map((n) => n.dataset.tier),
      activeTier: document.querySelector('.pz-tier.on')?.dataset.tier ?? null,
      quality: window.__GAME__.ctx.state.quality,
      adaptive: window.__GAME__.ctx.state.adaptiveQuality,
      toggleLabel: document.querySelector('.pz-toggle span').textContent,
    };
  });
  console.log('opened  ->', JSON.stringify(opened));

  const clicked = await page.evaluate(async () => {
    document.querySelector('.pz-tier[data-tier="low"]').click();
    await new Promise((r) => requestAnimationFrame(r));
    return {
      quality: window.__GAME__.ctx.state.quality,
      activeTier: document.querySelector('.pz-tier.on')?.dataset.tier ?? null,
      stored: localStorage.getItem('nightsector:graphics'),
    };
  });
  console.log('click LOW ->', JSON.stringify(clicked));

  const toggled = await page.evaluate(async () => {
    document.querySelector('.pz-toggle').click();
    await new Promise((r) => requestAnimationFrame(r));
    return {
      adaptive: window.__GAME__.ctx.state.adaptiveQuality,
      label: document.querySelector('.pz-toggle span').textContent,
      stored: localStorage.getItem('nightsector:graphics'),
    };
  });
  console.log('toggle  ->', JSON.stringify(toggled));

  const back = await page.evaluate(() => {
    window.__GAME__.sys.hud.pause.setPage('root');
    return getComputedStyle(document.querySelector('.pz-list')).display;
  });
  console.log('back    -> list display:', back);

  // Per-effect probe: the numbers are meaningless on this GPU, but the
  // mechanics are not — it must finish and leave the chain exactly as found.
  const effectProbe = await page.evaluate(async () => {
    const hud = window.__GAME__.sys.hud;
    const r = window.__GAME__.ctx.sys.renderer;
    hud.pause.setPage('settings');
    // Back to high first: ssr/dof/motionBlur only exist at that tier, and they
    // are the ones the probe is actually for.
    document.querySelector('.pz-tier[data-tier="high"]').click();
    await new Promise((r2) => setTimeout(r2, 300));
    const before = Object.keys(r.effects).sort();
    const passesBefore = r._passes.length;
    // Stub the timer: on SwiftShader each chain rebuild recompiles every
    // shader, so timing here would take many minutes and mean nothing anyway.
    // What must be verified is the remove/measure/re-add bookkeeping.
    const visited = [];
    hud._medianFrameMs = async (label) => { visited.push(label); return 10; };
    // Click the real button. Calling _runEffectProbe() directly once hid a
    // dead control: the handler had no branch for it, so nothing happened.
    document.querySelector('[data-act="probeEffects"]').click();
    await new Promise((r) => setTimeout(r, 400));
    window.__VISITED__ = visited;
    return {
      before,
      after: Object.keys(r.effects).sort(),
      restored: JSON.stringify(before) === JSON.stringify(Object.keys(r.effects).sort()),
      passesBefore,
      passesAfter: r._passes.length,
      normalPass: r.normalPass?.enabled,
      visited,
      result: document.querySelector('.pz-diagout').textContent,
    };
  });
  console.log('effects -> measured:', effectProbe.visited.join(', '));

  // The real timer, once. On SwiftShader a single render is ~1s, so one sample
  // is all that is affordable here — this checks it runs and returns sane ms,
  // not that the number means anything on this GPU.
  const timer = await page.evaluate(() => {
    const t0 = performance.now();
    const ms = window.__GAME__.ctx.sys.renderer.measureFrameMs(1);
    return { ms, wall: performance.now() - t0 };
  });
  console.log(`timer   -> measureFrameMs(1) = ${timer.ms.toFixed(1)}ms (wall ${timer.wall.toFixed(0)}ms)`);
  if (!(timer.ms > 0)) { console.error('measureFrameMs returned no time'); process.exitCode = 1; }

  const weather = await page.evaluate(async () => {
    const before = window.__GAME__.ctx.state.weather.enabled;
    document.querySelector('[data-act="weather"]').click();
    await new Promise((r) => requestAnimationFrame(r));
    return {
      before,
      after: window.__GAME__.ctx.state.weather.enabled,
      label: document.querySelector('[data-act="weather"] span').textContent,
      groupVisible: window.__GAME__.ctx.scene.getObjectByName('Weather')?.visible ?? null,
    };
  });
  console.log('weather ->', JSON.stringify(weather));

  // CPU-by-system probe, driven through the real button.
  const cpu = await page.evaluate(async () => {
    document.querySelector('[data-act="probeCpu"]').click();
    await new Promise((r) => setTimeout(r, 6000));
    return {
      profilingOff: window.__GAME__.profile === false,
      rows: window.__GAME__.profileReport().slice(0, 6).map(([id, ms]) => `${id} ${ms.toFixed(1)}`),
      result: document.querySelector('.pz-diagout').textContent,
    };
  });
  console.log('cpu     -> profiling disabled after run:', cpu.profilingOff);
  console.log('cpu     -> rows:', cpu.rows.join(' | '));
  console.log('cpu     -> result:', cpu.result);
  if (!cpu.rows.length) { console.error('CPU probe produced no rows'); process.exitCode = 1; }
  console.log('effects -> restored:', effectProbe.restored,
    '| passes', effectProbe.passesBefore, '->', effectProbe.passesAfter,
    '| normalPass', effectProbe.normalPass);
  console.log('effects -> keys:', effectProbe.after.join(','));
  console.log('effects -> result:', effectProbe.result);
  if (!effectProbe.restored) process.exitCode = 1;

  // Restore the panel, hide the canvas, capture the overlay only.
  await page.evaluate(() => {
    window.__GAME__.sys.hud.pause.setPage('settings');
    const c = document.querySelector('canvas');
    if (c) c.style.visibility = 'hidden';
    document.body.style.background = '#05080c';
  });
  await page.screenshot({ path: 'shots/settings/panel.png', timeout: 120000 });
  console.log('captured shots/settings/panel.png');

  const errors = logs.filter((l) => l.startsWith('[pageerror]') || l.startsWith('[error]'));
  if (errors.length) { console.error('CONSOLE ERRORS:\n' + errors.join('\n')); process.exitCode = 1; }
  else console.log('no console errors');
} catch (e) {
  console.error('FAILED:', e.message);
  console.error(logs.slice(-10).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
}
