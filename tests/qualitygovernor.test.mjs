/**
 * Unit tests for the adaptive-quality policy.
 *
 *   node --test tests/qualitygovernor.test.mjs
 *
 * QualityGovernor is pure — frame deltas in, quality keys out — so the whole
 * policy is exercised here without a GPU. This matters more than usual: the
 * capture harness runs on SwiftShader, so a real 30fps threshold cannot be
 * measured anywhere in CI. This file is the only gate on the logic.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  QualityGovernor, QUALITY_ORDER, TARGET_FPS,
} from '../src/engine/QualityGovernor.js';

/* ------------------------------------------------------------------ utils */

/** Run `seconds` of steady `fps`, returning every downgrade it decided. */
function feed(gov, fps, seconds) {
  const dt = 1 / fps;
  const out = [];
  for (let i = 0; i < Math.ceil(seconds / dt); i++) {
    const d = gov.sample(dt);
    if (d) out.push(d);
  }
  return out;
}

const WARMUP = 5;

/* ------------------------------------------------------------ construction */

test('defaults to the top tier and the documented target', () => {
  const g = new QualityGovernor();
  assert.equal(g.quality, 'ultra');
  assert.equal(g.target, TARGET_FPS);
  assert.equal(TARGET_FPS, 30);
  assert.deepEqual(QUALITY_ORDER, ['low', 'medium', 'high', 'ultra']);
});

test('adopts a starting quality', () => {
  assert.equal(new QualityGovernor({ quality: 'medium' }).quality, 'medium');
});

test('rejects nonsense configuration rather than limping on', () => {
  assert.throws(() => new QualityGovernor({ target: 0 }), /bad target/);
  assert.throws(() => new QualityGovernor({ target: -30 }), /bad target/);
  assert.throws(() => new QualityGovernor({ order: [] }), /empty quality order/);
  assert.throws(() => new QualityGovernor({ window: 0 }), /bad window/);
  assert.throws(() => new QualityGovernor({ quality: 'cinematic' }), /unknown quality/);
});

/* ----------------------------------------------------------------- warmup */

test('ignores the opening seconds however bad they are', () => {
  // Boot compiles shaders and uploads textures; every machine misses target
  // here, and downgrading on it would slam each launch to the floor.
  const g = new QualityGovernor();
  assert.deepEqual(feed(g, 4, WARMUP - 1), []);
  assert.equal(g.quality, 'ultra');
  assert.equal(g.settling, true);
});

test('acts once warmup has passed', () => {
  const g = new QualityGovernor();
  assert.equal(g.settling, true, 'starts warming up');
  const drops = feed(g, 25, WARMUP + 2);
  assert.ok(drops.length >= 1, 'a sustained 25fps must downgrade');
  assert.notEqual(g.quality, 'ultra');
});

/* ------------------------------------------------------------- the policy */

test('sustained frames under target step the tier down', () => {
  const g = new QualityGovernor();
  const drops = feed(g, 25, WARMUP + 2);
  assert.equal(drops[0], 'high', 'ultra drops one tier at 25fps');
  assert.equal(g.quality, 'high');
});

test('a catastrophic frame rate skips a tier', () => {
  // The measured field case: single digits against a 30fps target. Stepping
  // singly would burn several seconds of unplayable game per tier.
  const g = new QualityGovernor();
  const drops = feed(g, 10, WARMUP + 2);
  assert.equal(drops[0], 'medium', 'ultra skips past high at 10fps');
});

test('frames comfortably over target never downgrade', () => {
  const g = new QualityGovernor();
  assert.deepEqual(feed(g, 60, 60), []);
  assert.equal(g.quality, 'ultra');
});

test('frames exactly at target do not downgrade', () => {
  const g = new QualityGovernor();
  assert.deepEqual(feed(g, TARGET_FPS, 30), []);
});

test('a lone hitch does not count as a trend', () => {
  // Time clamps a tab-out to 0.25s, which reads as 4fps. The median must
  // shrug it off where a mean would not.
  const g = new QualityGovernor();
  feed(g, 60, WARMUP + 1);
  const drops = [];
  for (let i = 0; i < 600; i++) {
    const d = g.sample(i % 200 === 0 ? 0.25 : 1 / 60);
    if (d) drops.push(d);
  }
  assert.deepEqual(drops, [], 'periodic spikes among good frames are not a downgrade');
});

/* --------------------------------------------------------------- cooldown */

test('does not cascade while the switch is still settling', () => {
  // setQuality rebuilds the effect chain and reallocates render targets, which
  // costs slow frames by itself. Reacting to those would empty the ladder.
  const g = new QualityGovernor({ severeRatio: 0 });   // force single steps
  const first = feed(g, 25, WARMUP + 1);
  assert.equal(first.length, 1);
  assert.deepEqual(feed(g, 25, 2), [], 'cooldown suppresses the next decision');
});

