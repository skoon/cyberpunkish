/**
 * The sound bank: every one-shot in the game, synthesised from noise,
 * oscillators and biquads. No samples, no files.
 *
 * A recipe is `{ bus, spatial, priority, gain, send, build(g, v, p) -> seconds }`.
 * `g` is the AudioGraph (node factories auto-register with the voice so the
 * pool can free everything), `v` is the pooled voice, `p` carries the absolute
 * start time `p.t`, a seeded `p.rng`, plus pitch/volume and per-call params.
 */

/* ------------------------------------------------------------------ */
/* Shared building blocks                                              */
/* ------------------------------------------------------------------ */

/** Short filtered noise burst — the workhorse behind most of this file. */
function burst(g, dest, t, {
  kind = 'white', dur = 0.05, peak = 0.5, attack = 0.0008,
  type = 'bandpass', freq = 1200, q = 1, sweepTo = 0, rate = 1, hp = 0,
} = {}) {
  const s = g.src(kind, t, dur + attack, rate);
  const f = g.filter(type, freq, q);
  const gn = g.gain(0);
  let head = s;
  if (hp) head = g.chain(s, g.filter('highpass', hp, 0.7));
  g.chain(head, f, gn).connect(dest);
  if (sweepTo) g.sweep(f.frequency, t, freq, sweepTo, dur);
  return g.ad(gn.gain, t, peak, attack, dur);
}

/** A struck resonator: high-Q band around `freq`, excited by a tiny click. */
function resonate(g, dest, t, freq, { q = 20, dur = 0.25, peak = 0.3, exciteDur = 0.004 } = {}) {
  const s = g.src('white', t, exciteDur);
  const f = g.filter('bandpass', freq, q);
  const gn = g.gain(0);
  g.chain(s, f, gn).connect(dest);
  return g.ad(gn.gain, t, peak, 0.0004, dur);
}

/** Pitch-swept sine — thumps, sub booms, ricochet whines. */
function swoop(g, dest, t, f0, f1, { dur = 0.2, peak = 0.5, attack = 0.002, type = 'sine', bend = 0.5 } = {}) {
  const o = g.osc(type, t, dur, f0);
  const gn = g.gain(0);
  o.connect(gn); gn.connect(dest);
  g.sweep(o.frequency, t, f0, f1, dur * bend);
  return g.ad(gn.gain, t, peak, attack, dur);
}

/** Metallic mechanism click: transient plus a short metal ring. */
function mech(g, dest, t, { freq = 3000, q = 9, dur = 0.028, peak = 0.5, ring = 0 } = {}) {
  let d = burst(g, dest, t, { dur, peak, freq, q, attack: 0.0004 });
  if (ring > 0) {
    d = Math.max(d, resonate(g, dest, t + 0.001, freq * 1.31, { q: 26, dur: ring, peak: peak * 0.3 }));
    d = Math.max(d, resonate(g, dest, t + 0.001, freq * 2.14, { q: 30, dur: ring * 0.7, peak: peak * 0.16 }));
  }
  return d;
}

/** Cloth/gear rustle — mid-band noise with a soft double-hump envelope. */
function cloth(g, dest, t, { peak = 0.16, dur = 0.16, rng = Math.random } = {}) {
  let end = 0;
  const n = 2 + ((rng() * 2) | 0);
  for (let i = 0; i < n; i++) {
    const off = i * (0.028 + rng() * 0.05);
    end = Math.max(end, off + burst(g, dest, t + off, {
      kind: 'pink', dur: dur * (0.5 + rng() * 0.7), peak: peak * (0.5 + rng() * 0.6),
      freq: 2000 + rng() * 2600, q: 0.8, attack: 0.006, sweepTo: 900 + rng() * 700,
    }));
  }
  return end;
}

const SEMI = (n) => 2 ** (n / 12);

/* ------------------------------------------------------------------ */
/* Footsteps                                                           */
/* ------------------------------------------------------------------ */

/**
 * Surface profiles. `thumpF` is the body of the heel strike, `grit` how much
 * loose debris the sole drags, `bright` the presence of the toe scuff.
 */
const SURFACES = {
  concrete: { thumpF: 96, thumpTo: 52, body: 430, bodyQ: 1.4, grit: 0.30, gritF: 2900, bright: 0.55, ring: 0 },
  asphalt: { thumpF: 82, thumpTo: 44, body: 330, bodyQ: 1.1, grit: 0.22, gritF: 2100, bright: 0.38, ring: 0 },
  metal: { thumpF: 128, thumpTo: 74, body: 700, bodyQ: 2.2, grit: 0.18, gritF: 4200, bright: 0.80, ring: 0.34 },
  wood: { thumpF: 110, thumpTo: 62, body: 480, bodyQ: 5.0, grit: 0.12, gritF: 2400, bright: 0.42, ring: 0.16 },
  gravel: { thumpF: 74, thumpTo: 42, body: 300, bodyQ: 0.9, grit: 0.85, gritF: 3600, bright: 0.30, ring: 0 },
  carpet: { thumpF: 68, thumpTo: 40, body: 240, bodyQ: 0.8, grit: 0.06, gritF: 1200, bright: 0.10, ring: 0 },
  water: { thumpF: 88, thumpTo: 46, body: 520, bodyQ: 1.0, grit: 0.10, gritF: 2000, bright: 0.35, ring: 0 },
};

function splash(g, dest, t, rng, amount = 1) {
  let end = burst(g, dest, t, {
    dur: 0.13 * (0.8 + rng() * 0.5), peak: 0.42 * amount, attack: 0.003,
    freq: 700, sweepTo: 2900, q: 1.1,
  });
  end = Math.max(end, swoop(g, dest, t, 190, 88, { dur: 0.07, peak: 0.20 * amount }));
  // Droplets falling back down sell it more than the impact itself.
  const drops = 2 + ((rng() * 4) | 0);
  for (let i = 0; i < drops; i++) {
    const off = 0.05 + rng() * 0.24;
    end = Math.max(end, off + burst(g, dest, t + off, {
      dur: 0.012, peak: 0.11 * amount * (0.4 + rng()), freq: 2600 + rng() * 3400, q: 6,
      attack: 0.0006,
    }));
  }
  return end;
}

