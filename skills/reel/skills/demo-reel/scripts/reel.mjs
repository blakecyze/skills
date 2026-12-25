#!/usr/bin/env node
// Reel: films a web page from a storyboard, frame by frame, and checks the result.

import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { Fail, launch, main } from './chrome.mjs';
import { PLACES, check } from './check.mjs';
import { composer } from './compose.mjs';
import { chord, film } from './director.mjs';

const HELP = `reel: film a web page from a storyboard.

  node reel.mjs <storyboard.json> [--draft] [--gif] [--webm] [--out clip.mp4]
  node reel.mjs check <video> [--for post|readme|site]

A storyboard:
  { "url": "http://localhost:3000", "for": "readme", "steps": [
    { "zoom": "#editor" },
    { "type": "Ship it", "into": "#title" },
    { "click": "text=Publish", "hold": 900 },
    { "zoom": "out" } ] }

Steps. A target is a CSS selector, "text=Visible words", or [x, y] in page pixels.
  move T · hover T · click T        "hold": ms to stay after; "at": [0.5, 0.5] picks the point inside it
  drag T, "to": T or [dx, dy]
  type "text", "into": T            "cps": characters a second
  press "Enter" or "Meta+K"         "show": true draws the keys on screen
  scroll T, pixels, "top", "bottom" "in": scrolling element; "ms": duration
  zoom T, [x, y, w, h], 1.6, "out"  runs alongside the next step; "ms": duration
  wait ms or T                      waits for the target to appear
  caption "text"                    stays until the next caption; "" clears; "at": "top"; "ms"
  cut "url"                         "fade": ms
Settings
  for: post, readme, site (sets how small text may get)    size: "1920x1080" (default), "1080x1350", "1080x1080"
  viewport: "1280x720"   theme: light, dark   fps: 60 or 30   background: colour or list of colours
  padding: pixels   radius: pixels   shadow: false   frame: false (page fills the clip)   maxZoom: 2
  cursor: auto, arrow, none   touch: true (phone page, finger dot)   start: [x, y]   speed: 1
  hide: [selectors]   before: [steps played off camera, plus { "eval": "js" }]
  entrance: true (film the page's opening animation)   end: ms to hold   loop: true (dissolve into the first frame)

Exit 0 clean, 1 failed to run, 2 bad command or storyboard, 3 missing ffmpeg, browser or Node, 4 problems found.`;

const STEPS = {
  wait: [], move: ['at'], hover: ['at', 'hold'], click: ['at', 'hold'], drag: ['to', 'at', 'hold'], type: ['into', 'at', 'cps', 'hold'], press: ['show', 'hold'],
  scroll: ['in', 'ms', 'hold'], zoom: ['ms'], caption: ['at', 'ms'], cut: ['fade', 'entrance'], eval: [],
};
const SETTINGS = ['url', 'for', 'size', 'viewport', 'theme', 'fps', 'background', 'padding', 'radius', 'shadow', 'frame', 'maxZoom', 'cursor', 'touch', 'start', 'speed', 'hide', 'before', 'entrance', 'end', 'loop', 'steps'];
const pair = (text, name) => { const n = String(text).split('x').map(Number); if (n.length !== 2 || n.some(v => !(v >= 100 && v <= 4096))) throw new Fail(`"${name}" looks like "1280x720".`, 2); return n; };

function read(file) {
  let story;
  try { story = JSON.parse(readFileSync(file, 'utf8')); } catch (error) { throw new Fail(existsSync(file) ? `${file} is not valid JSON: ${error.message}` : `No such file: ${file}`, 2); }
  const odd = Object.keys(story).filter(k => !SETTINGS.includes(k));
  if (odd.length) throw new Fail(`Unknown setting ${odd.join(', ')}. Use: ${SETTINGS.join(', ')}.`, 2);
  if (!story.url) throw new Fail('The storyboard needs a "url".', 2);
  if (!story.steps?.length) throw new Fail('The storyboard needs "steps".', 2);
  for (const [list, name] of [[story.before ?? [], 'before'], [story.steps, 'steps']]) list.forEach((step, i) => {
    const [verb, ...rest] = Object.keys(step), where = `${name}[${i}]`;
    if (!STEPS[verb]) throw new Fail(`${where}: "${verb}" is not a step. The step name comes first. Use: ${Object.keys(STEPS).join(', ')}.`, 2);
    const extra = rest.filter(k => !STEPS[verb].includes(k));
    if (extra.length) throw new Fail(`${where}: "${verb}" does not take ${extra.join(', ')}. It takes: ${STEPS[verb].join(', ') || 'nothing else'}.`, 2);
    if (step[verb] === '' && verb !== 'caption') throw new Fail(`${where}: "${verb}" needs a value.`, 2);
    const target = t => typeof t === 'string' || (Array.isArray(t) && t.length === 2 && t.every(Number.isFinite));
    if (['move', 'hover', 'click', 'drag'].includes(verb) && !target(step[verb])) throw new Fail(`${where}: "${verb}" needs a selector, "text=...", or [x, y].`, 2);
    if (['type', 'press', 'caption', 'cut', 'eval'].includes(verb) && typeof step[verb] !== 'string') throw new Fail(`${where}: "${verb}" needs text.`, 2);
    if (verb === 'press') chord(step.press);
    if (verb === 'drag' && !step.to) throw new Fail(`${where}: "drag" needs "to".`, 2);
  });
  if (story.for && !PLACES[story.for]) throw new Fail(`"for" is one of ${Object.keys(PLACES).join(', ')}.`, 2);
  if (story.fps && ![30, 60].includes(story.fps)) throw new Fail('"fps" is 60 or 30.', 2);
  return story;
}

