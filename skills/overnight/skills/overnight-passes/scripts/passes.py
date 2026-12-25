#!/usr/bin/env python3
"""Passes: a ledger and a ratchet for long unattended work. Saves every pass, drops what fails, rewinds to any point."""

import argparse
import fcntl
import hashlib
import os
import random
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta

sys.dont_write_bytecode = True  # The skill may be installed inside the repository it is saving.
from snapshot import Fail, Repo, differences, read_json, write_json

HELP = """passes: do many passes unattended, keep the good ones, rewind to any of them.

  start --goal "..." (--passes 8 | --until 07:00 | --until 3h) [--check "npm test"] [--awake]
                        Save the untouched starting point, run the check once, keep the machine awake
  keep "<lens>: <note>" Run the check, then save this pass. Refuses if the check fails or nothing changed
  drop "<why>"          Put back the last kept pass and record the dead end. The attempt stays recoverable
  blind NEW.png         Copy the last kept shot and this one to A.png and B.png in a random order for a judge
  blind --pick A|B|tie  Say which was the new one, and record the verdict
  park "<question>" --did "<default taken>"
                        Leave a question for the owner and go on
  status                Where things stand: read this first after any break
  back N [PATH...]      Restore pass N, or only some files from it. Saves the present first. 0 is the start
  sheet                 Contact sheet of every shot (HTML, and PNG when a Chromium browser is installed)
  finish                Morning report, how to rewind, and let the machine sleep
  forget RUN            Delete a finished run's saved passes

Options
  --shot FILE           (start, keep) A screenshot. Repeat for several views, in the same order each time
  --score NAME=VALUE    (start, keep) A measurement to follow. Repeatable
  --timeout SECONDS     (start) Limit for the check, default 900
  --out FILE            (sheet, finish) Where to write the HTML, default the temp folder
  --run RUN             Use an earlier run. Default is the latest
  --anyway              Go on although the branch changed, or finish with undecided changes

Exit 0 done, 1 failed to run, 2 bad command, 3 missing dependency, 4 refused: read why."""

STOPS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
AWAKE_CAP = 12 * 3600
IMAGE = {b"\x89PNG": ".png", b"\xff\xd8\xff": ".jpg", b"GIF8": ".gif", b"RIFF": ".webp"}


def plural(n, word):
    return f"{n} {word}{'' if n == 1 else 's'}"


def some(paths, limit=4):
    paths = list(paths)
    return ", ".join(paths[:limit]) + (f" and {len(paths) - limit} more" if len(paths) > limit else "")