function footstep(g, v, p, surfaceName) {
  const s = SURFACES[surfaceName] ?? SURFACES.concrete;
  const rng = p.rng;
  const t = p.t;
  const sprint = !!p.sprint;
  const crouch = !!p.crouch;
  const wet = Math.min(1, p.wet ?? 0);
  // Weight and brightness are what separate a sprint from a crouch-walk; the
  // pitch jitter is what stops twenty steps sounding like one sample.
  const level = crouch ? 0.34 : sprint ? 1.25 : 0.85;
  const pitch = p.pitch * (crouch ? 1.1 : sprint ? 0.94 : 1) * (0.9 + rng() * 0.2);
  const dest = v.input;

  let end = 0;
  // heel
  end = Math.max(end, swoop(g, dest, t, s.thumpF * pitch, s.thumpTo * pitch, {
    dur: (crouch ? 0.05 : 0.085) * (0.8 + rng() * 0.4), peak: 0.62 * level, attack: 0.0015,
  }));
  end = Math.max(end, burst(g, dest, t, {
    dur: 0.045 * (0.7 + rng() * 0.7), peak: 0.55 * level, attack: 0.0007,
    freq: s.body * pitch * (0.85 + rng() * 0.3), q: s.bodyQ, sweepTo: s.body * 0.55 * pitch,
  }));
  end = Math.max(end, burst(g, dest, t, {
    dur: 0.012, peak: 0.30 * level * s.bright, attack: 0.0003,
    type: 'highpass', freq: 3400 + rng() * 1800, q: 0.6,
  }));
  if (s.grit > 0.05) {
    end = Math.max(end, burst(g, dest, t + 0.004, {
      kind: 'velvet', dur: 0.075 * (0.6 + rng()), peak: 0.30 * level * s.grit,
      freq: s.gritF * (0.8 + rng() * 0.4), q: 1.0, attack: 0.002, rate: 0.7 + rng() * 0.8,
    }));
  }
  if (s.ring > 0) {
    for (const [mult, qq] of [[1, 22], [2.41, 26], [4.07, 30]]) {
      end = Math.max(end, resonate(g, dest, t + 0.002, s.body * mult * pitch, {
        q: qq, dur: 0.22 * s.ring * 3, peak: 0.16 * level * s.ring,
      }));
    }
  }
  // toe, a beat behind the heel — this is what reads as a *step* not a *hit*
  const toe = 0.022 + rng() * 0.026;
  end = Math.max(end, toe + burst(g, dest, t + toe, {
    dur: 0.03 * (0.7 + rng() * 0.6), peak: 0.28 * level, attack: 0.001,
    freq: s.body * 1.6 * pitch, q: s.bodyQ * 0.8, sweepTo: s.body * 0.9 * pitch,
  }));

  if (surfaceName === 'water' || wet > 0.15) {
    end = Math.max(end, splash(g, dest, t + 0.002, rng, surfaceName === 'water' ? level : wet * 0.5 * level));
  }
  if (!crouch) end = Math.max(end, cloth(g, dest, t + 0.01, { peak: 0.05 * level, dur: 0.12, rng }));
  return end;
}

/* ------------------------------------------------------------------ */
/* Weapons                                                             */
/* ------------------------------------------------------------------ */

/**
 * Every gun here is the same four-part anatomy — transient, crack, body, tail —
 * with different numbers. The tail is deliberately pushed hard into the reverb
 * send so the environment finishes the shot for us: the same pistol sounds
 * tight in a room and enormous in a plaza.
 */
const GUNS = {
  pistol: { body: 640, bodyQ: 3.2, bodyD: 0.075, sub: 112, subTo: 46, tail: 0.45, tailF: 1500, crack: 5200, level: 1.00, mech: 0.55 },
  revolver: { body: 500, bodyQ: 3.6, bodyD: 0.095, sub: 96, subTo: 40, tail: 0.62, tailF: 1250, crack: 4600, level: 1.15, mech: 0.42 },
  smg: { body: 800, bodyQ: 2.6, bodyD: 0.048, sub: 132, subTo: 62, tail: 0.26, tailF: 1950, crack: 6300, level: 0.84, mech: 0.65 },
  rifle: { body: 540, bodyQ: 3.4, bodyD: 0.090, sub: 94, subTo: 40, tail: 0.72, tailF: 1200, crack: 7000, level: 1.15, mech: 0.60 },
  shotgun: { body: 340, bodyQ: 2.0, bodyD: 0.160, sub: 74, subTo: 31, tail: 0.88, tailF: 820, crack: 3300, level: 1.30, mech: 0.75 },
  sniper: { body: 430, bodyQ: 4.0, bodyD: 0.115, sub: 82, subTo: 34, tail: 1.15, tailF: 950, crack: 8200, level: 1.35, mech: 0.50 },
};

/** Fuzzy name -> profile, so an unknown weapon id still sounds like a gun. */
export function gunProfile(name) {
  const n = String(name ?? '').toLowerCase();
  if (/plasma|laser|energy|ion|tech|smart|rail/.test(n)) return 'energy';
  for (const k of ['shotgun', 'sniper', 'revolver', 'rifle', 'smg', 'pistol']) {
    if (n.includes(k)) return k;
  }
  if (/shot|gauge|boom/.test(n)) return 'shotgun';
  if (/ar\b|carbine|assault/.test(n)) return 'rifle';
  if (/smg|sub|mac/.test(n)) return 'smg';
  return 'pistol';
}

function gunshot(g, v, p, cfg) {
  const t = p.t;
  const rng = p.rng;
  const pitch = p.pitch * (0.97 + rng() * 0.06);
  const dest = v.input;
  const lvl = cfg.level;
  let end = 0;

  // 1. transient — 3 ms of broadband, the reason a shot has "snap"
  end = Math.max(end, burst(g, dest, t, {
    dur: 0.0045, peak: 0.95 * lvl, attack: 0.00025,
    type: 'highpass', freq: 2200, q: 0.5,
  }));
  // 2. crack — the supersonic edge
  end = Math.max(end, burst(g, dest, t + 0.0008, {
    dur: 0.022, peak: 0.72 * lvl, attack: 0.0004,
    freq: cfg.crack * pitch, q: 0.7, sweepTo: cfg.crack * 0.4 * pitch,
  }));
  // 3. body — saturated so it distorts like a real recording clips
  {
    const s = g.src('white', t, cfg.bodyD + 0.02);
    const lp = g.filter('lowpass', cfg.body * 2.4 * pitch, cfg.bodyQ);
    const sh = g.shaper(9);
    const gn = g.gain(0);
    g.chain(s, lp, sh, gn).connect(dest);
    g.sweep(lp.frequency, t, cfg.body * 2.4 * pitch, cfg.body * 0.5 * pitch, cfg.bodyD * 0.9);
    end = Math.max(end, g.ad(gn.gain, t, 0.85 * lvl, 0.0006, cfg.bodyD));
  }
  // 4. sub — chest punch
  end = Math.max(end, swoop(g, dest, t, cfg.sub * pitch, cfg.subTo * pitch, {
    dur: cfg.bodyD * 2.2, peak: 0.80 * lvl, attack: 0.0012, bend: 0.35,
  }));
  // 5. tail — mostly reverb send; this is the part the city answers with
  {
    const s = g.src('pink', t + 0.006, cfg.tail);
    const lp = g.filter('lowpass', cfg.tailF, 0.9);
    const hp = g.filter('highpass', 190, 0.7);
    const gn = g.gain(0);
    g.chain(s, hp, lp, gn);
    const dry = g.gain(0.55);
    const wet = g.gain(1.35);
    gn.connect(dry); dry.connect(dest);
    gn.connect(wet); wet.connect(v.send);
    g.sweep(lp.frequency, t + 0.006, cfg.tailF, cfg.tailF * 0.32, cfg.tail * 0.8);
    end = Math.max(end, 0.006 + g.ad(gn.gain, t + 0.006, 0.30 * lvl, 0.004, cfg.tail));
  }
  // 6. mechanism — slide/bolt cycling a beat later
  if (cfg.mech > 0) {
    const mt = t + 0.026 + rng() * 0.012;
    end = Math.max(end, 0.026 + mech(g, dest, mt, {
      freq: 3100 + rng() * 900, q: 8, dur: 0.03, peak: 0.22 * cfg.mech, ring: 0.05,
    }));
    end = Math.max(end, 0.07 + mech(g, dest, mt + 0.044, {
      freq: 2100 + rng() * 600, q: 6, dur: 0.035, peak: 0.16 * cfg.mech, ring: 0.04,
    }));
  }
  return end + 0.05;
}

