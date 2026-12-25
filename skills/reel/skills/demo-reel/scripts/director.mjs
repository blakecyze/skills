// Plays a storyboard on a frozen clock and films every frame: choreography, camera, page timing, and the log the check reads.

import { writeFileSync } from 'node:fs';
import { Fail, toUrl } from './chrome.mjs';
import { inPage } from './inpage.mjs';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const real = ms => new Promise(ok => setTimeout(ok, ms));
/** Minimum jerk: the speed profile of an unhurried human reach. Starts and stops with no snap. */
export const ease = t => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (10 + t * (6 * t - 15)));

/** Repeatable randomness, so the same storyboard gives the same clip. */
export function dice(seed = 7) { let s = seed; return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; }; }

/** Points for one reach, one per frame: a slight bow, then a short correction onto the target. Never overshoots. */
export function reach(from, to, width, dt, random, speed = 1) {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]], far = Math.hypot(dx, dy);
  if (far < 0.5) return [];
  const T = clamp(260 + 150 * Math.log2(far / Math.max(width, 8) + 1), 320, 1300) / speed;
  const bow = Math.min(far * 0.07, 46) * (0.7 + 0.3 * random()) * (dx >= 0 ? 1 : -1);
  const last = Math.min(far * 0.03, 8) / far, lag = T * 0.78, settle = T * 0.32;
  return Array.from({ length: Math.ceil((lag + settle) / dt) }, (_, i) => {
    const t = (i + 1) * dt, p = (1 - last) * ease(t / T) + last * ease((t - lag) / settle), b = bow * 4 * p * (1 - p) / far;
    return [from[0] + dx * p + dy * b, from[1] + dy * p - dx * b];
  });
}

/** Two critically damped followers in series: eases in as well as out, cannot overshoot, and can be redirected mid-move. */
export function follower(at) {
  const stage = [{ x: [...at], v: at.map(() => 0) }, { x: [...at], v: at.map(() => 0) }];
  return {
    get at() { return stage[1].x; },
    set(p) { for (const s of stage) { s.x = [...p]; s.v = p.map(() => 0); } },
    step(goal, dt, omega) {
      let to = goal;
      for (const s of stage) {
        const e = Math.exp(-omega * dt);
        s.x = s.x.map((x, i) => { const d = x - to[i], c = (s.v[i] + omega * d) * dt; s.v[i] = (s.v[i] - omega * c) * e; return to[i] + (d + c) * e; });
        to = s.x;
      }
    },
  };
}

const KEYS = { Enter: ['\r', 13, '↩'], Escape: ['', 27, 'esc'], Tab: ['', 9, '⇥'], ArrowDown: ['', 40, '↓'], ArrowUp: ['', 38, '↑'], ArrowLeft: ['', 37, '←'], ArrowRight: ['', 39, '→'], Space: [' ', 32, 'space'], Backspace: ['', 8, '⌫'], Delete: ['', 46, '⌦'], Home: ['', 36, 'home'], End: ['', 35, 'end'] };
const MODS = { Alt: [1, '⌥'], Control: [2, '⌃'], Ctrl: [2, '⌃'], Meta: [4, '⌘'], Cmd: [4, '⌘'], Shift: [8, '⇧'] };

/** Splits "Meta+K". Throws on a key that does not exist, because the browser would type its name instead. */
export function chord(combo) {
  const parts = combo.split(/(?<=.)\+/), name = parts.pop(), bad = parts.find(p => !MODS[p]) ?? (name.length > 1 && !KEYS[name] ? name : null);
  if (bad) throw new Fail(`"${bad}" is not a key. Use one character or ${Object.keys(KEYS).join(', ')}, with ${Object.keys(MODS).join(', ')} in front.`, 2);
  return { name, mods: parts };
}

