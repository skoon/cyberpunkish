# NIGHT SECTOR — Architecture Contract

**Read this fully before writing code.** Every subsystem plugs into one engine.
If you break these rules, your module will not integrate.

## Stack

- **three** 0.185 (WebGL2), **postprocessing** 6.39, **@dimforge/rapier3d-compat** 0.19, **three-mesh-bvh**, **vite** 8.
- Vanilla ES modules, no TypeScript, no build step beyond Vite.
- **Zero binary assets.** Every texture, mesh, sound and animation is generated
  procedurally at runtime. No downloads, no CDN, no `/public` art. If you need a
  texture, generate it via `Assets.canvasTexture` / `Assets.dataTexture`.

## The System contract

Every subsystem is a class extending `System` from `src/engine/Engine.js`:

```js
import { System } from '../engine/Engine.js';

export class Traffic extends System {
  static id = 'traffic';   // REQUIRED, unique. Reachable as ctx.sys.traffic
  order = 50;              // lower = earlier. See ordering table below.

  async init(ctx) {}            // build everything here; may await
  fixedUpdate(dt, ctx) {}       // dt is ALWAYS 1/60. Physics + gameplay logic.
  update(dt, ctx) {}            // variable dt. Animation, VFX, input sampling.
  lateUpdate(dt, ctx) {}        // after all updates. Camera follow, UI sync.
  endFrame(dt, ctx) {}          // after render. Rarely needed.
  resize(w, h, ctx) {}
  dispose() {}                  // free geometry/materials/textures
}
```

Register it in `src/game/index.js` and bump `BOOT_STEPS`.

### Ordering (the `order` field)

| order | system | notes |
|---|---|---|
| 0   | `input`    | samples first |
| 5   | `renderer` | owns WebGLRenderer + composer |
| 6   | `assets`   | texture/material caches |
| 10  | `physics`  | steps the Rapier world |
| 20  | `sky`      | lighting rig, fog, time of day |
| 40  | `city`     | static world geometry |
| 30  | `player`   | character controller, owns the camera |
| 50–89 | gameplay | traffic, NPCs, combat, props, weather |
| 90–99 | UI/audio | reads final state |

## The `ctx` object

A single shared context is passed to every hook:

```
ctx.engine, ctx.scene, ctx.camera, ctx.renderer, ctx.composer,
ctx.events   — EventBus (on/once/off/emit)
ctx.time     — { delta, elapsed, frame, alpha, scale }
ctx.sys      — every system by id: ctx.sys.physics, ctx.sys.city, …
ctx.physics  — the Physics system (convenience alias)
ctx.city     — city metadata, published on 'city:ready'
ctx.player   — the Player system (convenience alias)
ctx.state    — gameplay blackboard: quality, paused, inMenu,
               timeOfDay (0-24), weather { rain, fog, wind }
```

## Hard rules

1. **Never import another gameplay system directly.** Reach it through
   `ctx.sys.<id>`, or better, communicate via `ctx.events`. Engine modules
   (`Engine`, `Physics`, `Assets` helpers) may be imported normally.
2. **Only `Player` writes `ctx.camera.position/rotation`.** Want camera motion?
   Emit `camera:shake {amount}` or `camera:recoil {pitch, yaw}`.
3. **Only `Renderer` calls `render()`.** Never call `renderer.render()` yourself.
   To add a post effect: `ctx.sys.renderer.addEffect('myFx', effect, ctx)`.
4. **Only `Sky` owns global lights and fog.** Local lights (neon, muzzle flash,
   headlights) are yours, but budget them — see below.
5. **Gameplay logic goes in `fixedUpdate`**, not `update`. Anything framerate
   dependent in `update` is a bug.
6. **Everything you create, you dispose.** Geometry, materials, textures.
7. **No `console.log` left in shipped paths.** The capture harness treats console
   errors as a failing build.

## Performance budget (enforced by the capture harness)

- **Draw calls: < 400** for the whole frame. Merge static geometry
  (`mergeGeometries`) or use `InstancedMesh`. A per-object mesh is a bug.
- **Real-time shadow-casting lights: ≤ 3 total.** Neon is emissive material +
  bloom, *not* point lights. Fake local light with baked vertex colour or
  emissive geometry. A few non-shadow point lights are fine (≤ 24).
- **Triangles: < 3M.**
- **Textures: prefer one 1024² atlas over twenty 256² textures.**

## Lighting model

The scene is a rainy night. Lighting reads correctly only if you respect this:

- Key = moon `DirectionalLight`, cold, weak. Fill = `HemisphereLight`.
- **All the visual energy comes from emissive materials + bloom.** Set
  `emissive` + `emissiveIntensity` above 1.0 and let the HDR pipeline blow it out.
- Tone mapping is **AgX in the composer**. `renderer.toneMapping` is
  `NoToneMapping` — do not change it. Materials render in linear space; textures
  that carry colour must be `SRGBColorSpace` (the `Assets` helpers do this).
- Wet surfaces = low roughness + moderate metalness. This is what makes neon
  smear across the street, and it is most of the look.

## Procedural helpers

From `src/engine/Assets.js`:

```js
makeRng(seed)          // deterministic mulberry32
perlin2(x, y)          // [-1,1]
fbm2(x, y, oct, lac, gain)
worley2(x, y, cells)
assets.canvasTexture(key, size, drawFn, { srgb, repeat, wrap })
assets.dataTexture(key, size, fillFn, { srgb })
assets.material(key, factory)  // cached
assets.geometry(key, factory)  // cached
```

**Always seed your RNG.** The world must regenerate identically every run or the
visual-regression screenshots are meaningless.

## Physics

```js
import { GROUP, groups } from '../engine/Physics.js';
ctx.physics.addStaticBox(centerVec3, halfExtentsVec3, { group, filter })
ctx.physics.addStaticMesh(mesh, { group, filter })
ctx.physics.addDynamic(object3d, RAPIER.ColliderDesc.cuboid(...), { mass, group })
ctx.physics.raycast(origin, dir, maxDist, filterGroups, excludeCollider)
```

Groups: `STATIC, PLAYER, NPC, PROP, PROJECTILE, TRIGGER`.
Dynamic bodies bound via `addDynamic` get their Object3D transform synced and
interpolated automatically — do not set their position yourself.

## Event catalogue

Emit and listen; do not invent silent coupling. Existing events:

```
engine:ready, engine:resize, boot:progress, game:ready
renderer:ready, renderer:quality, sky:ready, city:ready
input:keydown, input:keyup, input:pointerlock
player:jump, player:land {impact}, player:footstep {position, sprinting, crouching}
player:teleport {x,y,z}
camera:shake {amount}, camera:recoil {pitch, yaw}
```

Add your own with a `namespace:verb` name and document it in this file.

## Verifying your work

```bash
npm run dev                      # http://127.0.0.1:5173
node tools/shoot.mjs             # headless capture -> shots/latest/*.png
node tools/shoot.mjs --shots street --out shots/mine
```

The harness fails the run on any console error and reports draw calls,
triangles and FPS. **A change that raises draw calls above budget or throws in
the console is not done.** Headless FPS uses SwiftShader and is not
representative of real GPU performance — judge cost by draw calls and triangles.
