"""What git history proves: fixes that rewrote the change before them, files that move together, how commits are written."""

import os
import re
import statistics
import subprocess
from collections import Counter
from itertools import combinations
from pathlib import PurePosixPath

from repo import CONTEXT, GENERATED_NAME, TEXT

FIX = re.compile(r"\b(fix(e[sd]|ing|up)?|hot-?fix|bugs?|oops|regress\w*|broken?|breaks|repair\w*|typo)\b|^correct(s|ed)?\b", re.I)
TEST = re.compile(r"(^|/)(tests?|__tests__|specs?|e2e|\w+Tests)/|[._-](test|spec)s?\.\w+$|(^|/)test_[^/]+$|Tests?\.\w+$")
CONFIG = {".json", ".yml", ".yaml", ".toml", ".plist", ".xml", ".arb", ".strings", ".xcstrings"}
SOON = 3 * 86400
TWIN = re.compile(r"(\.(test|spec|stories|module|d|types?|styles?|snap)|[_-](test|spec)s?|^test_|Tests?$|Spec$)", re.I)
PLAIN = {"index", "page", "layout", "route", "main", "mod", "lib", "init", "__init__", "styles", "style", "types", "utils", "app", "config", "constants"}


def relevant(path):
    suffix = PurePosixPath(path).suffix
    return (suffix in TEXT or suffix in CONFIG) and not CONTEXT.search(path) and not GENERATED_NAME.search(path) and not re.search(r"(^|/)(package(-lock)?|composer|tsconfig[^/]*)\.json$|lock\.(json|ya?ml)$|(^|/)(dist|build|vendor|node_modules|\.cache|snapshots?)/|\.min\.", path)


