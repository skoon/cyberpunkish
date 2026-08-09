/**
 * Unit tests for the fixed-step frame clock.
 *
 *   node --test tests/time.test.mjs
 *
 * The step cap is the reason this file exists. Below ~30fps the accumulator
 * asks for more steps than the cap every frame, so the cap alone decides how
 * much simulation a slow frame adds — and raising it reintroduces the feedback
 * loop where a slow frame makes the next one slower.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { Time, FIXED_STEP, MAX_STEPS } from '../src/engine/Time.js';

/** A clock with a known origin, so every advance() is an exact delta. */
function clockAt(ms = 0) {
  const t = new Time();
  t.now = ms / 1000;
  return t;
}

const ms60 = 1000 / 60;

/* ------------------------------------------------------------- step count */

test('a healthy frame runs exactly one step', () => {
  const t = clockAt(0);
  assert.equal(t.advance(ms60), 1);
});

test('a fast frame runs no steps until a full step has accumulated', () => {
  const t = clockAt(0);
  assert.equal(t.advance(8), 0, 'half a step is not a step');
  assert.equal(t.advance(17), 1, 'the remainder carries into the next frame');
});

test('a slow frame is capped rather than running every step it is owed', () => {
  // 83ms is ~12fps, which is owed 5 steps. Uncapped, physics/crowd/traffic
  // would each run five times in one frame.
  const t = clockAt(0);
  assert.equal(t.advance(83.3), MAX_STEPS);
});

test('the cap is 2', () => {
  assert.equal(MAX_STEPS, 2);
});

test('an enormous stall cannot run more than the cap', () => {
  const t = clockAt(0);
  assert.equal(t.advance(60000), MAX_STEPS, 'a minute-long tab-out is still capped');
});

/* ------------------------------------------------------------------ debt */

test('unpayable debt is discarded instead of banked', () => {
  // Otherwise the frame after a stall would burst through its cap repeatedly,
  // which is the spiral the cap exists to prevent.
  const t = clockAt(0);
  t.advance(1000);
  // 20ms rather than exactly one step: a delta of precisely FIXED_STEP lands
  // either side of the boundary depending on float rounding, which says nothing
  // about debt. What matters is that the frame after a stall is ordinary.
  assert.equal(t.advance(1020), 1, 'the next frame is ordinary, not a catch-up burst');
  assert.ok(t.alpha < 1, 'and it is not still carrying a backlog');
});

test('leftover under one step is carried, not dropped', () => {
  const t = clockAt(0);
  t.advance(25);                       // one step runs, ~8.3ms left over
  assert.ok(t.alpha > 0 && t.alpha < 1, `alpha ${t.alpha} should be a partial step`);
});

/* ---------------------------------------------------------------- deltas */

test('a long stall is clamped so the world does not teleport', () => {
  const t = clockAt(0);
  t.advance(5000);
  assert.equal(t.unscaledDelta, 0.25);
});

test('time never runs backwards', () => {
  const t = clockAt(1000);
  assert.equal(t.advance(500), 0, 'a backwards clock yields no steps');
  assert.equal(t.unscaledDelta, 0);
});

test('scale affects delta but never the unscaled reading', () => {
  const t = clockAt(0);
  t.scale = 0.5;
  t.advance(ms60);
  assert.ok(Math.abs(t.unscaledDelta - FIXED_STEP) < 1e-6, 'unscaled is real time');
  assert.ok(Math.abs(t.delta - FIXED_STEP / 2) < 1e-6, 'delta is scaled');
});

test('elapsed accumulates scaled time and frame counts every advance', () => {
  const t = clockAt(0);
  t.advance(ms60);
  t.advance(ms60 * 2);
  assert.equal(t.frame, 2);
  assert.ok(Math.abs(t.elapsed - FIXED_STEP * 2) < 1e-6);
});

test('alpha stays within a single step', () => {
  const t = clockAt(0);
  for (let i = 1; i <= 30; i++) {
    t.advance(i * 7.3);
    assert.ok(t.alpha >= 0 && t.alpha < 1, `alpha ${t.alpha} out of range at frame ${i}`);
  }
});
