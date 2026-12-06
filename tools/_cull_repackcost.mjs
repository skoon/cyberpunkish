/**
 * One-off measurement: what does a repack actually cost under motion, and what
 * would dropping the slack buy?
 *
 * The pause-menu CPU probe cannot answer this — it holds the camera still, so
 * the gate rejects every repack. This drives a scripted walk-and-turn and times
 * `InstanceCuller.update` directly, in three modes:
 *
 *   A  gated, 24m slack          — as shipped
 *   B  repack every frame, 24m   — isolates the repack cost
 *   C  repack every frame, no slack (bound = cullRadius only)
 *
 * Then samples triangles at shoot.mjs's six poses under A and C, because C is
 * only worth having if the tighter bound actually submits less.
 *
 *   node tools/_cull_repackcost.mjs
 */
import { chromium } from 'playwright';
import process from 'node:process';
import { startVite, waitForServer } from './_devserver.mjs';

const PORT = 5207;
const FRAMES = 150;
const log = (m) => process.stdout.write(`${m}\n`);

const SHOTS = [
  { name: 'street', pos: [0, 1.7, 30], look: [0, 12, -60] },
  { name: 'lookup', pos: [8, 1.7, 8], look: [40, 90, -40] },
  { name: 'plaza', pos: [0, 1.7, 0], look: [60, 8, 60] },
  { name: 'alley', pos: [-52, 1.7, -8], look: [-52, 4, -80] },
  { name: 'roof', pos: [0, 78, 40], look: [0, 30, -80] },
  { name: 'ground', pos: [0, 0.45, 18], look: [0, 0.3, -40] },
];