function energyShot(g, v, p) {
  const t = p.t;
  const rng = p.rng;
  const dest = v.input;
  const pitch = p.pitch * (0.96 + rng() * 0.08);
  let end = 0;

  // FM zap: carrier dives, modulator index collapses — reads as "discharge".
  const car = g.osc('sine', t, 0.30, 1900 * pitch);
  const mod = g.osc('sine', t, 0.30, 1900 * 2.71 * pitch);
  const modGain = g.gain(2400);
  mod.connect(modGain); modGain.connect(car.frequency);
  const bp = g.filter('bandpass', 1500, 1.1);
  const cg = g.gain(0);
  g.chain(car, bp, cg).connect(dest);
  g.sweep(car.frequency, t, 1900 * pitch, 190 * pitch, 0.22);
  g.sweep(modGain.gain, t, 2400, 40, 0.16);
  g.sweep(bp.frequency, t, 4200, 700, 0.24);
  end = Math.max(end, g.ad(cg.gain, t, 0.72, 0.0008, 0.28));

  end = Math.max(end, burst(g, dest, t, { dur: 0.05, peak: 0.5, freq: 5200, q: 0.8, sweepTo: 1400, attack: 0.0004 }));
  end = Math.max(end, swoop(g, dest, t, 150, 52, { dur: 0.22, peak: 0.55, attack: 0.002 }));

  // Sizzling capacitor tail, hard into the reverb.
  const s = g.src('white', t + 0.01, 0.5);
  const f = g.filter('bandpass', 3200, 2.2);
  const trem = g.gain(0);
  const lfo = g.osc('square', t, 0.5, 34);
  const lfoG = g.gain(0.4);
  lfo.connect(lfoG); lfoG.connect(trem.gain);
  const tg = g.gain(0);
  g.chain(s, f, trem, tg);
  const dry = g.gain(0.6); const wet = g.gain(1.1);
  tg.connect(dry); dry.connect(dest); tg.connect(wet); wet.connect(v.send);
  g.sweep(f.frequency, t + 0.01, 4600, 1100, 0.4);
  end = Math.max(end, 0.01 + g.ad(tg.gain, t + 0.01, 0.26, 0.004, 0.46));
  return end + 0.05;
}

/* ------------------------------------------------------------------ */
/* Bullet impacts                                                      */
/* ------------------------------------------------------------------ */

const IMPACTS = {
  concrete(g, dest, t, rng) {
    let e = burst(g, dest, t, { dur: 0.006, peak: 0.8, type: 'highpass', freq: 3000, attack: 0.0003 });
    e = Math.max(e, burst(g, dest, t, { dur: 0.065, peak: 0.62, freq: 900, q: 1.6, sweepTo: 300, attack: 0.0006 }));
    e = Math.max(e, swoop(g, dest, t, 130, 58, { dur: 0.09, peak: 0.32, attack: 0.001 }));
    // dust and chips scattering
    e = Math.max(e, burst(g, dest, t + 0.01, {
      kind: 'velvet', dur: 0.24, peak: 0.20, freq: 4200, q: 1.2, attack: 0.004, rate: 1.3,
    }));
    for (let i = 0; i < 3; i++) {
      const off = 0.05 + rng() * 0.22;
      e = Math.max(e, off + burst(g, dest, t + off, { dur: 0.02, peak: 0.09 * rng(), freq: 1800 + rng() * 2600, q: 4 }));
    }
    return e;
  },
  metal(g, dest, t, rng) {
    let e = burst(g, dest, t, { dur: 0.005, peak: 0.9, type: 'highpass', freq: 3800, attack: 0.0002 });
    const base = 900 + rng() * 700;
    for (const [m, q, d] of [[1, 26, 0.34], [2.37, 30, 0.26], [4.1, 34, 0.18], [6.9, 30, 0.11]]) {
      e = Math.max(e, resonate(g, dest, t, base * m, { q, dur: d, peak: 0.3 / Math.sqrt(m) }));
    }
    e = Math.max(e, burst(g, dest, t, { dur: 0.09, peak: 0.28, freq: 5200, q: 0.9, sweepTo: 2000, attack: 0.0006 }));
    if (rng() < 0.55) e = Math.max(e, IMPACTS.ricochet(g, dest, t + 0.012, rng) + 0.012);
    return e;
  },
  glass(g, dest, t, rng) {
    let e = burst(g, dest, t, { dur: 0.008, peak: 0.75, type: 'highpass', freq: 5000, attack: 0.0002 });
    for (let i = 0; i < 5; i++) {
      e = Math.max(e, resonate(g, dest, t + rng() * 0.03, 3200 + rng() * 6200, {
        q: 24, dur: 0.12 + rng() * 0.22, peak: 0.16 + rng() * 0.12,
      }));
    }
    // shards raining down
    e = Math.max(e, burst(g, dest, t + 0.02, {
      kind: 'velvet', dur: 0.45, peak: 0.24, type: 'highpass', freq: 4200, attack: 0.008, rate: 1.6,
    }));
    return e;
  },
  flesh(g, dest, t, rng) {
    let e = burst(g, dest, t, { dur: 0.05, peak: 0.7, type: 'lowpass', freq: 420, q: 1.4, attack: 0.0008 });
    e = Math.max(e, swoop(g, dest, t, 105, 46, { dur: 0.11, peak: 0.5, attack: 0.001 }));
    e = Math.max(e, burst(g, dest, t + 0.006, {
      dur: 0.13, peak: 0.30, freq: 1300, q: 5.5, sweepTo: 380, attack: 0.003, rate: 0.8 + rng() * 0.4,
    }));
    return e;
  },
  wood(g, dest, t, rng) {
    let e = burst(g, dest, t, { dur: 0.006, peak: 0.6, type: 'highpass', freq: 2400, attack: 0.0003 });
    const f = 380 + rng() * 260;
    for (const [m, q, d] of [[1, 9, 0.19], [2.8, 12, 0.12], [5.1, 14, 0.07]]) {
      e = Math.max(e, resonate(g, dest, t, f * m, { q, dur: d, peak: 0.34 / m }));
    }
    e = Math.max(e, burst(g, dest, t + 0.008, { kind: 'velvet', dur: 0.16, peak: 0.14, freq: 2600, q: 1.4, attack: 0.004 }));
    return e;
  },
  dirt(g, dest, t, rng) {
    let e = burst(g, dest, t, { dur: 0.07, peak: 0.5, type: 'lowpass', freq: 700, q: 1.0, attack: 0.001 });
    e = Math.max(e, swoop(g, dest, t, 90, 44, { dur: 0.08, peak: 0.3 }));
    e = Math.max(e, burst(g, dest, t + 0.006, {
      kind: 'velvet', dur: 0.2, peak: 0.22, freq: 1900, q: 0.9, attack: 0.004, rate: 0.6 + rng() * 0.5,
    }));
    return e;
  },
  water(g, dest, t, rng) { return splash(g, dest, t, rng, 1.1); },
  plastic(g, dest, t, rng) {
    let e = burst(g, dest, t, { dur: 0.005, peak: 0.55, type: 'highpass', freq: 3200, attack: 0.0003 });
    e = Math.max(e, resonate(g, dest, t, 1200 + rng() * 700, { q: 11, dur: 0.09, peak: 0.3 }));
    e = Math.max(e, burst(g, dest, t, { dur: 0.04, peak: 0.3, freq: 1800, q: 1.6, sweepTo: 700 }));
    return e;
  },
  /** Ricochet whine — a resonant band chasing a wandering sine. */
  ricochet(g, dest, t, rng) {
    const up = rng() < 0.4;
    const f0 = up ? 900 + rng() * 500 : 2400 + rng() * 1800;
    const f1 = up ? 3000 + rng() * 1500 : 620 + rng() * 400;
    const dur = 0.28 + rng() * 0.3;
    const o = g.osc('sine', t, dur, f0);
    const vib = g.osc('sine', t, dur, 5 + rng() * 6);
    const vibG = g.gain(f0 * 0.05);
    vib.connect(vibG); vibG.connect(o.frequency);
    const bp = g.filter('bandpass', f0, 3);
    const gn = g.gain(0);
    g.chain(o, bp, gn).connect(dest);
    g.sweep(o.frequency, t, f0, f1, dur * 0.9);
    g.sweep(bp.frequency, t, f0, f1, dur * 0.9);
    return g.ad(gn.gain, t, 0.30, 0.006, dur);
  },
};

