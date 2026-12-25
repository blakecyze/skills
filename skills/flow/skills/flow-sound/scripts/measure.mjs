// Turns samples into numbers a reader can act on. Spectral figures use K-weighting, the ear model from ITU-R BS.1770.

const dB = x => 10 * Math.log10(Math.max(x, 1e-14));
const sum = (a, from = 0, to = a.length) => { let s = 0; for (let i = from; i < to; i++) s += a[i]; return s; };

const tables = new Map();
function turns(size) {
  if (!tables.has(size)) tables.set(size, [Math.cos, Math.sin].map(f => Float64Array.from({ length: Math.abs(size) / 2 }, (_, k) => f(2 * Math.PI * k / size))));
  return tables.get(size);
}

/** In-place FFT; the inverse is unscaled. */
export function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, [cos, sin] = turns(inverse ? size : -size);
    for (let i = 0; i < n; i += size) for (let k = 0; k < half; k++) {
      const a = i + k, b = a + half, x = re[b] * cos[k] - im[b] * sin[k], y = re[b] * sin[k] + im[b] * cos[k];
      re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
    }
  }
}
export const powerOfTwo = n => 2 ** Math.ceil(Math.log2(n));

function biquad(x, [b0, b1, b2, a1, a2]) {
  const y = new Float64Array(x.length);
  for (let n = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0; n < x.length; n++) {
    y[n] = b0 * x[n] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[n]; y2 = y1; y1 = y[n];
  }
  return y;
}
function kWeight(x, rate) {
  let k = Math.tan(Math.PI * 1681.974450955533 / rate), q = 0.7071752369554196, a0 = 1 + k / q + k * k;
  const vh = 10 ** (3.999843853973347 / 20), vb = vh ** 0.4996667741545416;
  const shelf = [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0];
  k = Math.tan(Math.PI * 38.13547087602444 / rate); q = 0.5003270373238773; a0 = 1 + k / q + k * k;
  return biquad(biquad(x, shelf), [1, -2, 1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]);
}

/** Loudest 400 ms, as EBU R128 momentary loudness. `power` is weighted energy per sample. */
function momentary(power, rate) {
  const span = Math.round(rate * 0.4);
  let run = 0, best = 0;
  for (let n = 0; n < power.length; n++) { run += power[n] - (n >= span ? power[n - span] : 0); if (run > best) best = run; }
  return -0.691 + dB(best / span);
}
export const loudness = (channels, rate) => {
  const power = new Float64Array(channels[0].length);
  // A mono file plays from both speakers.
  for (const c of channels.length > 1 ? channels : [channels[0], channels[0]]) kWeight(c, rate).forEach((v, n) => { power[n] += v * v; });
  return momentary(power, rate);
};

export function measure(channels, rate, { loop = false } = {}) {
  const [L, R = L] = channels, length = L.length;
  let peak = 0, flat = 0, offset = 0;
  for (const c of channels) {
    let run = 0;
    for (const v of c) { const a = Math.abs(v); if (a > peak) peak = a; run = a >= 0.999 ? run + 1 : 0; if (run > flat) flat = run; }
    offset = Math.max(offset, Math.abs(sum(c) / length));
  }
  if (!(peak > 1e-5)) return { silent: true, ms: length / rate * 1000 };

  const kl = kWeight(L, rate), kr = L === R ? kl : kWeight(R, rate), power = new Float64Array(length);
  for (let n = 0; n < length; n++) power[n] = kl[n] ** 2 + kr[n] ** 2;

  // Level through time in 1 ms steps, smoothed over 3 ms.
  const step = rate / 1000, count = Math.max(1, Math.ceil(length / step)), level = new Float64Array(count);
  for (let i = 0; i < count; i++) { const a = Math.max(0, Math.round((i - 1) * step)), b = Math.min(length, Math.round((i + 2) * step)); level[i] = sum(power, a, b) / (3 * step); }
  const top = level.reduce((m, v) => Math.max(m, v), 0), at = level.indexOf(top);
  const first = level.findIndex(v => v > top * 1e-2);
  let last = count - 1;
  while (last > first && level[last] < Math.max(top * 1e-4, 1e-8)) last--;
  // Attack from the samples themselves: 10% to 90% of the first swell, so a later, louder note does not count as attack.
  const envelope = new Float64Array(length), release = Math.exp(-1 / (rate * 0.0015)), ahead = Math.round(rate * 0.006);
  let summit = 0, crest = 0, lead = 0, seen = 0;
  for (let n = 0, e = 0; n < length; n++) { envelope[n] = e = Math.max(Math.abs(kl[n]), Math.abs(kr[n]), e * release); if (e > summit) summit = e; }
  while (envelope[crest] < summit * 0.35) crest++;
  for (let n = crest; n < Math.min(length, crest + ahead); n++) if (envelope[n] > envelope[crest]) crest = n;
  while (envelope[lead] < envelope[crest] * 0.1) lead++;
  seen = lead; while (envelope[seen] < envelope[crest] * 0.9) seen++;

  const size = Math.min(2 ** 17, powerOfTwo(Math.max(length, 8192))), half = size / 2, hz = rate / size;
  const spectrum = new Float64Array(half);
  const from = length > size ? Math.max(0, Math.min(length - size, Math.round(at * step) - size / 8)) : 0, used = Math.min(size, length - from);
  for (const c of L === R ? [kl] : [kl, kr]) {
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let n = 0; n < used; n++) re[n] = c[from + n] * (loop || length > size ? 0.5 - 0.5 * Math.cos(2 * Math.PI * n / used) : 1);
    fft(re, im);
    for (let i = 1; i < half; i++) spectrum[i] += re[i] ** 2 + im[i] ** 2;
  }
  const running = new Float64Array(half + 1);
  for (let i = 0; i < half; i++) running[i + 1] = running[i] + spectrum[i];
  const total = running[half], bin = f => Math.max(0, Math.min(half, Math.round(f / hz)));
  const share = (lo, hi) => (running[bin(hi)] - running[bin(lo)]) / total;
  const centre = Math.exp(spectrum.reduce((s, v, i) => i && i * hz > 20 ? s + v * Math.log(i * hz) : s, 0) / Math.max(1e-30, total - running[bin(20)]));

  // Pitched share: energy inside the six strongest bands, each a quarter-tone either side. Ringing partials are narrower
  // than that; noise and very short taps spread far wider.
  const taken = new Uint8Array(half), partials = [];
  for (let k = 0; k < 6; k++) {
    let best = 0, where = 0;
    for (let i = bin(60); i < half; i++) {
      if (taken[i]) continue;
      const a = Math.floor(i / 1.029), b = Math.min(half, Math.ceil(i * 1.029) + 1), e = running[b] - running[a];
      if (e > best && spectrum[i] > 0 && !taken[a] && !taken[b - 1]) { best = e; where = i; }
    }
    if (!where) break;
    taken.fill(1, Math.floor(where / 1.029), Math.ceil(where * 1.029) + 1);
    partials.push({ hz: where * hz, share: best / total });
  }
  const pitched = sum(partials.map(p => p.share)), main = partials[0].hz;

  return {
    ms: length / rate * 1000, peak: 20 * Math.log10(peak), loudness: momentary(power, rate), attack: (seen - lead) / rate * 1000,
    start: first, length: last - first + 1, centre, harsh: share(2000, 5000), pitched, main, bare: share(main / 1.12, main * 1.12),
    phone: phoneLoss(running, total, hz), clicks: loop ? seamClick(channels) : clicks(channels, rate, peak), offset, clipped: flat >= 3 || peak > 1,
    print: fingerprint(kl, kr, rate, first),
  };
}

