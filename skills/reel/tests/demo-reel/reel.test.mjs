// node --test tests/demo-reel/*.mjs   (needs Node 22; the filmed tests also need ffmpeg and a Chromium browser)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scripts = join(dirname(fileURLToPath(import.meta.url)), '../../skills/demo-reel/scripts');
const { chord, dice, ease, follower, reach } = await import(join(scripts, 'director.mjs'));
const { cadence, stillness, teleports } = await import(join(scripts, 'check.mjs'));
const dir = mkdtempSync(join(tmpdir(), 'reel test '));
after(() => rmSync(dir, { recursive: true, force: true }));
const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error;

const PAGE = `<!doctype html><meta charset=utf8><style>body{margin:0;font:20px system-ui;background:#fff}button,input{position:absolute;font:inherit;color:#06c;border:1px solid #9bd}
@keyframes s{to{transform:rotate(1turn)}}i{position:absolute;left:540px;top:20px;width:40px;height:40px;background:#fb8;animation:s 1s linear infinite}#cover{position:absolute;left:300px;top:200px;width:160px;height:60px;background:#0af2}</style>
<button id=go style="left:40px;top:40px;width:140px;height:50px">Go</button><button id=dead style="left:40px;top:200px;width:140px;height:50px">Dead</button><button id=under style="left:310px;top:205px;width:140px;height:50px">Under</button><div id=cover></div>
<input id=in style="left:240px;top:40px;width:200px;height:40px"><div id=out style="position:absolute;left:40px;top:120px;color:#06c"></div>
<script>go.onclick=()=>setTimeout(()=>{out.textContent='It went';document.body.style.background='#eef'},300)</script>`;

function film(name, story, page = PAGE, env = process.env) {
  writeFileSync(join(dir, `${name}.html`), page);
  const file = join(dir, `${name}.json`), out = join(dir, `${name}.mp4`);
  writeFileSync(file, JSON.stringify({ url: join(dir, `${name}.html`), size: '1280x800', viewport: '640x400', frame: false, ...story }));
  const run = spawnSync(process.execPath, [join(scripts, 'reel.mjs'), file, '--draft', '--out', out], { encoding: 'utf8', env });
  return { code: run.status, text: run.stdout + run.stderr, out };
}

test('a reach starts and stops gently, bows slightly, and never overshoots', () => {
  const path = reach([0, 0], [600, 0], 40, 1000 / 60, dice()), steps = path.map((p, i) => Math.hypot(p[0] - (path[i - 1]?.[0] ?? 0), p[1] - (path[i - 1]?.[1] ?? 0)));
  assert.ok(Math.hypot(path.at(-1)[0] - 600, path.at(-1)[1]) < 0.5);
  assert.ok(Math.max(...path.map(p => p[0])) <= 600.01);
  assert.ok(steps[0] < 1 && steps.at(-1) < 1, 'slow at both ends');
  const bow = Math.max(...path.map(p => Math.abs(p[1])));
  assert.ok(bow > 10 && bow < 50, `bow ${bow}`);
  assert.ok(reach([0, 0], [600, 0], 12, 16, dice()).length > reach([0, 0], [600, 0], 200, 16, dice()).length, 'small targets take longer');
});

test('the camera eases in and out without passing its goal, even when redirected', () => {
  const eye = follower([0]), seen = [];
  for (let i = 0; i < 180; i++) { eye.step([i < 20 ? 100 : 250], 1 / 60, 10); seen.push(eye.at[0]); }
  const steps = seen.map((v, i) => v - (seen[i - 1] ?? 0));
  assert.ok(steps.every(s => s >= -1e-9), 'never turns back');
  assert.ok(seen.at(-1) <= 250 && seen.at(-1) > 249.5);
  assert.ok(steps[0] < 0.2, 'eases in');
});

test('teleports: a jump and a one-frame glitch are found, a fast reach is not', () => {
  const clean = reach([0, 0], [1700, 300], 20, 1000 / 60, dice()).map(([x, y]) => ({ x, y, visible: true }));
  assert.deepEqual(teleports(clean, [], 1), []);
  const jump = clean.map((p, i) => (i >= 30 ? { ...p, x: p.x + 300 } : p));
  assert.equal(teleports(jump, [], 1)[0].frame, 30);
  assert.deepEqual(teleports(jump, [30], 1), [], 'a cut is not a jump');
  const glitch = clean.map((p, i) => (i === clean.length - 4 ? { ...p, x: p.x - 200 } : p));
  assert.equal(teleports(glitch, [], 1).length, 2);
});

test('stillness ignores a blinking caret but not typing', () => {
  const at = f => Array.from({ length: 240 }, (_, i) => f(i));
  assert.equal(stillness(at(i => (i % 32 ? 0 : 5)), 60).length, 1);
  assert.equal(stillness(at(i => (i % 8 ? 0 : 5)), 60).length, 0);
  assert.equal(stillness(at(i => (i === 100 ? 500 : 0)), 60).length, 2);
});

