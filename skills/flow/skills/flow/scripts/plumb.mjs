#!/usr/bin/env node
// Plumb: renders a page at several sizes and themes, measures its layout, and names what is out of true.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Fail, act, dataUrl, escapeHtml, launch, main, parseActions, renderHtml } from './chrome.mjs';
import { contrast, decodePng, difference, distance, hex, luminance, readText } from './pixels.mjs';
import { install, inventory, layoutFaults, viewportFaults } from './survey.mjs';

const HELP = `plumb: measure the layout and finish of a rendered page.

  node plumb.mjs <url|file> [options]

Options
  --sizes 390x844,1280x800   Viewports; up to 600 px wide counts as a phone (this is the default)
  --themes light,dark        Themes to check (default both; a theme the page lacks is skipped)
  --scope SEL                Check only inside this element
  --ignore SEL               Leave out matching elements, such as ".ad, .marquee"
  --before "<actions>"       Reach a state first: click SEL · hover SEL · focus SEL · type TEXT · press KEY · scroll PX · wait MS
  --since FILE               The .json from an earlier run: says what is fixed, what remains, and what is new
  --out FILE                 Annotated sheet (default: a file in the temp folder; a .json lands beside it)
  --pages                    Also save a clean full-page picture of every view beside the sheet
  --all                      Print every finding instead of the first 26
  --json                     Print the findings as JSON

Exit 0 clean or notes only, 1 failed to run, 2 bad command, 3 missing browser or Node, 4 problems found.`;

const ORDER = ['overflow', 'cut', 'spill', 'overlap', 'scroll', 'contrast', 'theme', 'corner', 'wrap', 'list', 'heights', 'align', 'gap', 'padding', 'focus', 'hover', 'target', 'image', 'type', 'truncated', 'token'];
const DPR = 2, SLICE = 3000, TALLEST = 9000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const n = (v, d = 1) => Number(v.toFixed(d));

/** Waits until fonts, images, entrance animations and layout have stopped changing. */
async function settle(page, limit = 5000) {
  const read = () => page.eval(() => JSON.stringify([
    document.querySelectorAll('*').length, document.documentElement.scrollHeight, document.documentElement.scrollWidth, document.fonts?.status,
    [...document.images].filter(i => !i.complete && i.loading !== 'lazy').length,
    document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity).length,
  ]));
  let last = '', calm = 0;
  for (const end = Date.now() + limit; Date.now() < end && calm < 2;) {
    const now = await read();
    calm = now === last && JSON.parse(now).at(-1) === 0 ? calm + 1 : 0;
    last = now;
    await sleep(120);
  }
}

