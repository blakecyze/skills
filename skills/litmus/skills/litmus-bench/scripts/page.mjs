// Weighs a page load or an interaction in a real browser, names what it is made of, and compares two of them.

import { existsSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Fail, act, launch, parseActions, toUrl } from './chrome.mjs';
import { serve } from './serve.mjs';
import { loadMap, origin, packages } from './sourcemap.mjs';
import { judge, median, race } from './stats.mjs';
import { exitCode, signed, time, verdict } from './words.mjs';

const KB = 1000, sleep = ms => new Promise(r => setTimeout(r, ms));
const kb = bytes => bytes >= 9.995e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${bytes < 9950 ? (bytes / KB).toFixed(1) : Math.round(bytes / KB)} KB`;
const LIMITS = { total: 1500, js: 350, css: 100, img: 800, font: 200, lcp: 2500, block: 200, cls: 0.1, response: 200, late: 3 };
const FRAME_RUNS = 3;
const KIND = { Script: 'js', Stylesheet: 'css', Image: 'img', Font: 'font', Document: 'html', Media: 'media', Fetch: 'data', XHR: 'data' };
const DEV_SERVER = /\/@vite\/client|\/@react-refresh|\/node_modules\/\.vite\/|webpack-hmr|hot-update\.|\/_next\/static\/(development|webpack\/)|turbopack[-_].*hmr|livereload\.js/;

/** Runs in every page before its own scripts. */
function observe() {
  const seen = window.__bench = { lcp: 0, cls: 0, long: [], events: [], shifted: [] };
  const name = el => !el?.localName ? '' : el.id ? `#${el.id}` : el.localName + [...el.classList].slice(0, 2).map(c => `.${c}`).join('');
  const watch = (type, fn, extra) => { try { new PerformanceObserver(l => l.getEntries().forEach(fn)).observe({ type, buffered: true, ...extra }); } catch { /* not supported */ } };
  watch('largest-contentful-paint', e => { seen.lcp = e.startTime; seen.lcpName = name(e.element); seen.lcpLazy = e.element?.loading === 'lazy'; });
  watch('layout-shift', e => { if (!e.hadRecentInput) { seen.cls += e.value; for (const s of e.sources ?? []) { const n = name(s.node); if (n && !seen.shifted.includes(n)) seen.shifted.push(n); } } });
  watch('longtask', e => seen.long.push({ at: e.startTime, ms: e.duration }));
  watch('event', e => { if (e.interactionId) seen.events.push({ at: e.startTime, ms: e.duration, type: e.name }); }, { durationThreshold: 16 });
}

