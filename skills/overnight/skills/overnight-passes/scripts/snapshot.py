"""Saves and restores a whole git working tree without touching the branch, the index or the stash.

Files are stored byte for byte, with no line-ending or LFS filters, as commits that only a private ref points to.
"""

import json
import os
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unicodedata

LINK, GITLINK = "120000", "160000"
# Hooks, the file monitor and shared indexes belong to the user's own git use, so keep them out of ours.
QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.splitIndex=false"]


class Fail(Exception):
    def __init__(self, message, code=1):
        super().__init__(message)
        self.code = code


class Moved(Exception):
    """A file changed while it was being read."""


class State:
    """What is on disk: path -> (mode, object id), plus the things a git tree cannot hold."""

    def __init__(self, files, perms=None, empty=(), nested=(), others=()):
        self.files, self.perms = files, perms or {}
        self.empty, self.nested, self.others = set(empty), sorted(nested), set(others)

    def extras(self):
        return {"perms": self.perms, "empty": sorted(self.empty)}


def key(path):
    """macOS treats composed and decomposed accents as one name, so compare them as one."""
    return unicodedata.normalize("NFC", path) if sys.platform == "darwin" else path


def parents(path):
    while "/" in path:
        path = path.rsplit("/", 1)[0]
        yield path


def names(raw):
    return [os.fsdecode(p) for p in raw.split(b"\0") if p]


