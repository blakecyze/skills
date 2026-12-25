// Judges a finished clip from its own decoded pixels, plus the recording log when there is one.

import { spawn, spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { Fail, dataUrl, escapeHtml, renderHtml } from './chrome.mjs';

const round = (n, d = 0) => Number(n.toFixed(d));
/** Width in CSS pixels at which people meet the clip, and the limits of the place. */
export const PLACES = {
  post: { width: 390, where: 'a phone feed', seconds: 140, limit: 'X allows 140 s on a free account' },
  readme: { width: 830, where: 'a GitHub README', bytes: 10e6, limit: 'GitHub allows 10 MB per upload on a free plan' },
  site: { width: 1100, where: 'a landing page', heavy: 6e6 },
};

export function probe(file) {
  const run = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,avg_frame_rate:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  if (run.error) throw new Fail('ffprobe was not found. It comes with ffmpeg.', 3);
  const { streams: [v] = [], format } = JSON.parse(run.stdout || '{}');
  if (!v) throw new Fail(`Not a readable video: ${file}`, 2);
  const [a, b] = v.avg_frame_rate.split('/').map(Number);
  return { width: v.width, height: v.height, fps: a / b, seconds: Number(format.duration), bytes: statSync(file).size };
}

async function pipe(args, onData) {
  const child = spawn('ffmpeg', ['-v', 'error', ...args, '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stderr.on('data', d => { log += d; });
  const closed = new Promise(ok => child.once('close', ok));
  for await (const chunk of child.stdout) onData(chunk);
  if (await closed) throw new Fail(`ffmpeg could not read the clip: ${log.slice(-300)}`);
}

/** Per frame, how many pixels of a 480-wide copy changed since the frame before. */
async function activity(file, { width, height }) {
  const w = 480, h = Math.max(2, Math.round(height / width * w / 2) * 2), size = w * h, moved = [];
  let previous = null, first = null, last = null, buffer = Buffer.alloc(size), filled = 0;
  await pipe(['-i', file, '-vf', `scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo'], chunk => {
    for (let at = 0; at < chunk.length;) {
      const n = Math.min(size - filled, chunk.length - at);
      chunk.copy(buffer, filled, at, at + n); filled += n; at += n;
      if (filled < size) continue;
      let count = 0;
      if (previous) for (let i = 0; i < size; i++) if (Math.abs(buffer[i] - previous[i]) > 10) count++;
      moved.push(count);
      first ??= buffer; last = previous = buffer; buffer = Buffer.alloc(size); filled = 0;
    }
  });
  return { moved, first, last, w, h };
}

/** Stretches where nothing happens. A blinking caret does not count as something happening. */
export function stillness(moved, fps) {
  const near = Math.round(fps * 0.4), out = [];
  const live = moved.map((c, i) => c >= 12 || (c >= 3 && moved.slice(Math.max(0, i - near), i + near + 1).filter(x => x >= 3).length > 1));
  for (let i = 0, from = 0; i <= live.length; i++) if (i === live.length || live[i]) { if (i - from > fps * 1.5) out.push({ from: from / fps, to: i / fps, end: i === live.length }); from = i + 1; }
  return out;
}

/** Pictures a second while something sizeable keeps moving. A 60 fps file can still hold 8 distinct pictures a second. */
export function cadence(moved, fps) {
  // Easing leaves slow frames that hardly differ, so take the usual gap between pictures and not the average.
  const hits = moved.flatMap((c, i) => c >= 40 ? [i] : []);
  const gaps = hits.slice(1).map((n, i) => n - hits[i]).filter(g => g <= fps * 0.4).sort((x, y) => x - y);
  return gaps.length >= 8 && gaps.reduce((x, y) => x + y) > fps ? fps / gaps[gaps.length >> 1] : null;
}

/** A step far longer than its neighbours is a jump. The median also catches a one-frame glitch that comes straight back. */
export function teleports(frames, cuts, scale) {
  const step = (i) => frames[i]?.visible && frames[i - 1]?.visible && !cuts.includes(i) ? Math.hypot(frames[i].x - frames[i - 1].x, frames[i].y - frames[i - 1].y) : null;
  const out = [];
  for (let i = 1; i < frames.length; i++) {
    const d = step(i);
    if (d === null || d < 24 * scale) continue;
    const around = [-3, -2, -1, 1, 2, 3].map(o => step(i + o)).filter(x => x !== null).sort((a, b) => a - b);
    if (d > 3.5 * (around[around.length >> 1] ?? 0)) out.push({ frame: i, by: d });
  }
  return out;
}

function blank({ first, w, h }) {
  const seen = new Array(256).fill(0);
  let total = 0;
  for (let y = Math.round(h * 0.12); y < h * 0.88; y++) for (let x = Math.round(w * 0.12); x < w * 0.88; x++) { seen[first[y * w + x]]++; total++; }
  const top = seen.indexOf(Math.max(...seen));
  return seen.slice(Math.max(0, top - 6), top + 7).reduce((a, b) => a + b, 0) / total > 0.995;
}

async function stills(file, picks, width) {
  const parts = [];
  const list = [...picks].sort((a, b) => a - b);
  await pipe(['-i', file, '-vf', `select='${list.map(n => `eq(n\\,${n})`).join('+')}',scale=${width}:-2:flags=lanczos+accurate_rnd+full_chroma_int`, '-fps_mode', 'passthrough', '-f', 'image2pipe', '-c:v', 'png'], c => parts.push(c));
  const all = Buffer.concat(parts), end = Buffer.from('IEND'), out = new Map();
  for (let at = 0, i = 0; at < all.length; i++) { const stop = all.indexOf(end, at) + 8; out.set(list[i], all.subarray(at, stop)); at = stop; }
  return out;
}

function moments(log, total) {
  if (!log) return Array.from({ length: Math.min(9, total) }, (_, i, a = Math.min(9, total)) => ({ n: Math.round(i * (total - 1) / Math.max(1, a - 1)), label: '' }));
  const all = [{ n: 0, label: 'first frame', rank: 0 }];
  for (const s of log.steps) {
    if (s.pressed) all.push({ n: s.pressed, label: s.label, rank: 1 });
    if (s.after) all.push({ n: s.after, label: s.verb === 'hover' ? s.label : `after ${s.label}`, rank: s.verb === 'hover' ? 1 : 2 });
    else if (!s.pressed && s.end > s.frame) all.push({ n: s.end - 1, label: `after ${s.label}`, rank: 3 });
  }
  all.push({ n: total - 1, label: 'last frame', rank: 0 });
  const keep = [];
  for (const m of all.sort((a, b) => a.rank - b.rank || a.n - b.n)) if (keep.length < 12 && m.n < total && !keep.some(o => Math.abs(o.n - m.n) < total * 0.025)) keep.push(m);
  return keep.sort((a, b) => a.n - b.n);
}

export async function check(browser, file, { place, log, scale = 1, loop = false }) {
  const video = probe(file), { fps } = video, spot = PLACES[place], found = [];
  const problem = text => found.push({ level: 'problem', text }), note = text => found.push({ level: 'note', text });
  const seen = await activity(file, video), total = seen.moved.length;
  if (!total) throw new Fail('The clip has no frames.');

  found.push(...log?.found ?? []);
  for (const text of log?.problems ?? []) problem(`page error: ${text}`);
  if (log) {
    for (const t of teleports(log.frames, log.cuts, scale)) problem(`the cursor jumps ${round(t.by)} px in one frame at ${round(t.frame / fps, 2)} s`);
    let lost = 0;
    log.frames.forEach(f => { if (f.acting && f.visible && (f.x < 0 || f.y < 0 || f.x > video.width || f.y > video.height)) lost++; });
    if (lost > fps * 0.35) problem(`the cursor is out of frame for ${round(lost / fps, 1)} s while it is acting: zoom out before it travels`);
    const small = log.steps.flatMap(s => (s.text ?? []).map(t => ({ ...t, step: s.label, at: t.px * spot.width / (video.width / scale) }))).filter((t, i, all) => t.at < 7 && all.findIndex(o => o.sample === t.sample) === i).sort((a, b) => a.at - b.at);
    for (const t of small.slice(0, 3)) problem(`text is too small in ${spot.where}: "${t.sample}" (${t.what} of ${t.step}) shows at ${round(t.at, 1)} px. Zoom in ${round(Math.ceil(80 / t.at) / 10, 1)}x closer, or use a narrower viewport`);
    if (small.length > 3) problem(`${small.length - 3} more pieces of text are too small there`);
  }
  for (const s of stillness(seen.moved, fps)) if (!s.end || s.to - s.from > 2.5) problem(`nothing moves from ${round(s.from, 1)} to ${round(s.to, 1)} s${s.end ? ' (the end)' : ''}`);
  const rate = log ? null : cadence(seen.moved, fps);
  if (rate && rate < 22) problem(`choppy: while things move, the picture changes only ${round(rate)} times a second in a ${round(fps)} fps file. Film it again rather than re-encoding it`);
  else if (rate && rate < 40 && fps > 50) note(`motion runs at about ${round(rate)} pictures a second in a ${round(fps)} fps file`);
  if (blank(seen)) problem('the first frame is almost blank, and it is the thumbnail');
  if (loop) {
    let off = 0; for (let i = 0; i < seen.first.length; i++) if (Math.abs(seen.first[i] - seen.last[i]) > 16) off++;
    if (off > seen.first.length * 0.002) problem('the last frame does not match the first, so the loop will jump');
  }
  if (spot.seconds && video.seconds > spot.seconds) problem(`${round(video.seconds)} s is too long: ${spot.limit}`);
  else if (video.seconds > 30) note(`${round(video.seconds)} s is long for one idea`);
  if (spot.bytes && video.bytes > spot.bytes) problem(`${round(video.bytes / 1e6, 1)} MB is too big: ${spot.limit}`);
  if (spot.heavy && video.bytes > spot.heavy) note(`${round(video.bytes / 1e6, 1)} MB is heavy for a landing page`);

  const wide = video.width >= video.height * 1.2, cols = wide ? 3 : 4, cell = Math.floor((1152 - (cols - 1) * 10) / cols);
  const picks = moments(log, total), images = await stills(file, picks.map(p => p.n), cell);
  const sheet = await renderHtml(browser, page({ picks, images, cell, cols, video, log, found, total }), { width: 1200, height: 600 });
  return { video, found, sheet };
}

function page({ picks, images, cell, cols, video, log, found, total }) {
  const { fps } = video, k = cell / video.width, time = n => `${(n / fps).toFixed(1)} s`;
  const trail = n => {
    if (!log) return '';
    const cut = Math.max(0, ...log.cuts.filter(c => c <= n)), dots = [];
    for (let i = Math.max(cut, n - Math.round(fps * 1.1)); i <= n; i++) { const f = log.frames[i]; if (f?.visible) dots.push(`<circle cx="${round(f.x * k, 1)}" cy="${round(f.y * k, 1)}" r="1.3"/>`); }
    return `<svg width="${cell}" height="${Math.round(video.height * k)}" fill="#e4472b">${dots.join('')}</svg>`;
  };
  const film = picks.map(p => `<figure><div><img src="${dataUrl(images.get(p.n))}" width="${cell}">${trail(p.n)}</div><figcaption><b>${time(p.n)}</b> ${escapeHtml(p.label)}</figcaption></figure>`).join('');
  let lane = '';
  if (log) {
    const w = 1152, h = 84, X = i => i * w / total, top = 14;
    const speed = log.frames.map((f, i) => (i && f.visible && !log.cuts.includes(i) ? Math.hypot(f.x - log.frames[i - 1].x, f.y - log.frames[i - 1].y) : 0)), peak = Math.max(1, ...speed), zoom = Math.max(2, ...log.frames.map(f => f.z));
    const line = (v, max, c) => `<polyline fill="none" stroke="${c}" stroke-width="1.6" points="${v.map((y, i) => `${round(X(i), 1)},${round(h - (h - top) * y / max, 1)}`).join(' ')}"/>`;
    const presses = log.steps.filter(s => s.pressed).map(s => `<line x1="${X(s.pressed)}" x2="${X(s.pressed)}" y1="0" y2="${h}" stroke="#111" stroke-dasharray="3 3"/>`).join('');
    lane = `<p class=key><span style="color:#e4472b">cursor speed</span> <span style="color:#1f6feb">zoom</span> <span>dashed: press</span></p><svg width="${w}" height="${h + 2}">${presses}${line(speed, peak, '#e4472b')}${line(log.frames.map(f => f.z - 1), zoom - 1, '#1f6feb')}</svg>`;
  }
  return `<!doctype html><meta charset=utf8><style>*{box-sizing:border-box}html{background:#fff}body{margin:0;padding:20px 24px;width:1200px;font:12.5px/1.4 ui-sans-serif,system-ui,sans-serif;color:#111}
  .film{display:grid;grid-template-columns:repeat(${cols},${cell}px);gap:12px 10px}figure{margin:0}figure div{position:relative;line-height:0}figure svg{position:absolute;left:0;top:0}figcaption{margin-top:4px;color:#555;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}b{color:#111}
  .key{margin:14px 0 2px;display:flex;gap:16px;color:#555;font-weight:600}ul{margin:10px 0 0;padding:0;list-style:none}.problem{color:#b42318;font-weight:600}</style>
  <div class=film>${film}</div>${lane}<ul>${found.slice(0, 10).map(f => `<li class=${f.level}>${escapeHtml(f.text)}</li>`).join('')}</ul>`;
}
