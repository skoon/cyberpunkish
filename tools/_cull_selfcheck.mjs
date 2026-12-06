/**
 * One-off correctness check for the frustum culler.
 *
 * Screenshots cannot settle over-culling: the crowd, traffic and neon all
 * animate between passes, so a pixel diff is dominated by things the culler
 * never touched. This checks it geometrically instead.
 *
 * At each of shoot.mjs's six poses it builds, independently of InstanceCull.js,
 * the set of instances that MUST be submitted — inside the distance radius and
 * inside the true frustum, no slack, no bounding radius — and asserts that set
 * is a subset of what the culler actually submitted. Any miss is an instance
 * that was visible on screen and got dropped.
 *
 *   node tools/_cull_selfcheck.mjs
 */
import { chromium } from 'playwright';
import process from 'node:process';
import { startVite, waitForServer } from './_devserver.mjs';

const PORT = 5205;

const SHOTS = [
  { name: 'street', pos: [0, 1.7, 30], look: [0, 12, -60] },
  { name: 'lookup', pos: [8, 1.7, 8], look: [40, 90, -40] },
  { name: 'plaza', pos: [0, 1.7, 0], look: [60, 8, 60] },
  { name: 'alley', pos: [-52, 1.7, -8], look: [-52, 4, -80] },
  { name: 'roof', pos: [0, 78, 40], look: [0, 30, -80] },
  { name: 'ground', pos: [0, 0.45, 18], look: [0, 0.3, -40] },
];

const log = (m) => process.stdout.write(`${m}\n`);

async function main() {
  log('starting vite...');
  const { stop: stopServer, url } = startVite(PORT);

  let browser;
  try {
    await waitForServer(url);
    browser = await chromium.launch({
      args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
        '--enable-zero-copy', '--disable-frame-rate-limit'],
    });
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    await page.goto(`${url}?adaptive=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 300000 });
    log('booted.\n');

    log('pose     | required | submitted | missing | over-submitted (slack + bound)');
    log('---------|----------|-----------|---------|------------------------------');

    let failures = 0;
    for (const shot of SHOTS) {
      const r = await page.evaluate(async ({ pos, look }) => {
        const ctx = window.__GAME__.ctx;
        if (ctx.player) ctx.player.enabled = false;
        if (ctx.sys.player) ctx.sys.player.enabled = false;

        const cullers = ['facades', 'props'].map((id) => ctx.sys[id]?._culler).filter(Boolean);
        ctx.camera.position.set(...pos);
        ctx.camera.rotation.set(0, 0, 0);
        ctx.camera.lookAt(...look);
        ctx.camera.updateMatrixWorld(true);
        for (const c of cullers) c._primed = false;
        await new Promise((resolve) => {
          let n = 0;
          const tick = () => {
            ctx.camera.position.set(...pos);
            ctx.camera.lookAt(...look);
            if (++n >= 6) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });

        // Independent Gribb-Hartmann, straight off the camera three.js is using.
        const cam = ctx.camera;
        cam.updateMatrixWorld();
        const vp = cam.projectionMatrix.clone().multiply(cam.matrixWorldInverse);
        const m = vp.elements;
        const raw = [
          [m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]],
          [m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]],
          [m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]],
          [m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]],
          [m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]],
          [m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]],
        ];
        const planes = raw.map(([a, b, c, d]) => {
          const l = Math.hypot(a, b, c);
          return [a / l, b / l, c / l, d / l];
        });
        const inside = (x, y, z) => planes.every((p) => p[0] * x + p[1] * y + p[2] * z + p[3] >= 0);

        const key = (x, y, z) => `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
        let required = 0; let submitted = 0; let missing = 0;

        for (const culler of cullers) {
          for (const e of culler._entries) {
            // What the mesh is actually drawing, by world position.
            const arr = e.mesh.instanceMatrix.array;
            const live = new Set();
            for (let n = 0; n < e.mesh.count; n++) {
              const o = n * 16;
              live.add(key(arr[o + 12], arr[o + 13], arr[o + 14]));
            }
            submitted += e.mesh.count;

            const cx = cam.position.x; const cy = cam.position.y; const cz = cam.position.z;
            for (let i = 0; i < e.total; i++) {
              const x = e.centres[i * 3]; const y = e.centres[i * 3 + 1]; const z = e.centres[i * 3 + 2];
              const dx = x - cx; const dy = y - cy; const dz = z - cz;
              if (dx * dx + dy * dy + dz * dz > e.radiusSq) continue;   // distance would drop it anyway
              if (!inside(x, y, z)) continue;                            // truly off screen
              required++;
              if (!live.has(key(x, y, z))) missing++;
            }
          }
        }
        return { required, submitted, missing };
      }, shot);

      if (r.missing) failures++;
      const over = r.submitted - r.required;
      log(`${shot.name.padEnd(8)} | ${String(r.required).padStart(8)} | ${String(r.submitted).padStart(9)} | `
        + `${String(r.missing).padStart(7)} | ${String(over).padStart(6)} (+${((over / r.required) * 100).toFixed(0)}%)`);
    }

    log(failures
      ? `\nFAIL: ${failures} pose(s) dropped an instance that was on screen.`
      : '\nPASS: every on-screen instance was submitted at every pose.');
    process.exitCode = failures ? 1 : 0;
  } finally {
    await browser?.close();
    stopServer();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
