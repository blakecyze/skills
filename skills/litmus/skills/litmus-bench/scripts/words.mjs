// Turns numbers into the sentences the tool prints. No I/O, so the tests can check the wording.

import { median } from './stats.mjs';

export function time(ms) {
  if (!ms) return '0 ms';
  const [unit, by] = ms >= 1000 ? ['s', 1e-3] : ms >= 1 ? ['ms', 1] : ms >= 1e-3 ? ['µs', 1e3] : ['ns', 1e6];
  const n = ms * by;
  return `${n.toFixed(n >= 99.95 ? 0 : n >= 9.995 ? 1 : 2)} ${unit}`;
}
export const pct = (log, digits = 1) => `${Math.abs(Math.expm1(log) * 100).toFixed(digits)}%`;
export const signed = log => `${log < -0.0005 ? '−' : '+'}${pct(log)}`;

/** The verdict in words. Percentages are of A's time, so "10% less" means B takes 0.9 of what A took. */
export function verdict(j, what = '') {
  const { word, diff, noise, clear } = j, subject = what ? `${what}: B` : 'B';
  if (!Number.isFinite(diff.lo)) return `NO VERDICT  ${subject}: ${j.pairs} pairs of runs are too few. Raise --time`;
  const gap = time(Math.abs(Math.expm1(diff.mid)) * median(j.a));
  const [near, far] = [diff.lo, diff.hi].sort((x, y) => Math.abs(x) - Math.abs(y));
  if (word !== 'close') return `${word.toUpperCase()}  ${subject} takes ${pct(diff.mid)} ${word === 'faster' ? 'less' : 'more'}, about ${gap} (95% interval ${pct(near)} to ${pct(far)})`;
  if (clear) return `TOO CLOSE TO CALL  ${subject} leans ${diff.mid < 0 ? 'faster' : 'slower'} by ${pct(diff.mid)}, but identical runs here differ by up to ${pct(noise)}`;
  // Rounded up, so the sentence never claims more than the interval does.
  const most = Math.max(Math.abs(Math.expm1(diff.lo)), Math.abs(Math.expm1(diff.hi))) * 100, bound = most < 2 ? Math.ceil(most * 10) / 10 : Math.ceil(most);
  return `TOO CLOSE TO CALL  ${subject} is between ${signed(diff.lo)} and ${signed(diff.hi)} of A, so any real difference is at most ${bound}% either way${j.tight ? '' : '. To narrow that, quieten the machine or raise --time'}`;
}

/** 4 when anything judged is slower, 1 when there were too few runs to judge, otherwise 0. Too close to call is a 0. */
export const exitCode = judged => judged.some(j => j.word === 'slower') ? 4 : judged.some(j => !Number.isFinite(j.diff.lo)) ? 1 : 0;

/** What it ran on, and whether that machine can be trusted. */
export function machineLines({ text, unfit }, compared) {
  if (!unfit.length) return [`machine  ${text}`];
  return [`machine  ${text}`, `UNFIT    ${unfit.join('; ')}. ${compared ? 'A against B still holds, but absolute times are inflated' : 'These times are inflated. Old against new, measured in one run, would still hold'}.`];
}
