#!/usr/bin/env node
// Strobe: photographs an interaction at exact times, measures how each element moved, and names what looks wrong.

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Fail, act, centre, dataUrl, escapeHtml, launch, main, parseActions, renderHtml, toUrl } from './chrome.mjs';

const HELP = `strobe: see and measure how a page moves.

  node strobe.mjs <url|file> --all                      Try every kind of control, list only the faults
  node strobe.mjs <url|file> --do "<actions>" [options]  Record one interaction and draw it

--all clicks, double-clicks, hovers, and scrolls, one level into whatever opens. It only runs on local pages. Once it
starts clicking, requests that could change data are blocked, dialogs are answered no, and anything that sounds like
delete, pay, send, or sign out is left alone. A background GET that changes data still gets through. --scope SEL limits it.

Actions, separated by semicolons and run on a frozen clock:
  click SEL · hover SEL · leave · focus SEL · press KEY · type TEXT · scroll PX · down SEL · up · wait MS
  Example: --do "click #open; wait 120; press Escape" tests an interruption.

Options
  --before "<actions>"   Run first, in real time, to reach the starting state
  --watch "SEL, SEL"     Elements to measure (default: the ones that move most)
  --ms N                 Time to record after the last action (default 900)
  --size WxH             Viewport (default 1280x800)
  --theme light|dark
  --edges SEL            Rest the pointer just inside each edge of SEL and count hover flicker
  --real                 Also play it in real time and report frame pacing (--cpu N slows the CPU, default 4)
  --out FILE             Contact sheet (default: a file in the temp folder)
  --json                 Print measurements as JSON

Exit 0 clean, 1 failed to run, 2 bad command, 3 missing browser or Node, 4 problems found.`;

const FRAME = 1000 / 60;
const round = (n, d = 0) => Number(n.toFixed(d));

/** Runs in the page: geometry, opacity and hover state of every candidate element. */
function sample(selectors) {
  const describe = el => {
    if (el.id) return `#${el.id}`;
    const cls = [...el.classList].filter(c => !/[:[\]/]|^\d/.test(c)).slice(0, 2).map(c => `.${c}`).join('');
    const peers = [...document.querySelectorAll(el.localName + cls)];
    return el.localName + cls + (peers.length > 1 ? ` #${peers.indexOf(el) + 1}` : '');
  };
  window.__seen ??= new Map();
  const list = selectors ? selectors.flatMap(s => [...document.querySelectorAll(s)]) : [...document.body.querySelectorAll('*')].slice(0, 3000);
  const out = {}, faded = new Map();
  // Opacity as the eye gets it: a child of a faded dialog has gone too.
  const seen = el => {
    if (!el || el === document.documentElement) return 1;
    if (!faded.has(el)) faded.set(el, Number(getComputedStyle(el).opacity) * seen(el.parentElement));
    return faded.get(el);
  };
  for (const el of list) {
    if (/^(script|style|link|meta|br|source|defs|path|g)$/.test(el.localName)) continue;
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    if (!r.width && !r.height) continue;
    if (!window.__seen.has(el)) window.__seen.set(el, { id: window.__seen.size, name: describe(el) });
    const { id, name } = window.__seen.get(el);
    const m = s.transform === 'none' ? null : new DOMMatrixReadOnly(s.transform);
    const parent = window.__seen.get(el.parentElement)?.id;
    out[id] = { name, parent, v: [r.x + r.width / 2, r.y + r.height / 2, r.width, r.height, s.visibility === 'hidden' ? 0 : seen(el), m ? Math.atan2(m.b, m.a) * 180 / Math.PI : 0], hover: el.matches(':hover') };
  }
  return { els: out, scroll: [scrollX, scrollY] };
}

/** Runs in the page: properties being animated right now that force layout. */
function layoutProps() {
  const costly = /^(width|height|top|left|right|bottom|margin|padding|inset|font|border.*Width|gap|flex|grid|maxHeight|minHeight|maxWidth|minWidth|lineHeight|letterSpacing)/;
  const out = [];
  for (const a of document.getAnimations()) {
    const el = a.effect?.target, frames = a.effect?.getKeyframes?.() ?? [];
    for (const p of new Set(frames.flatMap(f => Object.keys(f)))) if (costly.test(p) && new Set(frames.map(f => f[p])).size > 1) out.push(`${window.__seen?.get(el)?.name ?? el?.localName}: ${p}`);
  }
  return out;
}

const bezier = (x1, y1, x2, y2) => x => {
  let lo = 0, hi = 1, t = x;
  const at = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  for (let i = 0; i < 24; i++) { t = (lo + hi) / 2; if (at(x1, x2, t) < x) lo = t; else hi = t; }
  return at(y1, y2, t);
};
const CURVES = {
  linear: x => x, ease: bezier(.25, .1, .25, 1), 'ease-in': bezier(.42, 0, 1, 1), 'ease-out': bezier(0, 0, .58, 1), 'ease-in-out': bezier(.42, 0, .58, 1),
  'strong ease-out': bezier(.16, 1, .3, 1), 'strong ease-in-out': bezier(.77, 0, .175, 1),
};

