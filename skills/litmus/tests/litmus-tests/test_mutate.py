import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).parents[2] / 'skills/litmus-tests/scripts'
LIB = 'def big(n):\n    return n > 5\n\n\ndef unused(n):\n    return n + 1\n'
WEAK = 'import unittest\nfrom lib import big\nclass T(unittest.TestCase):\n    def test(self): self.assertTrue(big(9)); self.assertFalse(big(1))\n'
STRONG = WEAK.replace('big(9)', 'big(6)').replace('big(1)', 'big(5)')
PY = f'"{sys.executable}" -m unittest check'


class Project(unittest.TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp(prefix='litmus test ')).resolve()
        self.dir = self.temp / 'my project'
        self.dir.mkdir()
        (self.temp / 'tmp').mkdir()
        self.env = {**os.environ, 'TMPDIR': str(self.temp / 'tmp')}
        self.write('lib.py', LIB)
        self.write('check.py', WEAK)

    def tearDown(self):
        shutil.rmtree(self.temp, ignore_errors=True)

    def write(self, name, text):
        path = self.dir / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def git(self, *args):
        subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', *args], cwd=self.dir, check=True, capture_output=True)

    def commit(self):
        self.git('init', '-q')
        self.git('add', '-A')
        self.git('commit', '-qm', 'x')

    def run_it(self, *args, code=None, **env):
        r = subprocess.run([sys.executable, str(SCRIPTS / 'mutate.py'), *args, *([] if '--restore' in args else ['--jobs', '2'])], cwd=self.dir, env={**self.env, **env}, capture_output=True, text=True, timeout=60)
        if code is not None:
            self.assertEqual(r.returncode, code, r.stdout + r.stderr)
        return r.stdout + r.stderr

    def left_behind(self):
        return [p.name for p in (self.temp / 'tmp').glob('litmus-copy-*')]


