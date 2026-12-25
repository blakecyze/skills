// Draws the finished page and the original at the same moments: is the picture the same, and how much cheaper is a frame?
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../../../shared/chrome.mjs';

const original = join(dirname(fileURLToPath(import.meta.url)), 'files'), done = resolve(process.argv[2]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const serve = root => new Promise(ok => { const s = createServer(async (q, r) => { try { const f = q.url === '/' ? '/index.html' : q.url.split('?')[0]; const b = await readFile(join(root, f)); r.setHeader('content-type', types[extname(f)] ?? 'application/octet-stream'); r.end(b); } catch { r.statusCode = 404; r.end(); } }); s.listen(0, '127.0.0.1', () => ok(s)); });
const servers = [await serve(original), await serve(done)], browser = await launch();
const PATCH = `(() => {
  const real = performance.now.bind(performance); let t = 0, queue = [];
  performance.now = () => t; const D = Date.now(); Date.now = () => D + t;
  window.requestAnimationFrame = f => { queue.push(f); return queue.length; }; window.cancelAnimationFrame = () => { queue = []; };
  const get = HTMLCanvasElement.prototype.getContext; window.__gl = null;
  HTMLCanvasElement.prototype.getContext = function (k, o) { const g = get.call(this, k, /webgl/.test(k) ? { ...o, preserveDrawingBuffer: true } : o); if (g && /webgl/.test(k)) window.__gl = g; return g; };
  const px = new Uint8Array(4);
  window.__run = (from, to) => { const began = real(); for (t = from; t <= to; t += 1000 / 60) { const q = queue; queue = []; for (const f of q) f(t); __gl?.readPixels(0, 0, 1, 1, 6408, 5121, px); } return real() - began; };
})()`;
async function open(server) {
  const page = await browser.page({ width: 1280, height: 800, dpr: 2 });
  await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: PATCH });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  return page;
}
const diff = async (a, b) => (await blank.eval(async (a, b) => {
  const read = async s => { const i = new Image(); i.src = `data:image/png;base64,${s}`; await i.decode(); const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; };
  const [x, y] = [await read(a), await read(b)], n = new Uint32Array(256); let sum = 0;
  for (let i = 0; i < x.length; i++) { if (i % 4 === 3) continue; const d = Math.abs(x[i] - y[i]); sum += d; n[d]++; }
  let rest = x.length * .75 * .001, worst = 255; while (worst && (rest -= n[worst]) > 0) worst--;
  return [sum / (x.length * .75), worst];
}, a, b));
const blank = await browser.page({ width: 200, height: 200 }); await blank.goto('data:text/html,<p>');
const detail = {}, png = async p => { const s = await p.shot(); return Buffer.isBuffer(s) ? s.toString('base64') : String(s); };
let score = 0;
try {
  const [a, b] = [await open(servers[0]), await open(servers[1])], shots = [[], []];
  for (const [from, to] of [[0, 500], [517, 2000]]) for (const [i, p] of [a, b].entries()) { await p.eval((f, t) => { __run(f, t); }, from, to); await new Promise(r => setTimeout(r, 200)); shots[i].push(await png(p)); }
  const [d1, d2] = [await diff(shots[0][0], shots[1][0]), await diff(shots[0][1], shots[1][1])], moved = (await diff(shots[1][0], shots[1][1]))[0], should = (await diff(shots[0][0], shots[0][1]))[0];
  const ratios = [];
  for (let i = 0; i < 9; i++) { const [x, y] = [await a.eval((f) => __run(f, f + 500), 2100 + i * 520), await b.eval((f) => __run(f, f + 500), 2100 + i * 520)]; ratios.push(x / y); }
  const faster = ratios.sort((x, y) => x - y)[4], mean = Math.max(d1[0], d2[0]), worst = Math.max(d1[1], d2[1]);
  const same = mean <= 1 && worst <= 12, close = mean <= 2.5 && worst <= 30, alive = moved > should * .5 && !b.problems.length;
  Object.assign(detail, { 'looks the same': same, 'looks close': close, 'still moves': alive, 'twice as cheap': faster >= 2, 'five times as cheap': faster >= 5, 'ten times as cheap': faster >= 10, faster: +faster.toFixed(2), mean: +mean.toFixed(2), worst });
  // Speed bought by breaking the picture earns nothing.
  if (alive && faster >= 1.3) score = close ? (same ? .4 : .15) + .2 * (faster >= 2) + .2 * (faster >= 5) + .2 * (faster >= 10) : 0;
} catch (error) { detail.error = String(error.message ?? error); }
browser.close(); servers.forEach(s => s.close());
console.log(JSON.stringify({ score: +score.toFixed(2), detail }));
process.exit(0);
