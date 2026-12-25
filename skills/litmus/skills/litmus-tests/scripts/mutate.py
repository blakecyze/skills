#!/usr/bin/env python3
"""Plants small bugs in your code, one at a time, and reports the ones your tests did not notice."""

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import threading
import time
from collections import Counter, defaultdict
from pathlib import Path

sys.dont_write_bytecode = True
import plant
import runner
import sandbox
from runner import Fail

HELP = '''Plants small bugs in your code, one at a time, and reports the ones your tests did not notice.

  python3 mutate.py "npx vitest run src/cart.test.ts"      bugs go in the lines changed on this branch
  python3 mutate.py "pytest tests/test_cart.py" --file src/cart.py --lines 10-60

Your files are never edited: each bug goes in a throwaway copy, uncommitted work included.'''

NOT_TARGETS = re.compile(r'''(^|/)(tests?|__tests__|__mocks__|spec|specs|e2e|cypress|fixtures|testdata|integration_test|node_modules|vendor|dist|build|\.venv|venv|target|Pods|migrations|generated|[^/]*Tests)/
    |(\.(test|spec|stories|config|d|g|freezed|gr|mocks|pb|gen|min)\.\w+|_test\.\w+|_spec\.rb|Tests?\.(swift|java|kt|php)|Spec\.kt|_pb2(_grpc)?\.py)$
    |(^|/)(test_[^/]*\.py|conftest\.py|setup\.py|[^/]*rc\.[cm]?js)$''', re.X)

BROKEN = re.compile(r'''error:\ could\ not\ compile|error(\[E\d+\])?:\ aborting\ due\ to|\[(build|setup)\ failed\]|\.swift:\d+:\d+:\ error:|\.java:\d+:\ error:|COMPILATION\ ERROR|^e:\ .*\.kt
    |\.dart:\d+:\d+:\ Error:|Transform\ failed\ with\ \d+\ error|error\ TS\d+:|syntax\ error,\ unexpected|PHP\ Parse\ error|^SyntaxError:\ .*\n(.*\n){0,3}\s+at\ (compileSourceTextModule|wrapSafe|compileFunction|ModuleLoader)''', re.X | re.M)


def parse(argv):
    p = argparse.ArgumentParser(prog='mutate.py', usage='mutate.py "<test command>" [options]', description=HELP, formatter_class=argparse.RawDescriptionHelpFormatter,
                                epilog='Exit 0 every bug caught, 1 failed to run, 2 bad command, 4 bugs missed.')
    p.add_argument('test', nargs='?', help='command that runs the tests, as you would type it here')
    p.add_argument('--base', metavar='REF', help='compare with REF (default: where this branch left the main one)')
    p.add_argument('--file', action='append', default=[], metavar='PATH', help='plant in this file whatever changed; repeatable')
    p.add_argument('--lines', metavar='A-B', help='only these lines of --file')
    p.add_argument('--all', action='store_true', help='every source file under this folder')
    p.add_argument('--max', type=int, default=30, metavar='N', help='bugs to plant (default 30); the report says how many were not tried')
    p.add_argument('--jobs', type=int, default=0, metavar='N', help='copies tested at once (default: up to 4)')
    p.add_argument('--timeout', type=float, metavar='S', help='seconds before a run counts as hung (default: 3x the slowest clean run)')
    p.add_argument('--budget', type=float, default=540, metavar='S', help='stop planting after this many seconds and report (default 540)')
    p.add_argument('--in-place', action='store_true', help='edit the live files, for projects that cannot run from a copy; each is restored, even after a crash')
    p.add_argument('--restore', action='store_true', help='only undo what a killed --in-place run left behind')
    p.add_argument('--list', action='store_true', help='show the bugs it would plant and stop')
    p.add_argument('--json', action='store_true', help='counts and full lists as JSON')
    a = p.parse_args(argv)
    if not a.test and not a.restore and not a.list:
        p.error('give the test command, for example: mutate.py "npm test"')
    if a.lines and len(a.file) != 1:
        p.error('--lines needs exactly one --file')
    if a.lines and not re.fullmatch(r'\d+(-\d+)?', a.lines):
        p.error('--lines looks like 10-60')
    if a.all and a.file:
        p.error('use --all or --file, not both')
    if a.max < 1 or a.jobs < 0 or a.budget <= 0 or (a.timeout is not None and a.timeout <= 0):
        p.error('--max, --jobs, --timeout and --budget must be positive')
    return a