const { stop: stopServer, url } = startVite(PORT);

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

  // Instrument both cullers once; the harness stays in place for every mode.
  await page.evaluate(() => {
    const ctx = window.__GAME__.ctx;
    if (ctx.player) ctx.player.enabled = false;
    if (ctx.sys.player) ctx.sys.player.enabled = false;
    window.__CULL__ = { calls: 0, repacks: 0, ms: 0, repackMs: 0 };
    window.__CULLERS__ = ['facades', 'props'].map((id) => ctx.sys[id]?._culler).filter(Boolean);
    for (const c of window.__CULLERS__) {
      // Remember the untouched knobs so each mode starts from the same place.
      c.__eps = c._epsSq; c.__sweep = c._sweep; c.__slack = c._slack;
      for (const e of c._entries) e.__bound = e.bound;
      const orig = Object.getPrototypeOf(c).update;
      c.update = function patched(cam, vp) {
        const t0 = performance.now();
        const did = orig.call(this, cam, vp);
        const dt = performance.now() - t0;
        const s = window.__CULL__;
        s.calls++; s.ms += dt;
        if (did) { s.repacks++; s.repackMs += dt; }
        return did;
      };
    }
  });

  async function motionPass(label, mode) {
    const out = await page.evaluate(async ({ frames, mode }) => {
      const ctx = window.__GAME__.ctx;
      for (const c of window.__CULLERS__) {
        if (mode === 'A') { c._epsSq = c.__eps; c._sweep = c.__sweep; } else { c._epsSq = 0; c._sweep = 0; }
        for (const e of c._entries) {
          e.bound = mode === 'C' ? e.__bound - c.__slack : e.__bound;
        }
        c._primed = false;
      }
      window.__CULL__ = { calls: 0, repacks: 0, ms: 0, repackMs: 0 };

      // Walk forward down the canyon while turning — both triggers exercised.
      await new Promise((resolve) => {
        let n = 0;
        const tick = () => {
          const t = n / 60;
          ctx.camera.position.set(Math.sin(t * 0.7) * 14, 1.7, 34 - t * 6);
          ctx.camera.rotation.set(0, t * 0.7, 0);
          ctx.camera.updateMatrixWorld(true);
          if (++n >= frames) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      const s = window.__CULL__;
      const cullers = window.__CULLERS__.length;
      return {
        frames: s.calls / cullers,
        repackShare: s.repacks / s.calls,
        msPerFrame: s.ms / (s.calls / cullers),
        msPerRepack: s.repacks ? s.repackMs / s.repacks : 0,
        triangles: ctx.renderer.info.render.triangles,
      };
    }, { frames: FRAMES, mode });

    log(`${label}: ${out.msPerFrame.toFixed(3)}ms/frame across both cullers | `
      + `${(out.repackShare * 100).toFixed(0)}% of calls repacked | `
      + `${out.msPerRepack.toFixed(3)}ms per repack`);
    return out;
  }

  async function poseTriangles(mode) {
    const rows = [];
    for (const shot of SHOTS) {
      rows.push(await page.evaluate(async ({ pos, look, mode }) => {
        const ctx = window.__GAME__.ctx;
        for (const c of window.__CULLERS__) {
          if (mode === 'A') { c._epsSq = c.__eps; c._sweep = c.__sweep; } else { c._epsSq = 0; c._sweep = 0; }
          for (const e of c._entries) e.bound = mode === 'C' ? e.__bound - c.__slack : e.__bound;
          c._primed = false;
        }
        ctx.camera.position.set(...pos);
        ctx.camera.rotation.set(0, 0, 0);
        ctx.camera.lookAt(...look);
        ctx.camera.updateMatrixWorld(true);
        await new Promise((resolve) => {
          let n = 0;
          const tick = () => {
            ctx.camera.position.set(...pos);
            ctx.camera.lookAt(...look);
            if (++n >= 8) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        return {
          triangles: ctx.renderer.info.render.triangles,
          visible: window.__CULLERS__.reduce((s, c) => s + c.visible, 0),
        };
      }, { ...shot, mode }));
    }
    return rows;
  }

  log(`\nmotion: ${FRAMES}-frame walk-and-turn, both cullers timed\n`);
  const a = await motionPass('A gated, 24m slack        ', 'A');
  const b = await motionPass('B every frame, 24m slack  ', 'B');
  const c = await motionPass('C every frame, no slack   ', 'C');

  log('\ntriangles by pose');
  log('pose     |    A gated |  C tight+every |  cut | instances A -> C');
  log('---------|------------|----------------|------|------------------');
  const ta = await poseTriangles('A');
  const tc = await poseTriangles('C');
  for (let i = 0; i < SHOTS.length; i++) {
    const cut = ((1 - tc[i].triangles / ta[i].triangles) * 100).toFixed(0);
    log(`${SHOTS[i].name.padEnd(8)} | ${ta[i].triangles.toLocaleString().padStart(10)} | `
      + `${tc[i].triangles.toLocaleString().padStart(14)} | ${`${cut}%`.padStart(4)} | `
      + `${String(ta[i].visible).padStart(6)} -> ${String(tc[i].visible).padStart(6)}`);
  }
  const mean = (r) => Math.round(r.reduce((s, x) => s + x.triangles, 0) / r.length);
  log(`\nmean triangles: A ${mean(ta).toLocaleString()} -> C ${mean(tc).toLocaleString()}`
    + `  (${((1 - mean(tc) / mean(ta)) * 100).toFixed(0)}% further cut)`);
  log(`repack cost to buy it: ${(c.msPerFrame - a.msPerFrame).toFixed(3)}ms/frame CPU`);
  void b;

  // The deciding number: whether the triangles bought back more GPU than the
  // repack cost in CPU. measureFrameMs blocks on a 1-pixel readPixels, which is
  // the only thing on this stack that actually syncs (see ARCHITECTURE.md).
  //
  // The hardware throttles ~40% over seconds, which is an order of magnitude
  // above the effect being looked for. Absolute readings are therefore useless;
  // what survives is the PAIRED difference — A and C measured back to back
  // inside one window, so the drift is common-mode and subtracts out. Report
  // the median paired delta and the spread, so noise is visible as noise.
  await page.evaluate(async () => {
    const hud = window.__GAME__.sys.hud;
    hud.openPause();
    hud.onPauseAction('settings');
    document.querySelector('.pz-tier[data-tier="low"]').click();
    await new Promise((r) => setTimeout(r, 500));
  });

  log('\nGPU frame time, paired A/C differences at [low]');
  log('pose     | pairs | median delta (C - A) | quartiles');
  log('---------|-------|----------------------|----------------');
  const allDeltas = [];
  for (const shot of SHOTS) {
    const deltas = await page.evaluate(async ({ pos, look }) => {
      const ctx = window.__GAME__.ctx;
      const setMode = (mode) => {
        for (const c of window.__CULLERS__) {
          if (mode === 'A') { c._epsSq = c.__eps; c._sweep = c.__sweep; } else { c._epsSq = 0; c._sweep = 0; }
          for (const e of c._entries) e.bound = mode === 'C' ? e.__bound - c.__slack : e.__bound;
          c._primed = false;
        }
      };
      const settle = (n) => new Promise((resolve) => {
        let i = 0;
        const tick = () => {
          ctx.camera.position.set(...pos);
          ctx.camera.lookAt(...look);
          if (++i >= n) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      ctx.camera.position.set(...pos);
      ctx.camera.rotation.set(0, 0, 0);
      ctx.camera.lookAt(...look);
      ctx.camera.updateMatrixWorld(true);
      await settle(8);

      const out = [];
      for (let rep = 0; rep < 8; rep++) {
        setMode('A'); await settle(3);
        const a = ctx.sys.renderer.measureFrameMs(2);
        setMode('C'); await settle(3);
        const c = ctx.sys.renderer.measureFrameMs(2);
        out.push(c - a);
      }
      return out;
    }, shot);

    allDeltas.push(...deltas);
    const s = deltas.slice().sort((p, q) => p - q);
    const q = (f) => s[Math.min(s.length - 1, Math.floor(s.length * f))];
    log(`${shot.name.padEnd(8)} | ${String(deltas.length).padStart(5)} | `
      + `${`${q(0.5).toFixed(1)}ms`.padStart(20)} | ${q(0.25).toFixed(1)} .. ${q(0.75).toFixed(1)}`);
  }
  const s = allDeltas.sort((p, q) => p - q);
  const q = (f) => s[Math.floor(s.length * f)];
  log(`\nall ${s.length} pairs: median ${q(0.5).toFixed(2)}ms, quartiles `
    + `${q(0.25).toFixed(1)} .. ${q(0.75).toFixed(1)}ms  (negative = C is faster)`);
} catch (e) {
  console.error('FAILED:', e.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  stopServer();
}
