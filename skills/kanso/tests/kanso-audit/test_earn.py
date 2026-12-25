"""Runs earn.py on small repositories with planted bloat, and on clean ones where it must stay silent."""

import hashlib
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[2] / 'skills' / 'kanso-audit' / 'scripts'
sys.path.insert(0, str(SCRIPTS))
sys.dont_write_bytecode = True
from split import parse  # noqa: E402

ENV = {**os.environ, 'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_AUTHOR_NAME': 't', 'GIT_AUTHOR_EMAIL': 't@t', 'GIT_COMMITTER_NAME': 't', 'GIT_COMMITTER_EMAIL': 't@t'}
PY = f'"{sys.executable}" check.py'

BASE = {
    'shop.py': 'def total(items):\n    return sum(item["pence"] for item in items)\n',
    'check.py': 'from shop import total\nassert total([{"pence": 3}, {"pence": 4}]) == 7\n',
    'app.py': 'from shop import total\nprint(total([]))\n',
}
CLEAN = {
    'shop.py': 'def total(items, discount=0):\n    if discount > 1:\n        raise ValueError("a fraction")\n    return round(sum(item["pence"] for item in items) * (1 - discount))\n',
    'check.py': BASE['check.py'] + 'assert total([{"pence": 10}], discount=0.5) == 5\ntry:\n    total([], 2)\nexcept ValueError:\n    pass\nelse:\n    raise SystemExit(1)\n',
    'app.py': 'from shop import total\nprint(total([], 0.5))\n',
}
BLOAT = '''def total(items, currency="GBP"):
    if items is None:
        return 0
    try:
        result = sum(item["pence"] for item in items)
    except Exception:
        return 0
    return result


def spare(rows):
    for row in rows:
        row.clear()
    return rows
'''


