// The statistics behind every verdict. No I/O, so the tests can simulate thousands of benchmarks.

export const quantile = (sorted, p) => {
  const i = p * (sorted.length - 1), lo = Math.floor(i);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (i - lo);
};
export const sort = values => Float64Array.from(values).sort();
export const median = values => quantile(sort(values), 0.5);

/** Largest k where a signed-rank sum of k or less has probability at most alpha / 2, or -1 when n is too small. */
function signedRankCut(n, alpha) {
  const top = n * (n + 1) / 2;
  if (n > 60) return Math.floor(top / 2 - (alpha === 0.05 ? 1.96 : 2.2414) * Math.sqrt(n * (n + 1) * (2 * n + 1) / 24));
  const ways = new Float64Array(top + 1);
  ways[0] = 1;
  for (let rank = 1; rank <= n; rank++) for (let sum = top; sum >= rank; sum--) ways[sum] += ways[sum - rank];
  let seen = 0, cut = -1;
  for (let sum = 0; sum <= top; sum++) { seen += ways[sum] / 2 ** n; if (seen > alpha / 2) break; cut = sum; }
  return cut;
}

/**
 * Centre and interval of paired differences: the median of all pairwise averages, with the exact signed-rank interval.
 * Run order is shuffled, so identical commands give symmetric differences and the error rate holds at any sample size.
 * A percentile bootstrap called identical commands different 6 to 12% of the time below 12 pairs, so it is not used.
 */
export function interval(diffs, alpha = 0.05) {
  const n = diffs.length, walsh = new Float64Array(n * (n + 1) / 2);
  let k = 0;
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) walsh[k++] = (diffs[i] + diffs[j]) / 2;
  walsh.sort();
  const cut = signedRankCut(n, alpha);
  return { mid: quantile(walsh, 0.5), lo: cut < 0 ? -Infinity : walsh[cut], hi: cut < 0 ? Infinity : walsh[walsh.length - 1 - cut] };
}

/**
 * Each round holds two runs of A and two of B. A against B gives the difference; A against A and B against B, from the
 * same runs, give the noise. A verdict needs an interval clear of zero and a difference larger than that noise.
 */
export function judge(rounds, get = x => x, alpha = 0.05) {
  const a = rounds.flatMap(r => r.a.map(get)), b = rounds.flatMap(r => r.b.map(get));
  const L = x => Math.log(Math.max(x, 1e-9));
  const diff = interval(rounds.flatMap(r => [0, 1].map(i => L(get(r.b[i])) - L(get(r.a[i])))), alpha);
  const same = interval(rounds.flatMap(r => [L(get(r.a[1])) - L(get(r.a[0])), L(get(r.b[1])) - L(get(r.b[0]))]), alpha);
  const noise = Math.max(-same.lo, same.hi);
  const clear = diff.lo > 0 || diff.hi < 0;
  const word = clear && Math.abs(diff.mid) > noise ? (diff.mid < 0 ? 'faster' : 'slower') : 'close';
  const half = (diff.hi - diff.lo) / 2;
  return { word, clear, diff, same, noise, a, b, pairs: a.length, tight: half <= Math.max(0.01, Math.abs(diff.mid) / 5) };
}

/**
 * Runs shuffled rounds until every metric's interval is tight or the time is spent. It stops on precision, never on
 * "B is winning", which would manufacture wins. `run('a' | 'b')` performs one run and returns its measurements.
 */
export async function race(run, { ms, metrics = [x => x], alpha = 0.05, least = 5, most = 150, clock = () => performance.now(), random = Math.random }) {
  const rounds = [], began = clock();
  let nextLook = least;
  while (rounds.length < most) {
    const order = ['a', 'b', 'a', 'b'];
    for (let i = 3; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const round = { a: [], b: [] };
    for (const which of order) round[which].push(await run(which));
    rounds.push(round);
    const spent = clock() - began;
    if (rounds.length >= 3 && spent + spent / rounds.length > ms) break;
    if (rounds.length < nextLook) continue;
    nextLook = Math.ceil(rounds.length * 1.15);
    if (metrics.every(get => judge(rounds, get, alpha).tight)) break;
  }
  return rounds;
}

/** One thing alone: repeat until the median is known to within 2%, or the time is spent. */
export async function solo(run, { ms, get = x => x, least = 10, most = 500, clock = () => performance.now() }) {
  const runs = [], began = clock();
  while (runs.length < most) {
    runs.push(await run());
    const spent = clock() - began;
    if (spent + spent / runs.length > ms) break;
    if (runs.length >= least) { const m = middle(runs.map(get)); if ((m.hi - m.lo) / 2 <= m.mid * 0.02) break; }
  }
  return runs;
}

/** Median with its exact 95% interval from the binomial distribution, plus the middle half of the runs. */
export function middle(values) {
  const s = sort(values), n = s.length;
  let p = 0.5 ** n, seen = 0, k = 0;
  if (n > 1000) k = Math.floor(n / 2 - 0.98 * Math.sqrt(n));
  else for (; ; k++) { seen += p; if (seen > 0.025) break; p *= (n - k) / (k + 1); }
  return { mid: quantile(s, 0.5), lo: k ? s[k - 1] : -Infinity, hi: k ? s[n - k] : Infinity, q1: quantile(s, 0.25), q3: quantile(s, 0.75), n };
}
