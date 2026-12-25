import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import support
import capture
import store
import wipe
from pngs import write_png


class SnapTests(support.TempProject):
    def setUp(self):
        super().setUp()
        subprocess.run(["git", "init", "-q", "-b", "main"], cwd=self.root, check=True)

    def png(self, name, w=100, h=80):
        return str(write_png(self.root / name, w, h, (10, 20, 30)))

    def test_snap_image_twice(self):
        a, b = self.png("a.png"), self.png("b.png")
        self.assertEqual(self.run_main("snap", "--image", a, "--note", "before")[0], 0)
        self.assertEqual(self.run_main("snap", "--image", b, "--note", "after")[0], 0)
        m = store.load_run(self.root, "main")
        self.assertEqual([v["label"] for v in m["versions"]], ["v0", "v1"])
        self.assertEqual(m["versions"][0]["method"], "image")
        self.assertEqual(m["routes"], ["/"])
        self.assertEqual(m["viewport"], [1280, 800])
        exclude = (self.root / ".git" / "info" / "exclude").read_text()
        self.assertIn("/.wipe/", exclude.splitlines())

    def test_size_mismatch_warns(self):
        self.run_main("snap", "--image", self.png("a.png", 100, 80), "--note", "a")
        code, _, err = self.run_main("snap", "--image", self.png("b.png", 100, 120), "--note", "b")
        self.assertEqual(code, 0)
        self.assertIn("warning:", err)

    def test_run_name_is_slugged(self):
        self.run_main("snap", "--image", self.png("a.png"), "--note", "a", "--run", "feat/../x")
        self.assertTrue(store.run_dir(self.root, "feat-x").is_dir())

    def test_refuses_symlinks_under_wipe(self):
        png = self.png("a.png")
        with tempfile.TemporaryDirectory() as d:
            victim = Path(d) / "victim"
            (victim / "main").mkdir(parents=True)
            thesis = victim / "main" / "thesis.txt"
            thesis.write_text("mine")
            wipe_dir = self.root / ".wipe"

            def refused():
                for argv in (["snap", "--image", png, "--note", "x"], ["clean", "--all"]):
                    code, _, err = self.run_main(*argv)
                    self.assertEqual(code, 2, argv)
                    self.assertIn("symlink", err)
                self.assertEqual([p.name for p in victim.rglob("*")], ["main", "thesis.txt"])
                self.assertEqual(thesis.read_text(), "mine")

            wipe_dir.symlink_to(victim)
            refused()
            wipe_dir.unlink()
            wipe_dir.mkdir()
            (wipe_dir / "main").symlink_to(victim / "main")
            refused()
            (wipe_dir / "main").unlink()
            (wipe_dir / "main").mkdir()
            (wipe_dir / "main" / "v0").symlink_to(victim / "main")
            refused()

    def test_non_latin_branches_keep_separate_runs(self):
        png = self.png("a.png")
        subprocess.run(["git", "symbolic-ref", "HEAD", "refs/heads/修正"], cwd=self.root, check=True)
        self.assertEqual(self.run_main("snap", "--image", png, "--note", "fix work")[0], 0)
        subprocess.run(["git", "symbolic-ref", "HEAD", "refs/heads/追加"], cwd=self.root, check=True)
        self.assertEqual(self.run_main("clean", "--all")[0], 0)
        self.assertIn("fix work", self.run_main("list")[1])
        self.assertEqual(self.run_main("snap", "--image", png, "--note", "b", "--run", "修正")[0], 0)
        self.assertEqual(len(list((self.root / ".wipe").iterdir())), 1)

    def test_full_without_playwright_warns(self):
        page = self.root / "p.html"
        page.write_text("<p>hi</p>")

        def fake_chrome(cmd):
            out = [c for c in cmd if c.startswith("--screenshot=")][0].split("=", 1)[1]
            write_png(out, 20, 10, (1, 1, 1))

        with mock.patch.object(capture, "_has_playwright", return_value=False), \
                mock.patch.object(capture, "find_chrome", return_value="/bin/chrome"), \
                mock.patch.object(capture, "_run_chrome", side_effect=fake_chrome):
            code, _, err = self.run_main("snap", "--url", page.as_uri(), "--full", "--note", "x")
        self.assertEqual(code, 0)
        self.assertIn("Playwright", err)
        m = store.load_run(self.root, "main")
        self.assertEqual(m["versions"][0]["method"], "chrome")
        self.assertEqual(m["routes"], ["/"])
        self.assertEqual(m["base_url"], page.as_uri())

    def test_theme_both_and_routes(self):
        seen = []

        def fake_capture(url, out, viewport, theme, scale=2, method="auto", full=False):
            seen.append((url, theme))
            write_png(out, 20, 10, (1, 1, 1))
            return "chrome"

        with mock.patch.object(capture, "capture", side_effect=fake_capture):
            code, _, _ = self.run_main("snap", "/a", "--url", "http://x.test/", "--theme", "both",
                                       "--note", "n")
        self.assertEqual(code, 0)
        self.assertEqual(seen, [("http://x.test/a", "light"), ("http://x.test/a", "dark")])
        m = store.load_run(self.root, "main")
        self.assertEqual(m["routes"], ["/a", "/a@dark"])

    def fake_capture(self, url, out, viewport, theme, scale=2, method="auto", full=False):
        write_png(out, 20, 10, (1, 1, 1))
        return "chrome"

    def test_measure_reuses_saved_base_url(self):
        with mock.patch.object(capture, "capture", side_effect=self.fake_capture):
            self.assertEqual(self.run_main("snap", "/pricing", "--url", "http://x.test", "--note", "a")[0], 0)
            with mock.patch.object(capture, "_has_playwright", return_value=True), \
                    mock.patch.object(capture, "measure", return_value={"requests": 1}) as m:
                code, _, _ = self.run_main("snap", "/pricing", "--measure", "--note", "b")
        self.assertEqual(code, 0)
        self.assertEqual(m.call_args[0][0], "http://x.test/pricing")
        self.assertEqual(store.load_run(self.root, "main")["versions"][1]["measure"],
                         {"requests": 1, "route": "/pricing"})

    def test_route_without_slash_gets_one(self):
        seen = []

        def fake(url, out, viewport, theme, scale=2, method="auto", full=False):
            seen.append(url)
            write_png(out, 20, 10, (1, 1, 1))
            return "chrome"

        with mock.patch.object(capture, "capture", side_effect=fake):
            code, _, _ = self.run_main("snap", "pricing", "--url", "http://localhost:59321", "--note", "a")
        self.assertEqual(code, 0)
        self.assertEqual(seen, ["http://localhost:59321/pricing"])
        self.assertEqual(store.load_run(self.root, "main")["routes"], ["/pricing"])

    def test_image_must_be_png(self):
        jpg = self.root / "s.jpg"
        jpg.write_bytes(b"\xff\xd8\xff\xe0" + b"0" * 40)
        code, _, err = self.run_main("snap", "--image", str(jpg), "--note", "a")
        self.assertEqual(code, 2)
        self.assertIn("not a PNG; convert it first", err)
        self.assertIn("sips", err)
        self.assertEqual(store.load_run(self.root, "main")["versions"], [])

    def test_bad_v0_image_does_not_traceback(self):
        self.run_main("snap", "--image", self.png("a.png"), "--note", "a")
        (self.root / ".wipe" / "main" / "v0" / "index.png").write_bytes(b"not a png at all, sorry")
        code, _, err = self.run_main("snap", "--image", self.png("b.png"), "--note", "b")
        self.assertEqual(code, 0)
        self.assertNotIn("Traceback", err)

    def test_measure_rejects_image(self):
        with mock.patch.object(capture, "_has_playwright", return_value=True):
            code, _, err = self.run_main("snap", "--image", self.png("a.png"), "--url", "http://x.test",
                                         "--measure", "--note", "a")
        self.assertEqual(code, 2)
        self.assertIn("--image", err)
        self.assertEqual(store.load_run(self.root, "main")["versions"], [])

    def test_image_run_then_url_snap_captures_the_url(self):
        self.run_main("snap", "--image", self.png("a.png"), "--note", "a")
        seen = []

        def cap(url, out, *a, **k):
            seen.append(url)
            return self.fake_capture(url, out, *a, **k)

        with mock.patch.object(capture, "capture", side_effect=cap):
            code, _, _ = self.run_main("snap", "--url", "http://x.test/app", "--note", "b")
        self.assertEqual((code, seen), (0, ["http://x.test/app"]))

    def test_truncated_png_is_rejected(self):
        short = self.root / "short.png"
        short.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x01")
        code, _, err = self.run_main("snap", "--image", str(short), "--note", "a")
        self.assertEqual(code, 2)
        self.assertIn("not a PNG", err)

    def test_measure_stores_route(self):
        with mock.patch.object(capture, "capture", side_effect=self.fake_capture), \
                mock.patch.object(capture, "_has_playwright", return_value=True), \
                mock.patch.object(capture, "measure", return_value={"requests": 1}):
            self.run_main("snap", "/a", "/b", "--url", "http://x.test", "--measure", "--note", "a")
        self.assertEqual(store.load_run(self.root, "main")["versions"][0]["measure"]["route"], "/a")

    def test_snap_reuses_manifest_routes(self):
        urls = []

        def cap(url, out, *a, **k):
            urls.append(url)
            return self.fake_capture(url, out, *a, **k)

        with mock.patch.object(capture, "capture", side_effect=cap):
            self.run_main("snap", "/", "/pricing", "--url", "http://x.test", "--theme", "both", "--note", "a")
            urls.clear()
            self.assertEqual(self.run_main("snap", "--note", "b")[0], 0)
        self.assertEqual(sorted(urls), ["http://x.test/", "http://x.test/", "http://x.test/pricing", "http://x.test/pricing"])
        m = store.load_run(self.root, "main")
        self.assertEqual(m["routes"], ["/", "/@dark", "/pricing", "/pricing@dark"])
        self.assertEqual(sorted(m["versions"][1]["images"]), sorted(m["versions"][0]["images"]))

    def test_snap_reuses_manifest_images_in_order(self):
        self.run_main("snap", "/a", "/b", "--image", self.png("a.png"), "--image", self.png("b.png"), "--note", "a")
        code, _, _ = self.run_main("snap", "--image", self.png("c.png"), "--image", self.png("d.png"), "--note", "b")
        self.assertEqual(code, 0)
        self.assertEqual(sorted(store.load_run(self.root, "main")["versions"][1]["images"]), ["/a", "/b"])

    def test_snap_reuses_manifest_viewport(self):
        seen = []

        def cap(url, out, viewport, *a, **k):
            seen.append(tuple(viewport))
            return self.fake_capture(url, out, viewport, *a, **k)

        with mock.patch.object(capture, "capture", side_effect=cap):
            self.run_main("snap", "--url", "http://x.test", "--viewport", "390x844", "--note", "a")
            self.run_main("snap", "--note", "b")
        self.assertEqual(seen, [(390, 844), (390, 844)])

    def test_production_flag_requires_measure(self):
        code, _, err = self.run_main("snap", "--url", "http://x.test", "--production", "--note", "a")
        self.assertEqual(code, 2)
        self.assertIn("--measure", err)

    def test_production_flag_is_stored(self):
        with mock.patch.object(capture, "capture", side_effect=self.fake_capture), \
                mock.patch.object(capture, "_has_playwright", return_value=True), \
                mock.patch.object(capture, "measure", return_value={"requests": 1}):
            code, _, _ = self.run_main("snap", "--url", "http://x.test", "--measure", "--production", "--note", "a")
        self.assertEqual(code, 0)
        self.assertEqual(store.load_run(self.root, "main")["versions"][0]["measure"],
                         {"requests": 1, "route": "/", "production": True})

    def test_measure_without_any_url_is_usage_error(self):
        with mock.patch.object(capture, "_has_playwright", return_value=True):
            code, _, err = self.run_main("snap", "--measure", "--note", "a")
        self.assertEqual(code, 2)
        self.assertIn("--url", err)

    def test_playwright_errors_exit_1_without_traceback(self):
        boom = capture.CaptureError("Playwright failed for http://x.test: Timeout")
        base = ["snap", "--url", "http://x.test", "--note", "n"]
        with mock.patch.object(capture, "_has_playwright", return_value=True), \
                mock.patch.object(capture, "_playwright_capture", side_effect=boom):
            code, _, err = self.run_main(*base, "--method", "playwright")
        self.assertEqual(code, 1)
        self.assertIn("error: Playwright failed", err)
        self.assertNotIn("Traceback", err)
        with mock.patch.object(capture, "_has_playwright", return_value=True), \
                mock.patch.object(capture, "capture", side_effect=self.fake_capture), \
                mock.patch.object(capture, "measure", side_effect=boom):
            code, _, err = self.run_main(*base, "--measure")
        self.assertEqual(code, 1)
        self.assertIn("error: Playwright failed", err)
        self.assertNotIn("Traceback", err)

    def test_measure_needs_playwright(self):
        with mock.patch.object(capture, "_has_playwright", return_value=False):
            code, _, err = self.run_main("snap", "--measure", "--url", "http://x.test", "--note", "n")
        self.assertEqual(code, 3)
        self.assertIn("venv", err)


