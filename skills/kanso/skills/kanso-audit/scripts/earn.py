#!/usr/bin/env python3
"""Finds added code that nothing needs.

  earn.py --check "npm test"           this branch and uncommitted work, against where it left main
  earn.py --check "pytest -x" src/     only units under src/
  earn.py                              static facts only, nothing is run

With --check, each added function, guard, handler, branch and statement is taken out, one at a time, in a
throwaway copy of the project. If the check still passes, nothing proves the code is needed.

  --check CMD    passes now, fails when the code is broken; run from the current folder. It runs many times
                 in parallel, so it must not deploy or write to a shared database
  --base REF     compare with REF instead (HEAD for uncommitted work only)
  --all          treat every line under the given paths as added
  --budget SECS  stop after this long and say what is left (default 100)
  --jobs N       copies to work in at once (default: half the cores, at most 4)
  --top N        findings to print per section (default 12)

Exit: 0 nothing found, 1 could not run, 2 bad command, 4 something to look at. Python 3.9+ and git.
"""

import argparse
import heapq
import os
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path, PurePath

sys.dont_write_bytecode = True
import sandbox  # noqa: E402
from facts import DOCS, Facts  # noqa: E402
from sandbox import Fail  # noqa: E402
from split import HUNKS_ONLY, LANGS, Node, is_test, named_tests, parse, short  # noqa: E402

SKIP = re.compile(r'\.config\.\w+$|\.d\.ts$|\.min\.\w+$|(^|/)(migrations|vendor|third_party|dist|build|generated|__generated__)/|\.(gen|generated|pb)\.\w+$|_pb2\.py$')
WORDS = re.compile(r'\w')   # a lone bracket is neither new nor old
GIT = ['git', '--no-optional-locks', '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false']


@dataclass
class Change:
    path: str
    old: str = None                 # text at the base, None for a new file
    text: str = ''
    new: set = field(default_factory=set)     # line numbers that are new, leaving out moved and re-indented ones
    added: int = 0
    removed: int = 0
    hunks: list = field(default_factory=list)  # (first new line, count, old lines)
    src: object = None


@dataclass
class Unit:
    change: Change
    node: Node
    lines: int
    verdict: str = ''


# ---------------------------------------------------------------- what changed

def git(root, *args, ok=(0,)):
    done = subprocess.run([*GIT, '-C', str(root), *args], capture_output=True)
    return done.stdout.decode('utf-8', 'surrogateescape') if done.returncode in ok else None


