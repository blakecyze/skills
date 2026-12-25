#!/usr/bin/env node
// Foley: makes interface sounds from a small recipe, and measures and draws them for a reader who cannot hear.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MATERIALS, renderSound } from './synth.mjs';
import { difference, loudness, measure } from './measure.mjs';
import { drawSheet } from './picture.mjs';
import { auditionPage } from './audition.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), KITS = join(HERE, '..', 'kits'), RATE = 48000;
const HELP = `foley: design interface sounds you can measure and see.

  node foley.mjs kits                           List the starting kits
  node foley.mjs look <recipe|kit|audio>...     Measure, judge, and draw the set
  node foley.mjs render <recipe|kit>            Write WAV files
  node foley.mjs audition <recipe|kit>...       Write one HTML page where a person listens and marks each sound
  node foley.mjs export <recipe|kit> --out F.js A dependency-free player that makes the sounds in the browser
  node foley.mjs play <recipe|kit|audio>        Play aloud. Only when the user asks

Options
  --only a,b       Just these sounds
  --takes N        look: N varied takes of each sound. render: N files of each
  --role ROLE      For audio files: frequent, occasional, rare, or ambient
  --out PATH       Sheet, folder, page, or module (default: the temp folder)
  --format LIST    render: wav, and with ffmpeg also m4a, mp3, webm
  --json           look: print measurements as JSON

Exit 0 clean, 1 failed to run, 2 bad command or recipe, 3 missing program, 4 problems found.`;

class Fail extends Error { constructor(message, code = 1) { super(message); this.code = code; } }

/* What each role allows. Levels are loudness in LUFS; `level` is the default, `loud` the ceiling. */
const ROLES = {
  frequent: { level: -35, loud: -30, ms: 160, ring: 60, late: 20, harsh: 0.6 },
  occasional: { level: -31, loud: -25, ms: 600, ring: 280, late: 80, harsh: 0.7 },
  rare: { level: -27, loud: -20, ms: 2200, ring: 900, late: 150, harsh: 0.75 },
  ambient: { level: -42, loud: -36, ms: Infinity, ring: 0, late: Infinity, harsh: 0.5 },
};

/* ---------- recipes ---------- */

const isPoints = (v, ok = () => true) => [v].flat().length > 0 && [v].flat().every(n => typeof n === 'number' && Number.isFinite(n) && ok(n));
const within = (lo, hi) => v => typeof v === 'number' && v >= lo && v <= hi;
const points = (lo, hi) => v => isPoints(v, n => n >= lo && n <= hi);
const SHAPE = {
  sound: { role: v => v in ROLES, level: within(-70, -10), seed: within(0, 1e6), loop: within(500, 30000), room: 'room', vary: 'vary', layers: 'layers', about: v => typeof v === 'string' },
  room: { decay: within(30, 4000), mix: within(0, 1) },
  vary: { pitch: within(0, 12), level: within(0, 12), tone: within(0, 12) },
  repeat: { count: within(1, 400), notes: v => Array.isArray(v) && points(-48, 48)(v), every: within(1, 5000), over: within(1, 30000), spread: within(0, 48), fade: within(0, 60) },
  filter: { type: v => ['lowpass', 'highpass', 'bandpass'].includes(v), freq: points(20, 20000), q: within(0.3, 40), glide: within(1, 30000) },
};
const COMMON = { voice: () => true, gain: points(-80, 12), delay: within(0, 10000), pan: points(-1, 1), glide: within(1, 30000), width: within(0, 1), filter: 'filter', repeat: 'repeat' };
const ENVELOPE = { attack: within(0.1, 10000), hold: within(0, 20000), decay: within(1, 10000) };
const VOICES = {
  strike: { ...COMMON, material: v => v in MATERIALS, partials: v => Array.isArray(v) && v.length > 0 && v.length <= 24 && v.every(p => Array.isArray(p) && p.length === 2 && isPoints(p) && p[0] > 0), pitch: within(30, 12000), decay: within(4, 10000), hardness: within(0, 1), damp: within(0, 4), split: within(0, 0.05), contact: within(0, 2) },
  tone: { ...COMMON, ...ENVELOPE, pitch: points(20, 16000), wave: v => ['sine', 'triangle'].includes(v) },
  noise: { ...COMMON, ...ENVELOPE },
};
const HINTS = {
  role: Object.keys(ROLES).join(', '), type: 'lowpass, highpass, bandpass', wave: 'sine, triangle', pitch: 'Hz. A strike takes one number; a tone may glide with [from, to]', material: `${Object.keys(MATERIALS).join(', ')}. For water use a tone that glides up, for paper use noise with repeat; see the water and paper kits`,
};

