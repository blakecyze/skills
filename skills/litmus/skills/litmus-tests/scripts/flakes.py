#!/usr/bin/env python3
"""Reruns a test command, counts what fails, then changes one thing at a time to find out why."""

import argparse
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import time
from collections import Counter
from math import ceil, comb, log, sqrt
from pathlib import Path

sys.dont_write_bytecode = True
import runner
from runner import Fail

HERE = Path(__file__).resolve().parent
WHOLE = 'the whole run'
ZONES = ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata']  # UTC+14 and UTC-11: one of them is always on another date


# ---------------------------------------------------------------- arithmetic

def interval(k, n):
    """Wilson 95% interval for a rate."""
    if not n:
        return 0, 1
    z, p = 1.96, k / n
    mid, half, den = p + z * z / (2 * n), z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)), 1 + z * z / n
    return max(0, (mid - half) / den), min(1, (mid + half) / den)


def more(a, b):
    """Fisher's exact test, one-sided: the chance of seeing a rate this much higher in a than in b by luck."""
    (k, n), (j, m) = a, b
    if not n or not m:
        return 1
    return sum(comb(n, x) * comb(m, k + j - x) for x in range(k, min(n, k + j) + 1) if 0 <= k + j - x <= m) / comb(n + m, k + j)


def pct(x):
    return f'{x * 100:.0f}%'


def rate(k, n):
    lo, hi = interval(k, n)
    return f'{k} of {n} ({pct(k / n)}; true rate {pct(lo)} to {pct(hi)})'


# ---------------------------------------------------------------- runners

def words(name):
    """`file > suite > test` or `suite › test` as the text that a name filter matches."""
    parts = re.split(r' [>›] ', name)
    return re.escape(' '.join(p for p in parts if not re.search(r'\.[cm]?[jt]sx?(:\d+)*$|^\|', p))).replace('\\ ', ' ')


RUNNERS = {  # word to look for: (flags always, shuffled, one at a time, only this test)
    'vitest': ('--retry=0', '--sequence.shuffle --sequence.seed={seed}', '--no-file-parallelism', lambda n: f'-t {shlex.quote(words(n))}'),
    'jest': ('', '--randomize --seed={seed}', '--runInBand', lambda n: f'-t {shlex.quote(words(n))}'),
    'playwright': ('--retries=0', '', '--workers=1', lambda n: f'-g {shlex.quote(words(n))}'),
    'go test': ('-count=1', '-shuffle={seed}', '-p=1 -parallel=1', lambda n: '-run ' + shlex.quote('/'.join(f'^{re.escape(p)}$' for p in n.split('/')))),
    'cargo test': ('', '', '-- --test-threads=1', lambda n: f'-- --exact {shlex.quote(n)}'),
    'flutter test': ('', '--test-randomize-ordering-seed={seed}', '--concurrency=1', lambda n: f'--plain-name {shlex.quote(n.split(": ")[-1])}'),
    'dart test': ('', '--test-randomize-ordering-seed={seed}', '--concurrency=1', lambda n: f'--plain-name {shlex.quote(n.split(": ")[-1])}'),
    'swift test': ('', '', '--no-parallel', lambda n: '--filter ' + shlex.quote(re.escape(n.replace(' ', '/')).replace('\\/', '/'))),
    'rspec': ('', '--order rand:{seed}', '', lambda n: ''),
    'phpunit': ('', '--order-by=random --random-order-seed={seed}', '', lambda n: f'--filter {shlex.quote(re.escape(n.split("::")[-1]))}'),
    'node --test': ('', '', '--test-concurrency=1', lambda n: f'--test-name-pattern={shlex.quote("^" + re.escape(n) + "$")}'),
    'unittest': ('', '', '', None),
}