/** Turns one property's samples into motion facts. `unit` is the smallest change a person could notice. */
export function analyse(values, unit, events = [0]) {
  const from = values[0], to = values.at(-1), n = values.length;
  const steps = values.slice(1).map((v, i) => v - values[i]);
  const peak = Math.max(...steps.map(Math.abs));
  const range = Math.max(...values) - Math.min(...values);
  if (range < unit) return null;
  const first = steps.findIndex(d => Math.abs(d) > unit * 0.02);
  let last = n - 1;
  while (last > first && Math.abs(values[last] - to) < Math.max(unit * 0.25, range * 0.004)) last--;
  const span = Math.max(1, last + 1 - first);

  // A teleport is a step far larger than the usual step on both sides of it. Medians keep one bad frame from hiding
  // the next, and taking the livelier side keeps a fast start, whose left side is stillness, from being flagged.
  const middle = list => list.length ? list.map(Math.abs).sort((a, b) => a - b)[Math.floor(list.length / 2)] : 0;
  const jumps = [];
  steps.forEach((d, i) => {
    const usual = Math.max(middle(steps.slice(Math.max(0, i - 4), i)), middle(steps.slice(i + 1, i + 5)), unit * 0.5);
    // An input that lands mid-flight is where restarts happen, so there a step twice its neighbours is enough.
    const cut = i > 1 && events.slice(1).some(e => e.frame === i) && Math.abs(steps[i - 1]) > unit && Math.abs(d) > unit * 6
      && Math.abs(d) > 2 * Math.max(Math.abs(steps[i - 1]), Math.abs(steps[i + 1] ?? 0));
    if (!cut && Math.abs(d) <= Math.max(unit * 6, usual * 3.5)) return;
    const before = jumps.at(-1);
    if (before && i + 1 - (before.frame + before.by.length - 1) === 1) before.by.push(d); else jumps.push({ frame: i + 1, by: [d] });
  });
  let turns = 0, sign = 0;
  for (const d of steps) { if (Math.abs(d) < unit * 0.15) continue; if (sign && Math.sign(d) !== sign) turns++; sign = Math.sign(d); }

  const total = to - from, settled = Math.abs(values.at(-1) - values.at(-4)) < unit * 0.3;
  const facts = { from: round(from, 2), to: round(to, 2), start: first * FRAME, ms: round(span * FRAME), peak: round(peak / FRAME * 1000), jumps, turns, settled };
  if (Math.abs(total) > unit) {
    const beyond = total > 0 ? Math.max(...values) - to : to - Math.min(...values);
    facts.overshoot = round(100 * Math.max(0, beyond) / Math.abs(total));
    const progress = values.slice(first, first + span + 1).map(v => (v - from) / total);
    if (progress.length > 5 && events.length === 1 && !jumps.length) {
      const fits = Object.entries(CURVES).map(([name, f]) => [name, Math.sqrt(progress.reduce((s, p, i) => s + (p - f(i / (progress.length - 1))) ** 2, 0) / progress.length)]);
      const [name, error] = fits.sort((a, b) => a[1] - b[1])[0];
      facts.curve = facts.overshoot > 2 ? 'spring or overshoot' : error < 0.06 ? name : 'custom';
    }
  }
  return facts;
}

const CHANNELS = [['x', 1], ['y', 1], ['width', 1], ['height', 1], ['opacity', 0.04], ['rotate', 1]];

async function record(browser, target, { guard, size: [width, height], theme, before = [], actions, ms, watch, reducedMotion = false, shots = true, settle = 300 }) {
  const page = await browser.page({ width, height, theme, reducedMotion, clock: true });
  await page.goto(target, { settle });
  for (const step of before) step.verb === 'wait' ? await new Promise(r => setTimeout(r, Number(step.rest))) : await act(page, step);
  if (before.length) await new Promise(r => setTimeout(r, 400));
  if (guard) await page.guard();
  // Scroll targets into view before the clock stops so the scroll itself is not recorded.
  const aimed = actions.find(a => ['click', 'hover', 'down'].includes(a.verb));
  if (aimed) await centre(page, aimed.rest);
  await page.eval(() => window.__clock.freeze());

  const frames = [], events = [], layout = new Set();
  const snap = async () => {
    frames.push({ at: frames.length * FRAME, png: shots ? await page.shot({ format: 'jpeg', quality: 82 }) : null, ...await page.eval(sample, watch) });
    for (const p of await page.eval(layoutProps)) layout.add(p);
  };
  const run = async duration => { for (let t = 0; t < duration - 1; t += FRAME) { await page.eval(f => window.__clock.step(f), FRAME); await snap(); } };
  await snap();
  for (const step of actions) {
    if (step.verb === 'wait') { await run(Number(step.rest)); continue; }
    await act(page, step);
    await page.eval(() => window.__clock.sync());
    events.push({ frame: frames.length - 1, label: `${step.verb} ${step.rest}`.trim() });
  }
  await run(ms);
  const problems = page.problems;
  for (const b of page.blocked) guard.add(b);
  await page.close();
  return { frames, events, layout: [...layout], problems, view: [width, height] };
}

