#!/usr/bin/env node
// Shader: shows a fragment shader, measures what is wrong with it, what it costs, and whether an edit changed it.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Fail, dataUrl, escapeHtml, launch, main, renderHtml } from './chrome.mjs';
import { runtime } from './gl.mjs';
import { explain, guarded, halved, loadShader, madeUpVertex, ownVertex, plan, riskOf, shifted, varyings, variants, where } from './source.mjs';

const HELP = `shader: see and measure a WebGL fragment shader on the real GPU.

  node shader.mjs look FILE            Contact sheet over time, a magnified crop, a phone-shaped frame
  node shader.mjs check FILE           Undefined maths, aliasing, banding, precision, flat output (--loop SECONDS: seam)
  node shader.mjs cost FILE            GPU milliseconds per megapixel, with spread
  node shader.mjs ladder FILE          Tries cheaper versions: what each saves and how far it moves the picture
  node shader.mjs compare A B          Same picture? Cheaper? One file alone compares git HEAD with the working copy
  node shader.mjs grab URL             Saves the shaders a running page really uses, with their uniform values

FILE is .frag .glsl .js .ts .html .vue and similar; shaders inside strings, Shadertoy mainImage and three.js work.

Options
  --set name=value     Uniform: number, 1,2,3, #hex, image path for a sampler, or time, time*1000, res, mouse, dpr.
                       Separate several with semicolons
  --pick NAME          Which shader, when a file holds more than one
  --sub 'expr=value'   Value for a \${expr} that cannot be read from source
  --size WxH           Frame in pixels (look 1280x720, check and compare 800x450, cost 1920x1080)
  --times 0,1,4        Seconds to sample
  --mouse X,Y          Pointer, 0..1 from bottom left (default 0.5,0.5)
  --zoom X,Y           look: centre of the magnified crop, 0..1 from top left (default: the most detailed spot)
  --loop S             look and check: the animation should repeat every S seconds
  --hours N            check: how long the page stays open (default 1)
  --three              The fragment relies on three.js ShaderMaterial's prefix
  --rounds N           cost, ladder and compare: timing rounds (default 15)
  --out FILE           Picture (default: a file in the temp folder). grab: a folder
  --json               Print the measurements as JSON

Exit 0 clean, 1 failed to run, 2 bad command, 3 missing browser, Node or WebGL, 4 problems found.`;

const VERBS = ['look', 'check', 'cost', 'ladder', 'compare', 'grab'];
const pct = x => x >= .1 ? `${Math.round(x * 100)}%` : x >= .001 ? `${(x * 100).toFixed(1)}%` : x > 0 ? 'under 0.1%' : '0%';
const ms = x => x >= 10 ? x.toFixed(1) : x >= .1 ? x.toFixed(2) : x.toFixed(3);
const at = (list, q) => { const s = [...list].sort((a, b) => a - b), i = (s.length - 1) * q, f = Math.floor(i); return s[f] + (s[Math.ceil(i)] - s[f]) * (i - f); };
const median = list => at(list, .5);
const seconds = t => `${Number(t.toFixed(2))} s`;

function numbers(text, n, flag) {
  const list = String(text).split(/[,x]/).map(Number);
  if (list.some(v => !Number.isFinite(v)) || (n && list.length !== n)) throw new Fail(`--${flag} was "${text}". See --help.`, 2);
  return list;
}

function options(args) {
  const pairs = (text, flag) => Object.fromEntries(String(text ?? '').split(';').filter(s => s.trim()).map(s => {
    const i = s.lastIndexOf('=', flag === 'sub' ? undefined : s.indexOf('='));
    if (i < 1) throw new Fail(`--${flag} looks like --${flag} "name=value; other=value".`, 2);
    return [s.slice(0, i).trim(), s.slice(i + 1).trim()];
  }));
  const loop = args.loop === undefined ? undefined : numbers(args.loop, 1, 'loop')[0];
  const size = args.size && numbers(args.size, 2, 'size');
  if (size?.some(n => n < 16 || n > 4096)) throw new Fail('--size must be between 16 and 4096 pixels a side.', 2);
  if (loop !== undefined && !(loop > 0)) throw new Fail('--loop needs a number of seconds above 0.', 2);
  return {
    sets: pairs(args.set, 'set'), subs: pairs(args.sub, 'sub'), pick: args.pick, three: args.three, size, loop, zoom: args.zoom && numbers(args.zoom, 2, 'zoom'),
    times: args.times && numbers(args.times, 0, 'times'), mouse: args.mouse ? numbers(args.mouse, 2, 'mouse') : [.5, .5], hours: args.hours ? numbers(args.hours, 1, 'hours')[0] : 1,
    rounds: args.rounds ? Math.max(5, numbers(args.rounds, 1, 'rounds')[0]) : 15,
  };
}

/** A page with the measuring code in it, and the shaders compiled so far. */
async function open(browser) {
  const page = await browser.page({ width: 400, height: 300 });
  await page.eval(runtime);
  const call = async (method, ...rest) => {
    try { return await page.eval(async (m, a) => { const r = await window.fl[m](...a); return r === undefined ? null : r; }, method, rest); }
    catch (error) {
      if (/GPU_RESET/.test(error.message)) throw new Fail('The GPU gave up on this shader: one frame took too long. Look for a loop that never ends, or try a smaller --size.', 4);
      if (/NO_WEBGL(\d)/.test(error.message)) throw new Fail(`This browser has no WebGL ${error.message.match(/NO_WEBGL(\d)/)[1]} here.`, 3);
      throw error;
    }
  };
  let ids = 0;
  const mount = async (shader, text, uniforms) => {
    const id = `p${++ids}`, made = await call('compile', id, shader.gl, text, shader.vert);
    if (made.ok) await call('plan', id, uniforms.map(u => ({ ...u })));
    return { id, ...made };
  };
  return { page, call, mount };
}