/** Estimated drop on a phone: small speakers fall away steeply below about 500 Hz. */
const phoneLoss = (running, total, hz) => {
  let kept = 0;
  for (let i = 1; i < running.length - 1; i++) { const r = (i * hz / 500) ** 4; kept += (running[i + 1] - running[i]) * r / (1 + r); }
  return dB(kept / total);
};

/** Finds samples that jump while the sound around them is smooth. Silence is assumed before the start and after the end. */
function clicks(channels, rate, peak) {
  const found = new Set(), reach = Math.round(rate * 0.0015);
  for (const c of channels) {
    const size = c.length + 2 * reach, at = i => c[i - reach] ?? 0, energy = new Float64Array(size + 1), step = i => Math.abs(at(i) - at(i - 1));
    for (let i = 0; i < size; i++) energy[i + 1] = energy[i] + step(i) ** 2;
    const rms = (a, b) => Math.sqrt((energy[Math.min(size, b)] - energy[Math.max(0, a)]) / reach);
    for (let i = reach; i < size - reach + 1; i++) {
      if (step(i) > peak * 0.03 && step(i) > 8 * Math.max(rms(i - 2 - reach, i - 2), rms(i + 3, i + 3 + reach))) found.add(Math.round((i - reach) / rate * 1000));
    }
  }
  const end = Math.round(channels[0].length / rate * 1000);
  return [...found].filter((ms, i, all) => !all.slice(0, i).some(o => Math.abs(o - ms) < 3)).map(ms => (ms <= 0 ? 'start' : ms >= end - 1 ? 'end' : ms));
}
function seamClick(channels) {
  for (const c of channels) {
    const n = c.length, at = i => c[(i + n) % n], bend = i => Math.abs(at(i) - 2 * at(i - 1) + at(i - 2));
    let near = 0;
    for (let i = 4; i < 76; i++) near += bend(i) ** 2 + bend(-i) ** 2;
    if (bend(0) + bend(1) > 12 * Math.sqrt(near / 144) + 1e-5) return ['loop join'];
  }
  return [];
}

const BANDS = 24, FRAMES = 60;
/** A coarse picture of the sound, 24 bands by 10 ms, with loudness removed. Used to compare two sounds. */
function fingerprint(kl, kr, rate, first) {
  const size = 1024, hop = rate / 100, out = new Float64Array(BANDS * FRAMES);
  for (let f = 0; f < FRAMES; f++) {
    const re = new Float64Array(size), im = new Float64Array(size), from = Math.round(first * rate / 1000 + (f - 0.5) * hop);
    for (let n = 0; n < size; n++) re[n] = ((kl[from + n] ?? 0) + (kr[from + n] ?? 0)) * (0.5 - 0.5 * Math.cos(2 * Math.PI * n / size));
    fft(re, im);
    for (let i = 2; i < size / 2; i++) { const b = Math.floor(BANDS * Math.log(i * rate / size / 90) / Math.log(18000 / 90)); if (b >= 0 && b < BANDS) out[f * BANDS + b] += re[i] ** 2 + im[i] ** 2; }
  }
  const top = Math.max(...out, 1e-20);
  return out.map(v => Math.max(-40, dB(v / top)));
}
/** Average difference in dB over the parts either sound occupies. Takes of one sound sit near 2; unrelated sounds above 10. */
export function difference(a, b) {
  let s = 0, n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] > -40 || b[i] > -40) { s += Math.abs(a[i] - b[i]); n++; }
  return n ? s / n : 0;
}