/** Works out page size, scale and card position. Scales are kept to steps that land on whole device pixels. */
export function layout(story, draft) {
  const [W0, H0] = pair(story.size ?? '1920x1080', 'size').map(n => n - n % 2), S = draft ? 0.5 : 1;
  const bare = story.frame === false, pad = bare ? 0 : story.padding ?? Math.round(Math.min(W0, H0) * 0.05);
  let [vw, vh] = story.viewport ? pair(story.viewport, 'viewport') : story.touch ? [390, 780] : [W0 > H0 * 1.25 ? 1280 : 720, 0];
  const wide = (W0 - pad * 2) / vw, snap = v => (bare ? v : Math.max(0.05, Math.floor(v * 20 + 1e-6) / 20));
  const k = snap(vh ? Math.min(wide, (H0 - pad * 2) / vh) : wide);
  vh ||= bare ? Math.round((H0 - pad * 2) / k) : Math.floor((H0 - pad * 2) / k / 20) * 20;
  const W = Math.round(W0 * S / 2) * 2, H = Math.round(H0 * S / 2) * 2, w = Math.round(vw * k * S), h = Math.round(vh * k * S);
  const maxZoom = story.maxZoom ?? 2, zooms = story.steps.some(s => s.zoom && s.zoom !== 'out');
  const dark = story.theme === 'dark';
  return {
    W, H, S, k: k * S, view: [vw, vh], fps: draft ? 15 : story.fps ?? 60, maxZoom, dpr: draft ? 1 : Math.min(4, k * (zooms ? maxZoom : 1)),
    card: { x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w, h },
    background: [story.background ?? (dark ? '#26272b' : '#dcd9d2')].flat(), radius: (bare ? 0 : story.radius ?? (story.touch ? 44 : 14)) * S, shadow: !bare && story.shadow !== false,
    ink: dark ? ['#f4f4f2', '#141416'] : ['#161618', '#ffffff'],
  };
}

function encoder(file, { W, H, fps }, draft) {
  const child = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', `${fps}`, '-i', '-',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p', '-c:v', 'libx264', '-preset', draft ? 'veryfast' : 'slow', '-crf', draft ? '22' : '16',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', file], { stdio: ['pipe', 'ignore', 'pipe'] });
  let log = '', dead = false, stopped = false;
  child.stderr.on('data', d => { log += d; });
  child.stdin.on('error', () => {});
  const closed = new Promise(ok => child.once('close', code => { dead = true; ok(code); }));
  const stop = () => { stopped = true; if (!dead) child.kill('SIGKILL'); };
  process.once('exit', stop);
  return {
    async sink(chunk) {
      if (stopped) return;
      if (dead) throw new Fail(`ffmpeg stopped: ${log.slice(-300)}`);
      if (!child.stdin.write(chunk)) await Promise.race([new Promise(ok => child.stdin.once('drain', ok)), closed]);
    },
    async finish() { child.stdin.end(); if (await closed) throw new Fail(`ffmpeg failed: ${log.slice(-300)}`); },
    stop,
  };
}

function convert(args) {
  const run = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { encoding: 'utf8' });
  if (run.status) throw new Fail(`ffmpeg failed: ${run.stderr.slice(-300)}`);
}
const mb = file => `${(statSync(file).size / 1e6).toFixed(1)} MB`;
const print = (found, sheet) => {
  for (const f of found) console.log(`${f.level === 'problem' ? 'PROBLEM' : 'note   '} ${f.text}`);
  if (!found.length) console.log('Nothing measured looks wrong. Open the sheet to judge the rest.');
  console.log(`sheet: ${sheet}`);
  return found.some(f => f.level === 'problem') ? 4 : 0;
};

