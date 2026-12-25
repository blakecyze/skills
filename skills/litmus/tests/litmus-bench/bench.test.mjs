// Runs the real tool on small commands, functions, and pages with planted faults.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { findChrome } from '../../skills/litmus-bench/scripts/chrome.mjs';
import { serve } from '../../skills/litmus-bench/scripts/serve.mjs';
import { origin, packages, loadMap } from '../../skills/litmus-bench/scripts/sourcemap.mjs';

const TOOL = resolve(import.meta.dirname, '../../skills/litmus-bench/scripts/bench.mjs');
const dir = mkdtempSync(join(tmpdir(), 'bench test '));
after(() => rmSync(dir, { recursive: true, force: true }));
const file = (name, text) => { const p = join(dir, name); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); return p; };
const bench = (...args) => new Promise(ok => {
  const child = spawn(process.execPath, [TOOL, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  child.on('close', code => ok({ code, out }));
});
const sleeper = (s, say = '') => `sleep ${s}${say ? `; echo ${say}` : ''}`;

test('cmd: a slower command exits 4, a faster one exits 0', async () => {
  const slow = await bench('cmd', sleeper(0.02), sleeper(0.15), '--time', '6');
  assert.match(slow.out, /SLOWER {2}B takes/);
  assert.equal(slow.code, 4);
  const fast = await bench('cmd', sleeper(0.15), sleeper(0.02, 'other'), '--time', '6');
  assert.match(fast.out, /FASTER {2}B takes/);
  assert.match(fast.out, /print different output/);
  assert.equal(fast.code, 0);
});

test('cmd: failures and bad input stop with a reason', async () => {
  const cases = [[['cmd', 'true', 'echo nope >&2; exit 3'], 1, /exited with 3.*\nnope/s], [['cmd'], 2, /Name a command/], [['cmd', 'a', 'b', 'c'], 2, /Quote/],
    [['nope'], 2, /Start with/], [['cmd', 'true', '--time', 'x'], 2, /number of seconds/], [['cmd', 'true', '--do', 'x'], 2, /cmd has no --do/], [[], 2, /bench:/],
    [['cmd', 'sleep 1', 'sleep 1', '--time', '4'], 1, /Rerun with --time/]];
  for (const [args, code, says] of cases) { const r = await bench(...args); assert.equal(r.code, code, r.out); assert.match(r.out, says); }
});

test('fn: finds the faster function', async () => {
  const r = await bench('fn', file('fast.mjs', `export const setup = () => Array.from({ length: 3000 }, Math.random);
    export const a = xs => xs.reduce((s, x) => [...s.slice(-50), x], []).length; export const b = xs => Math.min(50, xs.length) + 1;`), '--time', '6');
  assert.match(r.out, /FASTER/);
  assert.equal(r.code, 0);
});

test('fn: different results are never timed', async () => {
  const r = await bench('fn', file('wrong.mjs', 'export const a = () => [1, 2]; export const b = () => [2, 1];'));
  assert.match(r.out, /DIFFERENT RESULTS/);
  assert.equal(r.code, 4);
  const deep = await bench('fn', file('deep.mjs', `const rows = n => Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['k' + i, { n: i === n ? -1 : i }]));
    export const a = () => rows(); export const b = () => rows(419);`));
  assert.match(deep.out, /at result\.k419\.n:\n {2}a {2}419\n {2}b {2}-1/);
});

test('fn: an input that gets changed is made afresh', async () => {
  const r = await bench('fn', file('sorts.mjs', `export const setup = () => Array.from({ length: 300 }, () => Math.random());
    export const a = xs => xs.sort((x, y) => x - y); export const b = xs => [...xs].sort((x, y) => x - y);`), '--time', '6');
  assert.match(r.out, /a changes its input/);
});

test('fn: a missing file and missing exports are explained', async () => {
  assert.equal((await bench('fn', join(dir, 'no.mjs'))).code, 2);
  const r = await bench('fn', file('none.mjs', 'export const other = 1;'));
  assert.match(r.out, /must export a function named a.*It exports: other/s);
  assert.equal(r.code, 1);
});

test('source maps: original names, lines, and package shares', async () => {
  // Generated: "aa(){}bb(){}" where aa is src/x.js line 5 (named first) and bb is node_modules/lib/i.js line 1.
  const map = { version: 3, sources: ['../src/x.js', '../node_modules/lib/i.js'], names: ['first'], mappings: 'AAIAA,MCJA' };
  const code = `aa(){}bb(){}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}`;
  const read = await loadMap(code, 'http://localhost/x.js');
  assert.deepEqual(origin(read, 0, 2), { at: 'src/x.js:5', name: 'first', library: false });
  assert.deepEqual(origin(read, 0, 8), { at: 'lib/i.js:1', name: undefined, library: true });
  assert.deepEqual(packages(read, 'aa(){}bb(){}'), [['own code', 6], ['lib', 6]]);
});

test('the build server stays inside its folder', async () => {
  file('secret.txt', 'secret');
  file('site/index.html', 'hello');
  const server = await serve(join(dir, 'site'));
  const status = path => new Promise(ok => get(server.url + path, r => { r.resume(); ok(r.statusCode); }));
  assert.equal(await status(''), 200);
  assert.equal(await status('..%2fsecret.txt'), 404);
  server.close();
});

let chrome;
try { chrome = findChrome(); } catch { /* the page tests are skipped */ }

test('page: planted faults are named, and a clean page is quiet', { skip: !chrome && 'no Chromium browser' }, async () => {
  const words = '<h1>Title</h1><p>Some ordinary words.</p>';
  file('clean/index.html', `<!doctype html><title>t</title>${words}<script>document.title = 'x'</script>`);
  const lines = Array.from({ length: 6000 }, (_, i) => `function helper${i * 7919 % 100003}(argument) {\n    // Explains ${i * 104729 % 1299709}\n    return argument + ${i * 15485863 % 32452843};\n}`).join('\n');
  file('heavy/lib.js', `${lines}\nfunction plantedWork() {\n    const end = performance.now() + 700;\n    while (performance.now() < end);\n}\nplantedWork();`);
  file('heavy/index.html', `<!doctype html><title>t</title><script src=lib.js></script>${words}`);
  const clean = await bench('page', join(dir, 'clean'), '--time', '8'), heavy = await bench('page', join(dir, 'heavy'), '--time', '8', '--limit', 'js=20');
  assert.match(clean.out, /WITHIN BUDGET/);
  assert.doesNotMatch(clean.out, /^(PROBLEM|note)/m);
  assert.equal(clean.code, 0);
  assert.match(heavy.out, /js is over budget/);
  assert.match(heavy.out, /plantedWork {2}lib\.js:\d+/);
  assert.match(heavy.out, /lib\.js is not minified/);
  assert.match(heavy.out, /first paint waits for lib\.js/);
  assert.equal(heavy.code, 4);
});

test('page --do: work that outlasts the recording is counted and blamed', { skip: !chrome && 'no Chromium browser' }, async () => {
  const page = file('jank.html', `<!doctype html><title>j</title><button id=go>go</button>${'<div class=r>row</div>'.repeat(120)}<script>
    function thrashRows() { for (const r of document.querySelectorAll('.r')) { r.style.width = 100 + Math.random() * 50 + 'px'; r.offsetWidth; } }
    go.onclick = () => { const end = performance.now() + 900; while (performance.now() < end) thrashRows(); };</script>`);
  const r = await bench('page', page, '--do', 'click #go', '--ms', '200', '--time', '8');
  assert.match(r.out, /slowest response is over budget/);
  assert.match(r.out, /layout ran \d+ times/);
  assert.match(r.out, /thrashRows {2}jank\.html:2/);
  assert.equal(r.code, 4);
});

// 3000 observed rows make every frame costly. If the tool asks for frames while it measures, B gets the bill for them.
const rows = (observed, loops) => `<!doctype html><title>r</title><button id=go>go</button><main></main><script>
  const io = new IntersectionObserver(() => {}), main = document.querySelector('main');
  for (let i = 0; i < 3000; i++) { const d = document.createElement('div'); d.textContent = 'row ' + i; main.append(d); if (${observed}) io.observe(d); }
  go.onclick = () => { let x = 0; for (let i = 0; i < ${loops}; i++) x = Math.sin(x + i); document.title = x; };</script>`;

test('page --do: watching longer costs nothing, so the tool adds no work of its own', { skip: !chrome && 'no Chromium browser' }, async () => {
  const page = file('still.html', rows(true, 1)), work = [];
  for (const ms of ['0', '2500']) {
    const { runs, frames } = JSON.parse((await bench('page', page, '--do', 'wait 1', '--ms', ms, '--time', '1', '--json')).out);
    work.push(Math.min(...runs.map(r => r.work)));
    assert.ok(frames.length === 3 && frames.every(f => f.frames > 0), 'late frames are still counted');
  }
  // With a frame loop running, the extra 2.5 s cost well over 100 ms.
  assert.ok(work[1] - work[0] < 50, `main thread ${work.join(' then ')} ms`);
});

test('page --do: compare shows where the time went and leaves out what was not measured', { skip: !chrome && 'no Chromium browser' }, async () => {
  const a = file('a.html', rows(false, 3e6)), b = file('b.html', rows(true, 1));
  const r = await bench('page', a, b, '--do', 'click #go', '--ms', '100', '--time', '14');
  assert.match(r.out, /FASTER {2}main-thread work/);
  assert.match(r.out, /^ {2}paint and other +\d/m);
  assert.match(r.out, /functions that changed cost, waiting included/);
  assert.equal(r.code, 0);
  const scroll = await bench('page', b, b, '--do', 'scroll 500', '--ms', '0', '--time', '10');
  assert.doesNotMatch(scroll.out, /slowest response/);
});

test('page: bad input stops with a reason', async () => {
  const cases = [[['page'], 2], [['page', join(dir, 'missing.html')], 2], [['page', dir], 2], [['page', join(dir, 'site'), '--limit', 'js=lots'], 2], [['page', join(dir, 'site'), '--before', 'wait 1'], 2]];
  for (const [args, code] of cases) { const r = await bench(...args); assert.equal(r.code, code, r.out); }
});
