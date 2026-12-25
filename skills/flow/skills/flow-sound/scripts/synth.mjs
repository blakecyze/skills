// The synthesiser. Pure arithmetic with no imports, so the same code renders WAV files in Node and plays in a browser.
// Three voices: strike (something hit something), tone (a pitched sweep), noise (air and friction).

// Each partial is [frequency ratio, level in dB]. Ratios are the measured or calculated modes of real objects, which
// are not whole-number multiples: that is what makes glass sound like glass and not like an organ.
// `damp` is how much faster high partials die than low ones. `split` doubles each mode slightly apart, as in anything
// round, so it shimmers. `ring` is the default 60 dB decay of the lowest partial, in ms.
export const MATERIALS = {
  glass: { ring: 260, damp: 0.6, split: 0.0015, hardness: 0.75, partials: [[1, 0], [2.756, -1], [5.404, -4], [8.933, -9], [13.34, -15]] },
  bowl: { ring: 900, damp: 0.8, split: 0.0022, hardness: 0.4, partials: [[1, 0], [2.32, -6], [4.25, -11], [6.63, -17], [9.38, -23]] },
  wood: { ring: 70, damp: 0.9, hardness: 0.65, partials: [[1, 0], [2.572, -1], [4.644, -4], [6.984, -8], [9.723, -13]] },
  metal: { ring: 420, damp: 0.4, split: 0.001, hardness: 0.8, partials: [[1, -4], [1.467, -2], [1.811, -3], [2.596, 0], [4.561, -4], [4.721, -6], [5.135, -7], [5.72, -9], [8.05, -12]] },
  skin: { ring: 130, damp: 0.9, hardness: 0.35, partials: [[1, 0], [1.594, -4], [2.136, -8], [2.296, -9], [2.653, -12], [2.918, -14], [3.6, -17]] },
  felt: { ring: 55, damp: 1.7, hardness: 0.12, partials: [[1, 0], [1.9, -7], [3.1, -14]] },
};