class Command:
    """Knows how to ask the runner behind a command for another order, one test at a time, or a single test."""

    def __init__(self, text, cwd):
        self.text, self.name, self.npm = text, None, False
        body = text
        m = re.fullmatch(r'\s*(npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)(.*)', text)
        if m and (cwd / 'package.json').exists():
            script = json.loads((cwd / 'package.json').read_text()).get('scripts', {}).get({'t': 'test'}.get(m[2], m[2]))
            if script:
                body, self.npm = script, m[1] == 'npm' and ' -- ' not in text
        if re.search(r'\bpytest\b|\bpy\.test\b', body):
            self.name = 'pytest'
            return
        for name in RUNNERS:
            hit = re.search(r'(?<![\w/.-])' + name.replace(' ', r'\s+(?:[^;&|]*\s)?') + r'(?![\w-])', body) or re.search(rf'/{name}(?![\w./-])', body)
            if hit:
                self.name = name
                self.closed = bool(re.search(r'&&|;|\|', body[hit.end():]))  # flags at the end would go to another program
                if name == 'node --test' and body is not text:
                    self.text, self.npm = f'PATH="$PWD/node_modules/.bin:$PATH"; {body}', False
                return

    def with_flags(self, flags):
        if self.name == 'node --test':
            return re.sub(r'(--test)(?![\w-])', lambda m: f'{m[1]} {flags}', self.text, count=1)
        if flags.startswith('-- ') and ' -- ' in self.text:
            flags = flags[3:]
        return f'{self.text} {"-- " if self.npm else ""}{flags}'

    def variant(self, how=None, value=None):
        """Returns (command, extra environment), or None when this runner has no such option."""
        if self.name == 'pytest':
            env = {'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONPATH': os.pathsep.join(filter(None, [str(HERE), os.environ.get('PYTHONPATH')])),
                   'PYTEST_ADDOPTS': os.environ.get('PYTEST_ADDOPTS', '') + ' -p litmus_order'}
            if how == 'serial':
                one = re.sub(r'(\s-n[ =]?|--numprocesses[ =])(\w+)', r'\g<1>0', self.text)
                return (one, env) if one != self.text else None
            return self.text, {**env, **({'LITMUS_SEED': str(value)} if how == 'shuffled' else {'LITMUS_ONLY': '\n'.join(value)} if how == 'only' else {})}
        if not self.name or self.closed:
            return None if how else (self.text, {})
        always, shuffled, serial, only = RUNNERS[self.name]
        if self.name == 'unittest' and how == 'only':
            m = re.fullmatch(r'(\w+) \(([\w.<>]+)\)', value[0])
            target = m and (m[2] if m[2].endswith('.' + m[1]) else f'{m[2]}.{m[1]}')
            return (re.sub(r'(-m\s+unittest)\b.*', lambda x: f'{x[1]} {target}', self.text), {}) if m and '-m' in self.text and 'discover' not in self.text else None
        extra = {'shuffled': shuffled.format(seed=value), 'serial': serial, 'only': only(value[0]) if how == 'only' and only else ''}.get(how, '')
        if how and not extra:
            return None
        flags = ' '.join(filter(None, [always, extra]))
        return (self.with_flags(flags) if flags else self.text), {}


# ---------------------------------------------------------------- experiments

