// The sentences and exit codes, checked against intervals made by hand.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { exitCode, machineLines, verdict } from '../../skills/litmus-bench/scripts/words.mjs';

const made = (word, lo, hi, more = {}) => ({ word, clear: lo > 0 || hi < 0, tight: false, noise: 0.01, pairs: 40, a: [100], b: [100], diff: { lo: Math.log1p(lo), mid: Math.log1p((lo + hi) / 2), hi: Math.log1p(hi) }, ...more });

test('too close to call says what the interval rules out, and never more than that', () => {
  assert.match(verdict(made('close', -0.055, 0.026)), /between −5\.5% and \+2\.6% of A, so any real difference is at most 6% either way\. To narrow that/);
  assert.match(verdict(made('close', -0.143, 0.128)), /at most 15% either way/);
  assert.match(verdict(made('close', -0.02, 0.4)), /at most 40% either way|at most 41% either way/);
  const tight = verdict(made('close', -0.004, 0.0062, { tight: true }), 'largest paint');
  assert.match(tight, /largest paint: B is between .* at most 0\.7% either way$/);
});

test('a lean smaller than the noise, and too few runs, have their own words', () => {
  assert.match(verdict(made('close', -0.3, -0.1, { noise: Math.log(1.36) })), /leans faster by 20\.0%, but identical runs here differ by up to 36\.0%/);
  assert.match(verdict({ ...made('close', 0, 0), pairs: 4, diff: { lo: -Infinity, mid: 0, hi: Infinity } }), /^NO VERDICT .*4 pairs/);
});

test('exit codes match what --help and SKILL.md promise', () => {
  const none = { word: 'close', diff: { lo: -Infinity, mid: 0, hi: Infinity } };
  const cases = [[['faster'], 0], [['close'], 0], [['slower'], 4], [['faster', 'slower'], 4]];
  for (const [words, code] of cases) assert.equal(exitCode(words.map(w => made(w, -0.1, 0.1))), code, words.join());
  assert.equal(exitCode([none]), 1);
  const { stdout } = spawnSync(process.execPath, [resolve(import.meta.dirname, '../../skills/litmus-bench/scripts/bench.mjs'), '--help'], { encoding: 'utf8' });
  assert.match(stdout, /Exit 0 FASTER, TOO CLOSE TO CALL, or within budget, 1 failed to run or NO VERDICT/);
  assert.match(stdout, /4 SLOWER/);
});

test('the unfit line only speaks of A and B when both were run', () => {
  const host = { text: 'laptop', unfit: ['Low Power Mode is on'] };
  assert.match(machineLines(host, true)[1], /A against B still holds/);
  assert.doesNotMatch(machineLines(host, false)[1], /A against B/);
  assert.equal(machineLines({ text: 'laptop', unfit: [] }, true).length, 1);
});
