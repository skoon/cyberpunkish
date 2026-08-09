# Implementation plan — frustum culling for instanced world detail

**Goal:** cut submitted geometry far enough to reach the 30fps floor on
integrated hardware. Scene submission is **88% of the frame** (50.8ms of 57.6ms);
everything else is rounding error by comparison.

**Status:** awaiting review. No edits made.

---

## 1. Why this, and why now

Measured 2026-08-08, `low`, 1152×546, weather off, via SHADOWS VS POST:

| component | cost |
|---|---|
| FULL | 57.6ms |
| shadows | ~0.0ms |
| post chain, entire | 6.8ms |
| **scene submission** | **50.8ms** |

Plus 21.4ms of CPU (of which `render` — draw-call submission — is 12.3ms).
Frame is 83.4ms, 12fps. Target is 33.3ms.

Dropping output resolution from 1600×900 to 1152×546 changed GPU time by
nothing measurable. The cost is **vertex throughput and draw-call submission**,
both resolution-independent. 2.48M triangles across 298 draw calls.

### The specific defect

`InstanceCuller` culls by **distance only**. From the original plan, which I
wrote and which was wrong for this hardware:

> **Distance-only, not frustum.** Frustum culling would cut more, but it repacks
> on every look — turning in place would rebuild every buffer.

That traded a repack later measured at **0.42ms** against ~50ms of vertex work.
At any given moment the camera can see roughly a 72° horizontal cone, so
somewhere near three quarters of what we submit is behind or beside the player
and cannot be seen at all.

## 2. Design

Extend `InstanceCuller` rather than replacing it — the distance test stays as
the cheap first rejection, and the frustum test runs only on what survives it.

```js
export class InstanceCuller {
  add(mesh, centres, { radius, cullRadius })   // cullRadius: per-instance bound
  update(camera, cameraMatrix)                 // now needs orientation too
}
```

**Per-instance bounding radius.** Frustum-testing a point pops geometry at the
screen edge — an AC unit whose centre is just outside the frustum is still half
visible. Each registered set passes a `cullRadius` (its base geometry's bounding
sphere), and the plane test becomes `distance > -cullRadius`.

**Slack.** Planes are pushed out by `FRUSTUM_SLACK` so instances enter the set
before they are visible, which is what makes a repack-on-threshold safe rather
than popping.

**Repack triggers.** Currently translation past `REPACK_EPS` (4m). Add rotation
past `REPACK_ANGLE`. Both thresholds must stay comfortably inside the slack:
rotating θ moves the frustum edge laterally by `d·sin θ` at distance `d`, so at
the far radius of 170m a 4° threshold sweeps 11.9m. Starting values:

| constant | value | reasoning |
|---|---|---|
| `REPACK_EPS` | 4m | unchanged |
| `REPACK_ANGLE` | 4° | 11.9m of sweep at the far radius |
| `FRUSTUM_SLACK` | 16m | comfortably over that sweep |

**Cost.** Six plane tests instead of one distance test, on ~15K instances, only
on frames that repack. Expect ~1ms against the 0.42ms distance-only figure.
Budget it explicitly and measure it — if repacks turn out to be frequent enough
that 1ms every frame is cheaper than the branching, simplify to that.

## 3. Steps

1. **`src/world/InstanceCull.js`** — accept `cullRadius` per set; build frustum
   planes from the camera's `projectionMatrix · matrixWorldInverse`; test
   surviving instances against the six planes with slack; add the rotation
   trigger. Keep distance-first ordering.
2. **`tests/instancecull.test.mjs`** — extend. The module is deliberately
   three.js-free, so the frustum arrives as six plane vectors and stays testable
   in plain Node. New cases: behind-camera rejected, in-cone kept, an instance
   straddling a plane kept via `cullRadius`, slack keeps a just-outside instance,
   rotation past threshold repacks, rotation under it does not, and the
   stale-slot repack case already covered still holds with frustum on.
3. **`Facades.js` / `Props.js`** — pass each set's geometry bounding radius.
4. **Tighten the distance radii** once frustum culling is in and measured —
   likely `CULL_NEAR` 90 → 60. Measure before and after; do not tune blind.

## 4. Expected result, honestly

Of the 2.48M triangles submitted, only the instanced sets are cullable:

| group | triangles | cullable |
|---|---|---|
| FacadeDetail | ~1.22M | yes |
| Props | ~0.77M | yes |
| City massing | ~0.31M | **no** — one merged mesh |
| Crowd | ~0.13M | no — has its own population logic |

Frustum culling at ~30% survival on the ~2.0M cullable portion gives ~0.6M,
for a scene total near **1.1M — a 2.2× reduction, not the 4× needed.**

Projected: GPU scene 50.8 → ~23ms, post 6.8ms, CPU ~18ms (draw-call submission
falls with instance count). Frame ≈ **48ms, about 21fps.**

**This plan does not reach 30fps on its own, and I would rather say so now than
report it as a shortfall later.** It roughly doubles the frame rate; closing the
rest needs the City massing chunked into per-block meshes so it can be culled
too, which is a larger change to `City.js` and belongs in its own plan.

## 5. Verification

- All four suites green: `rpg` 93, `instancecull` 23 + new, `qualitygovernor`
  24, `time` 12.
- `node tools/shoot.mjs --out shots/frustum` — no console errors, and compare
  all six angles against `shots/rain45/` for anything popping at the screen edge.
- **The `roof` and `lookup` angles are the ones that will expose a bad slack
  value**, as they were for the distance radii.
- In-game: CPU BY SYSTEM and SHADOWS VS POST at `low`, back-to-back after a
  reload, quoting the conditions prefix. Report the measured number.
- Explicitly check the repack cost has not become a per-frame tax: `crowd` and
  `facades` in the CPU probe.

## 6. Risks

- **Edge popping** is the whole risk. Mitigated by `cullRadius` + slack, and it
  is a tuning problem, not a design one.
- **Repack thrash while mouse-looking.** The angle threshold bounds it; if it
  still bites, add a minimum interval between repacks.
- **Fast rotation outrunning the slack** — a flick turn can exceed 4° in one
  frame. The threshold triggers a repack that same frame, so the exposure is one
  frame of missing edge detail at worst.