const LOG60 = Math.log(1000);
const db = d => 10 ** (d / 20);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Small seeded random source: the same seed always gives the same sound. */
function randomFrom(seed) {
  let a = (seed * 0x9e3779b1 + 0x6d2b79f5) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A value may be one number or a list to glide through. Frequencies glide by ratio, everything else in a straight line. */
function glide(value, t, byRatio) {
  if (!Array.isArray(value)) return value;
  const at = clamp(t, 0, 1) * (value.length - 1), i = Math.min(Math.floor(at), value.length - 2), f = at - i;
  return byRatio ? value[i] * (value[i + 1] / value[i]) ** f : value[i] + (value[i + 1] - value[i]) * f;
}

const envelope = ({ attack, hold, decay }) => ms =>
  ms < attack ? 0.5 - 0.5 * Math.cos(Math.PI * ms / attack) : ms < attack + hold ? 1 : Math.exp(-LOG60 * (ms - attack - hold) / decay);

/** State-variable filter, which stays stable while its frequency moves. */
function filter(buffer, { type, freq, q = 0.7 }, glideMs, pitch, rate, wrapMs) {
  let s1 = 0, s2 = 0, a1, a2, a3, k = 1 / q;
  for (let n = 0; n < buffer.length; n++) {
    if (n % 16 === 0) {
      const ms = n / rate * 1000, g = Math.tan(Math.PI * clamp(glide(freq, (wrapMs ? ms % wrapMs : ms) / glideMs, true) * pitch, 15, rate * 0.45) / rate);
      a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
    }
    const x = buffer[n], v3 = x - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1; s2 = 2 * v2 - s2;
    buffer[n] = type === 'lowpass' ? v2 : type === 'bandpass' ? k * v1 : x - k * v1 - v2;
  }
}

/** One object being struck: a short push drives a bank of resonators. A harder striker is a shorter push, so brighter. */
function strike(layer, pitch, tone, rate, random) {
  const material = { ...MATERIALS[layer.material], ...layer.partials && { partials: layer.partials } };
  const { damp = material.damp, split = material.split ?? 0, hardness = material.hardness, decay = material.ring, contact = 0.25, width = 0.3 } = layer;
  const push = Math.max(3, Math.round(5 * 0.02 ** hardness * rate / 1000)), length = Math.ceil(push + rate * (0.012 + decay * 1.2 / 1000));
  const L = new Float32Array(length), R = new Float32Array(length);
  material.partials.forEach(([ratio, level], i) => {
    for (const side of split ? [-1, 1] : [0]) {
      const f = layer.pitch * pitch * ratio * (1 + side * split);
      const gain = db(level + (random() * 2 - 1) * tone) / (split ? 2 : 1);
      if (f > rate * 0.42) continue;
      const w = 2 * Math.PI * f / rate, r = Math.exp(-LOG60 / (decay / 1000 * ratio ** -damp * rate));
      const c = 2 * r * Math.cos(w), rr = r * r, drive = gain * Math.sin(w) * 2 / push;
      const pan = split ? side * width : (i % 2 ? 1 : -1) * (i ? width : 0), l = 1 - Math.max(0, pan), right = 1 + Math.min(0, pan);
      for (let n = 0, y1 = 0, y2 = 0; n < length; n++) {
        const y = c * y1 - rr * y2 + (n < push ? drive * (0.5 - 0.5 * Math.cos(2 * Math.PI * (n + 0.5) / push)) : 0);
        y2 = y1; y1 = y;
        L[n] += y * l; R[n] += y * right;
      }
    }
  });
  // The scuff of the two surfaces meeting: a few ms of noise, duller when the striker is soft.
  if (contact) {
    const peak = L.reduce((m, x) => Math.max(m, Math.abs(x)), 0), scuff = new Float32Array(Math.min(length, Math.ceil(rate * 0.03)));
    const env = envelope({ attack: push / rate * 500, hold: 0, decay: 7 + 14 * (1 - hardness) });
    for (let n = 0; n < scuff.length; n++) scuff[n] = (random() * 2 - 1) * env(n / rate * 1000);
    filter(scuff, { type: 'bandpass', freq: 700 * 12 ** hardness, q: 0.6 }, 1, 1, rate);
    for (let n = 0; n < scuff.length; n++) { L[n] += scuff[n] * peak * contact; R[n] += scuff[n] * peak * contact; }
  }
  return [L, R];
}

function sustained(layer, pitch, rate, random, loopMs, spanMs) {
  const { attack = 1, hold = 0, decay = 60, wave = 'sine', width = 0 } = layer;
  const shape = { attack: loopMs ? 0 : attack, hold: spanMs || hold, decay };
  const length = Math.ceil(rate * (spanMs || attack + hold + decay * 1.2) / 1000), env = envelope(shape), glideMs = layer.glide ?? (loopMs || attack + hold + decay / 4);
  const L = new Float32Array(length), R = layer.voice === 'noise' ? new Float32Array(length) : L;
  if (layer.voice === 'noise') {
    for (let n = 0; n < length; n++) {
      const e = env(n / rate * 1000), a = random() * 2 - 1, b = random() * 2 - 1;
      L[n] = a * e; R[n] = (a * (1 - width) + b * width) * e;
    }
    return [L, R, glideMs];
  }
  for (let n = 0, phase = 0; n < length; n++) {
    const ms = n / rate * 1000, f = glide(layer.pitch, (loopMs ? ms % loopMs : ms) / glideMs, true) * pitch;
    let y = Math.sin(phase);
    // A triangle built from its odd harmonics, stopping before they fold back as false tones.
    if (wave === 'triangle') for (let k = 3; k < 12 && f * k < rate * 0.42; k += 2) y += (k % 4 === 3 ? -1 : 1) * Math.sin(phase * k) / (k * k);
    L[n] = y * env(ms);
    phase += 2 * Math.PI * f / rate;
  }
  return [L, R, glideMs];
}

/** Eight feedback delays that feed each other: a small real-sounding space, with the highs dying first. */
function room([L, R], { decay, mix }, rate) {
  const size = clamp(decay / 500, 0.25, 1.4), lines = [7.13, 8.93, 10.67, 13.09, 15.73, 17.89, 20.29, 23.87].map(ms => new Float32Array(Math.round(ms * size * rate / 1000)));
  const loss = lines.map(l => Math.exp(-LOG60 * l.length / (decay / 1000 * rate))), low = new Float64Array(8), v = new Float64Array(8), at = new Int32Array(8);
  const wet = mix * Math.sqrt(1 - loss[3] ** 2) / Math.sqrt(2);
  for (let n = 0; n < L.length; n++) {
    let sumL = 0, sumR = 0;
    for (let i = 0; i < 8; i++) { low[i] += 0.55 * (lines[i][at[i]] * loss[i] - low[i]); v[i] = low[i]; i % 2 ? sumR += v[i] * (i % 4 === 1 ? 1 : -1) : sumL += v[i] * (i % 4 ? -1 : 1); }
    for (let h = 1; h < 8; h *= 2) for (let i = 0; i < 8; i++) if (!(i & h)) { const a = v[i], b = v[i + h]; v[i] = (a + b) * Math.SQRT1_2; v[i + h] = (a - b) * Math.SQRT1_2; }
    for (let i = 0; i < 8; i++) { lines[i][at[i]] = v[i] + (i % 2 ? R[n] : L[n]) * (i & 2 ? -0.5 : 0.5); at[i] = (at[i] + 1) % lines[i].length; }
    L[n] += sumL * wet * 2; R[n] += sumR * wet * 2;
  }
}

/** Renders one sound to [left, right]. Take 0 is the sound as written; every other take varies it slightly. */
export function renderSound(sound, take = 0, rate = 48000) {
  const random = randomFrom((sound.seed ?? 1) * 1009 + take), wobble = amount => (take ? (random() * 2 - 1) * amount : 0);
  const { vary = {}, loop = 0 } = sound, seam = loop ? Math.min(loop / 4, 1500) : 0, span = loop + seam;
  const basePitch = 2 ** (wobble(vary.pitch ?? 0.3) / 12), level = db((sound.gain ?? 0) + wobble(vary.level ?? 1));
  const events = [];
  for (const layer of sound.layers) {
    const { notes, spread = 0, fade = 0, every, over } = layer.repeat ?? {};
    const reach = loop ? span : over, count = Math.round((layer.repeat?.count ?? notes?.length ?? 1) * (loop && layer.repeat ? span / loop : 1));
    for (let i = 0; i < count; i++) {
      const start = (layer.delay ?? 0) + (reach && layer.repeat ? random() * reach : i ? i * every + wobble(3) : 0);
      const note = notes ? notes[reach ? Math.floor(random() * notes.length) : i % notes.length] : 0;
      const pitch = basePitch * 2 ** ((note + (random() * 2 - 1) * spread) / 12);
      const [L, R, glideMs = 1] = layer.voice === 'strike' ? strike(layer, pitch, take ? vary.tone ?? 2 : 0, rate, random)
        : sustained(layer, pitch, rate, random, layer.repeat ? 0 : loop, layer.repeat ? 0 : loop && span);
      if (layer.filter) for (const side of L === R ? [L] : [L, R]) filter(side, layer.filter, layer.filter.glide ?? glideMs, layer.voice === 'noise' ? pitch : 1, rate, loop && !layer.repeat ? loop : 0);
      let peak = 1e-9;
      for (let n = 0; n < L.length; n++) peak = Math.max(peak, Math.abs(L[n]), Math.abs(R[n]));
      // Random fade is skewed so most repeats are faint and a few stand out, as in crumpling paper or rain.
      events.push({ L, R, layer, glideMs, at: Math.round(start * rate / 1000), scale: db(-fade * Math.sqrt(random())) / peak, drift: (random() * 2 - 1) * (layer.repeat ? layer.width ?? 0 : 0) });
    }
  }
  const tail = sound.room ? sound.room.decay * 1.1 * rate / 1000 : 0;
  const length = Math.ceil(loop ? span * rate / 1000 : Math.max(...events.map(e => e.at + e.L.length)) + tail) + 64;
  let out = [new Float32Array(length), new Float32Array(length)];
  for (const { L, R, layer, glideMs, at, scale, drift } of events) {
    let l = 1, r = 1;
    for (let n = 0; n < L.length && at + n < length; n++) {
      if (n % 32 === 0) {
        const t = (loop ? n / rate * 1000 % loop : n / rate * 1000) / glideMs, pan = clamp(glide(layer.pan ?? 0, t) + drift, -1, 1), g = db(glide(layer.gain ?? 0, t)) * scale;
        l = Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2 * g; r = Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2 * g;
      }
      out[0][at + n] += L[n] * l; out[1][at + n] += R[n] * r;
    }
  }
  if (sound.room) room(out, sound.room, rate);
  for (const side of out) {
    // Remove any constant offset, which would click when the sound starts and stops.
    const keep = 1 - 2 * Math.PI * 18 / rate;
    for (let n = 0, x1 = 0, y = 0; n < length; n++) { y = side[n] - x1 + keep * y; x1 = side[n]; side[n] = y * level; }
  }
  if (loop) {
    // Fade the overrun into the opening so the join cannot be heard.
    const n1 = Math.round(loop * rate / 1000), n2 = Math.round(seam * rate / 1000);
    return out.map(side => { const s = side.slice(0, n1); for (let n = 0; n < n2; n++) { const a = n / n2 * Math.PI / 2; s[n] = side[n] * Math.sin(a) + side[n1 + n] * Math.cos(a); } return s; });
  }
  let end = length, loudest = 0;
  for (let n = 0; n < length; n++) loudest = Math.max(loudest, Math.abs(out[0][n]), Math.abs(out[1][n]));
  while (end > 1 && Math.abs(out[0][end - 1]) < loudest * 2e-4 && Math.abs(out[1][end - 1]) < loudest * 2e-4) end--;
  const fade = Math.min(Math.round(rate * 0.006), end);
  out = out.map(side => side.slice(0, Math.min(end + fade, length)));
  for (const side of out) for (let n = 0; n < fade; n++) side[side.length - 1 - n] *= n / fade;
  return out;
}