function measure({ frames, events }, limit) {
  const ids = new Set(frames.flatMap(f => Object.keys(f.els)));
  const tracks = [];
  for (const id of ids) {
    const present = frames.map(f => f.els[id]);
    const known = present.find(Boolean);
    // An element that mounts or unmounts mid-recording holds its nearest known position and fades from zero.
    let hold = known.v;
    const seen = present.map(e => { if (e) hold = e.v; return e ? e.v : [...hold.slice(0, 4), 0, hold[5]]; });
    // Scrolling moves everything on screen. Follow each element in whichever frame of reference, screen or page, it moves less.
    const onPage = seen.map((v, i) => [v[0] + frames[i].scroll[0], v[1] + frames[i].scroll[1], ...v.slice(2)]);
    const path = rows => rows.slice(1).reduce((sum, r, i) => sum + Math.hypot(r[0] - rows[i][0], r[1] - rows[i][1]), 0);
    const rows = path(onPage) < path(seen) ? onPage : seen;
    const channels = {};
    CHANNELS.forEach(([name, unit], c) => { const facts = analyse(rows.map(r => r[c]), unit, events); if (facts) channels[name] = facts; });
    if (!Object.keys(channels).length) continue;
    const area = Math.max(...rows.map(r => r[2] * r[3]));
    const travel = Math.max(...rows.map(r => Math.hypot(r[0] - rows[0][0], r[1] - rows[0][1])));
    tracks.push({ id, name: known.name, parent: known.parent, rows, seen, arrives: present.findIndex(Boolean), channels, weight: (travel + 200 * (channels.opacity ? 1 : 0)) * Math.sqrt(area) });
  }
  // A child carried along by its parent repeats the parent's motion, so report only the outermost mover.
  const same = (a, b) => a && b && ['x', 'y'].every(k => (a.channels[k]?.to ?? 0) - (a.channels[k]?.from ?? 0) === (b.channels[k]?.to ?? 0) - (b.channels[k]?.from ?? 0) && a.channels[k]?.ms === b.channels[k]?.ms) && !a.channels.opacity === !b.channels.opacity;
  const byId = new Map(tracks.map(t => [Number(t.id), t]));
  return tracks.filter(t => t.weight > 0 && !same(t, byId.get(t.parent))).sort((a, b) => b.weight - a.weight).slice(0, limit);
}

function judge(tracks, take) {
  // The same fault usually shows on several elements and channels at once, so report the fault and list the elements.
  const faults = new Map();
  const add = (level, key, say, name = '') => { if (!faults.has(key)) faults.set(key, { level, say, names: new Set() }); faults.get(key).names.add(name); };
  for (const t of tracks) {
    const moves = Object.entries(t.channels), shaking = moves.filter(([, f]) => f.turns >= 4);
    if (shaking.length) add('problem', `shake ${shaking[0][1].turns}`, who => `${who} shake${who.includes(',') ? '' : 's'}: ${shaking.map(([k]) => k).join(' and ')} changed direction ${shaking[0][1].turns} times`, t.name);
    const jumped = new Map();
    if (!shaking.length) for (const [name, f] of moves) for (const j of f.jumps) jumped.set(j.frame, [...(jumped.get(j.frame) ?? []), { name, ...j }]);
    // How much of the element was on screen just before and after. Nobody sees a jump behind the edge of the window.
    const shown = frame => Math.max(...[t.seen[frame - 1], t.seen[frame]].map(([x, y, w, h]) =>
      Math.max(0, Math.min(take.view[0], x + w / 2) - Math.max(0, x - w / 2)) * Math.max(0, Math.min(take.view[1], y + h / 2) - Math.max(0, y - h / 2)) / (w * h || 1)));
    for (const [frame, parts] of jumped) {
      if (shown(frame) < 0.1 && parts.every(p => p.name === 'opacity')) continue;
      const at = round(frame * FRAME), size = parts.map(p => `${p.name} ${p.by.map(v => (v > 0 ? '+' : '') + round(v, p.name === 'opacity' ? 2 : 0)).join(' then ')}`).join(', ');
      if (t.arrives > 0 && frame === t.arrives) { add('note', `arrive ${frame}`, who => `${who} appear${who.includes(',') ? '' : 's'} at ${at} ms with no transition`, t.name); continue; }
      const alone = moves.every(([, f]) => f.ms <= 20), event = take.events.find(e => frame - e.frame === 1);
      if (alone) add(t.weight > 2e4 ? 'problem' : 'note', `cut ${frame}`, who => `${who} jumps to a new place or size at ${at} ms with no transition (${size})`, t.name);
      else add('problem', `jump ${frame}`, who => `${who} teleport${who.includes(',') ? '' : 's'} at ${at} ms: ${size} in one frame${event ? `, right after "${event.label}"` : ''}`, t.name);
    }
    if (moves.some(([, f]) => !f.settled)) add('note', 'unsettled', who => `still moving when recording ends, so raise --ms, or it loops: ${who}`, t.name);
    const slow = Math.max(...moves.filter(([, f]) => f.settled).map(([, f]) => f.ms));
    if (slow > 500 && take.events.length === 1) add('note', 'slow', who => `long for something done often (${slow} ms): ${who}`, t.name);
  }
  const first = Math.min(...tracks.flatMap(t => Object.values(t.channels).map(f => f.start)));
  if (Number.isFinite(first) && first > 100) add('problem', 'late', () => `nothing visible happens for ${round(first)} ms after the first action`);
  if (take.layout.length) add('note', 'layout', () => `animates layout, which costs more than transform: ${take.layout.slice(0, 4).join(', ')}`);
  for (const p of take.problems) add('problem', p, () => `page error: ${p}`);
  const list = names => { const all = [...names]; return all.length > 3 ? `${all.slice(0, 3).join(', ')} and ${all.length - 3} more` : all.join(', '); };
  return [...faults.values()].map(({ level, say, names }) => ({ level, text: say(list(names)) })).sort((a, b) => (a.level === 'note') - (b.level === 'note'));
}