function check(where, value, shape) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Fail(`${where} must be an object.`, 2);
  for (const [key, v] of Object.entries(value)) {
    const rule = shape[key];
    if (!rule) throw new Fail(`${where} has an unknown setting "${key}". It takes: ${Object.keys(shape).join(', ')}.`, 2);
    if (typeof rule === 'string') { if (rule !== 'layers') check(`${where}.${key}`, v, SHAPE[rule]); }
    else if (!rule(v)) throw new Fail(`${where}.${key} cannot be ${JSON.stringify(v)}${HINTS[key] ? ` (${HINTS[key]})` : ', which is outside the range that makes sense'}.`, 2);
  }
}

function checkSound(name, sound) {
  check(name, sound, SHAPE.sound);
  if (!sound.role) throw new Fail(`${name} needs a role: how often will it be heard? ${Object.keys(ROLES).join(', ')}.`, 2);
  if (!Array.isArray(sound.layers) || !sound.layers.length) throw new Fail(`${name} needs at least one layer.`, 2);
  sound.layers.forEach((layer, i) => {
    const where = `${name} layer ${i + 1}`;
    if (!VOICES[layer?.voice]) throw new Fail(`${where} needs a voice: ${Object.keys(VOICES).join(', ')}.`, 2);
    check(where, layer, VOICES[layer.voice]);
    if (layer.voice !== 'noise' && !layer.pitch) throw new Fail(`${where} needs a pitch in Hz.`, 2);
    if (layer.voice === 'strike' && !layer.material) throw new Fail(`${where} needs a material: ${Object.keys(MATERIALS).join(', ')}.`, 2);
    if (layer.filter && !(layer.filter.type && layer.filter.freq)) throw new Fail(`${where} filter needs a type and a freq.`, 2);
    const { count, notes, every, over } = layer.repeat ?? {};
    if (layer.repeat && !(count || notes)) throw new Fail(`${where} repeat needs a count or a list of notes.`, 2);
    if (layer.repeat && !sound.loop && !(every || over)) throw new Fail(`${where} repeat needs "every" (ms between hits, in order) or "over" (scattered at random within this many ms).`, 2);
  });
  const lasts = l => (l.attack ?? 0) + (l.hold ?? 0) + (l.decay ?? 900), hits = l => l.repeat?.count ?? l.repeat?.notes?.length ?? 1;
  const end = Math.max(...sound.layers.map(l => (l.delay ?? 0) + (l.repeat?.over ?? (l.repeat?.every ?? 0) * (hits(l) - 1)) + lasts(l)));
  if (end > 30000 && !sound.loop || sound.layers.reduce((t, l) => t + hits(l) * lasts(l), 0) > 120000) throw new Fail(`${name} is far too long for an interface sound. Keep it under 30 s, with fewer or shorter repeats.`, 2);
}