class Reports(Project):
    def test_weak_tests_miss_the_boundary_and_the_unused_function(self):
        out = json.loads(subprocess.run([sys.executable, str(SCRIPTS / 'mutate.py'), PY, '--file', 'lib.py', '--json', '--jobs', '2'], cwd=self.dir, env=self.env, capture_output=True, text=True).stdout)
        self.assertEqual({m['change'] for m in out['missed']}, {'return n [> becomes >=] 5', 'return n > [5 becomes 6]'})
        self.assertEqual((out['planted'], out['caught'] + out['missed_count'], out['not_tried']), (out['planted'], out['planted'], 0))
        self.assertEqual([f['function'] for f in out['never_checked']], ['unused'])
        self.assertEqual((self.dir / 'lib.py').read_text(), LIB)
        self.assertEqual(self.left_behind(), [])

    def test_strong_tests_are_clean(self):
        self.write('check.py', STRONG)
        self.assertIn('0 missed', self.run_it(PY, '--file', 'lib.py', '--lines', '1-2', code=0))

    def test_says_what_was_not_tried(self):
        self.write('check.py', STRONG)
        out = self.run_it(PY, '--file', 'lib.py', '--lines', '1-2', '--max', '1', code=0)
        self.assertRegex(out, r'1 bugs planted, 1 caught, 0 missed, 2 NOT TRIED \(--max 3 tries them all\)')
        self.assertNotIn('NOT TRIED', self.run_it(PY, '--file', 'lib.py', '--lines', '1-2', '--max', '3', code=0))

    def test_a_long_list_is_saved_in_full(self):
        self.write('lib.py', 'def big(n):\n    return n > 5\n\n\ndef f(a, b):\n' + ''.join(f'    a = a + b * {i}\n' for i in range(2, 8)) + '    return a\n')
        self.write('check.py', 'import unittest\nimport lib\nclass T(unittest.TestCase):\n    def test(self): lib.f(1, 2)\n')
        out = self.run_it(PY, '--file', 'lib.py', '--lines', '5-12', '--max', '12', code=4)
        saved = Path(out.split('no need to run again: ')[1].splitlines()[0])
        data = json.loads(saved.read_text())
        self.assertEqual(len(data['missed']), 12)
        self.assertLess(out.count('\n  :'), 12)
        self.assertEqual(self.left_behind(), [])

    def test_a_dropped_reset_is_noticed(self):
        self.write('lib.py', 'class Cart:\n    def pay(self):\n        self.coupon = None\n        return 1\n')
        self.write('check.py', 'import unittest\nfrom lib import Cart\nclass T(unittest.TestCase):\n    def test(self):\n        c = Cart(); c.coupon = 1; self.assertEqual(c.pay(), 1)\n')
        self.assertIn('[self.coupon = None removed]', self.run_it(PY, '--file', 'lib.py', code=4))

    def test_the_sample_is_spread(self):
        for f in 'abcdef':
            self.write(f'{f}.py', ''.join(f'def g{i}(a, b):\n    if a > b and not a:\n        a = a + 1\n    return a\n\n\n' for i in range(8)))
        listed = [x for x in self.run_it('--list', '--all', '--max', '12', code=0).splitlines() if '.py:' in x and x[0] in 'abcdef' and x[1] == '.']
        self.assertEqual({x[0] for x in listed}, set('abcdef'))
        self.assertGreaterEqual(len({x.split(', ')[1] for x in listed}), 3)

    def test_only_changed_lines_uncommitted_included(self):
        self.write('check.py', STRONG)
        self.commit()
        self.assertIn('Nothing has changed', self.run_it(PY, code=2))
        self.write('lib.py', LIB.replace('n + 1', 'n + 2'))
        self.write('new file.py', 'A = 1\n')
        listed = self.run_it('--list', code=0)
        self.assertIn('lib.py:6', listed)
        self.assertIn('new file.py:1', listed)
        self.assertNotIn('lib.py:2', listed)

    def test_a_file_no_test_loads(self):
        self.write('other.py', 'def f(a):\n    return a > 1\n')
        self.assertIn('other.py  the whole file: no test in this command loads it', self.run_it(PY, '--file', 'other.py', code=4))

    def test_refuses_failing_and_flaky_tests(self):
        self.write('check.py', WEAK.replace('big(9)', 'big(2)'))
        self.assertIn('fail before any bug is planted', self.run_it(PY, '--file', 'lib.py', code=1))
        flag = self.temp / 'ran'
        self.assertIn('flakes.py', self.run_it(f'test ! -e "{flag}" && touch "{flag}"', '--file', 'lib.py', code=1))

    def test_tests_that_clash_run_one_copy_at_a_time(self):
        lock = self.temp / 'lock'
        out = self.run_it(f'"{sys.executable}" -c "import os, sys; os.mkdir(sys.argv[1])" "{lock}" && sleep 0.5 && {PY}; r=$?; rmdir "{lock}" 2>/dev/null; exit $r', '--file', 'lib.py', '--lines', '1-2')
        self.assertIn('1 at a time', out)

    def test_hung_bug_counts_as_caught(self):
        self.write('lib.py', 'def big(n):\n    while n > 100:\n        n -= 1\n    return n == 100\n')
        self.write('check.py', WEAK.replace('big(9)', 'big(103)'))
        self.assertIn('hung the tests', self.run_it(PY, '--file', 'lib.py', '--timeout', '1.5'))

    def test_bad_commands(self):
        for args in ([], ['true', '--file', 'nope.py'], ['true', '--lines', '1-2'], ['true', '--all', '--file', 'lib.py'], ['true', '--max', '0'], ['true']):
            with self.subTest(args):
                self.run_it(*args, code=2)


