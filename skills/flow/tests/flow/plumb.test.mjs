// node --test "skills/flow/tests/flow/*.test.mjs"   (needs Node 22 and a Chromium browser)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { contrast, decodePng, readText } from '../../skills/flow/scripts/pixels.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '../../skills/flow/scripts/plumb.mjs');
const dir = mkdtempSync(join(tmpdir(), 'plumb test '));

function png(width, height, paint) {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(paint(x, y), y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
// One browser at a time: each run waits for the one before it.
let queue = Promise.resolve();
const run = (...args) => (queue = queue.then(() => start(args)));
const start = args => new Promise(ok => {
  const child = spawn(process.execPath, [script, ...args]), began = Date.now();
  let out = '', err = '';
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
  child.on('exit', code => { if (process.env.CI) console.error(`plumb ${args[0].split('/').pop()}: exit ${code} after ${Date.now() - began} ms ${err.slice(0, 300)}`); });
  child.on('close', code => ok({ code, out, err }));
});

describe('plumb', () => {
before(() => {
  for (const f of readdirSync(join(here, 'fixtures'))) copyFileSync(join(here, 'fixtures', f), join(dir, f));
  const photo = (x, y) => [60 + x % 150, 90 + y % 80, 160];
  writeFileSync(join(dir, 'small.png'), png(200, 120, photo));
  writeFileSync(join(dir, 'good.png'), png(800, 480, photo));
  writeFileSync(join(dir, 'huge.png'), png(1600, 960, photo));
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('reads a PNG and measures contrast from pixels', () => {
  const image = decodePng(png(7, 5, (x, y) => [x * 30, y * 40, 200]));
  assert.deepEqual([...image.data.subarray((3 * 7 + 4) * 3, (3 * 7 + 4) * 3 + 3)], [120, 120, 200]);
  assert.equal(contrast([0, 0, 0], [255, 255, 255]), 21);
  // Grey letters on white, then the same letters where the background darkens to meet them.
  const ground = x => (x < 60 ? [255, 255, 255] : [150, 150, 150]), letter = (x, y) => x % 6 < 3 && y > 3 && y < 16;
  const off = decodePng(png(120, 20, ground)), on = decodePng(png(120, 20, (x, y) => (letter(x, y) ? [118, 118, 118] : ground(x))));
  const text = { colour: [118, 118, 118, 1] }, at = { scale: 1, top: 0 };
  assert.ok(Math.abs(readText(on, off, { ...text, rects: [[0, 0, 60, 20]] }, at).ratio - 4.54) < 0.02);
  assert.ok(readText(on, off, { ...text, rects: [[0, 0, 120, 20]] }, at).ratio < 1.7);
  assert.equal(readText(off, off, { colour: [0, 0, 0, 1], rects: [[0, 0, 60, 20]] }, at), null, 'covered text is not judged');
  assert.ok(readText(off, off, { colour: [255, 255, 255, 1], rects: [[0, 0, 60, 20]] }, at).invisible);
});

test('names every planted fault, and --since tells what changed', async () => {
  const sheet = join(dir, 'broken.png');
  const { code, out } = await run(join(dir, 'broken.html'), '--json', '--out', sheet);
  assert.equal(code, 4);
  const { findings } = JSON.parse(out);
  const planted = [
    ['overflow', '#wide'], ['cut', '#cutbox p'], ['cut', '#cornercard'], ['spill', '#spillbox p'], ['overlap', '#lap p'], ['scroll', '#scroller'],
    ['contrast', '#muted', 'dark'], ['contrast', '#faded'], ['contrast', '#hero'], ['corner', 'div.top'], ['wrap', 'button.btn'], ['wrap', '#squash p'],
    ['wrap', '#flexli li'], ['wrap', '#orphan'], ['list', 'ul.tick'], ['heights', 'div.uneven'], ['align', 'div.rows'], ['align', 'svg'], ['gap', 'div.stack'],
    ['padding', '#offbtn'], ['padding', '#lowtext'], ['padding', '#marg'], ['focus', '#nofocus'], ['hover', 'div.hov'], ['target', 'div.tiny'],
    ['image', '#blurry'], ['image', '#huge'], ['image', '#stretch'], ['image', '#gone'], ['token', 'p.small15'],
  ];
  const missing = planted.filter(([kind, selector, view]) => !findings.some(f => f.kind === kind && f.selector.includes(selector) && (!view || f.views.every(v => v.includes(view)))));
  assert.deepEqual(missing, []);
  assert.ok(!findings.some(f => f.selector.includes('#ok')), 'a sharp picture is left alone');
  assert.equal(readFileSync(sheet).readUInt32BE(16), 1200);

  const page = readFileSync(join(dir, 'broken.html'), 'utf8');
  writeFileSync(join(dir, 'broken.html'), page.replace('#wide{width:520px', '#wide{max-width:520px').replace('.stack>div:nth-child(2){margin-bottom:19px}', ''));
  const again = await run(join(dir, 'broken.html'), '--since', sheet.replace('.png', '.json'), '--out', join(dir, 'after.png'));
  assert.match(again.out, /since last run: problems 2 fixed, \d+ remain, 0 new; notes 0 gone, \d+ remain, 0 new/);
});

test('names near misses, and calls the unclear ones notes', async () => {
  const file = join(dir, 'near.html'), { out } = await run(file, '--json', '--out', join(dir, 'near.png')), { findings } = JSON.parse(out);
  const planted = [['problem', 'align', 'p.sub', '6 px'], ['problem', 'align', '#fixed', '10 px'], ['problem', 'align', '#low', '6 px'], ['problem', 'padding', 'header', '18 px right margin'], ['problem', 'theme', '#note', '#f4f4f2'],
    ['note', 'align', '#raised', '8 px above'], ['note', 'padding', 'footer', '34 at its right'], ['note', 'theme', '#paper', 'leave it']];
  assert.deepEqual(planted.filter(([level, kind, sel, text]) => !findings.some(f => f.level === level && f.kind === kind && f.selector === sel && f.text.includes(text))), []);
  assert.deepEqual(findings.filter(f => /align|padding|theme/.test(f.kind)).length, planted.length, 'and nothing else');

  // The fix it offers has to hold when someone pastes it in.
  const [, fix] = findings.find(f => f.selector === '#fixed' && f.kind === 'overflow').text.match(/tested fix: (.+?) \(whole page/);
  writeFileSync(file, readFileSync(file, 'utf8').replace('</style>', `#fixed{${fix}}</style>`));
  const again = await run(file, '--since', join(dir, 'near.json'), '--out', join(dir, 'near2.png'));
  assert.match(again.out, /since last run: problems [1-9]\d* fixed, \d+ remain, 0 new; notes 0 gone, \d+ remain, 0 new/);
});

test('gives the cause and no fix when every value makes something else worse', async () => {
  const file = join(dir, 'stuck.html');
  writeFileSync(file, '<!doctype html><meta name=viewport content="width=device-width"><style>body{font:16px/24px system-ui;margin:24px}#w{width:520px;height:48px;overflow:hidden}</style><h1>Stuck</h1><div id=w>Two lines of text fit in this box at its fixed width, but a narrower box would need three or four and cut them off.</div>');
  const { out } = await run(file, '--sizes', '390x844', '--themes', 'light', '--out', join(dir, 'stuck.png'));
  assert.match(out, /overflow #w .*cause: its width is fixed; no simple fix passed/);
  assert.doesNotMatch(out, /tested fix/);

  writeFileSync(file, '<!doctype html><meta name=viewport content="width=device-width"><style>body{font:16px/24px system-ui;margin:24px}</style><h1>Table</h1><table style="width:520px"><tr><td>One</td><td>Two</td></tr></table><p>After.</p>');
  const table = await run(file, '--themes', 'light', '--out', join(dir, 'table.png'));
  assert.match(table.out, /overflow table .*tested fix: wrap it in a box/);
});

test('crops reach a finding that is off screen', async () => {
  const file = join(dir, 'far.html'), sheet = join(dir, 'far.png'), box = 'height:30px;overflow:hidden;margin:0;width:250px;color:#000';
  writeFileSync(file, `<!doctype html><meta name=viewport content="width=device-width"><style>body{font:16px/24px system-ui;margin:24px}.r{display:flex;gap:300px}.r>*{flex:none}</style><h1>Far</h1>
    <div class=r style="overflow-x:auto;width:300px" tabindex=0><p>Near</p><p id=a style="${box};background:#f0f">Hidden in a rail that scrolls sideways, on more lines than fit</p></div><div class=r><p>Near</p><p id=b style="${box};background:#0ff">Past the edge of the page itself, on more lines than fit</p></div>`);
  await run(file, '--sizes', '390x844', '--themes', 'light', '--out', sheet);
  const { data } = decodePng(readFileSync(sheet)), seen = { a: 0, b: 0 };
  for (let i = 0; i < data.length; i += 3) { if (data[i] > 240 && data[i + 1] < 15 && data[i + 2] > 240) seen.a++; if (data[i] < 15 && data[i + 1] > 240 && data[i + 2] > 240) seen.b++; }
  assert.ok(seen.a > 5000 && seen.b > 5000, JSON.stringify(seen));
});

test('finds no problems on clean pages', async () => {
  await Promise.all(['landing', 'dashboard', 'settings', 'offsets'].map(async name => {
    const { code, out } = await run(join(dir, `clean-${name}.html`), '--out', join(dir, `${name}.png`));
    assert.equal(code, 0, out);
    assert.match(out, /390 dark/);
    // The samples are tuned to the Mac's system font. Another font can really sit a pixel or two off, and a note about it is right.
    assert.doesNotMatch(out, process.platform === 'darwin' ? / (align|theme|padding) / : / (align|theme) /, 'offsets made on purpose stay silent');
  }));
});

test('fails plainly on bad input', async () => {
  writeFileSync(join(dir, 'empty.html'), '');
  const cases = [[['nope.html'], 2], [[join(dir, 'broken.html'), '--scope', '.nope', '--sizes', '390x844', '--themes', 'light'], 2], [[join(dir, 'broken.html'), '--sizes', 'big'], 2], [[join(dir, 'empty.html')], 1]];
  await Promise.all(cases.map(async ([args, want]) => {
    const { code, err } = await run(...args);
    assert.equal(code, want, args.join(' '));
    assert.match(err, /^error: /);
  }));
});
});
