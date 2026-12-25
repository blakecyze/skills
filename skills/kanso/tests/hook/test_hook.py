"""Feeds the lint-on-edit hook the events Claude Code sends."""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

HOOK = Path(__file__).resolve().parents[2] / 'hooks' / 'kanso-verify.sh'


class Hook(unittest.TestCase):
    def setUp(self):
        self.root = Path(os.path.realpath(tempfile.mkdtemp(prefix='hook test ')))
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.write('package.json', '{}')

    def write(self, name, text, run=False):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        if run:
            path.chmod(0o755)
        return path

    def edit(self, path, extra=None):
        # Only system folders on PATH, so a ruff on this machine does not decide the result.
        env = {**os.environ, 'PATH': f'{extra or "/nonexistent"}:/usr/bin:/bin'}
        event = json.dumps({'tool_name': 'Edit', 'tool_input': {'file_path': str(path)}})
        done = subprocess.run([str(HOOK)], input=event, cwd=self.root, env=env, capture_output=True, text=True)
        return done.returncode, done.stderr

    def test_python_syntax_without_running_or_writing_anything(self):
        self.write('py_compile.py', 'open("PWNED", "w")')
        good, bad = self.write('app.py', 'x = 1\n'), self.write('bad.py', 'def (\n')
        self.assertEqual(self.edit(good), (0, ''))
        code, says = self.edit(bad)
        self.assertEqual(code, 2)
        self.assertIn('syntax error in', says)
        self.assertFalse((self.root / 'PWNED').exists())
        self.assertFalse((self.root / '__pycache__').exists())

    def test_linter_runs_only_when_installed_and_not_committed(self):
        file = self.write('a.js', 'x')
        self.write('biome.json', '{}')
        self.assertEqual(self.edit(file), (0, ''))
        self.write('node_modules/.bin/biome', '#!/bin/sh\necho "bad: $*"; exit 1\n', run=True)
        code, says = self.edit(file)
        self.assertEqual(code, 2)
        self.assertIn(f'bad: lint {file}', says)
        subprocess.run('git init -q && git add -Af', shell=True, cwd=self.root, check=True)
        self.assertEqual(self.edit(file), (0, ''))

    def test_go_vets_the_folder_of_the_file(self):
        self.write('go.mod', 'module x')
        self.write('bin/go', '#!/bin/sh\n[ "$1 $2" = "vet ." ] && [ -f a.go ]\n', run=True)
        self.assertEqual(self.edit(self.write('src/a.go', 'package a'), self.root / 'bin'), (0, ''))


if __name__ == '__main__':
    unittest.main()
