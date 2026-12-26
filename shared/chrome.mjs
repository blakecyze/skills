// Drives an installed Chromium browser over the DevTools protocol.
// Needs Node 22 and any Chromium browser. Installs nothing.
// Copied into each skill that uses it by scripts/sync-shared.mjs: edit shared/chrome.mjs only.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export class Fail extends Error {
  constructor(message, code = 1) { super(message); this.code = code; }
}

export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const mac = ['Google Chrome', 'Chromium', 'Brave Browser', 'Microsoft Edge', 'Arc']
    .map(n => `/Applications/${n}.app/Contents/MacOS/${n}`);
  const linux = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'brave-browser', 'microsoft-edge']
    .flatMap(n => [`/usr/bin/${n}`, `/usr/local/bin/${n}`, `/snap/bin/${n}`]);
  const win = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).flatMap(d => [join(d, 'Google/Chrome/Application/chrome.exe'), join(d, 'Microsoft/Edge/Application/msedge.exe')]);
  const found = [...mac, ...linux, ...win].find(existsSync) || playwrightChrome();
  if (!found) throw new Fail('No Chromium browser found. Install Chrome, or set CHROME_PATH to a Chromium binary.', 3);
  return found;
}

function playwrightChrome() {
  for (const root of [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root).filter(d => /^chromium-/.test(d)).sort().reverse()) {
      const hit = ['chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux/chrome', 'chrome-linux64/chrome',
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing']
        .map(p => join(root, dir, p)).find(existsSync);
      if (hit) return hit;
    }
  }
}

/** Accepts a URL, a bare localhost:port, or a path to a local file. */
export function toUrl(target) {
  if (/^(https?|file|data|about):/.test(target)) return target;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(target)) return `http://${target}`;
  const path = resolve(target);
  if (!existsSync(path)) throw new Fail(`Not a URL or an existing file: ${target}`, 2);
  return pathToFileURL(path).href;
}

export async function launch({ args = [] } = {}) {
  if (typeof WebSocket === 'undefined') throw new Fail('Needs Node 22 or later (built-in WebSocket).', 3);
  const profile = mkdtempSync(join(tmpdir(), 'skill-chrome-'));
  const child = spawn(findChrome(), [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--mute-audio',
    '--hide-scrollbars', '--force-color-profile=srgb', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...args, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let gone = false;
  const cleanup = () => {
    if (gone) return;
    gone = true;
    child.kill('SIGKILL');
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch { /* the OS clears its temp folder */ }
  };
  process.once('exit', cleanup);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { cleanup(); process.exit(130); });

  const endpoint = await new Promise((ok, no) => {
    let log = '';
    const timer = setTimeout(() => no(new Fail(`The browser did not start in 20 s.\n${log.slice(-400)}`)), 20000);
    child.stderr.on('data', chunk => {
      log += chunk;
      const hit = log.match(/DevTools listening on (ws:\S+)/);
      if (hit) { clearTimeout(timer); ok(hit[1]); }
    });
    child.once('error', error => { clearTimeout(timer); no(new Fail(`Could not start the browser: ${error.message}`, 3)); });
    child.once('exit', code => { clearTimeout(timer); no(new Fail(`The browser exited early (${code}).\n${log.slice(-400)}`)); });
  });

  const socket = new WebSocket(endpoint);
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = () => no(new Fail('Could not connect to the browser.')); });
  const waiting = new Map();
  const listeners = new Set();
  let nextId = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const { ok, no, method, timer } = waiting.get(message.id) ?? {};
      waiting.delete(message.id);
      clearTimeout(timer);
      if (message.error) no?.(new Fail(`${method}: ${message.error.message}`)); else ok?.(message.result);
    } else for (const listener of [...listeners]) listener(message);
  };
  socket.onclose = () => { for (const { no } of waiting.values()) no(new Fail('The browser closed unexpectedly.')); };
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
    const id = ++nextId;
    // A browser that stops answering ends in an error that names the request, never in a tool that hangs.
    const timer = setTimeout(() => { waiting.delete(id); no(new Fail(`The browser gave no answer to ${method} in 3 minutes.`)); }, 180000).unref();
    waiting.set(id, { ok, no, method, timer });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return {
    send, listeners,
    page: options => openPage({ send, listeners }, options),
    close() { socket.onclose = null; socket.close(); cleanup(); },
  };
}

