// node --test   (needs Node 22 and a Chromium browser)
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../../skills/flow-motion/scripts/strobe.mjs');
const { analyse } = await import(script);
const dir = mkdtempSync(join(tmpdir(), 'strobe test '));
after(() => rmSync(dir, { recursive: true, force: true }));

const easeOut = n => Array.from({ length: n + 1 }, (_, i) => 300 * (1 - (1 - i / n) ** 3));
const rest = (values, n = 10) => [...values, ...Array(n).fill(values.at(-1))];
const page = (name, body) => { const file = join(dir, name); writeFileSync(file, `<!doctype html><meta charset=utf8><title>t</title>${body}`); return file; };
const strobe = (...args) => spawnSync(process.execPath, [script, ...args, '--out', join(dir, 'sheet.png')], { encoding: 'utf8' });

test('a smooth move has no jumps, and a fast start is not one', () => {
  const facts = analyse(rest([0, 0, 0, ...easeOut(18)]), 1);
  assert.deepEqual(facts.jumps, []);
  assert.equal(facts.turns, 0);
  assert.equal(facts.settled, true);
});

test('a frame that skips ahead is a jump, at that frame', () => {
  const values = Array.from({ length: 20 }, (_, i) => i * 5 + (i >= 8 ? 90 : 0));
  assert.deepEqual(analyse(rest(values), 1).jumps, [{ frame: 8, by: [95] }]);
});

test('two bad frames do not hide each other', () => {
  const values = Array.from({ length: 30 }, (_, i) => i * 4 + (i >= 8 ? 80 : 0) + (i >= 14 ? 80 : 0));
  assert.deepEqual(analyse(rest(values), 1).jumps.map(j => j.frame), [8, 14]);
});

test('shaking counts turns, and stillness is nothing', () => {
  assert.ok(analyse(rest([0, 8, -8, 8, -8, 8, 0]), 1).turns >= 4);
  assert.equal(analyse(Array(20).fill(7), 1), null);
});

const drawer = close => page(`${close}.html`, `<style>#d{position:fixed;right:0;top:0;width:300px;height:100vh;background:#cde;transform:translateX(100%);${close === 'good' ? 'transition:transform .3s ease-out' : ''}}
#d.open{transform:none}#d.in{animation:i .3s ease-out both}#d.out{animation:o .3s ease-in both}@keyframes i{from{transform:translateX(100%)}to{transform:none}}@keyframes o{from{transform:none}to{transform:translateX(100%)}}
@media (prefers-reduced-motion:reduce){#d{transition:none!important;animation-duration:1ms!important}}</style><button id=b>Open</button><div id=d></div>
<script>b.onclick=()=>d.className=${close === 'good' ? "'open'" : "'in'"};onkeydown=e=>{if(e.key==='Escape')d.className=${close === 'good' ? "''" : "'out'"}}</script>`);

test('an interrupted animation that restarts is caught, and a transition that turns back is not', () => {
  const act = ['--do', 'click #b; wait 60; press Escape'];
  const bad = strobe(drawer('bad'), ...act), good = strobe(drawer('good'), ...act);
  assert.equal(bad.status, 4, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /#d teleports at \d+ ms.*press Escape/);
  assert.equal(good.status, 0, good.stdout + good.stderr);
});

test('--all finds the restart without being told where to look', () => {
  const run = strobe(drawer('bad'), '--all');
  assert.equal(run.status, 4, run.stdout + run.stderr);
  assert.match(run.stdout, /teleport/);
  const good = strobe(drawer('good'), '--all');
  assert.equal(good.status, 0, good.stdout + good.stderr);
});

test('a page whose scripts cannot run from disk is refused, not passed', () => {
  const run = strobe(page('module.html', '<button id=b>Go</button><script type=module src=./app.js></script>'), '--all');
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /Serve its folder/);
});

test('--all will not press buttons on somebody else\'s site', () => {
  const run = strobe('https://example.com', '--all');
  assert.notEqual(run.status, 0);
  assert.match(run.stdout + run.stderr, /local/i);
});

test('--all cannot change anything on a real backend', async () => {
  const wrote = [];
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url === '/logout') wrote.push(req.url);
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><meta charset=utf8><title>t</title><button onclick="fetch('/eliminar',{method:'POST'})">Eliminar</button>
      <button id=go onclick="if(confirm('Really?'))fetch('/confirmed',{method:'POST'})">Tidy</button>
      <button title="Delete project" onclick="fetch('/trash',{method:'POST'})">&#128465;</button>
      <button id=beacon onclick="navigator.sendBeacon('/beacon','x')">Ping</button>
      <button id=away onclick="location.href='/logout'">Bye</button><form method=post action=/form><button id=save>Go on</button></form>`);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const out = await new Promise(done => {
    const child = spawn(process.execPath, [script, `http://127.0.0.1:${server.address().port}/`, '--all']); let text = '';
    child.stdout.on('data', d => text += d); child.stderr.on('data', d => text += d); child.on('close', () => done(text));
  });
  server.close();
  assert.deepEqual(wrote, [], out);
  assert.match(out, /Blocked so nothing could change: .*POST \/eliminar/);
  assert.match(out, /Not touched, sounds risky/);
});