await main(HELP, ['draft', 'gif', 'webm'], async args => {
  if (spawnSync('ffmpeg', ['-version']).error) throw new Fail('ffmpeg was not found, so nothing was filmed. Install it (macOS: brew install ffmpeg) and run again.', 3);
  const checking = args._[0] === 'check', input = args._[checking ? 1 : 0];
  if (!input) throw new Fail(checking ? 'Name a video to check.' : 'Name a storyboard file.', 2);
  if (args.for && !PLACES[args.for]) throw new Fail(`--for is one of ${Object.keys(PLACES).join(', ')}.`, 2);
  const odd = Object.keys(args).filter(k => !['_', 'draft', 'gif', 'webm', 'out', 'for'].includes(k));
  if (odd.length) throw new Fail(`Unknown option --${odd[0]}.`, 2);
  const name = basename(input, extname(input)).replace(/[^\w.-]+/g, '-'), dir = join(tmpdir(), 'reel', name);

  if (checking) {
    if (!existsSync(input)) throw new Fail(`No such file: ${input}`, 2);
    mkdirSync(dir, { recursive: true });
    const browser = await launch();
    try {
      const { video, found, sheet } = await check(browser, resolve(input), { place: args.for ?? 'readme' });
      writeFileSync(join(dir, 'sheet.png'), sheet);
      console.log(`${video.width}x${video.height}, ${video.fps.toFixed(0)} fps, ${video.seconds.toFixed(1)} s, ${mb(input)}. Pixels only: a video has no record of its cursor or clicks.`);
      return print(found, join(dir, 'sheet.png'));
    } finally { browser.close(); }
  }

  const story = read(input), look = layout(story, args.draft), place = args.for ?? story.for ?? (look.W > look.H ? 'readme' : 'post');
  const out = resolve(args.out ?? join(dir, args.draft ? 'draft.mp4' : 'clip.mp4')), partial = join(dir, `partial-${process.pid}.mp4`);
  mkdirSync(dir, { recursive: true }); mkdirSync(dirname(out), { recursive: true });
  const encode = encoder(partial, look, args.draft), clean = () => rmSync(partial, { force: true });
  process.once('exit', clean);
  const browser = await launch({ args: ['--disable-gpu-vsync', '--disable-frame-rate-limit'] });
  let studio;
  try {
    const started = performance.now();
    studio = await composer(browser, look, encode.sink);
    const log = await film(browser, story, look, studio, { shotDir: dir });
    await encode.finish();
    const spent = (performance.now() - started) / 1000;
    copyFileSync(partial, out);
    const files = [out];
    if (args.gif) {
      const gif = out.replace(/\.\w+$/, '') + '.gif', width = Math.min(look.W, place === 'post' ? 720 : 960);
      convert(['-i', partial, '-vf', `fps=${args.draft ? 12.5 : 25},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, gif]);
      files.push(gif);
    }
    if (args.webm) { const webm = out.replace(/\.\w+$/, '') + '.webm'; convert(['-i', partial, '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-row-mt', '1', '-cpu-used', '2', webm]); files.push(webm); }
    const { video, found, sheet } = await check(browser, out, { place, log, scale: look.S, loop: story.loop });
    for (const f of files.slice(1)) if (PLACES[place].bytes && statSync(f).size > PLACES[place].bytes) found.push({ level: 'problem', text: `${basename(f)} is ${mb(f)}: ${PLACES[place].limit}` });
    writeFileSync(join(dir, 'sheet.png'), sheet);
    console.log(`${video.width}x${video.height}, ${look.fps} fps, ${video.seconds.toFixed(1)} s, for ${PLACES[place].where}. Page ${look.view.join('x')} at ${(look.k / look.S).toFixed(2)}x.`);
    console.log(`filmed ${log.frames.length} frames in ${spent.toFixed(0)} s (${(log.frames.length / spent).toFixed(1)} a second, this machine)`);
    if (log.held > 400) console.log(`${(log.held / 1000).toFixed(1)} s spent waiting for the network is not on film`);
    for (const f of files) console.log(`clip: ${f} (${mb(f)})`);
    return print(found, join(dir, 'sheet.png'));
  } finally { encode.stop(); studio?.close(); browser.close(); clean(); }
});