async function hoverEdges(browser, target, options, selector) {
  const page = await browser.page({ width: options.size[0], height: options.size[1], theme: options.theme, clock: true });
  await page.goto(target);
  if (options.guard) await page.guard();
  const box = await centre(page, selector);
  await page.eval(() => window.__clock.freeze());
  const results = [];
  for (const [edge, x, y] of [['top', box.cx, box.y + 2], ['bottom', box.cx, box.y + box.h - 2], ['left', box.x + 2, box.cy], ['right', box.x + box.w - 2, box.cy]]) {
    await page.mouse('mouseMoved', 1, 1);
    for (let i = 0; i < 60; i++) await page.eval(f => window.__clock.step(f), FRAME);
    let flips = 0, was = false;
    for (let i = 0; i < 72; i++) {
      // A hand is never perfectly still, and browsers re-test hover on movement.
      await page.mouse('mouseMoved', x + (i % 2 ? 0.4 : 0), y);
      await page.eval(async f => { await window.__clock.sync(); await window.__clock.step(f); }, FRAME);
      const is = await page.eval(s => document.querySelector(s).matches(':hover'), selector);
      if (is !== was) flips++;
      was = is;
    }
    results.push({ edge, flips: Math.max(0, flips - 1) });
  }
  await page.close();
  return results;
}

async function pacing(browser, target, options, cpu) {
  const page = await browser.page({ width: options.size[0], height: options.size[1], theme: options.theme });
  await page.goto(target, { settle: 800 });
  await page.cdp('Emulation.setCPUThrottlingRate', { rate: cpu });
  await page.eval(() => {
    window.__gaps = []; window.__long = [];
    new PerformanceObserver(l => window.__long.push(...l.getEntries().map(e => Math.round(e.duration)))).observe({ type: 'longtask' });
    let last; (function tick(t) { if (last) window.__gaps.push(t - last); last = t; requestAnimationFrame(tick); })();
  });
  await new Promise(r => setTimeout(r, 300));
  await page.eval(() => { window.__gaps.length = 0; });
  for (const step of options.actions) step.verb === 'wait' ? await new Promise(r => setTimeout(r, Number(step.rest))) : await act(page, step);
  await new Promise(r => setTimeout(r, options.ms));
  const { gaps, long } = await page.eval(() => ({ gaps: window.__gaps, long: window.__long }));
  await page.close();
  const sorted = [...gaps].sort((a, b) => a - b);
  const refresh = sorted[Math.floor(sorted.length * 0.25)];
  return { cpu, frames: gaps.length, late: gaps.filter(g => g > refresh * 1.6).length, worst: round(sorted.at(-1)), long };
}