# ---------------------------------------------------------------- what to plant in

def find_base(root):
    head = sandbox.git(root, 'rev-parse', 'HEAD')
    if not head:
        return None
    for ref in ('origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'):
        base = sandbox.git(root, 'merge-base', 'HEAD', ref)
        if base and base != head:
            return base.strip()
    return head.strip()


def changed(root, base):
    """{path: set of changed line numbers, or None for a new file}, uncommitted and untracked work included."""
    diff = sandbox.git(root, '-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', base, '--')
    if diff is None:
        raise Fail(f'git does not know "{base}".', 2)
    files, path = {}, None
    for line in diff.splitlines():
        if line.startswith('+++ '):
            path = line[6:].rstrip('\t') if line.startswith('+++ b/') else None
        m = re.match(r'@@ -\S+ \+(\d+)(?:,(\d+))? @@', line)
        if m and path:
            files.setdefault(path, set()).update(range(int(m[1]), int(m[1]) + int(m[2] or 1)))
    for path in (sandbox.git(root, 'ls-files', '-o', '--exclude-standard', '-z') or '').split('\0'):
        if path:
            files[path] = None
    return files


def targets(a, cwd):
    """Returns (project root, {relative path: lines or None}, words describing the scope)."""
    where = Path(a.file[0]).resolve().parent if a.file else cwd
    top = sandbox.git(where, 'rev-parse', '--show-toplevel') if where.is_dir() else None
    root = Path(top.strip()).resolve() if top else cwd
    if root in (Path.home().resolve(), Path('/')):
        raise Fail(f'{root} is not a project. Run this from the project folder.', 2)
    if a.file:
        files = {}
        for name in a.file:
            path = Path(name).resolve()
            if not path.is_file():
                raise Fail(f'No such file: {name}', 2)
            if path.suffix not in plant.LANGS:
                raise Fail(f'Cannot plant bugs in {path.suffix or name} files. Known: {" ".join(sorted(plant.LANGS))}', 2)
            if root not in path.parents:
                raise Fail(f'{name} is outside the project {root}', 2)
            files[path.relative_to(root).as_posix()] = None
        if a.lines:
            lo, _, hi = a.lines.partition('-')
            files = {f: set(range(int(lo), int(hi or lo) + 1)) for f in files}
        return root, files, 'lines ' + a.lines if a.lines else 'whole file' if len(files) == 1 else 'whole files'
    if a.all:
        listed = sandbox.git(cwd, 'ls-files', '-co', '--exclude-standard', '-z', '--full-name')
        names = listed.split('\0') if listed is not None else [p.relative_to(root).as_posix() for p in cwd.rglob('*') if p.is_file() and not any(x.startswith('.') for x in p.relative_to(root).parts)]
        files, scope = {n: None for n in names if n}, 'every source file here'
    else:
        if not top:
            raise Fail('Not a git repository, so there are no changed lines. Use --file or --all.', 2)
        base = a.base and (sandbox.git(root, 'merge-base', 'HEAD', a.base) or a.base).strip() or find_base(root)
        if not base:
            raise Fail('This repository has no commits yet. Use --file or --all.', 2)
        files = changed(root, base)
        scope = f'lines changed since {base[:8]}'
        if not files:
            raise Fail(f'Nothing has changed since {base[:8]}. Use --base REF, --file or --all.', 2)
    files = {f: l for f, l in files.items() if Path(f).suffix in plant.LANGS and not NOT_TARGETS.search(f) and (root / f).is_file() and (root / f).resolve() == root / f}  # a link leads to a file outside the copy
    return root, files, scope


def find_bugs(root, files, notes):
    found, sources = [], {}
    for name, lines in sorted(files.items()):
        data = (root / name).read_bytes()
        if len(data) > 1_000_000 or b'\0' in data[:8000]:
            notes.append(f'{name} skipped: too large or binary')
            continue
        try:
            src = data.decode('utf-8')
            bugs, _ = plant.plant(src, Path(name).suffix)
        except UnicodeDecodeError:
            notes.append(f'{name} skipped: not UTF-8')
            continue
        except (SyntaxError, ValueError, RecursionError) as error:
            notes.append(f'{name} skipped: this Python ({sys.version.split()[0]}) cannot parse it ({error}). Run mutate.py with the Python the project uses.')
            continue
        sources[name] = src
        for m in bugs:
            m.file = name
            if lines is None or m.line in lines:
                found.append(m)
    return found, sources


