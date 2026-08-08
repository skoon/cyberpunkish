/** One-shot scaffolder: creates empty System modules so game/index.js can wire
 *  every subsystem up front and the build stays green while agents fill them in.
 *  Never overwrites a file that already has real content. */
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const STUBS = [
  ['src/world/Facades.js', 'Facades', 'facades', 45, 'Architectural detail pass: setbacks, balconies, AC units, fire escapes, pipework.'],
  ['src/world/Neon.js', 'Neon', 'neon', 46, 'Neon signage, holographic billboards, shopfront light strips.'],
  ['src/world/Props.js', 'Props', 'props', 47, 'Street furniture: barriers, bins, vending machines, cables, debris, dynamic props.'],
  ['src/world/Rain.js', 'Weather', 'weather', 48, 'Rain, wet-surface response, steam vents, atmospheric haze, volumetric shafts.'],
  ['src/render/Effects.js', 'Effects', 'effects', 8, 'Extra post effects: reflections, depth of field, motion blur, lens dirt, grade.'],
  ['src/player/Weapons.js', 'Weapons', 'weapons', 55, 'Viewmodel weapons, firing, muzzle flash, impacts, decals.'],
  ['src/ai/Crowd.js', 'Crowd', 'crowd', 60, 'Procedural pedestrians: meshes, animation, navigation, crowd behaviour.'],
  ['src/ai/Traffic.js', 'Traffic', 'traffic', 61, 'Ground and aerial vehicle traffic with headlights and lane routing.'],
  ['src/rpg/Systems.js', 'RPG', 'rpg', 70, 'Stats, perks, XP, inventory, loot, quests, dialogue, save/load, hacking.'],
  ['src/ui/HUD.js', 'HUD', 'hud', 90, 'Diegetic HUD, menus, scanner overlay, dialogue and inventory UI.'],
  ['src/audio/Audio.js', 'Audio', 'audio', 95, 'Fully procedural WebAudio: ambience, rain, weapons, footsteps, UI, music.'],
];

const tmpl = (cls, id, order, desc) => `import { System } from '../engine/Engine.js';

/**
 * ${desc}
 *
 * STUB — not yet implemented. See ARCHITECTURE.md for the System contract.
 */
export class ${cls} extends System {
  static id = '${id}';
  order = ${order};

  async init(ctx) {
    this.ctx = ctx;
  }
}
`;

for (const [file, cls, id, order, desc] of STUBS) {
  const full = path.resolve(file);
  await mkdir(path.dirname(full), { recursive: true });
  try {
    const existing = await readFile(full, 'utf8');
    if (!existing.includes('STUB — not yet implemented') && existing.trim().length) {
      console.log(`skip (has content): ${file}`);
      continue;
    }
  } catch { /* does not exist */ }
  await writeFile(full, tmpl(cls, id, order, desc));
  console.log(`wrote ${file}`);
}