class Lab:
    def __init__(self, a, cwd):
        self.a, self.cwd, self.command = a, cwd, Command(a.test, cwd)
        self.logs = Path(tempfile.mkdtemp(prefix='litmus-flakes-'))
        self.deadline = time.monotonic() + a.budget
        self.kept, self.seeds, self.error = {}, {}, {}
        self.secs = []

    def once(self, how=None, value=None, env=None):
        """One run. Returns the set of tests that failed, or None if this variant is unavailable or time is up."""
        variant = self.command.variant(how, value)
        if not variant or runner.stop.is_set():
            return None
        full = {**os.environ, **variant[1], **(env or {})}
        full.setdefault('CI', '1')
        r = runner.run(variant[0], self.cwd, full, self.a.timeout)
        if r.stopped:
            return None
        self.secs.append(r.secs)
        failed = set() if r.ok else set(runner.failures(r.out)) or {WHOLE}
        for name in failed:
            if name not in self.error:
                self.error[name] = 'timed out' if r.hung else self.message(r.out, name)
                self.kept[name] = self.keep(r.out, 'fail')
        if not failed and 'pass' not in self.kept:
            self.kept['pass'] = self.keep(r.out, 'pass')
        self.last = r
        return failed

    def keep(self, out, kind):
        path = self.logs / f'{len(self.kept) + 1}-{kind}.log'
        path.write_text(out)
        return path

    @staticmethod
    def message(out, name):
        at = max(out.find(name.split('::')[-1]), 0)
        for part in (out[at:], out):
            for pattern in (r'^E\s+(\S.*)$', r'panicked at .*\n(\S.*)$', r'^[ \t]+error: (?:\|-\n\s+)?(\S.*)$', r'^(.*(?:\w*(?:Error|Exception)\b|panicked|xpected).*)$'):
                m = re.search(pattern, part, re.M)
                if m:
                    return ' '.join(m[1].split())[:160]
        after = [l.strip() for l in out[at:].splitlines()[1:] if l.strip()]
        return after[0][:160] if after else ''

    def series(self, count, how=None, value=None, env=None, until=None):
        """Runs a variant several times. Returns (failures per test, runs done)."""
        failed, done = Counter(), 0
        for i in range(count):
            if time.monotonic() > (until or self.deadline):
                break
            got = self.once(how, value(i) if callable(value) else value, env(i) if callable(env) else env)
            if got is None:
                break
            done += 1
            failed.update(got)
            if how == 'shuffled':
                for name in got:
                    self.seeds.setdefault(name, value(i))
        return failed, done

    def busy(self, count):
        """The same runs with three busy loops per core, which slows everything about fourfold."""
        spin = f'import os\nwhile os.getppid() == {os.getpid()}:\n for _ in range(9**6): pass'
        hogs = [subprocess.Popen([sys.executable, '-c', spin]) for _ in range(3 * (os.cpu_count() or 4))]
        try:
            return self.series(count)
        finally:
            for h in hogs:
                h.kill()
                h.wait()

    def order_of(self, seed):
        record = self.logs / 'order.txt'
        self.once('shuffled', seed, {'LITMUS_RECORD': str(record)}) if seed is not None else self.once(env={'LITMUS_RECORD': str(record)})
        return record.read_text().split('\n') if record.exists() else []

    def culprit(self, test, seed, want_fail):
        """pytest only. Halves the tests that ran before `test` until one is left that makes it fail (or lets it pass)."""
        order = self.order_of(seed)
        if test not in order:
            return None
        before = order[:order.index(test)]
        effect = lambda some: (lambda got: got is not None and (test in got) == want_fail)(self.once('only', [*some, test]))
        if not before or not effect(before):
            return None
        while len(before) > 1:
            half = len(before) // 2
            if effect(before[:half]):
                before = before[:half]
            elif effect(before[half:]):
                before = before[half:]
            else:
                return None  # it takes tests from both halves
            if time.monotonic() > self.deadline:
                return None
        return before[0] if all(effect(before) for _ in range(3)) else None


