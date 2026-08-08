/**
 * Small offline analysis helpers used by `ctx.audio.measure()` and the
 * `tools/audio-check.mjs` harness. Kept out of the realtime path entirely.
 */

/** In-place iterative radix-2 FFT. `re`/`im` must be power-of-two length. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const BANDS = [
  ['sub', 20, 80],
  ['low', 80, 300],
  ['mid', 300, 1500],
  ['high', 1500, 6000],
  ['air', 6000, 20000],
];

/**
 * @param {AudioBuffer} buf
 * @returns {{peak:number, rms:number, rmsDb:number, peakDb:number,
 *            centroid:number, bands:Record<string,number>, nonSilentRatio:number,
 *            durationS:number, channels:number}}
 */
export function analyzeBuffer(buf) {
  const n = buf.length;
  const ch = buf.numberOfChannels;
  const mono = new Float32Array(n);
  for (let c = 0; c < ch; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / ch;
  }

  let peak = 0, sum = 0, loud = 0, loudIdx = 0, nonSilent = 0;
  const win = Math.max(1, Math.floor(buf.sampleRate * 0.01));
  let running = 0;
  for (let i = 0; i < n; i++) {
    const v = mono[i];
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    if (a > 1e-4) nonSilent++;
    sum += v * v;
    running += v * v;
    if (i >= win) running -= mono[i - win] * mono[i - win];
    if (running > loud) { loud = running; loudIdx = i; }
  }
  const rms = Math.sqrt(sum / n);

  // Spectrum around the loudest window.
  const N = 4096;
  const start = Math.max(0, Math.min(n - N, loudIdx - (N >> 1)));
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
    re[i] = (start + i < n ? mono[start + i] : 0) * w;
  }
  fft(re, im);

  const bands = {};
  for (const [name] of BANDS) bands[name] = 0;
  let num = 0, den = 0, total = 0;
  const binHz = buf.sampleRate / N;
  for (let k = 1; k < N / 2; k++) {
    const mag = Math.hypot(re[k], im[k]);
    const f = k * binHz;
    num += f * mag;
    den += mag;
    total += mag;
    for (const [name, lo, hi] of BANDS) {
      if (f >= lo && f < hi) { bands[name] += mag; break; }
    }
  }
  for (const [name] of BANDS) bands[name] = total > 0 ? bands[name] / total : 0;

  const db = (v) => (v > 1e-7 ? 20 * Math.log10(v) : -140);
  return {
    peak, rms,
    peakDb: db(peak),
    rmsDb: db(rms),
    centroid: den > 0 ? num / den : 0,
    bands,
    nonSilentRatio: nonSilent / n,
    durationS: buf.duration,
    channels: ch,
  };
}

/** Stereo width estimate: 0 = mono, 1 = fully decorrelated. */
export function stereoWidth(buf) {
  if (buf.numberOfChannels < 2) return 0;
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);
  let ms = 0, ss = 0;
  for (let i = 0; i < L.length; i++) {
    const m = (L[i] + R[i]) * 0.5;
    const s = (L[i] - R[i]) * 0.5;
    ms += m * m; ss += s * s;
  }
  return ms + ss > 0 ? ss / (ms + ss) : 0;
}

/** RT60-ish estimate from an impulse response's backward energy integral. */
export function decayTime(buf, dropDb = 40) {
  const d = buf.getChannelData(0);
  const n = d.length;
  const cum = new Float64Array(n + 1);
  for (let i = n - 1; i >= 0; i--) cum[i] = cum[i + 1] + d[i] * d[i];
  if (cum[0] <= 0) return 0;
  const ref = cum[0];
  let t5 = 0, tX = 0;
  for (let i = 0; i < n; i++) {
    const db = 10 * Math.log10(Math.max(1e-20, cum[i] / ref));
    if (t5 === 0 && db <= -5) t5 = i;
    if (db <= -(5 + dropDb)) { tX = i; break; }
  }
  if (!tX) return buf.duration;
  return ((tX - t5) / buf.sampleRate) * (60 / dropDb);
}