class Case(unittest.TestCase):
    def setUp(self):
        self.temp = Path(os.path.realpath(tempfile.mkdtemp(prefix='earn test ')))
        self.addCleanup(shutil.rmtree, self.temp, ignore_errors=True)
        self.repo, self.scratch = self.temp / 'my répo', self.temp / 'scratch'
        self.repo.mkdir()
        self.scratch.mkdir()
        self.git('init', '-q', '-b', 'main')

    def git(self, *args):
        subprocess.run(['git', *args], cwd=self.repo, env=ENV, check=True, capture_output=True)

    def put(self, files, commit=False):
        for path, text in files.items():
            (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
            (self.repo / path).write_text(text)
        if commit:
            self.git('add', '-A')
            self.git('commit', '-qm', 'x')

    def fingerprint(self):
        return {str(p): (p.stat().st_mtime_ns, hashlib.sha1(p.read_bytes()).hexdigest()) for p in self.repo.rglob('*') if p.is_file() and '.git' not in p.relative_to(self.repo).parts}

    def earn(self, *args, cwd=None, **env):
        before = self.fingerprint()
        done = subprocess.run([sys.executable, str(SCRIPTS / 'earn.py'), *args], cwd=cwd or self.repo, env={**ENV, 'TMPDIR': str(self.scratch), **env}, capture_output=True, text=True)
        self.assertEqual(before, self.fingerprint(), 'the live tree was touched')
        self.assertEqual([], [p.name for p in self.scratch.glob('earn-copy-*')], 'a copy was left behind')
        self.assertNotIn('Traceback', done.stderr)
        return done.returncode, done.stdout + done.stderr


class Proving(Case):
    def test_clean_change_is_silent(self):
        self.put(BASE, commit=True)
        self.put(CLEAN)
        code, out = self.earn('--check', PY)
        self.assertEqual(code, 0, out)
        self.assertIn('Every unit that was taken out made the check fail', out)
        self.assertNotIn('CANDIDATES', out)

    def test_finds_planted_bloat(self):
        self.put(BASE, commit=True)
        self.put({'shop.py': BLOAT})
        code, out = self.earn('--check', PY)
        self.assertEqual(code, 4, out)
        for text in ('shop.py:2-3  guard `if items is None:`', 'error handler `except Exception`', '`spare` never runs; nothing refers to it', 'removed together: still passes',
                     'catch turns every failure into `return 0`', '`currency` never passed (1 caller)', ):
            self.assertIn(text, out)

    def test_two_checks_that_cover_for_each_other(self):
        self.put(BASE, commit=True)
        self.put({'shop.py': 'def total(items):\n    if not items:\n        return 0\n    if len(items) == 0:\n        return 0\n    return sum(i["pence"] for i in items) / len(items) * len(items)\n', 'check.py': BASE['check.py'] + 'assert total([]) == 0\n'})
        code, out = self.earn('--check', PY)
        self.assertEqual(code, 4)
        self.assertIn('cover for each other', out)

    def test_file_the_check_never_loads(self):
        self.put(BASE, commit=True)
        self.put({f'extra{i}.py': f'def go{i}(x):\n    return x + {i}\n' for i in range(5)})
        code, out = self.earn('--check', PY)
        self.assertIn('NEVER LOADED  the check passes with these 5 files broken', out)
        self.assertNotIn('UNPROVEN', out)

    def test_new_tests_that_pass_on_the_old_code(self):
        self.put({**BASE, 'tests/test_shop.py': 'from shop import total\nassert total([]) == 0\n'}, commit=True)
        self.put({'shop.py': BASE['shop.py'].replace('sum(', '1 * sum('), 'tests/test_shop.py': 'from shop import total\nassert total([]) == 0\nassert total([{"pence": 1}]) == 1\n'})
        code, out = self.earn('--check', f'"{sys.executable}" tests/test_shop.py')
        self.assertIn('the changed tests also pass on the old code', out)
        self.assertIn('UNTESTED EDITS', out)

    def test_moved_and_reindented_code_is_not_new(self):
        body = '    a = 1\n    b = 2\n    c = a + b\n    return c\n'
        self.put({**BASE, 'old.py': 'def moved():\n' + body}, commit=True)
        self.put({'old.py': '', 'fresh.py': 'def moved():\n' + body, 'shop.py': 'def total(items):\n    if True:\n        return sum(item["pence"] for item in items)\n'})
        code, out = self.earn('--check', PY)
        self.assertNotIn('fresh.py', out.split('NET LINES')[0])

    def test_failing_check_still_prints_facts(self):
        self.put(BASE, commit=True)
        self.put({'shop.py': BLOAT})
        code, out = self.earn('--check', 'echo "FAIL one"; exit 3')
        self.assertEqual(code, 1)
        self.assertIn('defensive theatre', out)
        self.assertIn('does not pass before anything is removed', out)

    def test_out_of_time_says_what_is_left(self):
        self.put(BASE, commit=True)
        self.put({'shop.py': BLOAT})
        code, out = self.earn('--check', f'sleep 0.6; {PY}', '--budget', '2', '--jobs', '1')
        self.assertIn('NOT TRIED', out)
        self.assertNotIn('Every unit', out)

    def test_checks_that_fight_run_one_by_one(self):
        self.put(BASE, commit=True)
        self.put({'shop.py': BLOAT})
        lock = self.temp / 'lock'
        code, out = self.earn('--check', f'mkdir "{lock}" || exit 1; {PY}; r=$?; sleep 0.2; rmdir "{lock}"; exit $r', '--jobs', '3')
        self.assertIn('one by one', out)
        self.assertIn('guard `if items is None:`', out)

    def test_linked_dependencies_and_links_out_of_the_project(self):
        outside = self.temp / 'outside'
        outside.mkdir()
        (outside / 'lib.py').write_text('def keep():\n    return 1\n')
        self.put({**BASE, '.gitignore': 'node_modules\n', 'node_modules/dep/index.js': 'x'}, commit=True)
        (self.repo / 'linked').symlink_to(outside)
        self.put({'shop.py': BLOAT})
        code, out = self.earn('--check', PY + ' && touch node_modules/.stamp && test -e node_modules/dep/index.js', EARN_PLAIN_COPY='1')
        self.assertIn('guard `if items is None:`', out)
        self.assertEqual((outside / 'lib.py').read_text(), 'def keep():\n    return 1\n')

    def test_workspace_links_lead_into_the_copy(self):
        self.put({**BASE, '.gitignore': 'node_modules\n', 'packages/lib/shop.py': BASE['shop.py']}, commit=True)
        (self.repo / 'node_modules').mkdir()
        (self.repo / 'node_modules' / 'lib').symlink_to(self.repo / 'packages' / 'lib')
        self.put({'packages/lib/shop.py': BLOAT})
        code, out = self.earn('--check', f'cd node_modules/lib && PYTHONPATH=. "{sys.executable}" -c "from shop import total; assert total([dict(pence=3)]) == 3"')
        self.assertIn('guard `if items is None:`', out)
        self.assertNotIn('NEVER LOADED', out)

    def test_an_absolute_path_in_the_check_stays_in_the_copy(self):
        self.put(BASE, commit=True)
        self.put({'shop.py': BLOAT})
        code, out = self.earn('--check', f'cd "{self.repo}" && {PY} && touch ran')
        self.assertIn('guard `if items is None:`', out)

    def test_a_branch_is_compared_with_where_it_left_main(self):
        self.put(BASE, commit=True)
        self.git('checkout', '-qb', 'work')
        self.put({'shop.py': BLOAT}, commit=True)
        self.put({'note.py': 'x = 1\n'})
        (self.scratch / 'earn-copy-99999999-old').mkdir()  # from a run that was killed outright
        code, out = self.earn('--check', PY)
        self.assertRegex(out, r'^earn: 2 files against main ')
        self.assertIn('guard `if items is None:`', out)

    def test_interrupt_tidies_up(self):
        self.put(BASE, commit=True)
        self.put({'shop.py': BLOAT})
        proc = subprocess.Popen([sys.executable, str(SCRIPTS / 'earn.py'), '--check', f'sleep 1; {PY}'], cwd=self.repo, env={**ENV, 'TMPDIR': str(self.scratch)}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        deadline = time.time() + 20
        while not list(self.scratch.glob('earn-copy-*/0/*/shop.py')) and time.time() < deadline:
            time.sleep(0.05)
        proc.send_signal(signal.SIGTERM)
        out, _ = proc.communicate(timeout=20)
        self.assertNotIn('Traceback', out)
        self.assertEqual([], list(self.scratch.glob('earn-copy-*')))


class Facts(Case):
    def facts(self, before, after):
        self.put(before, commit=True)
        self.put(after)
        return self.earn()

    def test_duplicate_helper(self):
        helper = 'export function {0}({1}) {{\n  const whole = Math.floor({1} / 100)\n  const rest = String({1} % 100).padStart(2, "0")\n  return `£${{whole.toLocaleString("en-GB")}}.${{rest}}`\n}}\n'
        code, out = self.facts({'lib/money.js': helper.format('formatPence', 'pence')}, {'app/view.js': helper.format('showPrice', 'amount') + 'console.log(showPrice(1))\n'})
        self.assertRegex(out, r'app/view\.js:1  duplicate: `showPrice` closely matches \(\d+%\) `formatPence`, lib/money\.js:1')

    def test_options_nobody_sets(self):
        code, out = self.facts({'a.js': '\n'}, {
            'load.js': 'export function load(url, { retries = 3, cache = false } = {}) {\n  let n = retries\n  while (n--) go(url, cache)\n}\n',
            'use.js': 'import { load } from "./load.js"\nload("/a", { cache: true })\nload("/b")\n'})
        self.assertIn('`load`: `retries` never passed (2 callers)', out)
        self.assertNotIn('`cache`', out)

    def test_component_props(self):
        code, out = self.facts({'a.js': '\n'}, {
            'Card.tsx': 'export function Card({ title, tone = "calm", wide = false }) {\n  const c = tone + wide\n  return <p className={c}>{title}</p>\n}\n',
            'app.tsx': 'import { Card } from "./Card"\nexport default () => <Card title={go({ a: 1 })} wide />\n'})
        self.assertIn('`Card`: `tone` never passed (1 caller)', out)

    def test_considered_code_is_silent(self):
        code, out = self.facts({'a.py': '\n'}, {
            'a.py': 'import json\n\n\ndef load(path):\n    try:\n        return json.loads(path.read_text())\n    except FileNotFoundError:\n        return None\n\n\ndef size(path, unit=1):\n    data = load(path)\n    return len(data) // unit\n\n\nprint(size(P), size(P, unit=2))\n',
            'b.js': 'export function read(key) {\n  try {\n    return localStorage.getItem(key)\n  } catch {\n    // Safari throws here in private windows\n    return null\n  }\n}\nread("a")\n',
            'c.js': 'import { read } from "./b.js"\nread("b")\n'})
        self.assertEqual((code, 'CANDIDATES' in out), (0, False), out)

    def test_leftovers_and_one_implementation(self):
        code, out = self.facts({'a.ts': '\n', 'pyproject.toml': '[project]\nname = "x"\ndependencies = [\n]\n'}, {
            'a.ts': 'interface Store {\n  get(k: string): string\n}\nexport class Memory implements Store {\n  get(k: string) {\n    // Step 1: look it up\n    const found = this.map[k]\n    return found\n  }\n}\n',
            'b.ts': 'import { Memory } from "./a"\nnew Memory().get("x")\n',
            'a.test.ts': 'test("gets", () => {\n  new Memory().get("x")\n})\ntest("real", () => {\n  expect(1).toBe(1)\n})\n',
            'pyproject.toml': '[project]\nname = "x"\ndependencies = [\n  "httpx>=0.27",\n]\n', 'net.py': 'import httpx\nhttpx.get("x")\n'})
        for text in ('a.ts:1  premature abstraction: `Store` has one implementation, a.ts:4', 'a.ts:6  step-marker comment', 'a.ts:7  filler variable: `found`', "a.test.ts:1  fake test coverage: \"gets\" has no assertion", '`httpx` is used once, in net.py:1'):
            self.assertIn(text, out)
        self.assertNotIn('real', out)

    def test_dependency_and_default_export(self):
        code, out = self.facts({'package.json': '{"dependencies": {}}\n'}, {
            'package.json': '{"dependencies": {\n  "left-pad": "1",\n  "nanoid": "5"\n}}\n',
            'src/id.js': 'import { nanoid } from "nanoid"\nexport default function makeId() {\n  const now = Date.now()\n  return now + nanoid()\n}\n',
            'src/app.js': 'import id from "./id"\nid()\n'})
        self.assertIn('package.json:2  new dependency: `left-pad` is never imported', out)
        self.assertIn('`nanoid` is used once, in src/id.js:1', out)
        self.assertNotIn('makeId', out)


class Edges(Case):
    def test_bad_input(self):
        self.put(BASE, commit=True)
        self.assertEqual(self.earn('--base', 'nope')[0], 2)
        self.assertEqual(self.earn('/etc')[0], 2)
        self.assertEqual(self.earn('--wat')[0], 2)
        self.assertEqual(self.earn(cwd=self.scratch)[0], 1)

    def test_nothing_changed_and_no_commits(self):
        code, out = self.earn()
        self.assertEqual((code, 'No changes' in out), (0, True))
        self.put(BASE)
        code, out = self.earn('--check', PY)
        self.assertNotIn('failed', out)

    def test_odd_files(self):
        self.put(BASE, commit=True)
        (self.repo / 'blob.py').write_bytes(b'\0\1\2')
        (self.repo / 'latin.py').write_bytes(b'x = "\xe9"\n')
        self.put({'broken.py': 'def f(:\n', 'empty.js': '', 'deep.js': 'f(' * 3000 + ')' * 3000, 'un"quoted é.js': 'export const a = () => 1\n', 'crlf.js': 'function go(a) {\r\n  if (!a) {\r\n    return 0\r\n  }\r\n  return a\r\n}\r\n'})
        code, out = self.earn('--check', PY)
        self.assertIn('broken.py: this Python cannot parse it', out)

    def test_worktree(self):
        self.put(BASE, commit=True)
        tree = self.temp / 'tree'
        self.git('worktree', 'add', '-q', str(tree), '-b', 'side')
        (tree / 'shop.py').write_text(BLOAT)
        code, out = self.earn('--check', PY, cwd=tree)
        self.assertEqual(code, 4, out)

    def test_from_a_subfolder(self):
        self.put({f'pkg/{k}': v for k, v in BASE.items()}, commit=True)
        self.put({'pkg/shop.py': BLOAT})
        code, out = self.earn('--check', PY, 'shop.py', cwd=self.repo / 'pkg')
        self.assertIn('pkg/shop.py:2-3  guard', out)


class Splitting(unittest.TestCase):
    def kinds(self, path, text):
        src, out = parse(path, text), []

        def walk(nodes):
            for n in nodes:
                out.append((n.kind, src.line(n.at), src.line(n.end - 1)))
                walk(n.kids)
        walk(src.nodes)
        return out

    def test_awkward_javascript(self):
        text = '''const re = /[/'"{]/g
export const half = (n: number): number => {
  if (!n) return 0
  return <p>Don't {`${n ? `a${"}"}` : "b"}`} stop :)</p>
}
switch (x) {
  case 1:
  case 2:
    go()
    break
  default:
    stop()
}
'''
        found = self.kinds('a.tsx', text)
        for want in (('statement', 1, 1), ('function', 2, 5), ('guard', 3, 3), ('case', 7, 10), ('case', 11, 12)):
            self.assertIn(want, found)

    def test_python(self):
        text = '''def f(a, b=(1, 2)):
    """Doc."""
    if not a:
        x = 1
    elif b:
        x = 2
    else:
        x = 3
    try:
        g(a)
    except ValueError:
        x = 4
    finally:
        h()
    return x


class C(Base):
    y: int

    def m(self):
        with open(self.y) as fh:
            return fh.read()
'''
        found = self.kinds('a.py', text)
        for want in (('function', 1, 15), ('branch', 3, 8), ('branch', 5, 6), ('branch', 7, 8), ('catch', 11, 14), ('class', 18, 23), ('function', 21, 23)):
            self.assertIn(want, found)
        self.assertNotIn(('statement', 19, 19), found)
        self.assertEqual([f.params for f in parse('a.py', text).funcs], ['a, b=(1, 2)', 'self'])

    def test_swift_java_rust(self):
        found = self.kinds('a.swift', 'final class Store {\n    var n: Int\n    func load(_ x: String?) throws -> Int {\n        guard let x else { return 0 }\n        items.forEach { item in\n            use(item)\n        }\n        return n\n    }\n}\n')
        self.assertEqual(found, [('class', 1, 10), ('function', 3, 9), ('guard', 4, 4), ('statement', 5, 7), ('statement', 6, 6), ('statement', 8, 8)])
        found = self.kinds('A.java', 'class A {\n  @Override\n  public String go(int a)\n  {\n    try {\n      return b(a);\n    } catch (Exception e) {\n      return null;\n    }\n  }\n}\n')
        self.assertEqual(found, [('class', 1, 11), ('function', 2, 10), ('statement', 5, 9), ('statement', 6, 6), ('catch', 7, 9)])
        found = self.kinds('a.rs', "impl<'a> P<'a> {\n    pub fn go(&self, c: char) -> bool {\n        if c == '{' {\n            return true;\n        }\n        false\n    }\n}\n#[cfg(test)]\nmod tests {\n    fn t() { go() }\n}\n")
        self.assertEqual(found, [('class', 1, 8), ('function', 2, 7), ('guard', 3, 5), ('statement', 6, 6)])

    def test_else_arms(self):
        self.assertEqual([k for k in self.kinds('a.go', 'package a\nfunc f() {\n\tif a {\n\t\tb()\n\t} else if c {\n\t\td()\n\t} else {\n\t\te()\n\t}\n}\n') if k[0] == 'branch'], [('branch', 3, 9), ('branch', 5, 7), ('branch', 7, 9)])


if __name__ == '__main__':
    unittest.main()
