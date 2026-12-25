// Draws the sheet: one row per sound, waveform over log-frequency spectrogram, straight to PNG with no browser.

import { deflateSync } from 'node:zlib';
import { fft, powerOfTwo } from './measure.mjs';

const W = 1200, LEFT = 24, ZOOM = [262, 300], FULL = [592, 584], WAVE = 34, SPEC = 86, ROW = 146, HEAD = 62, LOW = 60, HIGH = 20000;
const INK = [24, 24, 27], GREY = [115, 115, 122], RULE = [226, 224, 218], RED = [190, 38, 28], BLUE = [58, 78, 190];
const HEAT = [[247, 246, 242], [205, 216, 240], [120, 150, 226], [70, 66, 176], [22, 14, 54]];

// A small stroke alphabet: each pair of digits is a point, 0 to 9 down from the top of a capital, 7 on the baseline.
const GLYPHS = Object.fromEntries(`a 43 32 12 03 06 17 37 46|42 47;b 00 07|03 12 32 43 46 37 17 06;c 43 32 12 03 06 17 37 46;d 40 47|43 32 12 03 06 17 37 46;e 04 44 43 32 12 03 06 17 37 46
f 30 20 11 17|02 32;g 42 48 39 19 08|43 32 12 03 06 17 37 46;h 00 07|03 12 32 43 47;i 02 07|00 00;j 12 18 09|10 10;k 00 07|32 05|14 37;l 00 06 17;m 02 07|03 12 22 33 37|33 42 52 63 67;n 02 07|03 12 32 43 47
o 12 32 43 46 37 17 06 03 12;p 02 09|03 12 32 43 46 37 17 06;q 42 49|43 32 12 03 06 17 37 46;r 02 07|04 13 22 32;s 43 32 12 03 14 34 45 46 37 17 06;t 10 16 27 37|02 32;u 02 06 17 37 46|42 47;v 02 27 42;w 02 17 32 57 62;x 02 47|42 07;y 02 27|42 27 19 09;z 02 42 07 47
A 07 20 47|15 35;B 00 07 37 46 44 33 03|33 42 41 30 00;C 41 30 10 01 06 17 37 46;D 00 07 27 45 42 20 00;E 40 00 07 47|03 33;F 40 00 07|03 33;G 41 30 10 01 06 17 37 46 44 24;H 00 07|40 47|03 43;I 00 07;J 40 46 37 17 06;K 00 07|40 04|13 47;L 00 07 47;M 07 00 34 60 67;N 07 00 47 40
O 10 30 41 46 37 17 06 01 10;P 07 00 30 41 43 34 04;Q 10 30 41 46 37 17 06 01 10|35 47;R 07 00 30 41 43 34 04|24 47;S 41 30 10 01 02 13 33 44 46 37 17 06;T 00 40|20 27;U 00 06 17 37 46 40;V 00 27 40;W 00 17 32 57 60;X 00 47|40 07;Y 00 23 40|23 27;Z 00 40 07 47
0 10 30 41 46 37 17 06 01 10;1 11 20 27;2 01 10 30 41 43 07 47;3 01 10 30 41 42 33 13|33 44 46 37 17 06;4 37 30 05 45;5 40 00 03 33 44 46 37 17 06;6 41 30 10 01 06 17 37 46 44 33 13 04;7 00 40 17;8 13 02 01 10 30 41 42 33 13 04 06 17 37 46 44 33;9 43 34 14 03 01 10 30 41 46 37 17 06
. 07 07;, 07 08;: 03 03|07 07;- 04 34;+ 04 44|22 26;/ 30 08;( 10 01 06 17;) 00 11 16 07;% 40 07|00 10 11 01 00|36 46 47 37 36;_ 07 47;· 04 04;> 02 34 06;= 03 33|05 35;' 00 02;& 47 02 01 10 21 22 05 06 17 27 45;# 10 17|30 37|02 42|05 45;! 00 05|07 07`
  .split(/[;\n]/).map(g => [g[0], g.slice(2).split('|').map(s => s.split(' ').map(p => [+p[0], +p[1]]))]));