class HousekeepingTests(support.TempProject):
    def setUp(self):
        super().setUp()
        self.git("init", "-q", "-b", "main")
        for n in ("one", "two"):
            (self.root / "f.txt").write_text(n)
            self.git("add", "f.txt")
            self.git("-c", "user.name=wipe", "-c", "user.email=wipe@example.invalid",
                     "commit", "-q", "-m", n)
        self.addCleanup(self.drop_worktrees)
        self._wt_tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._wt_tmp.cleanup)
        old_tempdir = tempfile.tempdir
        tempfile.tempdir = str(Path(self._wt_tmp.name).resolve())
        self.addCleanup(setattr, tempfile, "tempdir", old_tempdir)
        self.tmp = Path(tempfile.tempdir)

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True, text=True)

    def drop_worktrees(self):
        import shutil
        for wt in store.load_run(self.root, "main")["worktrees"]:
            shutil.rmtree(wt, ignore_errors=True)

    def snap(self, note):
        img = str(write_png(self.root / "x.png", 10, 10, (1, 2, 3)))
        self.assertEqual(self.run_main("snap", "--image", img, "--note", note)[0], 0)

    def test_base_creates_worktree(self):
        code, out, _ = self.run_main("base", "HEAD~1")
        self.assertEqual(code, 0)
        path = Path(out.strip())
        self.assertTrue(path.is_dir())
        self.assertTrue(path.name.startswith("wipe-main-"))
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=path, capture_output=True, text=True).stdout
        self.assertEqual(head.strip(), self.git("rev-parse", "HEAD~1").stdout.strip())
        self.assertEqual(store.load_run(self.root, "main")["worktrees"], [str(path)])

    def test_base_twice_reuses(self):
        _, first, _ = self.run_main("base", "HEAD~1")
        code, second, _ = self.run_main("base", "HEAD~1")
        self.assertEqual((code, second), (0, first))
        self.assertEqual(len(store.load_run(self.root, "main")["worktrees"]), 1)

    def test_base_unknown_ref(self):
        code, _, err = self.run_main("base", "nope")
        self.assertEqual(code, 2)
        self.assertIn("nope", err)

    def test_base_existing_unrecorded_path_is_usage_error(self):
        path = Path(tempfile.gettempdir()) / f"wipe-main-head-1-{wipe.root_hash(self.root)}"
        path.mkdir()
        self.addCleanup(path.rmdir)
        code, _, err = self.run_main("base", "HEAD~1")
        self.assertEqual(code, 2)
        self.assertIn("exists", err)

    def test_base_outside_git(self):
        import os
        with tempfile.TemporaryDirectory() as d:
            os.chdir(Path(d).resolve())
            code, _, err = self.run_main("base", "HEAD")
        self.assertEqual(code, 2)
        self.assertIn("git", err)
        self.assertNotIn("Traceback", err)

    def write_manifest(self, **fields):
        d = self.root / ".wipe" / "main"
        d.mkdir(parents=True, exist_ok=True)
        m = {"run": "main", "base_url": None, "viewport": None, "theme": None,
             "routes": [], "worktrees": [], "versions": []}
        m.update(fields)
        (d / "manifest.json").write_text(json.dumps(m))

    def test_tampered_run_field_cannot_escape(self):
        victim = self.root.parent / (self.root.name + "-victim")
        victim.mkdir()
        self.addCleanup(__import__("shutil").rmtree, victim, True)
        (victim / "keep.txt").write_text("x")
        self.write_manifest(run="../../" + victim.name)
        self.assertEqual(store.load_run(self.root, "main")["run"], "main")
        self.assertEqual(self.run_main("clean", "--all")[0], 0)
        self.assertTrue((victim / "keep.txt").is_file())
        self.assertFalse((self.root / ".wipe" / "main").exists())

    def test_clean_all_refuses_folder_outside_wipe(self):
        victim = self.root / "victim"
        victim.mkdir()
        with mock.patch.object(store, "run_dir", return_value=victim):
            code, _, err = self.run_main("clean", "--all")
        self.assertEqual(code, 2)
        self.assertTrue(victim.is_dir())

    def test_clean_leaves_foreign_worktree_paths(self):
        import shutil
        foreign = Path(tempfile.mkdtemp(prefix="foreign-", dir=self.tmp))
        outside = Path(tempfile.mkdtemp(prefix="wipe-x-", dir=self.root))
        self.addCleanup(shutil.rmtree, outside, True)
        self.git("worktree", "add", "--detach", str(foreign / "w"), "HEAD")
        nested = self.tmp / "sub"
        nested.mkdir()
        deep = nested / "wipe-deep"
        deep.mkdir()
        self.write_manifest(worktrees=[str(foreign / "w"), str(outside), str(deep)])
        code, _, err = self.run_main("clean")
        self.assertEqual(code, 0)
        self.assertTrue((foreign / "w").is_dir())
        self.assertTrue(outside.is_dir())
        self.assertTrue(deep.is_dir())
        self.assertIn("warning:", err)

    def test_clean_keeps_record_of_worktrees_it_left(self):
        outside = Path(tempfile.mkdtemp(prefix="wipe-x-", dir=self.root))
        self.write_manifest(worktrees=[str(outside)])
        self.assertEqual(self.run_main("clean", "--all")[0], 0)
        self.assertEqual(store.load_run(self.root, "main")["worktrees"], [str(outside)])

    def test_clean_all_reports_a_failed_delete(self):
        self.snap("a")
        with mock.patch.object(wipe.shutil, "rmtree", side_effect=PermissionError("denied")):
            code, out, err = self.run_main("clean", "--all")
        self.assertEqual(code, 1)
        self.assertNotIn("removed", out)
        self.assertIn("denied", err)

    def test_base_updates_stale_worktree(self):
        self.git("branch", "moving", "HEAD~1")
        _, out, _ = self.run_main("base", "moving")
        path = Path(out.strip())
        self.git("branch", "-f", "moving", "HEAD")
        code, out2, err2 = self.run_main("base", "moving")
        self.assertEqual(code, 0)
        self.assertEqual(out2.strip(), str(path))
        self.assertIn("updated", err2)
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=path, capture_output=True, text=True).stdout
        self.assertEqual(head.strip(), self.git("rev-parse", "HEAD").stdout.strip())

    def test_base_fresh_worktree_not_reported_updated(self):
        _, out, _ = self.run_main("base", "HEAD~1")
        _, out2, err2 = self.run_main("base", "HEAD~1")
        self.assertNotIn("updated", out2 + err2)

    def test_base_paths_differ_per_project(self):
        import os
        _, first, _ = self.run_main("base", "HEAD")
        with tempfile.TemporaryDirectory() as d:
            other = Path(d).resolve()
            subprocess.run(["git", "init", "-q", "-b", "main"], cwd=other, check=True)
            subprocess.run(["git", "-c", "user.name=w", "-c", "user.email=w@example.invalid",
                            "commit", "-q", "--allow-empty", "-m", "x"], cwd=other, check=True)
            os.chdir(other)
            code, second, err = self.run_main("base", "HEAD")
            self.assertEqual(code, 0, err)
            shutil_path = Path(second.strip())
            self.assertNotEqual(first.strip(), second.strip())
            self.assertTrue(shutil_path.name.startswith("wipe-main-"))
            subprocess.run(["git", "worktree", "remove", "--force", str(shutil_path)], cwd=other)

    def test_clean_removes(self):
        _, out, _ = self.run_main("base", "HEAD~1")
        path = Path(out.strip())
        self.assertEqual(self.run_main("clean")[0], 0)
        self.assertFalse(path.exists())
        self.assertNotIn(path.name, self.git("worktree", "list").stdout)
        self.assertEqual(store.load_run(self.root, "main")["worktrees"], [])

    def test_clean_tolerates_hand_deleted_worktree(self):
        import shutil
        _, out, _ = self.run_main("base", "HEAD~1")
        shutil.rmtree(out.strip())
        self.assertEqual(self.run_main("clean")[0], 0)
        self.assertEqual(store.load_run(self.root, "main")["worktrees"], [])
        self.assertNotIn("wipe-main", self.git("worktree", "list").stdout)

    def test_clean_all_deletes_run_only(self):
        self.snap("a")
        self.run_main("base", "HEAD~1")
        (self.root / ".wipe" / "other").mkdir()
        self.assertEqual(self.run_main("clean", "--all")[0], 0)
        self.assertFalse((self.root / ".wipe" / "main").exists())
        self.assertTrue((self.root / ".wipe" / "other").is_dir())
        self.assertTrue((self.root / "f.txt").is_file())

    def test_clean_with_nothing_is_ok(self):
        self.assertEqual(self.run_main("clean")[0], 0)

    def test_list_runs(self):
        self.snap("before")
        self.snap("after")
        code, out, _ = self.run_main("list")
        self.assertEqual(code, 0)
        self.assertIn("main", out)
        self.assertIn("2 versions", out)
        self.assertIn("v0", out)
        self.assertIn("after", out)

    def test_list_singular_and_empty(self):
        code, out, _ = self.run_main("list")
        self.assertEqual((code, out.strip()), (0, "no runs yet"))
        self.snap("only")
        self.assertIn("1 version\n", self.run_main("list")[1])


if __name__ == "__main__":
    unittest.main()
