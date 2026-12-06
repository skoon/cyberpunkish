# Hand-off — 2026-08-08

Performance session. The game went from **7fps to 20fps**, the real bottleneck
was found and is **not** where we spent most of the day, and the next piece of
work is planned but not started.

Nothing is committed. Everything below is in the working tree on `main`.

---

## 1. Start here tomorrow

1. `npm install` — see §6, the Windows rolldown binding keeps vanishing.
2. Read `implementation_plan_frustum_cull.md`. It is written, reviewed by
   nobody, and needs your approval before any edits.
3. Read the two new sections in `ARCHITECTURE.md`: **"Where the frame actually
   goes"** and **"Measuring performance"**. They contain the traps that cost
   this session a lot of wrong turns.

## 2. The one thing to know

**This project is geometry-bound, not fill-bound.**

Measured at `low`, 1152×546, weather off:

| component | cost | share |
|---|---|---|
| scene submission | 50.8ms | 88% |
| post chain, entire | 6.8ms | 12% |
| shadows | ~0.0ms | 0% |
| CPU, all systems | 21.4ms | — |

2.48M triangles across 298 draw calls. Halving the output resolution changed
GPU time by nothing measurable. Post effects are cheap; **do not optimise there.**
Triangle count is the budget that matters.

## 3. What changed

### New files

| file | what |
|---|---|
| `src/world/InstanceCull.js` | Distance culler for baked `InstancedMesh`es. Repacks the live instance buffer and sets `mesh.count`. Pure, no three.js. |
| `src/engine/QualityGovernor.js` | Adaptive-quality policy. Pure, downgrade-only, sticky. |
| `src/engine/PerfGuard.js` | System (order 99) wiring the governor to the renderer; owns the `nightsector:graphics` settings. Exports `loadGraphicsSettings()`. |
| `tests/instancecull.test.mjs` | 23 tests |
| `tests/qualitygovernor.test.mjs` | 24 tests |
| `tests/time.test.mjs` | 12 tests |
| `tools/_settings_probe.mjs` | One-off Playwright probe for the settings panel. Hides the canvas before screenshotting — a full-scene screenshot exceeds Playwright's 30s default here. |

### Behaviour changes

- **Instance culling** in `Facades.js` and `Props.js` — 5.78M → 2.5M triangles.
- **Shadow map** `VSMShadowMap` → `PCFShadowMap` (VSM submits every
  *receiveShadow* mesh, not just casters).
- **Rain** `0.85 → 0.45`, and `weather.rain` split from a new
  `weather.wetness`. Rain is precipitation; wetness drives SSR. Turning the
  downpour down no longer dries the streets.
- **Weather off by default** — `ctx.state.weather.enabled = false`. Master
  switch for rain, splashes, mist, haze, shafts, lens beading. Panel toggle.
- **Fixed-step cap** `5 → 2` (`MAX_STEPS` in `Time.js`). At 12fps every frame
  hit the old cap, so physics/crowd/traffic each ran five times per frame.
  Physics went 6.1 → 2.2ms.
- **Adaptive quality** — `PerfGuard` steps the preset down below 30fps.
  Downgrade-only and sticky; a manual choice becomes the new ceiling.
- **Graphics settings panel** — pause menu → SETTINGS. Preset, adaptive toggle,
  weather toggle, fps readout, three probes. Persists to `localStorage`.

### Preset bugs fixed (this was the recurring theme)

Five `QUALITY` fields were declared but never actually applied, which is why
Low-vs-Ultra only ever moved the frame rate by 2fps:

| field | was | now |
|---|---|---|
| `chroma` | effect created unconditionally; `low` paid 32ms | honoured in init + `setQuality` |
| `ssao` | `setQuality` only zeroed opacity; shader still ran, 18ms | added/removed from the chain |
| `pixelRatio` | `setQuality` never resized the composer | composer resized |
| preset at boot | applied at order 99, after `Crowd` (60) had built 320 peds | `main.js` sets it before `engine.init()` |
| `shadowMap` | **still unapplied** — `Sky.js` hardcodes 2048² | not fixed; shadows measure ~0ms so it is correctness, not perf |

## 4. Where the numbers stand

| | session start | now |
|---|---|---|
| frame | 150.0ms (7fps) | ~50ms (20fps) |
| GPU | 108.0ms | ~30ms |
| CPU | 42.0ms | ~21ms |
| triangles | 5.78M | 2.48M |

