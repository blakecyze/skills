"""Runs unasked.py on tiny repositories full of near-identical code, where a patch can land on the wrong copy."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "skills" / "kanso-unasked" / "scripts" / "unasked.py"
ENV = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}


def functions(*audited, extra=()):
    """Six four-line functions that differ only in name. Audited ones call audit(x); extra lines go in f1."""
    out = []
    for n in range(1, 7):
        out += [f"def f{n}(x):", "    x = clean(x)"] + (["    audit(x)"] if n in audited else []) + ["    return x"]
        out += list(extra) if n == 1 else []
        out += [""]
    return "\n".join(out) + "\n"


class Unasked(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "repo"
        self.root.mkdir()
        self.git("init", "-q", "-b", "main")
        self.start("f.py", functions())

    def git(self, *args):
        done = subprocess.run(["git", *args], cwd=self.root, env=ENV, capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout

    def start(self, name, text):
        self.file = self.root / name
        self.file.write_text(text)
        self.git("add", "-A")
        self.git("commit", "-qm", "base")

    def run_script(self, *args, code=0):
        done = subprocess.run([sys.executable, str(SCRIPT), *args], cwd=self.root, env=ENV, capture_output=True, text=True)
        self.assertEqual(done.returncode, code, done.stdout + done.stderr)
        return done.stdout + done.stderr

    def classify(self, asked, *items):
        """Collect, then render with these hunks asked for and one item per remaining group."""
        self.run_script("collect")
        data = {"ask": ["do it"], "asked": [{"quote": "do it", "hunks": asked}] if asked else [], "items": [{"title": f"t{n}", "why": "w", "kind": "added", "impact": "med", "hunks": hunks} for n, hunks in enumerate(items)]}
        path = self.root.parent / "items.json"
        path.write_text(json.dumps(data))
        self.run_script("render", str(path), "--no-open")

    def test_cut_refuses_when_its_line_has_already_gone(self):
        self.file.write_text(functions(1, 4))
        self.classify(["h1"], ["h2"])
        self.file.write_text(functions(1))
        self.assertIn("Nothing was cut", self.run_script("cut", "1", code=1))
        self.assertEqual(self.file.read_text(), functions(1))
        self.assertIn("Nothing to undo", self.run_script("undo", code=1))

    def test_cut_refuses_when_another_copy_sits_at_the_same_line(self):
        self.file.write_text(functions(1, 4))
        self.classify(["h1"], ["h2"])
        moved = "\n" * 13 + functions(1, 4)
        self.assertEqual(moved.split("\n").index("    audit(x)"), functions(1, 4).split("\n").index("    audit(x)", 4))
        self.file.write_text(moved)
        self.run_script("cut", "1", code=1)
        self.assertEqual(self.file.read_text(), moved)

    def test_undo_refuses_when_the_file_moved_after_the_cut(self):
        self.file.write_text(functions(2))
        self.classify([], ["h1"])
        self.run_script("cut", "1")
        self.assertEqual(self.file.read_text(), functions())
        moved = "#\n#\n#\n#\n" + functions()
        self.file.write_text(moved)
        self.assertIn("Could not undo", self.run_script("undo", code=1))
        self.assertEqual(self.file.read_text(), moved)
        self.file.write_text(functions())
        self.run_script("undo")
        self.assertEqual(self.file.read_text(), functions(2))

    def test_cut_is_exact_below_a_long_requested_change(self):
        extra = [f"# asked {n}" for n in range(9)]
        self.file.write_text(functions(2, 3, 4, 5, extra=extra))
        self.classify(["h1", "h2", "h3", "h5"], ["h4"])
        self.run_script("cut", "1")
        self.assertEqual(self.file.read_text(), functions(2, 3, 5, extra=extra))
        self.run_script("undo")
        self.assertEqual(self.file.read_text(), functions(2, 3, 4, 5, extra=extra))

    def test_cuts_one_after_another_and_undo_back(self):
        extra = [f"# extra {n}" for n in range(9)]
        full = functions(2, 3, 4, 5, extra=extra)
        self.file.write_text(full)
        self.classify(["h2", "h3", "h5"], ["h1:4-7"], ["h1:8-12"], ["h4"])
        first = functions(2, 3, 4, 5, extra=extra[4:])
        second = functions(2, 3, 4, 5)
        third = functions(2, 3, 5)
        for number, expected in (("1", first), ("2", second), ("3", third)):
            self.run_script("cut", number)
            self.assertEqual(self.file.read_text(), expected)
        self.assertIn("already cut", self.run_script("cut", "3", code=1))
        for expected in (second, first, full):
            self.run_script("undo")
            self.assertEqual(self.file.read_text(), expected)
        self.run_script("cut", "3")
        self.assertEqual(self.file.read_text(), functions(2, 3, 5, extra=extra))

    def test_an_edit_in_another_file_does_not_block_a_cut(self):
        (self.root / "other.py").write_text("one\n")
        self.file.write_text(functions(4))
        self.classify(["h2"], ["h1"])
        (self.root / "other.py").write_text("two\n")
        self.run_script("cut", "1")
        self.assertEqual(self.file.read_text(), functions())

    def test_names_git_quotes_are_guarded_too(self):
        self.start('we"ird é.py', functions())
        self.file.write_text(functions(1, 4))
        self.classify(["h1"], ["h2"])
        self.file.write_text(functions(1))
        self.run_script("cut", "1", code=1)
        self.assertEqual(self.file.read_text(), functions(1))
        self.file.write_text(functions(1, 4))
        self.run_script("cut", "1")
        self.assertEqual(self.file.read_text(), functions(1))

    def test_new_deleted_and_emptied_files_round_trip(self):
        self.start("gone.py", "a\nb\n")
        self.start("filled.py", "")
        self.start("emptied.py", "c\nd\n")
        (self.root / "gone.py").unlink()
        (self.root / "filled.py").write_text("e\n")
        (self.root / "emptied.py").write_text("")
        (self.root / "new.py").write_text("f\n")
        self.classify([], ["h1", "h2", "h3", "h4"])
        self.run_script("cut", "1")
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.run_script("undo")
        self.assertEqual(self.git("status", "--porcelain"), " M emptied.py\n M filled.py\n D gone.py\n?? new.py\n")

    def test_a_new_file_cut_in_two_goes_and_comes_back(self):
        new = self.root / "new.py"
        new.write_text("a\nb\nc\nd\n")
        self.classify([], ["h1:1-2"], ["h1:3-4"])
        self.run_script("cut", "1")
        self.assertEqual(new.read_text(), "c\nd\n")
        self.run_script("cut", "2")
        self.assertFalse(new.exists())
        self.run_script("undo")
        self.assertEqual(new.read_text(), "c\nd\n")
        self.run_script("undo")
        self.assertEqual(new.read_text(), "a\nb\nc\nd\n")

    def test_staged_extras_are_named(self):
        self.file.write_text(functions(4))
        (self.root / "extra.txt").write_text("extra\n")
        self.git("add", "-A")
        self.classify([], ["h1", "h2"])
        out = self.run_script("cut", "1")
        self.assertIn("extra.txt, f.py", out)
        self.assertIn("git add", out)

    def test_nothing_is_said_when_the_extras_were_not_staged(self):
        self.file.write_text(functions(1))
        self.git("add", "-A")
        self.file.write_text(functions(1, 4))
        self.classify(["h1"], ["h2"])
        self.assertNotIn("staged", self.run_script("cut", "1"))


if __name__ == "__main__":
    unittest.main()
