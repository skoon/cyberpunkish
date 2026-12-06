# Implementation plan — frustum culling for instanced world detail

**Goal:** cut submitted geometry far enough to reach the 30fps floor on
integrated hardware. Scene submission is **88% of the frame** (50.8ms of 57.6ms);
everything else is rounding error by comparison.

**Status:** reviewed 2026-08-09, four items resolved (§2.1–§2.4). Implementing.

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
  update(camera, viewProj)                     // viewProj: flat 16-float array
}
```

**Per-instance bounding radius.** Frustum-testing a point pops geometry at the
screen edge — an AC unit whose centre is just outside the frustum is still half
visible. Each registered set passes a `cullRadius` (its base geometry's bounding
sphere), and the plane test becomes `distance >= -cullRadius`.

**Slack.** Planes are pushed out by `FRUSTUM_SLACK` so instances enter the set
before they are visible, which is what makes a repack-on-threshold safe rather
than popping.

### 2.1 Interface: matrix in, planes derived internally

The original draft said two different things — step 1 had the culler building
planes from `projectionMatrix · matrixWorldInverse`, step 2 had six plane
vectors arriving ready-made. Resolved in favour of the matrix: `update` takes a
flat 16-float column-major array and runs Gribb–Hartmann internally, normalising
each plane so that plane distances come out in metres and slack can be expressed
in metres too.

This keeps the module three.js-free — a `Float32Array` of 16 numbers is not a
three.js type — while keeping the plane math in one place instead of duplicated
across `Facades.js` and `Props.js`. Tests construct the matrix arithmetically.

Call sites must refresh the camera first, because `lateUpdate` runs before
`renderer.render()` and three.js only updates `matrixWorldInverse` inside it:

```js
cam.updateMatrixWorld();                                     // refreshes the inverse too
_viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
this._culler.update(cam.position, _viewProj.elements);
```

### 2.2 Repack triggers: translation, plus sweep in metres

The draft's `REPACK_ANGLE` covered yaw only. Two other things move the frustum
planes and neither is a rotation of the look vector:

- **Camera roll.** `Player.js` rolls the camera on strafe and head-bob — up to
  0.028 + 0.006 rad, about 2°. Bounded, but a 3.2° swing between repacks sweeps
  9.5m at the far radius.
- **The sprint FOV punch.** 72° → 79° widens the frustum outright. At 170m the
  top and bottom planes move 16.6m. Nothing about the look direction changed,
  so a forward-vector test cannot see it at all.

Both are subsumed by measuring the **plane normals** rather than the look
vector: FOV change tilts the side-plane normals, roll rotates them about
forward, yaw and pitch swing them. Store the six normalised normals at each
repack; the trigger is the largest angle any of them has turned since.

Expressing the threshold as an angle then means re-deriving `d·sin θ` by hand
every time the constants are touched, which is exactly the arithmetic the draft
got wrong. So the threshold is the **sweep itself, in metres** — the same unit
as the slack it has to stay inside, which makes the margin check subtraction
instead of trigonometry:

```
sweep = maxCullRadius · sin(largest normal turn)
repack when |Δposition| > REPACK_EPS  or  sweep > REPACK_SWEEP
```

`maxCullRadius` is the largest radius registered via `add`, tracked by the
culler. Planes of a perspective frustum all pass through the eye, so `d·sin θ`
is the exact worst-case lateral movement for a point at distance `d`; the far
plane does not pass through the eye, but the camera's far is 2000m against a
170m cull radius, so it never rejects anything the distance test kept.

| constant | value | reasoning |
|---|---|---|
| `REPACK_EPS` | 4m | unchanged |
| `REPACK_SWEEP` | 12m | 4° at the 170m far radius — the draft's intent, in metres |
| `FRUSTUM_SLACK` | 24m | > 4 + 12 with 1.5× margin |

The draft's 16m of slack had **14cm** of margin, not "comfortably over": the two
triggers fire independently and accumulate, so the worst case is
`REPACK_EPS + sweep` = 4 + 11.86 = 15.86m against 16m of slack. A strafing turn
hits that combination routinely. 24m restores a real margin, and because both
thresholds and the slack are now in the same unit, the invariant
`FRUSTUM_SLACK > REPACK_EPS + REPACK_SWEEP` is checkable at a glance — and is
asserted in the tests.

### 2.3 Shadows: culled by the camera, not by the light

`mesh.count` is what three.js submits to **every** pass, so frustum culling by
the camera also stops off-screen instances casting shadows into view. Distance
culling never had this problem; a 72° cone does.

Not mitigated in code. The moon is deliberately weak and cold, shadows measure
~0.0ms, and only the `farCast` sets in `Facades.js` cast at all. Building a
light-space extension of the frustum to fix it would cost more than shadows cost
in the first place. It is verified visually instead (§5) and, if it does read on
screen, the cheap fix is to leave cast-shadow sets on distance-only culling.

### 2.4 Cost

Six plane tests instead of one distance test, on ~15K instances, only on frames
that repack. Expect ~1ms against the 0.42ms distance-only figure. Budget it
explicitly and measure it — if repacks turn out to be frequent enough that 1ms
every frame is cheaper than the branching, simplify to that.

## 3. Steps

1. **`src/world/InstanceCull.js`** — accept `cullRadius` per set; derive six
   normalised frustum planes from the view-projection matrix; test surviving
   instances against them with slack; add the sweep trigger. Keep distance-first
   ordering. `update(camera)` with no matrix stays distance-only, so the module
   degrades to its current behaviour rather than throwing.
2. **`tests/instancecull.test.mjs`** — extend. The module is three.js-free, so
   the tests build the view-projection matrix arithmetically (a helper composing
   a perspective projection with a yaw/pitch view). New cases: behind-camera
   rejected, in-cone kept, an instance straddling a plane kept via `cullRadius`,
   slack keeps a just-outside instance, rotation past the sweep threshold
   repacks, rotation under it does not, FOV widening triggers a repack, roll
   triggers a repack, the constants satisfy the slack invariant, and the
   stale-slot repack case already covered still holds with frustum on.
3. **`Facades.js` / `Props.js`** — pass each set's geometry bounding radius, and
   feed the view-projection matrix per §2.1.
4. **Tighten the distance radii** once frustum culling is in and measured —
   likely `CULL_NEAR` 90 → 60. Measure before and after; do not tune blind.

## 4a. Measured result (2026-08-09) — the projection below was wrong

Implemented and measured. **The cut is 20%, not the 2.2× projected in §4.** The
projection was built on a group table that turned out to be measuring the wrong
thing, and §4 is left below unedited so the error stays visible.

A/B in one session, same build, same poses, frustum test patched off at runtime
(`tools/_frustum_probe.mjs`) — `shots/rain45` was not usable as a baseline
because it predates weather going off by default:

| pose | distance only | + frustum | cut | instances kept |
|---|---|---|---|---|
| street | 2,482,874 | 1,989,398 | 20% | 46% |
| lookup | 2,483,664 | 1,905,924 | 23% | 39% |
| plaza | 2,483,336 | 1,969,228 | 21% | 48% |
| alley | 2,436,730 | 1,995,900 | 18% | 51% |
| roof | 2,187,622 | 1,820,662 | 17% | 38% |
| ground | 2,473,056 | 1,971,804 | 20% | 45% |
| **mean** | **2,424,547** | **1,942,153** | **20%** | — |

### Why the projection was wrong

The §4 table's "cullable" figures — FacadeDetail 1.22M, Props 0.77M — are the
**unculled instance capacity**, not what was being submitted. Distance culling
was already in place and had already banked most of that. The projection
therefore counted the same saving twice.

Scene census at the street pose (`tools/_geometry_census.mjs`, one pass, so it
totals below the multi-pass `renderer.info` figure):

| group | drawn | if unculled | cullable |
|---|---|---|---|
| City | 310,180 | 310,180 | no — merged massing |
| FacadeDetail | 153,332 | 1,218,980 | yes, **87% already cut** |
| Crowd | 132,859 | 132,859 | no — own population logic |
| Props | 123,120 | 773,020 | yes, **84% already cut** |
| Neon | 64,076 | 64,076 | no |
| Traffic | 43,750 | 43,750 | no |
| **total** | **842,996** | 2,558,544 | |

The instanced sets are being culled *hard* — 84–87% off capacity. What remains
is dominated by geometry this culler cannot reach: City massing (310K), Crowd
(133K), and merged non-instanced meshes, of which `prop:cables` alone is 82K —
the single heaviest mesh in the scene, and 67% of everything Props draws.

### Correctness

`tools/_cull_selfcheck.mjs` rebuilds, independently of `InstanceCull.js`, the
set of instances that must be submitted at each pose — inside the distance
radius and inside the true frustum, no slack, no bounding radius — and checks it
is a subset of what was actually submitted. **Zero missing at all six poses.**

It also shows what the slack costs: submitted instances exceed the strictly
visible set by 51% (`alley`) to 1197% (`lookup`, a steep look up a tower face
where only 198 instances are genuinely on screen and 2568 are submitted). That
over-submission is the price of a 24m slack that lets the repack be gated, and
it is the obvious next lever — see §7.

### CPU

`tools/_cull_cpucost.mjs`, CPU BY SYSTEM at `[low // 960x540 @0.60 // weather
off]`, both halves in one session:

- `props` 0.42 → 0.47ms, `facades` 0.01ms either way — but the pause menu holds
  the camera still, so the gate rejects every repack. This confirms the gate
  costs nothing when stationary; **it does not measure the repack itself, which
  remains unmeasured under motion.**
- `render` (draw-call submission) 26.79 → 24.53ms, consistent with fewer
  instances being submitted.
- Frame read 42.0ms (24fps) without, 29.2ms (34fps) with — quoted for the record
  only. The two passes run back to back on hardware that throttles, the
  frustum-off pass ran second, and its counterpart reported a negative OUTSIDE
  JS. Not a trustworthy figure.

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
- **Shadows (§2.3).** The six capture angles are camera-aligned, so by
  construction they cannot show a caster that went missing from behind the
  camera. Judge it on ground shadows in the `street` and `alley` angles against
  `shots/rain45/` — a shadow that was there and is now absent is the tell.
- The harness's triangle count is now camera-dependent, so it varies per angle
  and is no longer one stable number to compare across runs. Read it per angle.
- In-game: CPU BY SYSTEM and SHADOWS VS POST at `low`, back-to-back after a
  reload, quoting the conditions prefix. Report the measured number.
- Explicitly check the repack cost has not become a per-frame tax: `crowd` and
  `facades` in the CPU probe.

## 6. Risks

- **Edge popping** is the whole risk. Mitigated by `cullRadius` + slack, and it
  is a tuning problem, not a design one.
- **Repack thrash while mouse-looking.** The sweep threshold bounds it; if it
  still bites, add a minimum interval between repacks.
- **Fast rotation outrunning the slack** — a flick turn can exceed the sweep
  threshold in one frame. The threshold triggers a repack that same frame, so
  the exposure is one frame of missing edge detail at worst.
- **Missing shadow casters** — see §2.3. Accepted, with a known cheap fallback.
  Nothing showed up in the street/alley captures, but the moon is weak enough
  that ground shadows are barely readable there either, so treat this as
  unproven rather than cleared.

## 7. Where the remaining triangles are

Measured, not projected (§4a). In descending order of what is actually left:

1. **City massing, 310K and not cullable.** One merged mesh per block group
   (`Buildings0-3`, ~62K each). Chunking it per block so it can be frustum
   culled is the single biggest lever left, and is the separate `City.js` plan
   §4 already anticipated.
2. ~~**Drop the slack, repack every frame.**~~ **Measured 2026-08-09 and
   rejected** — see §7a. Keep the gate and the 24m slack.
3. **`prop:cables`, 82K in one merged mesh** — the heaviest single mesh in the
   scene, and 67% of what Props draws. Not instanced, so the culler cannot touch
   it. Cheapest large win after the City massing.
4. **Crowd, 133K** — has its own population logic; out of scope here.

## 7a. Repack-every-frame: measured and rejected

`tools/_cull_repackcost.mjs`, 150-frame scripted walk-and-turn, both cullers
timed directly, then GPU frame time at `[low]`.

| mode | culler CPU | repacks | per repack |
|---|---|---|---|
| A — gated, 24m slack (shipped) | 0.157ms/frame | 15% of frames | 0.48ms |
| B — every frame, 24m slack | 0.796ms/frame | 100% | 0.40ms |
| C — every frame, no slack | 0.707ms/frame | 100% | 0.35ms |

C submits **7% fewer triangles** than A (1,942,153 → 1,813,742 mean) and cuts
submitted instances hard — `lookup` goes 2568 → 673. So the over-submission the
self-check found is real and C does remove it.

It still is not worth it:

- **CPU cost is real and measured: +0.55ms/frame.**
- **GPU saving is not measurable.** Median paired delta over 48 A/C pairs:
  **−0.80ms, quartiles −3.3 .. +1.9ms.** The interval straddles zero.

Absolute frame readings were useless here — the documented ~40% thermal drift
put ±30ms of scatter on a ~100ms frame, an order of magnitude above the effect.
Paired differencing (A and C back to back inside one window, drift common-mode)
brought that to ±3ms, and at that resolution the effect is still not separable
from zero.

So the trade is 0.55ms of certain CPU for a GPU saving that cannot be
distinguished from nothing. **Keep the gate and the 24m slack.** The same
argument rejects merely lowering the slack: it would trade a real increase in
popping risk for a gain below the noise floor.

The lesson is the one already in `ARCHITECTURE.md` — 128K triangles out of 1.94M
is not where this frame is. Item 1 is, at 310K in one unculled mesh.