export async function film(browser, story, look, studio, { shotDir }) {
  const { fps, k, S, dpr, view: [vw, vh], card, W, H } = look, dt = 1000 / fps, random = dice();
  const page = await browser.page({ width: vw, height: vh, dpr, theme: story.theme, mobile: !!story.touch, clock: true });
  await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})(${JSON.stringify(story.hide ?? [])})` });

  // ---- The network never appears on film: the clock waits for it.
  const open = new Map(), net = { loading: false, held: 0 };
  const { frameTree } = await page.cdp('Page.getFrameTree');
  const mainFrame = frameTree.frame.id;
  await page.cdp('Network.enable');
  page.on('Network.requestWillBeSent', e => {
    if (e.type === 'Document' && e.frameId === mainFrame) net.loading = true;
    if (!/EventSource|WebSocket|Media|Ping|Other/.test(e.type) && !e.request.url.startsWith('data:')) open.set(e.requestId, true);
  });
  page.on('Network.responseReceived', e => { if (/event-stream/.test(e.response.mimeType)) open.delete(e.requestId); });
  for (const end of ['loadingFinished', 'loadingFailed']) page.on(`Network.${end}`, e => open.delete(e.requestId));
  page.on('Page.frameStoppedLoading', e => { if (e.frameId === mainFrame) net.loading = false; });

  const inside = (call, ...a) => page.eval(`(c, a) => window.__reel[c](...a)`, call, a);
  const hold = async () => {
    const since = performance.now();
    while (open.size && performance.now() - since < 5000) await real(4);
    open.clear();
    net.held += performance.now() - since;
  };
  const load = async settle => {
    const since = performance.now();
    for (;;) {
      try { await page.eval(async () => { await window.__clock?.step(0); }); } catch { /* between documents */ }
      if (!net.loading && !open.size) break;
      if (performance.now() - since > 20000) { if (net.loading) throw new Fail('The page did not finish loading in 20 s.'); open.clear(); break; }
      await real(12);
    }
    await page.eval(async () => { await document.fonts.ready; });
    for (let t = 0; t < settle; t += 40) { await inside('tick', 40, -9, -9, true); await hold(); }
    generation++;
    const wide = await page.eval(() => (visualViewport.scale < 0.98 ? document.documentElement.scrollWidth : 0));
    if (wide) throw new Fail(`This page is ${wide} px wide on a ${vw} px phone, so a phone zooms it out. It is not ready to be filmed with "touch".`, 2);
  };
  const go = async (url, settle) => {
    net.loading = true;
    const { errorText } = await page.cdp('Page.navigate', { url: toUrl(url) });
    if (errorText) throw new Fail(`Could not open ${url}: ${errorText}`);
    await load(settle);
  };

  // ---- State
  let n = 0, filming = false, generation = 0, signals = 0, focus = 0, doing = 'open';
  const log = { frames: [], steps: [], found: [], cuts: [] };
  const say = (text, level = 'problem') => { if (!log.found.some(f => f.text === text)) log.found.push({ level, text }); };
  // No pointer in a clip that never uses one, and none over an opening animation until it is needed.
  const idle = story.touch || story.entrance || !story.steps.some(s => s.move || s.hover || s.click || s.drag || s.into);
  const home = story.start ?? [vw * 0.62, vh * 0.74];
  const cursor = { at: home, press: 0, alpha: idle ? 0 : 1, show: !idle, kind: 'arrow', seen: 'arrow', since: 0 };
  // A new window would take the foreground and stop this page from painting.
  page.on('Page.windowOpen', async ({ url }) => {
    if (filming) say(`${doing}: opens a new window (${url}), which is not filmed. Use "cut" instead`);
    for (let i = 0; i < 40; i++, await real(25)) {
      const popups = (await browser.send('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.openerFrameId === mainFrame);
      if (popups.length) { await Promise.all(popups.map(t => browser.send('Target.closeTarget', { targetId: t.targetId }))); break; }
    }
    await page.cdp('Page.bringToFront');
  });
  let dest = null, caret = { on: true, typing: false }, words = null, fade = null;

  // ---- Camera: the world is the output at rest; a view is [centre x, centre y, width].
  const rest = [W / 2, H / 2, W];
  let goal = rest, omega = 10;
  const eye = follower(rest);
  const inWorld = ([x, y]) => [card.x + x * k, card.y + y * k];
  const steer = () => {
    let [cx, cy, w] = goal, h = w * H / W;
    if (dest && w < W * 0.98) {
      const [x, y] = inWorld(dest), mx = w * 0.32, my = h * 0.32;
      cx = clamp(cx, x - mx, x + mx); cy = clamp(cy, y - my, y + my);
    }
    goal = [clamp(cx, w / 2, W - w / 2), clamp(cy, h / 2, H - h / 2), w];
  };
  const camera = () => { const [cx, cy, w] = eye.at; return { x: cx - w / 2, y: cy - w * H / W / 2, z: W / w }; };
  const settled = () => Math.abs(eye.at[2] - goal[2]) < W * 0.012 && Math.hypot(eye.at[0] - goal[0], eye.at[1] - goal[1]) < W * 0.012;
  const zoomTo = r => {
    const margin = 0.14, z = clamp(Math.min(W * (1 - margin * 2) / (r.w * k), H * (1 - margin * 2) / (r.h * k)), 1, look.maxZoom);
    const [cx, cy] = inWorld([r.x + r.w / 2, r.y + r.h / 2]);
    return [cx, cy, W / z];
  };
  /** The part of the page the camera can see, on a 20 px grid so every capture lands on whole device pixels. */
  const region = ({ x, y, z }) => {
    const lo = (v, max) => clamp(Math.floor((v - 10) / 20) * 20, 0, max - 20), hi = (v, max) => clamp(Math.ceil((v + 10) / 20) * 20, 20, max);
    const x0 = lo((x - card.x) / k, vw), y0 = lo((y - card.y) / k, vh), x1 = hi((x + W / z - card.x) / k, vw), y1 = hi((y + H / z - card.y) / k, vh);
    return (x1 - x0) * (y1 - y0) > vw * vh * 0.7 ? [0, 0, vw, vh] : [x0, y0, x1 - x0, y1 - y0];
  };

  const alive = job => { let timer; return Promise.race([job, new Promise((_, no) => { timer = setTimeout(() => no(new Fail(`The page stopped responding (${doing}).`)), 20000); })]).finally(() => clearTimeout(timer)); };
  const tick = async ms => {
    try { return await alive(inside('tick', ms, ...cursor.at, caret.on)); } catch (error) {
      if (!/context|navigat|undefined/i.test(error.message)) throw error;
      await load(0);
      return inside('tick', ms, ...cursor.at, caret.on);
    }
  };

  /** One frame: move the pointer, advance the page, wait for anything it asked for, then photograph and draw it. */
  async function frame() {
    // A finger only touches the page while it is down.
    if (page.sent !== String(cursor.at) && (held || !story.touch)) { page.sent = String(cursor.at); page.mouse('mouseMoved', ...cursor.at, held ? { button: 'left', buttons: 1 } : {}).catch(() => {}); }
    let seen = await tick(filming ? dt : 40);
    if (net.loading) { await load(0); seen = await tick(0); }
    if (open.size) { await hold(); seen = await tick(0); }
    ({ signals, focus } = seen);
    if (!filming) return;
    n++;
    // The caret stays solid while typing and otherwise blinks on film time.
    caret.on = caret.typing || Math.floor(n * dt / 530) % 2 === 0;
    const want = story.touch ? 'touch' : story.cursor && story.cursor !== 'auto' ? story.cursor : /pointer|grab/.test(seen.cursor) ? 'hand' : /text/.test(seen.cursor) ? 'text' : 'arrow';
    if (want !== cursor.seen) { cursor.seen = want; cursor.since = n; }
    if (n - cursor.since >= 60 / dt) cursor.kind = want;
    cursor.alpha = clamp(cursor.alpha + (cursor.show ? 1 : -1) * dt / 140, 0, 1);
    if (words) words.alpha = clamp(words.alpha + (n * dt < words.until ? 1 : -1) * dt / 240, 0, 1);
    eye.step(goal, dt / 1000, omega);
    const cam = camera(), [wx, wy] = inWorld(cursor.at), x = (wx - cam.x) * cam.z, y = (wy - cam.y) * cam.z, visible = cursor.alpha > 0 && story.cursor !== 'none' && seen.cursor !== 'none';
    const r = region(cam), full = r[2] === vw && r[3] === vh;
    // A clip is measured from the top of the document, not of the window.
    const png = await alive(page.shot(full ? {} : { clip: { x: r[0] + seen.scroll[0], y: r[1] + seen.scroll[1], width: r[2], height: r[3] } }));
    await studio.draw(png, {
      region: r, camera: cam, open: n === 1,
      cursor: visible ? { x, y, kind: cursor.kind, size: k * 1.35 * cam.z ** 0.7, press: cursor.press, alpha: ease(cursor.alpha) } : null,
      words: words?.alpha > 0 ? { ...words, alpha: ease(words.alpha) } : null,
      fade: fade && { from: fade.from, alpha: ease(fade.left / fade.of) },
    });
    if (fade && (fade.left -= dt) <= 0) fade = null;
    log.frames.push({ x, y, visible, z: cam.z, acting: !!dest, press: cursor.press });
  }
  const run = async ms => { for (let t = 0; t < ms - dt / 2; t += filming ? dt : 40) await frame(); };

  // ---- Finding things
  const stuck = async text => {
    const file = `${shotDir}/stuck.png`;
    writeFileSync(file, await page.shot());
    throw new Fail(`${text}\n  on screen: ${(await inside('onScreen')).join(' · ') || 'no buttons, links, or fields'}\n  picture: ${file}`, 2);
  };
  const appear = async (s, limit = 3000) => {
    for (let t = 0; ; t += filming ? dt : 40) {
      const r = await inside('target', s);
      if (r?.shown && r.w && r.h) return r;
      if (t > limit) return stuck(r ? `"${s}" exists but is not visible.` : `Nothing matches "${s}" (${doing}).`);
      await frame();
    }
  };
  /** Finds a target, scrolling to it on film when it is off screen, and picks the point a hand would press. */
  const aim = async (step, to) => {
    if (Array.isArray(to)) return { x: to[0], y: to[1], w: 40, h: 40, point: to, name: `${to}` };
    let r = await appear(to);
    if (r.y + r.h / 2 < 0 || r.y + r.h / 2 > vh || r.x + r.w / 2 < 0 || r.x + r.w / 2 > vw) { await scroll(to); r = await inside('target', to); }
    // Low and towards the approach, so the arrow does not cover the label.
    const [fx, fy] = step.at ?? [clamp(0.5 + (cursor.at[0] - (r.press[0] + r.press[1] / 2)) / r.press[1] * 0.12, 0.38, 0.62), 0.74];
    const [x, w] = step.at ? [r.x, r.w] : r.press;
    return { ...r, point: [clamp(x + w * fx, 1, vw - 2), clamp(r.y + r.h * fy, 1, vh - 2)] };
  };
  const travel = async (to, width) => {
    dest = to; steer();
    if (!story.touch) cursor.show = true;
    if (!filming) { cursor.at = to; return frame(); }
    for (const p of reach(cursor.at, to, width, dt, random, story.speed)) { cursor.at = p; await frame(); }
    cursor.at = to;
  };
  const approach = async (step, to) => {
    let r = await aim(step, to);
    await travel(r.point, Math.min(r.w, r.h));
    if (Array.isArray(to)) return r;
    const now = await inside('target', to);
    const left = now && (r.point[0] < now.x || r.point[1] < now.y || r.point[0] > now.x + now.w || r.point[1] > now.y + now.h);
    if (left) { r = await aim(step, to); await travel(r.point, Math.min(r.w, r.h)); }
    const { ok, by } = await inside('hit', to, ...r.point);
    if (!ok) say(`${doing}: the pointer is over ${by}, which covers the target`);
    return { ...r, ...now };
  };
  const scroll = async (to, { ms, in: box } = {}) => {
    if (typeof to === 'string' && !/^(top|bottom)$/.test(to)) await appear(to).catch(e => { if (!/not visible/.test(e.message)) throw e; });
    const far = await inside('planScroll', to, box);
    if (far === null) return stuck(`Nothing matches "${to}".`);
    if (far < 1) return say(`${doing}: there is nothing to scroll`);
    if (!filming) { await inside('scroll', 1); return frame(); }
    const T = ms ?? clamp(650 + far * 0.55, 700, 2400);
    for (let t = dt; t < T + dt; t += dt) { await inside('scroll', ease(t / T)); page.sent = null; await frame(); }
  };

  // ---- Evidence: did the last input change anything a viewer can see?
  let pending = null, held = false;
  const readable = (step, what, font) => { if (font) (step.text ??= []).push({ what, sample: font.text, px: font.px * k * camera().z / S }); };
  const before = async (text, kind) => {
    if (!filming) return;
    if (!n) await frame();
    await studio.mark('before');
    pending = { text, kind, signals, focus, generation, step: log.steps.at(-1) };
  };
  const judge = async () => {
    if (!pending) return;
    const p = pending; pending = null;
    await studio.mark('after');
    const seen = await studio.diff('before', 'after'), moved = p.generation !== generation;
    const did = signals !== p.signals;
    p.step.changed = moved || (seen.count > 0 && (p.kind === 'hover' || did || await inside('silent', seen.box, focus !== p.focus)));
    p.step.after = log.frames.length - 1;
    if (!p.step.changed) say(p.kind === 'hover' ? `${p.text}: the page does not react, so the cursor interacts with nothing`
      : `${p.text}: nothing on screen changed${did ? ' (the page did respond, outside the frame or invisibly)' : p.kind === 'press' || p.kind === 'type' ? ', so the keys do nothing' : ', so the cursor interacts with nothing'}`);
    else if (p.kind !== 'hover') readable(p.step, 'result', await inside('fontIn', seen.box ?? [0, 0, vw, vh]));
  };

  /** Waits for the camera to arrive and for the target's hover transition to finish. */
  const landed = async to => { for (let t = 0; filming && t < 900 && (!settled() || (t < 400 && typeof to === 'string' && await inside('busy', to))); t += dt) await frame(); };

  // ---- Verbs
  const pressAt = async point => {
    for (let t = dt; t < 90; t += dt) { cursor.press = ease(t / 90); await frame(); }
    cursor.press = 1;
    held = true;
    await page.mouse('mousePressed', ...point, { button: 'left', buttons: 1, clickCount: 1 });
    log.steps.at(-1).pressed ??= log.frames.length;
    await run(50);
  };
  const letGo = async () => {
    held = false;
    await page.mouse('mouseReleased', ...cursor.at, { button: 'left', clickCount: 1 });
    if (story.touch) await page.mouse('mouseMoved', -9, -9);
    if (filming) for (let t = dt; t < 190; t += dt) { cursor.press = 1 - ease(t / 190); await frame(); }
    cursor.press = 0;
  };
  const verbs = {
    async wait(step) { typeof step.wait === 'number' ? await run(step.wait) : await appear(step.wait, 10000); },
    async move(step) { await judge(); await approach(step, step.move); },
    async hover(step) {
      await judge(); await before(doing, 'hover');
      const r = await approach(step, step.hover); readable(log.steps.at(-1), 'target', r.font);
      await run(step.hold ?? 600); await judge();
    },
    async click(step) {
      await judge();
      if (story.touch) cursor.alpha = 0;
      const r = await approach(step, step.click);
      if (r.draggable) say(`${doing}: this element is dragged by the browser itself, so a press may start a drag`);
      cursor.show = true;
      // Arrive, rest a moment, let the hover finish and the camera land, then press.
      await run(130);
      await landed(step.click);
      readable(log.steps.at(-1), 'target', r.font);
      await before(doing, 'click');
      await pressAt(r.point); await letGo();
      if (story.touch) cursor.show = false;
      await run(step.hold ?? 450);
      dest = null;
    },
    async drag(step) {
      await judge();
      const r = await approach(step, step.drag);
      if (r.draggable) throw new Fail(`"${step.drag}" uses the browser's own drag and drop, which cannot be filmed. Pointer-based dragging works.`, 2);
      cursor.show = true;
      await run(130); await before(doing, 'drag'); await pressAt(r.point);
      const to = Array.isArray(step.to) ? [r.point[0] + step.to[0], r.point[1] + step.to[1]] : (await aim({}, step.to)).point;
      const keep = cursor.show; await travel(to, 40); cursor.show = keep;
      await run(120); await letGo();
      if (story.touch) cursor.show = false;
      await run(step.hold ?? 450); dest = null;
    },
    async type(step) {
      if (step.into) await verbs.click({ click: step.into, hold: 180, at: step.at });
      const field = await inside('field');
      if (!field.editable) return stuck(`Nothing is ready to receive typing: focus is on ${field.name}. Use "into" or click a field first.`);
      if (!pending) await before(doing, 'type');
      pending && Object.assign(pending, { text: doing, step: log.steps.at(-1) });
      cursor.show = false; caret.typing = true;
      await landed();
      const text = step.type, cps = step.cps ?? Math.max(11, text.length / 3.5);
      for (const [i, ch] of [...text].entries()) {
        if (ch === '\n') await key('Enter');
        else if (/[ -~]/.test(ch)) { await page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch }); await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); }
        else await page.cdp('Input.insertText', { text: ch });
        if (!filming) continue;
        // People run through words and slow between them.
        const beat = (0.62 + 0.6 * random()) * (/[\s]/.test(ch) ? 1.35 : /[.,!?@/]/.test(ch) ? 1.7 : i % 5 === 4 ? 1.2 : 0.95);
        lag += beat * 1000 / cps; const spend = Math.max(0, Math.round(lag / dt)); lag -= spend * dt;
        for (let f = 0; f < spend; f++) await frame();
      }
      caret.typing = false;
      await run(step.hold ?? 350);
      const now = await inside('field');
      if (now.editable && !now.value.includes(text.split('\n')[0].slice(0, 12))) say(`${doing}: the field holds "${now.value.slice(0, 40)}"`);
      dest = null;
    },
    async press(step) {
      await judge(); await before(doing, 'press');
      if (step.show) words = { text: [...chord(step.press).mods.map(m => MODS[m][1]), KEYS[chord(step.press).name]?.[2] ?? chord(step.press).name.toUpperCase()].join(' '), alpha: 0, until: n * dt + 900 };
      if (step.show) await run(120);
      await key(step.press); log.steps.at(-1).pressed = log.frames.length + Math.round(200 / dt); await run(step.hold ?? 500);
    },
    async scroll(step) { await judge(); await scroll(step.scroll, step); await run(step.hold ?? 200); },
    async zoom(step) {
      omega = 10000 / (step.ms ?? 1000);
      if (step.zoom === 'out') goal = rest;
      else if (typeof step.zoom === 'number') { const r = await inWorld(cursor.at); goal = [...r, W / clamp(step.zoom, 1, look.maxZoom)]; }
      else if (Array.isArray(step.zoom)) { const [x, y, w, h] = step.zoom; goal = zoomTo({ x, y, w, h }); }
      else { const r = await appear(step.zoom); goal = zoomTo(r.h < 64 ? { ...r, x: r.press[0], w: r.press[1] } : r); if (goal[2] > W * 0.92) say(`${doing}: the target already fills the frame, so this zoom does almost nothing`, 'note'); }
      steer();
    },
    async caption(step) { words = step.caption ? { text: step.caption, alpha: n ? 0 : 1, top: step.at === 'top', until: step.ms ? n * dt + step.ms : Infinity } : words && { ...words, until: 0 }; },
    async cut(step) {
      await judge();
      if (filming && step.fade) await studio.dissolve('cut');
      await go(step.cut, step.entrance ? 0 : 900);
      goal = rest; eye.set(rest); page.sent = null; log.cuts.push(log.frames.length);
      if (filming && step.fade) fade = { from: 'cut', left: step.fade, of: step.fade };
    },
    async eval(step) { await page.eval(`async () => { ${step.eval} }`); await frame(); },
  };
  let lag = 0;
  const key = async combo => {
    const { name, mods } = chord(combo), [text, code] = KEYS[name] ?? [name, name.toUpperCase().charCodeAt(0)];
    const event = { key: name === 'Space' ? ' ' : name, code: /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : name, windowsVirtualKeyCode: code, modifiers: mods.reduce((sum, m) => sum | MODS[m][0], 0) };
    const types = text && !mods.some(m => m !== 'Shift');
    await page.cdp('Input.dispatchKeyEvent', { type: types ? 'keyDown' : 'rawKeyDown', text: types ? text : undefined, ...event });
    await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  };
  const play = async list => {
    for (const step of list) {
      const verb = Object.keys(step)[0];
      doing = `${verb} ${typeof step[verb] === 'string' ? step[verb] : JSON.stringify(step[verb])}`.slice(0, 60);
      log.steps.push({ label: doing, verb, frame: log.frames.length });
      await verbs[verb](step);
      log.steps.at(-1).end = log.frames.length;
    }
  };

  // ---- Action
  await go(story.url, story.entrance ? 0 : 900);
  await play(story.before ?? []);
  Object.assign(cursor, { at: home, show: !idle }); page.sent = null; await frame();
  log.steps.length = 0; dest = null; goal = rest; net.held = 0; filming = true;
  await play(story.steps);
  dest = null;
  if (words) words.until = Math.min(words.until, n * dt + 1200);
  for (let i = 0; !settled() && i < 2000 / dt; i++) await frame();
  const tail = story.end ?? 1200;
  if (story.loop) {
    await run(tail - 450);
    // Dissolve into the opening frame, so the restart is invisible.
    for (let t = dt; t <= 450; t += dt) { fade = { from: 'open', left: t, of: 450 }; await frame(); }
  } else await run(tail);
  await judge();
  await studio.flush();
  log.held = net.held; log.problems = page.problems;
  await page.close();
  return log;
}