/** Runs in the page: one selector for each kind of thing a person can click, skipping what is risky or leaves the page. */
function controls(scope, known) {
  const risky = /\b(delete|remove|erase|destroy|clear|wipe|discard|revoke|archive|trash|bin|uninstall|disconnect|deactivate|disable|cancel|terminate|kill|stop|restart|reset|revert|pay|buy|purchase|order(?! by)|checkout|subscribe|unsubscribe|donate|transfer|withdraw|sign ?out|log ?out|send|post|submit|publish|deploy|release|invite|approve|merge)\b/i;
  const words = el => [el.textContent.trim().length < 60 || el.matches('button, [role=button]') ? el.textContent : '', el.getAttribute('aria-label'), el.title, el.id, el.getAttribute('class'), el.getAttribute('name'), el.querySelector('title')?.textContent].filter(Boolean).join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_\s]+/g, ' ');
  const path = el => {
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parent = el.parentElement;
    if (!parent || el === document.body) return el.localName;
    return `${path(parent)} > ${el.localName}:nth-child(${[...parent.children].indexOf(el) + 1})`;
  };
  const kind = el => `${el.localName}.${[...el.classList].filter(c => !/^(on|open|active|selected|is-.*)$/.test(c)).join('.')}<${el.parentElement?.id || el.parentElement?.className || el.parentElement?.localName}`;
  const root = document.querySelector(scope ?? 'body'), kinds = new Map(), skipped = [];
  if (!root) return null;
  for (const el of root.querySelectorAll('*')) {
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    const usable = el.matches('button, summary, [role=button], [role=tab], [role=switch], input[type=checkbox], input[type=radio], a[href^="#"], [onclick]') || (s.cursor === 'pointer' && getComputedStyle(el.parentElement).cursor !== 'pointer');
    if (!usable || !r.width || !r.height || el.disabled || s.visibility === 'hidden') continue;
    const top = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.x + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.y + r.height / 2)));
    if (r.y >= 0 && r.bottom <= innerHeight && top && !el.contains(top) && !top.contains(el)) continue;
    if (el.localName === 'a' && !el.getAttribute('href')?.startsWith('#')) continue;
    const label = (el.getAttribute('aria-label') ?? el.textContent).trim().replace(/\s+/g, ' ').slice(0, 30);
    if (risky.test(words(el))) { skipped.push(label || el.title || el.id || el.localName); continue; }
    const where = path(el);
    if (known?.includes(where)) continue;
    // Unlabelled siblings of one kind behave alike; separately labelled ids do not.
    const key = el.id || (el.dataset.tab !== undefined || el.matches('[role=tab], nav *') ? where : kind(el));
    if (!kinds.has(key)) kinds.set(key, { where, label });
  }
  // Whatever the stylesheets give a :hover rule can flicker, clickable or not.
  const hovers = new Map(), read = rules => { for (const r of rules) {
    if (r.cssRules?.length) read(r.cssRules);
    for (const part of (r.selectorText ?? '').split(',')) {
      const at = part.indexOf(':hover');
      if (at < 0 || !/transform|translate|scale|margin|top|left|width|height|padding/.test(r.cssText)) continue;
      try { const el = [...root.querySelectorAll(part.slice(0, at).trim() || '*')].find(e => e.getBoundingClientRect().width); if (el) hovers.set(part.slice(0, at), path(el)); } catch { /* a selector this page cannot parse */ }
    }
  } };
  for (const sheet of document.styleSheets) try { read(sheet.cssRules); } catch { /* another origin */ }
  // Chrome hides the rules of a page opened from disk, so anything set up to glide is a candidate as well.
  for (const el of root.querySelectorAll('*')) {
    const c = getComputedStyle(el), r = el.getBoundingClientRect();
    if (/transform|translate|scale|all/.test(c.transitionProperty) && parseFloat(c.transitionDuration) > 0 && r.width && r.y < innerHeight && r.x < innerWidth && ![...hovers.keys()].includes(kind(el))) hovers.set(kind(el), path(el));
  }
  return { list: [...kinds.values()], skipped, hovers: [...new Set(hovers.values())] };
}

