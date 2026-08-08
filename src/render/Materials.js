import * as THREE from 'three';
import { makeRng, fbm2, perlin2, worley2 } from '../engine/Assets.js';

/**
 * Reusable PBR material library for the city.
 *
 * Every map is generated procedurally and cached through the Assets system, so
 * asking for the same material twice is free and disposal is handled centrally.
 * All materials are built for the lighting model in ARCHITECTURE.md: a rainy
 * night lit almost entirely by emissive signage and an IBL, which means
 * roughness is doing most of the storytelling.
 *
 * Roughness cheat sheet for this scene:
 *   0.05-0.18  standing water / fresh puddle — a mirror
 *   0.18-0.35  wet asphalt, wet painted metal — neon smears
 *   0.35-0.60  damp concrete, worn paint
 *   0.60-0.95  dry grime, rust, rubber
 *
 * Usage:
 *   const lib = ctx.sys.effects.materials;
 *   mesh.material = lib.wetAsphalt({ wetness: 0.9, repeat: 40 });
 */

const TAU = Math.PI * 2;

/** Height field -> tangent-space normal map, via central differences. */
function normalMapFromHeight(assets, key, size, heightFn, { strength = 2.0 } = {}) {
  const cached = assets.textures.get(key);
  if (cached) return cached;

  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) h[y * size + x] = heightFn(x, y);
  }
  const at = (x, y) => h[(((y % size) + size) % size) * size + (((x % size) + size) % size)];

  return assets.dataTexture(key, size, (x, y, out) => {
    // Sobel-ish 4-tap gradient; scaled by `strength` to control apparent depth.
    const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
    const dy = (at(x, y - 1) - at(x, y + 1)) * strength;
    const len = Math.hypot(dx, dy, 1);
    out[0] = ((dx / len) * 0.5 + 0.5) * 255;
    out[1] = ((dy / len) * 0.5 + 0.5) * 255;
    out[2] = ((1 / len) * 0.5 + 0.5) * 255;
    out[3] = 255;
  }, { srgb: false });
}

