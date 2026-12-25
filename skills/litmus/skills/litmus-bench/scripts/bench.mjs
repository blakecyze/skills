#!/usr/bin/env node
// Bench: says whether B is faster than A, or whether a page is heavy, and refuses to call noise a win.

import { fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Fail, main } from './chrome.mjs';
import { machine } from './machine.mjs';
import { benchPage } from './page.mjs';
import { judge, median, middle, race, solo, sort } from './stats.mjs';
import { exitCode, machineLines, pct, signed, time, verdict } from './words.mjs';

const HELP = `bench: is it faster, and is it heavy?

  node bench.mjs cmd "A" ["B"]            Time shell commands. A is the old one, B the new one.
  node bench.mjs fn file.mjs              Time exported functions a and b, each in fresh processes.
                                          Optional export setup() returns the input passed to both.
  node bench.mjs page A [B]               Weigh a URL, an .html file, or a build folder (served for you, gzipped)

Options
  --time S            Time budget in seconds (default 60; it stops sooner once the answer is clear)
  --json              Print the numbers as JSON

cmd
  --before "CMD"      Untimed command before every run, such as clearing a cache
  --cwd DIR           Where to run

fn
  --different         Time the functions even though their results differ

page
  --do "<actions>"    Measure an interaction instead of the load. Actions, separated by semicolons:
                      click SEL · hover SEL · leave · focus SEL · press KEY · type TEXT · scroll PX · down SEL · up · wait MS
  --before "<actions>"  Untimed actions first, to reach the starting state
  --ms N              Time to keep watching after the last action (default 1000)
  --cpu N             CPU slowdown (default 4, roughly a mid-range phone when run on a fast laptop)
  --net MBPS|off      Network speed with 40 ms latency (default 10)
  --size WxH          Viewport (default 1280x800). --theme light|dark
  --limit "k=v,..."   Budgets: total, js, css, img, font in KB; lcp, block, response in ms; cls; late in frames

Exit 0 FASTER, TOO CLOSE TO CALL, or within budget, 1 failed to run or NO VERDICT, 2 bad command, 3 missing browser or Node,
4 SLOWER, over budget, or a and b disagree. So 0 means "not shown to be slower"; only the word FASTER means a win.`;

const here = dirname(fileURLToPath(import.meta.url));

/** Two rows on one axis, so overlap and double humps are visible in plain text. */
function strips(a, b, unit) {
  const all = sort([...a, ...b]), lo = all[0], hi = all[Math.floor((all.length - 1) * 0.97)], W = 44, bars = ' ▁▂▃▄▅▆▇█';
  if (!(hi > lo)) return [];
  const row = values => {
    const bins = new Array(W).fill(0);
    for (const v of values) if (v <= hi) bins[Math.min(W - 1, Math.floor((v - lo) / (hi - lo) * W))]++;
    const top = Math.max(...bins);
    return bins.map(n => bars[n ? Math.max(1, Math.round(n / top * 8)) : 0]).join('');
  };
  return [`  A |${row(a)}|`, `  B |${row(b)}|`, `     ${unit(lo).padEnd(W - unit(hi).length)}${unit(hi)}`];
}

const stats = (label, values, extra = '') => {
  const m = middle(values);
  return `${label}  median ${time(m.mid)}, middle half ${time(m.q1)} to ${time(m.q3)}, ${m.n} runs${extra}`;
};

// ---------- commands

let running;
const stop = () => { if (running) try { process.kill(process.platform === 'win32' ? running : -running, 'SIGKILL'); } catch { /* already gone */ } };
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stop(); process.exit(130); });