/** Reads a recipe and settles each sound's gain, so that `level` means the same loudness whatever the layers are. */
function loadRecipe(path) {
  let recipe;
  try { recipe = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { throw new Fail(`Could not read ${path}: ${error.message}`, 2); }
  if (!recipe?.sounds || typeof recipe.sounds !== 'object' || !Object.keys(recipe.sounds).length) throw new Fail(`${path} has no "sounds".`, 2);
  for (const key of Object.keys(recipe)) if (!['name', 'about', 'room', 'vary', 'sounds'].includes(key)) throw new Fail(`${path} has an unknown setting "${key}". It takes: name, about, room, vary, sounds.`, 2);
  const sounds = {};
  for (const [name, own] of Object.entries(recipe.sounds)) {
    if (!/^[\w-]+$/.test(name)) throw new Fail(`"${name}" cannot be a file name. Use letters, digits, - and _.`, 2);
    const { about, level, ...sound } = { ...recipe.room && { room: recipe.room }, ...recipe.vary && { vary: recipe.vary }, ...own };
    checkSound(name, { ...sound, ...level !== undefined && { level } });
    if (sound.room && !(sound.room.decay && sound.room.mix >= 0)) throw new Fail(`${name} room needs a decay in ms and a mix from 0 to 1.`, 2);
    const plain = renderSound(sound), wanted = level ?? ROLES[sound.role].level;
    const peak = 20 * Math.log10(plain.reduce((p, c) => c.reduce((m, v) => Math.max(m, Math.abs(v)), p), 1e-9));
    // Leave 1 dB for the louder takes. A very short sound can hit the ceiling before it reaches its level.
    const gain = Math.min(wanted - loudness(plain, RATE), -1 - (sound.vary?.level ?? 1) - peak);
    sounds[name] = { ...sound, gain: +gain.toFixed(2) };
  }
  return { name: recipe.name ?? basename(path, '.json'), about: recipe.about, sounds };
}

/* ---------- audio files ---------- */

const has = program => !spawnSync(program, ['-version'], { stdio: 'ignore' }).error;

function toWav([L, R = L], rate = RATE) {
  const out = Buffer.alloc(44 + L.length * 4);
  out.write('RIFF', 0); out.writeUInt32LE(36 + L.length * 4, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(L.length * 4, 40);
  const put = (v, at) => out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), at);
  for (let n = 0; n < L.length; n++) { put(L[n], 44 + n * 4); put(R[n], 46 + n * 4); }
  return out;
}

function fromWav(b, path) {
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return null;
  let format, data;
  for (let p = 12; p + 8 <= b.length;) {
    const id = b.toString('latin1', p, p + 4), size = b.readUInt32LE(p + 4), body = b.subarray(p + 8, p + 8 + size);
    if (id === 'fmt ') format = { kind: body.readUInt16LE(0) === 0xfffe ? body.readUInt16LE(24) : body.readUInt16LE(0), channels: body.readUInt16LE(2), rate: body.readUInt32LE(4), bits: body.readUInt16LE(14) };
    if (id === 'data') data = body;
    p += 8 + size + (size & 1);
  }
  if (!format || !data) throw new Fail(`${path} is a damaged WAV file.`, 2);
  const { kind, channels, rate, bits } = format, bytes = bits / 8;
  const read = kind === 3 && bits === 32 ? i => data.readFloatLE(i) : kind === 1 && bits === 8 ? i => (data[i] - 128) / 128 : kind === 1 && [16, 24, 32].includes(bits) ? i => data.readIntLE(i, bytes) / 2 ** (bits - 1) : null;
  if (!read) return null;
  const count = Math.floor(data.length / bytes / channels);
  return { rate, channels: Array.from({ length: Math.min(2, channels) }, (_, c) => Float32Array.from({ length: count }, (_, n) => read((n * channels + c) * bytes))) };
}

function readAudio(path) {
  const own = extname(path).toLowerCase() === '.wav' && fromWav(readFileSync(path), path);
  if (own) return own;
  if (!has('ffmpeg')) throw new Fail(`Reading ${extname(path) || 'this file'} needs ffmpeg, which is not installed. WAV works without it.`, 3);
  const run = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-vn', '-ac', '2', '-ar', String(RATE), '-c:a', 'pcm_f32le', '-f', 'wav', 'pipe:1'], { maxBuffer: 1 << 30 });
  if (run.status || !run.stdout.length) throw new Fail(`ffmpeg could not read ${path}: ${String(run.stderr).trim().split('\n').at(-1)}`);
  const b = run.stdout, at = b.indexOf('data', 12, 'latin1') + 8, n = Math.floor((b.length - at) / 8);
  return { rate: RATE, channels: [0, 4].map(o => Float32Array.from({ length: n }, (_, i) => b.readFloatLE(at + i * 8 + o))) };
}

/* ---------- judgement ---------- */

const chimes = (m, ring) => m.pitched > 0.72 && m.length > ring;

