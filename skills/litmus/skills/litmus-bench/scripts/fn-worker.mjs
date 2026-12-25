// Times one exported function in a process of its own, so neither function warms, deoptimises, or leaves garbage for the other.
// node fn-worker.mjs time <file> <export> <seed>     node fn-worker.mjs check <file>

import { inspect, isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

const [mode, file, name, seed = '1'] = process.argv.slice(2);
const now = () => Number(process.hrtime.bigint());
const reply = value => process.send(value, () => process.exit(0));

// Math.random is seeded so that both functions receive the same "random" input.
function reseed(n) {
  let s = Number(n) * 2654435761 >>> 0;
  Math.random = () => { s = s + 0x6d2b79f5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

const thenable = x => typeof x?.then === 'function';
let make;
const input = async () => { reseed(seed); return make ? make() : undefined; };
/** Does calling fn change the input it was given? */
async function changesInput(fn) {
  if (!make) return false;
  const used = await input();
  await fn(used);
  return !isDeepStrictEqual(used, await input());
}

/** Follows arrays and objects down to the first place where a and b part, so a one-row difference is not lost in a long result. */
function parting(a, b, path = '') {
  const plain = x => x && typeof x === 'object' && (Array.isArray(x) || Object.getPrototypeOf(x) === Object.prototype);
  if (path.length < 80 && plain(a) && plain(b) && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!isDeepStrictEqual(a[key], b[key])) return parting(a[key], b[key], path + (Array.isArray(a) ? `[${key}]` : `.${key}`));
    }
  }
  return { path, a, b };
}

async function check(mod) {
  if (typeof mod.a !== 'function') return { error: `${file} must export a function named a, and b to compare it with. It exports: ${Object.keys(mod).join(', ') || 'nothing'}.` };
  const start = now(), a = await mod.a(await input());
  if (!mod.b) return { alone: true, same: true, ms: (now() - start) / 1e6 };
  const b = await mod.b(await input()), ms = (now() - start) / 1e6;
  const show = v => inspect(v, { depth: 2, breakLength: Infinity, maxArrayLength: 8, maxStringLength: 80 }).slice(0, 160);
  const same = isDeepStrictEqual(a, b), at = same ? { path: '', a, b } : parting(a, b);
  return { ms, same, at: at.path, a: show(at.a), b: show(at.b), nothing: a === undefined && b === undefined, changes: [await changesInput(mod.a) && 'a', await changesInput(mod.b) && 'b'].filter(Boolean) };
}

async function time(fn) {
  const waits = thenable(fn(await input()));
  const fresh = await changesInput(fn);
  const keep = new Array(8);
  // Inputs are read from, and results stored to, arrays the compiler cannot see through, so the call cannot be removed.
  let inputs = fresh ? [] : new Array(8).fill(await input());
  const batch = async n => {
    if (fresh) { inputs = []; for (let i = 0; i < n; i++) inputs.push(await input()); }
    const mask = fresh ? -1 : 7;
    const start = now();
    if (waits) for (let i = 0; i < n; i++) keep[i & 7] = await fn(inputs[i & mask]);
    else for (let i = 0; i < n; i++) keep[i & 7] = fn(inputs[i & mask]);
    return now() - start;
  };
  // Warm up while doubling the batch until it lasts 5 ms, then for 150 ms in all so the optimising compiler has finished.
  const limit = fresh ? 4096 : 2 ** 30;
  let n = 1, spent = 0;
  for (;;) { const ns = await batch(n); spent += ns; if (ns < 5e6 && n < limit) n *= 2; else if (spent > 150e6 || ns > 100e6 || (fresh && now() - born > 2e9)) break; }
  const samples = [];
  for (let total = 0; samples.length < 3 || (total < 100e6 && samples.length < 25);) { const ns = await batch(n); total += ns; samples.push(ns / n); if (total > 1e9) break; }
  samples.sort((x, y) => x - y);
  // The lower quartile: interruptions only ever add time, while a minimum would hide garbage collection.
  return { ns: samples[samples.length >> 2], calls: n, kept: keep.length, waits, fresh };
}

const born = now();
try {
  const mod = await import(pathToFileURL(file).href);
  make = mod.setup;
  reply(mode === 'check' ? await check(mod) : await time(mod[name]));
} catch (error) { reply({ error: error?.stack?.split('\n').slice(0, 4).join('\n') ?? String(error) }); }
