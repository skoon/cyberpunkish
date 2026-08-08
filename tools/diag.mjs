/**
 * Fast boot diagnostic: which GL backend are we actually on, how long does each
 * system take to init, and what does a single frame cost? Run this when the
 * capture harness feels slow — it isolates asset generation from GPU cost.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import process from 'node:process';

const portArg = process.argv.indexOf('--port');
const PORT = portArg >= 0 ? Number(process.argv[portArg + 1]) : 5198;
const GPU = process.argv.includes('--gpu');

const server = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vite', '--port', String(PORT), '--host', '127.0.0.1', '--strictPort'],
  { stdio: 'pipe', shell: process.platform === 'win32' },
);
server.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));

const url = `http://127.0.0.1:${PORT}/`;
for (let i = 0; i < 200; i++) {
  try { if ((await fetch(url)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 250));
}

const args = GPU
  ? ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

const browser = await chromium.launch({ args, headless: !GPU ? true : true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('console', (m) => console.log(`  [${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => console.log(`  [pageerror] ${e.message}`));

const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded' });

// Record per-system init timings as they stream in.
await page.evaluate(() => {
  window.__TIMINGS__ = [];
  const wait = setInterval(() => {
    if (window.__GAME__) {
      clearInterval(wait);
      window.__GAME__.events.on('boot:progress', (p) => window.__TIMINGS__.push(p));
    }
  }, 5);
});

await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 300000 });
console.log(`\nboot: ${Date.now() - t0}ms`);

const err = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
if (err) { console.log(`BOOT ERROR:\n${err}`); await browser.close(); server.kill(); process.exit(1); }

console.log('\nsystem init times:');
for (const t of await page.evaluate(() => window.__TIMINGS__ ?? [])) {
  console.log(`  ${String(t.label).padEnd(12)} ${Math.round(t.ms)}ms`);
}

const gl = await page.evaluate(() => {
  const r = window.__GAME__.ctx.renderer.getContext();
  const ext = r.getExtension('WEBGL_debug_renderer_info');
  return {
    vendor: ext ? r.getParameter(ext.UNMASKED_VENDOR_WEBGL) : '?',
    renderer: ext ? r.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '?',
  };
});
console.log(`\nGL: ${gl.vendor} | ${gl.renderer}`);

// Time 10 frames with the full pipeline, then again with shadows off, to see
// how much of the frame is the shadow pass.
const timeFrames = async (mutate) => page.evaluate(async (mut) => {
  const g = window.__GAME__;
  eval(mut);
  const t = performance.now();
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => requestAnimationFrame(r));
  }
  return (performance.now() - t) / 10;
}, mutate);

console.log(`\nframe (full):        ${Math.round(await timeFrames('0'))}ms`);
console.log(`frame (no shadows):  ${Math.round(await timeFrames('g.ctx.renderer.shadowMap.autoUpdate=false;g.ctx.renderer.shadowMap.enabled=false'))}ms`);
console.log(`frame (no post):     ${Math.round(await timeFrames('g.sys.renderer.mainEffectPass.enabled=false'))}ms`);

const info = await page.evaluate(() => {
  const i = window.__GAME__.ctx.renderer.info;
  return { calls: i.render.calls, tris: i.render.triangles, tex: i.memory.textures, geo: i.memory.geometries };
});
console.log(`\ndraw calls: ${info.calls}  triangles: ${info.tris}  textures: ${info.tex}  geometries: ${info.geo}`);

await browser.close();
server.kill();
process.exit(0);
