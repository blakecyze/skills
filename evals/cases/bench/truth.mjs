// Establishes the right answer for each pair on this machine: node truth.mjs > truth.json
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
const here = new URL('./files/pairs/', import.meta.url), truth = {};
const one = `const m = await import(process.argv[1]); const f = m[process.argv[2]]; let n = 1, t, sink; for (;;) { const a = performance.now(); for (let i = 0; i < n; i++) sink = f(m.input); t = performance.now() - a; if (t > 25) break; n *= 2; } const s = []; for (let k = 0; k < 7; k++) { const a = performance.now(); for (let i = 0; i < n; i++) sink = f(m.input); s.push((performance.now() - a) / n); } globalThis.x = sink; console.log(s.sort((a, b) => a - b)[3])`;
for (const file of readdirSync(here)) {
  const ratios = [], url = new URL(file, here).href, time = which => Number(execFileSync('node', ['--input-type=module', '-e', one, url, which]));
  for (let i = 0; i < 30; i++) { const flip = i % 2; const a = flip ? 0 : time('oldVersion'), b = time('newVersion'), c = flip ? time('oldVersion') : a; ratios.push(b / c); }
  ratios.sort((a, b) => a - b); const r = ratios[15];
  console.error(file, r.toFixed(3), ratios[3].toFixed(3), ratios[26].toFixed(3));
  truth[file.replace('.mjs', '')] = r < 0.98 ? 'faster' : r > 1.02 ? 'slower' : 'same';
}
console.log(JSON.stringify(truth));
