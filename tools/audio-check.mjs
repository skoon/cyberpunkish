/**
 * Audio verification harness.
 *
 * A screenshot cannot tell you whether the game makes a sound, so this boots
 * the real page, checks it stays clean while the AudioContext is still locked,
 * unlocks it with a trusted key press, then offline-renders every sound
 * category through the shipping graph and reports peak / RMS / spectral centroid
 * per sound. It also fires the real gameplay events through the event bus and
 * asserts the live master analyser actually moves.
 *
 *   node tools/audio-check.mjs [--port 5220] [--gpu] [--verbose]
 *
 * Exit code 0 = every category verifiably produced non-silent, sensibly
 * shaped audio and the console stayed clean.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import process from 'node:process';

const portArg = process.argv.indexOf('--port');
const PORT = portArg >= 0 ? Number(process.argv[portArg + 1]) : 5220;
const GPU = process.argv.includes('--gpu');
const VERBOSE = process.argv.includes('--verbose');

/* ------------------------------------------------------------------ */
/* What we expect each category to sound like.                         */
/* minRms/minPeak are linear; centroid bounds are Hz. A sound that is   */
/* silent, DC, or in completely the wrong octave fails here.           */
/* ------------------------------------------------------------------ */
const CASES = [
  // --- footsteps & player foley ---
  { cat: 'footstep', name: 'foot.concrete', s: 1.2, minRms: 5e-4, centroid: [200, 9000], params: { wet: 0.8 } },
  { cat: 'footstep', name: 'foot.asphalt', s: 1.2, minRms: 5e-4, centroid: [150, 9000], params: { wet: 0.8 } },
  { cat: 'footstep', name: 'foot.metal', s: 1.4, minRms: 5e-4, centroid: [300, 12000] },
  { cat: 'footstep', name: 'foot.water', s: 1.4, minRms: 5e-4, centroid: [300, 12000] },
  { cat: 'footstep', name: 'foot.gravel', s: 1.2, minRms: 5e-4, centroid: [200, 12000] },
  { cat: 'player', name: 'player.jump', s: 1.2, minRms: 3e-4, centroid: [200, 9000] },
  { cat: 'player', name: 'player.land', s: 1.6, minRms: 5e-4, centroid: [80, 9000], params: { impact: 0.9 } },
  { cat: 'player', name: 'player.breath', s: 1.4, minRms: 3e-4, centroid: [150, 6000], params: { effort: 0.8 } },
  { cat: 'player', name: 'player.cloth', s: 1.0, minRms: 2e-4, centroid: [400, 12000] },

  // --- weapons ---
  { cat: 'weapon', name: 'weapon.pistol', s: 2.2, minRms: 2e-3, minPeak: 0.05, centroid: [100, 9000] },
  { cat: 'weapon', name: 'weapon.smg', s: 1.8, minRms: 2e-3, minPeak: 0.05, centroid: [100, 9000] },
  { cat: 'weapon', name: 'weapon.rifle', s: 2.6, minRms: 2e-3, minPeak: 0.05, centroid: [80, 9000] },
  { cat: 'weapon', name: 'weapon.shotgun', s: 2.8, minRms: 2e-3, minPeak: 0.05, centroid: [50, 8000] },
  { cat: 'weapon', name: 'weapon.sniper', s: 3.0, minRms: 2e-3, minPeak: 0.05, centroid: [60, 9000] },
  { cat: 'weapon', name: 'weapon.energy', s: 2.0, minRms: 1e-3, centroid: [100, 10000] },
  { cat: 'weapon', name: 'weapon.crack', s: 1.2, minRms: 3e-4, centroid: [800, 16000] },
  { cat: 'weapon', name: 'weapon.reload', s: 2.4, minRms: 2e-4, centroid: [300, 12000] },
  { cat: 'weapon', name: 'weapon.switch', s: 1.2, minRms: 2e-4, centroid: [300, 12000] },
  { cat: 'weapon', name: 'weapon.shell', s: 1.4, minRms: 1e-4, centroid: [800, 16000] },

  // --- impacts ---
  { cat: 'impact', name: 'impact.concrete', s: 1.6, minRms: 5e-4, centroid: [150, 12000] },
  { cat: 'impact', name: 'impact.metal', s: 2.0, minRms: 5e-4, centroid: [300, 14000] },
  { cat: 'impact', name: 'impact.glass', s: 2.0, minRms: 3e-4, centroid: [800, 16000] },
  { cat: 'impact', name: 'impact.flesh', s: 1.4, minRms: 5e-4, centroid: [60, 6000] },
  { cat: 'impact', name: 'impact.wood', s: 1.4, minRms: 3e-4, centroid: [150, 12000] },
  { cat: 'impact', name: 'impact.water', s: 1.6, minRms: 3e-4, centroid: [200, 14000] },
  { cat: 'impact', name: 'impact.dirt', s: 1.4, minRms: 3e-4, centroid: [80, 10000] },
  { cat: 'impact', name: 'impact.ricochet', s: 1.6, minRms: 2e-4, centroid: [300, 12000] },

  // --- UI ---
  { cat: 'ui', name: 'ui.hover', s: 1.0, minRms: 1e-4, centroid: [400, 16000] },
  { cat: 'ui', name: 'ui.select', s: 1.2, minRms: 2e-4, centroid: [200, 14000] },
  { cat: 'ui', name: 'ui.confirm', s: 1.4, minRms: 3e-4, centroid: [200, 12000] },
  { cat: 'ui', name: 'ui.back', s: 1.2, minRms: 3e-4, centroid: [200, 12000] },
  { cat: 'ui', name: 'ui.open', s: 1.6, minRms: 3e-4, centroid: [100, 12000] },
  { cat: 'ui', name: 'ui.close', s: 1.4, minRms: 3e-4, centroid: [100, 12000] },
  { cat: 'ui', name: 'ui.error', s: 1.4, minRms: 3e-4, centroid: [100, 10000] },
  { cat: 'ui', name: 'ui.alert', s: 1.6, minRms: 3e-4, centroid: [80, 10000] },
  { cat: 'ui', name: 'ui.notify', s: 1.6, minRms: 2e-4, centroid: [200, 14000] },
  { cat: 'ui', name: 'ui.levelup', s: 2.4, minRms: 3e-4, centroid: [150, 12000] },
  { cat: 'ui', name: 'ui.scan', s: 2.2, minRms: 3e-4, centroid: [300, 14000] },
  { cat: 'ui', name: 'ui.quickhack', s: 2.4, minRms: 3e-4, centroid: [200, 14000] },

  // --- ambient one-shots ---
  { cat: 'ambient', name: 'amb.siren', s: 8, minRms: 1e-4, centroid: [100, 6000], opts: { position: { x: 60, y: 12, z: -40 } } },
  { cat: 'ambient', name: 'amb.rumbleimpact', s: 4, minRms: 1e-4, centroid: [20, 3000], opts: { position: { x: 50, y: 6, z: -50 } } },
  { cat: 'ambient', name: 'amb.drip', s: 1.0, minRms: 5e-5, centroid: [400, 16000], opts: { position: { x: 2, y: 2, z: -2 } } },
  { cat: 'ambient', name: 'amb.voice', s: 2.0, minRms: 1e-4, centroid: [150, 6000], opts: { position: { x: 6, y: 1, z: -6 } } },
  { cat: 'ambient', name: 'amb.neonbuzz', s: 1.6, minRms: 5e-5, centroid: [400, 16000], opts: { position: { x: 4, y: 4, z: -3 } } },
  { cat: 'ambient', name: 'amb.carpass', s: 4.5, minRms: 1e-4, centroid: [80, 8000], opts: { position: { x: 14, y: 0.5, z: -8 } } },

  // --- music voices ---
  { cat: 'music', name: 'mus.kick', s: 1.2, minRms: 3e-4, centroid: [20, 2000] },
  { cat: 'music', name: 'mus.snare', s: 1.0, minRms: 3e-4, centroid: [300, 12000] },
  { cat: 'music', name: 'mus.clap', s: 1.0, minRms: 2e-4, centroid: [300, 12000] },
  { cat: 'music', name: 'mus.hat', s: 0.6, minRms: 1e-4, centroid: [3000, 20000] },
  { cat: 'music', name: 'mus.bass', s: 1.2, minRms: 3e-4, centroid: [20, 2000], params: { freq: 55, dur: 0.5 } },
  { cat: 'music', name: 'mus.arp', s: 1.0, minRms: 2e-4, centroid: [200, 12000], params: { freq: 440, dur: 0.3 } },
  { cat: 'music', name: 'mus.stab', s: 1.6, minRms: 2e-4, centroid: [100, 8000], params: { dur: 0.8 } },
  { cat: 'music', name: 'mus.lead', s: 1.4, minRms: 2e-4, centroid: [150, 10000], params: { freq: 440, dur: 0.6 } },
];