/** Runs one command. The shell's own `times` gives CPU time, which other programs on the machine disturb far less. */
function runOnce(command, { cwd, longest }) {
  const win = process.platform === 'win32';
  return new Promise((ok, no) => {
    const hash = createHash('sha1');
    let tail = '', cpu = '', late;
    const start = performance.now();
    const child = win ? spawn(command, { cwd, shell: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] })
      : spawn('/bin/sh', ['-c', '(eval "$1") 3>&-; code=$?; times >&3; exit $code', 'sh', command], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
    running = child.pid;
    let end;
    child.once('exit', () => { end = performance.now(); });
    child.stdout.on('data', d => hash.update(d));
    child.stderr.on('data', d => { tail = (tail + d).slice(-600); });
    child.stdio[3].on('data', d => { cpu += d; });
    const timer = setTimeout(() => { late = true; stop(); }, longest);
    child.once('error', error => { clearTimeout(timer); no(new Fail(`Could not run "${command}": ${error.message}`)); });
    child.once('close', code => {
      clearTimeout(timer);
      running = undefined;
      if (late) return no(new Fail(`"${command}" was still running after ${time(longest)}, so it was stopped. Does it exit by itself?`));
      if (code) return no(new Fail(`"${command}" exited with ${code}, so its time means nothing.${tail ? `\n${tail.trim()}` : ''}`));
      // The second line of `times` is the children: user, then system.
      const spent = [...(cpu.trim().split('\n')[1] ?? '').matchAll(/(\d+)m([\d.]+)s/g)].reduce((sum, [, m, s]) => sum + (m * 60 + Number(s)) * 1000, 0);
      ok({ ms: end - start, cpu: spent, out: hash.digest('hex') });
    });
  });
}

async function benchCmd([a, b, ...extra], args, ms) {
  if (!a) throw new Fail('Name a command: cmd "npm run build".', 2);
  if (extra.length) throw new Fail('cmd takes one or two commands. Quote each one.', 2);
  const options = { cwd: args.cwd && resolve(args.cwd), longest: Math.max(ms * 5, 120000) };
  const run = async command => { if (args.before) await runOnce(args.before, options); return runOnce(command, options); };
  const notes = [], wall = r => r.ms;

  // Warm up, discard the times, and learn what each command prints.
  const warm = { a: [await run(a)], b: b ? [await run(b)] : [] };
  if (warm.a[0].ms + (warm.b[0]?.ms ?? 0) < ms / 4) { warm.a.push(await run(a)); if (b) warm.b.push(await run(b)); }
  const quick = which => Math.min(...warm[which].map(wall)), first = quick('a') + (b ? quick('b') : 0);
  if (b && ms < first * 6) {
    throw new Fail(`One run of each takes ${time(first)} together, and a verdict needs at least 6 of each. Rerun with --time ${Math.ceil(first * 7.5 / 1000)}.\nSeen while warming up, which proves nothing: A ${time(quick('a'))}, B ${time(quick('b'))}.`);
  }
  if (first < 100) {
    const empty = [];
    while (empty.length < 5) empty.push((await runOnce(':', options)).ms);
    const shell = median(empty);
    if (shell > first / (b ? 2 : 1) * 0.1) notes.push(`about ${time(shell)} of every run is starting the shell, which hides part of the difference`);
  }
  if (!b) {
    const runs = await solo(() => run(a), { ms, get: wall });
    const m = middle(runs.map(wall)), cpu = median(runs.map(r => r.cpu));
    return { lines: [stats('A', runs.map(wall), cpu ? `, CPU ${time(cpu)}` : ''), `The median is known to be within ${time(m.lo)} to ${time(m.hi)} (95%).`], notes, code: 0, data: { median: m.mid, interval: [m.lo, m.hi], runs: runs.map(wall) } };
  }
  const steady = list => list.length > 1 && list[0].out === list[1].out;
  if (steady(warm.a) && steady(warm.b) && warm.a[0].out !== warm.b[0].out) notes.push('A and B print different output. Check that B still does the same job');
  const rounds = await race(which => run(which === 'a' ? a : b), { ms, metrics: [wall] });
  const j = judge(rounds, wall), c = judge(rounds, r => r.cpu);
  const cpu = v => { const m = median(v); return m ? `, CPU ${time(m)}` : ''; };
  if (j.word === 'close' && c.word !== 'close' && median(c.a) > 5) notes.push(`CPU time does differ: B uses ${pct(c.diff.mid)} ${c.word === 'faster' ? 'less' : 'more'} (${time(median(c.a))} to ${time(median(c.b))})`);
  return report(j, notes, `A  ${a}`, `B  ${b}`, cpu(c.a), cpu(c.b));
}

function report(j, notes, nameA, nameB, extraA = '', extraB = '') {
  return {
    lines: [nameA, stats('  ', j.a, extraA), nameB, stats('  ', j.b, extraB), ...strips(j.a, j.b, time), '', verdict(j),
      `noise    the same command against itself, in the same runs: ${signed(j.same.lo)} to ${signed(j.same.hi)}`],
    notes, code: exitCode([j]), compared: true,
    data: { verdict: j.word, change: Math.expm1(j.diff.mid), interval: [Math.expm1(j.diff.lo), Math.expm1(j.diff.hi)], noise: Math.expm1(j.noise), medianA: median(j.a), medianB: median(j.b), pairs: j.pairs },
  };
}

