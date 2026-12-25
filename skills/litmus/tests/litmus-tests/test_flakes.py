import argparse
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
SCRIPTS = Path(__file__).parents[2] / 'skills/litmus-tests/scripts'
sys.path.insert(0, str(SCRIPTS))
import flakes
import runner


class Arithmetic(unittest.TestCase):
    def test_wilson_interval(self):
        self.assertEqual([round(x, 3) for x in flakes.interval(0, 20)], [0, 0.161])
        self.assertEqual([round(x, 3) for x in flakes.interval(5, 20)], [0.112, 0.469])
        self.assertEqual(round(flakes.interval(20, 20)[0], 3), 0.839)

    def test_fisher(self):
        self.assertAlmostEqual(flakes.more((3, 3), (0, 3)), 0.05)
        self.assertAlmostEqual(flakes.more((5, 10), (5, 10)), 0.672, 3)
        self.assertEqual(flakes.more((0, 0), (1, 2)), 1)


class Parsing(unittest.TestCase):
    CASES = {
        'pytest': ('FAILED tests/test_a.py::T::test_x[a b] - assert 1 == 2\n===== 1 failed', ['tests/test_a.py::T::test_x[a b]']),
        'unittest': ('FAIL: test_a (m.T.test_a)\nERROR: test_b (m.T)\n', ['test_a (m.T.test_a)', 'test_b (m.T)']),
        'vitest': (' FAIL  src/a.test.ts > cart > adds\nAssertionError: x\n', ['src/a.test.ts > cart > adds']),
        'jest': ('  ● Console\n\n  ● cart › adds\n\n    expect(', ['cart › adds']),
        'node tap': ('    not ok 1 - adds\n', ['adds']),
        'node spec': ('✖ adds (1.2ms)\n', ['adds']),
        'go': ('--- FAIL: TestA (0.00s)\n    --- FAIL: TestA/zero (0.00s)\n', ['TestA/zero']),
        'cargo': ('test tests::adds ... FAILED\ntest tests::ok ... ok\n', ['tests::adds']),
        'dart': ('00:01 +3 -1: test/a_test.dart: adds [E]\n', ['test/a_test.dart: adds']),
        'xctest': ("Test Case '-[ShopTests.CartTests testAdd]' failed (0.1 seconds).", ['ShopTests.CartTests testAdd']),
        'gradle': ('CartTest > adds() FAILED\n', ['CartTest > adds()']),
        'playwright': ('  1) [chromium] › a.spec.ts:3:1 › adds ─────\n', ['a.spec.ts:3:1 › adds']),
        'clean': ('5 passed, 0 failed\n', []),
    }

    def test_known_runners(self):
        for name, (out, want) in self.CASES.items():
            with self.subTest(name):
                self.assertEqual(runner.failures(out), want)

    def test_colour_codes(self):
        self.assertEqual(runner.failures(runner.strip('\x1b[31mFAILED\x1b[0m a.py::x\n')), ['a.py::x'])


class Flags(unittest.TestCase):
    def variant(self, text, how, value=None, scripts=None):
        with tempfile.TemporaryDirectory() as d:
            if scripts:
                (Path(d) / 'package.json').write_text(json.dumps({'scripts': scripts}))
            got = flakes.Command(text, Path(d)).variant(how, value)
            return got and got[0]

    def test_flags_reach_the_runner(self):
        self.assertEqual(self.variant('npx vitest run', 'shuffled', 7), 'npx vitest run --retry=0 --sequence.shuffle --sequence.seed=7')
        self.assertEqual(self.variant('npm test', 'serial', scripts={'test': 'jest'}), 'npm test -- --runInBand')
        self.assertEqual(self.variant('pnpm test', 'serial', scripts={'test': 'vitest run'}), 'pnpm test --retry=0 --no-file-parallelism')
        self.assertEqual(self.variant('go test ./...', None), 'go test ./... -count=1')
        self.assertEqual(self.variant('go test ./...', 'only', ['TestA/zero']), "go test ./... -count=1 -run '^TestA$/^zero$'")
        self.assertEqual(self.variant('cargo test -- --nocapture', 'serial'), 'cargo test -- --nocapture --test-threads=1')
        self.assertEqual(self.variant('node --test a.js', 'serial'), 'node --test --test-concurrency=1 a.js')
        self.assertEqual(self.variant('npx vitest run', 'only', ['a.test.ts > cart > adds (x)']), "npx vitest run --retry=0 -t 'cart adds \\(x\\)'")

    def test_leaves_a_command_alone_when_flags_would_go_astray(self):
        self.assertIsNone(self.variant('jest && eslint .', 'serial'))
        self.assertIsNone(self.variant('make test', 'shuffled', 1))
        self.assertEqual(self.variant('make test', None), 'make test')


class Runs(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.dir = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def run_it(self, *args, code):
        r = subprocess.run([sys.executable, str(SCRIPTS / 'flakes.py'), *args], cwd=self.dir, capture_output=True, text=True, timeout=120)
        self.assertEqual(r.returncode, code, r.stdout + r.stderr)
        return r.stdout + r.stderr

    def test_outcomes(self):
        self.assertIn('could still be 28%', self.run_it('true', '--runs', '10', '--count-only', code=0))
        self.assertIn('Not flaky: failed 5 of 5', self.run_it('echo "FAILED a.py::x"; false', code=4))
        self.assertIn('could not be run', self.run_it('no-such-tool', code=1))
        self.assertIn('failed 3 of 9', self.run_it('n=$(cat n 2>/dev/null || echo 0); echo $((n+1)) > n; [ $((n % 3)) != 1 ] || { echo "FAILED a.py::x"; false; }', '--runs', '9', '--count-only', code=4))

    @unittest.skipUnless(importlib.util.find_spec('pytest'), 'needs pytest')
    def test_names_the_test_that_leaves_something_behind(self):
        (self.dir / 'test_a.py').write_text('S = []\ndef test_clean(): assert not S\n' + ''.join(f'def test_{i}(): pass\n' for i in range(6)) + 'def test_leaves(): S.append(1)\n')
        lab = flakes.Lab(argparse.Namespace(test=f'"{sys.executable}" -m pytest -q test_a.py', budget=100, timeout=60), self.dir)
        name = 'test_a.py::test_clean'
        shuffled = lab.series(4, 'shuffled', lambda i: i + 1)
        self.assertGreater(shuffled[0][name], 0)
        self.assertEqual(lab.once(), set())
        cause, why = flakes.diagnose(lab, name, {'as given': (0, 5), 'shuffled': (shuffled[0][name], 4), 'alone': (0, 5)})
        self.assertEqual(cause, 'order')
        self.assertIn('fails after test_a.py::test_leaves', why)


if __name__ == '__main__':
    unittest.main()
