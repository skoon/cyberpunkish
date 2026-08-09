# Implementation plan — 30 fps performance gate + graphics settings

**Goal:** hold a 30 fps floor at runtime by stepping quality down automatically,
and give the player a way to see and control it.

**Status:** implemented 2026-08-08. All five steps done; 24/24 governor tests,
138/138 across all suites, capture harness clean. The threshold itself remains
unverified — see §1.

**Field data (2026-08-08):** measured by hand on real hardware at the default
`high` preset — **single digits to low teens**. This is 3-10× off target and
changes what this work can be expected to achieve; see §8.

Decisions taken from your answers: **runtime adaptive quality** (not a harness
check), **downgrade-only and sticky** (never auto-climbs), and — you had no
preference — a **full graphics panel** in the pause menu. I picked the panel
because it is load-bearing given the other two: with a sticky policy, one bad
dip would otherwise strand a player on `low` for the rest of the session with
no way back up.

---

## 1. The constraint you need to know first

**A 30 fps threshold cannot be verified in this environment.** The harness GPU
is SwiftShader (software); a single frame costs ~1s. This is not a local
limitation I can work around — it is already the project's documented position,
in ARCHITECTURE.md §"Verifying your work":

> Headless FPS uses SwiftShader and is not representative of real GPU
> performance — judge cost by draw calls and triangles.

That is also why "harness/CI check" was the wrong shape for this gate, and why
the runtime option is the one that can actually do something useful.

What this means in practice:

- The **decision logic** is fully verifiable, and I will unit-test it hard, by
  keeping it pure — synthetic frame deltas in, quality steps out.
- The **threshold on real hardware** is yours to confirm. I will report that it
  is unverified rather than implying otherwise.

## 2. Why this isn't just "if (fps < 30) downgrade"

Four traps, each of which turns a naive version into a worse experience than no
gate at all:

1. **Boot is always slow.** Shader compilation, texture upload and the first
   shadow pass make the opening seconds miss 30 fps on *any* hardware. A naive
   gate slams every launch to `low` before the player sees a frame. → warmup
   period before sampling counts.
2. **The fix causes the symptom.** `setQuality` rebuilds the whole effect chain,
   reallocates render targets and recompiles shaders — it costs several slow
   frames by itself. Sampling through that cascades ultra → low in under a
   second. → cooldown after every switch.
3. **One hitch is not a trend.** `Time` clamps a frame at `MAX_FRAME_DELTA`
   (0.25s), so a single tab-out or a GC pause reads as 4 fps. A mean over a
   short window is badly skewed by one such sample. → judge on the **median**
   frame time over a rolling window, not the mean.
4. **Pausing looks like a stall.** Time spent in a menu produces one enormous
   delta on resume. → don't sample while `ctx.state.paused` / `inMenu`, and
   re-arm the warmup on resume.

Oscillation — the classic adaptive-quality failure where a machine sitting on
the threshold flickers between presets — is designed out rather than tuned
around, because you chose sticky downgrade-only.

## 3. Design

### `src/engine/QualityGovernor.js` — new, pure

No three.js, no DOM, no `ctx`. Same approach as `InstanceCull.js`: the logic
that decides is separate from the wiring that acts, so it is unit-testable in
plain Node.

```js
export const TARGET_FPS = 30;
export const QUALITY_ORDER = ['low', 'medium', 'high', 'ultra'];

export class QualityGovernor {
  constructor({ target, order, window, evalEvery, warmup, cooldown })
  reset(qualityKey)      // adopt a level and re-arm warmup
  sample(dt)             // → next quality key, or null
  suspend()              // pause/menu: stop counting, re-arm on resume
  get fps()              // median-derived, for the readout
}
```

`sample` accumulates raw frame deltas into a ring buffer, and every
`evalEvery` (0.5s) takes the median of the trailing `window` (2s). If that
median is slower than the target and the governor is neither warming up nor
cooling down, it returns the next lower key and re-arms the cooldown. At `low`
it returns `null` forever — the floor.

Proposed starting values: `window` 2s, `evalEvery` 0.5s, `warmup` 5s,
`cooldown` 3s.

### `src/engine/PerfGuard.js` — new, the System

`order = 99` (reads final state, per the ordering table). Feeds
`ctx.time.unscaledDelta` — **not** `delta`, which is multiplied by `time.scale`
and would misread every slow-motion effect as a performance problem — into the
governor, publishes `ctx.state.fps`, and on a decision calls
`ctx.sys.renderer.setQuality(key, ctx)` (hard rule 1: reached through
`ctx.sys`, never imported) and emits `perf:downgrade {from, to, fps}`.

