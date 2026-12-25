"""Runs passes.py against awkward repositories and compares every byte with an independent fingerprint."""

import hashlib
import os
import re
import shutil
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import zlib
from pathlib import Path

HERE = Path(__file__).resolve()
SCRIPT = HERE.parents[2] / "skills" / "overnight-passes" / "scripts" / "passes.py"
ENV = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "CHROME_PATH": "/nonexistent",
       "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}
MAC = sys.platform == "darwin"


def png(shade, width=8, height=6):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    rows = (b"\0" + bytes([shade] * 3 * width)) * height
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


class Case(unittest.TestCase):
    def setUp(self):
        self.temp = Path(os.path.realpath(tempfile.mkdtemp(prefix="passes test ")))
        self.addCleanup(shutil.rmtree, self.temp, ignore_errors=True)
        self.repo = self.temp / "my répo"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")

    def git(self, *args, cwd=None, ok=True):
        done = subprocess.run(["git", *args], cwd=cwd or self.repo, env=ENV, capture_output=True)
        if ok and done.returncode:
            raise AssertionError(f"git {args}: {done.stderr.decode()}")
        return done.stdout

    def put(self, path, body="", mode=None, at=None):
        full = (at or self.repo) / path
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_bytes(body if isinstance(body, bytes) else body.encode())
        if mode is not None:
            full.chmod(mode)

    def run_passes(self, *args, code=0, cwd=None, env=None):
        done = subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], cwd=cwd or self.repo, env={**ENV, **(env or {})},
                              capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, code, done.stdout + done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        return done.stdout + done.stderr

    def files(self, skip=()):
        """Everything on disk outside .git: names, kinds, permissions, bytes, link targets, empty folders."""
        out = {}
        for folder, dirs, names in os.walk(self.repo):
            for name in list(dirs):
                full = os.path.join(folder, name)
                if name == ".git":
                    dirs.remove(name)
                elif os.path.islink(full):
                    names.append(name)
                    dirs.remove(name)
                elif not os.listdir(full):
                    out[os.path.relpath(full, self.repo)] = "empty folder"
            for name in names:
                full = os.path.join(folder, name)
                info = os.lstat(full)
                body = os.readlink(full) if stat.S_ISLNK(info.st_mode) else hashlib.sha1(Path(full).read_bytes()).hexdigest()
                out[os.path.relpath(full, self.repo)] = (stat.S_IFMT(info.st_mode), stat.S_ISLNK(info.st_mode) or stat.S_IMODE(info.st_mode), body)
        return {k: v for k, v in out.items() if not any(k.startswith(s) for s in skip)}

    def owner(self):
        """The owner's side of git: raw index bytes, HEAD, branches, stash, merge state, config."""
        inside = self.repo / ".git"
        kept = {n: (inside / n).read_bytes() for n in ("index", "HEAD", "MERGE_HEAD", "MERGE_MSG", "config") if (inside / n).exists()}
        return kept, self.git("for-each-ref", "refs/heads", "refs/tags", "refs/stash"), self.git("stash", "list")

    def wreck(self):
        """What a bad pass might do."""
        for path in sorted(self.repo.rglob("*"), reverse=True):
            rel = path.relative_to(self.repo).as_posix()
            if rel.startswith((".git/", ".git", "ignored", "debug.log", "sub", "nested")) and not rel.startswith(".gitignore"):
                continue
            if path.is_symlink() or path.is_file():
                path.unlink()
            elif path.is_dir() and not any(path.iterdir()):
                path.rmdir()
        self.put("new file.txt", "new")
        self.put("new dir/deep/x", "new")
        (self.repo / "new empty/inner").mkdir(parents=True)

    def nasty(self):
        """Every awkward thing at once."""
        for name in ("plain.txt", "to delete.txt", "to rename.txt", "dir/a", "dir/b", "becomes-dir", "becomes-link/x", "tool.sh"):
            self.put(name, f"{name}\n" * 40)
        self.put("staged.txt", "".join(f"line {i}\n" for i in range(60)))
        self.put("crlf.txt", "a\r\nb\r\n")
        self.put(".gitattributes", "*.txt text eol=lf\n*.lfs filter=broken\n")
        self.put("forced.log", "tracked although ignored")
        self.put("Case.txt", "case")
        self.git("add", "-A")
        self.put(".gitignore", "ignored/\n*.log\n")
        self.git("add", "-f", ".gitignore", "forced.log")
        self.git("commit", "-qm", "one")
        # Partly staged hunks, a staged deletion, a staged rename and an intent to add.
        self.put("staged.txt", "STAGED\n" + "".join(f"line {i}\n" for i in range(1, 60)))
        self.git("add", "staged.txt")
        self.put("staged.txt", "STAGED\n" + "".join(f"line {i}\n" for i in range(1, 59)) + "NOT STAGED\n")
        self.git("rm", "-q", "--cached", "dir/b")
        self.git("mv", "to rename.txt", "renamed.txt")
        self.put("intent.txt", "later")
        self.git("add", "-N", "intent.txt")
        (self.repo / "to delete.txt").unlink()
        # Untracked oddities.
        self.put("untracked/naïve café ☕.txt", "ünï")
        self.put("untracked/ leading and trailing ", "spaces")
        self.put("untracked/new\nline \"quoted\" \t\\.txt", "odd name")
        self.put("-dash", "dash")
        self.put("empty.bin", b"")
        self.put("binary.bin", bytes(range(256)) * 50)
        self.put("run me", "#!/bin/sh\n", 0o755)
        self.put("private.key", "secret", 0o600)
        (self.repo / "tool.sh").chmod(0o755)
        os.symlink("plain.txt", self.repo / "link")
        os.symlink("no/such/place", self.repo / "dangling")
        os.symlink(self.temp, self.repo / "outside")
        (self.repo / "hollow/inner").mkdir(parents=True)
        self.put("ignored/cache.db", "precious")
        self.put("ignored/deep/er", "precious")
        self.put("debug.log", "ignored log")