class Sheet {
  constructor(height) { this.h = height; this.px = Buffer.alloc(W * height * 3, 255); }
  dot(x, y, [r, g, b], a = 1) {
    if (x < 0 || y < 0 || x >= W || y >= this.h) return;
    const i = (y * W + x) * 3, p = this.px;
    p[i] += (r - p[i]) * a; p[i + 1] += (g - p[i + 1]) * a; p[i + 2] += (b - p[i + 2]) * a;
  }
  box(x, y, w, h, colour, a) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dot(Math.round(x) + i, Math.round(y) + j, colour, a); }
  text(string, x, y, { size = 11, colour = INK, weight = 1.25, align = 'left', max = 1e9 } = {}) {
    const u = size / 9, glyph = c => GLYPHS[c] ?? (c === ' ' ? [] : GLYPHS['#']), wide = c => (c === ' ' ? 2 : Math.max(0, ...glyph(c).flat().map(p => p[0]))) + 2.1;
    const width = s => [...s].reduce((n, c) => n + wide(c) * u, 0);
    let s = String(string);
    while (s.length > 1 && width(s) > max) s = `${s.replace(/\.\.$/, '').slice(0, -1)}..`;
    if (align !== 'left') x -= width(s) / (align === 'centre' ? 2 : 1);
    for (const c of s) {
      const strokes = glyph(c).map(st => st.map(([gx, gy]) => [x + gx * u, y + gy * u])), pad = weight + 1;
      const xs = strokes.flat().map(p => p[0]), ys = strokes.flat().map(p => p[1]);
      for (let py = Math.floor(Math.min(...ys) - pad); py <= Math.max(...ys) + pad; py++) for (let px = Math.floor(Math.min(...xs) - pad); px <= Math.max(...xs) + pad; px++) {
        let near = 9;
        for (const st of strokes) for (let i = 0; i < st.length - 1; i++) {
          const [ax, ay] = st[i], dx = st[i + 1][0] - ax, dy = st[i + 1][1] - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
          near = Math.min(near, Math.hypot(px - ax - t * dx, py - ay - t * dy));
        }
        const cover = weight / 2 + 0.5 - near;
        if (cover > 0) this.dot(px, py, colour, Math.min(1, cover));
      }
      x += wide(c) * u;
    }
    return x;
  }
  png() {
    const raw = Buffer.alloc((W * 3 + 1) * this.h);
    for (let y = 0; y < this.h; y++) this.px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
    const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
    const chunk = (type, data) => {
      const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
      let crc = ~0;
      for (const b of body) crc = table[(crc ^ b) & 255] ^ (crc >>> 8);
      out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(~crc >>> 0, body.length + 4);
      return out;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(W); head.writeUInt32BE(this.h, 4); head.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 8 })), chunk('IEND', Buffer.alloc(0))]);
  }
}

/**
 * Energy by time for each row of the spectrogram. Every row is its own bandpass, narrow in proportion to its frequency,
 * so low rows separate pitches and high rows keep a sharp click sharp. A fixed window can do only one of those.
 */
function bands(mono, rate) {
  const lead = Math.round(rate * 0.09), size = powerOfTwo(mono.length + 2 * lead), hz = rate / size, re = new Float64Array(size), im = new Float64Array(size);
  re.set(mono, lead);
  fft(re, im);
  return Array.from({ length: SPEC }, (_, row) => {
    const f = LOW * (HIGH / LOW) ** ((SPEC - 0.5 - row) / SPEC), sigma = f / 13 + 18, lo = Math.max(1, Math.round((f - 3.5 * sigma) / hz)), hi = Math.min(size / 2, Math.round((f + 3.5 * sigma) / hz));
    const small = powerOfTwo(Math.max(64, hi - lo + 1)), r = new Float64Array(small), m = new Float64Array(small), out = new Float64Array(small);
    for (let i = lo; i < hi; i++) { const g = Math.exp(-0.5 * ((i * hz - f) / sigma) ** 2); r[i - lo] = re[i] * g; m[i - lo] = im[i] * g; }
    fft(r, m, true);
    for (let n = 0; n < small; n++) out[n] = r[n] ** 2 + m[n] ** 2;
    return ms => { const at = (ms * rate / 1000 + lead) / size * small, i = Math.floor(at), t = at - i; return (out[i] ?? 0) * (1 - t) + (out[i + 1] ?? 0) * t; };
  });
}

