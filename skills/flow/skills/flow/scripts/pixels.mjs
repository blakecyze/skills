// Reads Chrome's screenshots and measures contrast from what was actually painted.

import { inflateSync } from 'node:zlib';

/** Decodes the 8-bit RGB or RGBA PNGs that Chrome writes. */
export function decodePng(file) {
  const width = file.readUInt32BE(16), height = file.readUInt32BE(20), size = file[25] === 6 ? 4 : 3;
  const parts = [];
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at);
    if (file.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(file.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * size, data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], from = y * (stride + 1) + 1, to = y * stride;
    if (filter === 0) { data.set(raw.subarray(from, from + stride), to); continue; }
    for (let i = 0; i < stride; i++) {
      const a = i < size ? 0 : data[to + i - size], b = y ? data[to + i - stride] : 0;
      let add = a;
      if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const c = y && i >= size ? data[to + i - stride - size] : 0, pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - c - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      data[to + i] = raw[from + i] + add;
    }
  }
  return { width, height, size, data };
}

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
export const luminance = ([r, g, b]) => 0.2126 * LINEAR[Math.round(r)] + 0.7152 * LINEAR[Math.round(g)] + 0.0722 * LINEAR[Math.round(b)];
export const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
export const hex = c => `#${c.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/** Perceptual distance between two colours (OKLab, roughly 0 to 1). */
export function distance(a, b) {
  const lab = c => {
    const [r, g, bl] = c.map(v => LINEAR[Math.round(v)]);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
  };
  const p = lab(a), q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/**
 * Contrast of one run of text. `on` is the page as drawn, `off` the same page with the text invisible, so the pixels
 * that differ are the letters and `off` shows exactly what lies behind them, whether colour, gradient or photograph.
 * Returns null when the text is covered, or the box is outside the picture.
 */
export function readText(on, off, { rects, colour, fromPixels }, { scale, top }) {
  const at = (image, i) => [image.data[i], image.data[i + 1], image.data[i + 2]];
  const over = ground => colour.slice(0, 3).map((c, k) => c * colour[3] + ground[k] * (1 - colour[3]));
  const gap = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  const reads = [], blank = [];
  for (const [x, y, w, h] of rects) {
    const x1 = Math.min(on.width, Math.ceil((x + w) * scale)), y0 = Math.max(0, Math.floor((y - top) * scale)), y1 = Math.min(on.height, Math.ceil((y - top + h) * scale));
    const span = Math.max(8, Math.ceil(h * scale));
    // Judge a letter or two at a time, because the background may change along the line.
    for (let x0 = Math.max(0, Math.floor(x * scale)); x0 < x1; x0 += span) {
      const ink = [];
      let peak = 0;
      for (let py = y0; py < y1; py++) for (let px = x0; px < Math.min(x1, x0 + span); px++) {
        const i = (py * on.width + px) * on.size, j = (py * off.width + px) * off.size, d = gap(at(on, i), at(off, j));
        if (d > 2) { ink.push([d, i, j]); if (d > peak) peak = d; }
      }
      if (ink.length < 6) {
        const j = (((y0 + y1) >> 1) * off.width + Math.min(x1 - 1, x0 + (span >> 1))) * off.size;
        if (y1 > y0 && j < off.data.length) blank.push(at(off, j));
        continue;
      }
      // Letter edges are blended, so use only the pixels the letters cover fully.
      const solid = ink.sort((a, b) => b[0] - a[0]).filter(([d]) => d >= peak * 0.75).slice(0, 400);
      const middle = solid.slice(0, Math.max(3, Math.ceil(ink.length * 0.08)));
      const painted = fromPixels && [0, 1, 2].map(k => { const v = middle.map(([, i]) => on.data[i + k]).sort((a, b) => a - b); return v[v.length >> 1]; });
      for (const [, , j] of solid) { const ground = at(off, j), shade = painted || over(ground); reads.push({ ratio: contrast(shade, ground), ink: shade, ground }); }
    }
  }
  // Nothing changed when the text vanished: it is either covered by something, or the same colour as its background.
  const lost = fromPixels ? [] : blank.map(ground => ({ ratio: contrast(over(ground), ground), ink: over(ground), ground })).filter(r => r.ratio < 1.1);
  if (!reads.length) return lost.length && lost.length === blank.length ? { ...lost[0], best: 1, invisible: true } : null;
  for (const l of lost) reads.push(...Array(Math.ceil(reads.length / (blank.length + 4))).fill(l));
  reads.sort((a, b) => a.ratio - b.ratio);
  return { ...reads[Math.floor(reads.length * 0.15)], best: reads[Math.floor(reads.length * 0.9)].ratio };
}

/** How much two same-sized pictures differ: pixels that changed, and the strongest contrast between old and new. */
export function difference(a, b) {
  let changed = 0, strongest = 1;
  const n = Math.min(a.width * a.height, b.width * b.height);
  for (let i = 0; i < n; i++) {
    const p = i * a.size, q = i * b.size;
    if (Math.max(Math.abs(a.data[p] - b.data[q]), Math.abs(a.data[p + 1] - b.data[q + 1]), Math.abs(a.data[p + 2] - b.data[q + 2])) < 6) continue;
    changed++;
    const c = contrast([a.data[p], a.data[p + 1], a.data[p + 2]], [b.data[q], b.data[q + 1], b.data[q + 2]]);
    if (c > strongest) strongest = c;
  }
  return { changed, strongest };
}