// ---------- functions

function worker(argv, longest) {
  return new Promise((ok, no) => {
    const child = fork(join(here, 'fn-worker.mjs'), argv, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], detached: process.platform !== 'win32' });
    running = child.pid;
    let answer, tail = '', late;
    child.stderr.on('data', d => { tail = (tail + d).slice(-600); });
    const timer = setTimeout(() => { late = true; stop(); }, longest);
    child.on('message', m => { answer = m; });
    child.once('close', code => {
      clearTimeout(timer);
      running = undefined;
      if (late) no(new Fail(`${argv[0] === 'check' ? 'Calling a and b' : argv[2]} took longer than ${time(longest)}. Give it a smaller input.`));
      else if (!answer) no(new Fail(`The process timing it ended early (${code}).${tail ? `\n${tail.trim()}` : ''}`));
      else if (answer.error) no(new Fail(answer.error));
      else ok(answer);
    });
  });
}

async function benchFn([file, ...extra], args, ms) {
  if (!file || extra.length) throw new Fail('fn takes one file that exports a, b, and optionally setup.', 2);
  const path = resolve(file), longest = Math.max(ms, 30000), notes = [];
  if (!existsSync(path)) throw new Fail(`No such file: ${file}`, 2);
  const seen = await worker(['check', path], longest);
  if (!seen.same && !args.different) {
    return { lines: ['DIFFERENT RESULTS  a and b do not return the same thing for the same input, so nothing was timed.', ...seen.at ? [`First difference, at result${seen.at}:`] : [], `  a  ${seen.a}`, `  b  ${seen.b}`, 'Fix b, or pass --different if this is intended.'], notes, code: 4, data: { verdict: 'different', at: seen.at, a: seen.a, b: seen.b } };
  }
  if (seen.nothing) notes.push('a and b both return undefined, so their results could not be compared. Return what they compute');
  if (seen.changes?.length) notes.push(`${seen.changes.join(' and ')} changes its input, so setup() ran again before every call, untimed`);
  // Six processes each, and about five calls in every one of them.
  const need = seen.ms * 30;
  if (need > ms * 1.2) throw new Fail(`One call of each takes ${time(seen.ms)} together. Give them a smaller input, or rerun with --time ${Math.ceil(need / 1000)}.`);
  let calls = 0, last;
  const run = async which => {
    last = await worker(['time', path, which, String(1 + (calls++ >> 2))], longest);
    return last.ns / 1e6;
  };
  const tiny = v => { if (v < 3e-6) notes.push('a call this short is mostly the cost of the loop around it. Give it a larger input'); };
  if (seen.alone) {
    const runs = await solo(() => run('a'), { ms }), m = middle(runs);
    tiny(m.mid);
    return { lines: [stats('a', runs, `, ${last.calls} calls each batch`)], notes, code: 0, data: { median: m.mid, interval: [m.lo, m.hi], runs } };
  }
  const j = judge(await race(run, { ms }));
  tiny(Math.min(median(j.a), median(j.b)));
  return report(j, notes, 'a  time per call, one process per run', 'b');
}

// ----------

await main(HELP, ['json', 'different'], async args => {
  const [mode, ...rest] = args._, seconds = Number(args.time ?? 60);
  if (!(seconds > 0)) throw new Fail('--time is a number of seconds.', 2);
  const kinds = { cmd: benchCmd, fn: benchFn, page: benchPage };
  if (!kinds[mode]) throw new Fail(`Start with cmd, fn, or page, not "${mode ?? ''}".`, 2);
  const allowed = { cmd: ['before', 'cwd'], fn: ['different'], page: ['do', 'before', 'ms', 'cpu', 'net', 'size', 'theme', 'limit'] }[mode];
  for (const name of Object.keys(args)) if (!['_', 'time', 'json', ...allowed].includes(name)) throw new Fail(`${mode} has no --${name}.`, 2);
  const host = await machine(), result = await kinds[mode](rest, args, seconds * 1000, host);
  if (args.json) console.log(JSON.stringify({ ...result.data, notes: result.notes, machine: host.text, unfit: host.unfit }, null, 1));
  else console.log([...result.lines, ...result.notes.map(n => `note     ${n}.`), ...machineLines(host, result.compared)].join('\n'));
  return result.code;
});