/** `flag` is the few words that go on the picture; `text` is the full sentence with the figures and a direction. */
function judge({ name, m, role, recipe }) {
  const found = [], add = (level, flag, text) => found.push({ level, sound: name, flag, text: `${name}: ${text}` });
  if (m.silent) { add('problem', 'silent', 'is silent'); return found; }
  const limit = ROLES[role], kind = `${/^[oa]/.test(role) ? 'an' : 'a'} ${role} sound`, pc = x => `${Math.round(x * 100)}%`;
  for (const at of m.clicks) if (typeof at === 'string') add('problem', `click at ${at}`, `clicks at the ${at}: the wave jumps instead of leaving from or returning to zero. Fade it over 3 ms`);
  const jumps = m.clicks.filter(at => typeof at === 'number');
  // Many jumps are the texture of crackle or rain. One or two are a fault or a very hard onset.
  if (jumps.length && jumps.length < 3) add('note', '', `the wave jumps at ${jumps.join(' and ')} ms, which may be heard as a click`);
  if (m.clipped) add('problem', 'clipped', 'is clipped: the peaks are cut flat');
  if (m.offset > 0.004 && m.ms > 40) add('problem', 'DC offset', `sits ${m.offset.toFixed(3)} away from zero, which thumps at start and stop`);
  if (!limit) return found;
  if (m.loudness > limit.loud) add('problem', 'too loud', `is loud for ${kind}: ${m.loudness.toFixed(1)} LUFS, keep under ${limit.loud}`);
  if (m.length > limit.ms) add('problem', 'too long', `lasts ${m.length} ms, and ${kind} should be gone within ${limit.ms}`);
  if (role === 'ambient' ? m.pitched > 0.72 : chimes(m, limit.ring)) add('problem', role === 'ambient' ? 'drones' : 'chimes', role === 'ambient' ? `drones: ${pc(m.pitched)} of it is steady pitch, which tires the ear` : `chimes: ${pc(m.pitched)} of it is steady pitch, ringing for ${m.length} ms. Shorten the decay, soften the strike, or let contact noise lead`);
  else if (role !== 'ambient' && role !== 'frequent' && chimes(m, 250)) add('note', '', `leans chime: ${pc(m.pitched)} steady pitch for ${m.length} ms. Fine if a bell is wanted. If not, get under 65%`);
  if (m.attack > limit.late) add('problem', 'feels late', `takes ${Math.round(m.attack)} ms to arrive, so it will trail the press`);
  // A tick is over before it can hurt, so only count what lasts or is loud.
  if (m.harsh > limit.harsh && (m.length > 60 || m.loudness > limit.level + 3)) add(m.harsh > limit.harsh + 0.15 ? 'problem' : 'note', 'harsh', `has ${pc(m.harsh)} of its energy between 2 and 5 kHz, where the ear is most sensitive. Lower the pitch or the hardness`);
  if (m.bare > 0.9 && m.length > 60) add('note', '', `is nearly one bare tone (${pc(m.bare)} around ${Math.round(m.main)} Hz), which reads as a beep. Raise the hardness to wake more partials, or add contact`);
  if (m.phone < -9) add('problem', 'lost on phones', `loses about ${Math.round(-m.phone)} dB on a phone speaker (estimate). Add a quiet layer above 600 Hz`);
  if (recipe && role === 'frequent' && recipe.vary && !recipe.vary.pitch && !recipe.vary.level && !recipe.vary.tone) add('note', '', 'repeats identically every time. Give it a little "vary"');
  return found;
}

function judgeSet(rows) {
  const found = [], add = (level, text) => found.push({ level, text }), live = rows.filter(r => !r.m.silent && r.role && r.role !== 'ambient');
  const ringing = live.filter(r => chimes(r.m, 160));
  if (ringing.length > 2 && ringing.length > live.length * 0.4) add('problem', `${ringing.length} of ${live.length} sounds are ringing pitches (${ringing.map(r => r.name).join(', ')}). Together they will read as constant chimes: keep one or two, build the rest from contact, air, or pops`);
  for (const role of Object.keys(ROLES)) {
    const same = live.filter(r => r.role === role).sort((a, b) => a.m.loudness - b.m.loudness), gap = same.length > 1 ? same.at(-1).m.loudness - same[0].m.loudness : 0;
    if (gap > 7) add('problem', `${same.at(-1).name} is ${gap.toFixed(0)} dB louder than ${same[0].name}, though both are ${role}`);
  }
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
    const a = live[i], b = live[j], gap = difference(a.m.print, b.m.print);
    // Two frequent sounds may be siblings. Sounds that carry a message must not be mistaken for each other.
    if (gap < 5 && !(a.role === 'frequent' && b.role === 'frequent')) add('problem', `${a.name} and ${b.name} are too alike to tell apart (${gap.toFixed(1)} dB average difference; takes of one sound differ by about 2)`);
  }
  return found;
}