/** Runs in the page: many sites switch theme with a class or attribute rather than the system setting. */
function switchTheme(theme) {
  const marks = new Map();
  const read = rules => { for (const rule of rules) {
    for (const [mark, body, cls, attr, value] of (rule.selectorText ?? '').matchAll(/(?:^|[\s,(:>]|html|:root|(body))(?:\.((?:theme-)?dark(?:-theme|-mode)?)(?![\w-])|\[(data-[\w-]+|theme)[~|^*]?=["']?(dark)["']?\])/g)) marks.set(cls ?? `${attr}=${value}`, { body: Boolean(body), cls, attr, mark });
    if (rule.cssRules) read(rule.cssRules);
  } };
  for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) { try { read(sheet.cssRules); } catch { /* another origin */ } }
  // A .dark on something inside the page is a dark section, so it says nothing about the theme.
  for (const [key, { cls }] of marks) if (cls && document.body.querySelector(`.${CSS.escape(cls)}`)) marks.delete(key);
  for (const { body, cls, attr } of marks.values()) {
    const el = body ? document.body : document.documentElement;
    if (cls) el.classList.toggle(cls, theme === 'dark'); else el.setAttribute(attr, theme);
  }
  return [...marks.keys()].slice(0, 2);
}

/** A fast lossless screenshot, for measuring rather than looking. */
async function pixels(page, clip, beyond = false) {
  const { data } = await page.cdp('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, captureBeyondViewport: beyond, clip: { scale: 1, ...clip } });
  return decodePng(Buffer.from(data, 'base64'));
}
/** Every colour the page computes. Compared between themes, because pictures differ whenever something is animating. */
const palette = page => page.eval(() => {
  const read = el => { const s = getComputedStyle(el); return [s.color, s.backgroundColor, s.backgroundImage, s.borderTopColor, s.boxShadow, s.fill, s.filter, el.currentSrc].join(); };
  return [...new Set([...document.querySelectorAll('*')].slice(0, 4000).map(read))].sort().join('|');
});

async function openView(browser, target, options, [width, height], theme) {
  const phone = width <= 600;
  const page = await browser.page({ width, height, dpr: DPR, theme, clock: true });
  if (phone) await page.cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.goto(target);
  const status = await page.eval(() => performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0);
  if (status >= 400) throw new Fail(`${target} answered with HTTP ${status}.`);
  await settle(page);
  let switched = '';
  if (theme) {
    const now = await palette(page);
    await page.media({ theme: theme === 'dark' ? 'light' : 'dark' }); await sleep(120);
    const other = await palette(page);
    await page.media({ theme }); await sleep(120);
    if (now === other) switched = (await page.eval(switchTheme, theme)).join(', ');
    if (switched) await settle(page, 1500);
  }
  for (const step of options.before) step.verb === 'wait' ? await sleep(Number(step.rest)) : await act(page, step);
  if (options.before.length) await settle(page);
  else {
    // Scroll through once so lazy pictures load and scroll-triggered content appears.
    await page.eval(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms)), step = innerHeight * 0.8;
      for (let y = step, k = 0; y < document.documentElement.scrollHeight && k < 24; y += step, k++) { scrollTo({ top: y, behavior: 'instant' }); await wait(50); }
      scrollTo({ top: 0, behavior: 'instant' });
      await wait(80);
    });
    await settle(page);
  }
  await page.eval(() => {
    window.__clock.freeze();
    for (const v of document.querySelectorAll('video')) v.pause();
    const style = document.createElement('style');
    style.textContent = '*,*::before,*::after{transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}';
    document.head.append(style);
  });
  const view = { page, width, height, theme, phone, switched, label: `${width}${theme ? ` ${theme}` : ''}` };
  view.first = await page.shot({ format: 'jpeg', quality: 85 });
  view.palette = await palette(page);
  return view;
}

const HIDE = `*,*::before,*::after,*::placeholder{-webkit-text-fill-color:transparent!important;-webkit-text-stroke-color:transparent!important;text-decoration-color:transparent!important}
  svg text{fill:transparent!important;stroke:transparent!important}[data-plumb-clip]{background:none!important}[data-plumb-icon]{visibility:hidden!important}`;

async function contrastFaults(view, texts, limit) {
  const { page, width } = view, out = [];
  const [bottom] = await page.eval(css => {
    const { all, S, CONTROL } = window.__plumb;
    for (const el of all) {
      if (/text/.test(S(el).backgroundClip)) el.setAttribute('data-plumb-clip', '');
      if (el.localName === 'svg' && el.closest(CONTROL) && !/[\p{L}\p{N}]/u.test(el.closest(CONTROL).innerText ?? '')) el.setAttribute('data-plumb-icon', '');
    }
    const style = document.createElement('style');
    style.id = 'plumb-hide'; style.media = 'not all'; style.textContent = css;
    document.head.append(style);
    return [Math.max(document.documentElement.scrollHeight, innerHeight)];
  }, HIDE);
  const end = Math.min(bottom, limit);
  for (let top = 0; top < end; top += SLICE) {
    const height = Math.min(SLICE + 60, end - top);
    // A run belongs to the slice it starts in; the extra 60 px keeps runs on the seam whole.
    const here = texts.map(t => ({ ...t, rects: t.rects.filter(([, y]) => y >= top && y < top + SLICE) })).filter(t => t.rects.length);
    if (!here.length) continue;
    const clip = { x: 0, y: top, width, height };
    const on = await pixels(page, clip, true);
    await page.eval(() => { document.getElementById('plumb-hide').media = 'all'; });
    const off = await pixels(page, clip, true);
    await page.eval(() => { document.getElementById('plumb-hide').media = 'not all'; });
    for (const t of here) {
      const big = t.size >= 24 || t.size >= 18.66 && t.weight >= 700, need = t.icon || big ? 3 : 4.5;
      const read = readText(on, off, t, { scale: DPR, top });
      if (!read || read.ratio >= need - 0.01) continue;
      const box = [Math.min(...t.rects.map(r => r[0])), Math.min(...t.rects.map(r => r[1]))];
      box.push(Math.max(...t.rects.map(r => r[0] + r[2])) - box[0], Math.max(...t.rects.map(r => r[1] + r[3])) - box[1]);
      const what = t.icon ? 'icon' : `${t.placeholder ? 'placeholder ' : ''}"${t.words}"`;
      const varies = read.best > read.ratio * 1.35 ? `, up to ${n(read.best)}:1 where the background is kinder` : '';
      out.push({ level: 'problem', kind: 'contrast', sel: t.sel, sig: varies || read.invisible ? `${t.sig}|${hex(read.ink)}` : `${hex(read.ink)}${hex(read.ground)}${need}`, box, ratio: read.ratio,
        text: read.invisible ? `${what} is invisible: ${hex(read.ink)} on ${hex(read.ground)}` : `${what} is ${Math.floor(read.ratio * 100) / 100}:1, needs ${need}:1 (${hex(read.ink)} on ${hex(read.ground)}${varies}${t.icon ? '' : `, ${n(t.size)} px`})` });
    }
  }
  return out.sort((a, b) => a.ratio - b.ratio);
}

async function focusFaults(view) {
  const { page } = view, out = [];
  const picks = await page.eval(() => {
    const { all, shown, CONTROL, signature, name, snippet, R } = window.__plumb, kinds = new Map();
    for (const el of all) if (el.matches(CONTROL) && shown(el) && !el.disabled && el.tabIndex >= 0 && !kinds.has(signature(el))) kinds.set(signature(el), el);
    window.__plumb.picks = [...kinds.values()].slice(0, 12);
    return window.__plumb.picks.map(el => { const r = R(el); return { sel: name(el), sig: signature(el), words: snippet(el), box: [r.l, r.t, r.w, r.h] }; });
  });
  // Any key press tells the browser a keyboard is in use, which is what turns :focus-visible on.
  for (const type of ['rawKeyDown', 'keyUp']) await page.cdp('Input.dispatchKeyEvent', { type, key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
  await page.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  for (const [i, pick] of picks.entries()) {
    const clip = await page.eval(i => {
      const el = window.__plumb.picks[i];
      document.activeElement?.blur();
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect(), pad = 12;
      const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
      return { x: x + scrollX, y: y + scrollY, width: Math.min(innerWidth, r.right + pad) - x, height: Math.min(innerHeight, r.bottom + pad) - y };
    }, i);
    if (clip.width < 2 || clip.height < 2) continue;
    const before = await pixels(page, clip);
    const focused = await page.eval(i => { const el = window.__plumb.picks[i]; el.focus({ focusVisible: true, preventScroll: true }); return document.activeElement === el; }, i);
    if (!focused) continue;
    const { changed, strongest } = difference(before, await pixels(page, clip));
    const who = pick.words ? `"${pick.words}" ` : '';
    if (changed < 12) out.push({ level: 'problem', kind: 'focus', ...pick, text: `${who}looks the same with keyboard focus as without it` });
    else if (strongest < 1.35) out.push({ level: 'note', kind: 'focus', ...pick, text: `${who}barely changes with keyboard focus (${n(strongest, 2)}:1 against how it looked before)` });
  }
  await page.eval(() => { document.activeElement?.blur(); scrollTo({ top: 0, behavior: 'instant' }); });
  return out;
}

async function hoverFaults(view) {
  const { page } = view, out = [];
  const total = await page.eval(() => {
    const { all, shown, signature, CONTROL } = window.__plumb, bases = new Set();
    const read = rules => { for (const r of rules) { for (const part of (r.selectorText ?? '').split(',')) if (part.includes(':hover')) bases.add(part.slice(0, part.indexOf(':hover')).trim() || '*'); if (r.cssRules) read(r.cssRules); } };
    for (const s of document.styleSheets) { try { read(s.cssRules); } catch { /* another origin */ } }
    const kinds = new Map();
    const styled = el => [...bases].some(b => { try { return b !== '*' && el.matches(b); } catch { return false; } });
    for (const el of all) if (shown(el) && !kinds.has(signature(el)) && (el.matches(CONTROL) || styled(el))) kinds.set(signature(el), el);
    window.__plumb.hovers = [...kinds.values()].slice(0, 24);
    return window.__plumb.hovers.length;
  });
  for (let i = 0; i < total; i++) {
    await page.mouse('mouseMoved', 0, 0);
    const at = await page.eval(i => {
      const P = window.__plumb, el = P.hovers[i];
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect(), s = getComputedStyle(el);
      P.spots = P.all.filter(P.shown).map(e => { const b = e.getBoundingClientRect(); return [e, b.x, b.y, b.width, b.height]; });
      P.style = Object.fromEntries(['borderTopWidth', 'borderLeftWidth', 'fontWeight', 'fontSize', 'letterSpacing', 'paddingLeft', 'paddingTop', 'marginTop', 'marginLeft', 'width', 'height'].map(k => [k, s[k]]));
      const x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y);
      return hit && el.contains(hit) ? { x, y } : null;
    }, i);
    if (!at) continue;
    await page.mouse('mouseMoved', at.x, at.y);
    const moved = await page.eval(i => {
      const P = window.__plumb, el = P.hovers[i], s = getComputedStyle(el);
      if (!el.matches(':hover')) return null;
      const shifted = P.spots.filter(([e, x, y]) => {
        if (e === el || el.contains(e) || e.contains(el)) return false;
        const b = e.getBoundingClientRect();
        return b.width && Math.max(Math.abs(b.x - x), Math.abs(b.y - y)) > 0.4;
      });
      const outer = shifted.filter(([e]) => !shifted.some(([p]) => p !== e && p.contains(e)));
      if (!outer.length) return null;
      const [e, x, y] = outer[0], b = e.getBoundingClientRect(), r = P.R(el);
      const why = Object.entries(P.style).filter(([k, v]) => s[k] !== v).map(([k, v]) => `${k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)} ${v} to ${s[k]}`);
      return { sel: P.name(el), sig: P.signature(el), words: P.snippet(el), count: outer.length, first: P.name(e), by: Math.max(Math.abs(b.x - x), Math.abs(b.y - y)), why: why.slice(0, 2), box: [r.l, r.t, r.w, r.h] };
    }, i);
    if (moved) out.push({ level: 'problem', kind: 'hover', sel: moved.sel, sig: moved.sig, box: moved.box, text: `hovering ${moved.words ? `"${moved.words}"` : 'it'} pushes ${moved.first}${moved.count > 1 ? ` and ${moved.count - 1} more` : ''} by ${n(moved.by)} px${moved.why.length ? ` (${moved.why.join(', ')})` : ''}` });
  }
  await page.mouse('mouseMoved', 0, 0);
  await page.eval(() => scrollTo({ top: 0, behavior: 'instant' }));
  return out;
}

/** Values used once or twice that sit a hair away from one used everywhere. */
function stragglers(tally) {
  const out = [], rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const what = { type: 'text size', colour: 'text colour', radius: 'corner radius', gap: 'gap' };
  for (const [kind, values] of Object.entries(tally)) {
    const list = Object.entries(values);
    for (const [value, use] of list) {
      if (use.n > 2) continue;
      const far = ([v]) => (kind === 'colour' ? distance(rgb(v), rgb(value)) / 0.025 : Math.abs(v - value));
      const close = list.filter(([v, u]) => v !== value && u.n >= 5 && u.n >= use.n * 4 && far([v]) <= 1).sort((a, b) => far(a) - far(b))[0];
      const unit = kind === 'colour' ? '' : ' px';
      if (close) out.push({ level: 'note', kind: 'token', sel: use.sel, sig: `${kind}${value}`, box: use.box, text: `${what[kind]} ${kind === 'colour' ? value : n(Number(value), 2)}${unit} is used ${use.n === 1 ? 'once' : 'twice'}, beside ${kind === 'colour' ? close[0] : n(Number(close[0]), 2)}${unit} used ${close[1].n} times` });
    }
  }
  return out.slice(0, 6);
}

/** Pale boxes that keep their light-mode colour while the page behind them turns dark. */
function leftBehind(light, dark) {
  const before = new Map(light.grounds.map(g => [g.sel, g]));
  return dark.grounds.filter(g => luminance(g.colour) > 0.7 && luminance(g.behind) < 0.1).flatMap(g => {
    const was = before.get(g.sel);
    if (!was || String(was.colour) !== String(g.colour) || luminance(was.behind) < 0.6) return [];
    // A quiet panel that becomes the brightest thing is a slip. One drawn as a sheet, with an edge or a shadow, may be meant.
    const quiet = !g.framed && contrast(was.colour, was.behind) < 1.3, now = Math.round(contrast(g.colour, g.behind));
    return [{ level: quiet ? 'problem' : 'note', kind: 'theme', sel: g.sel, sig: g.sig, box: g.box, text: `stays ${hex(g.colour)} in dark mode while the page behind it turns ${hex(g.behind)} (${now}:1 against it, ${n(contrast(was.colour, was.behind))}:1 in light)${quiet ? '' : '; leave it if it is meant to look like paper'}` }];
  });
}

async function inspect(view, options, { geometry, probes, hover, colour = true }) {
  const { page, width, height, phone } = view, found = [];
  const setup = async () => {
    const info = await page.eval(install, options.aim);
    if (!info.found) throw new Fail(`Nothing matches --scope "${options.aim.scope}".`, 2);
    return info;
  };
  // Input events wait forever in a tab that is not in front.
  await page.cdp('Page.bringToFront');
  view.info = await setup();
  if (geometry) for (const f of await page.eval(viewportFaults, { phone })) found.push({ ...f, pinned: f.kind === 'cut' });
  // An app shell scrolls inside a panel, which hides most of it. Grow the window until the panel shows everything.
  for (let k = 0; k < 2; k++) {
    const more = await page.eval(() => {
      const { S, shown, all } = window.__plumb;
      if (document.documentElement.scrollHeight > innerHeight * 1.5) return 0;
      return Math.max(0, ...all.filter(el => /auto|scroll/.test(S(el).overflowY) && el.clientHeight > innerHeight * 0.5 && el.clientWidth > innerWidth * 0.4 && shown(el)).map(el => el.scrollHeight - el.clientHeight));
    });
    if (more <= 12) break;
    await page.size(width, Math.min(8000, page.height + more));
    await sleep(150);
    view.info = await setup();
  }
  if (geometry) found.push(...await page.eval(layoutFaults, { phone }));
  const { texts, tally, grounds } = await page.eval(inventory);
  Object.assign(view, { texts: texts.length, tally, grounds });
  if (colour) found.push(...await contrastFaults(view, texts, TALLEST));
  if (hover) found.push(...await hoverFaults(view));
  if (probes) found.push(...await focusFaults(view));
  view.tall = await page.eval(() => Math.max(document.documentElement.scrollHeight, innerHeight));
  if (page.height !== height) view.grown = page.height;
  return found;
}

/** One finding per design, however many copies, sizes and themes it shows up in. */
function group(all) {
  const groups = new Map();
  for (const f of all) {
    const key = `${f.kind}|${f.sig}|${f.kind === 'padding' || f.kind === 'align' || f.kind === 'wrap' ? f.text.replace(/"[^"]*"|[\d.]+/g, '').slice(0, 40) : ''}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { ...f, key, views: new Set([f.view.label]), also: new Set([f.sel]) });
    else { g.views.add(f.view.label); g.also.add(f.sel); if (f.level === 'problem' && g.level === 'note') Object.assign(g, f); }
  }
  const rank = f => (f.level === 'problem' ? 0 : 100) + ORDER.indexOf(f.kind);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}

/** Runs in the page: applies one suggested fix and says how the boxes it governs are arranged before and after. */
function applyFix({ on, prop, value, copies }) {
  let els = on.map(sel => document.querySelector(sel));
  if (!els.length || els.some(el => !el)) return null;
  // A fault that repeats is fixed once in the CSS, so change every copy.
  const { all, signature } = window.__plumb;
  if (copies) { const like = new Set(els.map(signature)); els = all.filter(el => like.has(signature(el))); }
  const boxes = [els[0].parentElement, els[0]], arranged = () => JSON.stringify(boxes.map(el => ['left', 'top'].map(side => new Set([...el.children].map(c => c.getBoundingClientRect()).filter(r => r.width).map(r => Math.round(r[side] / 3))).size)));
  const before = arranged(), undo = els.map(el => {
    if (prop === 'wrap') { const box = document.createElement('div'); box.style.overflowX = 'auto'; el.replaceWith(box); box.append(el); return () => box.replaceWith(el); }
    const was = el.getAttribute('style');
    el.style.setProperty(prop, value, 'important');
    return () => (was === null ? el.removeAttribute('style') : el.setAttribute('style', was));
  });
  window.__undoFix = () => undo.reverse().forEach(u => u());
  return before === arranged();
}

/** A fix is offered only after the whole page, measured again at every size with it applied, has fewer problems and nothing new. */
async function testFixes(findings, raw, bases, options, widest) {
  const PASSES = ['contrast', 'focus', 'hover'], sizes = bases.map(v => v.width).join(' and ');
  // Wrapping an element changes its parent, so compare what it is rather than where it sits.
  const ids = list => new Set(list.map(f => f.key.replace(/\|[^|>]*>/, '|')));
  const problems = list => list.filter(f => f.level === 'problem').length;
  const measure = async (fix, full) => {
    const out = [];
    let same = true;
    for (const view of bases) {
      const { page } = view, height = page.height;
      await page.size(view.width, view.height);
      const kept = await page.eval(applyFix, fix);
      if (kept === null) { await page.size(view.width, height); return null; }
      // Where the page was already fine, the fix must not rearrange it.
      if (!kept && !fix.seen.has(view.label)) same = false;
      try {
        await sleep(120);
        out.push(...(await inspect({ ...view }, options, { geometry: true, colour: full, hover: full && view.width === widest, probes: full && view.width === widest })).map(f => ({ ...f, view })));
      } finally { await page.eval(() => window.__undoFix()); await page.size(view.width, height); }
      if (!same) return null;
    }
    return group(out);
  };
  const first = group(raw.filter(f => bases.includes(f.view)).map(f => ({ ...f })));
  for (const f of findings.filter(f => f.tries)) {
    let fix;
    for (const one of f.tries.slice(0, 6)) {
      const passes = async full => {
        const before = full ? first : first.filter(b => !PASSES.includes(b.kind)), after = await measure({ ...one, seen: f.views, copies: one.self && f.also.size > 1 }, full);
        if (!after) return false;
        const was = ids(before), now = ids(after);
        return !now.has([...ids([f])][0]) && problems(after) < problems(before) && [...now].every(k => was.has(k));
      };
      // The quick pass measures layout alone and weeds out most bad values.
      if (await passes(false) && await passes(true)) { fix = one; break; }
    }
    if (fix) f.text += `; tested fix: ${fix.prop === 'wrap' ? 'wrap it in a box with overflow-x: auto' : `${fix.prop}: ${fix.value}`}${fix.self ? '' : ` on ${fix.on.slice(0, 3).join(', ')}`}${fix.self && f.also.size > 1 ? ' on every one' : ''} (whole page measured again at ${sizes}: fewer problems, none new)`;
    else f.text += `${f.cause ? `; cause: ${f.cause}` : ''}${f.tries.length ? '; no simple fix passed when the whole page was measured again' : ''}`;
  }
}

const where = (f, views) => {
  if (f.views.size === views.length) return '';
  const sizes = [...new Set(views.map(v => v.width))], themes = [...new Set(views.map(v => v.theme))];
  if (/contrast|focus|theme/.test(f.kind)) return [...f.views].join(', ');
  const at = sizes.filter(w => [...f.views].some(l => parseInt(l) === w));
  return at.length === sizes.length && themes.length ? '' : at.join(', ');
};

/** Runs in the page: scrolls any panel around the finding until it shows, and says how far that moved it. */
function reveal(sel) {
  let el = null;
  try { el = document.querySelector(sel); } catch { /* not a plain selector */ }
  const wide = Math.max(document.documentElement.scrollWidth, innerWidth);
  window.__unscroll = () => {};
  if (!el || el === document.body) return { dx: 0, dy: 0, wide };
  const from = el.getBoundingClientRect(), moved = [];
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const s = getComputedStyle(p), r = el.getBoundingClientRect(), b = p.getBoundingClientRect(), was = [p, p.scrollLeft, p.scrollTop];
    if (/auto|scroll/.test(s.overflowX) && (r.left < b.left || r.right > b.right)) p.scrollLeft += r.left - b.left - Math.max(0, (b.width - r.width) / 2);
    if (/auto|scroll/.test(s.overflowY) && (r.top < b.top || r.bottom > b.bottom)) p.scrollTop += r.top - b.top - Math.max(0, (b.height - r.height) / 2);
    if (p.scrollLeft !== was[1] || p.scrollTop !== was[2]) moved.push(was);
  }
  window.__unscroll = () => { for (const [p, x, y] of moved) { p.scrollLeft = x; p.scrollTop = y; } };
  const to = el.getBoundingClientRect();
  return { dx: to.x - from.x, dy: to.y - from.y, wide };
}

/** Pictures of the worst findings: a crop of each, zoomed, with the box numbered and the missed line drawn in. */
async function sheet(browser, findings, views, title) {
  const tiles = [], COLS = 4, COL = 274, GAP = 14, ends = Array(COLS).fill(0);
  for (const [i, found] of findings.entries()) {
    const { page, tall } = found.view, { dx, dy, wide: width } = await page.eval(reveal, found.sel), scrolled = Boolean(dx || dy);
    const f = scrolled ? { ...found, box: [found.box[0] + dx, found.box[1] + dy, found.box[2], found.box[3]], guide: found.guide && { ...found.guide, at: found.guide.at + (found.guide.axis === 'x' ? dx : dy) } } : found, at = f.guide?.at;
    // A two pixel slip only shows close up, so look at the edge that slipped along with its neighbours.
    const [x, y, w, h] = f.kind !== 'align' || f.whole || !f.guide || f.box[2] < 100 ? f.box : f.guide.axis === 'x' ? [at - 20, f.box[1] - 24, 70, f.box[3] + 48] : [f.box[0] - 40, at - 24, 90, 60];
    if (!(w > 0 || h > 0)) continue;
    const shared = !scrolled && tiles.find(t => !t.scrolled && t.view === f.view && x >= t.x - 1 && y >= t.y - 1 && x + w <= t.x + t.w + 1 && y + h <= t.y + t.h + 1 && !(f.kind === 'align' || t.marks.some(m => m.f.box.every((v, k) => Math.abs(v - f.box[k]) < 14))));
    if (shared && shared.marks.length < 4) { shared.marks.push({ i, f }); continue; }
    // Small faults need magnifying; wide ones need width.
    const most = f.kind === 'align' && w <= 90 ? 3 : w < 130 ? 2.2 : w < 240 ? 1.6 : 1.1, cols = w > 620 ? 4 : w > 260 ? 2 : 1, wide = cols * COL + (cols - 1) * GAP;
    // A finding past the edge of the screen is still on the page, so the crop may reach out to it.
    const cw = Math.min(width, Math.max(w + 40, wide / most)), zoom = Math.min(wide / cw, most);
    const ch = Math.min(Math.max(h + 44, 70), 250 / zoom), low = /cut|spill|scroll/.test(f.kind);
    const cx = Math.max(0, Math.min(width - cw, x + w / 2 - cw / 2));
    const cy = Math.max(0, Math.min((f.pinned ? f.view.height : tall) - ch, h + 40 > ch ? (low ? y + h + 20 - ch : y - 20) : y + h / 2 - ch / 2));
    const starts = Array.from({ length: COLS - cols + 1 }, (_, c) => Math.max(...ends.slice(c, c + cols)));
    const top = Math.min(...starts), col = starts.indexOf(top), end = top + ch * zoom + 38;
    if (end > 1150 || cy > 15500) { if (scrolled) await page.eval(() => window.__unscroll()); continue; }
    ends.fill(end, col, col + cols);
    const png = await page.shot({ clip: { x: cx, y: cy, width: cw, height: ch, scale: zoom / DPR }, full: true });
    if (scrolled) await page.eval(() => window.__unscroll());
    tiles.push({ scrolled, view: f.view, png, x: cx, y: cy, w: cw, h: ch, zoom, left: col * (COL + GAP), top, marks: [{ i, f }] });
  }
  const draw = t => {
    const marks = t.marks.map(({ i, f }) => {
      const [x, y, w, h] = f.box, z = t.zoom, l = (x - t.x) * z, p = (y - t.y) * z, guide = f.guide;
      const line = guide ? `<i class="line ${guide.axis}" style="${guide.axis === 'x' ? `left:${(guide.at - t.x) * z}px` : `top:${(guide.at - t.y) * z}px`}"></i>` : '';
      return `${line}<b class="${f.level}" style="left:${l - 3}px;top:${p - 3}px;width:${w * z + 6}px;height:${h * z + 6}px"></b><em class="${f.level}" style="left:${Math.max(0, Math.min(t.w * z - 26, l - 3))}px;top:${p > 24 ? p - 23 : Math.min(t.h * z - 20, Math.max(0, p + h * z + 3))}px">${i + 1}</em>`;
    }).join('');
    return `<figure style="left:${t.left}px;top:${t.top}px"><div style="width:${t.w * t.zoom}px;height:${t.h * t.zoom}px"><img src="${dataUrl(t.png)}">${marks}</div><figcaption>${t.marks.map(({ i, f }) => `<span class=${f.level}>${i + 1} ${f.kind}</span>`).join(' ')} <span>${t.view.label}</span></figcaption></figure>`;
  };
  const most = tiles.length > 3 ? 260 : tiles.length ? 420 : 620, widths = views.map(v => v.width / v.height), tallest = Math.min(most, (1140 - (views.length - 1) * GAP) / widths.reduce((a, b) => a + b, 0));
  const firsts = views.map(v => `<figure><div style="height:${tallest}px;width:${tallest * v.width / v.height}px"><img src="${dataUrl(v.first, 'image/jpeg')}" style="width:100%"></div><figcaption>${v.label}</figcaption></figure>`).join('');
  return renderHtml(browser, `<!doctype html><meta charset=utf8><style>*{box-sizing:border-box}html{background:#e9e9e6}body{margin:0;padding:22px 30px;width:1200px;font:13px/1.45 ui-sans-serif,system-ui,sans-serif;color:#111}
    h1{font-size:15px;font-weight:600;margin:0 0 12px}.firsts{display:flex;gap:${GAP}px;margin-bottom:18px}.tiles{position:relative;height:${Math.max(...ends)}px}.tiles figure{position:absolute}
    figure{margin:0}figure div{position:relative;overflow:hidden;background:#fff;box-shadow:0 0 0 1px #0003}img{display:block;width:100%}figcaption{margin-top:5px;color:#555}figcaption span{margin-right:8px}
    b,em,.line{position:absolute}b{border:2px solid;border-radius:2px}em{font:700 12px/20px ui-sans-serif,system-ui,sans-serif;min-width:20px;padding:0 5px;text-align:center;color:#fff!important}
    b.problem{border-color:#d92d20}em.problem{background:#d92d20}span.problem{color:#b42318;font-weight:600}b.note{border-color:#1d62d1}em.note{background:#1d62d1}span.note{color:#1d62d1;font-weight:600}
    .line{color:#0a9d58}.line.x{top:0;bottom:0;border-left:2px dashed}.line.y{left:0;right:0;border-top:2px dashed}</style>
    <h1>${escapeHtml(title)}</h1><div class=firsts>${firsts}</div><div class=tiles>${tiles.map(draw).join('')}</div>`, { width: 1200, height: 700 });
}

await main(HELP, ['json', 'all', 'pages'], async args => {
  const [target, extra] = args._;
  if (!target) throw new Fail('Name a URL or file.', 2);
  if (extra) throw new Fail(`Only one page at a time; "${extra}" was not expected. Quote paths that contain spaces.`, 2);
  const known = ['_', 'sizes', 'themes', 'scope', 'ignore', 'before', 'since', 'out', 'pages', 'all', 'json'];
  const odd = Object.keys(args).find(k => !known.includes(k));
  if (odd) throw new Fail(`Unknown option --${odd}. See --help.`, 2);
  const sizes = (args.sizes ?? '390x844,1280x800').split(',').map(s => s.trim().split('x').map(Number));
  if (sizes.some(s => s.length !== 2 || s.some(v => !(v >= 100 && v <= 4000)))) throw new Fail('--sizes looks like 390x844,1280x800.', 2);
  const themes = (args.themes ?? 'light,dark').split(',').map(s => s.trim());
  if (themes.some(t => !/^(light|dark)$/.test(t))) throw new Fail('--themes takes light, dark, or both.', 2);
  let earlier;
  if (args.since) { try { earlier = JSON.parse(readFileSync(args.since, 'utf8')); } catch (error) { throw new Fail(`Could not read --since ${args.since}: ${error.message}`, 2); } }
  const options = { before: parseActions(args.before), aim: { scope: args.scope, ignore: args.ignore } };
  const widest = Math.max(...sizes.map(s => s[0]));

  const browser = await launch(), views = [], bases = [], skipped = [], raw = [];
  try {
    const opened = await Promise.all(sizes.flatMap(size => themes.map(theme => openView(browser, target, options, size, theme))));
    for (const size of sizes) {
      let base;
      for (const theme of themes) {
        const view = opened.shift();
        if (base && base.palette === view.palette) { if (!skipped.includes(theme)) skipped.push(theme); await view.page.close(); continue; }
        const found = await inspect(view, options, { geometry: !base, hover: !base && size[0] === widest, probes: size[0] === widest });
        if (!base) bases.push(base = view);
        views.push(view);
        raw.push(...found.map(f => ({ ...f, view })));
      }
    }
    const texts = Math.max(...views.map(v => v.texts));
    if (!texts && !views.some(v => v.info.pictures || v.info.elements > 5)) throw new Fail(`The page rendered nothing to measure${views[0].page.problems.length ? `. Page error: ${views[0].page.problems[0]}` : '. Is it finished loading, or does it need --before?'}`);
    const big = views.filter(v => v.width === widest)[0];
    raw.push(...stragglers(big.tally).map(f => ({ ...f, view: big })));
    for (const light of views.filter(v => v.theme === 'light')) {
      const dark = views.find(v => v.theme === 'dark' && v.width === light.width && v.height === light.height);
      if (dark) raw.push(...leftBehind(light, dark).map(f => ({ ...f, view: dark })));
    }
    const findings = group(raw);
    await testFixes(findings, raw, bases, options, widest);
    const problems = findings.filter(f => f.level === 'problem');

    const out = resolve(args.out ?? join(tmpdir(), `plumb-${process.pid}.png`));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, await sheet(browser, findings, views, `${args.scope ? `${args.scope}  ·  ` : ''}${target}`));
    const pages = [];
    if (args.pages) for (const v of views) {
      const file = out.replace(/(\.png)?$/, `-${v.label.replace(' ', '-')}.png`);
      writeFileSync(file, await v.page.shot({ clip: { x: 0, y: 0, width: v.width, height: Math.min(v.tall, 8000), scale: 1 / DPR }, full: true }));
      pages.push(file);
    }
    const plain = findings.map(({ level, kind, sel, text, box, key, also, views: v }, i) => ({ n: i + 1, level, kind, selector: sel, text, views: [...v], copies: also.size, box: box.map(b => Math.round(b)), key }));
    const report = { target, views: views.map(v => v.label), findings: plain, sheet: out, pages };
    const saved = out.replace(/(\.png)?$/, '.json');
    writeFileSync(saved, JSON.stringify(report, null, 1));

    if (args.json) console.log(JSON.stringify(report, null, 1));
    else {
      const notes = findings.length - problems.length;
      console.log(`${views.map(v => v.label).join(', ')}: ${problems.length} problem${problems.length === 1 ? '' : 's'}, ${notes} note${notes === 1 ? '' : 's'}\n`);
      const max = args.all ? Infinity : 26;
      findings.slice(0, max).forEach((f, i) => {
        const at = where(f, views), copies = f.also.size > 1 ? ` (and ${f.also.size - 1} more ${f.kind === 'contrast' ? 'in these colours' : 'like it'})` : '';
        console.log(`${String(i + 1).padStart(2)} ${f.level === 'problem' ? 'PROBLEM' : 'note   '} ${f.kind.padEnd(8)} ${f.sel}  ${f.text}${copies}${at ? ` [${at}]` : ''}`);
      });
      if (findings.length > max) console.log(`   ${findings.length - max} more: add --all`);
      if (!findings.length) console.log('Nothing measured is out of true. Open the sheet: hierarchy, rhythm and taste still need eyes.');
      const line = (kind, unit) => { const v = Object.entries(big.tally[kind]).sort((a, b) => b[1].n - a[1].n); return v.length ? `${unit} ${v.length} (${v.slice(0, 5).map(([k, u]) => `${kind === 'colour' ? k : n(Number(k), 2)}×${u.n}`).join(' ')}${v.length > 5 ? ' …' : ''})` : ''; };
      console.log(`\nin use at ${widest}: ${[line('type', 'text sizes'), line('colour', 'text colours'), line('radius', 'radii'), line('gap', 'gaps')].filter(Boolean).join(', ') || 'no text'}`);
      if (earlier) {
        const compare = level => {
          const was = new Set(earlier.findings.filter(f => f.level === level).map(f => f.key)), now = plain.filter(f => f.level === level), fresh = now.filter(f => !was.has(f.key));
          return [was.size - (now.length - fresh.length), now.length - fresh.length, `${fresh.length} new${fresh.length ? ` (${fresh.slice(0, 8).map(f => f.n).join(', ')})` : ''}`];
        };
        const [fixed, remain, fresh] = compare('problem'), [gone, still, extra] = compare('note');
        console.log(`since last run: problems ${fixed} fixed, ${remain} remain, ${fresh}; notes ${gone} gone, ${still} remain, ${extra}`);
        if (String(earlier.views) !== String(report.views)) console.log('  the two runs used different sizes or themes, so that count is not a fair comparison');
      }
      for (const t of skipped) console.log(`${t} looks identical to ${themes[0]}, so it was not checked separately`);
      const switched = views.find(v => v.switched);
      if (switched) console.log(`theme set through ${switched.switched}`);
      for (const v of views) if (v.tall > TALLEST) { console.log(`contrast was measured in the first ${TALLEST} px of ${v.tall} px at ${v.label}`); break; }
      if (views.some(v => v.info.full)) console.log('only the first 8000 elements were measured; use --scope for the rest');
      for (const p of [...new Set(views.flatMap(v => v.page.problems))].slice(0, 3)) console.log(`page error: ${p}`);
      console.log(`\nsheet: ${out}\ndata:  ${saved}${pages.length ? `\npages: ${pages.join('\n       ')}` : ''}`);
    }
    return problems.length ? 4 : 0;
  } finally { browser.close(); }
});