def length(seconds):
    minutes = int(max(0, seconds) // 60)
    return f"{minutes // 60}h{minutes % 60:02d}m" if minutes >= 60 else f"{minutes}m" if minutes else f"{int(max(0, seconds))}s"


def clock(stamp):
    return datetime.fromtimestamp(stamp).strftime("%H:%M")


def one_line(text, limit=160):
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[:limit - 1] + "…"


def parse_until(text):
    """07:00 is the next time the clock says so. 3h, 90m and 1h30m count from now."""
    span = re.fullmatch(r"(?:(\d+(?:\.\d+)?)h)?(?:(\d+)m)?", text.strip().lower())
    if text.strip() and span and any(span.groups()):
        return time.time() + float(span[1] or 0) * 3600 + int(span[2] or 0) * 60
    at = re.fullmatch(r"(\d{1,2})(?::(\d\d))?\s*(am|pm)?", text.strip().lower())
    if not at or (not at[2] and not at[3]):
        raise Fail(f"Cannot read the time {text!r}. Use 07:00, 7am, 3h or 90m.", 2)
    hour, minute = int(at[1]), int(at[2] or 0)
    if at[3]:
        if not 1 <= hour <= 12:
            raise Fail(f"Cannot read the time {text!r}.", 2)
        hour = hour % 12 + (12 if at[3] == "pm" else 0)
    if hour > 23 or minute > 59:
        raise Fail(f"Cannot read the time {text!r}.", 2)
    now = datetime.now()
    then = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    return (then if then > now else then + timedelta(days=1)).timestamp()


def parse_scores(items):
    scores = {}
    for item in items or []:
        name, sep, value = item.partition("=")
        try:
            scores[name.strip()] = float(value)
        except ValueError:
            sep = ""
        if not sep or not name.strip():
            raise Fail(f"--score needs name=number, not {item!r}.", 2)
    return scores


class Run:
    """One ledger on disk. Everything lives in the git folder, so it can never show up in a diff."""

    def __init__(self, repo, name=None):
        self.repo = repo
        self.home = os.path.join(repo.dir, "passes")
        names = sorted(n for n in (os.listdir(self.home) if os.path.isdir(self.home) else [])
                       if os.path.isfile(os.path.join(self.home, n, "ledger.json")))
        if name and name not in names:
            raise Fail(f"No run called {name}." + (f" There is {some(names[::-1], 8)}." if names else ""), 2)
        self.name = name or (names[-1] if names else None)
        self.data = read_json(self.path("ledger.json")) if self.name else None

    def path(self, *parts):
        return os.path.join(self.home, self.name, *parts)

    def ref(self, label):
        return f"refs/passes/{self.name}/{label}"

    def need(self, active=False):
        if not self.data:
            raise Fail("No run here yet. Begin with: start --goal \"...\" --passes 8", 2)
        if active and self.data["finished"]:
            raise Fail(f"Run {self.name} is finished. Begin a new one with start; back still works.", 2)
        return self.data

    def save(self):
        write_json(self.path("ledger.json"), self.data)

    # Snapshots

    def capture(self, extra=()):
        cache = read_json(self.path("stat.json"), {})
        state = self.repo.capture(cache, extra)
        write_json(self.path("stat.json"), cache)
        return state

    def tree(self, state):
        """A pruned object means the stat cache is stale, so forget it and read everything again."""
        try:
            return self.repo.tree(state)
        except Fail:
            write_json(self.path("stat.json"), {})
            return self.repo.tree(self.capture(state.files))

    def record(self, state, label, parent, message, tree=None):
        """Commits a state under a private ref."""
        tree = tree or self.tree(state)
        oid = self.repo.commit(tree, parent, message, self.ref(label))
        write_json(self.path(f"{label}.json"), {**state.extras(), "commit": oid, "tree": tree})
        return oid

    def state(self, label):
        extras = read_json(self.path(f"{label}.json"))
        if not extras:
            known = [str(p["n"]) for p in self.data["passes"]] + [a["label"] for a in self.data["aside"]]
            raise Fail(f"No pass {label} in this run. There is {some(known, 30)}.", 2)
        return self.repo.load(extras["commit"], extras)

    def commit_of(self, label):
        return read_json(self.path(f"{label}.json"))["commit"]

    def set_aside(self, state, why):
        """Saves a state before it is overwritten, unless it is already saved. Returns its label."""
        tree = self.tree(state)
        for label in [str(p["n"]) for p in reversed(self.data["passes"])] + [a["label"] for a in reversed(self.data["aside"])]:
            held = read_json(self.path(f"{label}.json"))
            if held["tree"] == tree and {k: held[k] for k in ("perms", "empty")} == state.extras():
                return label
        label = f"aside-{len(self.data['aside']) + 1}"
        self.record(state, label, self.commit_of(self.data["base"]), why, tree)
        self.data["aside"].append({"label": label, "at": time.time(), "why": why, "base": self.data["base"]})
        self.save()
        return label

    def loose(self, target, now, only=None):
        """Differences from a pass, leaving out what we may not touch: the owner's own files, and a folder now holding ignored ones."""
        yours = set(self.data["yours"])
        return [p for p in differences(target, now, only) if not (p not in target.files and p in yours)
                and not (p in target.empty and os.path.isdir(self.repo.at(p)))]

    # The ledger

    def one(self, n):
        return self.data["passes"][n]

    def line(self):
        """Kept passes from the start to the current base. Passes rewound past are not on it."""
        out, n = [], self.data["base"]
        while n is not None:
            out.append(self.one(n))
            n = self.one(n)["parent"]
        return out[::-1]

    def changed(self, old, new):
        out = self.repo.git("diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", old, new).split(b"\0")
        rows = [os.fsdecode(r).split("\t", 2) for r in out if r]
        plus, minus = (sum(int(r[i]) for r in rows if r[i] != "-") for i in (0, 1))
        return [r[2] for r in rows], f"{plural(len(rows), 'file')}, +{plus} -{minus}"

    def lines(self, old, new):
        """Meaningful lines a change adds and removes, as (sign, path, text)."""
        text = self.repo.git("diff", "-U0", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", old, new)
        if len(text) > 4_000_000:
            return set()
        out, path = set(), ""
        for line in text.decode(errors="replace").split("\n"):
            if line.startswith("diff --git"):
                path = line
            elif line[:1] in "+-" and line[:4] not in ("+++ ", "--- ") and len(re.findall(r"\w", line)) >= 4:
                out.add((line[0], path, line[1:].strip()))
        return out

    def echoes(self, old, new):
        """Says when a change repeats a dropped attempt or undoes a kept pass."""
        now = self.lines(old, new)
        if not now:
            return []

        def repeated(other):
            hits = len(now & other)
            return hits if hits == len(now) or (hits >= 3 and hits >= 0.6 * len(now)) else 0

        notes = []
        for gone in self.data["drops"]:
            if gone.get("commit") and repeated(self.lines(gone["from"], gone["commit"])):
                notes.append(f"note: this repeats most of an attempt you dropped: {one_line(gone['why'])}")
        flip = {"+": "-", "-": "+"}
        for done in self.line()[1:]:
            hits = repeated({(flip[s], p, t) for s, p, t in self.lines(self.one(done["parent"])["commit"], done["commit"])})
            if hits:
                notes.append(f"note: {hits} of {len(now)} changed lines undo pass {done['n']} ({one_line(done['note'], 60)}).")
        return notes[:3]

    # Shots

    def add_shots(self, files, n):
        out = []
        for i, file in enumerate(files or [], 1):
            body = read_shot(file)
            name = f"{n}-{i}{body[1]}"
            shutil.copyfile(file, self.path(name))
            out.append({"file": name, "sha": hashlib.sha256(body[0]).hexdigest()})
        return out

    # Awake

    def hold_awake(self, deadline):
        seconds = int(min(deadline + 1800 - time.time() if deadline else AWAKE_CAP, 24 * 3600))
        tool = {"darwin": "caffeinate", "linux": "systemd-inhibit"}.get(sys.platform)
        if not tool or not shutil.which(tool):
            return f"NOT held awake: {tool or 'a way to do it'} is not available here. The machine may sleep mid-run."
        command = (["caffeinate", "-ims", "-t", str(seconds)] if tool == "caffeinate" else
                   ["systemd-inhibit", "--what=idle:sleep", "--who=passes", "--why=unattended run", "sleep", str(seconds)])
        job = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               start_new_session=True)
        time.sleep(0.3)
        if job.poll() is not None:
            return f"NOT held awake: {tool} stopped at once. The machine may sleep mid-run."
        self.data["awake"] = {"pid": job.pid, "command": " ".join(command), "until": time.time() + seconds}
        note = f"Held awake until {clock(time.time() + seconds)} at the latest. Closing the lid still sleeps it."
        if tool == "caffeinate":
            power = subprocess.run(["pmset", "-g", "batt"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout
            if "Battery Power" in power:
                note += " It is on battery now: it will die if the charge runs out."
        return note

    def awake(self):
        """True while the process we started, and not another with a reused number, is alive."""
        hold = self.data.get("awake")
        if not hold:
            return False
        shown = subprocess.run(["ps", "-ww", "-p", str(hold["pid"]), "-o", "command="], stdout=subprocess.PIPE, text=True).stdout.strip()
        return shown.endswith(hold["command"])

    def let_sleep(self):
        if self.awake():
            os.killpg(self.data["awake"]["pid"], signal.SIGTERM)
            return "The machine may sleep again."
        return None

    # Check

    def check(self):
        """Runs the owner's check. Returns (passed, seconds, tail of its output)."""
        log, began = self.path("check.log"), time.time()
        with open(log, "wb") as out:
            job = subprocess.Popen(self.data["check"], shell=True, cwd=self.repo.at(self.data["cwd"]), stdin=subprocess.DEVNULL,
                                   stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
            try:
                code = job.wait(self.data["timeout"])
            except subprocess.TimeoutExpired:
                code = f"no answer in {self.data['timeout']} s"
            finally:
                if job.poll() is None:
                    os.killpg(job.pid, signal.SIGKILL)
                    job.wait()
        with open(log, "rb") as text:
            text.seek(max(0, os.path.getsize(log) - 6000))
            tail = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", text.read().decode(errors="replace")).rstrip().split("\n")[-15:]
        self.data["last_check"] = {"ok": code == 0, "code": code, "seconds": time.time() - began}
        return code == 0, time.time() - began, "\n".join("  " + line[:200] for line in tail)

    def check_from(self, n):
        """After a restore the last result is about files that are gone, so take the one recorded with the pass, if any."""
        self.data["last_check"] = None if n is None else self.one(n).get("check")

    def verdict(self):
        last = self.data.get("last_check")
        if not last:
            return "not run on these files"
        return ("passes" if last["ok"] else "FAILS") + (f" as of pass {last['pass']}" if "pass" in last else " as of the last run")


def read_shot(file):
    try:
        with open(file, "rb") as source:
            body = source.read()
    except OSError as error:
        raise Fail(f"Cannot read the shot {file}: {error.strerror}.", 2)
    kind = next((ext for magic, ext in IMAGE.items() if body.startswith(magic)), None)
    if not kind:
        raise Fail(f"{file} is not a PNG, JPEG, GIF or WebP image.", 2)
    return body, kind


def png_size(body):
    return tuple(int.from_bytes(body[i:i + 4], "big") for i in (16, 20)) if body.startswith(b"\x89PNG") else None


def shot_notes(run, files, shots, before):
    notes = []
    if any(os.path.realpath(f).startswith(run.repo.root + os.sep) and not
           os.path.realpath(f).startswith(run.repo.dir + os.sep) for f in files or []):
        notes.append("note: the shot is inside the repository, so it is saved in the passes too. Write shots to the temp folder.")
    if before and not shots:
        notes.append("note: no --shot, though the last pass had one. The sheet will have a gap.")
    if before and shots and [s["sha"] for s in shots] == [s["sha"] for s in before]:
        notes.append("note: this shot is identical to the last kept one. Either nothing visible changed or the shot is stale.")
    return notes


def same_branch(run, args):
    now, then = run.repo.owner_state(), run.data["owner"]
    if now["branch"] != then["branch"] and not args.anyway:
        raise Fail(f"This run began on {then['branch'] or 'a detached HEAD'} and the tree is now on {now['branch'] or 'a detached HEAD'}. "
                   "Switch back first, or pass --anyway to mix them.", 4)


def score_text(scores, before):
    out = []
    for name, value in scores.items():
        old = before.get(name)
        out.append(f"{name} {value:g}" + (f" (was {old:g})" if old is not None and old != value else ""))
    return " · ".join(out)


def me():
    return f"python3 {shlex.quote(os.path.abspath(__file__))}"


# Commands


def start(repo, args):
    run = Run(repo)
    if run.data and not run.data["finished"]:
        print("A run is already going, so nothing was started. Carry on with it, or finish it first.\n")
        status(repo, args)
        return 4
    if not args.goal or not args.goal.strip():
        raise Fail("start needs --goal \"what better means here\".", 2)
    if args.passes is None and not args.until:
        raise Fail("Say how long: --passes 8, --until 07:00 or --until 3h.", 2)
    if args.passes is not None and args.passes < 1:
        raise Fail("--passes must be at least 1.", 2)
    until, scores = parse_until(args.until) if args.until else None, parse_scores(args.score)
    for file in args.shot or []:
        read_shot(file)

    base = name = datetime.now().strftime("%Y%m%d-%H%M%S")
    while os.path.exists(os.path.join(run.home, name)) or repo.text("for-each-ref", f"refs/passes/{name}"):
        name = f"{base}-{random.randrange(1000, 9999)}"
    earlier = list(dict.fromkeys(d["why"] for d in run.data["drops"]))[-8:] if run.data else []
    run.name = name
    try:
        os.makedirs(run.path())
    except OSError as error:
        raise Fail(f"Cannot write to {repo.dir} ({error.strerror}). The ledger lives there, so allow writes to it and try again.")
    owner = repo.owner_state()
    try:
        state = run.capture()
        commit = run.record(state, "0", owner["head"], f"pass 0: before the run\n\n{args.goal}")
        if os.path.exists(os.path.join(repo.dir, "index")):
            shutil.copyfile(os.path.join(repo.dir, "index"), run.path("index"))
    except BaseException:
        shutil.rmtree(run.path(), ignore_errors=True)
        raise
    run.data = {
        "goal": args.goal.strip(), "started": time.time(), "finished": None, "passes_wanted": args.passes, "until": until,
        "check": args.check, "timeout": args.timeout, "green": None, "cwd": os.path.relpath(repo.cwd, repo.root), "owner": owner,
        "yours": sorted(state.others), "base": 0, "aside": [], "drops": [], "parked": [], "blind": None, "awake": None, "earlier": earlier,
        "passes": [{"n": 0, "parent": None, "note": "before the run", "at": time.time(), "commit": commit, "scores": scores,
                    "shots": run.add_shots(args.shot, 0), "size": ""}],
    }
    run.save()

    print(f"Run {name}: {one_line(args.goal)}")
    print(f"Saved the starting point as pass 0: {plural(len(state.files), 'file')}, {len(state.others)} of them untracked.")
    weight = sum(os.lstat(repo.at(p)).st_size for p in state.others if os.path.lexists(repo.at(p)))
    if len(state.others) > 5000 or weight > 200e6:
        print(f"note: {weight / 1e6:.0f} MB of untracked files went into {repo.dir}. If that is a build or dependency folder, ignore it.")
    links = [p for p, (mode, _) in state.files.items() if mode == "160000"]
    if links:
        print(f"note: not saved, work inside submodules: {some(links)}. Leave them alone during the run.")
    if state.nested:
        print(f"note: not saved, separate repositories inside this one: {some(state.nested)}. Leave them alone during the run.")
    for note in shot_notes(run, args.shot, run.one(0)["shots"], None):
        print(note)
    if args.check:
        ok, seconds, tail = run.check()
        run.data["green"] = ok
        run.one(0)["check"] = run.data["last_check"] = {**run.data["last_check"], "pass": 0}
        run.save()
        if ok:
            print(f"Check passes in {length(seconds)}. From now on a pass that fails it is not kept.")
        else:
            print(f"CHECK ALREADY FAILS before any change ({run.data['last_check']['code']}):\n{tail}\n"
                  "Passes will be kept without it until one makes it pass, and then it must hold. Fixing it is a good first pass.")
        touched = run.loose(state, run.capture(state.files))
        if touched:
            print(f"UNDECIDED: {plural(len(touched), 'file')} changed while the check ran ({some(touched)}). Nothing was put back, because the owner "
                  "may have made these edits. Look at them before pass 1:\n"
                  "  the owner's, or you cannot tell   keep \"owner: edits made during the first check\"\n"
                  "  written by the check              drop \"files the check wrote\", then have git ignore them if they are only output")
    else:
        print("No --check, so nothing but your own judgement stops a bad pass.")
    if args.awake:
        print(run.hold_awake(until))
        run.save()
    if earlier:
        print(f"Dead ends from the last run here: {'; '.join(one_line(w, 90) for w in earlier)}")
    print(next_line(run))
    print(f"After any break: {me()} status")
    return 0


def next_line(run):
    data, kept = run.data, len(run.line()) - 1
    left = data["until"] - time.time() if data["until"] else None
    if data["passes_wanted"] and kept >= data["passes_wanted"]:
        return f"Next: finish. All {data['passes_wanted']} passes are kept."
    if left is not None and left <= 0:
        return f"Next: finish. It is past {clock(data['until'])}."
    text = f"Next: pass {len(data['passes'])}"
    if data["passes_wanted"]:
        text += f" ({kept} of {data['passes_wanted']} kept)"
    if left is not None:
        text += f", {length(left)} left until {clock(data['until'])}"
        tries = len(data["passes"]) - 1 + len(data["drops"])
        if tries >= 2:
            each = (max([p["at"] for p in data["passes"]] + [d["at"] for d in data["drops"]]) - data["started"]) / tries
            if each > 60:
                text += f", room for about {int(left // each)} more at {length(each)} each"
    lenses = [p["note"].partition(":")[0].strip().lower() for p in run.line()[1:] if ":" in p["note"]]
    if len(lenses) > 1 and lenses[-1] == lenses[-2]:
        text += f". The last two were both {lenses[-1]}: change lens"
    recent = sorted([(p["at"], "k") for p in data["passes"]] + [(d["at"], "d") for d in data["drops"]])[-3:]
    if len(recent) == 3 and all(kind == "d" for _, kind in recent):
        text += ". Three drops in a row: if nothing weak is left, finish early and say so"
    return text + "."


def keep(repo, args):
    run = Run(repo, args.run)
    data = run.need(active=True)
    same_branch(run, args)
    note, scores = one_line(args.note, 300), parse_scores(args.score)
    if not note:
        raise Fail("keep needs a note in the owner's words, such as \"spacing: cards breathe\".", 2)
    for file in args.shot or []:
        read_shot(file)
    base = run.one(data["base"])
    before = run.state(data["base"])
    state = run.capture()
    if not run.loose(before, state):
        print(f"Not kept: nothing changed since pass {base['n']}. Ignored files, submodules and nested repositories are not saved.")
        return 4
    if data["check"]:
        ok, seconds, tail = run.check()
        run.save()
        if not ok and data["green"]:
            print(f"Not kept: the check fails ({data['last_check']['code']}). It passed on pass {base['n']}.\n{tail}\n"
                  f"Full output: {run.path('check.log')}\nFix the cause, or drop. Never weaken the check to get past it.")
            return 4
        if ok and not data["green"]:
            data["green"] = True
            print("The check passes for the first time. From now on it must hold.")
        after = run.capture()
        wrote = differences(state, after)
        if wrote:
            print(f"note: the check wrote {some(wrote)}, which this pass now includes.")
        state = after

    n = len(data["passes"])
    if data["check"]:
        data["last_check"]["pass"] = n
    commit = run.record(state, str(n), base["commit"], f"pass {n}: {note}")
    paths, size = run.changed(base["commit"], commit)
    shots = run.add_shots(args.shot, n)
    entry = {"n": n, "parent": base["n"], "note": note, "at": time.time(), "commit": commit, "scores": scores, "shots": shots, "size": size,
             "check": data["last_check"] if data["check"] else None}
    blind = data["blind"]
    if blind and blind.get("verdict") and shots and shots[0]["sha"] == blind["new"]:
        entry["judge"] = blind["verdict"]
    echoes = run.echoes(base["commit"], commit)
    data["passes"].append(entry)
    data["base"], data["blind"] = n, None
    run.save()

    print(f"Kept pass {n}: {note}")
    print(f"  {size or 'permissions or empty folders only'}: {some(paths)}" + ("" if not data["check"] else
          " · check passes" if data["last_check"]["ok"] else " · CHECK STILL FAILS, as it did at the start" if data["green"] is False else
          " · CHECK FAILS, and nobody knows if it passed at the start: that run was cut short"))
    if scores:
        print(f"  {score_text(scores, base['scores'])}")
    for line in echoes + shot_notes(run, args.shot, shots, base["shots"]):
        print(line)
    if entry.get("judge") == "old":
        print("note: the blind judge preferred the old version. Drop this unless you can say why the judge is wrong.")
    print(next_line(run))
    return 0


def put_back(run, label, now, only=None):
    """Restores a saved state, then reads the disk again to prove it."""
    target = run.state(label)
    wrote, removed, left = run.repo.restore(target, now, run.data["yours"], only)
    after = run.capture(target.files)
    # Files that only a later .gitignore hid were never saved, so they stay too.
    left += [p for p in after.files if p not in now.files and p not in target.files]
    wrong = [p for p in run.loose(target, after, only) if p not in left]
    owned = [p for p in left if p in run.data["yours"]]
    other = [p for p in left if p not in owned]
    print(f"  Wrote {len(wrote)}, removed {len(removed)}. " + (
        f"NOT EXACT: {some(wrong)} still differ." if wrong else
        "Read back and checked: everything else matches." if owned else "Read back and checked: every saved file matches."))
    if owned:
        print(f"  NOTE: pass {label} had deleted {some(owned)}. The owner never committed {'it' if len(owned) == 1 else 'them'}, so nothing here "
              f"deletes {'it' if len(owned) == 1 else 'them'}. Left in place: remove by hand to match the pass exactly, or the next keep includes {'it' if len(owned) == 1 else 'them'}.")
    if other:
        print(f"  Left in place, because git ignores {'it' if len(other) == 1 else 'them'}: {some(other)}")
    return wrong


def drop(repo, args):
    run = Run(repo, args.run)
    data = run.need(active=True)
    same_branch(run, args)
    why = one_line(args.why, 300)
    if not why:
        raise Fail("drop needs the reason, so the same idea is not tried again.", 2)
    base = run.one(data["base"])
    target = run.state(data["base"])
    now = run.capture(target.files)
    entry = {"why": why, "at": time.time()}
    changed = differences(target, now)
    if changed:
        label = run.set_aside(now, f"dropped: {why}")
        entry.update({"label": label, "commit": run.commit_of(label), "from": base["commit"]})
    wrong = []
    if changed:
        print(f"Back to pass {base['n']} ({one_line(base['note'], 80)}). The attempt is saved as {entry['label']}.")
        wrong = put_back(run, data["base"], now)
    else:
        print(f"The tree already matched pass {base['n']}, so only the dead end was recorded.")
    data["drops"].append(entry)
    data["blind"] = None
    run.check_from(None if wrong else base["n"])
    run.save()
    print(f"Dropped: {why}")
    print(next_line(run))
    return 1 if wrong else 0


def back(repo, args):
    run = Run(repo, args.run)
    data = run.need()
    same_branch(run, args)
    label = args.to
    target = run.state(label)
    now = run.capture(target.files)
    only = None
    if args.paths:
        only = []
        for path in args.paths:
            place = os.path.relpath(os.path.join(os.path.realpath(os.path.dirname(os.path.abspath(path))), os.path.basename(path)), repo.root)
            place = "" if place == "." else place
            if not any(place == "" or p == place or p.startswith(place + "/") for p in [*target.files, *now.files]):
                raise Fail(f"Pass {label} has nothing at {path}, and neither does the tree now.", 2)
            only.append(place)
    if not differences(target, now, only):
        print(f"Already the same as pass {label}. Nothing to do.")
    else:
        saved = run.set_aside(now, f"before going back to {label}")
        print(f"Back to pass {label}" + (f" for {some(args.paths)}" if only else "") + f". What was there is saved as {saved}.")
        run.check_from(None)
        run.save()
        if put_back(run, label, now, only):
            return 1
        print(f"Undo this with: back {saved}")
    if only:
        print("The rest is as it was." + ("" if data["finished"] else " Keep this as a pass of its own."))
    elif label.isdigit():
        data["base"] = int(label)
        run.check_from(int(label))
        run.save()
    return 0


def blind(repo, args):
    run = Run(repo, args.run)
    data = run.need(active=True)
    if args.pick:
        if not data["blind"] or not data["blind"].get("key"):
            raise Fail("Nothing to reveal. Run blind NEW.png first.", 2)
        verdict = "tie" if args.pick == "tie" else "new" if data["blind"]["key"] == args.pick else "old"
        data["blind"]["verdict"] = verdict
        run.save()
        print({"new": f"{args.pick} was the new one. Keep it if the check passes.",
               "old": f"{args.pick} was the old one. The change made it worse to a fresh eye: drop, or fix what the judge named.",
               "tie": "No visible gain. Drop it unless it was for something a picture cannot show."}[verdict])
        return 0
    if not args.shot:
        raise Fail("blind needs the new screenshot, or --pick A|B|tie.", 2)
    shots = next((p["shots"] for p in reversed(run.line()) if p["shots"]), None)
    if not shots:
        raise Fail("No kept pass has a shot to compare with. Pass --shot to start and keep.", 2)
    body, kind = read_shot(args.shot)
    # A pass can hold several views, so judge like against like: the phone shot against the phone shot.
    size = png_size(body)
    old = next((s for s in shots if size and png_size(read_shot(run.path(s["file"]))[0]) == size), shots[0])
    if size and png_size(read_shot(run.path(old["file"]))[0]) != size:
        raise Fail(f"No shot in the last kept pass is {size[0]}x{size[1]}. Take this one at the same size, or the judge compares sizes.", 2)
    sha = hashlib.sha256(body).hexdigest()
    if sha == old["sha"]:
        print("The two shots are identical, so there is nothing to judge. Either nothing visible changed or the shot is stale.")
        return 4
    folder, letter = tempfile.mkdtemp(prefix="passes-blind-"), random.choice("AB")
    paths = {}
    for name in "AB":
        source, ext = (args.shot, kind) if name == letter else (run.path(old["file"]), os.path.splitext(old["file"])[1])
        paths[name] = os.path.join(folder, name + ext)
        shutil.copyfile(source, paths[name])
        os.utime(paths[name], (0, 0))
    data["blind"] = {"key": letter, "new": sha}
    run.save()
    print(f"Give this to a fresh judge. Do not hint at which is newer:\n\n"
          f"  Two versions of the same thing. The aim: {one_line(data['goal'], 300)}\n"
          f"  Look at {paths['A']} and {paths['B']}. Which serves the aim better? Name what is visibly weaker in the other.\n"
          f"  Answer A, B or tie on the first line. A tie is a fine answer.\n\n"
          f"Then: blind --pick A|B|tie")
    return 0


def park(repo, args):
    run = Run(repo, args.run)
    data = run.need(active=True)
    if not args.question.strip() or not args.did:
        raise Fail("park needs the question and --did \"what you did meanwhile\".", 2)
    data["parked"].append({"q": one_line(args.question, 300), "did": one_line(args.did, 300), "at": time.time()})
    run.save()
    print(f"Parked for the morning ({len(data['parked'])}). Carry on.")
    return 0


def history(run, limit=14):
    line, before, rows = run.line(), {}, []
    for p in line:
        judge = {"new": "judge chose it", "old": "judge preferred the old", "tie": "judge saw a tie"}.get(p.get("judge"))
        rows.append(f"  {p['n']:>2}  " + " · ".join(filter(None, [one_line(p["note"], 110), score_text(p["scores"], before), judge])))
        before = {**before, **p["scores"]}
    if len(rows) > limit:
        rows[1:len(rows) - limit + 1] = [f"      ... {len(rows) - limit} earlier passes, all in the sheet"]
    return rows


def owner_moved(run):
    now, then = run.repo.owner_state(), run.data["owner"]
    notes = []
    if now["branch"] != then["branch"]:
        notes.append(f"the branch is {now['branch'] or 'a detached HEAD'}, it was {then['branch'] or 'a detached HEAD'}")
    if now["head"] != then["head"]:
        notes.append(f"HEAD is {(now['head'] or 'none')[:9]}, it was {(then['head'] or 'none')[:9]}")
    if now["index"] != then["index"]:
        notes.append("the staged changes differ")
    if now["stash"] != then["stash"]:
        notes.append("the stash differs")
    return notes


def undecided(run):
    target = run.state(run.data["base"])
    return run.loose(target, run.capture(target.files))


def status(repo, args):
    run = Run(repo, args.run)
    data = run.need()
    print(f"Run {run.name}" + (" (finished)" if data["finished"] else "") + f": {one_line(data['goal'], 400)}")
    if data["check"]:
        print(f"Check: {one_line(data['check'])} ({run.verdict()})")
    if data["awake"] and not data["finished"]:
        print(f"Awake: held until {clock(data['awake']['until'])}" if run.awake() else "Awake: THE HOLD IS GONE, the machine may sleep")
    print("Kept")
    print("\n".join(history(run)))
    off = [p for p in data["passes"] if p not in run.line()]
    if off:
        print(f"Rewound past: {', '.join(str(p['n']) + ' ' + one_line(p['note'], 40) for p in off[-6:])}")
    if data["drops"]:
        print("Dead ends, do not repeat")
        print("\n".join(f"   -  {one_line(d['why'])}" for d in data["drops"][-12:]))
    if data["earlier"]:
        print(f"Dead ends from the run before: {'; '.join(one_line(w, 90) for w in data['earlier'])}")
    if data["parked"]:
        print("Parked for the owner")
        print("\n".join(f"   ?  {q['q']} Meanwhile: {q['did']}" for q in data["parked"]))
    if data["finished"]:
        return 0
    moved = owner_moved(run)
    if moved:
        print(f"note: changed since the start, and not by passes: {'; '.join(moved)}")
    loose = undecided(run)
    if loose:
        print(f"UNDECIDED: {plural(len(loose), 'file')} changed since pass {data['base']} ({some(loose)}). Look at them, then keep or drop.")
    print(next_line(run))
    return 0


def sheet(repo, args):
    from sheet import build
    run = Run(repo, args.run)
    run.need()
    if not any(p["shots"] for p in run.line()):
        raise Fail("No shots to show. Pass --shot to start and keep.", 2)
    for path in build(run, args.out):
        print(path)
    return 0


def finish(repo, args):
    from sheet import build
    run = Run(repo, args.run)
    data = run.need(active=True)
    loose = undecided(run)
    if loose and not args.anyway:
        print(f"Not finished: {plural(len(loose), 'file')} changed since pass {data['base']} and nobody decided ({some(loose)}).\n"
              "Keep or drop first, so the owner finds a finished pass. If the owner made these edits, use --anyway and leave them.")
        return 4
    line, first, last = run.line(), run.one(0), run.one(data["base"])
    data["finished"] = time.time()
    slept = run.let_sleep()
    run.save()

    print(f"# {one_line(data['goal'], 400)}")
    print(f"{clock(data['started'])} to {clock(data['finished'])} ({length(data['finished'] - data['started'])}): "
          f"{len(line) - 1} kept, {len(data['drops'])} dropped."
          + (f" Check {run.verdict()}: {one_line(data['check'], 80)}" if data["check"] else " No check was set."))
    print("\nWhat changed, in order")
    print("\n".join(history(run, 20)[1:]) or "  Nothing beat the starting point.")
    print("\nEvidence")
    scores = [(name, value, next((p["scores"][name] for p in reversed(line) if name in p["scores"]), value))
              for name, value in {k: v for p in reversed(line) for k, v in p["scores"].items()}.items()]
    for name, old, new in scores:
        print(f"  {name}: {old:g} to {new:g}" + (f" ({(new - old) / abs(old):+.0%})" if old and new != old else ""))
    judged = [p["judge"] for p in line if p.get("judge")]
    if judged:
        print(f"  A blind judge chose the new version in {judged.count('new')} of {len(judged)} kept passes it saw.")
    if any(p["shots"] for p in line):
        try:
            print("  Sheet: " + " and ".join(build(run, args.out)))
        except Exception as error:  # The report matters more than the picture.
            print(f"  The sheet could not be made: {one_line(error)}")
    elif not scores:
        print("  No shots or scores were recorded.")
    if data["drops"]:
        print("\nTried and dropped")
        print("\n".join(f"  -  {d['why']}" + (f" ({d['label']})" if d.get("label") else "") for d in data["drops"]))
    if data["parked"]:
        print("\nQuestions for you")
        print("\n".join(f"  ?  {q['q']} Meanwhile: {q['did']}" for q in data["parked"]))
    size = run.changed(first["commit"], last["commit"])[1]
    moved = owner_moved(run)
    print(f"\nTotal: {size}. " + (f"NOT AS IT WAS: {'; '.join(moved)}." if moved else "Branch, staged changes and stash are as they were.")
          + (f" {plural(len(loose), 'undecided file')} left in the tree." if loose else ""))
    print(f"""
Paste this first: passes() {{ {me()} "$@"; }}
  all of it         it is in your files now, uncommitted
  see it            git diff refs/passes/{run.name}/0 refs/passes/{run.name}/{last['n']}
  up to pass N      passes back N --run {run.name}
  some files only   passes back N path/to/file --run {run.name}
  none of it        passes back 0 --run {run.name}
  just pass N       the line above, then: git diff --binary refs/passes/{run.name}/N~1 refs/passes/{run.name}/N | git apply""")
    if moved and "the staged changes differ" in moved and os.path.exists(run.path("index")):
        print(f"  old staging area   cp {shlex.quote(run.path('index'))} {shlex.quote(os.path.join(repo.dir, 'index'))}")
    if slept:
        print(f"\n{slept}")
    return 0


def forget(repo, args):
    run = Run(repo, args.name)
    if not run.need()["finished"]:
        raise Fail("That run is still going. Finish it first.", 2)
    refs = repo.text("for-each-ref", "--format=delete %(refname)", f"refs/passes/{run.name}/")
    repo.git("update-ref", "--stdin", data=(refs + "\n").encode())
    shutil.rmtree(run.path())
    print(f"Forgot run {run.name}. Its passes can no longer be restored. Your files were not touched.")
    return 0


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Fail(f"{message}. See --help.", 2)


def stop(number, frame):
    """A tool timeout sends SIGTERM and a closed terminal SIGHUP: clean up as for Ctrl-C, and only once."""
    for s in STOPS:
        signal.signal(s, signal.SIG_IGN)
    raise KeyboardInterrupt


def main(argv):
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(HELP)
        return 0 if argv else 2
    if "-h" in argv or "--help" in argv:
        print(HELP)
        return 0
    parser = Parser(prog="passes", add_help=False, allow_abbrev=False)
    commands = parser.add_subparsers(dest="command", parser_class=Parser)

    def add(name, run, *specs):
        sub = commands.add_parser(name, add_help=False, allow_abbrev=False)
        sub.set_defaults(go=run)
        sub.add_argument("--run")
        sub.add_argument("--anyway", action="store_true")
        for names, options in specs:
            sub.add_argument(*names, **options)

    shot, score, out = (["--shot"], {"action": "append"}), (["--score"], {"action": "append"}), (["--out"], {})
    add("start", start, (["--goal"], {}), (["--passes"], {"type": int}), (["--until"], {}), (["--check"], {}),
        (["--timeout"], {"type": int, "default": 900}), (["--awake"], {"action": "store_true"}), shot, score)
    add("keep", keep, (["note"], {}), shot, score)
    add("drop", drop, (["why"], {}))
    add("blind", blind, (["shot"], {"nargs": "?"}), (["--pick"], {"choices": ["A", "B", "tie"]}))
    add("park", park, (["question"], {}), (["--did"], {}))
    add("status", status)
    add("back", back, (["to"], {}), (["paths"], {"nargs": "*"}))
    add("sheet", sheet, out)
    add("finish", finish, out)
    add("forget", forget, (["name"], {}))
    args = parser.parse_args(argv)

    repo = Repo(os.getcwd())
    try:
        os.makedirs(os.path.join(repo.dir, "passes"), exist_ok=True)
        lock = open(os.path.join(repo.dir, "passes", "lock"), "w")
    except OSError as error:
        raise Fail(f"Cannot write to {repo.dir} ({error.strerror}). The ledger lives there, so allow writes to it and try again.")
    with lock:
        for wait in range(20):
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                time.sleep(0.25)
        else:
            raise Fail("Another passes command is still running here, perhaps a slow check. Wait for it.", 4)
        return args.go(repo, args)


if __name__ == "__main__":
    for each in STOPS:
        if signal.getsignal(each) != signal.SIG_IGN:  # Under nohup a hangup must stay ignored.
            signal.signal(each, stop)
    try:
        sys.exit(main(sys.argv[1:]))
    except Fail as problem:
        print(f"error: {problem}", file=sys.stderr)
        sys.exit(problem.code)
    except OSError as problem:
        print(f"error: {problem}\nIf files were being put back, what was there before is saved: see status, then run the command again.", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("Interrupted. Saved passes are intact. If a check was running it was stopped, but files it changed are still changed.\n"
              "Run status to see them. drop puts back the last kept pass, and saves what is there now first.", file=sys.stderr)
        sys.exit(1)
