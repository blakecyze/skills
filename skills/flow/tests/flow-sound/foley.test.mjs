// Plants known faults in real audio files and recipes, and checks that clean ones pass without a word.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const skill = fileURLToPath(new URL('../../skills/flow-sound/', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'foley test ')), RATE = 48000;
after(() => rmSync(dir, { recursive: true, force: true }));

const foley = (...args) => { const r = spawnSync(process.execPath, [join(skill, 'scripts/foley.mjs'), ...args], { encoding: 'utf8' }); return { code: r.status, text: r.stdout + r.stderr }; };
const sheet = join(dir, 'sheet.png');
const look = (...args) => foley('look', ...args, '--out', sheet);

function wav(name, ms, fn) {
  const n = Math.round(ms * RATE / 1000), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(32767 * Math.max(-1, Math.min(1, fn(i / RATE * 1000)))), 44 + i * 2);
  const path = join(dir, `${name}.wav`);
  writeFileSync(path, b);
  return path;
}
const sine = (hz, ms, phase = 0) => Math.sin(2 * Math.PI * hz * ms / 1000 + phase);
const hit = (ms, decay, attack = 1) => (ms < attack ? 0.5 - 0.5 * Math.cos(Math.PI * ms / attack) : Math.exp(-6.9 * (ms - attack) / decay));
let seed = 1;
const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; };
const recipe = (name, sounds, rest = {}) => { const path = join(dir, `${name}.json`); writeFileSync(path, JSON.stringify({ sounds, ...rest })); return path; };
const strike = (pitch, decay, more = {}) => ({ voice: 'strike', material: 'wood', pitch, decay, ...more });

const kits = readdirSync(join(skill, 'kits')).map(f => f.replace('.json', ''));

test('every kit passes its own rules, in every take, without a word', () => {
  assert.ok(kits.length >= 6);
  for (const kit of kits) for (const more of [[], ['--takes', '4', '--only', 'tap,success,error']]) {
    const { code, text } = look(kit, ...more);
    assert.equal(code, 0, text);
    assert.doesNotMatch(text.replace(/note +the sheet shows.*/, ''), /PROBLEM|note /, text);
  }
});

test('clean files pass', () => {
  const tap = wav('tap', 120, t => 0.2 * sine(700, t) * hit(t, 45));
  const hiss = wav('hiss', 120, t => 0.1 * noise() * hit(t, 60, 4));
  assert.equal(look(tap, hiss, '--role', 'frequent').code, 0);
});

const faults = {
  'a start that jumps': [() => wav('start', 150, t => 0.2 * Math.cos(2 * Math.PI * 300 * t / 1000) * Math.exp(-6.9 * t / 80)), 'occasional', /clicks at the start/],
  'a tail cut off': [() => wav('cut', 30.4, t => 0.15 * sine(400, t) * hit(t, 400)), 'occasional', /clicks at the end/],
  'a jump in the middle': [() => wav('jump', 200, t => 0.1 * sine(300, t, t > 60 ? 2 : 0) * hit(t, 200, 5)), 'occasional', /jumps at 60 ms/],
  'an offset': [() => wav('offset', 200, t => (0.1 * sine(500, t) + 0.05) * hit(t, 400, 20) * Math.min(1, (200 - t) / 20)), 'occasional', /away from zero/],
  clipping: [() => wav('clip', 100, t => 3 * sine(500, t) * hit(t, 80)), 'occasional', /clipped/],
  silence: [() => wav('silent', 100, () => 0), 'frequent', /is silent/],
  'a chime on a tap': [() => wav('chime', 700, t => 0.03 * (sine(1200, t) + 0.5 * sine(3300, t)) * hit(t, 600)), 'frequent', /chimes: 9\d% .* steady pitch/],
  'a bare beep': [() => wav('beep', 200, t => 0.05 * sine(880, t) * hit(t, 160)), 'occasional', /nearly one bare tone \(\d+% around 8[78]\d Hz\)/],
  'a loud tap': [() => wav('loud', 90, t => 0.9 * sine(900, t) * hit(t, 70)), 'frequent', /is loud for a frequent sound/],
  'a tap that arrives late': [() => wav('late', 160, t => 0.05 * noise() * hit(t, 40, 90)), 'frequent', /takes \d+ ms to arrive/],
  'a sound that is all 3 kHz': [() => wav('harsh', 300, t => 0.05 * (sine(2700, t) + sine(3100, t) + sine(3700, t)) * hit(t, 200)), 'occasional', /between 2 and 5 kHz/],
  'a thud no phone can play': [() => wav('thud', 200, t => 0.3 * sine(90, t) * hit(t, 150, 4)), 'occasional', /on a phone speaker/],
};
for (const [name, [make, role, expected]] of Object.entries(faults)) test(`finds ${name}`, () => {
  const { text } = look(make(), '--role', role);
  assert.match(text, expected);
});

test('judges the set: too many chimes, twins, and uneven loudness', () => {
  const bell = pitch => ({ role: 'occasional', layers: [{ voice: 'strike', material: 'bowl', pitch, decay: 420 }] });
  assert.match(look(recipe('chimes', { a: bell(500), b: bell(800), c: bell(1300) })).text, /3 of 3 sounds are ringing pitches/);
  assert.match(look(recipe('twins', { saved: { role: 'occasional', layers: [strike(500, 80)] }, failed: { role: 'occasional', layers: [strike(505, 80)] } })).text, /too alike to tell apart/);
  assert.match(look(recipe('uneven', { a: { role: 'occasional', level: -42, layers: [strike(500, 80)] }, b: { role: 'occasional', level: -28, layers: [strike(1100, 40)] } })).text, /b is 14 dB louder than a/);
});