/** Single-channel field -> greyscale data texture (roughness / metalness / AO). */
function scalarMap(assets, key, size, fn) {
  return assets.dataTexture(key, size, (x, y, out, s) => {
    const v = Math.max(0, Math.min(1, fn(x, y, s))) * 255;
    out[0] = out[1] = out[2] = v;
    out[3] = 255;
  }, { srgb: false });
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

export class MaterialLibrary {
  /** @param {import('../engine/Assets.js').Assets} assets */
  constructor(assets, { seed = 7717 } = {}) {
    this.assets = assets;
    this.seed = seed;
    /** Materials created here rather than through the Assets cache. */
    this._owned = new Set();
  }

  _mat(key, factory) {
    return this.assets.material(key, factory);
  }

  /* ---------------------------------------------------------------- */
  /* Shared maps                                                       */
  /* ---------------------------------------------------------------- */

  /** Cracked, pitted asphalt relief. Also used by the sidewalk variant. */
  asphaltNormal(size = 512) {
    return normalMapFromHeight(this.assets, `mat:asphalt-n${size}`, size, (x, y) => {
      const grit = fbm2(x / 3.5, y / 3.5, 3) * 0.5 + 0.5;
      const agg = worley2(x / 11, y / 11, 3);
      // Long cracks: a thin ridge along a warped worley boundary.
      const crackField = Math.abs(perlin2(x / 46 + 11.3, y / 46 - 4.1));
      const crack = 1 - smooth(0.0, 0.045, crackField);
      return grit * 0.35 + agg * 0.45 - crack * 0.9;
    }, { strength: 3.2 });
  }

  concreteNormal(size = 512) {
    return normalMapFromHeight(this.assets, `mat:concrete-n${size}`, size, (x, y) => {
      const pores = fbm2(x / 4.2, y / 4.2, 4) * 0.5 + 0.5;
      const slab = fbm2(x / 60, y / 60, 3) * 0.5 + 0.5;
      // Formwork seams on a 1/4-texture grid.
      const seamX = 1 - smooth(0.0, 3.0, Math.min(x % (size / 4), (size / 4) - (x % (size / 4))));
      const seamY = 1 - smooth(0.0, 3.0, Math.min(y % (size / 4), (size / 4) - (y % (size / 4))));
      return pores * 0.3 + slab * 0.5 - Math.max(seamX, seamY) * 0.55;
    }, { strength: 2.4 });
  }

  metalNormal(size = 256) {
    return normalMapFromHeight(this.assets, `mat:metal-n${size}`, size, (x, y) => {
      // Brushed grain along X plus shallow panel dents.
      const brush = perlin2(x / 1.6, y / 34, 1) * 0.5 + 0.5;
      const dent = fbm2(x / 38, y / 38, 3) * 0.5 + 0.5;
      return brush * 0.12 + dent * 0.88;
    }, { strength: 1.6 });
  }

  rustNormal(size = 256) {
    return normalMapFromHeight(this.assets, `mat:rust-n${size}`, size, (x, y) => {
      const flake = worley2(x / 7, y / 7, 5);
      const scab = fbm2(x / 13, y / 13, 4) * 0.5 + 0.5;
      const pit = Math.pow(clamp01(fbm2(x / 5 + 33, y / 5 - 12, 3) * 0.5 + 0.5), 4);
      return flake * 0.5 + scab * 0.5 - pit * 0.7;
    }, { strength: 3.6 });
  }

  /* ---------------------------------------------------------------- */
  /* Materials                                                         */
  /* ---------------------------------------------------------------- */

  /**
   * Wet asphalt. The whole look of the game lives on this surface: low
   * roughness in the puddles so the SSR pass has something to mirror in, high
   * roughness on the crowns of the road so it doesn't read as a skating rink.
   */
  wetAsphalt({ wetness = 0.85, repeat = 40, color = 0x7c8496, normalScale = 0.85 } = {}) {
    const key = `mat:wetAsphalt:${wetness.toFixed(2)}:${repeat}:${color}`;
    return this._mat(key, () => {
      const w = clamp01(wetness);
      const albedo = this.assets.canvasTexture(`mat:asphalt-albedo`, 512, (c, s) => {
        const img = c.createImageData(s, s);
        const d = img.data;
        for (let y = 0; y < s; y++) {
          for (let x = 0; x < s; x++) {
            const grain = fbm2(x / 6, y / 6, 4) * 0.5 + 0.5;
            const patch = fbm2(x / 80, y / 80, 3) * 0.5 + 0.5;
            const agg = 1 - worley2(x / 11, y / 11, 3);
            const v = 12 + grain * 16 + patch * 12 + agg * 8;
            const i = (y * s + x) * 4;
            d[i] = v * 0.95; d[i + 1] = v; d[i + 2] = v * 1.16; d[i + 3] = 255;
          }
        }
        c.putImageData(img, 0, 0);
      }, { repeat: 1 });

      const rough = scalarMap(this.assets, `mat:asphalt-r:${w.toFixed(2)}`, 512, (x, y) => {
        // Puddles are low-frequency blobs; inside them roughness collapses.
        const puddle = fbm2(x / 46 + 3.7, y / 46 - 8.2, 4) * 0.5 + 0.5;
        const pool = Math.pow(smooth(0.44, 0.86, puddle), 0.7) * w;
        const grain = fbm2(x / 5, y / 5, 3) * 0.5 + 0.5;
        const dry = 0.62 + grain * 0.3;
        // Even outside the pools a wet road is darker and glossier than a dry one.
        const damp = THREE.MathUtils.lerp(dry, 0.34, w * 0.55);
        return THREE.MathUtils.lerp(damp, 0.06, pool);
      });

      const normal = this.asphaltNormal(512);

      const mat = new THREE.MeshStandardMaterial({
        map: albedo,
        normalMap: normal,
        roughnessMap: rough,
        color: new THREE.Color(color),
        roughness: 1.0,
        // A thin water film is a dielectric, not a metal, but a little
        // metalness is the cheapest way to get a strong specular lobe out of
        // MeshStandardMaterial under an IBL this dim.
        metalness: 0.15 + 0.22 * w,
        envMapIntensity: 1.0 + 0.9 * w,
        normalScale: new THREE.Vector2(normalScale * (1 - w * 0.55), normalScale * (1 - w * 0.55)),
      });
      this._applyRepeat(mat, repeat);
      return mat;
    });
  }

  /** Grimy poured concrete: sidewalks, retaining walls, undersides. */
  grimyConcrete({ repeat = 8, color = 0x3a3f4a, grime = 0.7 } = {}) {
    const key = `mat:concrete:${repeat}:${color}:${grime.toFixed(2)}`;
    return this._mat(key, () => {
      const albedo = this.assets.canvasTexture('mat:concrete-albedo', 512, (c, s) => {
        const img = c.createImageData(s, s);
        const d = img.data;
        for (let y = 0; y < s; y++) {
          for (let x = 0; x < s; x++) {
            const base = fbm2(x / 26, y / 26, 5) * 0.5 + 0.5;
            const pores = fbm2(x / 3, y / 3, 3) * 0.5 + 0.5;
            // Vertical streaking: water runs down and takes the dirt with it.
            const streak = clamp01(fbm2(x / 5.5, y / 150, 3) * 0.5 + 0.5);
            const v = 46 + base * 34 + pores * 12 - streak * 26 * grime;
            const i = (y * s + x) * 4;
            d[i] = v * 1.0; d[i + 1] = v * 0.99; d[i + 2] = v * 1.05; d[i + 3] = 255;
          }
        }
        c.putImageData(img, 0, 0);
      }, { repeat: 1 });

      const rough = scalarMap(this.assets, `mat:concrete-r:${grime.toFixed(2)}`, 512, (x, y) => {
        const n = fbm2(x / 22, y / 22, 4) * 0.5 + 0.5;
        const damp = clamp01(fbm2(x / 70 + 19, y / 70 + 5, 3) * 0.5 + 0.5);
        return THREE.MathUtils.lerp(0.94, 0.52, smooth(0.5, 0.9, damp)) - n * 0.08;
      });

      const mat = new THREE.MeshStandardMaterial({
        map: albedo,
        normalMap: this.concreteNormal(512),
        roughnessMap: rough,
        color: new THREE.Color(color),
        roughness: 1.0,
        metalness: 0.04,
        envMapIntensity: 0.85,
        normalScale: new THREE.Vector2(0.7, 0.7),
      });
      this._applyRepeat(mat, repeat);
      return mat;
    });
  }

  /**
   * Painted metal: shutters, kiosks, vehicle bodies, utility boxes. Wear
   * exposes bare steel at the edges of the paint, which is what makes it read
   * as a real object rather than a coloured box.
   */
  paintedMetal({ color = 0x2a3a52, wear = 0.35, repeat = 4, gloss = 0.62 } = {}) {
    const key = `mat:paintedMetal:${color}:${wear.toFixed(2)}:${repeat}:${gloss.toFixed(2)}`;
    return this._mat(key, () => {
      const rough = scalarMap(this.assets, `mat:paint-r:${wear.toFixed(2)}:${gloss.toFixed(2)}`, 256, (x, y) => {
        const chips = clamp01(fbm2(x / 9 + 41, y / 9 - 17, 4) * 0.5 + 0.5);
        const worn = smooth(1 - wear * 0.75, 1 - wear * 0.75 + 0.16, chips);
        const orangePeel = fbm2(x / 2.5, y / 2.5, 2) * 0.5 + 0.5;
        return THREE.MathUtils.lerp(1 - gloss + orangePeel * 0.06, 0.78, worn);
      });
      const metalness = scalarMap(this.assets, `mat:paint-m:${wear.toFixed(2)}`, 256, (x, y) => {
        const chips = clamp01(fbm2(x / 9 + 41, y / 9 - 17, 4) * 0.5 + 0.5);
        return 0.05 + smooth(1 - wear * 0.75, 1 - wear * 0.75 + 0.16, chips) * 0.9;
      });

      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        normalMap: this.metalNormal(256),
        roughnessMap: rough,
        metalnessMap: metalness,
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.3,
        normalScale: new THREE.Vector2(0.45, 0.45),
      });
      this._applyRepeat(mat, repeat);
      return mat;
    });
  }

  /** Rusted structural steel: fire escapes, railings, shipping containers. */
  rustedSteel({ repeat = 4, rust = 0.7, color = 0x6b4230 } = {}) {
    const key = `mat:rustedSteel:${repeat}:${rust.toFixed(2)}:${color}`;
    return this._mat(key, () => {
      const albedo = this.assets.canvasTexture(`mat:rust-albedo:${rust.toFixed(2)}`, 256, (c, s) => {
        const img = c.createImageData(s, s);
        const d = img.data;
        for (let y = 0; y < s; y++) {
          for (let x = 0; x < s; x++) {
            const patch = clamp01(fbm2(x / 15, y / 15, 4) * 0.5 + 0.5);
            const r = smooth(0.5 - rust * 0.35, 0.5 - rust * 0.35 + 0.3, patch);
            const grain = fbm2(x / 4, y / 4, 3) * 0.5 + 0.5;
            // Bare steel -> orange oxide -> dark scale.
            const steel = [58, 62, 70];
            const oxide = [126, 66, 32];
            const scale = [52, 30, 22];
            const t = r;
            const mixA = t < 0.6 ? t / 0.6 : 1;
            const mixB = t < 0.6 ? 0 : (t - 0.6) / 0.4;
            const i = (y * s + x) * 4;
            for (let ch = 0; ch < 3; ch++) {
              const a = steel[ch] + (oxide[ch] - steel[ch]) * mixA;
              const b = a + (scale[ch] - a) * mixB;
              d[i + ch] = b * (0.82 + grain * 0.36);
            }
            d[i + 3] = 255;
          }
        }
        c.putImageData(img, 0, 0);
      }, { repeat: 1 });

      const rough = scalarMap(this.assets, `mat:rust-r:${rust.toFixed(2)}`, 256, (x, y) => {
        const patch = clamp01(fbm2(x / 15, y / 15, 4) * 0.5 + 0.5);
        const r = smooth(0.5 - rust * 0.35, 0.5 - rust * 0.35 + 0.3, patch);
        return THREE.MathUtils.lerp(0.42, 0.95, r);
      });
      const metalness = scalarMap(this.assets, `mat:rust-m:${rust.toFixed(2)}`, 256, (x, y) => {
        const patch = clamp01(fbm2(x / 15, y / 15, 4) * 0.5 + 0.5);
        // Oxide is a dielectric; only the surviving steel stays metallic.
        return 1 - smooth(0.5 - rust * 0.35, 0.5 - rust * 0.35 + 0.3, patch) * 0.92;
      });

      const mat = new THREE.MeshStandardMaterial({
        map: albedo,
        normalMap: this.rustNormal(256),
        roughnessMap: rough,
        metalnessMap: metalness,
        color: new THREE.Color(color),
        roughness: 1.0,
        metalness: 1.0,
        envMapIntensity: 1.0,
        normalScale: new THREE.Vector2(1.0, 1.0),
      });
      this._applyRepeat(mat, repeat);
      return mat;
    });
  }

  /**
   * Window / vitrine glass. Physically transmissive glass is far too expensive
   * here, so this is a thin, very smooth dielectric that leans on the IBL and
   * the SSR pass for everything you actually see in it.
   */
  glass({ color = 0x0a1018, opacity = 0.28, roughness = 0.05, tintStrength = 1 } = {}) {
    const key = `mat:glass:${color}:${opacity.toFixed(2)}:${roughness.toFixed(3)}`;
    return this._mat(key, () => new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(color),
      roughness,
      metalness: 0.0,
      transparent: true,
      opacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      envMapIntensity: 2.4 * tintStrength,
      // A high clearcoat gives the sharp second specular lobe of a glazed pane
      // without paying for real transmission.
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      reflectivity: 0.6,
    }));
  }

  /**
   * Emissive signage. `intensity` above 1 is the point — the HDR pipeline and
   * the bloom threshold are tuned around emissive materials blowing out.
   */
  emissiveSign({ color = 0xff2f6d, intensity = 4.0, map = null, base = 0x05060a } = {}) {
    const key = `mat:emissive:${color}:${intensity.toFixed(2)}:${map ? map.uuid : 'none'}`;
    return this._mat(key, () => new THREE.MeshStandardMaterial({
      color: new THREE.Color(base),
      emissive: new THREE.Color(color),
      emissiveIntensity: intensity,
      emissiveMap: map,
      roughness: 0.35,
      metalness: 0.0,
      envMapIntensity: 0.4,
      toneMapped: true,
    }));
  }

  /**
   * Neon tube: an emissive material that also fakes the glass envelope by
   * going nearly white at grazing angles. Cheap stand-in for a real tube.
   */
  neonTube({ color = 0x38f2ff, intensity = 6.0 } = {}) {
    const key = `mat:neonTube:${color}:${intensity.toFixed(2)}`;
    return this._mat(key, () => new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x101418),
      emissive: new THREE.Color(color),
      emissiveIntensity: intensity,
      roughness: 0.12,
      metalness: 0.0,
      envMapIntensity: 0.8,
    }));
  }

  /** Screen-space lens dirt / smudge mask used by the LensEffect. */
  lensDirt(size = 512) {
    return this.assets.canvasTexture('mat:lens-dirt', size, (c, s) => {
      const rng = makeRng(this.seed ^ 0x5eed);
      c.fillStyle = '#0b0b0b';
      c.fillRect(0, 0, s, s);

      // Broad greasy smudges.
      for (let i = 0; i < 26; i++) {
        const x = rng() * s;
        const y = rng() * s;
        const r = s * (0.04 + rng() * 0.16);
        const g = c.createRadialGradient(x, y, 0, x, y, r);
        const a = 0.05 + rng() * 0.16;
        g.addColorStop(0, `rgba(255,255,255,${a})`);
        g.addColorStop(0.6, `rgba(255,255,255,${a * 0.35})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = g;
        c.beginPath();
        c.ellipse(x, y, r, r * (0.35 + rng() * 0.8), rng() * TAU, 0, TAU);
        c.fill();
      }

      // Dust specks.
      for (let i = 0; i < 900; i++) {
        const x = rng() * s;
        const y = rng() * s;
        const r = 0.4 + rng() * 1.8;
        c.fillStyle = `rgba(255,255,255,${0.1 + rng() * 0.55})`;
        c.beginPath();
        c.arc(x, y, r, 0, TAU);
        c.fill();
      }

      // Hairline scratches — these are what catch a bright sign and streak.
      c.lineCap = 'round';
      for (let i = 0; i < 34; i++) {
        const x = rng() * s;
        const y = rng() * s;
        const ang = (rng() - 0.5) * 0.7 + (rng() < 0.5 ? 0 : Math.PI / 2);
        const len = s * (0.05 + rng() * 0.3);
        c.strokeStyle = `rgba(255,255,255,${0.06 + rng() * 0.22})`;
        c.lineWidth = 0.5 + rng() * 1.6;
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
        c.stroke();
      }
    }, { srgb: false, wrap: THREE.ClampToEdgeWrapping });
  }

  _applyRepeat(mat, repeat) {
    // Each map may be shared between materials with different tiling, so clone
    // the texture handle and only override the repeat.
    for (const slot of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
      const tex = mat[slot];
      if (!tex) continue;
      if (tex.repeat.x === repeat && tex.repeat.y === repeat) continue;
      const clone = tex.clone();
      clone.needsUpdate = true;
      clone.wrapS = clone.wrapT = THREE.RepeatWrapping;
      clone.repeat.set(repeat, repeat);
      mat[slot] = clone;
      this._owned.add(clone);
    }
  }

  dispose() {
    for (const t of this._owned) t.dispose();
    this._owned.clear();
  }
}