/** Opens a page as a first visit, waits until the network is quiet, and hands it over with its requests. */
async function open(browser, url, o, watch) {
  const page = await browser.page({ width: o.size[0], height: o.size[1], theme: o.theme });
  const files = new Map(), live = new Set();
  let status = 200, type = '';
  page.on('Network.requestWillBeSent', e => {
    if (/^(data|blob):/.test(e.request.url)) return;
    live.add(e.requestId);
    files.set(e.requestId, { id: e.requestId, url: e.request.url, kind: KIND[e.type] ?? 'other', bytes: 0 });
  });
  page.on('Network.responseReceived', e => {
    const f = files.get(e.requestId);
    if (!f) return;
    const headers = Object.fromEntries(Object.entries(e.response.headers).map(([k, v]) => [k.toLowerCase(), v]));
    Object.assign(f, { status: e.response.status, mime: e.response.mimeType, packed: Boolean(headers['content-encoding']) });
    if (e.type === 'Document' && !type) { type = e.type; status = e.response.status; }
    if (/event-stream/.test(f.mime)) live.delete(e.requestId);
  });
  page.on('Network.loadingFinished', e => { live.delete(e.requestId); const f = files.get(e.requestId); if (f) f.bytes = e.encodedDataLength; });
  page.on('Network.loadingFailed', e => live.delete(e.requestId));
  await Promise.all([
    page.cdp('Network.enable', { maxTotalBufferSize: 2e8, maxResourceBufferSize: 5e7 }), page.cdp('Network.setCacheDisabled', { cacheDisabled: true }), page.cdp('Network.setBypassServiceWorker', { bypass: true }),
    // Thread time leaves out the moments when the machine was busy with something else.
    page.cdp('Performance.enable', { timeDomain: 'threadTicks' }),
    page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${observe})()` }),
  ]);
  page.slow = async () => {
    await page.cdp('Emulation.setCPUThrottlingRate', { rate: o.cpu });
    if (o.net) await page.cdp('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: o.net * 125000, uploadThroughput: o.net * 125000 });
  };
  if (!o.actions.length) await page.slow();
  if (watch) await page.cdp('Profiler.enable');
  if (watch === 'coverage') await page.cdp('Profiler.startPreciseCoverage', { callCount: false, detailed: true });
  if (watch === 'profile') { await page.cdp('Profiler.setSamplingInterval', { interval: 250 }); if (!o.actions.length) await page.cdp('Profiler.start'); }
  await page.goto(url, { settle: 0, timeout: 60000 });
  if (status >= 400) throw new Fail(`${url} answered ${status}, so there is no page to measure.`);
  for (let quiet = performance.now(), end = quiet + 6000; performance.now() < end && performance.now() - quiet < 500;) { if (live.size) quiet = performance.now(); await sleep(25); }
  page.files = files;
  page.finish = async () => {
    const { origin: from } = new URL(url);
    if (from !== 'null') await page.cdp('Storage.clearDataForOrigin', { origin: from, storageTypes: 'all' }).catch(() => {});
    await page.close();
  };
  return page;
}

async function counters(page) {
  const { metrics } = await page.cdp('Performance.getMetrics'), m = Object.fromEntries(metrics.map(x => [x.name, x.value]));
  return { work: m.TaskDuration * 1000, script: m.ScriptDuration * 1000, style: m.RecalcStyleDuration * 1000, layout: m.LayoutDuration * 1000, layouts: m.LayoutCount };
}

/** Elements in the page. The browser's own count also holds text and removed nodes not yet thrown away, so equal pages can differ. */
const tally = page => page.eval(() => document.querySelectorAll('*').length);

/** Main-thread time that is not script, style, or layout: painting, compositing, observers, input, and collecting garbage. */
const rest = r => Math.max(0, r.work - r.script - r.style - r.layout);

async function perform(page, steps) { for (const step of steps) step.verb === 'wait' ? await sleep(Number(step.rest)) : await act(page, step); }

/**
 * Waits until the page answers promptly again, so work that outlasts the recording is still counted. Gives up after 8 s.
 * It uses timers because asking for frames makes the browser produce them, and that work would be charged to the page.
 */
const calm = page => page.eval(() => new Promise(done => {
  const end = performance.now() + 8000;
  let last = performance.now(), good = 0;
  setTimeout(function tick() {
    const now = performance.now();
    good = now - last < 50 ? good + 1 : 0;
    last = now;
    good > 5 || now > end ? done() : setTimeout(tick, 16);
  }, 16);
}));

/** Brings a loaded page to the starting state, slowed down and settled. */
async function prepare(page, o) {
  await perform(page, o.before);
  await page.slow();
  await sleep(400);
}

async function play(page, o) {
  await perform(page, o.actions);
  await sleep(o.ms);
  await calm(page);
}

/** Performs the interaction once and reports what it cost. Nothing of ours may run in the page meanwhile. */
async function interact(page, o) {
  await prepare(page, o);
  const start = await page.eval(() => performance.now()), from = await counters(page);
  await play(page, o);
  const to = await counters(page), seen = await page.eval(() => window.__bench), elements = await tally(page);
  const spent = Object.fromEntries(Object.keys(from).map(k => [k, to[k] - from[k]]));
  return { ...spent, elements, block: seen.long.filter(l => l.at >= start - 50).reduce((s, l) => s + Math.max(0, l.ms - 50), 0),
    response: Math.max(0, ...seen.events.filter(e => e.at >= start - 50).map(e => e.ms)) };
}

/**
 * Counts late frames, next to an idle stretch of the same page. Counting needs a frame loop, which forces the browser to
 * do per-frame work it would otherwise skip, so this has page loads of its own and no cost is ever read from them.
 */
async function countFrames(browser, url, o) {
  const page = await open(browser, url, o);
  await prepare(page, o);
  const start = await page.eval(async () => {
    const gaps = window.__bench.gaps = [];
    let last;
    (function tick(t) { if (last) gaps.push({ at: t, ms: t - last }); last = t; requestAnimationFrame(tick); })();
    await new Promise(r => setTimeout(r, 600));
    return performance.now();
  });
  await play(page, o);
  const gaps = await page.eval(() => window.__bench.gaps);
  await page.finish();
  const usual = gaps.filter(g => g.at < start).map(g => g.ms), moving = gaps.filter(g => g.at >= start).map(g => g.ms);
  const refresh = usual.length ? median(usual) : 1000 / 60, late = list => list.filter(g => g > refresh * 1.6).length;
  return { late: late(moving), frames: moving.length, idleLate: late(usual) / Math.max(1, usual.length) * moving.length };
}

async function sample(browser, url, o) {
  const page = await open(browser, url, o);
  let result;
  if (o.actions.length) result = await interact(page, o);
  else {
    const seen = await page.eval(() => window.__bench);
    result = { ...await counters(page), elements: await tally(page), lcp: seen.lcp, cls: seen.cls, block: seen.long.reduce((s, l) => s + Math.max(0, l.ms - 50), 0) };
  }
  await page.finish();
  return result;
}

const short = url => { const u = new URL(url); return (u.pathname.split('/').filter(Boolean).pop() ?? 'the page').slice(-60); };
/** The same file across two builds, whatever content hash the bundler put in its name. */
const stem = name => name.replace(/[-._](?=[\w-]*\d)[\w-]{6,}(?=\.\w+$)/, '').replace(/^[0-9a-f]{8,}(?=\.\w+$)/, 'chunk');

/** How much smaller would the text be without indentation and comment lines? Shipped code has next to none. */
const plain = text => text.replace(/`(?:\\.|[^`\\])*`/g, '``'); // shaders and markup in template strings keep their indentation when minified
const squeeze = text => text.replace(/^[ \t]*\/\/.*$|^[ \t]*\/\*[^]*?\*\/|^[ \t]+|\n(?=\n)/gm, '');

async function profiled(browser, url, o) {
  const page = await open(browser, url, o, 'profile');
  if (o.actions.length) { await prepare(page, o); await page.cdp('Profiler.start'); await play(page, o); }
  const { profile } = await page.cdp('Profiler.stop');
  await page.finish();
  return profile;
}

/**
 * Separate loads that collect names and contents. None of their times are used for a verdict, and coverage gets a load
 * of its own because it switches off the optimising compiler.
 */
async function inspect(browser, url, o) {
  const profile = await profiled(browser, url, o), page = await open(browser, url, { ...o, actions: [] }, 'coverage');
  const coverage = (await page.cdp('Profiler.takePreciseCoverage')).result;
  const seen = await page.eval(() => window.__bench), files = [...page.files.values()].filter(f => f.bytes);
  await page.cdp('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const facts = await page.eval(async () => {
    const images = [];
    for (const img of document.images) {
      const src = img.currentSrc, box = img.getBoundingClientRect();
      if (!/^http/.test(src) || !box.width) continue;
      // naturalWidth is divided by the density when srcset is used, so read the true size from a plain copy.
      const probe = img.srcset || img.closest('picture') ? Object.assign(new Image(), { src }) : img;
      await probe.decode().catch(() => {});
      images.push({ src, real: [probe.naturalWidth, probe.naturalHeight], shown: [Math.round(box.width), Math.round(box.height)], below: box.top + scrollY > innerHeight * 1.5, lazy: img.loading === 'lazy' });
    }
    return { images, blocking: performance.getEntriesByType('resource').filter(r => r.renderBlockingStatus === 'blocking').map(r => r.name), url: location.href, local: /^(localhost|127\.|\[::1\]|.*\.local$|192\.168\.|10\.)/.test(location.hostname) };
  });

  const maps = new Map();
  await Promise.all(files.map(async f => {
    f.name = short(f.url);
    f.weight = f.bytes;
    if (!['js', 'css', 'html'].includes(f.kind) && !/svg|json|text/.test(f.mime ?? '')) return;
    const { body = '', base64Encoded } = await page.cdp('Network.getResponseBody', { requestId: f.id }).catch(() => ({}));
    if (base64Encoded || body.length < 2000) return;
    // A local server that sends plain text says nothing about production, so weigh what gzip would send.
    if (!f.packed) { f.gzip = gzipSync(body).length; if (facts.local) f.weight = f.gzip; }
    if (['js', 'css'].includes(f.kind)) { const code = plain(body), lean = squeeze(code); if (lean.length < code.length * 0.88) f.padding = gzipSync(code).length - gzipSync(lean).length; }
    if (f.kind !== 'js') return;
    const ran = coverage.filter(c => c.url === f.url);
    if (ran.length) {
      const used = new Uint8Array(body.length);
      for (const fn of ran[0].functions) for (const r of fn.ranges) used.fill(r.count ? 1 : 0, r.startOffset, r.endOffset);
      f.unused = 1 - used.reduce((s, x) => s + x, 0) / body.length;
    }
    const map = await loadMap(body, f.url);
    if (map) { maps.set(f.url, map); f.packages = packages(map, body).map(([name, size]) => [name, size / body.length]); }
  }));
  const problems = [...page.problems];
  await page.finish();
  return { files, seen, ...facts, problems, dev: files.some(f => DEV_SERVER.test(f.url)), hot: hottest(profile, maps) };
}

/**
 * Self time per function. Browser work such as a forced layout is charged to the page function that asked for it, and
 * library time also names the page's own function that called in, which is usually the one to change.
 */
function hottest({ nodes, samples = [], timeDeltas = [] }, maps) {
  const byId = new Map(nodes.map(n => [n.id, n])), costs = new Map();
  for (const n of nodes) for (const c of n.children ?? []) byId.get(c).parent = n;
  const describe = n => n.about ??= (() => {
    const f = n.callFrame, map = maps.get(f.url), from = map && origin(map, f.lineNumber, f.columnNumber);
    const name = from?.name || f.functionName || (f.lineNumber <= 0 && f.columnNumber <= 0 ? '(top level)' : '(anonymous)');
    return { name, library: from?.library, at: from?.at ?? `${short(f.url)}:${f.lineNumber + 1}${f.columnNumber > 200 ? `:${f.columnNumber + 1}` : ''}` };
  })();
  const inPage = n => { while (n && !/^(https?|file):/.test(n.callFrame.url)) n = n.parent; return n; };
  samples.forEach((id, i) => {
    const n = inPage(byId.get(id));
    if (!n) return;
    const { name, at, library } = describe(n), key = `${name} ${at}`, ms = Math.max(0, timeDeltas[i + 1] ?? 0) / 1000;
    const cost = costs.get(key) ?? { ms: 0, name, at, callers: {} };
    cost.ms += ms;
    if (library) {
      let up = n;
      while (up && describe(up).library) up = inPage(up.parent);
      if (up) { const who = `${describe(up).name} ${describe(up).at}`; cost.callers[who] = (cost.callers[who] ?? 0) + ms; }
    }
    costs.set(key, cost);
  });
  return [...costs.values()].sort((x, y) => y.ms - x.ms).slice(0, 40)
    .map(({ callers, ...c }) => ({ ...c, caller: Object.entries(callers).sort((x, y) => y[1] - x[1])[0]?.[0] }));
}

const sums = files => {
  const by = { total: 0, js: 0, css: 0, img: 0, font: 0 };
  for (const f of files) { by.total += f.weight; by[f.kind] = (by[f.kind] ?? 0) + f.weight; }
  return by;
};

/** Things to change, each with the kilobytes it would save where that can be estimated. */
function advise(look, doing) {
  const found = [], add = (text, saves = 0) => found.push({ text, saves });
  if (look.dev) { found.push({ text: 'this is a development server, so its sizes and script times mean nothing for users. Build it and point bench at the build folder', saves: 0 }); return found; }
  if (doing) return found;
  const each = (list, one) => { list.sort((x, y) => y.saves - x.saves); list.slice(0, 3).forEach(one); if (list.length > 3) add(`and ${list.length - 3} more like that`); };
  const images = look.images.map(i => {
    const f = look.files.find(x => x.url === i.src), share = Math.min(1, (i.shown[0] * 2 * i.shown[1] * 2) / (i.real[0] * i.real[1]));
    return { ...i, f, saves: f && !/svg/.test(f.mime) ? f.weight * (1 - share) : 0 };
  });
  each(images.filter(i => i.real[0] > i.shown[0] * 3 && i.saves > 30 * KB), i => add(`${i.f.name} is ${i.real.join('x')} but shown at ${i.shown.join('x')}. Resize to twice the shown size: about ${kb(i.saves)} less`, i.saves));
  const early = images.filter(i => i.below && !i.lazy && i.f), weight = early.reduce((s, i) => s + i.f.weight, 0);
  if (weight > 100 * KB) add(`${kb(weight)} of images below the fold load at once (${early.slice(0, 3).map(i => i.f.name).join(', ')}). Add loading="lazy"`);
  each(look.files.filter(f => f.padding && f.weight > 10 * KB).map(f => ({ f, saves: f.padding })), ({ f, saves }) => add(`${f.name} is not minified. Dropping comments and indentation alone saves ${kb(saves)}`, saves));
  if (!look.local) each(look.files.filter(f => f.gzip && f.bytes - f.gzip > 10 * KB).map(f => ({ f, saves: f.bytes - f.gzip })), ({ f, saves }) => add(`${f.name} is sent uncompressed (${kb(f.bytes)}). Turn on gzip or brotli: about ${kb(saves)} less`, saves));
  each(look.files.filter(f => f.unused > 0.5 && f.unused * f.weight > 80 * KB).map(f => ({ f, saves: f.unused * f.weight })), ({ f, saves }) => add(`${Math.round(f.unused * 100)}% of ${f.name} did not run during load, about ${kb(saves)}. Import it when it is needed`));
  const old = look.files.filter(f => f.kind === 'font' && !/woff2/.test(`${f.mime} ${f.url}`) && f.weight > 20 * KB);
  if (old.length) add(`${old.map(f => f.name).join(', ')}: ship as woff2, and subset to the characters used`);
  const host = new URL(look.url).host;
  const blocking = look.blocking.map(u => look.files.find(f => f.url === u)).filter(f => f && (f.weight > (f.kind === 'js' ? 5 : 50) * KB || new URL(f.url).host !== host));
  if (blocking.length) add(`the first paint waits for ${blocking.slice(0, 4).map(f => `${f.name} (${kb(f.weight)})`).join(', ')}. Defer scripts and load only the CSS the first screen needs`);
  if (look.seen.lcpLazy) add(`the largest element, ${look.seen.lcpName}, has loading="lazy", which delays it. Remove that`);
  return found;
}

function parseLimits(text) {
  const limits = { ...LIMITS };
  for (const pair of text?.split(',') ?? []) {
    const [key, value] = pair.split('=').map(s => s.trim());
    if (!(key in limits) || !(Number(value) >= 0) || !value) throw new Fail(`--limit does not understand "${pair.trim()}". Use ${Object.keys(limits).join(', ')}, as in "js=200, lcp=2000".`, 2);
    limits[key] = Number(value);
  }
  return limits;
}

const pad = (s, n) => String(s).padEnd(n);
const hotLines = hot => hot.filter(h => h.ms >= 8).slice(0, 5).map(h => `  ${pad(time(h.ms), 9)} ${h.name}  ${h.at}${h.caller ? `  called by ${h.caller}` : ''}`);

async function weigh(browser, url, o, ms, host) {
  const doing = o.actions.length > 0, began = performance.now();
  const look = await inspect(browser, url, o), runs = [];
  while (runs.length < 3 || (runs.length < 7 && performance.now() - began < ms)) runs.push(await sample(browser, url, o));
  const counted = [];
  while (doing && counted.length < FRAME_RUNS) counted.push(await countFrames(browser, url, o));
  const mid = (key, from = runs) => { const v = from.map(r => r[key]); return { mid: median(v), lo: Math.min(...v), hi: Math.max(...v) }; }, by = sums(look.files), lines = [], problems = [], notes = [];
  // An unfit machine inflates times. Assume by up to double, and only call a larger excess a problem.
  const slack = host.unfit.length ? 2 : 1;
  const row = (label, value, limit, over, extra = '') => lines.push(`${pad(label, 18)}${pad(value, 9)} ${limit ? pad(`of ${limit}`, 11) : pad('', 11)}${over ? 'OVER  ' : '      '}${extra}`.trimEnd());
  const timing = (key, label, show = time, extra) => {
    const m = mid(key), over = !look.dev && m.lo > o.limits[key];
    row(label, show(m.mid), show(o.limits[key]), over, `${m.hi > m.lo ? `(${show(m.lo)} to ${show(m.hi)}) ` : ''}${extra ?? ''}`);
    if (over && (key === 'cls' || m.lo > o.limits[key] * slack)) problems.push(`${label} is over budget: ${show(m.mid)} against ${show(o.limits[key])}`);
    else if (over) notes.push(`${label} is over budget, but this machine is not fit to time a page. Measure again when it is`);
  };
  if (!doing) {
    for (const key of ['total', 'js', 'css', 'img', 'font']) {
      if (!by[key]) continue;
      const over = by[key] > o.limits[key] * KB && !look.dev, n = key === 'total' ? look.files.length : look.files.filter(f => f.kind === key).length;
      row(key, kb(by[key]), kb(o.limits[key] * KB), over, `${n} file${n > 1 ? 's' : ''}`);
      if (over) problems.push(`${key} is over budget by ${kb(by[key] - o.limits[key] * KB)}`);
    }
    if (mid('lcp').mid) timing('lcp', 'largest paint', time, look.seen.lcpName); else notes.push('nothing large enough to count as the largest paint appeared');
    timing('block', 'blocking time');
    timing('cls', 'layout shift', x => x.toFixed(3), look.seen.shifted.slice(0, 3).join(', '));
  } else {
    if (mid('response').mid) timing('response', 'slowest response');
    timing('block', 'blocking time');
    const late = mid('late', counted), idle = mid('idleLate', counted).mid, over = late.lo > o.limits.late && late.lo > idle * 3;
    row('late frames', late.mid.toFixed(0), o.limits.late, over, `of ${mid('frames', counted).mid.toFixed(0)} frames, ${idle.toFixed(0)} expected when idle, from ${FRAME_RUNS} separate runs`);
    if (over) problems.push(`${late.mid.toFixed(0)} frames arrive late during the interaction`);
  }
  const part = key => time(mid(key).mid), other = median(runs.map(rest));
  row('main thread', part('work'), '', false, `script ${part('script')}, style ${part('style')}, layout ${part('layout')}, paint and other ${time(other)}`);
  const layouts = mid('layouts').mid, frames = doing ? mid('frames', counted).mid : 60;
  if (layouts > frames * 1.5 + 10) (mid('layout').mid > 20 ? problems : notes).push(`layout ran ${Math.round(layouts)} times${doing ? ` in ${Math.round(frames)} frames` : ''}: code reads sizes after changing styles, in a loop. Read everything first, then write`);

  if (!doing) {
    lines.push('', 'largest files');
    for (const f of [...look.files].sort((x, y) => y.weight - x.weight).slice(0, 6)) {
      const parts = f.packages?.filter(([, share]) => share > 0.05).slice(0, 4).map(([n, share]) => `${n} ${Math.round(share * 100)}%`).join(', ');
      lines.push(`  ${pad(kb(f.weight), 8)} ${pad(f.kind, 5)} ${f.name}${f.unused > 0.3 ? `  ${Math.round(f.unused * 100)}% unused` : ''}${parts ? `  (${parts})` : ''}`);
    }
  }
  const hot = hotLines(look.hot);
  if (hot.length) lines.push('', `costliest code, waiting included, from one profiled ${doing ? 'interaction' : 'load'}`, ...hot);
  for (const f of advise(look, doing)) (f.saves >= 100 * KB ? problems : notes).push(f.text);
  common(look, url, notes, '');
  lines.push('', ...problems.map(p => `PROBLEM  ${p}.`));
  const unsure = !problems.length && (look.dev ? 'Development builds cannot be weighed' : notes.some(n => /over budget/.test(n)) && 'Over a time budget, on a machine that cannot be trusted for it');
  if (!problems.length) lines.push(unsure ? `NO VERDICT  ${unsure}` : 'WITHIN BUDGET');
  return { head: [`${url}`, `${conditions(o)}, ${runs.length} ${doing ? 'runs' : 'loads'}, medians${look.local && !doing && look.files.some(f => f.gzip) ? '; text sizes are what gzip would send' : ''}`], lines, notes, code: problems.length ? 4 : unsure ? 1 : 0,
    data: { problems, bytes: by, runs, frames: counted, files: look.files.map(({ id, ...f }) => f), hot: look.hot.slice(0, 10) } };
}

const conditions = o => `${o.actions.length ? `"${o.text}"` : 'load'} at ${o.size.join('x')}, ${o.cpu}x CPU slowdown, ${o.net ? `${o.net} Mbps` : 'full-speed network'}`;

function common(look, asked, notes, who) {
  const failed = look.files.filter(f => f.status >= 400);
  if (failed.length) notes.push(`${who}${failed.length} request${failed.length > 1 ? 's' : ''} failed: ${failed.slice(0, 3).map(f => `${f.name} ${f.status}`).join(', ')}`);
  if (look.problems.length) notes.push(`${who}the page throws, so it may be doing less than it should: ${look.problems[0]}`);
  if (new URL(look.url).pathname !== new URL(asked).pathname) notes.push(`${who}ended up at ${look.url}. Is that the page you meant?`);
}

async function compare(browser, [urlA, urlB], o, ms) {
  const doing = o.actions.length > 0, began = performance.now();
  await sample(browser, urlA, o);
  await sample(browser, urlB, o);
  const pair = performance.now() - began;
  // Two metrics are judged, so each gets half the error rate, and that needs 8 pairs.
  if (pair * 8 > ms) throw new Fail(`Opening both takes ${time(pair)}, and a verdict needs at least 8 of each. Rerun with --time ${Math.ceil(pair * 9.5 / 1000)}.`);
  const a = await inspect(browser, urlA, o), b = await inspect(browser, urlB, o);
  const counted = { a: [], b: [] }, counting = performance.now();
  for (let i = 0; doing && i < FRAME_RUNS; i++) for (const which of i % 2 ? ['b', 'a'] : ['a', 'b']) counted[which].push(await countFrames(browser, which === 'a' ? urlA : urlB, o));
  const left = Math.max(pair * 9.5, ms - (performance.now() - counting));
  const rounds = await race(which => sample(browser, which === 'a' ? urlA : urlB, o), { ms: left, metrics: [r => r.work], alpha: 0.025, least: 4 });
  const all = which => rounds.flatMap(r => r[which]), lines = [`${pad('', 18)}${pad('A', 11)}${pad('B', 11)}`], notes = [];
  const row = (label, x, y, show, delta) => lines.push(`${pad(label, 18)}${pad(show(x), 11)}${pad(show(y), 11)}${delta && Math.abs(y - x) > delta ? `${y > x ? '+' : '−'}${show(Math.abs(y - x))}` : ''}`.trimEnd());
  if (!doing) { const x = sums(a.files), y = sums(b.files); for (const key of ['total', 'js', 'css', 'img', 'font']) if (x[key] || y[key]) row(key, x[key], y[key], kb, 100); }
  const mid = (which, key) => median(all(which).map(typeof key === 'function' ? key : r => r[key]));
  // Scrolling has no response to time, and the browser reports none under 16 ms, so a zero here is never a real zero.
  if (!doing) row('largest paint', mid('a', 'lcp'), mid('b', 'lcp'), time);
  else if (mid('a', 'response') || mid('b', 'response')) row('slowest response', mid('a', 'response'), mid('b', 'response'), ms => ms ? time(ms) : 'under 16 ms');
  row('blocking time', mid('a', 'block'), mid('b', 'block'), time);
  if (doing) row('late frames', median(counted.a.map(r => r.late)), median(counted.b.map(r => r.late)), n => n.toFixed(0)); else row('layout shift', mid('a', 'cls'), mid('b', 'cls'), n => n.toFixed(3));
  for (const [key, label] of [['work', 'main thread'], ['script', '  script'], ['style', '  style'], ['layout', '  layout'], [rest, '  paint and other']]) row(label, mid('a', key), mid('b', key), time);
  for (const key of ['layouts', 'elements']) row(key, mid('a', key), mid('b', key), n => n.toFixed(0));

  const changed = [];
  if (!doing) {
    const total = files => { const m = new Map(); for (const f of files) { const k = stem(f.name) || f.name; m.set(k, (m.get(k) ?? 0) + f.weight); } return m; };
    const x = total(a.files), y = total(b.files);
    for (const name of new Set([...x.keys(), ...y.keys()])) { const by = (y.get(name) ?? 0) - (x.get(name) ?? 0); if (Math.abs(by) > KB) changed.push({ name, by, state: !x.has(name) ? ' (new)' : !y.has(name) ? ' (gone)' : '' }); }
    changed.sort((p, q) => Math.abs(q.by) - Math.abs(p.by));
    if (changed.length) lines.push('', 'files that changed size', ...changed.slice(0, 6).map(c => `  ${c.by > 0 ? '+' : '−'}${pad(kb(Math.abs(c.by)), 8)} ${c.name}${c.state}`));
  }
  const cost = hot => { const m = new Map(); for (const h of hot) { const k = `${h.name}  ${stem(h.at.replace(/(:\d+)+$/, ''))}`; m.set(k, { ms: (m.get(k)?.ms ?? 0) + h.ms, at: h.at, name: h.name }); } return m; };
  const x = cost(a.hot), y = cost(b.hot);
  const moved = [...new Set([...x.keys(), ...y.keys()])].map(k => ({ ...(y.get(k) ?? x.get(k)), by: (y.get(k)?.ms ?? 0) - (x.get(k)?.ms ?? 0), was: x.get(k)?.ms ?? 0 }))
    .filter(m => Math.abs(m.by) > Math.max(15, 0.3 * Math.max(m.was, m.ms))).sort((p, q) => Math.abs(q.by) - Math.abs(p.by));
  if (moved.length) lines.push('', 'functions that changed cost, waiting included, from one profiled run of each', ...moved.slice(0, 5).map(m => `  ${m.by > 0 ? '+' : '−'}${pad(time(Math.abs(m.by)), 8)} ${m.name}  ${m.at}`));

  const verdicts = [['main-thread work', 'work'], doing ? ['slowest response', 'response'] : ['largest paint', 'lcp']]
    .filter(([, key]) => [...all('a'), ...all('b')].every(r => r[key] > 0)).map(([label, key]) => ({ label, key, ...judge(rounds, r => r[key], 0.025) }));
  lines.push('');
  for (const v of verdicts) lines.push(verdict(v, v.label), `  noise  the same page against itself: ${signed(v.same.lo)} to ${signed(v.same.hi)}`);
  const script = judge(rounds, r => r.script, 0.025);
  if (verdicts[0]?.word === 'close' && script.word !== 'close') notes.push(`script time alone does differ: B uses ${Math.abs(Math.expm1(script.diff.mid) * 100).toFixed(0)}% ${script.word === 'faster' ? 'less' : 'more'} (${time(median(script.a))} to ${time(median(script.b))})`);
  if (a.dev !== b.dev) notes.push('one of these is a development server and the other is not, so this comparison is unfair');
  else if (a.dev) notes.push('both are development servers. Compare builds before believing this');
  common(a, urlA, notes, 'A: ');
  common(b, urlB, notes, 'B: ');
  return { head: [`A  ${urlA}`, `B  ${urlB}`, `${conditions(o)}, ${rounds.length * 2} ${doing ? 'runs' : 'loads'} of each, shuffled, medians`], lines, notes, code: exitCode(verdicts), compared: true,
    data: { verdicts: verdicts.map(v => ({ metric: v.key, verdict: v.word, change: Math.expm1(v.diff.mid), interval: [Math.expm1(v.diff.lo), Math.expm1(v.diff.hi)], noise: Math.expm1(v.noise) })), changed, functions: moved.slice(0, 10), rounds, frames: counted } };
}

export async function benchPage(targets, args, ms, host) {
  if (!targets.length || targets.length > 2) throw new Fail('page takes one or two addresses, files, or build folders.', 2);
  const size = (args.size ?? '1280x800').split('x').map(Number), cpu = Number(args.cpu ?? 4), net = args.net === 'off' ? 0 : Number(args.net ?? 10);
  if (size.length !== 2 || size.some(n => !(n > 0))) throw new Fail('--size looks like 1280x800.', 2);
  if (!(cpu >= 1)) throw new Fail('--cpu is 1 or more.', 2);
  if (!(net >= 0)) throw new Fail('--net is a number of Mbps, or off.', 2);
  const o = { size, cpu, net, theme: args.theme, text: args.do, actions: parseActions(args.do), before: parseActions(args.before), ms: Number(args.ms ?? 1000), limits: parseLimits(args.limit) };
  if (args.do !== undefined && !o.actions.length) throw new Fail('--do is empty.', 2);
  if (o.before.length && !o.actions.length) throw new Fail('--before only makes sense together with --do.', 2);
  if (!(o.ms >= 0)) throw new Fail('--ms is a number of milliseconds.', 2);
  const servers = [];
  let browser;
  try {
    const urls = [];
    for (const t of targets) {
      if (/^\w+:\/\//.test(t) || !existsSync(t)) { urls.push(toUrl(t)); continue; }
      const server = await serve(t);
      if (!server) throw new Fail(`${t} has no index.html. ${existsSync(`${t}/package.json`) && statSync(t).isDirectory() ? 'Point at its build output, not its source.' : 'Name an .html file instead.'}`, 2);
      servers.push(server);
      urls.push(server.url);
    }
    browser = await launch();
    const result = urls.length === 1 ? await weigh(browser, urls[0], o, ms, host) : await compare(browser, urls, o, ms);
    // Show the path that was asked for, not the temporary port.
    const named = result.head.map(line => urls.reduce((s, u, i) => s.replace(u, targets[i]), line));
    return { ...result, lines: [...named, '', ...result.lines] };
  } finally {
    // Let the browser shut its helpers down first, or they write to the profile folder while it is being deleted.
    if (browser) { await Promise.race([browser.send('Browser.close').then(() => sleep(400)), sleep(3000)]).catch(() => {}); browser.close(); }
    for (const s of servers) s.close();
  }
}