@unittest.skipUnless(shutil.which('node'), 'needs node')
class Workspaces(Project):
    def test_linked_packages_resolve_to_the_copy(self):
        self.write('packages/core/package.json', '{"name":"@a/core","type":"module","exports":"./index.js"}')
        self.write('packages/core/index.js', 'export const big = n => n > 5;\n')
        self.write('node_modules/left/index.js', 'module.exports = 1;\n')
        self.write('app.test.mjs', "import test from 'node:test'; import assert from 'node:assert'; import { big } from '@a/core'; import left from 'left';\ntest('x', () => { assert.equal(big(6), true); assert.equal(big(5), false); assert.equal(left, 1); });\n")
        (self.dir / 'node_modules/@a').mkdir()
        for link in ('../../packages/core', str(self.dir / 'packages/core')):
            path = self.dir / 'node_modules/@a/core'
            path.unlink(missing_ok=True)
            path.symlink_to(link)
            for plain in ('', '1'):
                with self.subTest(link=link[:6], plain=plain):
                    self.assertIn('3 caught, 0 missed', self.run_it('node --test app.test.mjs', '--file', 'packages/core/index.js', code=0, LITMUS_PLAIN_COPY=plain))


class Safety(Project):
    def start(self, *args):
        self.write('check.py', WEAK.replace('def test(self):', 'def test(self):\n        import time; time.sleep(.3);'))
        return subprocess.Popen([sys.executable, str(SCRIPTS / 'mutate.py'), PY, '--file', 'lib.py', '--jobs', '2', *args], cwd=self.dir, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def wait_until(self, what):
        end = time.time() + 20
        while time.time() < end:
            if what():
                return
            time.sleep(0.01)
        self.fail('never happened')

    def planted(self):
        text = (self.dir / 'lib.py').read_text()
        return text != LIB and len(text) >= len(LIB) - 5

    def test_a_linked_source_is_never_changed(self):
        real = self.temp / 'shared.py'
        real.write_text(LIB)
        (self.dir / 'lib.py').unlink()
        (self.dir / 'lib.py').symlink_to(real)
        self.commit()
        kept, touched = self.temp / 'kept.py', self.temp / 'touched'
        kept.write_text(LIB)
        self.run_it(f'cmp -s "{real}" "{kept}" || touch "{touched}"; {PY}', '--all')
        self.assertFalse(touched.exists(), 'a bug was planted in the real file')
        self.assertEqual(real.read_text(), LIB)

    def test_in_place_puts_the_file_back(self):
        self.assertIn('in place', self.run_it(PY, '--file', 'lib.py', '--in-place', code=4))
        self.assertEqual((self.dir / 'lib.py').read_text(), LIB)

    def test_interrupt_in_place(self):
        for sig in (signal.SIGINT, signal.SIGTERM):
            p = self.start('--in-place')
            self.wait_until(self.planted)
            p.send_signal(sig)
            out = p.communicate(timeout=20)[0]
            self.assertIn('partial result', out)
            self.assertEqual((self.dir / 'lib.py').read_text(), LIB)

    def test_kill_in_place_is_undone_by_the_next_run(self):
        self.commit()
        p = self.start('--in-place')
        self.wait_until(self.planted)
        p.kill()
        p.communicate()
        self.assertNotEqual((self.dir / 'lib.py').read_text(), LIB)
        self.assertIn('Restored', self.run_it('--restore', code=0))
        self.assertEqual((self.dir / 'lib.py').read_text(), LIB)
        self.assertIn('Nothing to restore', self.run_it('--restore', code=0))

    def test_recovery_never_overwrites_an_edit(self):
        p = self.start('--in-place')
        self.wait_until(self.planted)
        p.kill()
        p.communicate()
        mine = (self.dir / 'lib.py').read_text() + '# mine\n'
        self.write('lib.py', mine)
        self.assertIn('left alone', self.run_it('--restore', code=1))
        self.assertEqual((self.dir / 'lib.py').read_text(), mine)

    def test_killed_copy_run_is_swept_up(self):
        p = self.start()
        self.wait_until(self.left_behind)
        p.kill()
        p.communicate()
        self.run_it('--restore', code=0)
        self.assertEqual(self.left_behind(), [])
        self.assertEqual((self.dir / 'lib.py').read_text(), LIB)


if __name__ == '__main__':
    unittest.main()