/** Tries everything on the page and returns the faults, each with the command that shows it. */
async function crawl(browser, target, options, scope) {
  const host = /^(file:|data:)|^https?:\/\/(localhost|127\.|\[::1\]|[\w-]+\.(local|test)\b)/;
  if (!host.test(toUrl(target))) throw new Fail('--all clicks things, so it only runs on local pages. Use --do for a live site.', 2);
  options = { ...options, guard: new Set() };
  const look = async (actions, known) => {
    const page = await browser.page({ width: options.size[0], height: options.size[1], theme: options.theme });
    await page.goto(target, { settle: 250 });
    for (const a of options.before) await act(page, a);
    await page.guard();
    for (const a of actions) await act(page, a);
    await new Promise(r => setTimeout(r, actions.length ? 700 : 100));
    const found = await page.eval(controls, scope, known);
    await page.close();
    if (!found) throw new Fail(`Nothing matches "${scope}".`, 2);
    return found;
  };
  const LIMIT = 24, first = await look([]), tried = first.list.slice(0, LIMIT), jobs = [];
  for (const { where } of tried) jobs.push(`click ${where}`, `click ${where}; wait 60; click ${where}`, `click ${where}; wait 60; press Escape`);
  for (const where of new Set([...first.hovers.slice(0, 12), ...tried.map(c => c.where)])) jobs.push(`hover ${where}`);
  for (const by of [30, 60, 400]) jobs.push(`scroll ${by}`);
  const suspects = new Map(), known = first.list.map(c => c.where), nested = [];
  const attempt = async job => {
    const actions = parseActions(job), quiet = { ...options, actions, ms: 1000, shots: false, settle: 150 };
    let take;
    try { take = await record(browser, target, quiet); } catch (error) { if (error.code === 2) return []; throw error; }
    const tracks = measure(take, 40), found = judge(tracks, take).filter(f => f.level === 'problem' && !(actions.length > 1 && f.text.startsWith('nothing visible')));
    if (actions.length === 1 && actions[0].verb === 'hover' && tracks.some(t => ['x', 'y'].some(k => Math.abs((t.channels[k]?.to ?? 0) - (t.channels[k]?.from ?? 0)) > 2))) {
      const edges = (await hoverEdges(browser, target, options, actions[0].rest)).filter(e => e.flips > 1);
      if (edges.length) found.push({ text: `${actions[0].rest} flickers at its ${edges.map(e => e.edge).join(', ')} edge: it moves out from under the pointer (${edges[0].flips} flips in 1.2 s)`, how: `--edges "${actions[0].rest}"` });
    }
    // Reduced motion: report whatever still travels far, once per control.
    if (actions.length === 1 && tracks.some(t => travel(t) > 24)) {
      const calm = measure(await record(browser, target, { ...quiet, reducedMotion: true }), 40).filter(glides);
      if (calm.length) found.push({ text: `ignores reduced motion: ${calm.slice(0, 2).map(t => t.name).join(', ')}`, group: 'reduced' });
    }
    return found.map(f => ({
      text: f.text, how: f.how ?? `--do "${job}"`, job,
      // The same fault seen through different controls is one fault.
      key: f.group ?? f.text.replace(/ at \d+ ms/, '').replace(/[-+]?\d+(\.\d+)?/g, '#').replace(/, right after.*/, ''),
    }));
  };
  const drain = async list => { const queue = [...list]; await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) for (const f of await attempt(queue.shift())) suspects.set(f.key, { ...f, times: (suspects.get(f.key)?.times ?? 0) + 1, ...(suspects.has(f.key) ? { text: suspects.get(f.key).text, how: suspects.get(f.key).how, job: suspects.get(f.key).job } : {}) }); })); };
  await drain(jobs);
  for (const { where } of tried) {
    const opened = (await look([{ verb: 'click', rest: where }], known)).list.slice(0, 3);
    for (const c of opened) { if (known.includes(c.where)) continue; known.push(c.where); nested.push(`click ${where}; wait 500; click ${c.where}`); }
  }
  await drain(nested.slice(0, 12));
  // Several recordings at once can starve each other, so a fault counts only if it comes back when recorded alone.
  const faults = [];
  for (const f of suspects.values()) if ((await attempt(f.job)).some(again => again.key === f.key)) faults.push({ text: f.text, how: f.how, times: f.times });
  return { faults, tried: tried.length, runs: jobs.length + Math.min(12, nested.length), left: first.list.length - tried.length + Math.max(0, nested.length - 12), skipped: first.skipped, blocked: [...options.guard] };
}

const travel = t => Math.max(...t.rows.map(r => Math.hypot(r[0] - t.rows[0][0], r[1] - t.rows[0][1])));
// Opening and closing instantly also takes time from end to end, so count the frames that move and not the milliseconds.
const glides = t => travel(t) > 24 && t.rows.filter((r, i) => i && Math.hypot(r[0] - t.rows[i - 1][0], r[1] - t.rows[i - 1][1]) > 0.5).length > 3;

const INK = ['#e4472b', '#1f6feb', '#0f9d6b', '#b7791f'];