async function prepare(lab, path, opt, text) {
  const shader = loadShader(path, { ...opt, text });
  const synthetic = madeUpVertex(shader), id = `base${Math.random()}`;
  let made;
  const own = ownVertex(shader);
  shader.vert = synthetic.text;
  if (own && varyings(shader).length) {
    const probe = `${shader.gl === 2 ? '#version 300 es\nprecision highp float; out vec4 o; void main(){ o = vec4(1.); }' : 'precision highp float; void main(){ gl_FragColor = vec4(1.); }'}`;
    const test = await lab.call('compile', 'cover', shader.gl, probe, own);
    if (test.ok) {
      await lab.call('plan', 'cover', plan(shader, test.uniforms, opt.sets).uniforms);
      if (await lab.call('covers', 'cover', 64, 64) > .99) {
        made = await lab.call('compile', id, shader.gl, shader.text, own);
        if (made.ok) { shader.vert = own; shader.notes.push('using the vertex shader next to it'); }
      }
    }
  }
  if (!made?.ok) {
    made = await lab.call('compile', id, shader.gl, shader.text, shader.vert);
    if (synthetic.list.length) shader.notes.push(`no usable vertex shader, so ${synthetic.list.map(v => v.name).join(', ')} ${synthetic.list.length > 1 ? 'were' : 'was'} filled across the frame`);
  }
  if (!made.ok) throw new Fail(`${shader.name} does not ${made.stage === 'link' ? 'link' : 'compile'}${made.stage === 'vertex' ? ' (vertex shader)' : ''}.\n${explain(shader, made.log)}`, 4);
  const p = plan(shader, made.uniforms, opt.sets);
  if (p.unknown.length) throw new Fail(`--set names no uniform called ${p.unknown.join(', ')}. This shader has: ${made.uniforms.filter(u => !/^fl_/.test(u.name)).map(u => u.name).join(', ') || 'none'}.`, 2);
  await lab.call('plan', id, p.uniforms);
  if (p.uniforms.some(u => u.kind === 'image')) {
    const images = {};
    for (const { path: file } of p.uniforms) if (file) {
      if (!existsSync(file)) throw new Fail(`No such image: ${file}`, 2);
      images[file] = dataUrl(readFileSync(file), { jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' }[file.split('.').pop().toLowerCase()] ?? 'image/png');
    }
    await lab.call('textures', shader.gl, images);
  }
  const gpu = await lab.call('info', shader.gl);
  if (made.log.trim()) shader.notes.push(...explain(shader, made.log).split('\n').filter(l => /^warning/.test(l)));
  return { shader, id, ...p, gpu, moves: p.uniforms.some(u => u.kind === 'time' || u.kind === 'frame') };
}

function preamble({ shader, guessed, unused, gpu, uniforms }) {
  const fed = uniforms.filter(u => ['time', 'res', 'mouse', 'dpr', 'aspect', 'frame', 'width', 'height'].includes(u.kind)).map(u => `${u.name}=${u.kind}${(u.scale ?? 1) === 1 ? '' : `*${u.scale}`}`);
  const lines = [`${shader.name}  WebGL ${shader.gl}, ${gpuName(gpu)}`];
  if (fed.length) lines.push(`driven: ${fed.join(', ')}`);
  const known = uniforms.filter(u => u.name in shader.values).length;
  if (known) lines.push(`${known} uniform value${known > 1 ? 's' : ''} read from the file`);
  if (guessed.length) lines.push(`GUESSED, set the real values with --set: ${guessed.slice(0, 8).join('; ')}${guessed.length > 8 ? ` and ${guessed.length - 8} more` : ''}`);
  if (unused.length) lines.push(`declared but never used: ${[...new Set(unused)].join(', ')}`);
  for (const n of shader.notes) lines.push(n);
  return lines;
}
const gpuName = g => g.software ? 'SOFTWARE RENDERER, not a GPU' : g.renderer.replace(/^ANGLE \([^,]*, (ANGLE Metal Renderer: )?/, '').replace(/,[^,]*\)?$/, '');

const STYLE = `<!doctype html><meta charset=utf8><style>*{box-sizing:border-box}html{background:#fff}body{margin:0;padding:20px 24px;font:13px/1.45 ui-sans-serif,system-ui,sans-serif;color:#111;width:1200px}
h1{font-size:15px;margin:0 0 12px;font-weight:600}.row{display:flex;gap:10px;margin-bottom:10px;align-items:flex-start}figure{margin:0}img{display:block;border:1px solid #ccc;border-radius:3px}figcaption{color:#444;font-size:12.5px;margin-top:3px;max-width:570px}.pixel{image-rendering:pixelated}</style>`;
const cell = (src, width, caption, sharp) => `<figure><img src="${src}" style="width:${Math.round(width)}px"${sharp ? ' class=pixel' : ''}><figcaption>${escapeHtml(caption)}</figcaption></figure>`;

async function save(browser, html, out, verb) {
  const file = resolve(out ?? join(tmpdir(), `shader-${verb}-${process.pid}.png`));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, await renderHtml(browser, html, { width: 1200, height: 600 }));
  return file;
}

const FLAT = f => f.hi - f.lo < 1.5 / 255 && Math.min(f.alphaHi, 1) - f.alphaLo < 1.5 / 255;
const flatText = f => f.clear > .99 && f.alphaLo < .004 ? 'the frame is fully transparent: alpha is 0' : `every pixel is the same colour, #${f.mean.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;

async function look(lab, browser, target, opt, out) {
  const S = await prepare(lab, target, opt), [w, h] = opt.size ?? [1280, 720], { mouse } = opt, straight = S.shader.straightAlpha;
  const times = (opt.times ?? (opt.loop ? [0, 1, 2, 3, 4, 5].map(i => i * opt.loop / 5) : S.moves ? [0, .5, 1, 2, 5, 10] : [0])).slice(0, 12);
  const found = [], shots = [], view = { w, h, mouse };
  for (const [i, t] of times.entries()) shots.push({ t, f: await lab.call('shoot', S.id, { ...view, t }, `s${i}`), src: await lab.call('picture', `s${i}`, { straight }) });
  const step = await Promise.all(times.slice(1).map((_, i) => lab.call('gap', `s${i}`, `s${i + 1}`)));
  if (shots.every(s => FLAT(s.f))) found.push(`PROBLEM ${flatText(shots[0].f)}${S.guessed.length ? '. A guessed uniform may be why' : ''}`);
  else if (S.moves && times.length > 1 && step.every(d => d === 0)) found.push('PROBLEM the picture never changes, although it has a time uniform');
  const middle = Math.min(shots.length - 1, 2), [bw, bh] = [128, 96].map((n, i) => Math.min(n, [w, h][i]));
  const crop = opt.zoom ? [opt.zoom[0] * w - bw / 2, opt.zoom[1] * h - bh / 2, bw, bh].map((v, i) => i < 2 ? Math.round(Math.min([w, h][i] - [bw, bh][i], Math.max(0, v))) : v) : await lab.call('detail', `s${middle}`, bw, bh);
  await lab.call('shoot', S.id, { w: 390, h: 844, t: times[middle], mouse, dpr: 1 }, 'tall');
  const cols = shots.length === 1 ? 1 : shots.length <= 4 && shots.length !== 3 ? 2 : 3, width = shots.length === 1 ? 900 : (1152 - (cols - 1) * 10) / cols;
  const rows = [];
  for (let i = 0; i < shots.length; i += cols) rows.push(`<div class=row>${shots.slice(i, i + cols).map(s => cell(s.src, width, seconds(s.t))).join('')}</div>`);
  const tall = await lab.call('picture', 'tall', { straight });
  const near = await lab.call('picture', `s${middle}`, { crop, zoom: 5, straight }), whole = await lab.call('picture', `s${middle}`, { straight, marks: [crop] });
  rows.push(`<div class=row>${cell(near, 640, `${bw}x${bh} pixels at ${crop[0]},${crop[1]}, enlarged 5 times (${seconds(times[middle])})`, true)}${cell(whole, 268, 'where the enlargement is')}${cell(tall, 222, '390x844')}</div>`);
  const sheet = await save(browser, `${STYLE}<h1>${escapeHtml(S.shader.name)}  ${w}x${h}</h1>${rows.join('')}`, out, 'look');
  const stats = shots.map((s, i) => `  ${seconds(s.t).padEnd(7)} brightness ${s.f.lo.toFixed(2)} to ${s.f.hi.toFixed(2)}, mean ${(s.f.mean.reduce((a, b) => a + b) / 3).toFixed(2)}${i ? `, changed ${(step[i - 1] * 100).toFixed(1)}%` : ''}${s.f.clear > .01 ? `, ${pct(s.f.clear)} see-through` : ''}${s.f.bad ? `, ${pct(s.f.bad)} NaN or infinite (magenta)` : ''}`);
  if (shots.some(s => s.f.bad)) found.push('PROBLEM some pixels are NaN or infinite, shown in magenta. Run check for the line');
  return { lines: [...preamble(S), ...stats, ...found], sheet, bad: found.length > 0, json: { gpu: S.gpu.renderer, guessed: S.guessed, unused: S.unused, frames: shots.map(({ t, f }) => ({ t, ...f })), found } };
}

async function check(lab, browser, target, opt, out) {
  const S = await prepare(lab, target, opt), [w, h] = opt.size ?? [800, 450], { mouse } = opt, { shader } = S;
  const times = opt.times ?? (S.moves ? [0, 1.7, 6.3, 23] : [0]), found = [], cells = [], ran = [], json = {};
  const problem = (text, fix) => found.push({ level: 'PROBLEM', text, fix }), note = (text, fix) => found.push({ level: 'note   ', text, fix });
  const straight = shader.straightAlpha, pic = (key, o) => lab.call('picture', key, { straight, ...o });
  const spot = b => `around ${b[0] + (b[2] >> 1)},${b[1] + (b[3] >> 1)}`;

  // Output range, NaN, flatness.
  const shots = [];
  for (const [i, t] of times.entries()) shots.push(await lab.call('shoot', S.id, { w, h, t, mouse }, `c${i}`));
  json.frames = shots;
  const worst = shots.reduce((a, b, i) => b.bad > shots[a].bad ? i : a, 0);
  if (shots[worst].bad) {
    const b = await lab.call('broken', `c${worst}`);
    problem(`${pct(shots[worst].bad)} of pixels are ${b.nan ? 'NaN' : 'infinite'} at ${seconds(times[worst])}, first at ${b.x},${b.y}. They show as black or garbage`);
    cells.push(cell(await pic(`c${worst}`), 570, `NaN or infinite pixels in magenta, ${seconds(times[worst])}`));
  }
  const flat = shots.every(FLAT);
  if (flat) problem(`${flatText(shots[0])}${S.guessed.length ? '. A guessed uniform may be why' : ''}`);
  const over = Math.max(...shots.map(f => f.over)), peak = Math.max(...shots.map(f => f.peak));
  if (over > .08) note(`${pct(over)} of pixels go above 1 (peak ${peak.toFixed(1)}) and lose their detail to clipping`, 'lower the gain, or tone map: c / (1. + c)');
  const under = Math.max(...shots.map(f => f.under));
  if (under > .15) note(`${pct(under)} of pixels go below 0 and clip`);
  const glare = Math.max(...shots.map(f => f.glare));
  if (glare > .02 && !straight) note(`colour is brighter than alpha on ${pct(glare)} of pixels. A WebGL canvas expects premultiplied colour, so these will glow on the page`, 'multiply rgb by alpha at the end, or create the context with premultipliedAlpha: false');

  // Calls outside the range the language defines. These look fine on one GPU and black on another.
  const guard = guarded(shader.text), guardAt = guard && await lab.mount(shader, guard, S.uniforms);
  if (guardAt?.ok) {
    const hits = new Map();
    for (const t of times) for (const u of await lab.call('undefineds', guardAt.id, { w, h, t, mouse })) { const k = `${u.line} ${u.kind}`; if (!(hits.get(k)?.share > u.share)) hits.set(k, { ...u, t }); }
    json.undefined = [...hits.values()];
    for (const u of [...hits.values()].sort((a, b) => b.share - a.share).slice(0, 4)) {
      const [what, fix] = riskOf(u.kind);
      const text = `${what} at ${where(shader, u.line)}, on ${pct(u.share)} of pixels at ${seconds(u.t)}. GLSL leaves the result undefined, so it varies between GPUs`;
      u.kind === 7 ? note(text, fix) : problem(text, fix);
    }
    ran.push('undefined maths');
  } else ran.push('undefined maths SKIPPED (this shader could not be rewritten for it)');

  let shiftId;
  if (!flat) {
    // Aliasing, at the time it is worst.
    const shift = await lab.mount(shader, shifted(shader.text), S.uniforms);
    if (shift.ok) {
      shiftId = shift.id;
      let bad;
      for (const t of times.slice(0, 3)) { const a = await lab.call('aliasing', shift.id, { w, h, t, mouse }, null); if (!bad || a.share > bad.share) bad = { ...a, t }; }
      json.aliasing = bad;
      if (bad.grain > .3) note(`per-pixel grain or hash noise on ${pct(bad.grain)} of the frame: fine if meant`);
      if (bad.share > .0006 && bad.ofEdges > .12) {
        problem(`jagged edges: ${pct(bad.share)} of pixels, ${pct(bad.ofEdges)} of the hard edges, miss their true value by up to ${Math.round(bad.worst * 100)}% (worst ${spot(bad.box)} at ${seconds(bad.t)}). They crawl when they move`, 'smoothstep over fwidth(d), and fade patterns finer than a pixel');
        await lab.call('aliasing', shift.id, { w, h, t: bad.t, mouse }, 'alias');
        cells.push(cell(await pic('alias1', { crop: bad.box, zoom: 5 }), 571, `jagged: as drawn, ${bad.box[2]}x${bad.box[3]} pixels ${spot(bad.box)}`, true), cell(await pic('aliasN', { crop: bad.box, zoom: 5 }), 571, 'the same pixels with 16 samples each: the target', true));
      }
      ran.push('aliasing');
    } else ran.push('aliasing SKIPPED (this shader could not be rewritten for it)');

    // Banding.
    let band;
    for (const [i, t] of times.slice(0, 3).entries()) { const b = await lab.call('banding', S.id, { w, h, t, mouse }); if (!band || b.dark > band.dark) band = { ...b, i }; }
    json.banding = band;
    if (band.share > .12) {
      const text = `banding: ${pct(band.share)} of the frame is a staircase of flat steps about ${band.width} pixels wide`;
      const fix = 'add noise of half an 8-bit level: col += (hash(gl_FragCoord.xy) - .5) / 255.';
      if (band.dark > .12) {
        problem(`${text}, ${pct(band.dark)} in dark tones where steps show most (${spot(band.box)})`, fix);
        cells.push(cell(await bandPicture(lab, S.id, { w, h, t: times[band.i], mouse }, band.box), 571, `banding: ${band.box[2]}x${band.box[3]} pixels ${spot(band.box)}, contrast stretched`, true));
      } else if (band.share > .3 && band.width >= 20) note(`${text}, in tones bright enough to hide most of it`, fix);
    }
    ran.push('banding');
  }

  if (!flat && S.moves) {
    // A long-open page.
    const late = opt.hours * 3600, near = [];
    const small = { w: 480, h: 270, mouse };
    for (const t of [2, 5.3, 11, 19, 31, 47]) near.push(await lab.call('character', S.id, { ...small, t }));
    const far = [];
    for (const t of [late + 3.1, late + 17.7]) far.push(await lab.call('character', S.id, { ...small, t }));
    const top = k => Math.max(...near.map(n => n[k])), low = k => Math.min(...near.map(n => n[k]));
    const every = test => far.every(test), age = `after ${opt.hours} hour${opt.hours === 1 ? '' : 's'}`, before = found.length;
    if (top('move') === 0) problem('the picture never changes, although it has a time uniform');
    else if (every(f => f.bad > .01) && !near.some(n => n.bad)) problem(`${age} the output is NaN or infinite`, 'wrap time');
    else if (every(f => f.hi - f.lo < .01) && top('hi') - low('lo') > .05) problem(`${age} the frame has gone flat`, 'something grows with time without limit: wrap it');
    else if (every(f => f.same > top('same') + .15 && f.same > top('same') * 1.5)) problem(`${age} neighbouring pixels collapse into blocks: time has grown too large for 32-bit floats`, 'wrap time where the pattern repeats, before adding it to coordinates');
    else if (every(f => f.still > 0 && low('still') === 0 && top('still') === 0) || every(f => f.rough > top('rough') * 3 + .6)) problem(`${age} motion steps instead of flowing: time has lost its fine digits`, 'wrap time where the pattern repeats, before multiplying it');
    else if (every(f => f.detail > top('detail') * 2.2 || f.detail < low('detail') / 2.2 || f.move > top('move') * 3)) problem(`${age} it looks different: ${far[0].move > top('move') * 3 ? `it moves ${(median(far.map(n => n.move)) / median(near.map(n => n.move))).toFixed(0)} times as much each frame` : `fine detail is ${(median(far.map(n => n.detail)) / median(near.map(n => n.detail))).toFixed(1)} times what it was in the first minute`}`, 'something grows with time without limit: wrap it, or use sin()');
    if (found.length > before && far[0]) { await lab.call('shoot', S.id, { w, h, t: late + 3.1, mouse }, 'late'); cells.push(cell(await pic(`c${Math.min(1, times.length - 1)}`), 571, `at ${seconds(times[Math.min(1, times.length - 1)])}`), cell(await pic('late'), 571, age)); }
    json.long = { near, far };
    ran.push(`${opt.hours} h of running`);
  }

  if (!flat) {
    // 16-bit floats, which phones use for mediump and most desktops do not.
    const half = halved(shader.text), soft = half && shiftId && await lab.mount(shader, half, S.uniforms);
    if (soft?.ok) {
      const t = S.moves ? 60 : 0;
      await lab.call('shoot', shiftId, { w, h, t, mouse }, 'full'); await lab.call('shoot', soft.id, { w, h, t, mouse }, 'half');
      const d = await lab.call('differ', 'full', 'half');
      json.mediump = d;
      if (d.blurred > 14 || d.mean > 9) {
        problem(`asks for mediump, which phones run at 16 bits. An estimate of that at ${seconds(t)} is off by ${d.mean.toFixed(0)} of 255 on average`, 'precision highp float;');
        cells.push(cell(await pic('full'), 571, `32-bit floats, ${seconds(t)}`), cell(await pic('half'), 571, 'estimated 16-bit floats, as on a phone'));
      }
      ran.push('mediump (estimated)');
    } else if (half) ran.push('mediump SKIPPED (this shader could not be rewritten for it)');

    // Does the pattern keep its size on a high-density screen?
    if (shiftId) {
      const t = times.at(-1);
      await lab.call('shoot', shiftId, { w, h, t, mouse }, 'x1', 3); await lab.call('shoot', shiftId, { w: w * 2, h: h * 2, t, mouse, dpr: 2 }, 'x2', 2);
      const d = await lab.call('differ', 'x1', 'x2');
      json.density = d;
      if (d.blurred > 40 && d.mean > 6) { note('the picture is different at twice the pixels: something is sized in device pixels, so it shrinks on a 2x screen', 'multiply pixel sizes by a device pixel ratio uniform'); }
      ran.push('2x screens');
    }
  }

  if (opt.loop) {
    if (!S.moves) throw new Fail('--loop needs a time uniform, and this shader has none. Name it with --set yourName=time.', 2);
    const s = json.seam = await lab.call('seam', S.id, { w: 480, h: 270, mouse }, opt.loop);
    if (s.step > s.usualStep * 1.8 + .0005) {
      problem(`the loop jumps: the step from ${seconds(opt.loop)} back to 0 is ${(s.step / Math.max(s.usualStep, 1e-6)).toFixed(0)} times the largest normal step`, `give every moving term a whole number of turns in ${opt.loop} s, or crossfade the ends`);
      cells.push(cell(await pic('loop1'), 571, `${seconds(opt.loop)}: last frame`), cell(await pic('loop0'), 571, '0 s: the frame after it'));
    } else if (s.bend > s.usualBend * 2.5 + .0005) problem(`the loop changes speed or direction at the seam: ${(s.bend / Math.max(s.usualBend, 1e-6)).toFixed(0)} times the largest normal change`, 'the ends match but their velocity does not: drive it with sin and cos of one full turn');
    ran.push('loop seam');
  }

  const rows = [];
  for (let i = 0; i < cells.length; i += 2) rows.push(`<div class=row>${cells.slice(i, i + 2).join('')}</div>`);
  const sheet = rows.length ? await save(browser, `${STYLE}<h1>${escapeHtml(shader.name)}  ${w}x${h}</h1>${rows.join('')}`, out, 'check') : null;
  const lines = [...preamble(S), `measured at ${w}x${h}, ${times.map(seconds).join(', ')}: output range, ${ran.join(', ')}`, '',
    ...(found.length ? found.flatMap(f => [`${f.level} ${f.text}.`, ...(f.fix ? [`        fix: ${f.fix}`] : [])]) : ['Nothing measured is wrong. Whether it looks good is for look, and your eyes.'])];
  return { lines, sheet, bad: found.some(f => f.level === 'PROBLEM'), json: { gpu: S.gpu.renderer, guessed: S.guessed, unused: S.unused, found, ...json } };
}

async function bandPicture(lab, id, view, box) {
  await lab.call('shoot', id, view, 'band');
  return lab.page.eval(async ([x, y, w, h]) => {
    // Quantise as the screen does, then stretch the crop's own range so the steps can be seen.
    const url = await window.fl.picture('band', { crop: [x, y, w, h] });
    const image = await createImageBitmap(await (await fetch(url)).blob()), c = new OffscreenCanvas(w, h), pen = c.getContext('2d');
    pen.drawImage(image, 0, 0);
    const px = pen.getImageData(0, 0, w, h), d = px.data;
    for (let k = 0; k < 3; k++) { let lo = 255, hi = 0; for (let i = k; i < d.length; i += 4) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); } for (let i = k; i < d.length; i += 4) d[i] = (d[i] - lo) / Math.max(1, hi - lo) * 255; }
    pen.putImageData(px, 0, 0);
    const blob = await c.convertToBlob();
    return new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
  }, box);
}

const blank = gl => gl === 2 ? '#version 300 es\nprecision highp float; uniform vec2 uRes; out vec4 o; void main(){ o = vec4(gl_FragCoord.xy / uRes, .5, 1.); }' : 'precision highp float; uniform vec2 uRes; void main(){ gl_FragColor = vec4(gl_FragCoord.xy / uRes, .5, 1.); }';
const timesOf = (S, opt) => opt.times ?? (S.moves ? [1, 4, 9] : [0]);
/** Pairs of rounds where the driver reported no interruption. */
const ratios = (a, b) => a.map((x, i) => x && b[i] ? b[i] / x : null).filter(Boolean);
/** A distribution-free 95% interval for the median. */
const interval = list => { const s = [...list].sort((a, b) => a - b), k = Math.max(0, Math.floor(s.length / 2 - .98 * Math.sqrt(s.length))); return [s[k], s[s.length - 1 - k]]; };

/** The mean over sampled times of each time's median, so one heavy moment counts once. */
const typical = (list, n) => { const each = Array.from({ length: n }, (_, k) => median(list.filter((x, i) => x !== null && i % n === k))); return { mean: each.reduce((a, b) => a + b) / n, each }; };

async function cost(lab, target, opt) {
  const S = await prepare(lab, target, opt), [w, h] = opt.size ?? [1920, 1080], { mouse } = opt, times = timesOf(S, opt), T = times.length;
  const empty = await lab.mount({ gl: S.shader.gl, vert: madeUpVertex({ gl: S.shader.gl, text: '' }).text }, blank(S.shader.gl), [{ name: 'uRes', kind: 'res', scale: 1, n: 2, set: '2f' }]);
  const entry = (id, by) => ({ id, w: Math.round(w * by), h: Math.round(h * by), times, mouse });
  const { ms: [big, small, big0, small0], w: tw, h: th } = await lab.call('time', [entry(S.id, 1), entry(S.id, .5), entry(empty.id, 1), entry(empty.id, .5)], { rounds: Math.max(opt.rounds, T * 3) });
  // Two sizes, so whatever a frame costs before its first pixel cancels out.
  const area = tw * th * .75 / 1e6, per = (a, b) => a.map((x, i) => x && b[i] ? Math.max(0, x - b[i]) / area : null);
  const mine = per(big, small), { mean, each } = typical(mine, T), base = typical(per(big0, small0), T).mean;
  const wobble = mine.map((x, i) => x === null ? null : x / Math.max(each[i % T], 1e-6)).filter(x => x !== null), spread = [at(wobble, .25) * mean, at(wobble, .75) * mean];
  const json = { gpu: S.gpu.renderer, software: S.gpu.software, timer: S.gpu.timer, msPerMegapixel: mean, spread, emptyMsPerMegapixel: base, byTime: Object.fromEntries(times.map((t, i) => [t, each[i]])), size: [tw, th], rounds: wobble.length };
  const lines = preamble(S);
  if (S.gpu.software) return { lines: [...lines, `No GPU here, so no milliseconds. Relative only: ${(mean / Math.max(base, 1e-6)).toFixed(1)} times the work of an empty shader, on a CPU.`, 'compare and ladder still rank versions against each other.'], json: { gpu: json.gpu, software: true, timesEmpty: mean / Math.max(base, 1e-6) } };
  lines.push(`${ms(mean)} ms per megapixel (middle half of ${wobble.length} rounds: ${ms(spread[0])} to ${ms(spread[1])}). An empty shader costs ${ms(base)}.`);
  if (T > 1 && Math.max(...each) > Math.min(...each) * 1.25) lines.push(`it depends on the moment: ${times.map((t, i) => `${ms(each[i])} at ${seconds(t)}`).join(', ')}`);
  lines.push(`so a full-screen frame on this GPU: 1920x1080 ${ms(mean * 2.074)} ms, 1440x900 at 2x ${ms(mean * 5.184)} ms, 390x844 at 3x ${ms(mean * 2.962)} ms`);
  lines.push(`timed at ${tw}x${th} and half that, ${times.map(seconds).join(', ')}, by ${S.gpu.timer ? 'GPU timer' : 'wall clock, because this browser has no GPU timer'}. This machine only: a phone or an old laptop can be many times slower.`);
  if ((spread[1] - spread[0]) / mean > .2) lines.push('note    the spread is wide: something else is using the GPU. Run it again before trusting the figure.');
  return { lines, json };
}

const SAME = ['identical', 'within one level', 'no visible change', 'only stray pixels differ'];
const looks = d => d.max < .02 ? SAME[0] : d.max <= 1.01 ? SAME[1] : d.p999 <= 2 && d.blurred <= 1.5 ? (d.max > 12 ? SAME[3] : SAME[2]) : d.blurred <= 4 && d.mean <= 2.5 ? 'slight change' : 'visible change';

async function ladder(lab, browser, target, opt, out) {
  const S = await prepare(lab, target, opt), [w, h] = opt.size ?? [1280, 720], { mouse } = opt, times = timesOf(S, opt), entry = (id, ww = w, hh = h) => ({ id, w: ww, h: hh, times, mouse });
  const tries = [], failed = [];
  for (const v of variants(S.shader).slice(0, 16)) { const m = await lab.mount(S.shader, v.text, S.uniforms); m.ok ? tries.push({ ...v, id: m.id }) : failed.push(v.label); }
  tries.push({ kind: 'size', label: 'half resolution, scaled up', at: 'canvas', id: S.id, w: w >> 1, h: h >> 1 }, { kind: 'size', label: '3/4 resolution, scaled up', at: 'canvas', id: S.id, w: Math.round(w * .75), h: Math.round(h * .75) });
  const { ms: all, w: tw } = await lab.call('time', [entry(S.id), ...tries.map(t => entry(t.id, t.w, t.h))], { rounds: opt.rounds });
  for (const [i, t] of tries.entries()) {
    const r = ratios(all[0], all[i + 1]), [lo, hi] = interval(r);
    Object.assign(t, { saves: 1 - median(r), sure: hi < .97 || lo > 1.03, d: null });
    for (const [j, time] of times.entries()) {
      await lab.call('shoot', S.id, { w, h, t: time, mouse }, 'was'); await lab.call('shoot', t.id, { w: t.w ?? w, h: t.h ?? h, t: time, mouse, dpr: (t.w ?? w) / w }, `try${i}`);
      const d = await lab.call('differ', 'was', `try${i}`);
      if (!t.d || d.mean > t.d.mean) { t.d = d; t.t = time; }
    }
    t.looks = looks(t.d);
  }
  tries.sort((a, b) => b.saves - a.saves);
  const lines = [...preamble(S), `${S.gpu.software ? 'Timed on a CPU, so relative only.' : `${ms(typical(all[0], times.length).mean * (w / tw) ** 2)} ms a frame at ${w}x${h}.`} Each row is one change, tried on its own:`, ''];
  const row = t => `${(t.sure ? `${t.saves > 0 ? 'saves' : 'costs'} ${Math.abs(Math.round(t.saves * 100))}%` : 'no gain').padEnd(11)} ${t.label.padEnd(30)} ${t.kind === 'function' ? '' : `${t.looks}, mean ${t.d.mean.toFixed(1)} worst ${Math.round(t.d.max)} of 255`}  ${t.at}`;
  lines.push(...tries.filter(t => t.kind !== 'function').map(row));
  const parts = tries.filter(t => t.kind === 'function');
  if (parts.length) lines.push('', 'where the time goes, with each function skipped (an upper bound: whatever only fed it goes too, so rows overlap):', ...parts.slice(0, 8).map(row));
  if (failed.length) lines.push(`could not try: ${failed.join(', ')}`);
  const worth = tries.filter(t => t.kind !== 'function' && t.sure && t.saves > .04 && t.d.max > 1.01).slice(0, 5), cells = [];
  await lab.call('shoot', S.id, { w, h, t: times.at(-1), mouse }, 'was');
  // The same enlarged patch of each version, blended up as a browser would scale the canvas.
  const [x, y, bw, bh] = await lab.call('detail', 'was', Math.min(w, 188), Math.min(h, 120)), zoomed = (key, by) => lab.call('picture', key, { crop: [x * by, y * by, bw * by, bh * by].map(Math.round), zoom: 2 / by, smooth: by < 1 });
  cells.push(cell(await zoomed('was', 1), 377, `now: ${bw}x${bh} pixels at ${x},${y}, enlarged twice, ${seconds(times.at(-1))}`));
  for (const t of worth) { const key = `try${all.length}`; await lab.call('shoot', t.id, { w: t.w ?? w, h: t.h ?? h, t: times.at(-1), mouse }, key); cells.push(cell(await zoomed(key, (t.w ?? w) / w), 377, `${t.label}: saves ${Math.round(t.saves * 100)}%, ${t.looks}`)); }
  const rows = [];
  for (let i = 0; i < cells.length; i += 3) rows.push(`<div class=row>${cells.slice(i, i + 3).join('')}</div>`);
  const sheet = worth.length ? await save(browser, `${STYLE}<h1>${escapeHtml(S.shader.name)}: cheaper versions</h1>${rows.join('')}`, out, 'ladder') : null;
  return { lines, sheet, json: { gpu: S.gpu.renderer, software: S.gpu.software, tries: tries.map(({ kind, label, at: line, saves, sure, looks: l, d }) => ({ kind, label, at: line, saves, sure, looks: l, mean: d.mean, max: d.max })) } };
}

async function compare(lab, browser, files, opt, out) {
  let [a, b] = files, textA, nameA;
  if (!b) {
    b = a;
    const git = (...rest) => execFileSync('git', ['-C', dirname(resolve(a)), ...rest], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 5e7 });
    if (!existsSync(a)) throw new Fail(`No such file: ${a}`, 2);
    try { textA = git('show', `HEAD:./${basename(a)}`); } catch { throw new Fail(`${a} is not in git HEAD. Name two files: compare BEFORE AFTER.`, 2); }
    nameA = 'git HEAD';
  }
  const A = await prepare(lab, a, opt, textA), B = await prepare(lab, b, { ...opt }), [w, h] = opt.size ?? [800, 450], { mouse } = opt;
  const times = opt.times ?? (A.moves || B.moves ? [0, 1.7, 6.3, 23] : [0]);
  // The same uniform must hold the same value on both sides, or the comparison means nothing.
  const theirs = Object.fromEntries(A.uniforms.map(u => [u.name, u]));
  for (const u of B.uniforms) { const t = theirs[u.name]; if (t && t.type === u.type && t.size === u.size) Object.assign(u, t); }
  await lab.call('plan', B.id, B.uniforms);
  let worst;
  for (const t of times) {
    await lab.call('shoot', A.id, { w, h, t, mouse }, 'A'); await lab.call('shoot', B.id, { w, h, t, mouse }, 'B');
    const d = await lab.call('differ', 'A', 'B');
    if (!worst || d.mean > worst.mean) worst = { ...d, t };
  }
  const [W, H] = [1920, 1080], entry = S => ({ id: S.id, w: W, h: H, times: timesOf(A, opt), mouse });
  const { ms: [ta, tb], w: tw } = await lab.call('time', [entry(A), entry(B)], { rounds: Math.max(opt.rounds, 15) }), grow = (W / tw) ** 2, r = ratios(ta, tb), mid = median(r), [lo, hi] = interval(r);
  const speed = hi < .97 ? 'cheaper' : lo > 1.03 ? 'dearer' : 'too close to call', verdict = looks(worst), labelA = nameA ?? basename(a), labelB = nameA ? 'working copy' : basename(b);
  const same = SAME.includes(verdict), change = Math.abs(Math.round((1 - mid) * 100));
  const lines = [`A ${labelA}   B ${labelB}   ${gpuName(A.gpu)}`];
  if (A.guessed.length || B.guessed.length) lines.push(`GUESSED on both sides: ${[...new Set([...A.guessed, ...B.guessed])].slice(0, 8).join('; ')}`);
  lines.push(`picture: ${verdict}. Mean ${worst.mean.toFixed(2)}, worst pixel ${Math.round(worst.max)} of 255, at ${seconds(worst.t)} (worst of ${times.map(seconds).join(', ')}, ${w}x${h})`);
  if (!same && worst.blurred <= 1.5) lines.push('note    the difference averages out over 8 pixels, so it is grain or noise that changed, not the shapes');
  const abs = A.gpu.software ? '' : `${ms(median(ta.filter(Boolean)) * grow)} to ${ms(median(tb.filter(Boolean)) * grow)} ms at ${W}x${H}, `;
  lines.push(`cost: ${speed}${speed === 'too close to call' ? '' : ` by ${change}%`}. ${abs}B/A ${mid.toFixed(2)} (95% interval ${lo.toFixed(2)} to ${hi.toFixed(2)}, ${r.length} rounds taken in turn)${A.gpu.software ? ', on a CPU, relative only' : ''}`);
  let sheet;
  if (worst.max > 1.01) {
    await lab.call('shoot', A.id, { w, h, t: worst.t, mouse }, 'A'); await lab.call('shoot', B.id, { w, h, t: worst.t, mouse }, 'B');
    const gain = Math.min(64, Math.max(1, Math.round(200 / Math.max(worst.max, 1))));
    await lab.call('differ', 'A', 'B', gain);
    const wide = [['A', `A ${labelA}, ${seconds(worst.t)}`], ['B', `B ${labelB}`], ['diff', `difference, ${gain} times stronger`]], c = [], n = [];
    for (const [key, label] of wide) { c.push(cell(await lab.call('picture', key, { marks: [worst.box] }), 377, label)); n.push(cell(await lab.call('picture', key, { crop: worst.box, zoom: 4 }), 377, key === 'A' ? `the marked ${worst.box[2]}x${worst.box[3]} pixels` : '', true)); }
    sheet = await save(browser, `${STYLE}<h1>${escapeHtml(`${verdict}; ${speed}`)}</h1><div class=row>${c.join('')}</div><div class=row>${n.join('')}</div>`, out, 'compare');
  }
  return { lines, sheet, bad: !same || speed === 'dearer', json: { gpu: A.gpu.renderer, picture: verdict, ...worst, speed, ratio: mid, interval: [lo, hi] } };
}

/** Runs in the page before its own scripts: remembers shader sources, programs and the last value of every uniform. */
function spy() {
  const seen = window.__shaders = [], byProgram = new WeakMap(), names = new WeakMap();
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext].filter(Boolean)) {
    const P = C.prototype, wrap = (name, before) => { const real = P[name]; if (real) P[name] = function (...a) { const r = real.apply(this, a); try { before.call(this, r, ...a); } catch { /* the page matters more */ } return r; }; };
    const link = P.linkProgram, current = new WeakMap();
    P.linkProgram = function (p) {
      const r = link.call(this, p);
      const sources = (this.getAttachedShaders(p) ?? []).map(s => [this.getShaderParameter(s, this.SHADER_TYPE), this.getShaderSource(s)]);
      const entry = { frag: sources.find(s => s[0] === this.FRAGMENT_SHADER)?.[1], vert: sources.find(s => s[0] === this.VERTEX_SHADER)?.[1], uniforms: {}, draws: 0, pixels: 0 };
      byProgram.set(p, entry); seen.push(entry);
      return r;
    };
    wrap('getUniformLocation', (location, p, name) => { if (location) names.set(location, [byProgram.get(p), name]); });
    wrap('useProgram', function (_, p) { current.set(this, p); });
    for (const n of [1, 2, 3, 4]) for (const t of ['f', 'i', 'ui']) {
      wrap(`uniform${n}${t}`, (_, l, ...v) => { const [e, name] = names.get(l) ?? []; if (e) e.uniforms[name] = v.map(Number); });
      wrap(`uniform${n}${t}v`, (_, l, v) => { const [e, name] = names.get(l) ?? []; if (e) e.uniforms[name] = Array.from(v, Number); });
    }
    for (const d of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) wrap(d, function () { const e = byProgram.get(current.get(this)); if (e) { e.draws++; const v = this.getParameter(this.VIEWPORT); e.pixels = Math.max(e.pixels, v[2] * v[3]); } });
  }
}

async function grab(browser, url, out) {
  const page = await browser.page({ width: 1280, height: 800 });
  await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${spy})()` });
  await page.goto(url, { settle: 2500 });
  const list = (await page.eval(() => window.__shaders)).filter(e => e.frag);
  await page.close();
  if (!list.length) throw new Fail(`${url} compiled no WebGL shaders in 2.5 s. It may use WebGPU, a worker, or start on scroll or click.`);
  const folder = resolve(out ?? join(tmpdir(), `shaders-${process.pid}`)), lines = [], unique = new Map();
  mkdirSync(folder, { recursive: true });
  for (const e of list) { const old = unique.get(e.frag); if (!old || e.draws > old.draws) unique.set(e.frag, e); }
  const sorted = [...unique.values()].sort((a, b) => b.pixels * Math.min(1, b.draws) - a.pixels * Math.min(1, a.draws));
  for (const [i, e] of sorted.entries()) {
    const file = join(folder, `${i + 1}.frag`);
    writeFileSync(file, e.frag);
    if (e.vert) writeFileSync(join(folder, `${i + 1}.vert`), e.vert);
    writeFileSync(`${file}.json`, JSON.stringify({ uniforms: e.uniforms }, null, 1));
    lines.push(`${file}  ${e.frag.split('\n').length} lines, ${e.draws ? `drawn ${e.draws} times into ${(e.pixels / 1e6).toFixed(2)} megapixels` : 'compiled but never drawn'}, ${Object.keys(e.uniforms).length} uniforms saved`);
  }
  lines.push('Uniform values load by themselves when you run look, check or cost on these files. Textures are not saved: give them with --set.');
  return { lines, json: { folder, shaders: sorted.map(({ draws, pixels, uniforms }) => ({ draws, pixels, uniforms })) } };
}