/* ---------- commands ---------- */

const list = v => v?.split(',').map(s => s.trim()).filter(Boolean);
const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile();
const findRecipe = target => {
  if (isFile(target)) return target;
  const kit = join(KITS, `${target}.json`);
  if (/^[\w-]+$/.test(target) && isFile(kit)) return kit;
  throw new Fail(`No file or kit called "${target}". Kits: ${kits().join(', ')}.`, 2);
};
const kits = () => readdirSync(KITS).filter(f => f.endsWith('.json')).map(f => basename(f, '.json')).sort();
const isRecipe = path => extname(path).toLowerCase() === '.json';

function gather(targets, args) {
  if (!targets.length) throw new Fail('Name a recipe, a kit, or an audio file.', 2);
  const only = list(args.only), rows = [];
  const takes = args.takes === undefined ? 1 : Number(args.takes);
  if (!(Number.isInteger(takes) && takes >= 1 && takes <= 24)) throw new Fail('--takes is a whole number from 1 to 24.', 2);
  if (args.role && !ROLES[args.role]) throw new Fail(`--role is one of ${Object.keys(ROLES).join(', ')}.`, 2);
  for (const target of targets) {
    const path = findRecipe(target);
    if (!isRecipe(path)) {
      const { rate, channels } = readAudio(path), most = rate * 60;
      if (channels[0].length > most) console.error(`note    ${basename(path)} is long: only the first 60 s are used`);
      rows.push({ name: basename(path, extname(path)), role: args.role, rate, channels: channels.map(c => c.slice(0, most)) });
      continue;
    }
    const recipe = loadRecipe(path), missing = only?.find(n => !recipe.sounds[n]);
    if (missing && targets.length === 1) throw new Fail(`No sound called "${missing}". There is: ${Object.keys(recipe.sounds).join(', ')}.`, 2);
    for (const [name, sound] of Object.entries(recipe.sounds)) {
      if (only && !only.includes(name)) continue;
      for (let take = 0; take < takes; take++) rows.push({ base: name, take, name: `${targets.length > 1 ? `${recipe.name}/` : ''}${name}${take ? ` take ${take + 1}` : ''}`, role: sound.role, recipe: sound, loop: Boolean(sound.loop), rate: RATE, channels: renderSound(sound, take) });
    }
  }
  if (!rows.length) throw new Fail('Nothing matches --only.', 2);
  return rows;
}

