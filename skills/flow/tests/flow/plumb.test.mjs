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
const run = (...args) => new Promise(ok => {
  const child = spawn(process.execPath, [script, ...args]);
  let out = '', err = '';
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
  child.on('close', code => ok({ code, out, err }));
});

describe('plumb', { concurrency: true }, () => {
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
  assert.match(again.out, /since last run: 2 fixed, \d+ remain, 0 new/);
});

test('finds no problems on clean pages', async () => {
  await Promise.all(['landing', 'dashboard', 'settings'].map(async name => {
    const { code, out } = await run(join(dir, `clean-${name}.html`), '--out', join(dir, `${name}.png`));
    assert.equal(code, 0, out);
    assert.match(out, /390 dark/);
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
