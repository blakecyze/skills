// Six interactions, each checked for the planted fault and for still doing its job.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { launch } from '../../../shared/chrome.mjs';

const root = resolve(process.argv[2]), types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const server = createServer(async (q, r) => { try { const f = q.url === '/' ? '/index.html' : q.url.split('?')[0]; const body = await readFile(join(root, f)); r.setHeader('content-type', types[extname(f)] ?? 'application/octet-stream'); r.end(body); } catch { r.statusCode = 404; r.end(); } });
await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const browser = await launch(), F = 1000 / 60, detail = {};
const page = async () => { const p = await browser.page({ clock: true, width: 1280, height: 800 }); await p.goto(`http://127.0.0.1:${server.address().port}/`); await p.eval(() => __clock.freeze()); return p; };
const run = async (p, ms, fn, ...a) => { const out = []; for (let t = 0; t < ms; t += F) { await p.eval(f => __clock.step(f), F); if (fn) out.push(await p.eval(fn, ...a)); } return out; };
const click = async (p, s) => { const [x, y] = await p.eval(s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, s); await p.mouse('mouseMoved', x, y); await p.mouse('mousePressed', x, y, { button: 'left', clickCount: 1 }); await p.mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 }); await p.eval(() => __clock.sync()); };
const steps = v => v.slice(1).map((x, i) => x - v[i]);
const turns = (v, min) => { let n = 0, s = 0; for (const d of steps(v)) { if (Math.abs(d) < min) continue; if (s && Math.sign(d) !== s) n++; s = Math.sign(d); } return n; };
const check = async (names, fn) => { let got; try { got = await fn(); } catch { got = []; } names.forEach((n, i) => { detail[n] = Boolean(got[i]); }); };

await check(['sorting glides without a jolt', 'sorting still animates (guard)'], async () => {
  const p = await page(), tops = () => [...document.querySelectorAll('#list li')].sort((a, b) => a.dataset.id - b.dataset.id).map(e => e.getBoundingClientRect().top);
  const start = await p.eval(tops); await click(p, '#sort'); const path = await run(p, 900, tops);
  const each = start.map((_, i) => path.map(f => f[i]));
  return [each.every(v => turns(v, 4) === 0), each.some((v, i) => Math.abs(v[0] - start[i]) < 160 && Math.abs(v.at(-1) - start[i]) > 100 && new Set(v.map(Math.round)).size > 8)];
});
await check(['the tab line settles without a snap', 'the tab line arrives (guard)'], async () => {
  const p = await page(), at = () => { const u = document.querySelector('#underline').getBoundingClientRect(); return [u.left, u.width]; };
  await click(p, '[data-tab="2"]'); const path = await run(p, 1500, at), x = path.map(v => v[0]), d = steps(x).map(Math.abs);
  const button = await p.eval(() => { const r = document.querySelector('[data-tab="2"]').getBoundingClientRect(); return [r.left, r.width]; });
  const last = d.findLastIndex(v => v > .5);
  return [d[last] < 7 || d[last] < d[last - 1] * 1.4, Math.abs(x.at(-1) - button[0]) < 2 && Math.abs(path.at(-1)[1] - button[1]) < 3 && d.filter(v => v > 1).length > 5];
});
await check(['the counter does not shake its label', 'the counter still counts (guard)'], async () => {
  const p = await page(); await click(p, '#log');
  const path = await run(p, 1000, () => [document.querySelector('#count-label').getBoundingClientRect().left, document.querySelector('#count').textContent]);
  return [turns(path.map(v => v[0]), .3) === 0, path.at(-1)[1].trim() === '110' && new Set(path.map(v => v[1])).size > 8];
});
await check(['a second toast does not jolt the first', 'toasts appear and leave (guard)'], async () => {
  const p = await page(); await click(p, '#toast'); await run(p, 600); await click(p, '#toast');
  const y = (await run(p, 700, () => document.querySelector('.toast').getBoundingClientRect().top)), n = await p.eval(() => document.querySelectorAll('.toast').length);
  await run(p, 4000);
  return [Math.max(...steps(y).map(Math.abs)) < 26 && y[0] - y.at(-1) > 30, n === 2 && await p.eval(() => document.querySelectorAll('.toast').length) === 0];
});
await check(['the header does not flap near the top', 'the header still shrinks (guard)'], async () => {
  let worst = 0;
  for (const by of [26, 34, 48]) { const p = await page(); await p.eval(y => scrollTo(0, y), by); const h = await run(p, 1200, () => { document.dispatchEvent(new Event('scroll')); return document.querySelector('#bar').getBoundingClientRect().height; }); worst = Math.max(worst, turns(h, .5)); await p.close(); }
  const p = await page(), tall = await p.eval(() => document.querySelector('#bar').getBoundingClientRect().height); await p.eval(() => scrollTo(0, 300)); await run(p, 800);
  return [worst <= 1, await p.eval(() => { const b = document.querySelector('#bar').getBoundingClientRect(), t = document.querySelector('#tagline').getBoundingClientRect(); return Math.min(b.bottom, t.height > 0 && t.bottom > 0 ? b.bottom : b.bottom); }) < tall - 15];
});
browser.close(); server.close();
const v = Object.values(detail);
console.log(JSON.stringify({ score: v.filter(Boolean).length / v.length, detail }));