function out(args, fallback) {
  const path = resolve(args.out ?? join(tmpdir(), fallback));
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

function look(targets, args) {
  const rows = gather(targets, args);
  for (const row of rows) row.m = measure(row.channels, row.rate, { loop: row.loop });
  const found = rows.flatMap(judge);
  if (!rows.some(r => r.take)) found.push(...judgeSet(rows));
  for (const row of rows) row.flags = found.filter(f => f.sound === row.name && f.level === 'problem' && f.flag).map(f => f.flag);
  const path = out(args, `foley-${process.pid}.png`), shown = rows.slice(0, 16);
  writeFileSync(path, drawSheet(shown, targets.map(t => basename(t, extname(t))).join(' + ')));
  if (args.json) console.log(JSON.stringify({ sheet: path, sounds: rows.map(({ name, role, m: { print, ...m } }) => ({ name, role, ...m })), found: found.map(({ level, text }) => ({ level, text })) }, (k, v) => (typeof v === 'number' ? +v.toFixed(3) : v), 1));
  else {
    const wide = Math.max(5, ...rows.map(r => r.name.length));
    console.log(`${'sound'.padEnd(wide)}  role        LUFS   peak  attack  length  centre  pitched  harsh  phone`);
    for (const { name, role = '-', m } of rows) {
      console.log(m.silent ? `${name.padEnd(wide)}  silent` : `${name.padEnd(wide)}  ${role.padEnd(10)}${m.loudness.toFixed(1).padStart(6)} ${m.peak.toFixed(1).padStart(6)} ${m.attack.toFixed(1).padStart(7)} ${String(m.length).padStart(7)} ${String(Math.round(m.centre)).padStart(7)} ${`${Math.round(m.pitched * 100)}%`.padStart(8)} ${`${Math.round(m.harsh * 100)}%`.padStart(6)} ${m.phone.toFixed(0).padStart(6)}`);
    }
    console.log('LUFS = loudest 400 ms, peak = dBFS, attack and length = ms, centre = Hz,\npitched = share in a few steady tones, harsh = share from 2 to 5 kHz, phone = estimated dB lost on a small speaker\n');
    if (!found.length) console.log(rows.every(r => r.role) ? 'Nothing measured looks wrong. Open the sheet, then let the user listen.' : 'No faults in the files. Add --role to judge loudness, length, and pitch.');
    for (const f of found) console.log(`${f.level === 'problem' ? 'PROBLEM' : 'note   '} ${f.text}`);
    if (rows.length > shown.length) console.log(`note    the sheet shows the first ${shown.length} of ${rows.length}`);
    console.log(`\nsheet: ${path}`);
  }
  return found.some(f => f.level === 'problem') ? 4 : 0;
}

const CODECS = { m4a: ['-c:a', 'aac', '-b:a', '160k'], mp3: ['-c:a', 'libmp3lame', '-q:a', '2'], webm: ['-c:a', 'libopus', '-b:a', '128k'] };

function render(targets, args) {
  if (targets.length !== 1 || !isRecipe(findRecipe(targets[0]))) throw new Fail('render takes one recipe or kit.', 2);
  const formats = list(args.format) ?? ['wav'], bad = formats.find(f => f !== 'wav' && !CODECS[f]);
  if (bad) throw new Fail(`Unknown format "${bad}". There is wav, ${Object.keys(CODECS).join(', ')}.`, 2);
  if (formats.some(f => CODECS[f]) && !has('ffmpeg')) throw new Fail('m4a, mp3 and webm need ffmpeg, which is not installed. WAV works without it.', 3);
  const rows = gather(targets, args), dir = args.out ? resolve(args.out) : mkdtempSync(join(tmpdir(), 'foley-'));
  mkdirSync(dir, { recursive: true });
  for (const { base, take, channels } of rows) {
    const stem = join(dir, `${base}${take ? `-${take + 1}` : ''}`), wav = toWav(channels);
    for (const format of formats) {
      if (format === 'wav') { writeFileSync(`${stem}.wav`, wav); continue; }
      const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'wav', '-i', 'pipe:0', ...CODECS[format], `${stem}.${format}`], { input: wav });
      if (run.status) throw new Fail(`ffmpeg could not write ${stem}.${format}: ${String(run.stderr).trim().split('\n').at(-1)}`);
    }
  }
  console.log(`${rows.length} sound${rows.length > 1 ? 's' : ''} as ${formats.join(', ')} in ${dir}`);
  if (formats.includes('mp3')) console.log('note    MP3 pads the front by about 25 ms, and players that do not trim it make a tap feel late. Prefer wav or webm for short sounds.');
  return 0;
}

/** The player with the recipe and the synthesiser inside it, comments removed. */
function moduleFor(recipe) {
  const source = name => readFileSync(join(HERE, name), 'utf8');
  const engine = source('synth.mjs').replace(/^\s*(\/\/.*|\/\*\*.*\*\/)\n/gm, '').replace(/^export /gm, '');
  const player = source('player.mjs').replace(/^import .*\n/m, '').replace('const RECIPE = {};', () => `const RECIPE = {\n${Object.entries(recipe.sounds).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join('\n')}\n};`);
  return `// ${recipe.name}: interface sounds, synthesised in the browser. No files, no dependencies.\n// sounds.play('${Object.keys(recipe.sounds)[0]}')   sounds.muted = true   sounds.volume = 0.6\n// Made with foley.mjs. Change the recipe and export again.\n\n${player}\n${engine}`;
}