def read(repo, limit):
    """Newest first: [{sha, at, subject, body, files: {path: [(old start, old length, new start, new length)]}, born: set}], and whether time ran out."""
    command = ["git", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "log", "--no-merges", "-n", str(limit), "-M", "-p", "-U0", "--no-color", "--no-ext-diff", "--no-textconv",
               "--src-prefix=a/", "--dst-prefix=b/", "--format=%x01%h%x00%ct%x00%an%x00%s%x00%b%x02", "--", ".",
               *(f":(exclude,glob)**/{p}" for p in ("*.lock", "package-lock.json", "pnpm-lock.yaml", "*.svg", "*.map", "*.min.*", "*.snap", "*.csv", "*.ipynb", "node_modules/**", "dist/**"))]
    child = subprocess.Popen(command, cwd=repo.root, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"})
    commits, commit, path, skip, header, budget = [], None, None, 0, None, 600_000_000
    try:
        for raw in child.stdout:
            budget -= len(raw)
            if budget < 0:
                return distinct(commits[:-1]), True
            if skip and not raw.startswith(b"\\"):
                skip -= 1
                continue
            if header is not None or raw.startswith(b"\x01"):
                header = (header or b"") + raw
                if b"\x02" in raw:
                    sha, at, who, subject, body = header[1:header.index(b"\x02")].decode("utf-8", "replace").split("\0", 4)
                    commit = {"sha": sha, "at": int(at), "who": who, "subject": subject, "body": body, "files": {}, "born": set(), "was": {}}
                    commits.append(commit)
                    header = path = None
            elif raw.startswith(b"@@ "):
                m = re.match(rb"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", raw)
                hunk = (int(m[1]), int(m[2] or 1), int(m[3]), int(m[4] or 1))
                skip = hunk[1] + hunk[3]
                if path:
                    commit["files"][path].append(hunk)
            elif raw.startswith(b"--- "):
                old = raw[4:].decode("utf-8", "replace").rstrip("\n\t").strip('"')
            elif raw.startswith(b"+++ "):
                new = raw[4:].decode("utf-8", "replace").rstrip("\n\t").strip('"')
                path = new[2:] if new != "/dev/null" else None
                if path:
                    commit["files"][path] = []
                    if old == "/dev/null":
                        commit["born"].add(path)
                    elif old[2:] != path:
                        commit["was"][old[2:]] = path
    finally:
        child.kill()
        child.stdout.close()
        child.wait()
    return distinct(commits), False


def distinct(commits):
    """Rebased and cherry-picked branches hold the same commit twice; keep one."""
    seen, out = set(), []
    for c in commits:
        key = (c["subject"], tuple(sorted((p, sum(h[1] + h[3] for h in hunks)) for p, hunks in c["files"].items())))
        if key not in seen:
            seen.add(key)
            out.append(c)
    return out


def overlaps(fix, earlier):
    """Did the fix touch lines the earlier commit had just written? Both are numbered in the version between them."""
    return any(a <= d + max(e, 1) - 1 and a + max(b, 1) - 1 >= d for a, b, _, _ in fix for _, _, d, e in earlier if e)


def fixed_after(repo, commits):
    """[(path, [(fix commit, commit it corrected)], times changed)], most repeated first."""
    last, found, touched = {}, {}, Counter()
    for c in reversed(commits):
        for old, new in c["was"].items():
            for book in (last, found, touched):
                if old in book:
                    book[new] = book.pop(old)
        is_fix = FIX.search(c["subject"]) and not c["subject"].lower().startswith("revert")
        for path, hunks in c["files"].items():
            if not relevant(path) or TEST.search(path) or PurePosixPath(path).suffix in CONFIG:
                continue
            touched[path] += 1
            before = last.get(path)
            if is_fix and before and path not in before["born"] and before["subject"] != c["subject"] and len(c["files"]) <= 25 and c["at"] - before["at"] < SOON and overlaps(hunks, before["files"].get(path, before["files"].get(c["was"].get(path), []))):
                found.setdefault(path, []).append((c, before))
            last[path] = c
    rows = [(p, pairs, touched[p]) for p, pairs in found.items() if repo.has(p) and len(pairs) > 1]
    return sorted(rows, key=lambda r: (-len(r[1]), r[2], r[0]))


def reverts(commits):
    return [c for c in commits if "This reverts commit" in c["body"] or re.match(r"(revert|roll ?back)\b", c["subject"], re.I)]


def stem(path):
    name = TWIN.sub("", PurePosixPath(path).stem)
    return PurePosixPath(path).parent.name if name.lower() in PLAIN else name


def together(repo, commits):
    """[(file, companion, times together, times file changed, whether either names the other)]."""
    single, pairs, sets, days = Counter(), Counter(), [], {}
    renamed = {}
    for c in commits:  # newest first, so older names map onto today's
        files = {renamed.get(p, p) for p in c["files"]}
        for old, new in c["was"].items():
            renamed[old] = renamed.get(new, new)
        born = {renamed.get(p, p) for p in c["born"]}
        files = {p for p in files if relevant(p) and not TEST.search(p) and p not in born and repo.has(p)}
        if 1 <= len(files) <= 15:
            sets.append(files)
            single.update(files)
            for pair in combinations(sorted(files), 2):
                pairs[pair] += 1
                days.setdefault(pair, set()).add(c["at"] // 86400)
    rows = []
    for (a, b), n in pairs.items():
        if single[b] < single[a]:
            a, b = b, a
        share, usual = n / single[a], single[b] / len(sets)
        # In a small repo everything is common, so a pair that hardly ever appears apart counts too.
        only_each_other = n / (single[a] + single[b] - n) >= 0.8 and usual < 0.6
        if n < 4 or len(days[tuple(sorted((a, b)))]) < 3 or share < 0.75 or (share < 2.5 * usual and not only_each_other) or stem(a).lower() == stem(b).lower():
            continue
        named = any(len(stem(x)) > 2 and re.search(r"(?<![A-Za-z])" + re.escape(stem(x)) + r"(?![A-Za-z])", repo.text(y)) for x, y in ((a, b), (b, a)))
        rows.append((a, b, n, single[a], named))
    return sorted(rows, key=lambda r: (r[4], -r[2] * r[2] / r[3], r[0]))


def groups(rows):
    """Merge pairs that share a file, so three locale files are one line and not three."""
    out = []
    for a, b, n, of, named in rows:
        for g in out:
            if g["named"] == named and (a in g["files"] or b in g["files"]):
                g["files"].update({a: None, b: None})
                g["least"] = min(g["least"], (n, of), key=lambda x: x[0] / x[1])
                break
        else:
            out.append({"files": dict.fromkeys((a, b)), "least": (n, of), "named": named})
    return out


def convention(commits):
    """One line on how commit subjects are written."""
    subjects = [c["subject"] for c in commits if not c["subject"].startswith(("Merge", "Revert"))][:300]
    if len(subjects) < 5:
        return None
    share = lambda test: sum(bool(test(s)) for s in subjects) / len(subjects)
    kinds = [re.match(r"(\w+)(\([^)]+\))?!?: ", s) for s in subjects]
    said = []
    typed = sum(m is not None for m in kinds) / len(subjects)
    if typed > 0.6:
        common = [k for k, _ in Counter(m[1] for m in kinds if m).most_common(5)]
        scoped = sum(bool(m and m[2]) for m in kinds) / len(subjects)
        said.append(f"{typed:.0%} are type: subject ({', '.join(common)}){', most with a scope' if scoped > 0.5 else ''}")
    else:
        said.append("plain sentences" + (", capitalised" if share(lambda s: s[:1].isupper()) > 0.8 else ", lower case" if share(lambda s: s[:1].islower()) > 0.8 else ""))
    ticket = Counter(m[1] for s in subjects for m in [re.search(r"\b([A-Z]{2,8})-\d+\b", s)] if m).most_common(1)
    if ticket and ticket[0][1] / len(subjects) > 0.4:
        said.append(f"most name a {ticket[0][0]}-123 ticket")
    if share(lambda s: re.search(r"\(#\d+\)$", s)) > 0.4:
        said.append("squash-merged through pull requests")
    said.append(f"about {round(statistics.median(map(len, subjects)))} characters")
    return ", ".join(said)