function sheetHtml(take, tracks, found, title, [vw, vh]) {
  const { frames, events } = take;
  // Crop to where things moved, so small motion is still legible.
  const boxes = tracks.flatMap(t => t.seen.map(r => [r[0] - r[2] / 2, r[1] - r[3] / 2, r[0] + r[2] / 2, r[1] + r[3] / 2]));
  const pad = 28, clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  let x0 = clamp(Math.min(...boxes.map(b => b[0])) - pad, 0, vw), y0 = clamp(Math.min(...boxes.map(b => b[1])) - pad, 0, vh);
  let x1 = clamp(Math.max(...boxes.map(b => b[2])) + pad, 0, vw), y1 = clamp(Math.max(...boxes.map(b => b[3])) + pad, 0, vh);
  if (!(x1 - x0 > 40 && y1 - y0 > 40)) [x0, y0, x1, y1] = [0, 0, vw, vh];
  const w = x1 - x0, h = y1 - y0;
  // Spread the film over the part where something is changing.
  const live = tracks.flatMap(t => Object.values(t.channels).map(f => (f.start + f.ms) / FRAME));
  const end = Math.min(frames.length - 1, Math.ceil(Math.max(6, ...live)) + 1);
  const cols = w > h * 1.6 ? 3 : w > h ? 4 : 6, count = cols * 2;
  const picks = [...new Set(Array.from({ length: count }, (_, i) => Math.round(i * end / (count - 1))))];
  const cell = Math.floor((1140 - (cols - 1) * 8) / cols), scale = cell / w;
  const film = picks.map(i => `<figure><div style="width:${cell}px;height:${h * scale}px"><img src="${dataUrl(frames[i].png, 'image/jpeg')}" style="width:${vw * scale}px;transform:translate(${-x0 * scale}px,${-y0 * scale}px)"></div><figcaption>${round(i * FRAME)} ms</figcaption></figure>`).join('');

  const W = 1140, H = 190, X = i => 44 + (W - 56) * i / end;
  const lines = tracks.slice(0, 4).map((t, k) => {
    const [name, f] = Object.entries(t.channels).sort((a, b) => (b[1].jumps.length - a[1].jumps.length) || (b[1].peak * (b[0] === 'opacity' ? 100 : 1) - a[1].peak * (a[0] === 'opacity' ? 100 : 1)))[0];
    const c = CHANNELS.findIndex(([n]) => n === name), v = t.rows.map(r => r[c]).slice(0, end + 1);
    const lo = Math.min(...v), hi = Math.max(...v), Y = y => 12 + (H - 36) * (1 - (f.to >= f.from ? y - lo : hi - y) / (hi - lo));
    const dots = v.map((y, i) => `<circle cx="${X(i)}" cy="${Y(y)}" r="2.4"/>`).join('');
    const marks = f.jumps.filter(j => j.frame <= end).map(j => `<circle cx="${X(j.frame)}" cy="${Y(v[j.frame])}" r="9" fill="none" stroke-width="2.5"/>`).join('');
    return { key: `<span style="color:${INK[k]}">● ${escapeHtml(t.name)} ${name}</span>`, svg: `<g fill="${INK[k]}" stroke="${INK[k]}"><polyline fill="none" stroke-width="1.4" points="${v.map((y, i) => `${X(i)},${Y(y)}`).join(' ')}"/>${dots}${marks}</g>` };
  });
  const ticks = Array.from({ length: 7 }, (_, i) => Math.round(i * end / 6)).map(i => `<line x1="${X(i)}" x2="${X(i)}" y1="8" y2="${H - 20}" stroke="#ddd"/><text x="${X(i)}" y="${H - 4}" text-anchor="middle">${round(i * FRAME)}</text>`).join('');
  const acts = events.filter(e => e.frame <= end).map(e => `<line x1="${X(e.frame)}" x2="${X(e.frame)}" y1="8" y2="${H - 20}" stroke="#111" stroke-dasharray="4 3"/>`).join('');
  return `<!doctype html><meta charset=utf8><style>*{box-sizing:border-box}html{background:#fff}body{margin:0;padding:22px 30px;font:13px/1.45 ui-sans-serif,system-ui,sans-serif;color:#111;width:1200px}
  h1{font-size:15px;margin:0 0 12px;font-weight:600}.film{display:grid;grid-template-columns:repeat(${cols},${cell}px);gap:8px}figure{margin:0}figure div{overflow:hidden;border:1px solid #ddd;border-radius:4px}img{display:block;transform-origin:0 0}
  figcaption{color:#666;font-size:12px;font-variant-numeric:tabular-nums}.key{display:flex;gap:20px;margin:14px 0 2px;font-weight:600}text{font-size:11px;fill:#666}ul{margin:10px 0 0;padding:0;list-style:none}.problem{color:#b42318;font-weight:600}.note{color:#555}</style>
  <h1>${escapeHtml(title)}</h1><div class=film>${film}</div><div class=key>${lines.map(l => l.key).join('')}<span style="color:#666;font-weight:400">one dot per 60 Hz frame, dashed = input</span></div>
  <svg width=${W} height=${H}>${ticks}${acts}${lines.map(l => l.svg).join('')}</svg>
  <ul>${found.slice(0, 8).map(f => `<li class=${f.level}>${f.level === 'problem' ? '✕' : '·'} ${escapeHtml(f.text)}</li>`).join('') || '<li>Nothing measured looks wrong.</li>'}</ul>`;
}

