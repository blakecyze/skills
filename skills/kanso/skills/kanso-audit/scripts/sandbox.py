"""Copies of the project in the temp folder, and a way to run a command there that leaves nothing behind."""

import ctypes
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

PREFIX = 'earn-copy-'
LINKED = {'node_modules', 'Pods'}          # linked only when the disk cannot clone
STALE_IF_MOVED = {'.build', 'DerivedData'}  # Swift build folders record absolute paths
stop = threading.Event()
_live = set()


class Fail(Exception):
    def __init__(self, message, code=1):
        super().__init__(message)
        self.code = code


def on_signals():
    def handler(*_):
        stop.set()
        for proc in list(_live):
            kill(proc)
    for name in ('SIGINT', 'SIGTERM', 'SIGHUP'):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), handler)


def kill(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)  # only the group started below
    except (ProcessLookupError, PermissionError):
        pass


def run(command, cwd, env, timeout):
    """(passed, seconds, output tail). Output goes to a file so a stray grandchild cannot hold us up."""
    with tempfile.TemporaryFile() as log:
        began = time.monotonic()
        proc = subprocess.Popen(command, shell=True, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        _live.add(proc)
        if stop.is_set():
            kill(proc)
        try:
            proc.wait(timeout)
            passed = proc.returncode == 0
        except subprocess.TimeoutExpired:
            passed = False
        kill(proc)
        proc.wait()
        _live.discard(proc)
        log.seek(max(0, log.seek(0, os.SEEK_END) - 20_000))
        text = re.sub(r'\x1b\[[0-9;?]*[A-Za-z]', '', log.read().decode('utf-8', 'replace'))
        return passed, time.monotonic() - began, text


def clone(src, dst):
    """Copy-on-write clone of a file or folder in one call. Only on macOS with APFS."""
    if sys.platform != 'darwin' or os.environ.get('EARN_PLAIN_COPY'):
        return False
    return ctypes.CDLL(None, use_errno=True).clonefile(os.fsencode(src), os.fsencode(dst), 1) == 0


def copy(src, dst):
    """Clones where the disk can. Elsewhere copies the files and links the dependency folders."""
    if clone(src, dst):
        return
    shutil.rmtree(dst, ignore_errors=True)
    dst.mkdir(parents=True)
    files = []
    for entry in os.scandir(src):
        a, b = Path(entry.path), dst / entry.name
        folder = entry.is_dir(follow_symlinks=False)
        if clone(a, b):
            continue
        if folder and entry.name in LINKED:
            link(a, b)
        elif folder and (a / 'CACHEDIR.TAG').exists() and not (a / 'pyvenv.cfg').exists():
            continue  # a build cache such as Rust's target
        elif folder:
            copy(a, b)
        elif entry.is_symlink() or entry.is_file():
            files.append(entry.path)
    for i in range(0, len(files), 500):
        flags = ['-a', '--reflink=auto'] if sys.platform.startswith('linux') else ['-a']
        subprocess.run(['cp', *flags, *files[i:i + 500], str(dst)], check=True, capture_output=True)


def link(src, dst):
    """A real folder of links, so a tool that writes a cache into node_modules writes it in the copy."""
    dst.mkdir()
    for entry in os.scandir(src):
        target = dst / entry.name
        if entry.is_symlink():
            target.symlink_to(os.readlink(entry.path))
        elif entry.name in ('.cache', '.vite', '.vitest'):
            continue
        elif entry.is_dir() and (entry.name.startswith('@') or entry.name == '.bin'):
            link(Path(entry.path), target)
        else:
            target.symlink_to(entry.path)


def retarget(copied, root):
    """Links in node_modules that lead back into the live project (workspace packages) must lead into the copy."""
    for folder in [copied / 'node_modules', *copied.glob('*/node_modules'), *copied.glob('*/*/node_modules')]:
        if folder.is_symlink() or not folder.is_dir():
            continue
        for entry in [*folder.iterdir(), *folder.glob('@*/*')]:
            if entry.is_symlink() and os.readlink(entry).startswith(f'{root}{os.sep}') and '/node_modules/' not in os.readlink(entry):
                to = os.readlink(entry)[len(str(root)):]
                entry.unlink()
                entry.symlink_to(f'{copied}{to}')


class Copies:
    def __init__(self, root):
        self.root = root
        temp = Path(tempfile.gettempdir()).resolve()
        for old in temp.glob(PREFIX + '*'):  # left by a run that was killed outright
            pid = old.name[len(PREFIX):].split('-')[0]
            if pid.isdigit() and not alive(int(pid)) and not old.is_symlink() and old.stat().st_uid == os.getuid():
                shutil.rmtree(old, ignore_errors=True)
        if temp == root or root in temp.parents:
            raise Fail(f'The temp folder {temp} is inside the project. Set TMPDIR to somewhere else.')
        self.base = Path(tempfile.mkdtemp(prefix=f'{PREFIX}{os.getpid()}-', dir=temp))
        self.dirs = []

    def add(self):
        dst = self.base / str(len(self.dirs)) / self.root.name
        dst.parent.mkdir()
        try:
            copy(self.root, dst)
        except (OSError, subprocess.CalledProcessError) as error:
            raise Fail(f'Could not copy the project: {getattr(error, "stderr", b"") or error}')
        if (dst / '.git').is_file():
            (dst / '.git').unlink()  # a worktree's .git file points at the real repository
        for name in STALE_IF_MOVED:
            shutil.rmtree(dst / name, ignore_errors=True)
        retarget(dst, self.root)
        self.dirs.append(dst)
        return dst

    def close(self):
        gone = [subprocess.Popen(['rm', '-rf', str(d.parent)], stderr=subprocess.DEVNULL) for d in self.dirs]
        for proc in gone:  # side by side, because node_modules is slow to delete
            proc.wait()
        for _ in range(3):
            shutil.rmtree(self.base, ignore_errors=True)
            if not self.base.exists():
                return
            time.sleep(0.3)  # a killed test may still have been writing


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass
    return True


_stamps = {}


def write(path, data):
    """Writes with a modified time no earlier write has had, because some caches compare whole seconds.

    The old file is unlinked first: it may be a link, and a link could lead out of the copy."""
    before = int(path.stat().st_mtime) if path.exists() else 0
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o644
    path.unlink(missing_ok=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    path.chmod(mode)
    _stamps[path] = max(int(time.time()), before + 1, _stamps.get(path, 0) + 1)
    os.utime(path, (_stamps[path], _stamps[path]))