class Repo:
    def __init__(self, cwd="."):
        self.root = None
        env = {k: v for k, v in os.environ.items() if k != "GIT_INDEX_FILE"}
        self.env = {**env, "GIT_OPTIONAL_LOCKS": "0"}
        if not shutil.which("git"):
            raise Fail("git is not installed.", 3)
        self.cwd = os.path.realpath(cwd)
        top = self.git("rev-parse", "--show-toplevel", check=False)
        if not top.strip():
            raise Fail(f"{self.cwd} is not inside a git working tree, and passes are saved in git.\n"
                       "If the owner is happy for this folder to become a repository, run `git init` in it, then start again.\n"
                       "No commit is needed. Ask first: it is their folder.")
        self.root = os.path.realpath(os.fsdecode(top.rstrip(b"\n")))
        self.dir = os.fsdecode(self.git("rev-parse", "--absolute-git-dir").rstrip(b"\n"))

    def git(self, *args, data=None, check=True, env=None, cwd=None):
        done = subprocess.run(["git", *QUIET, *args], cwd=cwd or self.root or self.cwd, input=data if data is not None else b"",
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={**self.env, **(env or {})})
        if done.returncode and check:
            raise Fail(f"git {args[0]} failed: {done.stderr.decode(errors='replace').strip()[-400:]}")
        return b"" if done.returncode else done.stdout

    def text(self, *args, **kw):
        return self.git(*args, **kw).decode(errors="replace").strip()

    def at(self, path):
        return os.path.join(self.root, path)

    # Reading the working tree

    def capture(self, cache, extra=()):
        """Stores every tracked and untracked file that is not ignored. `extra` adds ignored paths by name."""
        for attempt in range(4):
            try:
                return self._capture(cache, extra)
            except Moved as moved:
                problem = moved
                time.sleep(0.3 * (attempt + 1))
        raise Fail(f"{problem} kept changing while it was being saved. Stop whatever is writing it, or ignore it, and try again.")

    def _capture(self, cache, extra):
        tracked = {}
        for entry in names(self.git("ls-files", "-z", "--cached", "--stage")):
            meta, path = entry.split("\t", 1)
            tracked[path] = meta.split()[:2]
        others = names(self.git("ls-files", "-z", "--others", "--exclude-standard"))
        nested = [p for p in others if p.endswith("/")]
        others = [p for p in others if not p.endswith("/")]
        real = self._real_dirs()

        files, perms, todo, seen = {}, {}, [], set()
        began = time.time_ns()
        for path in [*tracked, *others, *extra]:
            if key(path) in seen:
                continue
            seen.add(key(path))
            path = real(path)
            if path is None:
                continue
            info = os.lstat(self.at(path))
            mode, oid = tracked.get(path, ("", ""))
            if stat.S_ISDIR(info.st_mode):
                if mode == GITLINK:
                    inside = os.path.exists(self.at(path + "/.git"))
                    files[path] = (GITLINK, inside and self.text("rev-parse", "HEAD", cwd=self.at(path), check=False) or oid)
                continue
            if stat.S_ISLNK(info.st_mode):
                mode = LINK
            elif stat.S_ISREG(info.st_mode):
                mode = "100755" if info.st_mode & 0o100 else "100644"
                bits = stat.S_IMODE(info.st_mode)
                if bits != int(mode[3:], 8):
                    perms[path] = bits
            else:
                continue
            mark = [info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_ino]
            known = cache.get(path)
            if known and known[0] == mark:
                files[path] = (mode, known[1])
            else:
                files[path] = (mode, None)
                todo.append((path, mode == LINK, mark))
        for (path, _, mark), oid in zip(todo, self._store(todo)):
            files[path] = (files[path][0], oid)
            # A file touched in the last two seconds could change again within the clock's resolution: read it next time.
            if max(mark[1], mark[2]) < began - 2_000_000_000:
                cache[path] = [mark, oid]
            else:
                cache.pop(path, None)
        return State(files, perms, self._empty_dirs(files), nested, others)

    def _real_dirs(self):
        """Finds a path as spelled on disk. None when it is missing or sits behind a symlink."""
        listed = {"": self.root}
        folds = self.text("config", "--type=bool", "core.ignorecase", check=False) == "true"
        content = {}

        def folder(path):
            if path not in listed:
                spelled = real(path)
                full = spelled is not None and self.at(spelled)
                listed[path] = full if full and os.path.isdir(full) and not os.path.islink(full) else None
            return listed[path]

        def real(path):
            head, _, tail = path.rpartition("/")
            place = folder(head)
            if place is None or not os.path.lexists(os.path.join(place, tail)):
                return None
            if folds:
                if place not in content:
                    content[place] = {}
                    for name in os.listdir(place):
                        content[place][key(name).casefold()] = name
                        content[place][key(name)] = name
                found = content[place].get(key(tail)) or content[place].get(key(tail).casefold(), tail)
                tail = tail if key(found) == key(tail) else found
            head = os.path.relpath(place, self.root) if place != self.root else ""
            return f"{head}/{tail}" if head else tail

        return real

    def _empty_dirs(self, files):
        kept = {p for f in files for p in parents(f)} | {""}
        gitlinks = {p for p, (mode, _) in files.items() if mode == GITLINK}

        def leaves(path):
            """Empty folders at or under path, or None when a file or a repository lives there."""
            inner = []
            for entry in os.scandir(self.at(path)):
                below = leaves(f"{path}/{entry.name}") if entry.is_dir(follow_symlinks=False) else None
                if below is None:
                    return None
                inner += below
            return inner or [path]

        found = []
        for path in kept:
            for entry in os.scandir(self.at(path)):
                name = f"{path}/{entry.name}" if path else entry.name
                if entry.name != ".git" and name not in kept and name not in gitlinks and entry.is_dir(follow_symlinks=False):
                    try:
                        found += leaves(name) or []
                    except PermissionError:
                        pass
        ignored = found and names(self.git("check-ignore", "-z", "--stdin", check=False, data=b"\0".join(map(os.fsencode, found))))
        return set(found) - set(ignored)

    def _store(self, todo):
        """Writes file contents as git blobs in one stream and returns their ids."""
        if not todo:
            return []
        handle, marks = tempfile.mkstemp(prefix="passes-marks-")
        os.close(handle)
        job = subprocess.Popen(["git", *QUIET, "fast-import", "--quiet", "--done", "--depth=0", f"--export-marks={marks}"],
                               cwd=self.root, env=self.env, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        try:
            for n, (path, link, mark) in enumerate(todo, 1):
                try:
                    if link:
                        body = os.fsencode(os.readlink(self.at(path)))
                        job.stdin.write(b"blob\nmark :%d\ndata %d\n%s\n" % (n, len(body), body))
                        continue
                    with open(self.at(path), "rb") as source:
                        job.stdin.write(b"blob\nmark :%d\ndata %d\n" % (n, mark[0]))
                        left = mark[0]
                        while left:
                            chunk = source.read(min(left, 1 << 20))
                            if not chunk:
                                raise Moved(path)
                            job.stdin.write(chunk)
                            left -= len(chunk)
                        now = os.fstat(source.fileno())
                        if [now.st_size, now.st_mtime_ns] != mark[:2]:
                            raise Moved(path)
                        job.stdin.write(b"\n")
                except PermissionError:
                    raise Fail(f"Cannot read {path}, so it cannot be saved. Fix its permissions or ignore it.")
                except FileNotFoundError:
                    raise Moved(path)
            job.stdin.write(b"done\n")
            job.stdin.close()
            problem = job.stderr.read().decode(errors="replace").strip()
            if job.wait():
                raise Fail(self._no_write(problem))
            with open(marks) as lines:
                ids = dict(line[1:].split() for line in lines)
            return [ids[str(n)] for n in range(1, len(todo) + 1)]
        except BrokenPipeError:
            raise Fail(self._no_write(job.stderr.read().decode(errors="replace").strip()))
        finally:
            if job.poll() is None:
                job.kill()
                job.wait()
            for pipe in (job.stdin, job.stderr):
                try:
                    pipe.close()
                except OSError:
                    pass
            os.unlink(marks)

    def _no_write(self, problem):
        return f"Could not write to {self.dir}. Nothing in the working tree was changed.\n{problem[-400:]}"

    # Commits and refs

    def tree(self, state):
        with tempfile.TemporaryDirectory(prefix="passes-index-") as temp:
            env = {"GIT_INDEX_FILE": os.path.join(temp, "index")}
            lines = b"".join(b"%s %s\t%s\0" % (m.encode(), o.encode(), os.fsencode(p)) for p, (m, o) in state.files.items())
            self.git("update-index", "-z", "--index-info", data=lines, env=env)
            return self.text("write-tree", env=env)

    def commit(self, tree, parent, message, ref):
        who = {f"GIT_{role}_{part}": value for role in ("AUTHOR", "COMMITTER")
               for part, value in (("NAME", "passes"), ("EMAIL", "passes@localhost"))}
        oid = self.text("commit-tree", tree, *(["-p", parent] if parent else []), data=message.encode(errors="replace"), env=who)
        self.git("update-ref", ref, oid)
        return oid

    def load(self, commit, extras):
        files = {}
        for entry in names(self.git("ls-tree", "-r", "-z", "--full-tree", commit)):
            meta, path = entry.split("\t", 1)
            mode, _, oid = meta.split()
            files[path] = (mode, oid)
        return State(files, extras["perms"], extras["empty"])

    # Restoring

    def ignored_under(self, target, paths):
        """Which of these paths the target's own .gitignore files ignore."""
        with tempfile.TemporaryDirectory(prefix="passes-ignore-") as temp:
            rules = [(p, o) for p, (m, o) in target.files.items() if os.path.basename(p) == ".gitignore" and m not in (LINK, GITLINK)]
            for path, oid in rules:
                os.makedirs(os.path.dirname(os.path.join(temp, path)), exist_ok=True)
                with open(os.path.join(temp, path), "wb") as out:
                    out.write(self.git("cat-file", "blob", oid))
            out = self.git(f"--git-dir={self.dir}", f"--work-tree={temp}", "check-ignore", "-z", "--stdin", check=False, cwd=temp,
                           data=b"\0".join(os.fsencode(p) for p in paths))
        return set(names(out))

    def restore(self, target, now, yours=(), only=None):
        """Makes the tree match `target`. `now` must be a saved capture that included target's paths.

        Never removes a file that is not in `now`, is ignored under the target's rules, or is in `yours`.
        Returns what was written, removed, and left in place.
        """
        def wanted(path):
            return only is None or any(path == o or path.startswith(o + "/") or o == "" for o in only)

        yours = {key(p) for p in yours}
        have, want = {key(p) for p in now.files}, {key(p) for p in target.files}
        surplus = [p for p, (m, _) in now.files.items() if wanted(p) and key(p) not in want]
        links = [p for p in surplus if now.files[p][0] == GITLINK]
        bare = [p for p in now.empty - target.empty if wanted(p)]
        ignored = self.ignored_under(target, surplus + bare)
        remove = [p for p in surplus if key(p) not in yours and p not in ignored and p not in links]
        going = {key(p) for p in remove}
        write = [(p, m, o) for p, (m, o) in target.files.items() if wanted(p) and m != GITLINK and now.files.get(p) != (m, o)]

        real = self._real_dirs()
        for path, _, _ in write:
            for above in parents(path):
                full = self.at(above)
                if os.path.lexists(full) and (os.path.islink(full) or not os.path.isdir(full)) and key(above) not in going:
                    raise Fail(f"{path} cannot go back because {above} is now a file that must not be deleted. Move it, then try again.")
            spelled = real(path)
            if spelled is None:
                continue
            if os.path.isdir(self.at(path)) and not os.path.islink(self.at(path)):
                for folder, folders, inside in os.walk(self.at(path)):
                    for name in inside + [d for d in folders if os.path.islink(os.path.join(folder, d))]:
                        held = os.path.relpath(os.path.join(folder, name), self.root)
                        if key(held) not in going:
                            raise Fail(f"{path} cannot go back because a folder there holds {held}, which must not be deleted. "
                                       "Move it, then try again.")
            elif key(path) not in have and spelled not in now.files:
                raise Fail(f"{path} exists but could not be saved first.")

        # Half a restore is worse than a late interrupt.
        held = {s: signal.signal(s, signal.SIG_IGN) for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)}
        try:
            keep_dirs = {p for f in target.files for p in parents(f)} | target.empty
            for path in remove:
                os.unlink(self.at(path))
                self._prune(parents(path), keep_dirs)
            self._write(write, target.perms)
            for path, (mode, _) in target.files.items():
                if wanted(path) and mode[:3] == "100" and path in now.files:
                    bits = target.perms.get(path, int(mode[3:], 8))
                    if bits != now.perms.get(path, int(now.files[path][0][3:] or "0", 8)):
                        os.chmod(self.at(path), bits)
            for path in bare:
                if path not in ignored:
                    self._prune([path, *parents(path)], keep_dirs)
            for path in target.empty:
                if wanted(path) and not os.path.lexists(self.at(path)):
                    os.makedirs(self.at(path), exist_ok=True)
        finally:
            for s, handler in held.items():
                signal.signal(s, handler)
        left = sorted(set(surplus) - set(remove) - set(links))
        return [p for p, _, _ in write], remove, left

    def _prune(self, folders, keep):
        for path in folders:
            if path in keep:
                return
            try:
                os.rmdir(self.at(path))
            except OSError:
                return

    def _write(self, items, perms):
        if not items:
            return
        job = subprocess.Popen(["git", *QUIET, "cat-file", "--batch"], cwd=self.root, env=self.env,
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        temp = None
        try:
            for path, mode, oid in items:
                job.stdin.write(oid.encode() + b"\n")
                job.stdin.flush()
                header = job.stdout.readline().split()
                if len(header) != 3:
                    raise Fail(f"The saved copy of {path} is missing from git's object store.")
                size, full = int(header[2]), self.at(path)
                if os.path.isdir(full) and not os.path.islink(full):
                    for folder, _, _ in os.walk(full, topdown=False):
                        os.rmdir(folder)
                os.makedirs(os.path.dirname(full), exist_ok=True)
                temp = os.path.join(os.path.dirname(full), f".passes-{os.getpid()}.tmp")
                if mode == LINK:
                    os.symlink(os.fsdecode(job.stdout.read(size)), temp)
                else:
                    handle = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    with open(handle, "wb") as out:
                        left = size
                        while left:
                            chunk = job.stdout.read(min(left, 1 << 20))
                            out.write(chunk)
                            left -= len(chunk)
                    os.chmod(temp, perms.get(path, int(mode[3:], 8)))
                job.stdout.read(1)
                os.replace(temp, full)
                temp = None
        finally:
            if temp and os.path.lexists(temp):
                os.unlink(temp)
            job.stdin.close()
            job.stdout.close()
            job.wait()

    # The user's side, for proving it did not move

    def owner_state(self):
        def digest(*args):
            return self.text(*args, check=False)
        return {
            "branch": digest("symbolic-ref", "-q", "--short", "HEAD") or None,
            "head": digest("rev-parse", "-q", "--verify", "HEAD") or None,
            "stash": digest("rev-parse", "-q", "--verify", "refs/stash") or None,
            "index": self.text("hash-object", "--stdin", data=self.git("ls-files", "-z", "--stage")),
        }


def differences(target, now, only=None):
    """Paths whose bytes or permissions differ between two states."""
    a = {key(p): (v, target.perms.get(p)) for p, v in target.files.items() if v[0] != GITLINK}
    b = {key(p): (v, now.perms.get(p)) for p, v in now.files.items() if v[0] != GITLINK}
    out = {p for p in a.keys() | b.keys() if a.get(p) != b.get(p)} | (target.empty ^ now.empty)
    return sorted(p for p in out if only is None or any(p == o or p.startswith(o + "/") or o == "" for o in only))


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as source:
            return json.load(source)
    except FileNotFoundError:
        return default


def write_json(path, value):
    temp = f"{path}.{os.getpid()}.tmp"
    with open(temp, "w", encoding="utf-8") as out:
        json.dump(value, out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(temp, path)