if (import.meta.main ?? process.argv[1]?.endsWith('strobe.mjs')) await main(HELP, ['real', 'json', 'all'], async args => {
  const [target] = args._;
  if (!target) throw new Fail('Name a URL or file.', 2);
  if (!args.do && !args.edges && !args.all) throw new Fail('Use --all to try everything, or --do "click .button" for one interaction.', 2);
  const size = (args.size ?? '1280x800').split('x').map(Number);
  if (size.length !== 2 || size.some(n => !(n > 0))) throw new Fail('--size looks like 1280x800.', 2);
  const options = {
    size, theme: args.theme, before: parseActions(args.before), actions: parseActions(args.do),
    ms: Number(args.ms ?? 900), watch: args.watch?.split(',').map(s => s.trim()),
  };
  const browser = await launch();
  const report = { found: [] };
  if (args.all) {
    try {
      const r = await crawl(browser, target, options, args.scope);
      if (args.json) console.log(JSON.stringify(r, null, 1));
      else {
        console.log(`Tried ${r.tried} kinds of control and 3 scrolls in ${r.runs} recordings.${r.left ? ` Left out ${r.left} more: narrow with --scope.` : ''}${r.skipped.length ? ` Not touched, sounds risky: ${[...new Set(r.skipped)].slice(0, 5).join(', ')}.` : ''}${r.blocked.length ? ` Blocked so nothing could change: ${r.blocked.slice(0, 4).join(', ')}.` : ''}\n`);
        for (const f of r.faults) console.log(`PROBLEM ${f.text}${f.times > 1 ? ` (${f.times} recordings)` : ''}\n        ${f.how}`);
        console.log(r.faults.length ? '\nRun any line with --do to get its picture.' : 'Nothing measured looks wrong. Drags, page transitions, and entrance animations were not tried.');
      }
      return r.faults.length ? 4 : 0;
    } finally { browser.close(); }
  }
  try {
    if (args.edges) {
      report.edges = await hoverEdges(browser, target, options, args.edges);
      for (const { edge, flips } of report.edges) if (flips > 1) report.found.push({ level: 'problem', text: `${args.edges} flickers at its ${edge} edge: hover turned on and off ${flips} times in 1.2 s because the element moves out from under the pointer` });
    }
    if (options.actions.length) {
      const take = await record(browser, target, options);
      const tracks = measure(take, options.watch ? 12 : 6);
      report.found.push(...judge(tracks, take));
      const calm = await record(browser, target, { ...options, reducedMotion: true, shots: false });
      const stillMoves = measure(calm, 6).filter(glides);
      if (stillMoves.length) report.found.push({ level: 'problem', text: `ignores reduced motion, still travelling: ${stillMoves.slice(0, 3).map(t => t.name).join(', ')}` });
      report.elements = tracks.map(({ name, channels }) => ({ name, channels }));
      if (!tracks.length) report.found.push({ level: 'problem', text: 'nothing changed on screen after the actions' });
      else {
        const out = resolve(args.out ?? join(tmpdir(), `strobe-${process.pid}.png`));
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, await renderHtml(browser, sheetHtml(take, tracks, report.found, `${args.do}  ·  ${target}`, size), { width: 1200, height: 600 }));
        report.sheet = out;
      }
    }
    if (args.real) {
      const p = report.pacing = await pacing(browser, target, options, Number(args.cpu ?? 4));
      if (p.late > 1) report.found.push({ level: 'problem', text: `${p.late} of ${p.frames} frames arrived late at ${p.cpu}x CPU slowdown (worst ${p.worst} ms)` });
    }
  } finally { browser.close(); }

  if (args.json) console.log(JSON.stringify(report, null, 1));
  else {
    for (const e of report.elements ?? []) {
      const parts = Object.entries(e.channels).map(([k, f]) => `${k} ${f.from}→${f.to} in ${f.ms} ms${f.start > 20 ? ` after ${round(f.start)}` : ''}${f.curve ? `, ${f.curve}` : ''}${f.overshoot > 2 ? `, overshoots ${f.overshoot}%` : ''}`);
      console.log(`${e.name}\n  ${parts.join('\n  ')}`);
    }
    if (report.edges) console.log(`hover edges: ${report.edges.map(e => `${e.edge} ${e.flips} flips`).join(', ')}`);
    if (report.pacing) console.log(`real time: ${report.pacing.frames} frames, ${report.pacing.late} late, worst ${report.pacing.worst} ms, long tasks ${report.pacing.long.length} (${report.pacing.cpu}x CPU slowdown, this machine)`);
    console.log(report.found.length ? '' : '\nNothing measured looks wrong. Open the sheet to judge the feel.');
    for (const f of report.found) console.log(`${f.level === 'problem' ? 'PROBLEM' : 'note   '} ${f.text}`);
    if (report.sheet) console.log(`\nsheet: ${report.sheet}`);
  }
  return report.found.some(f => f.level === 'problem') ? 4 : 0;
});