Note it samples in `update`, not `fixedUpdate`. Hard rule 5 says framerate-
dependent logic in `update` is a bug — this is the one thing in the codebase
whose entire purpose is to be framerate-dependent, so the rule doesn't apply.
I'll say so in a comment so it doesn't read as an oversight.

One frame of lag is inherent and fine: `unscaledDelta` sampled during update N
describes frame N-1, which is what makes it include that frame's render cost.

### `src/ui/Menus.js` — graphics panel in `PauseMenu`

Quality selector (the four existing presets), an adaptive-quality toggle, and a
live fps readout. Choosing a preset manually calls `setQuality` and
`governor.reset(key)`, so the player's choice becomes the new ceiling rather
than being immediately overridden.

Persisted to `localStorage` under `nightsector:graphics`, matching the existing
`nightsector:save:<slot>` convention in `src/rpg/Systems.js`.

### `ARCHITECTURE.md`

Add the fps floor to the performance budget list (which currently covers draw
calls, shadow lights, triangles and textures but says nothing about frame
rate), and register `perf:downgrade` in the event catalogue, as §"Event
catalogue" requires.

## 4. Steps

1. `src/engine/QualityGovernor.js` + `tests/qualitygovernor.test.mjs`.
2. `src/engine/PerfGuard.js`, registered in the engine bootstrap.
3. `ctx.state.fps` published; `state.adaptiveQuality` defaulting on.
4. Pause-menu graphics panel + localStorage persistence.
5. ARCHITECTURE.md budget line + event catalogue entry.

## 5. Verification

- `node --test tests/qualitygovernor.test.mjs` — the real gate on this work:
  warmup suppresses early samples; a sustained slow median steps down exactly
  one level; cooldown prevents the cascade; a lone 0.25s spike does **not**
  trigger; `low` is a floor; `suspend()`/resume doesn't fire on the menu
  delta; manual `reset` re-arms.
- `node --test tests/rpg.test.mjs` and `tests/instancecull.test.mjs` — stay green.
- `node tools/shoot.mjs --out shots/perfgate` — must show **no console errors**
  (harness fails the build on them) and unchanged draw calls/triangles. This
  proves the gate doesn't fire spuriously during a normal boot; on SwiftShader
  every frame is far below 30 fps, so I will confirm the governor sat in warmup
  and did **not** drag quality to `low` during capture.
- **Not verifiable here:** that 30 fps is the right number, or that a real
  machine recovers by stepping down. Needs your GPU.

## 6. Risks

- **Threshold unvalidated.** Everything above rests on parameters I cannot
  measure. All five are constructor arguments so you can retune without
  touching logic.
- **A downgrade is visible.** Dropping a tier changes the image (SSR and SSAO
  go off at `low`). That is the intended trade, but it will be noticed.
- **Sticky means stuck.** By design, a transient stall costs quality for the
  session. The pause-menu panel is the mitigation; without it I would not
  recommend sticky.

## 8. What the field data changes

At 10 fps against a 30 fps target, two things follow.

**One-tier-at-a-time is too slow.** With a 3s cooldown, `high` → `low` takes
~9 seconds of unplayable game every launch. So the governor drops
**proportionally**: a median below half the target skips a tier rather than
stepping. A 10 fps machine reaches `low` in one decision, not three.

**Persistence stops it being a per-launch tax.** Because the chosen preset is
written to `localStorage`, the descent happens once; the next launch starts
where it settled. Worth noting the current default of `high` is optimistic for
the stated target hardware ("Vega 8 class" integrated, per the `QUALITY`
comment) — adaptive + persistence is what corrects that, rather than my
guessing a new default.

**The honest limit:** if `low` is also under 30, this work has not solved the
problem, and no amount of tuning here will. The next step is then to find where
the frame actually goes, which needs a profile from your GPU, not this
machine's. `low` already switches off SSR, SSAO, DOF and motion blur, so if it
is still slow the cost is in bloom, shadows, or the scene submission itself —
all three are separable and measurable. §9 covers how.

## 9. Getting the real bottleneck off your machine

`tools/diag.mjs` already A/Bs full vs no-shadows vs no-post, but only against
SwiftShader, where the answer is meaningless. The same three measurements taken
in your browser would settle it immediately. Cheapest version: the pause-menu
panel gets a diagnostic line that reports median frame time with shadows off
and with post off, so you can read the split directly and tell me the numbers.

## 7. Open question, not blocking

Should the floor apply to `low` → *below* `low` — i.e. is there appetite for a
`potato` preset (half-resolution `pixelRatio`, no bloom) for hardware that
misses 30 even at `low`? I have not planned one; `low` is the floor as written.