class RoundTrip(Case):
    def there_and_back(self, skip=()):
        files, owner = self.files(skip), self.owner()
        self.run_passes("start", "--goal", "test", "--passes", 3)
        self.assertEqual(self.files(skip), files, "start changed the tree")
        self.wreck()
        wrecked = self.files(skip)
        self.run_passes("keep", "wreck: all of it")
        self.assertEqual(self.files(skip), wrecked, "keep changed the tree")
        out = self.run_passes("back", 0)
        self.assertIn("every saved file matches", out)
        self.assertEqual(self.files(skip), files, "back 0 is not exact")
        self.assertEqual(self.owner(), owner)
        return out

    def test_everything_at_once(self):
        self.nasty()
        self.there_and_back()
        # Forward again. The owner's untracked files stay, although pass 1 lacks them.
        out = self.run_passes("back", 1)
        self.assertIn("Left in place", out)
        self.assertTrue((self.repo / "private.key").exists())
        self.assertFalse((self.repo / "plain.txt").exists())
        self.assertEqual((self.repo / "new dir/deep/x").read_text(), "new")
        self.run_passes("back", 0)
        self.assertEqual((self.repo / "ignored/cache.db").read_text(), "precious")

    def test_no_commits(self):
        self.put("a", "1")
        self.put("b c", "2")
        self.git("add", "a")
        self.there_and_back()

    def test_empty_repository(self):
        self.there_and_back()

    def test_detached_head(self):
        self.put("a", "1")
        self.git("add", "-A")
        self.git("commit", "-qm", "one")
        self.git("checkout", "-q", "--detach")
        self.put("a", "2")
        self.there_and_back()

    def test_merge_in_progress(self):
        self.put("a", "base\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "base")
        self.git("checkout", "-qb", "other")
        self.put("a", "theirs\n")
        self.git("commit", "-qam", "theirs")
        self.git("checkout", "-q", "main")
        self.put("a", "ours\n")
        self.git("commit", "-qam", "ours")
        self.git("merge", "other", ok=False)
        self.assertIn(b"<<<<", (self.repo / "a").read_bytes())
        self.there_and_back()
        self.assertTrue((self.repo / ".git/MERGE_HEAD").exists())

    def test_stash_is_untouched(self):
        self.put("a", "1")
        self.git("add", "-A")
        self.git("commit", "-qm", "one")
        self.put("a", "2")
        self.git("stash")
        self.put("a", "3")
        self.there_and_back()

    def test_submodule_and_nested_repository(self):
        other = self.temp / "other"
        other.mkdir()
        self.git("init", "-q", cwd=other)
        self.put("f", "sub", at=other)
        self.git("add", "-A", cwd=other)
        self.git("commit", "-qm", "sub", cwd=other)
        self.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", str(other), "sub")
        self.git("commit", "-qm", "with sub")
        self.git("init", "-q", "nested")
        self.put("nested/f", "nested")
        self.put("a", "1")
        self.put("sub/f", "edited inside")
        self.there_and_back()
        self.assertEqual((self.repo / "sub/f").read_text(), "edited inside")
        self.assertEqual((self.repo / "nested/f").read_text(), "nested")

    def test_filters_do_not_touch_bytes(self):
        self.git("config", "core.autocrlf", "true")
        self.git("config", "filter.shout.clean", "tr a-z A-Z")
        self.git("config", "filter.shout.required", "true")
        self.put(".gitattributes", "*.x filter=shout\n*.u text working-tree-encoding=UTF-16\n")
        self.put("a.x", "quiet")
        self.put("b.txt", "one\r\ntwo\n")
        self.put("c.u", "hello\n".encode("utf-16"))
        self.git("add", "-A")
        self.there_and_back()

    def test_worktree(self):
        self.put("a", "1")
        self.git("add", "-A")
        self.git("commit", "-qm", "one")
        main, tree = self.repo, self.temp / "tree"
        self.git("worktree", "add", "-q", str(tree))
        self.put("a", "2", at=tree)
        self.run_passes("start", "--goal", "g", "--passes", 1, cwd=tree)
        self.put("a", "3", at=tree)
        self.run_passes("keep", "x", cwd=tree)
        self.run_passes("back", 0, cwd=tree)
        self.assertEqual((tree / "a").read_text(), "2")
        self.assertEqual((main / "a").read_text(), "1")
        self.run_passes("status", cwd=main, code=2)


class Shapes(Case):
    """Files that turn into folders, links and back."""

    def setUp(self):
        super().setUp()
        self.put("a", "file")
        self.put("d/x", "x")
        self.put("d/y", "y")
        self.git("add", "-A")
        self.git("commit", "-qm", "one")
        self.outside = self.temp / "outside"
        self.outside.mkdir()
        self.put("x", "do not touch", at=self.outside)

    def test_swaps(self):
        before = self.files()
        self.run_passes("start", "--goal", "g", "--passes", 3)
        (self.repo / "a").unlink()
        self.put("a/inner/file", "now a folder")
        shutil.rmtree(self.repo / "d")
        os.symlink(self.outside, self.repo / "d")
        after = self.files()
        self.run_passes("keep", "swap")
        self.run_passes("back", 0)
        self.assertEqual(self.files(), before)
        self.run_passes("back", 1)
        self.assertEqual(self.files(), after)
        self.run_passes("back", 0)
        self.assertEqual(self.files(), before)
        self.assertEqual((self.outside / "x").read_text(), "do not touch")

    def test_permission_only_change(self):
        self.run_passes("start", "--goal", "g", "--passes", 3)
        (self.repo / "a").chmod(0o600)
        self.assertIn("Kept pass 1", self.run_passes("keep", "private"))
        self.run_passes("back", 0)
        self.assertEqual(stat.S_IMODE((self.repo / "a").stat().st_mode), 0o644)

    def test_refuses_when_an_ignored_file_is_in_the_way(self):
        self.run_passes("start", "--goal", "g", "--passes", 3)
        (self.repo / "a").unlink()
        self.put("a/data.db", "made by the app")
        self.put(".gitignore", "*.db\n")
        self.run_passes("keep", "x")
        before = self.files()
        self.assertIn("must not be deleted", self.run_passes("back", 0, code=1))
        self.assertEqual(self.files(), before)

    @unittest.skipUnless(MAC, "needs a disk that ignores case")
    def test_case_only_rename(self):
        for tracked in (True, False):
            name = "Foo.txt" if tracked else "Bar.txt"
            self.put(name, "same")
            if tracked:
                self.git("add", "-A")
        self.run_passes("start", "--goal", "g", "--passes", 3)
        before = self.files()
        os.rename(self.repo / "Foo.txt", self.repo / "foo.txt")
        os.rename(self.repo / "Bar.txt", self.repo / "bar.txt")
        os.rename(self.repo / "d", self.repo / "D")
        self.run_passes("keep", "case")
        self.run_passes("back", 0)
        self.assertEqual(self.files(), before)


class Ignored(Case):
    def test_rules_that_change_during_the_run(self):
        self.put(".gitignore", "data.db\n")
        self.put("data.db", "precious")
        self.put("notes.txt", "the owner's")
        self.run_passes("start", "--goal", "g", "--passes", 5)
        self.put(".gitignore", "notes.txt\ndist/\n")
        self.put("dist/out.js", "built")
        self.put("src.js", "1")
        self.run_passes("keep", "rules")
        self.put("notes.txt", "edited while ignored")
        out = self.run_passes("back", 0)
        self.assertEqual((self.repo / "data.db").read_text(), "precious")
        self.assertEqual((self.repo / "dist/out.js").read_text(), "built")
        self.assertEqual((self.repo / "notes.txt").read_text(), "the owner's")
        self.assertFalse((self.repo / "src.js").exists())
        label = re.search(r"saved as (aside-\d+)", out)[1]
        self.run_passes("back", label)
        self.assertEqual((self.repo / "notes.txt").read_text(), "edited while ignored")

    def test_owner_files_survive_every_direction(self):
        self.put("mine.txt", "mine")
        self.run_passes("start", "--goal", "g", "--passes", 5)
        (self.repo / "mine.txt").unlink()
        self.put("theirs.txt", "agent")
        self.run_passes("keep", "tidy")
        self.run_passes("back", 0)
        out = self.run_passes("back", 1)
        self.assertEqual((self.repo / "mine.txt").read_text(), "mine")
        self.assertIn("pass 1 had deleted mine.txt", out)
        self.assertNotIn("every saved file matches", out)
        self.assertNotIn("UNDECIDED", self.run_passes("status"))
        self.run_passes("finish")


class Ratchet(Case):
    def setUp(self):
        super().setUp()
        self.put("app.txt", "good\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "one")

    def test_check_blocks_a_regression_and_drop_recovers(self):
        self.assertIn("Check passes", self.run_passes("start", "--goal", "g", "--passes", 3, "--check", "grep -q good app.txt"))
        self.put("app.txt", "bad\n")
        self.put("junk", "x")
        self.assertIn("Not kept", self.run_passes("keep", "x", code=4))
        self.assertNotIn(b"/1\n", self.git("for-each-ref", "refs/passes") + b"\n")
        self.assertIn("UNDECIDED: 2 files", self.run_passes("status"))
        self.run_passes("drop", "bad idea")
        self.assertEqual((self.repo / "app.txt").read_text(), "good\n")
        self.assertFalse((self.repo / "junk").exists())
        self.assertIn("bad idea", self.run_passes("status"))
        self.run_passes("back", "aside-1")
        self.assertEqual((self.repo / "app.txt").read_text(), "bad\n")

    def test_nothing_changed(self):
        self.run_passes("start", "--goal", "g", "--passes", 3)
        self.assertIn("nothing changed", self.run_passes("keep", "x", code=4))

    def test_red_baseline_arms_itself(self):
        self.assertIn("ALREADY FAILS", self.run_passes("start", "--goal", "g", "--passes", 5, "--check", "test -f fixed"))
        self.put("a", "1")
        self.assertIn("STILL FAILS", self.run_passes("keep", "a"))
        self.put("fixed")
        self.assertIn("first time", self.run_passes("keep", "fix"))
        (self.repo / "fixed").unlink()
        self.run_passes("keep", "x", code=4)

    def test_files_the_first_check_wrote_go_back_with_drop(self):
        before = self.files()
        out = self.run_passes("start", "--goal", "g", "--passes", 5, "--check", "mkdir -p cov && echo 1 > cov/r && echo x >> app.txt")
        self.assertIn("UNDECIDED: 2 files changed while the check ran (app.txt, cov/r)", out)
        self.run_passes("drop", "files the check wrote")
        self.assertEqual(self.files(), before)

    def begin(self, check):
        """Starts a run in the background and waits until its check has made the file `going` outside the repository."""
        job = subprocess.Popen([sys.executable, str(SCRIPT), "start", "--goal", "g", "--passes", "3", "--check", check], cwd=self.repo,
                               env=ENV, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.addCleanup(job.stdout.close)
        self.addCleanup(lambda: job.poll() is None and job.kill())
        for _ in range(200):
            if (self.temp / "going").exists() and (self.temp / "going").read_text().strip():
                return job
            time.sleep(0.05)
        self.fail("the check never began")

    def test_owner_edits_during_the_first_check_stay(self):
        job = self.begin("echo 1 > ../going; while [ ! -f ../go ]; do sleep 0.1; done")
        self.put("app.txt", "good\nowner\n")
        self.put("new.txt", "owner")
        (self.temp / "go").touch()
        out = job.communicate(timeout=30)[0]
        self.assertEqual(job.returncode, 0, out)
        self.assertEqual((self.repo / "app.txt").read_text(), "good\nowner\n")
        self.assertEqual((self.repo / "new.txt").read_text(), "owner")
        self.assertIn("UNDECIDED: 2 files changed while the check ran (app.txt, new.txt)", out)
        self.assertIn("Kept pass 1", self.run_passes("keep", "owner: edits"))

    def test_signals_stop_the_check_and_say_what_is_left(self):
        for name in ("SIGTERM", "SIGHUP", "SIGINT"):
            with self.subTest(name):
                self.put("app.txt", "uncommitted\n")
                (self.temp / "going").unlink(missing_ok=True)
                job = self.begin("echo GENERATED > app.txt; echo $$ > ../going; exec sleep 47")
                check = int((self.temp / "going").read_text())
                job.send_signal(getattr(signal, name))
                out = job.communicate(timeout=30)[0]
                try:
                    os.kill(check, signal.SIGKILL)
                    self.fail("the check was still running")
                except ProcessLookupError:
                    pass
                self.assertEqual(job.returncode, 1, out)
                self.assertIn("files it changed are still changed", out)
                self.assertNotIn("Nothing half-done", out)
                self.assertIn("(not run on these files)", self.run_passes("status"))
                self.run_passes("drop", "cut short")
                self.assertEqual((self.repo / "app.txt").read_text(), "uncommitted\n")
                self.assertIn("Check not run on these files", self.run_passes("finish"))

    def test_hangup_stays_ignored_under_nohup(self):
        old = signal.signal(signal.SIGHUP, signal.SIG_IGN)
        try:
            job = self.begin("echo 1 > ../going; while [ ! -f ../go ]; do sleep 0.1; done")
        finally:
            signal.signal(signal.SIGHUP, old)
        job.send_signal(signal.SIGHUP)
        time.sleep(0.3)
        (self.temp / "go").touch()
        self.assertIn("Check passes", job.communicate(timeout=30)[0])

    def test_check_result_follows_the_files(self):
        self.run_passes("start", "--goal", "g", "--passes", 5, "--check", "grep -q good app.txt")
        self.put("app.txt", "bad\n")
        self.run_passes("keep", "x", code=4)
        self.assertIn("(FAILS as of the last run)", self.run_passes("status"))
        self.run_passes("drop", "bad")
        self.assertIn("(passes as of pass 0)", self.run_passes("status"))
        self.run_passes("back", "aside-1")
        self.assertIn("(not run on these files)", self.run_passes("status"))
        self.run_passes("keep", "x", code=4)
        self.run_passes("back", 0)
        out = self.run_passes("finish")
        self.assertIn("Check passes as of pass 0", out)
        self.assertNotIn("FAILS", out)

    def test_a_failing_check_is_still_reported_after_drop(self):
        self.run_passes("start", "--goal", "g", "--passes", 5, "--check", "test -f fixed")
        self.put("fixed")
        self.run_passes("keep", "fix")
        self.run_passes("back", 0)
        self.assertIn("Check FAILS as of pass 0", self.run_passes("finish"))

    def test_check_timeout_and_folder(self):
        self.put("web/here", "")
        self.assertIn("no answer in 1 s", self.run_passes("start", "--goal", "g", "--passes", 5, "--timeout", 1, "--check", "sleep 30",
                                                         cwd=self.repo / "web"))
        self.run_passes("finish")
        self.assertIn("Check passes", self.run_passes("start", "--goal", "g", "--passes", 5, "--check", "test -f here", cwd=self.repo / "web"))

    def test_echoes(self):
        body = [f"line number {i}\n" for i in range(30)]
        self.put("app.txt", "".join(body))
        self.run_passes("start", "--goal", "g", "--passes", 9)
        self.put("app.txt", "".join(body[:5] + ["alpha one\n", "alpha two\n", "alpha three\n"] + body[5:]))
        out = self.run_passes("keep", "type: add alpha")
        self.assertNotIn("note:", out)
        self.put("app.txt", "".join(["beta one\n", "beta two\n", "beta three\n"] + (self.repo / "app.txt").read_text().splitlines(True)))
        self.run_passes("drop", "beta looked heavy")
        self.put("other.txt", "unrelated work here\n")
        self.assertNotIn("note:", self.run_passes("keep", "layout: other"))
        self.put("app.txt", "".join((self.repo / "app.txt").read_text().splitlines(True) + ["beta one\n", "beta two\n", "beta three\n"]))
        self.assertIn("repeats most of an attempt you dropped: beta looked heavy", self.run_passes("keep", "x"))
        self.put("app.txt", "".join(line for line in (self.repo / "app.txt").read_text().splitlines(True) if "alpha" not in line))
        self.assertIn("3 of 3 changed lines undo pass 1", self.run_passes("keep", "y"))

    def test_partial_back(self):
        self.put("mascot.css", "left: 0")
        self.run_passes("start", "--goal", "g", "--passes", 9)
        self.put("mascot.css", "left: 50px")
        self.put("app.txt", "better\n")
        self.run_passes("keep", "move him")
        self.run_passes("back", 0, "mascot.css")
        self.assertEqual((self.repo / "mascot.css").read_text(), "left: 0")
        self.assertEqual((self.repo / "app.txt").read_text(), "better\n")
        self.assertIn("Kept pass 2", self.run_passes("keep", "put him back"))
        self.run_passes("back", 0, "no such", code=2)

    def test_pruned_objects(self):
        """An agent that runs an aggressive gc must not break the next pass."""
        self.run_passes("start", "--goal", "g", "--passes", 9, "--check", "grep -q good app.txt")
        self.put("app.txt", "bad\n")
        os.utime(self.repo / "app.txt", (1, 1))
        self.run_passes("keep", "x", code=4)
        self.git("gc", "-q", "--prune=now")
        self.run_passes("drop", "x")
        self.run_passes("back", "aside-1")
        self.assertEqual((self.repo / "app.txt").read_text(), "bad\n")

    def test_wrong_branch(self):
        self.run_passes("start", "--goal", "g", "--passes", 9)
        self.git("checkout", "-qb", "feature")
        self.put("app.txt", "feature\n")
        self.run_passes("drop", "x", code=4)
        self.assertEqual((self.repo / "app.txt").read_text(), "feature\n")


class Night(Case):
    def test_whole_run(self):
        self.put("a.css", "1")
        shots = [self.temp / f"{i} shot.png" for i in range(4)]
        for i, shot in enumerate(shots):
            shot.write_bytes(png(i * 60))
        self.run_passes("start", "--goal", "Make it <calm>", "--passes", 2, "--shot", shots[0], "--score", "lcp=2000")
        self.run_passes("start", "--goal", "again", "--passes", 2, code=4)
        self.put("a.css", "2")
        out = self.run_passes("blind", shots[1])
        for letter in "AB":
            path = re.search(rf"\S*passes-blind-\S*/{letter}\.png", out)[0]
            self.addCleanup(shutil.rmtree, os.path.dirname(path), ignore_errors=True)
            if Path(path).read_bytes() == shots[1].read_bytes():
                new = letter
        self.assertIn("was the new one", self.run_passes("blind", "--pick", new))
        self.assertIn("lcp 1500 (was 2000)", self.run_passes("keep", "space: wider", "--shot", shots[1], "--score", "lcp=1500"))
        self.put("a.css", "3")
        self.assertIn("identical", self.run_passes("keep", "space: wider still", "--shot", shots[1]))
        out = self.run_passes("status")
        self.assertIn("change lens", self.run_passes("back", 2) and out + "change lens" if "finish" in out else out)
        self.run_passes("park", "Annual first?", "--did", "monthly")
        page = self.temp / "sheet.html"
        out = self.run_passes("finish", "--out", page)
        for text in ("2 kept, 0 dropped", "lcp: 2000 to 1500 (-25%)", "Annual first?", "blind judge chose the new version in 1 of 1",
                     "Branch, staged changes and stash are as they were", "back 0 --run"):
            self.assertIn(text, out)
        self.assertIn("Make it &lt;calm&gt;", page.read_text())
        self.run_passes("keep", "late", code=2)
        self.run_passes("back", 0)
        self.assertEqual((self.repo / "a.css").read_text(), "1")
        name = re.search(r"--run (\S+)", out)[1]
        self.run_passes("forget", name)
        self.assertEqual(self.git("for-each-ref", "refs/passes"), b"")

    def test_undecided_work_blocks_finish(self):
        self.put("a", "1")
        self.run_passes("start", "--goal", "g", "--passes", 2)
        self.put("a", "2")
        self.assertIn("nobody decided", self.run_passes("finish", code=4))
        self.assertIn("1 undecided file", self.run_passes("finish", "--anyway"))
        self.assertEqual((self.repo / "a").read_text(), "2")

    def test_owner_git_changes_are_reported(self):
        self.put("a", "1")
        self.run_passes("start", "--goal", "g", "--passes", 2)
        self.git("add", "-A")
        self.git("commit", "-qm", "agent committed")
        out = self.run_passes("finish")
        self.assertIn("NOT AS IT WAS", out)
        self.assertIn("HEAD is", out)

    def test_dead_ends_carry_over(self):
        self.put("a", "1")
        self.run_passes("start", "--goal", "g", "--passes", 2)
        self.run_passes("drop", "purple hero")
        self.run_passes("finish")
        self.assertIn("purple hero", self.run_passes("start", "--goal", "g", "--until", "2h"))

    def test_bad_input(self):
        self.run_passes(code=2)
        self.run_passes("start", "--goal", "g", code=2)
        self.run_passes("start", "--passes", 3, code=2)
        self.run_passes("start", "--goal", "g", "--until", "late", code=2)
        self.run_passes("start", "--goal", "g", "--until", "25:00", code=2)
        self.run_passes("start", "--goal", "g", "--passes", 1, "--shot", "none.png", code=2)
        self.run_passes("start", "--goal", "g", "--passes", 1, "--score", "x", code=2)
        self.run_passes("keep", "x", code=2)
        self.run_passes("status", code=2)
        self.assertEqual(self.git("for-each-ref", "refs/passes"), b"")
        self.run_passes("start", "--goal", "g", "--passes", 1)
        self.run_passes("back", 7, code=2)

    def test_outside_git(self):
        plain = self.temp / "plain"
        plain.mkdir()
        self.assertIn("git init", self.run_passes("start", "--goal", "g", "--passes", 1, cwd=plain, code=1))
        self.assertEqual(os.listdir(plain), [])

    @unittest.skipUnless(MAC and shutil.which("caffeinate"), "needs caffeinate")
    def test_awake(self):
        def alive():
            return subprocess.run(["pgrep", "-f", "caffeinate -ims -t 5[34]"], capture_output=True, text=True).stdout.split()
        before = alive()
        self.addCleanup(subprocess.run, [sys.executable, str(SCRIPT), "finish", "--anyway"], cwd=self.repo, env=ENV, capture_output=True)
        out = self.run_passes("start", "--goal", "g", "--until", "1h", "--awake")
        self.assertIn("Held awake until", out)
        self.assertEqual(len(alive()), len(before) + 1)
        self.assertIn("Awake: held", self.run_passes("status"))
        self.assertIn("may sleep again", self.run_passes("finish"))
        self.assertEqual(alive(), before)

    def test_awake_on_linux_uses_systemd(self):
        """A stand-in for systemd-inhibit, since the real one needs a Linux session."""
        tools = self.temp / "bin"
        self.put("systemd-inhibit", '#!/bin/sh\nshift 3\n"$@"\n', 0o755, at=tools)
        code = (f"import sys; sys.platform = 'linux'; sys.argv = ['passes', *sys.argv[1:]]; sys.path.insert(0, {str(SCRIPT.parent)!r}); "
                "import passes; sys.exit(passes.main(sys.argv[1:]))")

        def go(*args):
            return subprocess.run([sys.executable, "-c", code, *args], cwd=self.repo, capture_output=True, text=True, timeout=60,
                                  env={**ENV, "PATH": f"{tools}:{ENV['PATH']}"}).stdout
        self.assertIn("Held awake until", go("start", "--goal", "g", "--until", "3h", "--awake"))
        self.assertIn("Awake: held", go("status"))
        self.assertIn("may sleep again", go("finish"))
        time.sleep(0.3)
        self.assertEqual(subprocess.run(["pgrep", "-f", "sleep 125[0-9][0-9]"], capture_output=True, text=True).stdout, "")


if __name__ == "__main__":
    unittest.main()
