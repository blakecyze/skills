// Simulated benchmarks with a fake clock, through the same race() and judge() the tool uses.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interval, judge, median, middle, race } from '../../skills/litmus-bench/scripts/stats.mjs';

function seeded(s) { return () => { s = s + 0x6d2b79f5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// Each model returns a function giving one run's noise, as a multiplier.
const NOISE = {
  steady: r => { const g = gauss(r); return () => Math.exp(g() * 0.03); },
  interrupted: r => { const g = gauss(r); return () => Math.exp(Math.abs(g()) * 0.03 + (r() < 0.1 ? r() : 0)); },
  drifting: r => { const g = gauss(r); let w = 0; return () => { w = 0.95 * w + g() * 0.03; return Math.exp(w + g() * 0.02); }; },
};
const gauss = r => () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

async function trials(model, change, count, ms) {
  const said = { faster: 0, slower: 0, close: 0 };
  for (let t = 0; t < count; t++) {
    const random = seeded(t * 7919 + 1), noise = NOISE[model](random);
    let now = 0;
    const rounds = await race(which => { const took = 100 * (which === 'b' ? 1 + change : 1) * noise(); now += took; return took; }, { ms, clock: () => now, random });
    said[judge(rounds).word]++;
  }
  return said;
}

for (const model of Object.keys(NOISE)) {
  // 100 ms commands: 2.5 s allows 6 rounds, 60 s allows the rule to stop by itself.
  for (const ms of [2500, 60000]) {
    test(`identical commands, ${model} noise, ${ms / 1000} s: at most 5% false verdicts`, async t => {
      const said = await trials(model, 0, 400, ms);
      t.diagnostic(JSON.stringify(said));
      assert.ok(said.faster + said.slower <= 20, JSON.stringify(said));
    });
  }
  test(`a real 5% slowdown, ${model} noise, 60 s: found, and never called faster`, async t => {
    const said = await trials(model, 0.05, 200, 60000);
    t.diagnostic(JSON.stringify(said));
    assert.ok(said.slower >= 160, JSON.stringify(said));
    assert.equal(said.faster, 0);
  });
}

test('the interval holds the true difference about 95% of the time', () => {
  const g = gauss(seeded(5));
  let held = 0;
  for (let t = 0; t < 1000; t++) { const i = interval(Array.from({ length: 12 }, () => 0.02 + g() * 0.05)); if (i.lo <= 0.02 && i.hi >= 0.02) held++; }
  assert.ok(held > 930 && held < 975, `${held} of 1000`);
});

test('too few pairs give no interval, so no verdict', () => {
  const j = judge([{ a: [100, 101], b: [50, 51] }, { a: [100, 102], b: [50, 52] }]);
  assert.equal(j.word, 'close');
  assert.equal(j.diff.lo, -Infinity);
});

test('median and its interval', () => {
  assert.equal(median([3, 1, 2]), 2);
  const m = middle([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual([m.mid, m.lo, m.hi], [5.5, 2, 9]);
});