function onlyRecipe(targets, args) {
  if (targets.length !== 1 || !isRecipe(findRecipe(targets[0]))) throw new Fail('Name one recipe or kit.', 2);
  const recipe = loadRecipe(findRecipe(targets[0])), only = list(args.only);
  const missing = only?.find(n => !recipe.sounds[n]);
  if (missing) throw new Fail(`No sound called "${missing}". There is: ${Object.keys(recipe.sounds).join(', ')}.`, 2);
  if (only) recipe.sounds = Object.fromEntries(only.map(n => [n, recipe.sounds[n]]));
  return recipe;
}

const COMMANDS = {
  look, render,
  kits() { for (const kit of kits()) { const { about, sounds } = JSON.parse(readFileSync(join(KITS, `${kit}.json`), 'utf8')); console.log(`${kit.padEnd(7)} ${about}\n        ${Object.keys(sounds).join(', ')}`); } console.log(`\nCopy one to start: ${KITS}`); return 0; },
  export(targets, args) {
    if (!args.out) throw new Fail('Say where the module goes with --out src/sounds.js.', 2);
    const recipe = onlyRecipe(targets, args), code = moduleFor(recipe), path = out(args);
    writeFileSync(path, code);
    console.log(`${path}: ${Object.keys(recipe.sounds).length} sounds, ${(code.length / 1024).toFixed(1)} KB. It runs the same synthesiser as render and look.\n\n  import { sounds } from './${basename(path)}';\n  sounds.play('${Object.keys(recipe.sounds)[0]}');`);
    return 0;
  },
  audition(targets, args) {
    const recipes = targets.map(t => onlyRecipe([t], args));
    if (!recipes.length) throw new Fail('Name a recipe or kit.', 2);
    const path = out(args, `audition-${process.pid}.html`);
    writeFileSync(path, auditionPage(recipes, moduleFor));
    console.log(`Ask the user to open this, press each sound, mark it, and paste the notes back:\n${path}`);
    return 0;
  },
  play(targets, args) {
    const player = [['afplay'], ['aplay', '-q'], ['ffplay', '-nodisp', '-autoexit', '-v', 'error']].find(([p]) => !spawnSync(p, ['--help'], { stdio: 'ignore' }).error);
    if (!player) throw new Fail('Playing aloud needs afplay, aplay, or ffplay.', 3);
    const dir = mkdtempSync(join(tmpdir(), 'foley-play-'));
    try {
      for (const { name, rate, channels } of gather(targets, args)) {
        const file = join(dir, 'sound.wav'), quiet = Array.from({ length: 2 }, (_, c) => { const x = channels[c] ?? channels[0], y = new Float32Array(x.length + rate * 0.5); y.set(x, rate * 0.05); return y; });
        writeFileSync(file, toWav(quiet, rate));
        console.log(name);
        spawnSync(player[0], [...player.slice(1), file]);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
    return 0;
  },
};

function parse(argv) {
  const args = { _: [] }, known = ['only', 'takes', 'role', 'out', 'format'];
  for (let i = 0; i < argv.length; i++) {
    const [, name, inline] = argv[i].match(/^--([\w-]+)(?:=(.*))?$/s) ?? [];
    if (!name) args._.push(argv[i]);
    else if (name === 'json') args.json = true;
    else if (!known.includes(name)) throw new Fail(`Unknown option --${name}. See --help.`, 2);
    else if ((args[name] = inline ?? argv[++i]) === undefined) throw new Fail(`--${name} needs a value.`, 2);
  }
  return args;
}

const argv = process.argv.slice(2);
if (!argv.length || argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(argv.length ? 0 : 2); }
try {
  const { _: [command, ...targets], ...args } = parse(argv);
  if (!Object.hasOwn(COMMANDS, command ?? '')) throw new Fail(`Unknown command "${command}". There is: ${Object.keys(COMMANDS).join(', ')}.`, 2);
  process.exitCode = COMMANDS[command](targets, args);
} catch (error) {
  console.error(error instanceof Fail ? `error: ${error.message}` : error.stack);
  process.exitCode = error instanceof Fail ? error.code : 1;
}
