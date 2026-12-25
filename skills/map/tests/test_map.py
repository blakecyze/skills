"""Runs map.py on tiny repositories: text people wrote must survive, and the map must land in the right folder."""

import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "skills" / "map" / "scripts" / "map.py"
ENV = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}
BLOCK = "".join(f"  total += rate{n} * hours{n};\n" for n in range(8))


class MapTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()

    def git(self, where, *args):
        done = subprocess.run(["git", "-c", "protocol.file.allow=always", *args], cwd=where, env=ENV, capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout

    def map(self, where, *args, code=0):
        done = subprocess.run([sys.executable, str(SCRIPT), *args], cwd=where, env=ENV, capture_output=True, text=True)
        self.assertEqual(done.returncode, code, done.stdout + done.stderr)
        return done.stdout + done.stderr

    def commit(self, where, message="c"):
        self.git(where, "add", "-A")
        self.git(where, "commit", "-qm", message)

    def repo(self, files, name="repo"):
        root = self.home / name
        root.mkdir(parents=True)
        self.git(root, "init", "-q", "-b", "main")
        for path, text in files.items():
            (root / path).parent.mkdir(parents=True, exist_ok=True)
            (root / path).write_text(text)
        self.commit(root)
        return root

    def fill(self, page, row, text):
        """Write into the last, empty cell of the row that starts with this key."""
        before = page.read_text()
        after = re.sub(rf"^(\| `?{re.escape(row)}`? \|.*\|)  \|$", lambda m: f"{m[1]} {text} |", before, flags=re.M)
        self.assertNotEqual(before, after, f"no empty row {row} in:\n{before}")
        page.write_text(after)

    def row(self, page, key):
        return next((line for line in page.read_text().splitlines() if re.match(rf"\| `?{re.escape(key)}`? \|", line)), "")


class KeptText(MapTest):
    def duplicated(self):
        root = self.repo({"one.js": f"function one() {{\n{BLOCK}}}\n", "two.js": f"function two() {{\n{BLOCK}}}\n"})
        self.map(root, "init")
        self.commit(root, "ignore")
        self.map(root, "dupes", "--write")
        page = root / "map/dupes.md"
        return root, page, re.search(r"^\| (b-\w+) \|", page.read_text(), re.M)[1]

    def test_decision_survives_a_branch_without_the_duplicate(self):
        root, page, key = self.duplicated()
        self.fill(page, key, "canonical: one.js, because a \\| b")
        side = self.home / "side"
        self.git(root, "worktree", "add", "-q", "-b", "side", str(side))
        (side / "two.js").unlink()
        self.map(side, "dupes", "--write")
        self.map(side, "dupes", "--write")
        self.assertEqual(self.row(page, key), "")
        self.map(root, "dupes", "--write")
        self.assertIn("| canonical: one.js, because a \\| b |", self.row(page, key))

    def test_a_cleared_decision_stays_cleared(self):
        root, page, key = self.duplicated()
        self.fill(page, key, "accepted: fine")
        self.map(root, "dupes", "--write")
        page.write_text(page.read_text().replace("accepted: fine", ""))
        self.map(root, "dupes", "--write")
        self.map(root, "dupes", "--write")
        self.assertNotIn("accepted: fine", page.read_text())

    def pictured(self, **images):
        root = self.repo({f"{name}.png": text for name, text in images.items()})
        self.map(root, "init")
        self.commit(root, "ignore")
        self.map(root, "images", "--write")
        return root, root / "map/images.md"

    def test_shows_survives_a_branch_without_the_image(self):
        root, page = self.pictured(a="AAA", b="BBB")
        self.fill(page, "a.png", "red logo")
        self.git(root, "checkout", "-qb", "gone")
        self.git(root, "rm", "-q", "a.png")
        self.map(root, "images", "--write")
        self.assertEqual(self.row(page, "a.png"), "")
        # A third branch, where the same picture has another name.
        self.git(root, "reset", "-q", "--hard")
        self.git(root, "mv", "a.png", "c.png")
        self.map(root, "images", "--write")
        self.assertIn("red logo", self.row(page, "c.png"))
        self.git(root, "reset", "-q", "--hard")
        self.map(root, "images", "--write")
        self.assertIn("red logo", self.row(page, "a.png"))

    def test_a_renamed_image_can_still_be_cleared(self):
        root, page = self.pictured(a="AAA")
        self.fill(page, "a.png", "red logo")
        self.git(root, "mv", "a.png", "c.png")
        self.map(root, "images", "--write")
        page.write_text(page.read_text().replace("red logo", ""))
        self.map(root, "images", "--write")
        self.assertNotIn("red logo", page.read_text())

    def test_identical_images_keep_their_own_text(self):
        root, page = self.pictured(a="AAA", b="AAA")
        self.fill(page, "a.png", "header logo")
        self.fill(page, "b.png", "footer logo")
        (root / "a.png").unlink()
        self.map(root, "images", "--write")
        self.git(root, "checkout", "-q", "a.png")
        self.map(root, "images", "--write")
        self.assertIn("header logo", self.row(page, "a.png"))
        self.assertIn("footer logo", self.row(page, "b.png"))


class WhereTheMapGoes(MapTest):
    def test_worktrees_of_an_ordinary_clone_share_the_main_checkout(self):
        root = self.repo({"a.js": "let a\n"}, "with [odd] name")
        side = self.home / "side"
        self.git(root, "worktree", "add", "-q", str(side))
        (side / "sub").mkdir()
        self.map(side / "sub", "init")
        self.assertTrue((root / "map/.state.json").exists())
        self.assertFalse((side / "map").exists())
        self.assertEqual((root / ".gitignore").read_text(), "/map/\n")

    def test_bare_clone_with_worktrees_uses_the_checkout(self):
        source = self.repo({"a.js": "let a\n"}, "source")
        # The folder above the bare clone is somebody else's repository, which is the worst case.
        outer = self.repo({"b.js": "let b\n"}, "code")
        bare = outer / "proj.git"
        self.git(self.home, "clone", "-q", "--bare", str(source), str(bare))
        self.git(bare, "worktree", "add", "-q", str(outer / "proj"), "main")
        self.map(outer / "proj", "init")
        self.assertTrue((outer / "proj/map/.state.json").exists())
        self.assertFalse((outer / "map").exists())
        self.assertFalse((outer / ".gitignore").exists())
        self.assertNotIn("map", self.git(outer / "proj", "status", "--porcelain").replace(".gitignore", ""))

    def test_submodule_uses_its_own_checkout(self):
        lib = self.repo({"a.js": "let a\n"}, "lib")
        parent = self.repo({"b.js": "let b\n"}, "super")
        self.git(parent, "submodule", "add", "-q", str(lib), "lib")
        self.map(parent / "lib", "init")
        self.assertTrue((parent / "lib/map/.state.json").exists())
        self.assertFalse((parent / ".git/modules/map").exists())
        self.assertFalse((parent / ".git/modules/.gitignore").exists())

    def test_tracked_map_is_refused_from_a_worktree_too(self):
        root = self.repo({"a.js": "let a\n", "map/dupes.md": "# Mine, hand written\n", "map/.state.json": json.dumps({"pages": {}, "images": {}})})
        side = self.home / "side"
        self.git(root, "worktree", "add", "-q", str(side))
        for where in (root, side):
            self.assertIn("tracked files", self.map(where, "dupes", "--write", code=1))
            self.assertEqual(self.map(where, "status"), "")
        self.assertEqual((root / "map/dupes.md").read_text(), "# Mine, hand written\n")


if __name__ == "__main__":
    unittest.main()