test('keys', () => {
  assert.deepEqual(chord('Meta+K'), { name: 'K', mods: ['Meta'] });
  assert.deepEqual(chord('+'), { name: '+', mods: [] });
  assert.throws(() => chord('Return'), /not a key/);
  assert.equal(ease(0.5), 0.5);
});

test('bad storyboards are refused before anything opens', () => {
  for (const [story, want] of [[{ steps: [{ clik: '#a' }] }, /not a step/], [{ steps: [{ click: '#a', hold2: 1 }] }, /does not take hold2/], [{ stepz: 1, steps: [{ wait: 1 }] }, /Unknown setting/], [{ steps: [] }, /needs "steps"/], [{ steps: [{ click: 4 }] }, /needs a selector/]]) {
    const { code, text } = film('refused', story, PAGE);
    if (!hasFfmpeg) return;
    assert.equal(code, 2, text); assert.match(text, want);
  }
});

test('without ffmpeg it stops with exit 3 before filming', () => {
  const { code, text } = film('none', { steps: [{ wait: 100 }] }, PAGE, { ...process.env, PATH: dir });
  assert.equal(code, 3); assert.match(text, /nothing was filmed/);
});

test('a clean clip passes, and the cursor in the decoded pixels moves without a jump', { skip: !hasFfmpeg }, () => {
  const { code, text, out } = film('clean', { steps: [{ wait: 200 }, { click: '#go', hold: 700 }, { type: 'hello there', into: '#in' }] });
  assert.equal(code, 0, text);
  const w = 640, h = 400, raw = spawnSync('ffmpeg', ['-v', 'error', '-i', out, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { maxBuffer: 1e9 }).stdout, spots = [];
  for (let f = 0; f < raw.length / (w * h); f++) {
    let n = 0, sx = 0, sy = 0;
    for (let i = 0; i < w * h; i++) if (raw[f * w * h + i] < 45) { n++; sx += i % w; sy += Math.floor(i / w); }
    if (n > 20) spots.push([f, sx / n, sy / n]);
  }
  const first = spots.slice(0, 18), far = first.map((s, i) => (i ? Math.hypot(s[1] - first[i - 1][1], s[2] - first[i - 1][2]) : 0));
  assert.equal(first.length, 18, 'the arrow is visible from the first frame');
  assert.ok(Math.max(...far) < 80 && Math.max(...far) > 15, `largest step ${Math.max(...far)}`);
  assert.ok(first.at(-1)[1] < first[0][1] - 100, 'it travelled to the button');
});

test('planted faults are all named', { skip: !hasFfmpeg }, () => {
  const { code, text } = film('faults', { for: 'post', steps: [{ click: '#dead' }, { click: '#under' }, { wait: 300 }] }, PAGE.replace('</style>', '</style><i></i>').replace('20px', '10px'));
  assert.equal(code, 4, text);
  assert.match(text, /click #dead: nothing on screen changed, so the cursor interacts with nothing/);
  assert.match(text, /click #under: the pointer is over #cover/);
  assert.match(text, /text is too small in a phone feed: "Dead"/);
  assert.doesNotMatch(text, /cursor jumps|nothing moves/);
});

test('zooming on a scrolled page films the right part of it', { skip: !hasFfmpeg }, () => {
  const tall = PAGE.replace('<button id=go', '<div style="height:3000px"></div><button id=go').replace('left:40px;top:40px;width:140px', 'left:40px;top:1500px;width:140px').replace('left:40px;top:120px;color', 'left:40px;top:1570px;color').replace("document.body.style.background='#eef'", '');
  const { code, text } = film('tall', { before: [{ scroll: 1300 }], steps: [{ zoom: '#go' }, { click: '#go', hold: 800 }] }, tall);
  assert.equal(code, 0, text);
});

test('dead time, a blank opening, and a missing target', { skip: !hasFfmpeg }, () => {
  const late = '<!doctype html><body style="margin:0;font:40px system-ui"><script>setTimeout(()=>{document.body.textContent="Here at last"},4000)</script>';
  const { code, text } = film('late', { steps: [{ wait: 4500 }] }, late);
  assert.equal(code, 4, text); assert.match(text, /first frame is almost blank/); assert.match(text, /nothing moves from 0 to/);
  const lost = film('lost', { steps: [{ click: '#nope' }] });
  assert.equal(lost.code, 2, lost.text); assert.match(lost.text, /Nothing matches "#nope"[\s\S]*on screen: #go · #dead/);
});

test('cadence spots a clip filmed too slowly, and forgives easing', () => {
  assert.equal(cadence(Array.from({ length: 180 }, (_, i) => i % 5 ? 0 : 500), 60), 12);
  assert.equal(cadence(Array.from({ length: 180 }, (_, i) => i % 60 > 40 ? 5 : 500), 60), 60);
  assert.equal(cadence(Array(180).fill(0), 60), null);
});
