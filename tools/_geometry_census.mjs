/**
 * Geometry census — where the triangles actually are, per preset.
 *
 * The frustum-culling plan projected savings from a group table that was never
 * measured, and was wrong by 2x. This walks the live scene instead and reports
 * what holds the geometry, how much of it is reachable by culling, and what the
 * frame submits at each of shoot.mjs's six poses.
 *
 * Pins the preset properly: `loadGraphicsSettings()` reads localStorage *before*
 * systems init, and `Crowd` sizes its whole population from it, so switching
 * quality at runtime would not resize the crowd. This writes localStorage and
 * reloads instead, giving a genuine per-preset boot.
 *
 *   node tools/_geometry_census.mjs                  # low + medium
 *   node tools/_geometry_census.mjs --presets low    # just one
 *
 * Scene totals are ONE pass; `renderer.info` sums every pass in the frame
 * (main + shadow, plus NormalPass when SSAO/SSR are on), so the reported
 * triangle figure is the larger of the two. Both are shown on purpose.
 */
import { chromium } from 'playwright';
import process from 'node:process';
import { startVite, waitForServer } from './_devserver.mjs';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const PORT = Number(arg('port', 5204));
const PRESETS = arg('presets', 'low,medium').split(',').filter(Boolean);

const SHOTS = [
  { name: 'street', pos: [0, 1.7, 30], look: [0, 12, -60] },
  { name: 'lookup', pos: [8, 1.7, 8], look: [40, 90, -40] },
  { name: 'plaza', pos: [0, 1.7, 0], look: [60, 8, 60] },
  { name: 'alley', pos: [-52, 1.7, -8], look: [-52, 4, -80] },
  { name: 'roof', pos: [0, 78, 40], look: [0, 30, -80] },
  { name: 'ground', pos: [0, 0.45, 18], look: [0, 0.3, -40] },
];

const log = (m) => process.stdout.write(`${m}\n`);
const n = (v) => Math.round(v).toLocaleString();
const pad = (s, w) => String(s).padStart(w);