export function impactMaterial(name) {
  const n = String(name ?? '').toLowerCase();
  for (const k of Object.keys(IMPACTS)) if (n.includes(k)) return k;
  if (/asphalt|stone|brick|road|wall|sidewalk/.test(n)) return 'concrete';
  if (/steel|metal|car|pipe|grate|tin/.test(n)) return 'metal';
  if (/window|pane|screen/.test(n)) return 'glass';
  if (/npc|body|enemy|human|meat/.test(n)) return 'flesh';
  if (/puddle|rain|liquid/.test(n)) return 'water';
  return 'concrete';
}

/* ------------------------------------------------------------------ */
/* UI — one voice, one tuning, one shimmer                             */
/* ------------------------------------------------------------------ */

const UI_ROOT = 233.08;          // Bb3 — dark but not muddy on small speakers
const UI_SCALE = [0, 3, 5, 7, 10, 12, 15, 19, 22, 24];

/**
 * Shared UI colouration: a short feedback delay plus a presence lift. Every
 * interface sound goes through this, which is what makes them read as one set
 * rather than a pile of beeps.
 */
function uiOut(g, v, mix = 0.26) {
  const pre = g.gain(1);
  const tilt = g.filter('peaking', 2600, 1.1, 3);
  const d = g.delay(0.063);
  const fb = g.gain(0.34);
  const damp = g.filter('lowpass', 4200, 0.7);
  const wet = g.gain(mix);
  g.chain(pre, tilt);
  tilt.connect(v.input);
  tilt.connect(d);
  g.chain(d, damp, fb).connect(d);
  d.connect(wet); wet.connect(v.input);
  return pre;
}

function uiTone(g, dest, t, semi, { dur = 0.18, peak = 0.4, wave = 'bell', detune = 0, attack = 0.002 } = {}) {
  const f = UI_ROOT * SEMI(semi) * (1 + detune);
  const o = g.osc(wave, t, dur, f);
  const gn = g.gain(0);
  const lp = g.filter('lowpass', Math.min(15000, f * 9), 0.8);
  g.chain(o, lp, gn).connect(dest);
  return g.ad(gn.gain, t, peak, attack, dur);
}

function uiTick(g, dest, t, peak = 0.16) {
  return burst(g, dest, t, { dur: 0.008, peak, type: 'highpass', freq: 4800, attack: 0.0004 });
}

/* ------------------------------------------------------------------ */
/* Bank definition                                                     */
/* ------------------------------------------------------------------ */