test('resumes downgrading once the cooldown expires', () => {
  const g = new QualityGovernor({ severeRatio: 0 });
  feed(g, 25, WARMUP + 1);
  assert.equal(g.quality, 'high');
  const later = feed(g, 25, 6);
  assert.ok(later.includes('medium'), 'still slow after cooldown, so it steps again');
});

/* ------------------------------------------------------------------ floor */

test('low is the floor and it stops there', () => {
  const g = new QualityGovernor({ quality: 'low' });
  assert.deepEqual(feed(g, 3, 60), [], 'nothing left to give up');
  assert.equal(g.quality, 'low');
  assert.equal(g.atFloor, true);
});

test('walks all the way down and then stays put', () => {
  const g = new QualityGovernor();
  feed(g, 8, 60);
  assert.equal(g.quality, 'low');
  assert.equal(g.atFloor, true);
});

test('never returns a higher tier — the policy is sticky', () => {
  const g = new QualityGovernor();
  feed(g, 10, 30);                       // driven to the floor
  assert.equal(g.quality, 'low');
  assert.deepEqual(feed(g, 144, 60), [], 'headroom does not climb back on its own');
  assert.equal(g.quality, 'low');
});

/* ---------------------------------------------------------- disarmed mode */

test('disabled still measures but never acts', () => {
  // Adaptive quality off. The readout has to stay live, and `quality` must not
  // drift — if it stepped down internally it would no longer match the preset
  // the renderer is actually using, and re-enabling would act on a lie.
  const g = new QualityGovernor({ enabled: false });
  assert.deepEqual(feed(g, 10, 30), [], 'no downgrades while disarmed');
  assert.equal(g.quality, 'ultra', 'quality did not drift');
  assert.ok(g.fps > 0, 'but the frame rate is still being measured');
  assert.ok(Math.abs(g.fps - 10) < 1, `expected ~10fps, got ${g.fps}`);
});

test('re-arming acts on the current state, not a drifted one', () => {
  const g = new QualityGovernor({ enabled: false });
  feed(g, 10, 30);
  assert.equal(g.quality, 'ultra');

  g.enabled = true;
  const drops = feed(g, 10, 5);
  assert.equal(drops[0], 'medium', 'steps down from where it really was');
});

/* -------------------------------------------------------- reset + suspend */

test('reset adopts the player choice and re-arms', () => {
  const g = new QualityGovernor();
  feed(g, 10, 30);
  assert.equal(g.quality, 'low');

  g.reset('high');                       // player raised it by hand
  assert.equal(g.quality, 'high');
  assert.equal(g.settling, true, 'a manual choice is not second-guessed on stale history');
  assert.deepEqual(feed(g, 10, WARMUP - 1), [], 'and gets a full warmup to prove itself');
});

test('reset rejects an unknown tier', () => {
  assert.throws(() => new QualityGovernor().reset('potato'), /unknown quality/);
});

test('suspend discards the menu delta instead of reading it as a stall', () => {
  const g = new QualityGovernor();
  feed(g, 60, WARMUP + 1);
  g.suspend();
  assert.equal(g.settling, true);
  assert.equal(g.fps, 0);
  // The single enormous delta that arrives on resume must not decide anything.
  assert.equal(g.sample(4.0), null);
  assert.equal(g.quality, 'ultra');
});

/* -------------------------------------------------------------- readout */

test('reports the median frame rate for the readout', () => {
  const g = new QualityGovernor();
  feed(g, 60, WARMUP + 2);
  assert.ok(Math.abs(g.fps - 60) < 1, `expected ~60fps, got ${g.fps}`);
});

test('fps is zero until there is a full window to judge', () => {
  const g = new QualityGovernor();
  assert.equal(g.fps, 0);
  feed(g, 60, 1);
  assert.equal(g.fps, 0);
});

/* ------------------------------------------------------------ bad clocks */

test('ignores non-positive deltas', () => {
  const g = new QualityGovernor();
  assert.equal(g.sample(0), null);
  assert.equal(g.sample(-1), null);
  assert.equal(g.sample(NaN), null);
  assert.equal(g.settling, true, 'a dead clock does not burn the warmup');
});

test('the sample window does not grow without bound', () => {
  const g = new QualityGovernor({ window: 2 });
  feed(g, 60, 30);
  // 2s at 60fps is ~120 frames; allow slack, but nowhere near the 1800 fed.
  assert.ok(g._deltas.length < 200, `window held ${g._deltas.length} samples`);
});