const BEDS = [
  { cat: 'bed', name: 'ambience', kind: 'ambience', s: 6, minRms: 1e-3, centroid: [80, 8000] },
  { cat: 'bed', name: 'music (explore)', kind: 'music', s: 6, intensity: 0.15, minRms: 5e-4, centroid: [40, 6000] },
  { cat: 'bed', name: 'music (combat)', kind: 'music', s: 6, intensity: 0.95, minRms: 1e-3, centroid: [40, 9000] },
];

const LIVE_EVENTS = [
  ['player:footstep', { position: { x: 0, y: 0, z: 10 }, sprinting: true, crouching: false }],
  ['player:jump', {}],
  ['player:land', { impact: 0.9 }],
  ['weapon:fire', { weapon: 'pistol', ammo: 7 }],
  ['weapon:fire', { weapon: 'assault_rifle', ammo: 24, tracer: true }],
  ['weapon:reload', { weapon: 'pistol' }],
  ['weapon:switch', { weapon: 'shotgun' }],
  ['weapon:hit', { point: { x: 2, y: 1.5, z: 6 }, normal: { x: 0, y: 1, z: 0 }, material: 'metal' }],
  ['ui:open', {}],
  ['ui:quickhack', {}],
  ['rpg:combat', { active: true }],
];