const heat = t => { const at = Math.max(0, Math.min(0.9999, t)) * (HEAT.length - 1), i = Math.floor(at); return HEAT[i].map((c, k) => c + (HEAT[i + 1][k] - c) * (at - i)); };
const time = ms => (ms >= 1000 ? `${+(ms / 1000).toFixed(1)} s` : `${Math.round(ms)}`);
const niceStep = span => [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find(s => span / s <= 8) ?? 10000;

export function drawSheet(rows, title) {
  const sheet = new Sheet(HEAD + rows.length * ROW + 14), timed = rows.filter(r => !r.loop);
  const span = Math.max(80, ...timed.map(r => r.m.ms ?? 0)) * 1.02, zoomMs = 60;
  sheet.text(title, LEFT, 18, { size: 15, weight: 1.6, max: 900 });
  sheet.text('first 60 ms heard', ZOOM[0], 42, { colour: GREY });
  sheet.text(timed.length ? `whole sound, same scale for all, ms` : 'whole sound', FULL[0], 42, { colour: GREY });
  sheet.text('darker = louder, 55 dB range', FULL[0] + FULL[1], 42, { colour: GREY, align: 'right' });
  rows.forEach(({ name, role, channels, rate, m, loop, flags }, index) => {
    const top = HEAD + index * ROW, [L, R = L] = channels, mono = L.map((v, n) => (v + R[n]) / 2);
    sheet.box(LEFT, top - 5, W - 2 * LEFT, 1, RULE);
    sheet.text(name, LEFT, top + 6, { size: 15, weight: 1.7, max: 205 });
    if (m.silent) { sheet.text('silent', LEFT, top + 30, { colour: RED }); return; }
    const facts = [`${role ? `${role}  ·  ` : ''}${m.loudness.toFixed(0)} LUFS`, `${time(loop ? m.ms : m.length)}${loop ? ' loop, own scale' : `${m.length < 1000 ? ' ms' : ''}  ·  attack ${m.attack.toFixed(m.attack < 10 ? 1 : 0)}`}`, `pitched ${Math.round(m.pitched * 100)}%  ·  harsh ${Math.round(m.harsh * 100)}%`];
    facts.forEach((f, i) => sheet.text(f, LEFT, top + 29 + i * 16, { colour: GREY, max: 208 }));
    flags.slice(0, 3).forEach((f, i) => sheet.text(f, LEFT, top + 80 + i * 16, { colour: RED, max: 208, weight: 1.4 }));

    const rowsOf = bands(mono, rate), full = loop ? m.ms : span;
    const peak = L.reduce((p, v, n) => Math.max(p, Math.abs(v), Math.abs(R[n])), 1e-9);
    let loudest = 1e-20;
    for (const row of rowsOf) for (let ms = 0; ms < m.ms; ms += Math.max(0.5, m.ms / 1500)) loudest = Math.max(loudest, row(ms));
    for (const [[x0, w], ms0, ms1] of [[ZOOM, m.start - 4, m.start + zoomMs - 4], [FULL, -span * 0.012, full - span * 0.012]]) {
      const perPx = (ms1 - ms0) / w, step = niceStep(ms1 - ms0);
      const atX = x => ms0 + x * perPx, y0 = top + WAVE + 4;
      for (let x = 0; x < w; x++) {
        const from = Math.max(0, Math.floor(atX(x) * rate / 1000)), to = Math.min(L.length, Math.ceil(atX(x + 1) * rate / 1000));
        let lo = 0, hi = 0;
        for (let n = from; n < to; n++) { lo = Math.min(lo, L[n], R[n]); hi = Math.max(hi, L[n], R[n]); }
        const mid = top + WAVE / 2, a = Math.round(mid - hi / peak * WAVE / 2), b = Math.round(mid - lo / peak * WAVE / 2);
        sheet.box(x0 + x, a, 1, b - a + 1, to > from ? BLUE : RULE);
        for (let j = 0; j < SPEC; j++) {
          let e = rowsOf[j](atX(x));
          if (perPx > 0.5) for (let k = 1; k < 4; k++) e = Math.max(e, rowsOf[j](atX(x + k / 4)));
          sheet.dot(x0 + x, y0 + j, heat(1 + 10 * Math.log10(e / loudest + 1e-12) / 55));
        }
      }
      for (let t = Math.max(0, Math.ceil(ms0 / step) * step); t < ms1; t += step) {
        const x = Math.round(x0 + (t - ms0) / perPx);
        sheet.box(x, y0, 1, SPEC, INK, 0.08); sheet.box(x, y0 + SPEC, 1, 3, GREY);
        if (x < x0 + w - 12) sheet.text(time(t), x, y0 + SPEC + 6, { size: 9, colour: GREY, align: x > x0 + 6 ? 'centre' : 'left', weight: 1.1 });
      }
      for (const [f, label] of [[100, '100'], [1000, '1k'], [10000, '10k']]) {
        const y = Math.round(y0 + SPEC * (1 - Math.log(f / LOW) / Math.log(HIGH / LOW)));
        sheet.box(x0, y, w, 1, INK, 0.08);
        if (x0 === ZOOM[0]) sheet.text(label, x0 - 6, y - 3, { size: 9, colour: GREY, align: 'right', weight: 1.1 });
      }
      const y = f => y0 + SPEC * (1 - Math.log(f / LOW) / Math.log(HIGH / LOW));
      sheet.box(x0 + w + 2, y(5000), 2, y(2000) - y(5000), RED, 0.55);
    }
  });
  return sheet.png();
}
