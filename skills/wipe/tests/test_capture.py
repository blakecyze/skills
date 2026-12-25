import tempfile
import unittest
from unittest import mock
from pathlib import Path

import support  # noqa: F401
import capture
from pngs import write_png


class FindChromeTests(unittest.TestCase):
    def test_find_chrome_on_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "chromium"
            exe.write_text("#!/bin/sh\n")
            exe.chmod(0o755)
            self.assertEqual(capture.find_chrome({"PATH": tmp}, "linux"), str(exe))
        with tempfile.TemporaryDirectory() as empty:
            self.assertIsNone(capture.find_chrome({"PATH": empty}, "linux"))


class ChromeCommandTests(unittest.TestCase):
    def cmd(self, theme="light"):
        base = Path("/tmp/my project")
        url = (base / "page.html").as_uri()
        return capture.chrome_command("/bin/chrome", url, base / "out.png", (1280, 800), 2, theme,
                                      base / "profile"), url

    def test_paths_with_spaces(self):
        cmd, url = self.cmd()
        self.assertIn("my%20project", url)
        self.assertIn("--screenshot=/tmp/my project/out.png", cmd)
        self.assertIn(url, cmd)
        self.assertIn("--window-size=1280,800", cmd)
        self.assertIn("--force-device-scale-factor=2", cmd)

    def test_dark_flag(self):
        dark, _ = self.cmd("dark")
        light, _ = self.cmd("light")
        self.assertIn(capture.DARK_FLAG, dark)
        self.assertNotIn(capture.DARK_FLAG, light)


class ChromeExitTests(unittest.TestCase):
    """A stand-in Chrome that exits 2 after doing what each test asks."""

    def capture(self, body):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            write_png(tmp / "good.png", 4, 4, (1, 2, 3))
            chrome = tmp / "chrome"
            chrome.write_text('#!/bin/sh\nfor a in "$@"; do case "$a" in --screenshot=*) out="${a#*=}";; esac; done\n'
                              f'cd "{tmp}"\necho run >> runs\n{body}\necho "Teardown watchdog expired" >&2\nexit 2\n')
            chrome.chmod(0o755)
            out = tmp / "out.png"
            out.write_bytes((tmp / "good.png").read_bytes())  # left over: must not pass for a new one
            try:
                with mock.patch.object(capture, "find_chrome", return_value=str(chrome)):
                    capture.capture("http://x.test", out, (4, 4), "light", method="chrome")
                self.assertEqual(out.read_bytes(), (tmp / "good.png").read_bytes())
            finally:
                self.runs = len((tmp / "runs").read_text().split())

    def test_whole_png_is_kept_whatever_the_exit_code(self):
        self.capture('cp good.png "$out"')
        self.assertEqual(self.runs, 1)

    def test_partial_png_is_tried_once_more(self):
        self.capture('if [ -f tried ]; then cp good.png "$out"; else touch tried; head -c 40 good.png > "$out"; fi')
        self.assertEqual(self.runs, 2)

    def test_no_png_fails_after_two_tries(self):
        with self.assertRaises(capture.CaptureError) as c:
            self.capture(":")
        self.assertIn("Teardown", str(c.exception))
        self.assertEqual(self.runs, 2)


class PlaywrightErrorTests(unittest.TestCase):
    def fake_playwright(self, raiser):
        import sys
        import types
        pkg = types.ModuleType("playwright")
        api = types.ModuleType("playwright.sync_api")

        class Error(Exception):
            pass

        api.Error = Error
        api.sync_playwright = lambda: raiser(Error)
        pkg.sync_api = api
        return mock.patch.dict(sys.modules, {"playwright": pkg, "playwright.sync_api": api})

    def test_errors_become_capture_error(self):
        def raiser(Error):
            raise Error("Timeout 30000ms exceeded\nlong log")
        with self.fake_playwright(raiser):
            with self.assertRaises(capture.CaptureError) as c:
                capture._playwright_capture("http://x.test", Path("/tmp/x.png"), (1, 1), "light", 2, False)
            self.assertIn("Timeout", str(c.exception))
            self.assertNotIn("long log", str(c.exception))
            with self.assertRaises(capture.CaptureError):
                capture.measure("http://x.test", (1, 1))


if __name__ == "__main__":
    unittest.main()
