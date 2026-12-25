"""Runs a test command without leaving anything behind, and reads failing test names out of common runners' output."""

import os
import re
import signal
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass


class Fail(Exception):
    def __init__(self, message, code=1):
        super().__init__(message)
        self.code = code


@dataclass
class Result:
    code: int
    out: str
    secs: float
    hung: bool = False
    stopped: bool = False

    @property
    def ok(self):
        return self.code == 0 and not self.hung


stop = threading.Event()
_live, _lock = set(), threading.Lock()


def on_signals():
    """Ctrl-C, a closed terminal or a tool timeout: stop the tests, then let the caller tidy up and report."""
    def handler(*_):
        stop.set()
        kill_all()
    for name in ('SIGINT', 'SIGTERM', 'SIGHUP'):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), handler)


def kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)  # the group we created with start_new_session
    except (ProcessLookupError, PermissionError):
        pass


def kill_all():
    for proc in list(_live):
        kill_group(proc)


def run(command, cwd, env=None, timeout=None):
    """Output goes to a file, so a stray grandchild holding the pipe cannot block us."""
    if stop.is_set():
        return Result(-1, '', 0, stopped=True)
    with tempfile.TemporaryFile() as log:
        began = time.monotonic()
        proc = subprocess.Popen(command, shell=True, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        _live.add(proc)
        hung = False
        try:
            proc.wait(timeout)
        except subprocess.TimeoutExpired:
            hung = True
        finally:
            kill_group(proc)
            proc.wait()
            _live.discard(proc)
        secs = time.monotonic() - began
        size = log.seek(0, os.SEEK_END)
        log.seek(max(0, size - 400_000))
        text = log.read().decode('utf-8', 'replace')
    return Result(proc.returncode, strip(text), secs, hung, stop.is_set())


def strip(text):
    return re.sub(r'\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07', '', text).replace('\r\n', '\n')


FAILED = [re.compile(p, re.M) for p in (
    r'^(?:FAILED|ERROR) ((?!\()\S+::.+?)(?: - .*)?$',                       # pytest
    r'^(?:FAIL|ERROR): (\w+ \([\w.<>]+\))',                                  # unittest
    r'^ *FAIL {1,2}((?:\|[^|]+\| )?\S+\.[cm]?[jt]sx? > .+?)$',               # vitest
    r'^ {2}● (.+ › .+|(?!Console|Test suite failed)\S.*)$',                  # jest
    r'^\s*not ok \d+ - (.+?)(?: # .*)?$',                                    # TAP, node --test
    r'^\s*✖ (?!failing tests)(.+?) \([\d.]+m?s\)$',                          # node --test, spec reporter
    r'^\s+\d+\) (?:\[[^\]]+\] › )?(.+? › .+?)(?: ─+)?$',                     # playwright
    r'^\s*--- FAIL: (\S+)',                                                  # go
    r'^test (\S+) (?:- should panic )?\.\.\. FAILED$',                       # cargo
    r'^\d+:\d+ .*?-\d+: (?!Some tests failed)(.+?) \[E\]$',                  # dart, flutter
    r"^.*Test Case '-?\[?(.+?)\]?' failed",                                  # XCTest
    r'^. Test "?([^"\n]+?)"? (?:failed after|recorded an issue)',            # swift testing
    r'^(\S+ > .+?) FAILED$',                                                 # gradle
    r'^\[ERROR\]\s+([\w.$]+[.:]\w+)(?=[: ].*)(?!.*Failures:)',               # maven
    r'^rspec (\S+) #',                                                       # rspec
    r'^\d+\) ([\w\\]+::\w+)',                                                # phpunit
    r'^ {2}\d+\) (?!.* › )(\S.+?):?$',                                       # mocha
)]


def failures(out):
    """Names of the failing tests, in order, without repeats. Empty when the runner is unknown."""
    names = []
    for pattern in FAILED:
        for m in pattern.finditer(out):
            name = m[1].strip()
            if name not in names:
                names.append(name)
        if names:
            break
    # a suite that fails only because a test inside it failed is not a second failure
    return [n for n in names if not any(o != n and o.startswith((n + ' > ', n + ' › ', n + '/')) for o in names)]


TROUBLE = re.compile(r'\w*(Error|Exception)\b|\berror:|Cannot find|No module|not found|No such file|panicked|refused|EADDRINUSE')


def excerpt(out, first=5, last=5):
    """The lines that say what went wrong, then how the output ends."""
    lines = [l.rstrip() for l in out.splitlines() if l.strip()]
    hits = [i for i, l in enumerate(lines) if TROUBLE.search(l)][:first]
    show = sorted({*hits, *range(max(0, len(lines) - last), len(lines))})
    return '\n'.join('  | ' + lines[i][:180] for i in show)