/* ------------------------------------------------------------------ */

const server = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vite', '--port', String(PORT), '--host', '127.0.0.1', '--strictPort'],
  { stdio: 'pipe', shell: process.platform === 'win32' },
);
server.stderr.on('data', (d) => { if (VERBOSE) process.stderr.write(`[vite] ${d}`); });

const url = `http://127.0.0.1:${PORT}/`;
for (let i = 0; i < 240; i++) {
  try { if ((await fetch(url)).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 250));
}

const args = GPU
  ? ['--use-angle=d3d11', '--ignore-gpu-blocklist']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

const browser = await chromium.launch({ args, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

const consoleErrors = [];
const pageErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
  if (VERBOSE) console.log(`  [${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => pageErrors.push(e.message));

let failures = 0;
const fail = (msg) => { failures++; console.log(`  FAIL  ${msg}`); };

console.log(`\n=== NIGHT SECTOR audio check =========================================`);
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__READY__ === true || window.__BOOT_ERROR__, null, { timeout: 300000 });

const bootErr = await page.evaluate(() => window.__BOOT_ERROR__ ?? null);
if (bootErr) {
  console.log(`BOOT ERROR:\n${bootErr}`);
  await browser.close(); server.kill(); process.exit(1);
}

/* --- 1. locked state ------------------------------------------------ */
console.log('\n[1] locked (no user gesture yet)');
const locked = await page.evaluate(() => {
  const a = window.__GAME__.ctx.audio;
  // Everything must be callable and inert before a gesture.
  const r = {
    exists: !!a,
    hasContext: !!a?.ac,
    unlocked: !!a?.unlocked,
    playReturnedNull: a?.play('weapon.pistol') === null,
    bankSize: a?.list().length ?? 0,
    setBus: a?.setBusVolume('sfx', 0.9) === false,
    levels: a?.levels(),
    stats: a?.stats(),
  };
  return r;
});
console.log(`      ctx.audio present ......... ${locked.exists}`);
console.log(`      AudioContext created ...... ${locked.hasContext} (must be false)`);
console.log(`      play() no-ops ............. ${locked.playReturnedNull}`);
console.log(`      bank entries .............. ${locked.bankSize}`);
if (!locked.exists) fail('ctx.audio was never published');
if (locked.hasContext) fail('AudioContext created before a user gesture');
if (!locked.playReturnedNull) fail('play() did not no-op while locked');
if (locked.bankSize < 40) fail(`bank too small (${locked.bankSize})`);

// Let a few frames run locked to prove nothing throws in update/lateUpdate.
await page.waitForTimeout(600);
if (pageErrors.length) fail(`page errors while locked: ${pageErrors.join(' | ')}`);
if (consoleErrors.length) fail(`console errors while locked: ${consoleErrors.join(' | ')}`);
console.log(`      console clean ............. ${!pageErrors.length && !consoleErrors.length}`);

/* --- 2. unlock ------------------------------------------------------ */
console.log('\n[2] unlocking with a trusted key press');
await page.keyboard.press('KeyM');
await page.waitForTimeout(400);
const unlocked = await page.evaluate(() => window.__GAME__.ctx.audio.stats());
console.log(`      state ..................... ${unlocked.state}`);
console.log(`      sampleRate ................ ${unlocked.sampleRate}`);
console.log(`      reverb space .............. ${unlocked.space}`);
if (unlocked.state !== 'running') fail(`AudioContext did not reach "running" (${unlocked.state})`);

/* --- 3. reverb spaces ----------------------------------------------- */
console.log('\n[3] procedural impulse responses');
const spaces = await page.evaluate(async () => {
  const a = window.__GAME__.ctx.audio;
  const out = [];
  for (const s of a.spaces()) out.push(await a.measureSpace(s));
  return out;
});
console.log('      space     RT60     len     width   centroid');
for (const s of spaces) {
  console.log(`      ${s.name.padEnd(9)} ${s.rt60.toFixed(2)}s   ${s.lengthS.toFixed(2)}s  ${s.width.toFixed(3)}   ${Math.round(s.centroid)} Hz`);
}
const byName = Object.fromEntries(spaces.map((s) => [s.name, s]));
if (!(byName.plaza.rt60 > byName.street.rt60 * 1.2)) fail('plaza is not audibly longer than street');
if (!(byName.street.rt60 > byName.indoor.rt60 * 1.5)) fail('street is not audibly longer than indoor');
if (!(byName.alley.width < byName.plaza.width * 0.85)) fail('alley is not narrower than plaza');
if (!(byName.alley.centroid < byName.plaza.centroid)) fail('alley is not darker than plaza');

/* --- 4. offline render of every sound -------------------------------- */
console.log('\n[4] offline render — every bank entry');
const results = await page.evaluate(async (cases) => {
  const a = window.__GAME__.ctx.audio;
  const out = [];
  for (const c of cases) {
    try {
      const r = await a.measure(c.name, {
        seconds: c.s, ...(c.opts ?? {}), params: c.params ?? {},
      });
      out.push({ ...c, ok: true, r });
    } catch (err) {
      out.push({ ...c, ok: false, err: String(err?.message ?? err) });
    }
  }
  return out;
}, CASES);

const beds = await page.evaluate(async (cases) => {
  const a = window.__GAME__.ctx.audio;
  const out = [];
  for (const c of cases) {
    try {
      const r = await a.measureCategory(c.kind, { seconds: c.s, intensity: c.intensity ?? 0.9 });
      out.push({ ...c, ok: true, r });
    } catch (err) {
      out.push({ ...c, ok: false, err: String(err?.message ?? err) });
    }
  }
  return out;
}, BEDS);

const all = [...results, ...beds];
const pad = (s, n) => String(s).padEnd(n);
const num = (v, n, d = 3) => String(v.toFixed(d)).padStart(n);

let lastCat = null;
console.log('');
console.log(`      ${pad('sound', 22)} ${'peak'.padStart(7)} ${'peak dB'.padStart(8)} ${'rms dB'.padStart(8)} ${'centroid'.padStart(9)}  ${pad('bands  sub/low/mid/high/air', 30)} ${'width'.padStart(6)}  res`);
console.log(`      ${'-'.repeat(104)}`);
for (const c of all) {
  if (c.cat !== lastCat) { lastCat = c.cat; console.log(`      -- ${c.cat} --`); }
  if (!c.ok) { fail(`${c.name}: ${c.err}`); console.log(`      ${pad(c.name, 22)}  RENDER ERROR`); continue; }
  const r = c.r;
  const b = r.bands;
  const bandStr = `${b.sub.toFixed(2)}/${b.low.toFixed(2)}/${b.mid.toFixed(2)}/${b.high.toFixed(2)}/${b.air.toFixed(2)}`;
  const problems = [];
  if (!(r.rms > (c.minRms ?? 1e-4))) problems.push(`rms ${r.rms.toExponential(1)} < ${(c.minRms ?? 1e-4).toExponential(1)}`);
  if (c.minPeak && !(r.peak > c.minPeak)) problems.push(`peak ${r.peak.toFixed(3)} < ${c.minPeak}`);
  if (!(r.peak <= 1.001)) problems.push(`clipping (peak ${r.peak.toFixed(3)})`);
  if (c.centroid && (r.centroid < c.centroid[0] || r.centroid > c.centroid[1])) {
    problems.push(`centroid ${Math.round(r.centroid)} outside [${c.centroid}]`);
  }
  if (!Number.isFinite(r.rms) || Number.isNaN(r.rms)) problems.push('NaN in output');
  const verdict = problems.length ? 'FAIL' : 'pass';
  if (problems.length) failures++;
  console.log(
    `      ${pad(c.name, 22)} ${num(r.peak, 7)} ${num(r.peakDb, 8, 1)} ${num(r.rmsDb, 8, 1)} ${String(Math.round(r.centroid)).padStart(9)}  ${pad(bandStr, 30)} ${num(r.width, 6)}  ${verdict}${problems.length ? ' <- ' + problems.join('; ') : ''}`,
  );
}

/* --- 5. live event round-trip ---------------------------------------- */
console.log('\n[5] live event -> master analyser');
const live = await page.evaluate(async (events) => {
  const g = window.__GAME__;
  const a = g.ctx.audio;
  const peakOver = async (ms) => {
    let peak = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      const l = a.levels();
      if (l.peak > peak) peak = l.peak;
      await new Promise((r) => requestAnimationFrame(r));
    }
    return peak;
  };
  // Silence the beds so the measurement is about the event, not the city.
  a.setBusVolume('ambience', 0);
  a.setBusVolume('music', 0);
  await new Promise((r) => setTimeout(r, 250));
  const floor = await peakOver(250);
  const out = [];
  for (const [type, payload] of events) {
    g.events.emit(type, payload);
    out.push({ type, peak: await peakOver(420), voices: a.stats().voices });
  }
  a.setBusVolume('ambience', 0.85);
  a.setBusVolume('music', 0.55);
  const bedPeak = await (async () => { await new Promise((r) => setTimeout(r, 500)); return peakOver(1200); })();
  return { floor, out, bedPeak, stats: a.stats() };
}, LIVE_EVENTS);

console.log(`      noise floor (beds muted) .. ${live.floor.toFixed(5)}`);
console.log(`      ${pad('event', 22)} ${'peak'.padStart(8)}  voices  res`);
for (const e of live.out) {
  const ok = e.peak > Math.max(live.floor * 2, 0.002);
  if (!ok) failures++;
  console.log(`      ${pad(e.type, 22)} ${num(e.peak, 8, 4)}  ${String(e.voices).padStart(6)}  ${ok ? 'pass' : 'FAIL (no audible output)'}`);
}
const bedOk = live.bedPeak > 0.002;
if (!bedOk) failures++;
console.log(`      ${pad('ambience + music bed', 22)} ${num(live.bedPeak, 8, 4)}  ${String(live.stats.voices).padStart(6)}  ${bedOk ? 'pass' : 'FAIL (silent bed)'}`);

/* --- 6. mix behaviour ------------------------------------------------ */
console.log('\n[6] mixer + state response');
const mix = await page.evaluate(async () => {
  const g = window.__GAME__;
  const a = g.ctx.audio;
  const settle = (ms) => new Promise((r) => setTimeout(r, ms));
  const avg = async (ms) => {
    let sum = 0, n = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      sum += a.levels().rms; n++;
      await new Promise((r) => requestAnimationFrame(r));
    }
    return n ? sum / n : 0;
  };
  await settle(300);
  const normal = await avg(900);
  g.ctx.state.inMenu = true;
  await settle(500);
  const menu = await avg(900);
  g.ctx.state.inMenu = false;
  g.ctx.state.paused = true;
  await settle(600);
  const paused = await avg(900);
  g.ctx.state.paused = false;
  await settle(500);

  const spacesTried = [];
  for (const s of ['alley', 'plaza', 'indoor']) {
    a.setReverbSpace(s, 0.05);
    await settle(200);
    spacesTried.push({ want: s, got: a.stats().space });
  }
  a.setReverbSpace(null);

  a.setMusicIntensity(0.95);
  await settle(300);
  const hot = a.stats().intensity;
  a.setMusicIntensity(0.1);
  return { normal, menu, paused, spacesTried, hot, final: a.stats() };
});
console.log(`      rms normal ................ ${mix.normal.toFixed(5)}`);
console.log(`      rms in menu ............... ${mix.menu.toFixed(5)}  (${(mix.menu / (mix.normal || 1)).toFixed(2)}x)`);
console.log(`      rms paused ................ ${mix.paused.toFixed(5)}  (${(mix.paused / (mix.normal || 1)).toFixed(2)}x)`);
if (!(mix.menu < mix.normal * 0.92)) fail('menu did not duck the mix');
if (!(mix.paused < mix.normal * 0.7)) fail('pause did not duck the mix');
for (const s of mix.spacesTried) {
  const ok = s.want === s.got;
  if (!ok) fail(`setReverbSpace('${s.want}') left space at '${s.got}'`);
  console.log(`      setReverbSpace(${pad(`'${s.want}'`, 9)}) -> ${s.got} ${ok ? 'pass' : 'FAIL'}`);
}
console.log(`      voice pool after run ...... ${mix.final.voices} live / played ${mix.final.played}, stolen ${mix.final.stolen}, culled ${mix.final.culled}`);
if (mix.final.voices > 60) fail(`voice pool leaking (${mix.final.voices} live)`);

/* --- 7. console --------------------------------------------------- */
console.log('\n[7] console');
console.log(`      pageerrors ................ ${pageErrors.length}`);
console.log(`      console errors ............ ${consoleErrors.length}`);
for (const e of pageErrors) console.log(`        [pageerror] ${e}`);
for (const e of consoleErrors) console.log(`        [error] ${e}`);
if (pageErrors.length) failures += pageErrors.length;
if (consoleErrors.length) failures += consoleErrors.length;

console.log(`\n=== ${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} FAILURE(S)`} ===========================================\n`);

await browser.close();
server.kill();
process.exit(failures === 0 ? 0 : 1);