async function openPage({ send, listeners }, { width = 1280, height = 800, dpr = 1, mobile = false, theme, reducedMotion = false, clock = false } = {}) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  const problems = [];
  let guarded = false;
  const on = (method, handler) => {
    const listener = message => { if (message.sessionId === sessionId && message.method === method) handler(message.params); };
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => problems.push(d.exception?.description?.split('\n')[0] ?? d.text));
  on('Page.javascriptDialogOpening', () => cdp('Page.handleJavaScriptDialog', { accept: !guarded }));
  await Promise.all([cdp('Page.enable'), cdp('Runtime.enable')]);

  const page = {
    cdp, on, problems, width, height, dpr, blocked: new Set(),
    /** From here on the page should not be able to change data on its server: it stays put, writes fail, sockets go quiet, and "Are you sure?" gets a no. */
    async guard() {
      guarded = true;
      on('Fetch.requestPaused', ({ requestId, request, resourceType, frameId }) => {
        const reads = /^(GET|HEAD|OPTIONS)$/i.test(request.method), leaves = resourceType === 'Document' && frameId === targetId;
        if (!reads || leaves) page.blocked.add(`${request.method} ${request.url.replace(/^\w+:\/\/[^/]*/, '').split('?')[0]}`);
        // An empty 204 leaves the page where it is, whether a form or a link tried to move it.
        (leaves ? cdp('Fetch.fulfillRequest', { requestId, responseCode: 204 }) : reads ? cdp('Fetch.continueRequest', { requestId }) : cdp('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })).catch(() => { /* the page has closed */ });
      });
      await cdp('Network.enable');
      await cdp('Network.setBypassServiceWorker', { bypass: true });
      await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
      await page.eval(() => { WebSocket.prototype.send = () => {}; });
    },
    async size(w, h, scale = page.dpr) {
      Object.assign(page, { width: w, height: h, dpr: scale });
      await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: scale, mobile });
    },
    async media({ theme, reducedMotion } = {}) {
      await cdp('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-color-scheme', value: theme ?? '' },
        { name: 'prefers-reduced-motion', value: reducedMotion ? 'reduce' : '' },
      ] });
    },
    async goto(target, { settle = 300, timeout = 30000 } = {}) {
      const url = toUrl(target);
      let off;
      const loaded = new Promise((ok, no) => {
        off = on('Page.loadEventFired', ok);
        setTimeout(() => no(new Fail(`${url} did not finish loading in ${timeout / 1000} s.`)), timeout).unref();
      });
      loaded.catch(() => {});
      const { errorText } = await cdp('Page.navigate', { url });
      if (errorText) throw new Fail(`Could not open ${url}: ${errorText}`);
      await loaded.finally(off);
      // Browsers block module scripts on file:// pages, so the page would look fine and do nothing.
      if (url.startsWith('file:') && await page.eval(() => !!document.querySelector('script[type=module][src]'))) {
        throw new Fail('This page loads JavaScript modules, which browsers do not run from disk. Serve its folder (python3 -m http.server) and use the http://localhost address.');
      }
      await page.eval(async ms => { await document.fonts?.ready; await new Promise(r => setTimeout(r, ms)); }, settle);
    },
    /** Runs a function in the page. Arguments and result must be JSON. */
    async eval(fn, ...args) {
      const { result, exceptionDetails: bad } = await cdp('Runtime.evaluate', {
        expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true,
      });
      if (bad) throw new Fail(`In the page: ${bad.exception?.description ?? bad.text}`);
      return result.value;
    },
    async shot({ clip, format = 'png', quality, full = false, fast = format === 'png' && !full } = {}) {
      const params = { format, quality, captureBeyondViewport: full, clip: clip && { scale: 1, ...clip }, optimizeForSpeed: fast };
      // With several pages open, Chrome on Linux can leave one behind the others waiting for a frame that never comes. Bring it forward and ask again.
      for (let tries = 0; ; tries++) {
        const asked = cdp('Page.captureScreenshot', params);
        if (tries === 3) return Buffer.from((await asked).data, 'base64');
        let timer;
        const late = new Promise(ok => { timer = setTimeout(ok, 15000); });
        const answer = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
        if (answer) return Buffer.from(answer.data, 'base64');
        asked.catch(() => {});
        await cdp('Page.bringToFront');
      }
    },
    mouse: (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'none', pointerType: 'mouse', ...extra }),
    close: () => send('Target.closeTarget', { targetId }),
  };
  await page.size(width, height, dpr);
  await page.media({ theme, reducedMotion });
  if (clock) await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${clockShim})()` });
  return page;
}

/**
 * Runs inside the page. Real time until __clock.freeze(); after that, timers, requestAnimationFrame, Date, CSS
 * transitions, CSS animations, Web Animations and videos advance only when __clock.step(ms) is called.
 * That makes any animation capturable at an exact time, however slow the capture is.
 */
function clockShim() {
  const real = {
    raf: requestAnimationFrame.bind(window), caf: cancelAnimationFrame.bind(window), now: performance.now.bind(performance), Date,
    set: setTimeout.bind(window), clear: clearTimeout.bind(window),
  };
  const epoch = real.Date.now() - real.now();
  let frozen = false, now = 0, ids = 1e6;
  const time = () => (frozen ? now : real.now());
  const frames = new Map(), timers = new Map(), started = new WeakMap(), done = new WeakSet();

  const fire = (id) => {
    const t = timers.get(id);
    if (!t) return;
    if (t.every === null) timers.delete(id); else { t.due += Math.max(t.every, 1); if (!frozen) arm(id, t); }
    typeof t.fn === 'function' ? t.fn(...t.args) : (0, eval)(t.fn);
  };
  const arm = (id, t) => { t.handle = real.set(() => fire(id), Math.max(0, t.due - time())); };
  const add = (fn, ms, every, args) => {
    const id = ++ids, t = { fn, args, every, due: time() + (Number(ms) || 0) };
    timers.set(id, t);
    if (!frozen) arm(id, t);
    return id;
  };
  const drop = id => { real.clear(timers.get(id)?.handle); timers.delete(id); };
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, null, args);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, Number(ms) || 0, args);
  window.clearTimeout = window.clearInterval = drop;

  const pump = () => { if (!frozen) runFrames(); };
  const runFrames = () => { const batch = [...frames.values()]; frames.clear(); for (const fn of batch) fn(time()); };
  window.requestAnimationFrame = fn => { if (!frozen && !frames.size) real.raf(pump); frames.set(++ids, fn); return ids; };
  window.cancelAnimationFrame = id => frames.delete(id);
  performance.now = time;
  window.Date = class extends real.Date {
    constructor(...a) { a.length ? super(...a) : super(epoch + time()); }
    static now() { return Math.round(epoch + time()); }
  };

  const adopt = () => {
    for (const a of document.getAnimations()) {
      if (started.has(a) || done.has(a) || !(a.timeline instanceof DocumentTimeline)) continue;
      if (a.playState === 'paused') { done.add(a); continue; }
      started.set(a, now - (Number(a.currentTime) || 0) / (a.playbackRate || 1));
      a.pause();
    }
  };
  const seek = () => {
    for (const a of document.getAnimations()) {
      if (!started.has(a)) continue;
      const at = (now - started.get(a)) * a.playbackRate, end = a.effect?.getComputedTiming().endTime ?? Infinity;
      if (at >= end) { started.delete(a); done.add(a); try { a.finish(); } catch { a.currentTime = end; } } else a.currentTime = at;
    }
  };
  // Finished animations report their events on a real frame, so let two pass.
  const settle = () => new Promise(ok => real.raf(() => real.raf(ok)));

  window.__clock = {
    now: () => now,
    freeze() {
      now = real.now(); frozen = true;
      for (const t of timers.values()) real.clear(t.handle);
      adopt();
    },
    /** Picks up animations an input event just started, so they begin at this instant. */
    async sync() { await settle(); for (const a of document.getAnimations()) if (!started.has(a) && !done.has(a) && a.playState !== 'paused' && a.timeline instanceof DocumentTimeline) { a.pause(); a.currentTime = 0; started.set(a, now); } },
    async step(ms) {
      const target = now + ms;
      for (let guard = 0; guard < 5000; guard++) {
        const next = [...timers].filter(([, t]) => t.due <= target).sort((a, b) => a[1].due - b[1].due)[0];
        if (!next) break;
        now = Math.max(now, next[1].due);
        fire(next[0]);
      }
      now = target;
      runFrames();
      seek();
      await Promise.all([...document.querySelectorAll('video')].map(v => new Promise(ok => {
        if (v.readyState < 2 || (v.paused && !v.dataset.clock)) return ok();
        if (!v.dataset.clock) { v.dataset.clock = now - v.currentTime * 1000; v.pause(); }
        const at = (now - v.dataset.clock) / 1000;
        v.currentTime = v.loop && v.duration ? at % v.duration : Math.min(at, v.duration || at);
        v.addEventListener('seeked', ok, { once: true });
        real.set(ok, 250);
      })));
      await window.__clock.sync();
    },
  };
}

/** Parses "click .btn; wait 200; leave" into steps. A selector may contain anything but a semicolon. */
export function parseActions(text = '') {
  const known = { click: 1, hover: 1, press: 1, type: 1, focus: 1, wait: 1, scroll: 1, leave: 0, down: 1, up: 0 };
  return text.split(';').map(s => s.trim()).filter(Boolean).map(s => {
    const [, verb, rest = ''] = s.match(/^(\w+)\s*(.*)$/) ?? [];
    if (!(verb in known)) throw new Fail(`Unknown action "${s}". Use: ${Object.keys(known).join(', ')}.`, 2);
    if (known[verb] && !rest) throw new Fail(`"${verb}" needs a value.`, 2);
    return { verb, rest };
  });
}

export async function centre(page, selector) {
  const box = await page.eval(s => {
    const el = document.querySelector(s);
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, selector);
  if (!box) throw new Fail(`Nothing matches "${selector}".`, 2);
  if (!box.w || !box.h) throw new Fail(`"${selector}" has no size, so it cannot be used.`, 2);
  return { ...box, cx: box.x + box.w / 2, cy: box.y + box.h / 2 };
}

const KEYS = { Enter: ['\r', 13], Escape: ['', 27], Tab: ['', 9], ArrowDown: ['', 40], ArrowUp: ['', 38], ArrowLeft: ['', 37], ArrowRight: ['', 39], Space: [' ', 32], Backspace: ['', 8] };

/** Performs one input step. Waiting is the caller's job, because only the caller knows which clock is running. */
export async function act(page, { verb, rest }) {
  if (verb === 'click' || verb === 'hover' || verb === 'down') {
    const { cx, cy } = await centre(page, rest);
    page.at = [cx, cy];
    await page.mouse('mouseMoved', cx, cy);
    if (verb !== 'hover') await page.mouse('mousePressed', cx, cy, { button: 'left', clickCount: 1 });
    if (verb === 'click') await page.mouse('mouseReleased', cx, cy, { button: 'left', clickCount: 1 });
  } else if (verb === 'up') await page.mouse('mouseReleased', ...(page.at ?? [0, 0]), { button: 'left', clickCount: 1 });
  else if (verb === 'leave') await page.mouse('mouseMoved', 0, 0);
  else if (verb === 'focus') await page.eval(s => document.querySelector(s)?.focus({ focusVisible: true }), rest);
  else if (verb === 'type') await page.cdp('Input.insertText', { text: rest });
  else if (verb === 'scroll') await page.eval(y => scrollBy({ top: Number(y), behavior: 'instant' }), rest);
  else if (verb === 'press') {
    const [text, code] = KEYS[rest] ?? [rest, rest.toUpperCase().charCodeAt(0)];
    const key = { key: rest === 'Space' ? ' ' : rest, code: rest, windowsVirtualKeyCode: code };
    await page.cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text: text || undefined, ...key });
    await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }
}

/** Minimal flag parser: positionals, --flag value, --flag=value, and boolean flags named in `bools`. */
export function parseArgs(argv, bools = []) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const [, name, inline] = argv[i].match(/^--([\w-]+)(?:=([\s\S]*))?$/) ?? [];
    if (!name) args._.push(argv[i]);
    else if (inline !== undefined) args[name] = inline;
    else if (bools.includes(name)) args[name] = true;
    else if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Fail(`--${name} needs a value.`, 2);
    else args[name] = argv[++i];
  }
  return args;
}

/** Runs a command, printing a clean message and the right exit code on failure. */
export async function main(help, bools, run) {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(help); process.exit(argv.length ? 0 : 2); }
  try {
    process.exitCode = (await run(parseArgs(argv, bools))) ?? 0;
  } catch (error) {
    console.error(error instanceof Fail ? `error: ${error.message}` : error.stack);
    process.exitCode = error.code > 0 && error.code < 100 ? error.code : 1;
  }
}

/** Renders HTML to a PNG in the same browser. Used for contact sheets and annotated screenshots. */
export async function renderHtml(browser, html, { width = 1200, height = 400, dpr = 1 } = {}) {
  const page = await browser.page({ width, height, dpr });
  const { frameTree } = await page.cdp('Page.getFrameTree');
  await page.cdp('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
  const h = await page.eval(async () => {
    await Promise.all([...document.images].map(i => i.decode().catch(() => {})));
    return Math.ceil(document.documentElement.getBoundingClientRect().height);
  });
  await page.size(width, h, dpr);
  const png = await page.shot();
  await page.close();
  return png;
}

export const dataUrl = (buffer, type = 'image/png') => `data:${type};base64,${buffer.toString('base64')}`;
export const escapeHtml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