class Picker:
    """Hands out bugs best first, spread over files, functions, lines and kinds. Skips code found to be out of every test's reach."""

    def __init__(self, bugs, sources):
        self.pool, self.sources, self.given = list(bugs), sources, []
        self.line, self.kind, self.func, self.all = Counter(), Counter(), Counter(), Counter()
        self.dead = set()  # file names, and (file, function start) pairs

    @staticmethod
    def place(m):
        return (m.file, m.func.start if m.func else -1)

    def is_dead(self, m):
        return m.file in self.dead or self.place(m) in self.dead

    def cost(self, m):
        spread = 3 * self.line[m.file, m.line] + 0.6 * self.func[self.place(m)] + 0.7 * self.kind[self.place(m), m.op] + 0.2 * self.all[m.op] + 0.2 * self.all[m.file]
        return (m.rank + spread - 2 * (not self.func[self.place(m)]), m.file, m.start)

    def next(self):
        while live := [m for m in self.pool if not self.is_dead(m)]:
            best = min(live, key=self.cost)
            self.pool.remove(best)
            if plant.parses(best.apply(self.sources[best.file]), Path(best.file).suffix):
                self.line[best.file, best.line] += 1
                self.func[self.place(best)] += 1
                self.kind[self.place(best), best.op] += 1
                self.all.update((best.op, best.file))
                best.state = None
                self.given.append(best)
                return best
        return None


# ---------------------------------------------------------------- running

