#!/usr/bin/env node
// Proof: is the edit in the page, and if so, what is beating it?

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fail, act, launch, main, parseActions } from './chrome.mjs';

const HELP = `proof: check a web fix against the running page.

  node proof.mjs served <url> [--since REF]         Did the browser receive your edits? Run it inside the repo.
  node proof.mjs why <url> <selector> [property]    What does the element compute to, and which rule wins?
  node proof.mjs shot <url> [selector]              Screenshot of the page or one element

Options
  --do "<actions>"   Reach the broken state first: click SEL · hover SEL · press KEY · type TEXT · scroll PX · wait MS
  --size WxH         Viewport (default 1280x800)
  --theme light|dark
  --since REF        Compare the working tree with REF (default HEAD, or HEAD~1 when nothing is uncommitted)
  --out FILE         Where shot saves its PNG

Exit 0 all well, 1 failed to run, 2 bad command, 3 missing browser or Node, 4 the edit is not in the page.`;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });

/** Text that survives a bundler: string contents, class names, colours, and numbers with units. Local names get renamed. */
export function fingerprints(line, isCss = false) {
  const out = new Set();
  // A bare "14px" could come from anywhere, so stylesheets are matched by whole declarations.
  if (isCss) {
    for (const [, name, value] of line.matchAll(/(?:^|[;{\s])([\w-]+)\s*:\s*([^;{}]+?)\s*(?=[;}]|$)/g)) out.add(`${name}:${value}`);
    for (const [, s] of line.matchAll(/([.#][a-z][\w-]{3,})(?=[^;]*\{)/gi)) out.add(s);
    return [...out];
  }
  for (const [, , s] of line.matchAll(/(["'`])((?:(?!\1).){4,80})\1/g)) for (const part of s.split(/\$\{[^}]*\}/)) if (part.trim().length > 3) out.add(part.trim());
  for (const [s] of line.matchAll(/#[0-9a-f]{3,8}\b|--[\w-]{3,}|\b\d*\.?\d+(?:px|rem|em|ms|vh|vw|deg|ch)\b|cubic-bezier\([^)]*\)/gi)) out.add(s);
  for (const [, s] of line.matchAll(/>\s*([^<>{}]{4,80}?)\s*</g)) out.add(s.trim());
  return [...out].filter(s => !/^(use client|use strict|\.{1,2}\/.*|@\/.*|https?:)$/.test(s));
}

function changedFiles(since) {
  let ref = since;
  try {
    git('rev-parse', '--git-dir');
    ref ??= git('status', '--porcelain').trim() ? 'HEAD' : 'HEAD~1';
  } catch { throw new Fail('Run this inside the git repo whose page you are checking.', 2); }
  let diff;
  try { diff = git('diff', '--unified=0', '--no-color', '--no-ext-diff', ref); } catch { throw new Fail(`Cannot compare with ${ref}.`, 2); }
  const files = new Map();
  let current;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) { current = line.slice(4).replace(/^b\//, ''); if (current !== '/dev/null') files.set(current, { added: new Set(), removed: new Set() }); }
    else if (files.has(current) && /^[+-](?![+-]{2} )/.test(line)) for (const f of fingerprints(line.slice(1), /\.(css|scss|sass|less|styl)$/.test(current))) files.get(current)[line[0] === '+' ? 'added' : 'removed'].add(f);
  }
  for (const f of files.values()) for (const s of [...f.added]) if (f.removed.delete(s)) f.added.delete(s);
  return { ref, files: [...files].filter(([name]) => /\.(css|scss|sass|less|styl|[cm]?[jt]sx?|vue|svelte|astro|html?|mdx?|json|php|erb|liquid|hbs|njk)$/.test(name) && !/(^|\/)(package(-lock)?|tsconfig)[^/]*\.json$|\.(test|spec)\./.test(name)) };
}

async function open(browser, url, args) {
  const [width, height] = (args.size ?? '1280x800').split('x').map(Number);
  const page = await browser.page({ width, height, theme: args.theme });
  const text = [], pending = new Map(), bodies = [];
  await page.cdp('Network.enable');
  await page.cdp('Network.setCacheDisabled', { cacheDisabled: true });
  page.on('Network.responseReceived', ({ requestId, response, type }) => { if (['Document', 'Script', 'Stylesheet', 'Fetch', 'XHR'].includes(type)) pending.set(requestId, response); });
  page.on('Network.loadingFinished', ({ requestId }) => {
    const response = pending.get(requestId);
    if (response) bodies.push(page.cdp('Network.getResponseBody', { requestId }).then(({ body, base64Encoded }) => text.push({ url: response.url, status: response.status, body: base64Encoded ? '' : body })).catch(() => {}));
  });
  await page.goto(url, { settle: 700 });
  for (const step of parseActions(args.do)) step.verb === 'wait' ? await new Promise(r => setTimeout(r, Number(step.rest))) : await act(page, step);
  if (args.do) await new Promise(r => setTimeout(r, 500));
  await Promise.all(bodies);
  return { page, text };
}

const loose = s => s.replace(/\s+/g, '').replace(/([:, (])0\./g, '$1.').replace(/\\u([\da-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).toLowerCase();

async function served(browser, url, args) {
  const { ref, files } = changedFiles(args.since);
  if (!files.length) throw new Fail(`No web files differ from ${ref}. Save the edit first, or pass --since REF.`, 2);
  const { page, text } = await open(browser, url, args);
  const dom = await page.eval(() => document.documentElement.outerHTML);
  const all = loose(text.map(t => t.body).join('\n') + dom);
  const worker = await page.eval(async () => Boolean((await navigator.serviceWorker?.getRegistrations?.().catch(() => []))?.length));
  let missing = 0;
  console.log(`Edits since ${ref}, checked against ${text.length} files loaded by ${url}\n`);
  for (const [name, { added, removed }] of files) {
    const hits = [...added].filter(s => all.includes(loose(s))), old = [...removed].filter(s => all.includes(loose(s)));
    const gone = [...added].filter(s => !hits.includes(s));
    let verdict;
    if (!added.size) verdict = old.length ? `UNSURE  only removals, and "${old[0]}" is still in the page (another file may also use it)` : 'ok      only removals or logic; nothing distinctive to look for';
    else if (hits.length === added.size) verdict = `ok      all ${added.size} new strings are in the page`;
    else if (hits.length) verdict = `partly  ${hits.length} of ${added.size} new strings found; missing "${gone.slice(0, 3).join('", "')}"`;
    else if (old.length) { verdict = `STALE   the page still has the old text ("${old[0]}") and none of the new ("${gone[0]}")`; missing++; }
    else { verdict = `ABSENT  none of its new strings reached this page ("${gone.slice(0, 2).join('", "')}")`; missing++; }
    console.log(`  ${verdict}\n          ${name}`);
  }
  if (missing) console.log(`\nThe browser is not running this edit. Check, in order: is ${new URL(page.url ?? url, 'http://x').host || 'this server'} started from this folder and branch; does it need a rebuild or restart; is another component or route drawing this page${worker ? '; a service worker is registered here and may serve old files' : ''}.`);
  if (worker && !missing) console.log('\nNote: this site registers a service worker, so a returning visitor may still see old files.');
  for (const p of page.problems.slice(0, 3)) console.log(`\npage error: ${p}`);
  return missing ? 4 : 0;
}

/** Runs in the page: the computed value, and which single properties each name sets, with logical names such as margin-inline turned into sides. */
function longhands(selector, index, property, names) {
  const el = document.querySelectorAll(selector)[index], now = getComputedStyle(el), scratch = document.createElement('i').style;
  const [start, end] = now.direction === 'rtl' ? ['right', 'left'] : ['left', 'right'], side = { start, end }, edge = { start: 'top', end: 'bottom' };
  const physical = l => !now.writingMode.startsWith('horizontal') || l.startsWith('--') ? l : l
    .replace(/^border-(start|end)-(start|end)-radius$/, (_, b, i) => `border-${edge[b]}-${side[i]}-radius`)
    .replace(/^(min-|max-)?inline-size$/, '$1width').replace(/^(min-|max-)?block-size$/, '$1height')
    .replace(/inline-(start|end)/, (_, i) => side[i]).replace(/block-(start|end)/, (_, b) => edge[b]).replace(/^inset-/, '');
  const expand = name => { if (name.startsWith('--')) return [name]; scratch.cssText = ''; scratch.setProperty(name, 'initial'); return [...new Set([...scratch].map(physical))]; };
  return { value: now.getPropertyValue(property).trim(), parts: Object.fromEntries(names.map(n => [n, expand(n)])) };
}

async function why(browser, url, selector, property, args) {
  const { page } = await open(browser, url, args);
  const found = await page.eval(s => [...document.querySelectorAll(s)].map(el => {
    const r = el.getBoundingClientRect();
    return { box: [r.x, r.y, r.width, r.height].map(Math.round), seen: r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden', text: el.textContent.trim().slice(0, 40) };
  }), selector);
  if (!found.length) { console.log(`Nothing on the page matches "${selector}". The element is missing or its name is different here.`); return 4; }
  const index = Math.max(0, found.findIndex(f => f.seen));
  const { box, text } = found[index];
  console.log(`${selector}  ${box[2]}x${box[3]} at ${box[0]},${box[1]}${text ? `  "${text}"` : ''}`);
  if (found.length > 1) console.log(`${found.length} elements match, ${found.filter(f => f.seen).length} visible. Showing number ${index + 1}; make sure it is the one the user means.`);
  if (!found[index].seen) console.log('No match is visible: size 0 or hidden.');
  if (!property) return 0;

  const sheets = new Map();
  page.on('CSS.styleSheetAdded', ({ header }) => sheets.set(header.styleSheetId, header));
  await page.cdp('DOM.enable');
  await page.cdp('CSS.enable');
  const { root } = await page.cdp('DOM.getDocument');
  const { nodeIds } = await page.cdp('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
  const nodeId = nodeIds[index];
  const styles = await page.cdp('CSS.getMatchedStylesForNode', { nodeId });
  const rules = [...(styles.matchedCSSRules ?? []).map(m => m.rule.style), styles.inlineStyle];
  const names = new Set([property, ...rules.flatMap(style => (style?.cssProperties ?? []).map(p => p.name))]);
  const { value, parts } = await page.eval(longhands, selector, index, property, [...names]);
  const wanted = parts[property];
  if (!wanted.length) throw new Fail(`"${property}" is not a CSS property.`, 2);
  console.log(`${property}: ${value || '(not set)'}\n`);

  const claims = [];
  const claim = (style, where, order) => (style?.cssProperties ?? []).forEach((p, i) => {
    const sets = p.name === 'all' && !property.startsWith('--') ? wanted : (parts[p.name] ?? []).filter(l => wanted.includes(l));
    if (sets.length && p.range && !p.disabled && p.parsedOk !== false) claims.push({ text: `${p.name}: ${p.value}`.replace(/\s*!important/, ''), important: Boolean(p.important), where, order: order + i / 1e4, sets });
  });
  const place = rule => {
    const sheet = sheets.get(rule.styleSheetId), line = rule.style.range ? rule.style.range.startLine + 1 : '?';
    const file = !sheet?.sourceURL ? 'a <style> tag' : sheet.isInline ? 'a <style> tag' : new URL(sheet.sourceURL).pathname.slice(-70);
    const layer = rule.layers?.length ? ` @layer ${rule.layers.map(l => l.text).join('.')}` : '', media = rule.media?.length ? ` @media ${rule.media[0].text}` : '';
    return `${rule.selectorList.text.slice(0, 90)}  (${rule.origin === 'user-agent' ? 'browser default' : `${file}:${line}`}${layer}${media})`;
  };
  (styles.matchedCSSRules ?? []).forEach(({ rule }, i) => claim(rule.style, place(rule), i));
  claim(styles.inlineStyle, 'inline style attribute (often set by script)', 1e6);
  const running = await page.eval((s, i, p) => document.querySelectorAll(s)[i].getAnimations().some(a => a.effect.getKeyframes().some(k => p.replace(/-(\w)/g, (_, c) => c.toUpperCase()) in k)), selector, index, property);
  if (running) console.log('wins    a running animation or transition, over everything below');
  claims.sort((a, b) => b.important - a.important || b.order - a.order);
  // A shorthand such as padding can have a different winner on each side, so every side is settled on its own.
  const taken = new Set();
  for (const c of claims) { c.won = c.sets.filter(l => !taken.has(l)); c.won.forEach(l => taken.add(l)); }
  for (const c of claims.slice(0, 8)) console.log(`${c.won.length && !running ? 'wins   ' : 'loses  '} ${c.text}${c.important ? ' !important' : ''}${c.won.length && c.won.length < wanted.length && !running ? `   (only ${c.won.slice(0, 4).join(', ')}${c.won.length > 4 ? '...' : ''})` : ''}\n          ${c.where}`);
  if (!claims.length && !running) console.log('No rule sets it on this element: the value is inherited, default, or decided by layout around it.');
  if (/^(width|height|min-|max-|top|left|right|bottom|margin)/.test(property)) {
    const chain = await page.eval((s, i) => { const out = []; for (let e = document.querySelectorAll(s)[i].parentElement; e && out.length < 4; e = e.parentElement) { const c = getComputedStyle(e), r = e.getBoundingClientRect(); out.push(`${e.localName}${e.id ? `#${e.id}` : ''}${e.classList[0] ? `.${e.classList[0]}` : ''}  ${Math.round(r.width)}x${Math.round(r.height)} display:${c.display} overflow:${c.overflow} padding:${c.padding}`); } return out; }, selector, index);
    console.log(`\nParents, nearest first:\n  ${chain.join('\n  ')}`);
  }
  return 0;
}

async function shot(browser, url, selector, args) {
  const { page } = await open(browser, url, args);
  let clip;
  if (selector) {
    clip = await page.eval(s => { const el = document.querySelector(s); if (!el) return null; el.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = el.getBoundingClientRect(); return { x: Math.max(0, r.x - 24), y: Math.max(0, r.y - 24), width: r.width + 48, height: r.height + 48 }; }, selector);
    if (!clip) throw new Fail(`Nothing matches "${selector}".`, 4);
  }
  const out = args.out ?? join(tmpdir(), `proof-${process.pid}.png`);
  writeFileSync(out, await page.shot({ clip }));
  console.log(out);
  return 0;
}

if (import.meta.main ?? process.argv[1]?.endsWith('proof.mjs')) await main(HELP, [], async args => {
  const [verb, url, selector, property] = args._;
  if (!['served', 'why', 'shot'].includes(verb)) throw new Fail(`Unknown command "${verb}". Use served, why, or shot.`, 2);
  if (!url || (verb === 'why' && !selector)) throw new Fail(`${verb} needs ${url ? 'a selector' : 'a URL'}.`, 2);
  const browser = await launch();
  try {
    return await (verb === 'served' ? served(browser, url, args) : verb === 'why' ? why(browser, url, selector, property, args) : shot(browser, url, selector, args));
  } finally { browser.close(); }
});