test('draws a PNG 1200 px wide', () => {
  look('glass');
  const png = readFileSync(sheet);
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(16), 1200);
});

test('loudness matches the standard: 997 Hz at -23 dBFS in both speakers reads -23 LUFS', async () => {
  const { loudness } = await import(pathToFileURL(join(skill, 'scripts/measure.mjs')));
  const tone = Float32Array.from({ length: RATE }, (_, n) => 10 ** (-23 / 20) * Math.sin(2 * Math.PI * 997 * n / RATE));
  assert.ok(Math.abs(loudness([tone, tone], RATE) + 23) < 0.05);
});

test('takes differ, the same take repeats exactly, and a loop joins without a step', async () => {
  const { renderSound } = await import(pathToFileURL(join(skill, 'scripts/synth.mjs')));
  const sound = { layers: [strike(500, 60)] };
  assert.deepEqual(renderSound(sound, 3), renderSound(sound, 3));
  assert.notDeepEqual(renderSound(sound, 3)[0].slice(0, 500), renderSound(sound, 4)[0].slice(0, 500));
  const [L] = renderSound({ loop: 2000, layers: [{ voice: 'tone', pitch: 200 }] });
  assert.equal(L.length, 96000);
  assert.ok(Math.abs(L[0] - L.at(-1)) < 0.06);
});

test('the exported player makes the same samples as the WAV, and behaves', async () => {
  const js = join(dir, 'sounds.mjs');
  assert.equal(foley('export', 'pop', '--out', js).code, 0);
  assert.equal(foley('render', 'pop', '--only', 'tap', '--out', join(dir, 'w')).code, 0);
  const started = [];
  class Node { connect(n) { return n; } }
  Object.assign(globalThis, {
    GainNode: class extends Node { gain = { value: 1, setTargetAtTime() {} }; }, StereoPannerNode: class extends Node {},
    AudioBufferSourceNode: class extends Node { constructor(c, o) { super(); this.o = o; } start() { started.push(this.o.buffer); } stop() {} },
    AudioContext: class { state = 'running'; currentTime = 0; destination = new Node(); createBuffer() { const data = []; return { data, copyToChannel(x, c) { data[c] = x; } }; } resume() { return Promise.resolve(); } },
  });
  const { sounds } = await import(pathToFileURL(js));
  sounds.play('tap');
  assert.equal(started.length, 0, 'nothing plays before the visitor has pressed anything');
  Object.defineProperty(navigator, 'userActivation', { value: { isActive: true }, configurable: true });
  for (let i = 0; i < 5; i++) sounds.play('tap');
  assert.equal(started.length, 1, 'a burst within 30 ms is one sound');
  sounds.muted = true;
  await new Promise(r => setTimeout(r, 40));
  sounds.play('on');
  assert.equal(started.length, 1, 'muted means silent');
  assert.throws(() => sounds.play('nope'), /There is: tap/);

  const source = readFileSync(js, 'utf8').replace(/^export /gm, '');
  const [table, render] = new Function(`${source}; return [RECIPE, renderSound];`)();
  const [L] = render(table.tap, 0), file = readFileSync(join(dir, 'w/tap.wav'));
  assert.equal((file.length - 44) / 4, L.length);
  for (let n = 0; n < L.length; n++) assert.ok(Math.abs(L[n] - file.readInt16LE(44 + n * 4) / 32767) < 2e-5);
});

test('the audition page is self-contained', () => {
  const page = join(dir, 'listen.html');
  assert.equal(foley('audition', 'glass', 'pop', '--out', page).code, 0);
  assert.doesNotMatch(readFileSync(page, 'utf8'), /https?:\/\/|<link|src=/);
});

test('mistakes get a plain answer and the right exit code', () => {
  writeFileSync(join(dir, 'broken.json'), '{ "sounds": ');
  writeFileSync(join(dir, 'fake.wav'), 'not audio');
  const cases = [
    [['look', 'nothing-here'], 2, /Kits: /], [['look', join(dir, 'broken.json')], 2, /Could not read/], [['look'], 2, /Name a recipe/], [['sing'], 2, /Unknown command/],
    [['look', 'glass', '--only', 'nope'], 2, /There is: tap/], [['look', 'glass', '--loud', '3'], 2, /Unknown option/], [['export', 'glass'], 2, /--out/],
    [['look', recipe('m1', { a: { role: 'frequent', layers: [{ voice: 'strike', material: 'water', pitch: 500 }] } })], 2, /For water use a tone/],
    [['look', recipe('m2', { a: { role: 'frequent', layers: [strike(500, 60, { hardnes: 1 })] } })], 2, /unknown setting "hardnes".*hardness/],
    [['look', recipe('m3', { a: { layers: [strike(500, 60)] } })], 2, /needs a role/], [['look', recipe('m4', {})], 2, /has no "sounds"/],
    [['look', recipe('m5', { '../a': { role: 'frequent', layers: [strike(500, 60)] } })], 2, /cannot be a file name/],
  ];
  for (const [args, code, message] of cases) { const r = foley(...args); assert.equal(r.code, code, `${args}: ${r.text}`); assert.match(r.text, message); }
  const fake = foley('look', join(dir, 'fake.wav'));
  assert.ok([1, 3].includes(fake.code), fake.text);
  assert.doesNotMatch(fake.text, /at .*foley\.mjs/);
  assert.ok(!existsSync(join(dir, '../a.wav')));
});