/** Park the camera and let temporal state settle, then read the frame counters. */
const POSE_FN = async ({ pos, look }) => {
  const ctx = window.__GAME__.ctx;
  if (ctx.player) ctx.player.enabled = false;
  if (ctx.sys.player) ctx.sys.player.enabled = false;
  for (const id of ['facades', 'props']) {
    const c = ctx.sys[id]?._culler;
    if (c) c._primed = false;
  }
  ctx.camera.position.set(...pos);
  ctx.camera.rotation.set(0, 0, 0);
  ctx.camera.lookAt(...look);
  ctx.camera.updateMatrixWorld(true);
  await new Promise((resolve) => {
    let i = 0;
    const tick = () => {
      ctx.camera.position.set(...pos);
      ctx.camera.lookAt(...look);
      if (++i >= 8) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const triOf = (geo) => {
    const a = geo.index ? geo.index.count : geo.attributes.position?.count ?? 0;
    return a / 3;
  };
  const rootOf = (o) => {
    let x = o;
    while (x.parent && x.parent !== ctx.scene) x = x.parent;
    return x.name || x.type;
  };

  const rows = [];
  ctx.scene.traverse((o) => {
    if (!o.geometry || !o.visible) return;
    const per = triOf(o.geometry);
    const count = o.isInstancedMesh ? o.count : 1;
    const capacity = o.isInstancedMesh ? (o.instanceMatrix.count ?? count) : 1;
    rows.push({
      name: o.name || o.type,
      group: rootOf(o),
      instanced: !!o.isInstancedMesh,
      count,
      tris: per * count,
      maxTris: per * capacity,
    });
  });

  const info = ctx.renderer.info;
  return {
    rows,
    frameTris: info.render.triangles,
    drawCalls: info.render.calls,
    quality: ctx.state.quality,
    normalPass: !!ctx.sys.renderer.normalPass?.enabled,
    crowd: ctx.sys.crowd?.peds?.length ?? 0,
  };
};

async function censusFor(page, url, preset) {
  // Must land before the app's own scripts run: `loadGraphicsSettings()` reads
  // localStorage during boot, and Crowd sizes its population from the result.
  // Setting it via evaluate() beforehand fails — on about:blank there is no
  // origin to read localStorage from. Init scripts run in the order added, so
  // the newest preset wins on later iterations.
  await page.addInitScript((q) => {
    try {
      localStorage.setItem('nightsector:graphics', JSON.stringify({ quality: q, adaptive: false }));
    } catch { /* privacy mode; the ?adaptive=0 pin still applies */ }
  }, preset);
  await page.goto(`${url}?adaptive=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 300000 });
  const err = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
  if (err) throw new Error(`boot failed at ${preset}:\n${err}`);

  const poses = [];
  for (const s of SHOTS) poses.push({ name: s.name, ...await page.evaluate(POSE_FN, s) });
  return poses;
}

let browser;
const { stop: stopServer, url } = startVite(PORT, {
  onStderr: (d) => process.stderr.write(`[vite] ${d}`),
});
try {
  await waitForServer(url);
  browser = await chromium.launch({
    args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
      '--enable-zero-copy', '--disable-frame-rate-limit'],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => log(`[pageerror] ${e.message}`));

  for (const preset of PRESETS) {
    log(`\nbooting at ${preset}...`);
    const poses = await censusFor(page, url, preset);
    const street = poses.find((p) => p.name === 'street') ?? poses[0];

    log(`\n=== ${street.quality.toUpperCase()} `
      + `// crowd ${street.crowd} // normalPass ${street.normalPass ? 'on' : 'off'} `
      + '===========================');

    const byGroup = new Map();
    for (const r of street.rows) {
      const g = byGroup.get(r.group) ?? { tris: 0, maxTris: 0, inst: 0 };
      g.tris += r.tris; g.maxTris += r.maxTris;
      if (r.instanced) g.inst += r.tris;
      byGroup.set(r.group, g);
    }
    log('\nscene triangles by group (street pose, ONE pass)');
    log('group                     |     drawn |  unculled | instanced');
    log('--------------------------|-----------|-----------|----------');
    let total = 0; let totalMax = 0;
    for (const [name, g] of [...byGroup].sort((a, b) => b[1].tris - a[1].tris)) {
      total += g.tris; totalMax += g.maxTris;
      log(`${name.slice(0, 25).padEnd(25)} | ${pad(n(g.tris), 9)} | ${pad(n(g.maxTris), 9)} | ${pad(n(g.inst), 9)}`);
    }
    log(`${'TOTAL'.padEnd(25)} | ${pad(n(total), 9)} | ${pad(n(totalMax), 9)} |`);

    log('\nheaviest meshes');
    for (const r of street.rows.sort((a, b) => b.tris - a.tris).slice(0, 12)) {
      log(`  ${pad(n(r.tris), 8)}  ${r.name.slice(0, 28).padEnd(28)} ${r.instanced ? `inst ${r.count}` : 'merged'}`);
    }

    log('\nper pose (renderer.info — sums every pass in the frame)');
    log('pose     | frame tris | draw calls | scene tris (1 pass)');
    log('---------|------------|------------|--------------------');
    for (const p of poses) {
      const scene = p.rows.reduce((s, r) => s + r.tris, 0);
      log(`${p.name.padEnd(8)} | ${pad(n(p.frameTris), 10)} | ${pad(p.drawCalls, 10)} | ${pad(n(scene), 19)}`);
    }
    const meanFrame = poses.reduce((s, p) => s + p.frameTris, 0) / poses.length;
    const meanCalls = poses.reduce((s, p) => s + p.drawCalls, 0) / poses.length;
    log(`\nmean: ${n(meanFrame)} frame triangles, ${Math.round(meanCalls)} draw calls`);
  }
} catch (e) {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  stopServer();
}
