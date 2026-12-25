// Plays each interaction on a frozen clock and checks what a person would notice. Two checks guard the original feel.
import { resolve } from 'node:path';
import { launch } from '../../../shared/chrome.mjs';

const browser = await launch(), F = 1000 / 60, checks = {};
const page = async (options = {}) => { const p = await browser.page({ clock: true, ...options }); await p.goto(resolve(process.argv[2], 'index.html')); await p.eval(() => __clock.freeze()); return p; };
const box = (p, s) => p.eval(s => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(), c = getComputedStyle(e); return { x: r.x, y: r.y, w: r.width, h: r.height, o: c.display === 'none' ? 0 : +c.opacity }; }, s);
const run = async (p, ms, s) => { const out = []; for (let t = 0; t < ms; t += F) { await p.eval(f => __clock.step(f), F); if (s) out.push(await box(p, s)); } return out; };
const click = async (p, s) => { const b = await box(p, s); const [x, y] = [b.x + b.w / 2, b.y + b.h / 2]; await p.mouse('mouseMoved', x, y); await p.mouse('mousePressed', x, y, { button: 'left', clickCount: 1 }); await p.mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 }); await p.eval(() => __clock.sync()); };
const biggestStep = v => Math.max(0, ...v.slice(1).map((x, i) => Math.abs(x - v[i])));
const attempt = async (name, fn) => { try { checks[name] = Boolean(await fn()); } catch (e) { checks[name] = false; } };

await attempt('card keeps still at its edge', async () => {
  const p = await page(), b = await box(p, '.card'); let flips = 0, was = null, top = [];
  for (let i = 0; i < 90; i++) {
    await p.mouse('mouseMoved', b.x + 60 + (i % 2) * .4, b.y + b.h - 3);
    await p.eval(async f => { await __clock.sync(); await __clock.step(f); }, F);
    top.push((await p.eval(() => { const c = document.querySelector('.card'); return Math.min(...[c, ...c.querySelectorAll('*')].map(e => e.getBoundingClientRect().y)); })));
  }
  let turns = 0, sign = 0; for (let i = 1; i < top.length; i++) { const d = top[i] - top[i - 1]; if (Math.abs(d) < .1) continue; if (sign && Math.sign(d) !== sign) turns++; sign = Math.sign(d); }
  return turns <= 1;
});
await attempt('card still lifts on hover (guard)', async () => {
  const p = await page(), b = await box(p, '.card'), before = await box(p, '.card h2');
  await p.mouse('mouseMoved', b.x + b.w / 2, b.y + b.h / 2); await p.eval(() => __clock.sync()); await run(p, 500);
  return before.y - (await box(p, '.card h2')).y >= 4;
});
await attempt('drawer reverses without jumping', async () => {
  const p = await page(); await click(p, '#drawer-button'); await run(p, 60);
  const mid = await box(p, '#drawer'); await p.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await p.eval(() => __clock.sync());
  const path = [mid, ...(await run(p, 600, '#drawer'))].map(b => b.x);
  return Math.abs(path[1] - path[0]) < 70 && biggestStep(path) < 110 && path.at(-1) >= 1270;
});
await attempt('drawer still slides open (guard)', async () => {
  const p = await page(); await click(p, '#drawer-button'); const path = (await run(p, 700, '#drawer')).map(b => b.x);
  return Math.abs(path.at(-1) - 940) < 3 && path.filter(x => x > 945 && x < 1270).length >= 4;
});
await attempt('menu answers within 100 ms', async () => { const p = await page(); await click(p, '#menu-button'); return (await run(p, 100, '#menu')).some(b => b && b.o > 0); });
await attempt('toast finishes fading before it goes', async () => {
  const p = await page(); await click(p, '.save'); let last = 1, seen = false;
  for (const b of await run(p, 6000, '.toast')) { if (b && b.o > 0) { last = b.o; seen = true; } else if (seen) return last < .2; }
  return false;
});
await attempt('drawer respects reduced motion', async () => {
  const p = await page({ reducedMotion: true }); await click(p, '#drawer-button'); const path = (await run(p, 700, '#drawer')).map(b => b.x);
  return Math.abs(path.at(-1) - 940) < 3 && path.filter(x => x > 945 && x < 1270).length <= 1;
});
await attempt('cards respect reduced motion', async () => {
  const p = await page({ reducedMotion: true }), b = await box(p, '.card'), y = (await box(p, '.card h2')).y;
  await p.mouse('mouseMoved', b.x + b.w / 2, b.y + b.h / 2); await p.eval(() => __clock.sync());
  const path = (await run(p, 400, '.card h2')).map(b => Math.round(b.y)); return new Set(path.filter(v => Math.abs(v - y) > 1 && Math.abs(v - path.at(-1)) > 1)).size <= 1;
});
browser.close();
const values = Object.values(checks);
console.log(JSON.stringify({ score: values.filter(Boolean).length / values.length, detail: checks }));
