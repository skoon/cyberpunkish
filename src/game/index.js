import { Renderer } from '../engine/Renderer.js';
import { PerfGuard } from '../engine/PerfGuard.js';
import { Assets } from '../engine/Assets.js';
import { Input } from '../engine/Input.js';
import { Physics } from '../engine/Physics.js';
import { Effects } from '../render/Effects.js';
import { Sky } from '../world/Sky.js';
import { City } from '../world/City.js';
import { Facades } from '../world/Facades.js';
import { Neon } from '../world/Neon.js';
import { Props } from '../world/Props.js';
import { Weather } from '../world/Rain.js';
import { Player } from '../player/Player.js';
import { Weapons } from '../player/Weapons.js';
import { Crowd } from '../ai/Crowd.js';
import { Traffic } from '../ai/Traffic.js';
import { RPG } from '../rpg/Systems.js';
import { HUD } from '../ui/HUD.js';
import { Audio } from '../audio/Audio.js';

/**
 * Single integration point. Every subsystem is wired here up front; the Engine
 * re-sorts by each system's `order` field, so this list is about what exists,
 * not about when it runs. See ARCHITECTURE.md.
 */
const SYSTEMS = [
  Input,      // 0   input sampling
  Renderer,   // 5   WebGLRenderer + post composer
  Assets,     // 6   procedural texture/material caches
  Effects,    // 8   additional post effects
  Physics,    // 10  Rapier world
  Sky,        // 20  lighting rig, fog, time of day
  Player,     // 30  character controller, owns the camera
  City,       // 40  static world geometry
  Facades,    // 45  architectural detail
  Neon,       // 46  signage and emissive light sources
  Props,      // 47  street furniture and dynamic props
  Weather,    // 48  rain, haze, volumetrics
  Weapons,    // 55  viewmodel and gunplay
  Crowd,      // 60  pedestrians
  Traffic,    // 61  vehicles
  RPG,        // 70  stats, inventory, quests, dialogue
  HUD,        // 90  interface
  Audio,      // 95  procedural sound
  PerfGuard,  // 99  frame-rate floor; steps quality down to stay playable
];

export function registerGameSystems(engine) {
  for (const S of SYSTEMS) engine.register(new S());
}

export const BOOT_STEPS = SYSTEMS.length;
