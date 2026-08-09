# Implementation plan — distance-culling instanced world detail

**Goal:** cut per-frame submitted triangles from **5,782,500** toward the 3M budget
in ARCHITECTURE.md, without losing SSR/SSAO.

**Status:** implemented and measured, 2026-08-08. Frame total is now
**2,514,968** triangles — under the 3M budget. See §4 for the measured
numbers against the estimate.

---

## 1. Why this works

Measured per-frame breakdown at 1600×900 after the shadow fix:

| contributor | triangles |
|---|---|
| main scene pass | 2,597,121 |
| NormalPass (feeds SSR + SSAO) | 2,571,429 |
| shadow pass (PCF) | ~613,900 |
| **total** | **5,782,500** |

The scene's *unique visible* geometry is **2,551,209**. NormalPass mirrors the
main pass almost exactly, so **every triangle removed from the scene is removed
roughly twice** from the frame total — and a third time if it also casts shadows.
Removing ~1.2M of scene geometry should remove ~2.4M from the frame.

### The specific defect

`Facades.InstSet.build` ([Facades.js:30-46](src/world/Facades.js#L30-L46)) and
`Props._buildInstances` ([Props.js:1480-1504](src/world/Props.js#L1480-L1504))
each bake **one city-wide `InstancedMesh` per detail type**. three.js frustum-culls
an `InstancedMesh` by its overall bounding sphere, never per instance. Because
those spheres span the whole city, **culling can never reject them**: all 2533 AC
units and all 3835 ledges are submitted every pass, every frame, including the
ones behind the camera and the ones 400m away in heavy fog.

Where the geometry sits (from the probe):

| group | triangles | worst offenders |
|---|---|---|
| FacadeDetail | 1,218,980 | FireEscapes ×771 (231K), ACUnits ×2533 (223K), Railings ×1089 (105K), Ledges ×3835 (92K), Vents ×938 (90K) |
| Props | 773,020 | bollard ×962 (69K), acunit ×928 (63K), debris ×740 (50K), bin ×429 (46K) |
| City | 310,180 | merged massing — **not** touched by this plan |
| Crowd | 132,859 | already has its own population logic — not touched |

## 2. Design

A shared helper, **`src/world/InstanceCull.js`** — a plain module, not a `System`,
so neither world system has to import the other (ARCHITECTURE hard rule 1).

```js
export class InstanceCuller {
  add(mesh, centres, { radius })   // centres: Float32Array xyz per instance
  update(cameraPosition)           // repack + set mesh.count
  dispose()
}
```

At registration it keeps the baked `instanceMatrix` (and `instanceColor`, which
Facades uses) as reference copies, plus a per-instance centre.

`update` walks each registered mesh, collects instances with
`distanceSq(centre, camera) <= radius²`, repacks those 16-float matrix blocks
(and 3-float colour blocks) to the front of the live buffer, and sets
`mesh.count = n`. `count` is exactly what three.js submits, so this cuts the main
pass, NormalPass and the shadow pass together.

**Cost control — this is the part that must not regress frame time.** A repack
touches ~16 floats per surviving instance, so a full rebuild of ~15K instances is
~240K float writes. It is only run when the camera has moved more than
`REPACK_EPS` (4m) since the last repack, which at walking speed is a handful of
times per second, not every frame.

**Distance-only, not frustum.** Frustum culling would cut more, but it repacks on
every look — turning in place would rebuild every buffer. Distance-only keeps
rebuilds tied to translation, and the scene's heavy fog already hides the far
field. Revisit only if distance alone falls short.

## 3. Steps

1. **`src/world/InstanceCull.js`** — new. `InstanceCuller` as above. Handles
   meshes with and without `instanceColor`; leaves a mesh untouched if its
   radius is `Infinity`.
2. **`src/world/Facades.js`** — `InstSet` records each instance's translation
   while pushing. After `build`, register with the culler. Add
   `lateUpdate(dt, ctx)` calling `culler.update(ctx.camera.position)`.
   Per-type radii, detail-dependent: small greebles (vents, AC units, ledges,
   railings, pipes) get the short radius; silhouette pieces (cornices, fire
   escapes, water tanks, roof bulkheads) get a longer one so roofline reads
   from the `roof` and `lookup` capture angles.
3. **`src/world/Props.js`** — same treatment in `_buildInstances`; street
   furniture is small and low, so it takes the short radius throughout.
   `_buildDecalMeshes` gets it too (decals are flat and invisible at range).
   Steam puffs and the spawned-prop pool (`frustumCulled = false`, dynamic) are
   **excluded** — they are already special-cased.
4. **Tune radii against the capture harness**, not by eye — `street`, `alley`
   and `ground` are eye-level and forgiving; `roof` and `lookup` are the ones
   that will expose an over-aggressive radius.
5. **Dispose**: culler drops its reference buffers in each system's `dispose()`.

### Proposed starting radii

| tier | radius | applies to |
|---|---|---|
| near | 90m | props, decals, vents, AC units, ledges, railings, pipes |
| far | 170m | cornices, fire escapes, awnings, water tanks, roof bulkheads |
| never | ∞ | merged City massing, cables, crowd, traffic |

City extent is ~434m across (7×62m cells), so 90m covers roughly a block and a
half in every direction.

## 4. Result — measured

The estimate assumed ~55-65% of facade+prop instances would fall outside their
radius. The real figure is better: from a street-level camera **13% of the
15,225 registered instances survive**, because instance population is densest
exactly where the radius bites.

| | before | after |
|---|---|---|
| frame total (`tools/shoot.mjs`, `ground` camera) | 5,782,500 | **2,514,968** |
| draw calls | — | 314 |
| frame total (`tools/diag.mjs` camera) | — | 2,144,572 |

That is a 56% cut and lands under the 3M budget with room to spare, so none of
the fallbacks in the original draft were needed — the near radius was not
tightened to make the number look compliant.

Repack cost, benchmarked on the real code path at the real instance counts
(15,225 instances, camera forced to repack every call): **0.42ms**, or 2.5% of
a 60fps frame, and only on the frames where the camera has actually moved
`REPACK_EPS`. The "repack cost spikes" risk in §6 is measured, not assumed.

**Not verified:** end-to-end frame time. The only GPU available to the harness
is SwiftShader, where `diag.mjs` reports "no shadows" as 4× *slower* than the
full pipeline — the timings are noise and say nothing about real frame cost.

## 5. Verification

- `node --test tests/rpg.test.mjs` — **93/93 green**, unchanged.
- `node --test tests/instancecull.test.mjs` — **23/23 green**. New suite
  covering the radius test, the 16-float matrix and 3-float colour repack, the
  `REPACK_EPS` gate, opt-out via an infinite radius, and the stale-slot case
  where a second repack must not inherit the first one's packing.
- `node tools/shoot.mjs --out shots/cull` — six angles captured, perf line read.
- `node tools/shoot-weapon.mjs` — viewmodel unchanged (5 meshes, 3,496 tris).
- `roof` and `lookup` compared against `shots/pcf/`: skyline, roof plant and
  facade detail all still read, no pop-in boundary. Note these were never
  pixel-comparable — rain, crowd walk cycles and HUD toast timing differ per
  run — so the comparison is compositional, not per-pixel.

## 6. Risks

- **Pop-in at the radius boundary.** Mitigated by fog and generous radii; there
  is no fade, so a too-short radius will be visible as detail appearing.
- **Repack cost spikes** if `REPACK_EPS` is too small. Tunable; measured, not assumed.
- **Screenshot churn**: every world shot changes in the far field, so
  `shots/base`, `shots/city` and `shots/baseline` stop being pixel-comparable.
  They already are not, since the shadow change.

## 7. Blocker — resolved

`npm run dev` could not start: `node_modules/@rolldown/` held only
`binding-linux-x64-gnu`, so Vite 8 aborted on boot.

Root cause was a mistyped `npm install`: `package.json` had picked up a
dependency on **`nstall@0.2.0`** (an abandoned 2015 package that builds a local
Node), and the interrupted install left the Windows binding half-written as
`@rolldown/.binding-win32-x64-msvc-cIiirgWG`. `nstall` declares no install
hooks, so nothing of it ever executed.

`npm uninstall nstall` removed it and completed the install; `package.json` and
`package-lock.json` are back to their committed state, and Vite 8.2.1 boots
clean. The empty `.binding-win32-x64-msvc-cIiirgWG` temp dir is still there —
harmless, but left in place rather than deleted unasked.
