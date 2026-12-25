"""Runs second.sh against stand-ins for the agent CLIs. Nothing leaves the machine."""

import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / 'skills' / 'kanso-audit' / 'scripts' / 'second.sh'
REVIEWER = '#!/bin/bash\necho "$*" > "$SEEN"; cat a.py b.py; ls -a; echo changed > a.py; [ -z "$SLOW" ] || sleep 30\n'


class Second(unittest.TestCase):
    def setUp(self):
        self.temp = Path(os.path.realpath(tempfile.mkdtemp(prefix='second test ')))
        self.addCleanup(shutil.rmtree, self.temp, ignore_errors=True)
        self.repo, tools, scratch = (self.temp / n for n in ('repo', 'tools', 'scratch'))
        for folder in (self.repo, tools, scratch):
            folder.mkdir()
        (tools / 'cursor-agent').write_text(REVIEWER)
        (tools / 'cursor-agent').chmod(0o755)
        self.scratch = scratch
        self.env = {**os.environ, 'PATH': f'{tools}:/usr/bin:/bin', 'TMPDIR': str(scratch), 'SEEN': str(self.temp / 'seen'), 'GIT_CONFIG_GLOBAL': os.devnull}
        (self.repo / 'a.py').write_text('old = 1\n')
        (self.repo / '.gitignore').write_text('.env\n')
        for args in (['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']):
            subprocess.run(['git', *args], cwd=self.repo, env=self.env, check=True)
        (self.repo / 'a.py').write_text('edited = 1\n')
        (self.repo / 'b.py').write_text('untracked = 1\n')
        (self.repo / '.env').write_text('SECRET=1\n')

    def run_it(self, *args, **env):
        done = subprocess.run(['bash', str(SCRIPT), *args], cwd=self.repo, env={**self.env, **env}, capture_output=True, text=True)
        self.assertEqual((self.repo / 'a.py').read_text(), 'edited = 1\n')
        self.assertEqual([], list(self.scratch.iterdir()))
        trees = subprocess.run(['git', 'worktree', 'list'], cwd=self.repo, env=self.env, capture_output=True, text=True).stdout
        self.assertEqual(trees.count('\n'), 1, trees)
        return done.returncode, done.stdout + done.stderr

    def test_reviewer_sees_uncommitted_work_but_no_secrets(self):
        code, out = self.run_it('main')
        self.assertEqual(code, 0, out)
        for text in ('codex: not installed, skipped', '== cursor finished', 'edited = 1', 'untracked = 1'):
            self.assertIn(text, out)
        self.assertNotIn('.env\n', out)
        self.assertIn('--mode ask', (self.temp / 'seen').read_text())

    def test_slow_reviewer_is_dropped(self):
        began = time.time()
        code, out = self.run_it('main', 'cursor', SLOW='1', SECOND_LIMIT='1')
        self.assertIn('== cursor ran out of time', out)
        self.assertLess(time.time() - began, 15)

    def test_what_the_reviewer_started_is_stopped_too(self):
        tool = self.temp / 'tools' / 'cursor-agent'
        tool.write_text(f'#!/bin/bash\nbash -c \'sleep 47 & echo $! > "{self.temp}/child"; wait\' ; true\n')
        self.run_it('main', 'cursor', SECOND_LIMIT='2')
        child = int((self.temp / 'child').read_text())
        time.sleep(0.5)
        with self.assertRaises(ProcessLookupError):
            os.kill(child, 0)

    def test_nested_repository_stays_behind(self):
        nested = self.repo / 'nested'
        nested.mkdir()
        subprocess.run(['git', 'init', '-q'], cwd=nested, env=self.env, check=True)
        (nested / '.gitignore').write_text('.env\n')
        (nested / '.env').write_text('SECRET=2\n')
        (self.temp / 'tools' / 'cursor-agent').write_text('#!/bin/bash\nls -aR; cat nested/.env\n')
        code, out = self.run_it('main', 'cursor')
        self.assertIn('left out the nested repository nested/', out)
        self.assertNotIn('SECRET', out)
        self.assertIn('b.py', out)

    def test_bad_input(self):
        self.assertEqual(self.run_it()[0], 2)
        self.assertEqual(self.run_it('nope')[0], 2)
        self.assertEqual(self.run_it('main', 'gemini')[0], 2)
        self.assertEqual(self.run_it('main', 'codex')[0], 3)


if __name__ == '__main__':
    unittest.main()
