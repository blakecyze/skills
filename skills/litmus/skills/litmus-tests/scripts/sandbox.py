"""Keeps the user's files safe: a throwaway copy by default, or a journalled edit of the live tree with --in-place."""

import ctypes
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from runner import Fail

PREFIX = 'litmus-copy-'
HEAVY = {'node_modules', '.venv', 'venv', 'Pods'}
STALE_IF_MOVED = {'.build', 'DerivedData'}  # Swift build folders record absolute paths


def git(root, *args):
    r = subprocess.run(['git', '-C', str(root), *args], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def temp_root():
    return Path(tempfile.gettempdir()).resolve()


def sweep():
    """Removes copies left by a run that was killed outright."""
    for old in temp_root().glob(PREFIX + '*'):
        pid = old.name[len(PREFIX):].split('-')[0]
        if pid.isdigit() and not alive(int(pid)) and old.is_dir() and not old.is_symlink() and old.stat().st_uid == os.getuid():
            discard(old)


def discard(folder):
    """Deletes a folder. A big dependency tree takes seconds, so past the first two `rm` finishes on its own."""
    proc = subprocess.Popen(['rm', '-rf', str(folder)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        proc.wait(2)
    except subprocess.TimeoutExpired:
        proc.returncode = 0  # nothing to collect: do not warn about it at exit


# ---- copying

def clonefile(src, dst):
    """Copy-on-write clone of a whole folder in one call. Only on macOS with APFS."""
    if sys.platform != 'darwin' or os.environ.get('LITMUS_PLAIN_COPY'):
        return False
    libc = ctypes.CDLL(None, use_errno=True)
    return libc.clonefile(os.fsencode(src), os.fsencode(dst), 1) == 0


def copy_tree(src, dst, notes, whole=None):
    """Clones when the disk can. Otherwise copies the project and links the heavy dependency folders."""
    whole = whole or (src, dst)
    if clonefile(src, dst):
        return relink(*whole, dst)
    if os.path.lexists(dst):
        shutil.rmtree(dst, ignore_errors=True)
    dst.mkdir(parents=True)
    plain = []
    for entry in os.scandir(src):
        a, b = Path(entry.path), dst / entry.name
        if clonefile(a, b):
            if entry.name == 'node_modules':
                relink(*whole, dst)
            continue
        if entry.name in HEAVY and entry.is_dir(follow_symlinks=False):
            link_folder(a, b, *whole)
            notes.add(f'{entry.name} linked, not copied')
        elif entry.is_dir(follow_symlinks=False) and (a / 'CACHEDIR.TAG').exists():
            notes.add(f'{entry.name} left out, so the first build starts cold')
        elif entry.is_dir(follow_symlinks=False) and entry.name != '.git':
            copy_tree(a, b, notes, whole)
        elif entry.is_symlink() or entry.is_file() or entry.is_dir():
            plain.append(entry.path)
    for i in range(0, len(plain), 500):
        flags = ['-a', '--reflink=auto'] if sys.platform.startswith('linux') else ['-a']
        subprocess.run(['cp', *flags, *plain[i:i + 500], str(dst)], check=True, capture_output=True)


def moved(link, old, new):
    """Where a link should point once the project at `old` lives at `new`. Relative links need no change."""
    to = os.readlink(link)
    return str(new) + to[len(str(old)):] if to.startswith(str(old) + os.sep) else to


def link_folder(src, dst, old, new):
    """A real folder of links. A link to a workspace package leads to the copy, never to the live tree.
    Tool caches are left behind."""
    if (src / 'pyvenv.cfg').exists():
        dst.symlink_to(src)
        return
    dst.mkdir()
    for entry in os.scandir(src):
        target = dst / entry.name
        if entry.is_symlink():
            target.symlink_to(moved(entry.path, old, new))
        elif entry.name in ('.cache', '.vite', '.vitest'):
            continue
        elif entry.is_dir() and (entry.name.startswith('@') or entry.name == '.bin'):
            link_folder(Path(entry.path), target, old, new)
        else:
            target.symlink_to(entry.path)


def relink(old, new, at):
    """After a clone, absolute links in node_modules that lead into the old tree are pointed at the new one."""
    for folder in [at / 'node_modules', *at.glob('*/node_modules'), *at.glob('*/*/node_modules')]:
        if folder.is_symlink() or not folder.is_dir():
            continue
        for entry in [*folder.iterdir(), *folder.glob('@*/*')]:
            if entry.is_symlink() and moved(entry, old, new) != os.readlink(entry):
                to = moved(entry, old, new)
                entry.unlink()
                entry.symlink_to(to)


class Copies:
    """One folder in temp holding a copy of the project per worker."""

    def __init__(self, root):
        self.root, self.notes = root, set()
        self.base = Path(tempfile.mkdtemp(prefix=f'{PREFIX}{os.getpid()}-', dir=temp_root()))
        self.dirs = []

    def add(self):
        dst = self.base / str(len(self.dirs)) / (self.root.name or 'project')
        dst.parent.mkdir()
        try:
            copy_tree(self.dirs[0] if self.dirs else self.root, dst, self.notes)
        except (OSError, subprocess.CalledProcessError) as error:
            raise Fail(f'Could not copy the project to {dst.parent}: {getattr(error, "stderr", b"") or error}')
        if (dst / '.git').is_file():
            (dst / '.git').unlink()  # a worktree's .git file points at the real repository
            self.notes.add('git is not available inside the copy (this is a worktree or submodule)')
        for name in STALE_IF_MOVED:
            shutil.rmtree(dst / name, ignore_errors=True)
        self.dirs.append(dst)
        return dst

    def close(self):
        discard(self.base)


_stamp = {}


def write(path, data):
    """Writes in place, with a modified time no earlier write has had: Python and Ruby caches compare whole seconds."""
    before = int(os.stat(path).st_mtime)
    with open(path, 'r+b') as f:
        f.truncate()
        f.write(data)
    _stamp[path] = max(int(time.time()), before + 1, _stamp.get(path, 0) + 1)
    os.utime(path, (_stamp[path], _stamp[path]))


# ---- in place

class Journal:
    """The original is on disk before the live file is touched, so a killed run can be undone by the next one."""

    def __init__(self, root):
        where = git(root, 'rev-parse', '--git-path', 'litmus-backup')
        key = hashlib.sha256(str(root).encode()).hexdigest()[:12]
        self.dir = (Path(root) / where.strip()).resolve() if where else temp_root() / f'litmus-backup-{key}'
        self.meta = self.dir / 'journal.json'

    def recover(self):
        """Returns the path it restored, or None. Raises when the file has been edited since."""
        if not self.meta.exists():
            return None
        info = json.loads(self.meta.read_text())
        if info['pid'] != os.getpid() and alive(info['pid']):
            raise Fail(f'Another --in-place run (pid {info["pid"]}) is working on this project.')
        path, original, planted = Path(info['path']), (self.dir / 'original').read_bytes(), (self.dir / 'planted').read_bytes()
        now = path.read_bytes() if path.exists() else b''
        if now == original:
            restored = None
        elif planted.startswith(now):  # the planted bug, whole or cut off mid-write
            if not path.exists():
                path.touch()
            write(path, original)
            restored = path
        else:
            raise Fail(f'{path} was edited while a planted bug was in it, so it was left alone.\n'
                       f'The original is in {self.dir / "original"}. Compare the two, then delete {self.dir}.')
        self.clear()
        return restored

    def plant(self, path, original, planted):
        self.dir.mkdir(parents=True, exist_ok=True)
        for name, data in (('original', original), ('planted', planted)):
            with open(self.dir / name, 'wb') as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
        part = self.dir / 'journal.part'
        part.write_text(json.dumps({'path': str(path), 'pid': os.getpid()}))
        os.replace(part, self.meta)
        if path.read_bytes() != original:
            self.clear()
            raise Fail(f'{path} changed while the tests were running. Nothing was planted in it; run again.')
        write(path, planted)

    def clear(self):
        shutil.rmtree(self.dir, ignore_errors=True)