def enough(k, n, runs):
    """How many clean runs of a variant it takes before 'it never fails like this' means something."""
    floor = max(5, runs // 2)
    return max(floor, min(2 * runs, ceil(log(0.003) / log(1 - k / n)))) if 0 < k < n else floor


def diagnose(lab, test, seen):
    """The cause that the comparisons support, in one or two sentences."""
    base, sure = seen['as given'], lambda a, b: more(a, b) < 0.05
    shuffled, alone, serial, busy = (seen.get(k) for k in ('shuffled', 'alone', 'one at a time', 'busy machine'))
    for zone in [z for z in ZONES if seen.get(z) and seen[z][0] == seen[z][1]]:
        failed, n = lab.series(4, env={'TZ': zone})  # two failures could be luck, so ask again
        seen[zone] = (seen[zone][0] + failed[test], seen[zone][1] + n)
        if seen[zone][0] == seen[zone][1] and sure(seen[zone], base):
            return 'time', f'It fails every time with TZ={zone}. Something reads the local clock or date: pass the time in, or fix the zone in the test.'
    if alone and alone[0] == alone[1] and sure(alone, base):
        who = lab.command.name == 'pytest' and lab.culprit(test, None, False)
        return 'order', f'It always fails on its own, so it leans on something an earlier test sets up{f": {who} (confirmed: the pair passes)" if who else ""}. Give it its own setup.'
    if alone and not alone[0] and lab.command.name == 'pytest' and test in lab.seeds:
        who = lab.culprit(test, lab.seeds[test], True)
        if who:
            return 'order', f'It passes alone and fails after {who} (confirmed 3 times: just those two, in that order). Find what that test leaves behind and undo it there.'
    if alone and not alone[0] and (shuffled and sure(shuffled, alone) or sure(base, alone)):
        if serial and not serial[0] and sure(base, serial):
            return 'shared state', 'It passes alone and when tests run one at a time. Tests that run together share a file, port, database row or global: give each its own.'
        return 'order or shared state', 'It passes alone and fails in company. Another test leaves something behind.'
    if base[0] == base[1] and not (serial and not serial[0]):
        return 'not flaky', 'It fails every time as given. Debug it as an ordinary failure.'
    if serial and not serial[0] and sure(base, serial):
        return 'shared state', 'It only fails when tests run at the same time. They share a file, port, database row or global: give each its own.'
    if busy and sure(busy, base):
        return 'async race', 'It fails more when the machine is busy. Something waits for a fixed time or does not wait at all: wait for the condition itself.'
    if alone and alone[0]:
        return 'inside the test', 'It fails alone too, in the same order, so neither order nor other tests explain it. Look for unseeded randomness, a missing await, or the clock.'
    if shuffled and sure(shuffled, base):
        return 'order', 'It fails more when the order changes. Another test leaves something behind.'
    return 'not established', 'No single change made a difference that luck could not explain. Raise --runs, or compare the failing log with the passing one.'


def main(argv):
    p = argparse.ArgumentParser(prog='flakes.py', usage='flakes.py "<test command>" [options]', description=__doc__, epilog='Exit 0 no failure seen, 1 could not run, 2 bad command, 4 failures found.')
    p.add_argument('test', help='command that runs the tests; the narrower, the more runs fit')
    p.add_argument('--runs', type=int, default=20, metavar='N', help='runs as given (default 20); each comparison gets half as many')
    p.add_argument('--timeout', type=float, default=600, metavar='S', help='seconds before one run counts as hung (default 600)')
    p.add_argument('--budget', type=float, default=540, metavar='S', help='stop after this many seconds and report (default 540)')
    p.add_argument('--count-only', action='store_true', help='only count failures, as after a fix')
    p.add_argument('--json', action='store_true')
    a = p.parse_args(argv)
    if a.runs < 1 or a.budget <= 0 or a.timeout <= 0:
        p.error('--runs, --timeout and --budget must be positive')
    runner.on_signals()
    cwd = Path.cwd()
    lab = Lab(a, cwd)

    first = lab.once()
    if first is None:
        raise Fail('Stopped before the first run finished.')
    if lab.last.code in (126, 127):
        raise Fail(f'The command could not be run.\n{runner.excerpt(lab.last.out)}')
    if re.search(r'FULL TURBO|\(cached\)|\[local cache\]|existing outputs match the cache', lab.last.out):
        raise Fail('That run came from a cache, so rerunning it measures nothing. Turn the cache off in the command (for example --force or --skip-nx-cache).')
    failed, done = lab.series(min(4, a.runs - 1))
    failed, done = failed + Counter(first), done + 1
    always = [t for t, k in failed.items() if k == done]
    in_company = any(lab.series(1, 'only', [t]) == (Counter(), 1) for t in always[:3])  # fails only next to other tests
    if done == 5 and always and len(always) == len(failed) and not in_company:
        print(f'Not flaky: failed {done} of {done} runs, the same way each time.')
        for t in always[:8]:
            print(f'  {t}\n      {lab.error[t]}')
        return 4
    again, n = lab.series(a.runs - done, until=time.monotonic() + a.budget * (1 if a.count_only else 0.45))
    failed, done = failed + again, done + n
    table = {'as given': (failed, done)}
    if not a.count_only:
        half = max(5, a.runs // 2)
        table['shuffled'] = lab.series(half, 'shuffled', lambda i: i + 1)
        if failed:
            table['one at a time'] = lab.series(enough(min(failed.values()), done, a.runs), 'serial')
        table['busy machine'] = lab.busy(half)
        for z in ZONES:
            table[z] = lab.series(2, env={'TZ': z})
    names = Counter()
    for counts, _ in table.values():
        names.update(counts)
    found = []
    for test, _ in names.most_common(5):
        seen = {k: (c[test], n) for k, (c, n) in table.items() if n}
        if not a.count_only and test != WHOLE:
            c, n = lab.series(enough(failed[test], done, a.runs), 'only', [test])
            if n:
                seen['alone'] = (c[test] + c[WHOLE], n)
        cause, why = diagnose(lab, test, seen) if not a.count_only else (None, None)
        found.append(dict(test=test, seen=seen, cause=cause, why=why, error=lab.error[test], log=str(lab.kept[test])))

    if a.json:
        print(json.dumps({'runner': lab.command.name, 'runs': done, 'tests': found, 'passing_log': str(lab.kept.get('pass', ''))}, indent=1, ensure_ascii=False))
        return 4 if found else 0
    average = sum(lab.secs) / len(lab.secs)
    print(f'{done} runs as given, {len(lab.secs)} in all, {average:.1f} s each. Runner: {lab.command.name or "not recognised, so order and single tests were not tried"}.')
    if runner.stop.is_set() or done < a.runs:
        print(f'note: stopped early at {done} of {a.runs} runs, so some comparisons are missing')
    if not found:
        tried = [k for k, (_, n) in table.items() if n and k not in ZONES and k != 'as given'] + (['other time zones'] if table.get(ZONES[0], (0, 0))[1] else [])
        print(f'No failure{" (also tried: " + ", ".join(tried) + ")" if tried else ""}. That does not prove zero: after {done} clean runs the true rate could still be {pct(interval(0, done)[1])}.')
        return 0
    for f in found:
        k, n = f['seen']['as given']
        rest = [f'{name} {x}/{m}' for name, (x, m) in f['seen'].items() if name not in ('as given', *ZONES)]
        zone = [f['seen'][z] for z in ZONES if z in f['seen']]
        rest += [f'other time zones {sum(x for x, _ in zone)}/{sum(m for _, m in zone)}'] if zone else []
        print(f'\n{f["test"]}\n  as given: failed {rate(k, n)}' + (f'\n  {" · ".join(rest)}' if rest else ''))
        if f['why']:
            print(f'  likely cause: {f["cause"]}. {f["why"]}')
        if f['error']:
            print(f'  {f["error"]}')
        if 0 < k < n:
            print(f'  after a fix, {ceil(log(0.05) / log(1 - k / n))} clean runs in a row would rule out the old rate (95%)')
        print(f'  failing log: {f["log"]}')
    if 'pass' in lab.kept:
        print(f'\npassing log to compare: {lab.kept["pass"]}')
    if len(names) > len(found):
        print(f'and {len(names) - len(found)} more failing tests')
    return 4


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Fail as error:
        print(error, file=sys.stderr)
        sys.exit(error.code)