def find_base(root, asked):
    if asked:
        base = git(root, 'rev-parse', '--verify', '-q', asked + '^{commit}')
        if not base:
            raise Fail(f'No commit called {asked}.', 2)
        merge = git(root, 'merge-base', 'HEAD', base.strip())
        return (merge or base).strip(), asked
    head = (git(root, 'rev-parse', '--verify', '-q', 'HEAD') or '').strip()
    if not head:
        return git(root, 'hash-object', '-t', 'tree', os.devnull).strip(), 'an empty repository'
    main = (git(root, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD') or '').strip()
    for ref in filter(None, (main, 'main', 'master', 'origin/main', 'origin/master')):
        base = (git(root, 'merge-base', 'HEAD', ref) or '').strip()
        if base and base != head:
            return base, ref
    if git(root, 'status', '--porcelain').strip():
        return head, 'HEAD (uncommitted work)'
    parent = (git(root, 'rev-parse', '--verify', '-q', 'HEAD~1') or '').strip()
    return (parent, 'the previous commit') if parent else (git(root, 'hash-object', '-t', 'tree', os.devnull).strip(), 'an empty repository')


def unquote(path):
    return path[1:-1].encode('latin-1', 'backslashreplace').decode('unicode_escape') if path.startswith('"') else path


def read(root, path):
    full = root / path
    if full.is_symlink() or not full.is_file() or full.stat().st_size > 2_000_000:
        return None
    data = full.read_bytes()
    try:
        return None if b'\0' in data[:8000] else data.decode('utf-8')
    except UnicodeDecodeError:
        return None


def collect(root, base, everything, inside):
    changes = []
    listed = [p for p in git(root, 'ls-files', '-oz', '--exclude-standard').split('\0') if p]
    if everything:
        listed = [p for p in git(root, 'ls-files', '-coz', '--exclude-standard').split('\0') if p]
    else:
        diff = git(root, 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '-U0', '--src-prefix=a/', '--dst-prefix=b/', base, '--')
        for section in re.split(r'(?m)^(?=diff --git )', diff or '')[1:]:
            head, *hunks = re.split(r'(?m)^(?=@@ -)', section)
            to = re.search(r'(?m)^\+\+\+ (?:b/)?(.*?)\t?$', head)
            was = re.search(r'(?m)^--- (?:a/)?(.*?)\t?$', head)
            if not to:
                continue
            was, to = unquote(was[1]), unquote(to[1])
            path = was if to == '/dev/null' else to
            c = Change(path, None if was == '/dev/null' else git(root, 'show', f'{base}:{was}'))
            c.text = read(root, path) if to != '/dev/null' else None
            for hunk in hunks:
                top, *rows = hunk.split('\n')
                m = re.match(r'@@ -\S+ \+(\d+)(?:,(\d+))? @@', top)
                gone = [r[1:] for r in rows if r.startswith('-')]
                came = [r[1:] for r in rows if r.startswith('+')]
                c.added, c.removed = c.added + len(came), c.removed + len(gone)
                c.hunks.append((int(m[1]), len(came), gone, came))
            changes.append(c)
    for path in listed:
        text = read(root, path)
        if text is not None:
            rows = text.split('\n')[:-1] if text.endswith('\n') else text.split('\n')
            changes.append(Change(path, None, text, added=len(rows), hunks=[(1, len(rows), [], rows)]))
    mark_new(changes)
    for c in changes:
        c.new = c.new if any(c.path == p or c.path.startswith(p.rstrip('/') + '/') or p == '.' for p in inside) else set()
    return changes


def mark_new(changes):
    """A line that only moved or was re-indented is not new: it earned its place before this change."""
    runs = set()
    for c in changes:
        for _, _, gone, _ in c.hunks:
            rows = [r.strip() for r in gone if r.strip()]
            runs.update(zip(rows, rows[1:], rows[2:]))
    for c in changes:
        for first, _, gone, came in c.hunks:
            here = {r.strip() for r in gone}
            rows = [(first + i, r.strip()) for i, r in enumerate(came)]
            c.new |= {n for n, r in rows if r not in here}
            solid = [(n, r) for n, r in rows if r]
            for a, b, d in zip(solid, solid[1:], solid[2:]):
                if (a[1], b[1], d[1]) in runs:
                    c.new -= {a[0], b[0], d[0]}


# ---------------------------------------------------------------- units

def units_of(c):
    """Top-level units to try for one file. Smaller ones hang off them as kids."""
    s, out, claimed = c.src, [], set()

    def fresh(first, last):
        rows = [n for n in range(first, last + 1) if WORDS.search(s.mask[slice(*s.span(n, n))])]
        return bool(rows) and all(n in c.new for n in rows)

    def walk(nodes):
        for node in nodes:
            first, last = s.line(node.at), s.line(node.end - 1)
            if fresh(first, last):
                out.append(unit(c, node))
                claimed.update(range(s.line(node.start), last + 1))
            else:
                walk(node.kids)
    inert = {n for a, b in s.inert for n in range(s.line(a), s.line(max(a, b - 1)) + 1)}
    for first, count, gone, came in c.hunks:
        rows = [n for n in range(first, first + count) if s.mask[slice(*s.span(n, n))].strip()]
        old = parse(c.path, '\n'.join(gone)).mask if s.lang != 'py' else '\n'.join(gone)
        changed = gone and rows and set(rows) & c.new and not set(rows) <= inert
        if changed and ''.join(old.split()) != ''.join(''.join(s.mask[slice(*s.span(n, n))] for n in rows).split()):
            a, b = s.span(first, first + count - 1)
            node = Node('change', a, b, ''.join(g + '\n' for g in gone), short(came[rows[0] - first]), s.starts[rows[0] - 1])
            out.append(unit(c, node))
    before = len(out)
    walk(s.nodes)
    pieces, out = out[before:], out[:before]
    for u in list(out):
        a, b = u.node.start, u.node.end
        u.node.kids = [p.node for p in pieces if a <= p.node.start and p.node.end <= b]
        pieces = [p for p in pieces if p.node not in u.node.kids]
    out += pieces
    for first, count, gone, came in c.hunks:   # added lines inside a larger statement: list entries, options, markup
        rows = [n for n in range(first, first + count) if n in c.new and n not in claimed and n not in inert and s.mask[slice(*s.span(n, n))].strip()]
        if gone or len(rows) < count - sum(not r.strip() for r in came) or not rows:
            continue
        a, b = s.span(first, first + count - 1)
        if all(s.mask[a:b].count(x) == s.mask[a:b].count(y) for x, y in ('()', '[]', '{}')):
            out.append(unit(c, Node('lines', a, b, '', short(came[rows[0] - first]), s.starts[rows[0] - 1])))
    return out


def unit(c, node):
    return Unit(c, node, max(1, c.text[node.start:node.end].count('\n') + (not c.text[:node.end].endswith('\n')) - (node.new.strip() != 'pass' and node.new.count('\n'))))


def edited(text, edits):
    for a, b, new in sorted(edits, reverse=True):
        text = text[:a] + new + text[b:]
    return text


# ---------------------------------------------------------------- trying them

class Trials:
    def __init__(self, root, here, args, env):
        self.root, self.here, self.args, self.env = root, here, args, env
        self.deadline = args.began + args.budget
        self.copies = sandbox.Copies(root)
        self.found, self.tried, self.left, self.lock = [], 0, 0, threading.Lock()
        self.limit, self.secs, self.output, self.notes = None, 0, '', []

    def check(self, copied, changes=None, limit=None):
        """Runs the check with some files replaced (None deletes one), then puts them back. None when time ran out."""
        left = self.deadline - time.monotonic()
        if sandbox.stop.is_set() or changes and left < 0.5:
            return None
        before = {}
        try:
            for path, text in (changes or {}).items():
                full = copied / path
                if self.copies.base not in full.parent.resolve().parents:
                    return True if text is None else None  # a linked folder that leads out of the copy
                before[full] = full.read_bytes() if full.exists() else None
                if text is None:
                    full.unlink(missing_ok=True)
                else:
                    sandbox.write(full, text.encode('utf-8', 'surrogateescape'))
            limit = limit or self.limit
            # `cd /path/to/project && test` would otherwise leave the copy and run on the live files.
            command = re.sub(re.escape(str(self.root)) + r'(?![\w.-])', lambda _: str(copied), self.args.check, flags=re.I)
            passed, secs, out = sandbox.run(command, copied / self.here, self.env(copied), min(limit, max(left, 1)) if changes else limit)
        finally:
            for full, data in before.items():
                if data is None:
                    full.unlink(missing_ok=True)
                else:
                    sandbox.write(full, data)
        if sandbox.stop.is_set() or changes and not passed and secs < limit and time.monotonic() >= self.deadline:
            return None  # cut short, which says nothing
        self.secs, self.output = secs, out
        return passed

    def baseline(self):
        began = time.monotonic()
        first = self.copies.add()
        self.deadline -= 3 * self.args.jobs * (time.monotonic() - began)  # tidying up takes time too
        passed = self.check(first, limit=max(30, self.args.budget))
        if not passed and self.secs < 30 and self.check(first, limit=60):
            passed = True
            self.notes.append('The check failed once and then passed with nothing changed: it is flaky, so some of this may be wrong.')
        if not passed:
            if sandbox.stop.is_set():
                raise Fail('Stopped.')
            rows = [l.strip() for l in self.output.splitlines() if l.strip()]
            named = list(dict.fromkeys(l for l in rows[:-6] if re.match(r'(FAIL|ERROR|not ok|✖|●|--- FAIL|.*\.\.\. (FAIL|ERROR))', l)))[:6]
            tail = '\n'.join('  | ' + l[:170] for l in named + rows[-6:])
            raise Fail(f'The check does not pass before anything is removed, so nothing can be proved with it.\n  {self.args.check}\n{tail}\nIt ran in a copy of the project. Leave out the failing tests. If it passes in the real folder, it may need an absolute path or a running service.')
        self.took = self.secs
        self.limit = max(5, 3 * self.took + 2)
        while len(self.copies.dirs) < self.args.jobs:
            self.copies.add()
        dirs, jobs, self.round = self.copies.dirs, self.args.jobs, self.took
        if jobs > 1:
            # Together, as the real runs will be: this finds checks that fight over a port, a file or the processor.
            passed, began = [], time.monotonic()
            each([lambda d=d: passed.append(self.check(d, limit=self.limit)) for d in dirs])
            self.round = time.monotonic() - began
            if not all(passed):
                jobs, self.round = 1, self.took
                self.notes.append('The check fails when several copies run at once, so they ran one by one.')
            elif self.round > jobs * self.took:
                jobs //= 2  # they only slow each other down
        self.active = dirs[:jobs]
        self.limit = max(self.limit, 3 * self.round + 2)

    def run(self, files, old_code):
        self.baseline()
        queue, seq, busy = [], 0, 0
        ready = threading.Condition(self.lock)

        def push(size, job):
            nonlocal seq
            seq += 1
            heapq.heappush(queue, (-size, seq, job))
        # Files a test names are probably loaded, so each gets its own probe. The rest are broken together,
        # and split only when that is noticed: a whole untested folder then costs one run.
        named = [(c, us) for c, us in files if self.named(c.path)]
        for group in [[f] for f in named] + [[f for f in files if f not in named]]:
            if group:
                push(10 ** 6 + sum(u.lines for _, us in group for u in us), ('files', group, None))
        if old_code:
            push(10 ** 7, ('old', old_code, None))
        self.old_passes = None

        def work(copied):
            nonlocal busy
            while True:
                with ready:
                    while not queue and busy:
                        ready.wait(0.2)
                    if not queue or sandbox.stop.is_set() or time.monotonic() >= self.deadline:
                        return
                    job = heapq.heappop(queue)[2]
                    busy += 1
                try:
                    result, more = self.attempt(copied, job)
                finally:
                    with ready:
                        busy -= 1
                        ready.notify_all()
                with ready:
                    if result is None:
                        push(0, job)
                    for size, extra in more:
                        push(size, extra)
                    ready.notify_all()
        each([lambda d=d: work(d) for d in self.active])
        for _, _, (kind, c, units) in queue:
            self.left += sum(len(us) for _, us in c) if kind == 'files' else kind != 'old'
        self.finish()

    def attempt(self, copied, job):
        """(passed or None, further jobs)."""
        kind, c, u = job
        if kind == 'old':
            self.old_passes = self.check(copied, c)
            return self.old_passes, []
        if kind == 'files':
            broken = {x.path: ('<?php ' if x.src.lang == 'php' else '') + 'earn probe ((( {{{ """ not valid\n' for x, _ in c}
            passed = self.check(copied, broken)
            if passed:
                with self.lock:
                    self.found += [Unit(x, Node('file', 0, 0), sum(y.lines for y in us), 'file') for x, us in c]
            if passed is not False:
                return passed, []
            if len(c) > 1:
                half = len(c) // 2
                return passed, [(10 ** 6, ('files', part, None)) for part in (c[:half], c[half:])]
            return passed, [(x.lines, (self.first(x), c[0][0], x)) for x in c[0][1]]
        n = u.node
        edit = (n.trap[0], n.trap[0], n.trap[1]) if kind == 'trap' else (n.start, n.end, n.new)
        passed = self.check(copied, {c.path: edited(c.text, [edit])})
        if passed is None:
            return None, []
        with self.lock:
            self.tried += 1
        kids = [(k.lines, (self.first(k), c, k)) for k in (unit(c, x) for x in n.kids)]
        if kind == 'trap':
            return passed, [(u.lines + 1, ('dead', c, u))] if passed else kids
        if passed or kind == 'dead':
            u.verdict = 'removed' if passed else 'idle'
            with self.lock:
                self.found.append(u)
            return passed, kids if n.kind == 'change' else []
        return passed, kids

    def named(self, path):
        stem = PurePath(path).stem
        stem = PurePath(path).parent.name if stem in ('index', '__init__', 'mod') else stem
        done = git(self.root, 'grep', '-lwF', '--untracked', '-e', stem) or ''
        return any(is_test(p) for p in done.splitlines())

    @staticmethod
    def first(u):
        return 'trap' if u.node.trap else 'remove'

    def finish(self):
        """Everything at once, because two checks can cover for each other. The other copies prove they are still sound."""
        self.together, self.sound = None, True
        gone = removable(self.found)
        dirs = self.active
        self.deadline = max(self.deadline, time.monotonic() + min(30, 2 * self.round + 3))
        jobs = []
        if len(gone) > 1:
            texts = {}
            for u in gone:
                texts.setdefault(u.change.path, []).append((u.node.start, u.node.end, u.node.new))
            by_path = {u.change.path: u.change.text for u in gone}
            jobs.append(lambda: setattr(self, 'together', self.check(dirs[0], {p: edited(by_path[p], e) for p, e in texts.items()})))
        spare = dirs[1:] if jobs else dirs

        def sound(copied):
            if self.check(copied, limit=30 + self.limit) is False:
                self.sound = False
        if self.tried:
            jobs += [lambda d=d: sound(d) for d in spare]
        each(jobs)


def removable(found):
    return [u for u in found if u.verdict == 'removed' and u.node.kind != 'change']


def each(jobs):
    errors = []

    def guard(job):
        try:
            job()
        except BaseException as error:  # a thread's error would otherwise vanish
            errors.append(error)
            sandbox.stop.set()
    threads = [threading.Thread(target=guard, args=(j,)) for j in jobs]
    for t in threads:
        t.start()
    for t in threads:
        while t.is_alive():
            t.join(0.2)  # short joins let a signal through
    if errors:
        raise errors[0]


# ---------------------------------------------------------------- report

def merge(found):
    """Neighbouring statements read better as one finding."""
    out = []
    for u in sorted(found, key=lambda u: (u.change.path, u.node.start)):
        last = out[-1] if out else None
        if last and last.change is u.change and u.verdict == last.verdict == 'removed' and u.node.kind == last.node.kind == 'statement' and not u.change.text[last.node.end:u.node.start].strip():
            last.node = Node('statement', last.node.start, u.node.end, '', last.node.title, last.node.at)
            last.lines, last.count = last.lines + u.lines, getattr(last, 'count', 1) + 1
        else:
            out.append(Unit(u.change, u.node, u.lines, u.verdict))
    return sorted(out, key=lambda u: (-u.lines, u.change.path, u.node.start))


LABEL = {'guard': 'guard', 'catch': 'error handler', 'branch': 'branch', 'case': 'case', 'loop': 'loop', 'statement': '', 'lines': '', 'class': ''}


def describe(u, facts):
    n, c = u.node, u.change
    first, last = c.src.line(n.at), c.src.line(n.end - 1)
    where = f'{c.path}:{first}' + (f'-{last}' if last > first else '')
    text = f'{LABEL.get(n.kind, "")} `{n.title}`'.strip()
    if n.kind == 'function':
        uses = [r for r in facts.refs(n.name, c.src.lang) if r[0] in ('code', 'string', 'other')] if facts.hits.get(n.name) else []
        text = f'`{n.name}` ' + ('never runs' if n.trap else 'is not needed') + ('; used at ' + facts.where(*uses[0][1:]) if uses else '; nothing refers to it')
        text += '' if u.verdict == 'removed' else ', and it cannot simply go: something names it'
    if getattr(u, 'count', 1) > 1:
        text += f' and {plural(u.count - 1, "more statement")}'
    return where, text


def section(title, rows, top, more):
    if rows:
        print(f'\n{title}')
        for row in rows[:top]:
            print('  ' + row)
        if len(rows) > top:
            print(f'  and {len(rows) - top} more: {more}')


def plural(n, word):
    return f'{n} {word}{"" if n == 1 else "s"}'


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, usage='earn.py [--check CMD] [--base REF | --all] [paths]')
    for flag, options in (('--check', {}), ('--base', {}), ('--all', {'action': 'store_true'}), ('--budget', {'type': float, 'default': 100}), ('--jobs', {'type': int, 'default': max(1, min(4, (os.cpu_count() or 2) // 2))}), ('--top', {'type': int, 'default': 12})):
        parser.add_argument(flag, help=argparse.SUPPRESS, **options)
    parser.add_argument('paths', nargs='*', help=argparse.SUPPRESS)
    args = parser.parse_args()
    args.began, args.jobs = time.monotonic(), max(1, args.jobs)
    top = git(Path.cwd(), 'rev-parse', '--show-toplevel')
    if not top:
        raise Fail('This needs a git repository, to know which lines are new.')
    root = Path(top.rstrip('\n')).resolve()
    here = Path.cwd().resolve().relative_to(root)
    inside = []
    for p in args.paths or [str(root)]:
        full = Path(os.path.abspath(p)).resolve()
        if full != root and root not in full.parents:
            raise Fail(f'{p} is outside this repository.', 2)
        if not full.exists():
            raise Fail(f'No such path: {p}', 2)
        inside.append(full.relative_to(root).as_posix())
    base, label = (None, '') if args.all else find_base(root, args.base)
    changes = collect(root, base, args.all, inside)
    scoped = [c for c in changes if c.new or not args.paths]
    if not scoped:
        print(f'No changes against {label}. Pass --base REF, or --all with a path.')
        return 0
    named_tests.update(PurePath(p).name for p in re.findall(r'[^\s"\'=]+\.\w+', args.check or ''))
    sources = {}
    for c in changes:
        suffix = PurePath(c.path).suffix.lower()
        if c.text and c.new and (suffix in LANGS or suffix in HUNKS_ONLY) and not DOCS.search(c.path):
            c.src = sources[c.path] = parse(c.path, c.text)
    facts = Facts(root, changes, sources)
    known = facts.run()

    plain, tests = [c for c in scoped if not is_test(c.path) and not DOCS.search(c.path)], [c for c in scoped if is_test(c.path)]
    total = lambda cs: f'+{sum(c.added for c in cs)} -{sum(c.removed for c in cs)}'
    print(f'earn: {plural(len(scoped), "file")}{"" if args.all else f" against {label} ({base[:8]})"}, code {total(plain)}, tests {total(tests)}')
    trials = failed = None
    if args.check:
        files = [(c, units) for c in scoped if c.src and not is_test(c.path) and not SKIP.search(c.path) for units in [units_of(c)] if units]
        if files:
            sys.stdout.flush()
            try:
                trials = prove(root, here, args, files, changes, tests, facts)
            except Fail as error:
                failed = error
        else:
            print('No added code that can be taken out and tried.')
    else:
        print('Static facts only. Add --check "<test command>" to find out which lines are needed.')

    order = ['defensive theatre', 'duplicate', 'unused', 'new dependency', 'premature abstraction', 'fake test coverage', 'filler variable', 'step-marker comment']
    if trials:  # said already, with proof
        said = {(u.change.path, u.change.src.line(u.node.at)) for u in trials.found if u.node.kind != 'file'}
        known = [f for f in known if f[0] != 'unused' or (f[1], f[2]) not in said]
    known.sort(key=lambda f: (order.index(f[0]), f[1], f[2]))
    section('CANDIDATES  read from the source, not run: look before acting', [f'{path}:{line}  {kind}: {text}' for kind, path, line, text in known], args.top, '--top 99')
    for note in facts.notes + [f'{c.path}: {c.src.problem}; not split' for c in scoped if c.src and c.src.problem]:
        print(f'  note: {note}')
    ranked = sorted((c for c in plain if c.added or c.removed), key=lambda c: -(c.added - c.removed))
    if len(ranked) > 1 and not args.all:
        print('\nNET LINES  ' + ', '.join(f'{c.path} {c.added - c.removed:+d}' for c in ranked[:6]) + (f', and {plural(len(ranked) - 6, "more file")}' if len(ranked) > 6 else ''))
    if failed:
        raise failed
    return 4 if known or trials and trials.found else 0


def prove(root, here, args, files, changes, tests, facts):
    def env(copied):
        # Installed "editable" packages point at the live project; these paths make the copy win.
        paths = [str(p) for p in (copied, copied / 'src', copied / here) if p.is_dir()] if any(c.src.lang == 'py' for c, _ in files) else []
        extra = {'PYTHONPATH': os.pathsep.join(paths + [p for p in [os.environ.get('PYTHONPATH')] if p])} if paths else {}
        return {**os.environ, 'CI': '1', 'UV_NO_SYNC': '1', 'PWD': str(copied / here), **extra}
    old_code = {c.path: c.old for c in changes if not is_test(c.path) and PurePath(c.path).suffix in LANGS} if tests and any(c.old is not None for c, _ in files) and not args.all else None
    sandbox.on_signals()
    trials = Trials(root, here, args, env)
    try:
        trials.run(files, old_code)
    finally:
        trials.copies.close()
    if sandbox.stop.is_set():
        print('Stopped early.')
    print(f'check: `{args.check}` passes in {trials.took:.1f} s; {plural(trials.tried, "removal")} tried in {time.monotonic() - args.began:.0f} s')
    for note in trials.notes:
        print(f'note: {note}')
    silent = [u for u in trials.found if u.node.kind == 'file']
    if silent and len(silent) == len(files):
        print('note: Breaking any changed file goes unnoticed. Either this check does not cover them, or it tests an installed or built copy.')
    if not trials.sound:
        print('note: The check no longer passes in an untouched copy, so it is flaky or leaves things behind. Code that looks needed may not be.')
    found = merge([u for u in trials.found if u not in silent])
    if silent:
        silent.sort(key=lambda u: -u.lines)
        print(f'\nNEVER LOADED  the check passes with {"this file" if len(silent) == 1 else f"these {len(silent)} files"} broken, so it says nothing about {plural(sum(u.lines for u in silent), "new line")} there')
        print('  ' + ', '.join(f'{u.change.path} ({u.lines})' for u in silent[:args.top]) + (f' and {len(silent) - args.top} more' if len(silent) > args.top else ''))
    edits, found = [u for u in found if u.node.kind == 'change'], [u for u in found if u.node.kind != 'change']
    rows = [f'{plural(u.lines, "line"):>9}  {where}  {text}' for u in found for where, text in [describe(u, facts)]]
    section('UNPROVEN  taken out or broken, and the check still passed: delete it, or write the test that needs it', rows, args.top, '--top 99')
    gone = removable(trials.found)
    if trials.together:
        print(f'  All {len(gone)} removed together: still passes, {sum(u.lines for u in gone)} lines fewer. The check cannot see what each one does for real input, so read them one by one.')
    elif trials.together is False:
        print('  Removed together, the check fails: some of these cover for each other. Take them one at a time.')
    section('UNTESTED EDITS  the old lines were put back, and the check still passed', ['  '.join(describe(u, facts)) for u in edits], args.top, '--top 99')
    if not trials.found and not trials.left:
        print('Every unit that was taken out made the check fail.')
    if trials.old_passes and not silent:
        print('\nTESTS  the changed tests also pass on the old code. Normal for a refactor; for a fix or feature they prove nothing (fake test coverage).')
    if trials.left:
        print(f'\nNOT TRIED  {plural(trials.left, "unit")} or more, out of time after {args.budget:.0f} s. Use a narrower check, a path, or --budget {args.budget * 4:.0f}.')
    return trials


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Fail as error:
        sys.stdout.flush()
        print(f'\nearn: {error}', file=sys.stderr)
        sys.exit(error.code)
    except BrokenPipeError:
        sys.exit(1)