Target is 33.3ms. The planned frustum culling gets to roughly **48ms / 21fps**
— it is not enough on its own, and the plan says so. Reaching 30fps also needs
the City massing chunked so it can be culled, which is a separate plan.

## 5. Verification

```bash
node --test tests/rpg.test.mjs              # 93
node --test tests/instancecull.test.mjs     # 23
node --test tests/qualitygovernor.test.mjs  # 24
node --test tests/time.test.mjs             # 12
```

152 tests, all green. `node --test tests/` does **not** work — pass each path.

```bash
node tools/shoot.mjs --out shots/<name>     # six angles, fails on console errors
node tools/shoot-weapon.mjs                 # viewmodel poses
node tools/_settings_probe.mjs              # settings panel + probes
```

In-game measurement is the pause menu → SETTINGS → three probes. Every reading
now carries its conditions, e.g. `[low // 1152x546 @0.60 // weather off]`.
**Always quote that prefix** — a lot of this session was wasted comparing
readings taken under different presets without knowing it.

## 6. Known problems

- ~~**The `@rolldown/binding-win32-x64-msvc` package keeps disappearing.**~~
  **Cause found 2026-08-09: npm was being run from WSL.** That binding is an
  optional dependency gated on platform. npm under WSL resolves optional deps
  for `linux-x64`, so it *removes* the win32 binding and installs
  `@rolldown/binding-linux-x64-gnu`; the next Windows-side dev server then dies
  with `Cannot find module './rolldown-binding.win32-x64-msvc.node'`. A Windows
  `npm install` swaps it back — which is why the fix always "worked" and the
  problem always returned. **Run npm and the harness from Windows only.**
  Editing and git from WSL are fine. (Building on `/mnt/d` from WSL is also very
  slow, and the harness needs Windows for `npx`/d3d11 ANGLE anyway.)

- **Leaked dev servers, fixed 2026-08-09.** Every harness tool spawned vite via
  `npx.cmd` with `shell: true`, so `server.kill()` killed the cmd.exe wrapper and
  left vite running — they accumulated across sessions. An orphaned vite holds
  rolldown's binding as a mapped DLL, which Windows will not let npm unlink; from
  WSL that surfaces as `EIO: i/o error, unlink ...`, which reads like disk
  corruption rather than a lock. All nine tools now go through
  `tools/_devserver.mjs`, which spawns node directly (no shell, so `kill()`
  lands) and registers exit/SIGINT/SIGTERM hooks so a tool killed from outside
  still takes its server with it. If you ever see the EIO again, look for stray
  `node.exe` processes running `vite.js` before anything else.
- **The hardware throttles.** Frame rate fell ~40% over 24 seconds of sustained
  load with every counter flat. Take readings back-to-back after a reload.
- **Rapier deprecation warning** on boot. Not our bug — `rapier3d-compat`'s own
  `init()` calls its internal initialiser positionally. Fixed upstream in
  0.20.0; we are on 0.19.3 and the upgrade restructures the package, so it was
  left alone.
- **`X4122` shader warnings** on boot. three.js's `packing` chunk;
  `UnpackDownscale = 255/256`. Harmless, not ours, pre-existing.
- **`shots/base`, `shots/city`, `shots/baseline` are stale** — not
  pixel-comparable since the shadow change. Current reference is `shots/rain45/`.

## 7. Method notes — worth reading before measuring anything

Four traps burned real time today. All still live:

- **Never time frames with `requestAnimationFrame` deltas.** Quantised to the
  display refresh; everything lands on multiples of 16.67ms. Produced a
  confident and entirely false "post is 80% of the frame" that shaped most of
  the day.
- **`gl.finish()` is not a GPU sync in Chrome.** Under-reported a 108ms frame as
  7ms. `Renderer.measureFrameMs` now uses a 1-pixel `readPixels`, which does
  block. Verified: the same call reports 198ms on the SwiftShader box.
- **The console echoes `setTimeout` handles.** A timer id was misread as an fps
  value, and an entire investigation into the HUD followed from it. The HUD
  costs nothing.
- **Wrong hypotheses this session, for calibration:** authored models instead of
  procedural, the NormalPass, the HUD DOM, `.optic`, and full-resolution SSR.
  Every one was reasoned and wrong; measurement settled each. The advice already
  in `ARCHITECTURE.md` — "judge cost by draw calls and triangles" — was right
  from the start.