export function buildBank() {
  /** @type {Record<string, any>} */
  const bank = {};
  const def = (name, o) => { bank[name] = { bus: 'sfx', priority: 5, gain: 1, send: 0.22, ...o }; };

  /* ---- footsteps & player foley ---- */
  for (const surf of Object.keys(SURFACES)) {
    def(`foot.${surf}`, {
      bus: 'sfx', priority: 6, gain: 0.55, send: 0.30,
      build: (g, v, p) => footstep(g, v, p, surf),
    });
  }

  def('player.jump', {
    priority: 6, gain: 0.6, send: 0.25,
    build(g, v, p) {
      const { t, rng } = p;
      let e = cloth(g, v.input, t, { peak: 0.34, dur: 0.2, rng });
      e = Math.max(e, burst(g, v.input, t, {
        dur: 0.06, peak: 0.4, freq: 620, q: 1.2, sweepTo: 1500, attack: 0.004,
      }));
      // effort breath
      e = Math.max(e, burst(g, v.input, t + 0.01, {
        kind: 'pink', dur: 0.18, peak: 0.22, freq: 700, q: 1.4, sweepTo: 380, attack: 0.02,
      }));
      return e;
    },
  });

  def('player.land', {
    priority: 7, gain: 0.9, send: 0.32,
    build(g, v, p) {
      const { t, rng } = p;
      const i = Math.min(1.4, p.impact ?? 0.6);
      let e = footstep(g, v, { ...p, sprint: i > 0.5, crouch: false, pitch: p.pitch * (1 - i * 0.12) }, p.surface ?? 'concrete');
      e = Math.max(e, swoop(g, v.input, t, 76 - i * 16, 34, { dur: 0.16 + i * 0.12, peak: 0.75 * i, attack: 0.0018 }));
      e = Math.max(e, cloth(g, v.input, t + 0.004, { peak: 0.2 * i, dur: 0.22, rng }));
      // gear rattle on a hard landing
      if (i > 0.45) {
        for (let k = 0; k < 3; k++) {
          const off = 0.03 + rng() * 0.13;
          e = Math.max(e, off + mech(g, v.input, t + off, {
            freq: 2400 + rng() * 2000, q: 10, dur: 0.02, peak: 0.10 * i, ring: 0.03,
          }));
        }
      }
      return e;
    },
  });

  def('player.cloth', {
    priority: 2, gain: 0.5, send: 0.15,
    build: (g, v, p) => cloth(g, v.input, p.t, { peak: 0.3, dur: 0.18, rng: p.rng }),
  });

  // Breathing is one shot per breath; Foley schedules them back to back so the
  // rate and depth can follow exertion without any node churn.
  def('player.breath', {
    priority: 2, gain: 0.5, send: 0.08,
    build(g, v, p) {
      const { t, rng } = p;
      const inhale = p.inhale !== false;
      const eff = p.effort ?? 0;
      const dur = (inhale ? 0.42 : 0.5) * (1 - eff * 0.42);
      const f0 = inhale ? 430 : 620;
      const f1 = inhale ? 900 : 320;
      const s = g.src('pink', t, dur, 0.9 + rng() * 0.2);
      const bp = g.filter('bandpass', f0, 1.1 + eff * 0.9);
      const hp = g.filter('highpass', 220, 0.7);
      const gn = g.gain(0);
      g.chain(s, hp, bp, gn).connect(v.input);
      g.sweep(bp.frequency, t, f0, f1, dur * 0.85);
      // a hint of voiced rasp once the player is really working
      if (eff > 0.55) {
        const o = g.osc('sine', t, dur, (inhale ? 118 : 96) * (0.9 + rng() * 0.2));
        const og = g.gain(0);
        o.connect(og); og.connect(v.input);
        g.ahr(og.gain, t, 0.06 * (eff - 0.5) * 2, dur * 0.3, dur * 0.2, dur * 0.5);
      }
      return g.ahr(gn.gain, t, 0.16 + eff * 0.5, dur * 0.35, dur * 0.15, dur * 0.5);
    },
  });

  /* ---- weapons ---- */
  for (const [name, cfg] of Object.entries(GUNS)) {
    def(`weapon.${name}`, {
      priority: 9, gain: 0.95, send: 0.55,
      build: (g, v, p) => gunshot(g, v, p, cfg),
    });
  }
  def('weapon.energy', { priority: 9, gain: 0.9, send: 0.5, build: energyShot });

  def('weapon.crack', {
    priority: 8, gain: 0.7, send: 0.7,
    build(g, v, p) {
      const { t, rng } = p;
      // An N-wave: two shocks a fraction of a millisecond apart.
      let e = burst(g, v.input, t, { dur: 0.0022, peak: 1.0, type: 'highpass', freq: 2600, attack: 0.00015 });
      e = Math.max(e, burst(g, v.input, t + 0.0016, { dur: 0.0035, peak: 0.55, type: 'highpass', freq: 1500, attack: 0.0002 }));
      e = Math.max(e, burst(g, v.input, t + 0.004, {
        dur: 0.10, peak: 0.22, freq: 4200, q: 1.4, sweepTo: 800, attack: 0.002, rate: 1 + rng() * 0.3,
      }));
      return e;
    },
  });

  def('weapon.dryfire', {
    priority: 7, gain: 0.7, send: 0.2,
    build: (g, v, p) => mech(g, v.input, p.t, { freq: 3600, q: 10, dur: 0.02, peak: 0.6, ring: 0.05 }),
  });

  def('weapon.switch', {
    priority: 7, gain: 0.7, send: 0.2,
    build(g, v, p) {
      const { t, rng } = p;
      let e = cloth(g, v.input, t, { peak: 0.2, dur: 0.14, rng });
      e = Math.max(e, mech(g, v.input, t + 0.06, { freq: 1700, q: 6, dur: 0.05, peak: 0.4, ring: 0.06 }));
      e = Math.max(e, 0.14 + mech(g, v.input, t + 0.14, { freq: 3000, q: 9, dur: 0.03, peak: 0.34, ring: 0.05 }));
      return e;
    },
  });

  def('weapon.reload', {
    priority: 8, gain: 0.8, send: 0.25,
    build(g, v, p) {
      const { t, rng } = p;
      const j = () => (rng() - 0.5) * 0.02;
      const d = v.input;
      let e = 0;
      const at = (off, fn) => { e = Math.max(e, off + fn(t + off)); };
      // mag release
      at(0, (x) => mech(g, d, x, { freq: 2700, q: 11, dur: 0.022, peak: 0.5, ring: 0.04 }));
      // magazine slides out
      at(0.07 + j(), (x) => burst(g, d, x, {
        dur: 0.15, peak: 0.28, freq: 1900, q: 2.4, sweepTo: 700, attack: 0.004, kind: 'pink',
      }));
      at(0.19 + j(), (x) => mech(g, d, x, { freq: 1400, q: 7, dur: 0.04, peak: 0.24, ring: 0.05 }));
      // fresh mag in
      at(0.44 + j(), (x) => burst(g, d, x, {
        dur: 0.09, peak: 0.24, freq: 1500, q: 1.8, sweepTo: 2600, attack: 0.006, kind: 'pink',
      }));
      at(0.56 + j(), (x) => {
        const a = mech(g, d, x, { freq: 900, q: 4, dur: 0.055, peak: 0.55, ring: 0.07 });
        return Math.max(a, swoop(g, d, x, 150, 70, { dur: 0.07, peak: 0.3 }));
      });
      at(0.68 + j(), (x) => mech(g, d, x, { freq: 2200, q: 9, dur: 0.025, peak: 0.3, ring: 0.05 }));
      // slide/bolt: pull then release
      at(0.92 + j(), (x) => burst(g, d, x, { dur: 0.08, peak: 0.3, freq: 2600, q: 3, sweepTo: 1300, attack: 0.003 }));
      at(1.03 + j(), (x) => mech(g, d, x, { freq: 3200, q: 10, dur: 0.035, peak: 0.62, ring: 0.09 }));
      at(1.06 + j(), (x) => swoop(g, d, x, 210, 95, { dur: 0.06, peak: 0.26 }));
      at(0.02, (x) => cloth(g, d, x, { peak: 0.12, dur: 0.3, rng }));
      return e;
    },
  });

  def('weapon.shell', {
    priority: 2, gain: 0.5, send: 0.3,
    build(g, v, p) {
      const { t, rng } = p;
      let e = 0;
      const n = 2 + ((rng() * 2) | 0);
      for (let i = 0; i < n; i++) {
        const off = 0.28 + i * (0.06 + rng() * 0.07);
        e = Math.max(e, off + resonate(g, v.input, t + off, 3200 + rng() * 3600, {
          q: 26, dur: 0.06 + rng() * 0.05, peak: 0.22 / (1 + i),
        }));
        e = Math.max(e, off + burst(g, v.input, t + off, {
          dur: 0.01, peak: 0.14 / (1 + i), type: 'highpass', freq: 5200,
        }));
      }
      return e;
    },
  });

  /* ---- impacts ---- */
  for (const [name, fn] of Object.entries(IMPACTS)) {
    def(`impact.${name}`, {
      priority: 6, gain: 0.8, send: 0.4,
      build: (g, v, p) => fn(g, v.input, p.t, p.rng),
    });
  }

  /* ---- UI ---- */
  const ui = (name, gain, build) => def(name, { bus: 'ui', spatial: false, priority: 9, gain, send: 0.05, build });

  ui('ui.hover', 0.5, (g, v, p) => {
    const out = uiOut(g, v, 0.18);
    const e = Math.max(uiTone(g, out, p.t, 22, { dur: 0.06, peak: 0.22, attack: 0.001 }), uiTick(g, out, p.t, 0.08));
    return e + 0.3;
  });
  ui('ui.tick', 0.45, (g, v, p) => {
    const out = uiOut(g, v, 0.12);
    return Math.max(uiTone(g, out, p.t, 19, { dur: 0.035, peak: 0.24, attack: 0.0008 }), uiTick(g, out, p.t, 0.1)) + 0.25;
  });
  ui('ui.select', 0.6, (g, v, p) => {
    const out = uiOut(g, v, 0.22);
    let e = uiTone(g, out, p.t, 12, { dur: 0.09, peak: 0.34, attack: 0.001 });
    e = Math.max(e, uiTick(g, out, p.t, 0.16));
    return e + 0.35;
  });
  ui('ui.confirm', 0.75, (g, v, p) => {
    const out = uiOut(g, v, 0.3);
    let e = uiTone(g, out, p.t, 12, { dur: 0.16, peak: 0.34 });
    e = Math.max(e, 0.055 + uiTone(g, out, p.t + 0.055, 19, { dur: 0.34, peak: 0.30 }));
    e = Math.max(e, 0.055 + uiTone(g, out, p.t + 0.055, 24, { dur: 0.3, peak: 0.13, detune: 0.001 }));
    e = Math.max(e, uiTick(g, out, p.t, 0.14));
    return e + 0.45;
  });
  ui('ui.back', 0.65, (g, v, p) => {
    const out = uiOut(g, v, 0.26);
    let e = uiTone(g, out, p.t, 19, { dur: 0.1, peak: 0.28 });
    e = Math.max(e, 0.05 + uiTone(g, out, p.t + 0.05, 10, { dur: 0.26, peak: 0.3 }));
    e = Math.max(e, uiTick(g, out, p.t, 0.1));
    return e + 0.4;
  });
  ui('ui.open', 0.85, (g, v, p) => {
    const out = uiOut(g, v, 0.32);
    const t = p.t;
    let e = burst(g, out, t, { kind: 'pink', dur: 0.3, peak: 0.24, freq: 320, q: 1.6, sweepTo: 5200, attack: 0.02 });
    e = Math.max(e, swoop(g, out, t, 68, 132, { dur: 0.26, peak: 0.4, attack: 0.01 }));
    for (const [i, s] of [0, 7, 15].entries()) {
      e = Math.max(e, 0.12 + i * 0.03 + uiTone(g, out, t + 0.12 + i * 0.03, s, { dur: 0.5, peak: 0.2 }));
    }
    return e + 0.5;
  });
  ui('ui.close', 0.8, (g, v, p) => {
    const out = uiOut(g, v, 0.28);
    const t = p.t;
    let e = burst(g, out, t, { kind: 'pink', dur: 0.22, peak: 0.2, freq: 4600, q: 1.6, sweepTo: 300, attack: 0.006 });
    for (const [i, s] of [15, 7, 0].entries()) {
      e = Math.max(e, 0.02 + i * 0.03 + uiTone(g, out, t + 0.02 + i * 0.03, s, { dur: 0.3, peak: 0.2 }));
    }
    e = Math.max(e, swoop(g, out, t, 120, 54, { dur: 0.2, peak: 0.3, attack: 0.004 }));
    return e + 0.45;
  });
  ui('ui.error', 0.85, (g, v, p) => {
    const out = uiOut(g, v, 0.2);
    const t = p.t;
    let e = 0;
    // A tritone, gated three times — "denied" in any language.
    for (let i = 0; i < 3; i++) {
      const off = i * 0.085;
      for (const s of [3, 9]) {
        e = Math.max(e, off + uiTone(g, out, t + off, s, {
          dur: 0.055, peak: 0.26, wave: 'hollow', attack: 0.001,
        }));
      }
    }
    e = Math.max(e, burst(g, out, t, { dur: 0.24, peak: 0.14, freq: 220, q: 1.0, sweepTo: 110, attack: 0.002 }));
    return e + 0.4;
  });
  ui('ui.alert', 0.9, (g, v, p) => {
    const out = uiOut(g, v, 0.24);
    const t = p.t;
    let e = 0;
    for (let i = 0; i < 2; i++) {
      const off = i * 0.19;
      e = Math.max(e, off + uiTone(g, out, t + off, 3, { dur: 0.16, peak: 0.3, wave: 'hollow' }));
      e = Math.max(e, off + uiTone(g, out, t + off, 4, { dur: 0.16, peak: 0.18, wave: 'hollow' }));
    }
    e = Math.max(e, swoop(g, out, t, 90, 62, { dur: 0.4, peak: 0.3, attack: 0.006 }));
    return e + 0.45;
  });
  ui('ui.notify', 0.7, (g, v, p) => {
    const out = uiOut(g, v, 0.34);
    const t = p.t;
    let e = uiTick(g, out, t, 0.12);
    for (const [i, s] of [12, 15, 22].entries()) {
      e = Math.max(e, i * 0.075 + uiTone(g, out, t + i * 0.075, s, { dur: 0.28 + i * 0.1, peak: 0.24 }));
    }
    return e + 0.5;
  });
  ui('ui.levelup', 1.0, (g, v, p) => {
    const out = uiOut(g, v, 0.36);
    const t = p.t;
    let e = 0;
    for (const [i, s] of [0, 7, 12, 19, 24].entries()) {
      e = Math.max(e, i * 0.07 + uiTone(g, out, t + i * 0.07, s, { dur: 0.5 + i * 0.12, peak: 0.24 }));
    }
    // pad swell underneath
    const o1 = g.osc('softsaw', t, 1.2, UI_ROOT * 0.5);
    const o2 = g.osc('softsaw', t, 1.2, UI_ROOT * 0.5 * 1.005);
    const lp = g.filter('lowpass', 700, 1.2);
    const gn = g.gain(0);
    o1.connect(lp); o2.connect(lp); g.chain(lp, gn).connect(out);
    g.sweep(lp.frequency, t, 500, 3000, 0.7);
    e = Math.max(e, g.ahr(gn.gain, t, 0.14, 0.4, 0.2, 0.6));
    return e + 0.6;
  });
  ui('ui.scan', 0.8, (g, v, p) => {
    const out = uiOut(g, v, 0.3);
    const t = p.t;
    // rising resonant sweep with a scanner tremolo
    const s = g.src('white', t, 0.95);
    const bp = g.filter('bandpass', 380, 5);
    const trem = g.gain(0.55);
    const lfo = g.osc('sine', t, 1.0, 13);
    const lfoG = g.gain(0.45);
    lfo.connect(lfoG); lfoG.connect(trem.gain);
    const gn = g.gain(0);
    g.chain(s, bp, trem, gn).connect(out);
    g.sweep(bp.frequency, t, 380, 5200, 0.85);
    let e = g.ahr(gn.gain, t, 0.34, 0.12, 0.5, 0.35);
    const o = g.osc('sine', t, 0.9, 400);
    const og = g.gain(0);
    o.connect(og); og.connect(out);
    g.sweep(o.frequency, t, 400, 2400, 0.85);
    e = Math.max(e, g.ahr(og.gain, t, 0.1, 0.15, 0.45, 0.3));
    e = Math.max(e, 0.86 + uiTone(g, out, t + 0.86, 24, { dur: 0.5, peak: 0.3 }));
    return e + 0.5;
  });
  ui('ui.quickhack', 1.0, (g, v, p) => {
    const out = uiOut(g, v, 0.34);
    const t = p.t;
    const rng = p.rng;
    let e = 0;
    // Stepped data burst: quantised random walk over the UI scale.
    let idx = 2;
    const steps = 9 + ((rng() * 4) | 0);
    for (let i = 0; i < steps; i++) {
      idx = Math.max(0, Math.min(UI_SCALE.length - 1, idx + ((rng() * 3) | 0) - 1));
      const off = i * 0.052;
      e = Math.max(e, off + uiTone(g, out, t + off, UI_SCALE[idx] + 12, {
        dur: 0.045, peak: 0.2, wave: 'hollow', attack: 0.0008,
      }));
      if (rng() < 0.4) {
        e = Math.max(e, off + burst(g, out, t + off, {
          dur: 0.02, peak: 0.1, freq: 3000 + rng() * 4000, q: 5,
        }));
      }
    }
    const res = steps * 0.052 + 0.06;
    // resolution chord
    for (const [i, s] of [0, 7, 12, 15].entries()) {
      e = Math.max(e, res + uiTone(g, out, t + res, s, { dur: 0.6, peak: 0.2, detune: i * 0.0008 }));
    }
    e = Math.max(e, res + swoop(g, out, t + res, 110, 55, { dur: 0.4, peak: 0.34, attack: 0.004 }));
    return e + 0.55;
  });

  /* ---- ambient one-shots ---- */
  def('amb.siren', {
    bus: 'ambience', priority: 4, gain: 0.5, send: 0.85, ref: 45, rolloff: 0.8,
    build(g, v, p) {
      const { t, rng } = p;
      const dur = 4.5 + rng() * 3;
      const base = 620 + rng() * 220;
      const o = g.osc('softsaw', t, dur, base);
      // Wail: a slow triangle LFO on pitch, plus a whole-shot doppler drift.
      const lfo = g.osc('triangle', t, dur, 0.34 + rng() * 0.2);
      const lfoG = g.gain(base * 0.42);
      lfo.connect(lfoG); lfoG.connect(o.frequency);
      const bp = g.filter('bandpass', base * 1.4, 1.6);
      const lp = g.filter('lowpass', 1500, 0.8);
      const gn = g.gain(0);
      g.chain(o, bp, lp, gn).connect(v.input);
      // Slow drift over the whole pass reads as a vehicle actually moving.
      g.sweep(o.frequency, t, base, base * (0.86 + rng() * 0.3), dur);
      return g.ahr(gn.gain, t, 0.5, dur * 0.35, dur * 0.15, dur * 0.5);
    },
  });

  def('amb.rumbleimpact', {
    bus: 'ambience', priority: 4, gain: 0.7, send: 0.9, ref: 40, rolloff: 0.75,
    build(g, v, p) {
      const { t, rng } = p;
      const dur = 1.6 + rng() * 1.4;
      let e = burst(g, v.input, t, {
        kind: 'brown', dur, peak: 0.62, type: 'lowpass', freq: 150, q: 1.4,
        sweepTo: 45, attack: 0.05, rate: 0.6 + rng() * 0.4,
      });
      e = Math.max(e, burst(g, v.input, t, { dur: 0.2, peak: 0.22, freq: 430, q: 1.0, sweepTo: 120, attack: 0.004 }));
      e = Math.max(e, swoop(g, v.input, t, 52, 28, { dur: dur * 0.8, peak: 0.35, attack: 0.03 }));
      return e;
    },
  });

  def('amb.drip', {
    bus: 'ambience', priority: 2, gain: 0.45, send: 0.7,
    build(g, v, p) {
      const { t, rng } = p;
      const f = 1100 + rng() * 1600;
      let e = swoop(g, v.input, t, f, f * 2.1, { dur: 0.05 + rng() * 0.04, peak: 0.4, attack: 0.0008, bend: 0.7 });
      e = Math.max(e, burst(g, v.input, t, { dur: 0.008, peak: 0.16, type: 'highpass', freq: 3600 }));
      return e;
    },
  });

  /** Indistinct distant speech: three formants over a noise excitation. */
  def('amb.voice', {
    bus: 'ambience', priority: 2, gain: 0.5, send: 0.6, ref: 5, rolloff: 1.0,
    build(g, v, p) {
      const { t, rng } = p;
      const dur = 0.35 + rng() * 0.7;
      const male = rng() < 0.55;
      const f0 = (male ? 105 : 190) * (0.85 + rng() * 0.3);
      const src = g.osc('softsaw', t, dur, f0);
      const noise = g.src('pink', t, dur, 0.8 + rng() * 0.4);
      const mix = g.gain(1);
      src.connect(mix);
      const ng = g.gain(0.22); noise.connect(ng); ng.connect(mix);
      const formants = [[520, 7], [1320, 9], [2600, 11]];
      const sum = g.gain(0);
      for (const [ff, q] of formants) {
        const bp = g.filter('bandpass', ff * (male ? 0.9 : 1.15) * (0.85 + rng() * 0.3), q);
        const bg = g.gain(1 / q ** 0.5);
        mix.connect(bp); bp.connect(bg); bg.connect(sum);
        // vowel movement
        g.sweep(bp.frequency, t, bp.frequency.value, bp.frequency.value * (0.7 + rng() * 0.7), dur * 0.8);
      }
      const lp = g.filter('lowpass', 2600, 0.8);
      g.chain(sum, lp).connect(v.input);
      g.sweep(src.frequency, t, f0, f0 * (0.8 + rng() * 0.45), dur);
      // syllabic amplitude, not a flat blob
      const syl = 2 + ((rng() * 3) | 0);
      let e = 0;
      for (let i = 0; i < syl; i++) {
        const off = (i * dur) / syl;
        const w = (dur / syl) * 0.85;
        e = Math.max(e, off + g.ahr(sum.gain, t + off, 0.5 + rng() * 0.5, w * 0.25, w * 0.35, w * 0.4));
      }
      return Math.max(e, dur);
    },
  });

  def('amb.neonbuzz', {
    bus: 'ambience', priority: 2, gain: 0.4, send: 0.4,
    build(g, v, p) {
      const { t, rng } = p;
      const dur = 0.25 + rng() * 0.6;
      const o = g.osc('hollow', t, dur, 118 + rng() * 6);
      const hp = g.filter('highpass', 900, 0.8);
      const bp = g.filter('bandpass', 2400 + rng() * 1800, 3);
      const gate = g.gain(0);
      g.chain(o, hp, bp, gate).connect(v.input);
      // stutter gate — a dying tube
      let e = 0;
      let x = 0;
      while (x < dur) {
        const on = 0.01 + rng() * 0.05;
        g.ahr(gate.gain, t + x, 0.35 + rng() * 0.4, 0.002, on, 0.006);
        x += on + 0.01 + rng() * 0.07;
        e = x;
      }
      e = Math.max(e, burst(g, v.input, t, { dur: 0.01, peak: 0.2, type: 'highpass', freq: 5200 }));
      return Math.max(e, dur);
    },
  });

  def('amb.carpass', {
    bus: 'ambience', priority: 3, gain: 0.6, send: 0.5, ref: 12, rolloff: 0.9,
    build(g, v, p) {
      const { t, rng } = p;
      const dur = 2.2 + rng() * 1.6;
      // engine
      const o = g.osc('softsaw', t, dur, 78 + rng() * 34);
      const lp = g.filter('lowpass', 420, 2.2);
      const og = g.gain(0);
      g.chain(o, lp, og).connect(v.input);
      g.sweep(o.frequency, t, (78 + rng() * 34) * 1.12, (78 + rng() * 34) * 0.82, dur);
      let e = g.ahr(og.gain, t, 0.4, dur * 0.42, dur * 0.06, dur * 0.5);
      // tyre spray on wet asphalt — the loudest part of a car in the rain
      const s = g.src('white', t, dur, 0.9 + rng() * 0.3);
      const bp = g.filter('bandpass', 1400, 0.9);
      const sg = g.gain(0);
      g.chain(s, bp, sg).connect(v.input);
      g.sweep(bp.frequency, t, 900, 2400, dur * 0.5);
      e = Math.max(e, g.ahr(sg.gain, t, 0.34 * (0.4 + (p.wet ?? 0.8)), dur * 0.45, dur * 0.05, dur * 0.5));
      return e;
    },
  });

  /* ---- music percussion (played by Music.js, on the music bus) ---- */
  const perc = (name, gain, build) => def(name, { bus: 'music', spatial: false, priority: 4, gain, send: 0.12, build });

  perc('mus.kick', 1.0, (g, v, p) => {
    const t = p.t;
    let e = swoop(g, v.input, t, 155 * p.pitch, 44 * p.pitch, { dur: 0.34, peak: 0.9, attack: 0.001, bend: 0.16 });
    e = Math.max(e, burst(g, v.input, t, { dur: 0.006, peak: 0.3, type: 'highpass', freq: 1800 }));
    return e;
  });
  perc('mus.snare', 0.8, (g, v, p) => {
    const t = p.t;
    let e = burst(g, v.input, t, { dur: 0.16, peak: 0.55, freq: 1900, q: 0.9, attack: 0.0006 });
    e = Math.max(e, burst(g, v.input, t, { dur: 0.05, peak: 0.3, type: 'highpass', freq: 6000, attack: 0.0004 }));
    e = Math.max(e, swoop(g, v.input, t, 210, 150, { dur: 0.09, peak: 0.35, attack: 0.001 }));
    return e;
  });
  perc('mus.clap', 0.75, (g, v, p) => {
    const t = p.t;
    let e = 0;
    for (let i = 0; i < 3; i++) {
      e = Math.max(e, i * 0.009 + burst(g, v.input, t + i * 0.009, {
        dur: 0.02, peak: 0.4, freq: 1500, q: 1.4, attack: 0.0004,
      }));
    }
    e = Math.max(e, 0.02 + burst(g, v.input, t + 0.02, { dur: 0.19, peak: 0.3, freq: 1250, q: 1.1, attack: 0.002 }));
    return e;
  });
  perc('mus.hat', 0.55, (g, v, p) => burst(g, v.input, p.t, {
    dur: 0.032, peak: 0.4, type: 'highpass', freq: 8200, attack: 0.0004, rate: p.pitch,
  }));
  perc('mus.openhat', 0.5, (g, v, p) => burst(g, v.input, p.t, {
    dur: 0.24, peak: 0.32, type: 'highpass', freq: 7000, attack: 0.0006, rate: p.pitch,
  }));
  perc('mus.rim', 0.5, (g, v, p) => mech(g, v.input, p.t, { freq: 2300, q: 14, dur: 0.02, peak: 0.4, ring: 0.05 }));
  perc('mus.noise', 0.5, (g, v, p) => burst(g, v.input, p.t, {
    kind: 'pink', dur: 0.5, peak: 0.22, freq: 900, q: 0.8, sweepTo: 6000, attack: 0.3,
  }));

  /* ---- music: tonal voices. Frequencies arrive via params from Music.js ---- */
  const tonal = (name, gain, build) => def(name, { bus: 'music', spatial: false, priority: 3, gain, send: 0.1, build });

  tonal('mus.bass', 0.9, (g, v, p) => {
    const t = p.t;
    const f = p.freq ?? 55;
    const dur = p.dur ?? 0.2;
    const cut = p.cutoff ?? 900;
    const lp = g.filter('lowpass', cut, 2.6);
    const gn = g.gain(0);
    for (const [d, gv] of [[1, 0.3], [1.007, 0.3]]) {
      const o = g.osc('sawtooth', t, dur, f * d);
      const og = g.gain(gv);
      o.connect(og); og.connect(lp);
    }
    // A sine on the fundamental — saws alone leave nothing under 80 Hz once
    // the resonant lowpass has done its work.
    const sub = g.osc('sine', t, dur, f);
    const sg = g.gain(0.4); sub.connect(sg); sg.connect(gn);
    g.chain(lp, gn).connect(v.input);
    g.sweep(lp.frequency, t, cut * 2.6, cut * 0.65, dur * 0.55);
    return g.ad(gn.gain, t, 0.55, 0.005, dur);
  });

  tonal('mus.arp', 0.7, (g, v, p) => {
    const t = p.t;
    const f = p.freq ?? 440;
    const dur = p.dur ?? 0.16;
    const o1 = g.osc('hollow', t, dur, f);
    const o2 = g.osc('triangle', t, dur, f * 2.003);
    const bp = g.filter('bandpass', f * 2.2, 1.4);
    const gn = g.gain(0);
    o1.connect(bp);
    const g2 = g.gain(0.35); o2.connect(g2); g2.connect(bp);
    g.chain(bp, gn).connect(v.input);
    g.sweep(bp.frequency, t, f * 5, f * 1.4, dur * 0.6);
    return g.ad(gn.gain, t, 0.3, 0.003, dur);
  });

  tonal('mus.stab', 0.85, (g, v, p) => {
    const t = p.t;
    const dur = p.dur ?? 0.5;
    const cut = p.cutoff ?? 1600;
    const lp = g.filter('lowpass', cut, 3);
    const gn = g.gain(0);
    for (const f of (p.freqs ?? [220, 262, 330])) {
      for (const d of [0.996, 1.004]) {
        const o = g.osc('softsaw', t, dur, f * d);
        const og = g.gain(0.17);
        o.connect(og); og.connect(lp);
      }
    }
    g.chain(lp, gn).connect(v.input);
    g.sweep(lp.frequency, t, cut * 3, cut * 0.6, dur * 0.5);
    return g.ad(gn.gain, t, 0.34, 0.006, dur);
  });

  tonal('mus.lead', 0.8, (g, v, p) => {
    const t = p.t;
    const f = p.freq ?? 440;
    const dur = p.dur ?? 0.5;
    const o1 = g.osc('softsaw', t, dur, f);
    const o2 = g.osc('softsaw', t, dur, f * 1.011);
    const lp = g.filter('lowpass', f * 3, 2.2);
    const gn = g.gain(0);
    const ig = g.gain(0.4);
    o1.connect(ig); o2.connect(ig); ig.connect(lp);
    g.chain(lp, gn).connect(v.input);
    const vib = g.osc('sine', t, dur, 5.2);
    const vg = g.gain(f * 0.008);
    vib.connect(vg); vg.connect(o1.frequency); vg.connect(o2.frequency);
    g.sweep(lp.frequency, t, f * 6, f * 2, dur * 0.7);
    return g.ahr(gn.gain, t, 0.3, Math.min(0.06, dur * 0.2), dur * 0.4, dur * 0.5);
  });

  return bank;
}

export { SURFACES, UI_ROOT, UI_SCALE };