await main(HELP, ['json', 'three'], async args => {
  const [verb, ...files] = args._;
  if (!VERBS.includes(verb)) throw new Fail(`Start with one of: ${VERBS.join(', ')}.`, 2);
  const known = ['_', 'set', 'sub', 'pick', 'size', 'times', 'mouse', 'zoom', 'loop', 'hours', 'three', 'rounds', 'out', 'json'], odd = Object.keys(args).find(k => !known.includes(k));
  if (odd) throw new Fail(`Unknown option --${odd}. See --help.`, 2);
  if (!files.length || files.length > (verb === 'compare' ? 2 : 1)) throw new Fail(verb === 'compare' ? 'compare takes one or two files.' : `${verb} takes one ${verb === 'grab' ? 'URL' : 'file'}.`, 2);
  const opt = options(args);
  if (verb !== 'grab' && verb !== 'compare') loadShader(files[0], opt); // Fail on a bad path before starting a browser.
  const browser = await launch({ args: ['--enable-gpu', '--ignore-gpu-blocklist', ...(process.env.SHADER_SOFTWARE ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : process.platform === 'darwin' ? ['--use-angle=metal'] : [])] });
  let result;
  try {
    if (verb === 'grab') result = await grab(browser, files[0], args.out);
    else {
      const lab = await open(browser);
      result = verb === 'look' ? await look(lab, browser, files[0], opt, args.out) : verb === 'check' ? await check(lab, browser, files[0], opt, args.out)
        : verb === 'cost' ? await cost(lab, files[0], opt) : verb === 'ladder' ? await ladder(lab, browser, files[0], opt, args.out) : await compare(lab, browser, files, opt, args.out);
    }
  } finally { browser.close(); }
  if (args.json) console.log(JSON.stringify({ ...result.json, sheet: result.sheet ?? undefined }, (_, v) => typeof v === 'number' ? Number(v.toPrecision(4)) : v, 1));
  else { for (const l of result.lines) console.log(l); if (result.sheet) console.log(`\nsheet: ${result.sheet}`); }
  return result.bad ? 4 : 0;
});