class Run:
    def __init__(self, a, root, cwd, picker):
        self.a, self.root, self.picker, self.sources = a, root, picker, picker.sources
        self.rel = cwd.relative_to(root) if cwd == root or root in cwd.parents else Path('.')
        self.lock, self.planned = threading.Lock(), min(a.max, len(picker.pool))
        self.notes, self.python_path, self.limit = [], False, None
        self.probed, self.caught_in = set(), Counter()
        self.error, self.journal, self.copies = None, None, None

    def show(self, name):
        """A path the reader can open from where they are."""
        return name if self.rel == Path('.') else os.path.relpath(self.root / name, self.root / self.rel)

    def env(self, where):
        """This environment, with paths into the project pointed at the copy."""
        env = dict(os.environ)
        if where != self.root:
            pattern = re.compile(re.escape(str(self.root)) + r'(?=$|[/:;"\' ])')
            env = {k: pattern.sub(lambda _: str(where), v) for k, v in env.items()}
        env.setdefault('CI', '1')  # no watch mode, and a snapshot nobody has recorded is a failure
        env.update(PWD=str(where / self.rel), PYTHONDONTWRITEBYTECODE='1')
        env['PYTEST_ADDOPTS'] = (env.get('PYTEST_ADDOPTS', '') + ' -x').strip()
        if self.python_path:
            roots = []
            for name in self.sources:
                if name.endswith('.py'):
                    top = (where / name).parent
                    while (top / '__init__.py').exists() and top != where:
                        top = top.parent
                    roots += [str(top)]
            env['PYTHONPATH'] = os.pathsep.join(dict.fromkeys([*roots, str(where), *filter(None, [env.get('PYTHONPATH')])]))
        return env

    def test(self, where, timeout=None):
        command = re.sub(re.escape(str(self.root)) + r'(?=$|[/:;"\' ])', lambda _: str(where), self.a.test)
        return runner.run(command, where / self.rel, self.env(where), timeout)

    def with_text(self, where, name, text):
        """Runs the tests with one file replaced, and always puts it back."""
        path, original, planted, planting = where / name, self.sources[name].encode(), text.encode(), False
        try:
            if self.journal:
                self.journal.plant(path, original, planted)
            else:
                if where.resolve() not in path.resolve().parents:
                    raise Fail(f'{name} is reached through a link, so planting a bug there would change your real file.')
                planting = True
                path.chmod(path.stat().st_mode | 0o200)
                sandbox.write(path, planted)
            return self.test(where, self.limit)
        finally:
            if self.journal:
                self.journal.recover()
            elif planting:
                sandbox.write(path, original)

    def baseline(self):
        """The tests must pass alone, then again in every copy at the same time."""
        a = self.a
        if a.in_place:
            self.dirs = [self.root]
        else:
            self.copies = sandbox.Copies(self.root)
            self.dirs = [self.copies.add()]
        first = self.test(self.dirs[0], a.timeout and a.timeout * 3 or 900)
        self.demand(first, 'fail before any bug is planted')
        jobs = 1 if a.in_place else min(a.jobs or min(4, max(1, (os.cpu_count() or 2) // 2)), self.planned)
        while len(self.dirs) < jobs:
            self.dirs.append(self.copies.add())
        self.python_path = not a.in_place and any(n.endswith('.py') for n in self.sources)
        again = self.together()
        if not all(r.ok for r in again) and self.python_path:
            self.python_path = False
            again = self.together()
        if not all(r.ok for r in again):
            bad = next(r for r in again if not r.ok)
            alone = [self.test(self.dirs[0], 900) for _ in range(2)] if jobs > 1 else [bad]
            for r in alone:
                self.demand(r, 'pass once and then fail with nothing changed')
            self.dirs, again = self.dirs[:1], alone
            self.notes.append('one copy at a time: the tests fail when several copies run at once (a shared port, file or database?)')
        slowest = max(r.secs for r in [first, *again])
        floor = 60 if any(plant.LANGS[Path(n).suffix] in plant.COMPILED for n in self.sources) else 5
        self.limit = a.timeout or max(3 * slowest, slowest + floor)
        self.clean = max(r.secs for r in again)
        self.guess = slowest * self.planned / len(self.dirs)

    def together(self):
        results = [None] * len(self.dirs)

        def go(i):
            results[i] = self.test(self.dirs[i], 900)
        threads = [threading.Thread(target=go, args=(i,)) for i in range(len(self.dirs))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        return results

    def demand(self, result, what):
        if result.ok:
            return
        if runner.stop.is_set():
            raise Fail('Stopped before any bug was planted.')
        names = runner.failures(result.out)
        flaky = 'once' in what
        lines = [f'The tests {what}{", after 15 minutes" if result.hung else f" (exit {result.code})"}. No bug was planted.']
        lines += [f'  failing: {n}' for n in names[:5]]
        lines += [runner.excerpt(result.out)]
        if flaky:
            lines += ['They are flaky. Find out why first:', f'  python3 {Path(__file__).parent / "flakes.py"} "{self.a.test}"']
        elif not self.a.in_place:
            lines += [f'They ran in a copy, with CI=1. If they pass in the project itself, the copy is the problem{" (" + "; ".join(sorted(self.copies.notes)) + ")" if self.copies.notes else ""}: try --in-place.']
        raise Fail('\n'.join(lines))

    def work(self, where):
        try:
            while not runner.stop.is_set() and not self.error:
                with self.lock:
                    given = self.picker.given
                    useful = sum(b.state != 'missed' or not self.picker.is_dead(b) for b in given)
                    if useful >= self.a.max or len(given) >= 2 * self.a.max or time.monotonic() > self.deadline:
                        return
                    bug = self.picker.next()
                if not bug:
                    return
                r = self.with_text(where, bug.file, bug.apply(self.sources[bug.file]))
                if r.stopped:
                    return
                bug.state = 'hung' if r.hung else 'missed' if r.code == 0 else 'broken' if BROKEN.search(r.out) else 'caught'
                if bug.state in ('caught', 'hung'):
                    with self.lock:
                        self.caught_in[bug.file] += 1
                        self.caught_in[Picker.place(bug)] += 1
                elif bug.state == 'missed':
                    self.reach(where, bug)
        except BaseException as error:
            self.error = self.error or error

    def reach(self, where, bug):
        """After a miss: would the tests even notice if this file did not parse, or this function threw?"""
        def ask(key, text):
            with self.lock:
                if key in self.probed or self.caught_in[key]:
                    return
                self.probed.add(key)
            r = self.with_text(where, bug.file, text)
            if r.ok and not r.stopped:
                with self.lock:
                    self.picker.dead.add(key)
        src = self.sources[bug.file]
        if plant.LANGS[Path(bug.file).suffix] not in plant.COMPILED:
            ask(bug.file, src + '\n<<<litmus probe>>>\n')
        if bug.func and bug.func.probe and bug.file not in self.picker.dead:
            text = plant.probe(src, bug.func)
            if plant.parses(text, Path(bug.file).suffix):
                ask(Picker.place(bug), text)

    def go(self):
        self.deadline = time.monotonic() + self.a.budget
        threads = [threading.Thread(target=self.work, args=(d,)) for d in self.dirs]
        for t in threads:
            t.start()
        for t in threads:
            while t.is_alive():
                t.join(0.2)  # short waits so that a signal is handled at once


# ---------------------------------------------------------------- report

def save(root, text):
    """Keeps the last run's full lists in the temp folder, one file per project. Returns the path, or None."""
    path = sandbox.temp_root() / f'litmus-last-{hashlib.sha256(str(root).encode()).hexdigest()[:10]}.json'
    try:
        fd, part = tempfile.mkstemp(prefix='litmus-last-', dir=path.parent)
        with open(fd, 'w', encoding='utf-8') as f:
            f.write(text)
        os.replace(part, path)
        return path
    except OSError:
        return None


def report(run, scope, secs, notes):
    pick = run.picker
    tried = [b for b in pick.given if b.state and not (b.state == 'missed' and pick.is_dead(b))]
    count = Counter(b.state for b in tried)
    missed = [b for b in tried if b.state == 'missed']
    silent = defaultdict(list)
    for b in [*pick.given, *pick.pool]:
        if pick.is_dead(b):
            silent[b.file, None if b.file in pick.dead else b.func.start].append(b)
    left = sum(not pick.is_dead(b) for b in pick.pool)
    caught = count['caught'] + count['hung']
    planted = caught + len(missed)
    data = json.dumps({
        'scope': scope, 'planted': planted, 'caught': caught, 'missed_count': len(missed), 'not_tried': left, 'hung': count['hung'], 'did_not_compile': count['broken'], 'seconds': round(secs, 1), 'notes': notes,
        'missed': [{'file': b.file, 'line': b.line, 'function': b.func and b.func.name, 'kind': b.op, 'change': plant.describe(run.sources[b.file], b), 'catch_with': b.hint} for b in missed],
        'never_checked': [{'file': f, 'function': start and bs[0].func.name, 'line': bs[0].line, 'bugs_possible': len(bs)} for (f, start), bs in silent.items()]}, indent=1, ensure_ascii=False)
    if run.a.json:
        return data
    saved = save(run.root, data)
    extra = [f'{count["hung"]} of the caught hung the tests' if count['hung'] else '', f'{count["broken"]} more did not compile' if count['broken'] else '']
    head = f'{planted} bugs planted, {caught} caught, {len(missed)} missed'
    if left:
        more = f'raise --budget (now {run.a.budget:.0f} s)' if time.monotonic() > run.deadline else 'run again' if runner.stop.is_set() else f'--max {len(tried) + left} tries them all'
        head += f', {left} NOT TRIED ({more})'
    out = [head + '.' + (' ' + ', '.join(x for x in extra if x) + '.' if any(extra) else ''),
           f'{scope} · clean run {run.clean:.1f} s · {len(run.dirs)} at a time {"in place" if run.a.in_place else "in throwaway copies"} · {secs:.0f} s']
    out += [f'note: {n}' for n in notes]
    cut = False
    if silent:
        out += ['', 'NEVER CHECKED: the tests still pass when these throw as soon as they are called']
        rows = defaultdict(list)
        for (name, start), bugs in sorted(silent.items(), key=lambda x: (x[0][0], x[0][1] or 0)):
            rows[name].append('the whole file: no test in this command loads it' if start is None else f'{bugs[0].func.name} :{run.sources[name].count(chr(10), 0, start) + 1}')
        for name, funcs in [*rows.items()][:15]:
            out.append(f'{run.show(name)}  {", ".join(funcs[:12])}{f" and {len(funcs) - 12} more" if len(funcs) > 12 else ""}')
        cut = len(rows) > 15 or any(len(funcs) > 12 for funcs in rows.values())
        if len(rows) > 15:
            out.append(f'and {len(rows) - 15} more files')
    if missed:
        lines = describe(run, missed)
        out += ['', 'MISSED  [the change that no test noticed]'] + lines
        cut = cut or sum(x.startswith('  :') for x in lines) < len(missed)
    if saved and cut:
        out += ['', f'the full list, no need to run again: {saved}']
    return '\n'.join(out)


def describe(run, missed, room=26):
    """Groups misses by function, and says a hint once when several bugs share it."""
    groups, out, left_out = defaultdict(list), [], 0
    for b in sorted(missed, key=lambda b: (b.file, b.start)):
        groups[b.file, b.func.name if b.func else 'top level', b.func.start if b.func else -1].append(b)
    for (name, func, start), bugs in sorted(groups.items(), key=lambda g: min(b.rank for b in g[1])):
        if len(out) >= room:
            left_out += len(bugs)
            continue
        caught = run.caught_in[name, start]
        blind = len(bugs) >= 4 and caught <= len(bugs) / 5
        out.append(f'{run.show(name)}  {func}' + (f': runs, but hardly anything checks it. {len(bugs)} of {len(bugs) + caught} bugs missed, such as' if blind else ''))
        hints = defaultdict(list)
        for b in sorted(bugs, key=lambda b: b.rank)[:3 if blind else 6]:
            hints[b.hint].append(b)
        for hint, same in hints.items():
            out += [f'  :{b.line}  {plant.describe(run.sources[name], b)}' for b in same]
            out.append(f'      catch it: {hint}')
        left_out += 0 if blind else max(0, len(bugs) - 6)
    return out + ([f'and {left_out} more'] if left_out else [])


def main(argv):
    a = parse(argv)
    runner.on_signals()
    cwd = Path.cwd().resolve()
    began = time.monotonic()
    if os.name != 'posix':
        raise Fail('Needs macOS or Linux (or WSL).', 3)
    sandbox.sweep()
    if a.restore:
        top = sandbox.git(cwd, 'rev-parse', '--show-toplevel')
        done = sandbox.Journal(Path(top.strip()).resolve() if top else cwd).recover()
        print(f'Restored {done}' if done else 'Nothing to restore.')
        return 0
    root, files, scope = targets(a, cwd)
    journal = sandbox.Journal(root)
    done = journal.recover()
    if done:
        print(f'Restored {done}, left with a planted bug in it by a run that was killed.')
    notes = []
    bugs, sources = find_bugs(root, files, notes)
    if not bugs:
        print(f'No bugs planted: nothing here that this tool knows how to break ({scope}, {len(files)} source files).')
        for n in notes:
            print('note:', n)
        return 1 if notes else 0
    picker = Picker(bugs, sources)
    if a.list:
        while len(picker.given) < a.max and picker.next():
            pass
        for b in sorted(picker.given, key=lambda b: (b.file, b.start)):
            print(f'{b.file}:{b.line}  {b.func.name if b.func else "top level"}, {b.op}\n    {plant.describe(sources[b.file], b)}')
        print(f'{len(picker.given)} would be planted, {len(picker.pool)} more possible{" (--max)" if picker.pool else ""} ({scope}).')
        return 0
    run = Run(a, root, cwd, picker)
    if a.in_place:
        run.journal = journal
    try:
        run.baseline()
        print(f'clean run passed twice ({run.clean:.1f} s). Planting {run.planned} bugs, roughly {max(1, min(a.budget, run.guess)):.0f} s.', file=sys.stderr, flush=True)
        run.go()
        if run.error:
            raise run.error
        done = [b.state for b in picker.given if b.state]
        if done and set(done) == {'broken'}:
            raise Fail('None of the planted bugs compiled, so nothing was learned.')
        if runner.stop.is_set():
            notes.append('stopped early, so this is a partial result')
        elif time.monotonic() > run.deadline and len(done) < run.planned:
            notes.append(f'out of time after {len(done)} of {run.planned} (--budget {a.budget:.0f})')
        notes += run.notes + sorted(run.copies.notes if run.copies else [])
        print(report(run, scope, time.monotonic() - began, notes))
        return 4 if 'missed' in done else 1 if runner.stop.is_set() or not done else 0
    finally:
        if run.copies:
            run.copies.close()


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Fail as error:
        print(error, file=sys.stderr)
        sys.exit(error.code)
    except OSError as error:
        print(f'{type(error).__name__}: {error}', file=sys.stderr)
        sys.exit(1)
