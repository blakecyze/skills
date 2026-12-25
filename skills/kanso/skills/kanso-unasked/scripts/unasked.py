#!/usr/bin/env python3
"""Compare what was asked with what changed, show it, and undo the parts nobody asked for.

  unasked.py collect [--base REF]    number every changed hunk
  unasked.py show h3                 print one hunk in full
  unasked.py render ITEMS.json       check the classification, write the report
  unasked.py cut 2 3                 reverse those items in the working tree, saving an undo patch
  unasked.py undo                    put back the last cut

Cut refuses if a file it touches was edited since collect, and undo if it was edited since the cut.

Files live in the repo's git directory, or a temp folder if that is protected, so nothing here appears in a diff. Python 3.9+ and git only.
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import webbrowser
from pathlib import Path

LOCKFILE = re.compile(r"(^|/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock|go\.sum|Podfile\.lock|pubspec\.lock)$")
HUNK = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")
KINDS = {"removed": 0, "behaviour": 1, "added": 2, "drive-by": 3, "decision": 4}
IMPACTS = {"high": 0, "med": 1, "low": 2}
PRINT_LIMIT = 1500
TEMPLATE = Path(__file__).with_name("report.html")


def run(*args, check=True, ok=(0,)):
    done = subprocess.run(args, cwd=ROOT, capture_output=True)
    if check and done.returncode not in ok:
        sys.exit(f"{' '.join(args[:3])} failed: {done.stderr.decode(errors='replace').strip()}")
    return done.stdout.decode(errors="surrogateescape")


top = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
if top.returncode:
    sys.exit("unasked needs a git repository")
ROOT = Path(top.stdout.strip())


def writable_store():
    """The git directory keeps this out of every diff. Sandboxes that protect it get a temp folder per repo."""
    store = Path(run("git", "rev-parse", "--absolute-git-dir").strip()) / "unasked"
    try:
        store.mkdir(exist_ok=True)
        (store / ".probe").touch()
        (store / ".probe").unlink()
    except OSError:
        store = Path(tempfile.gettempdir()) / ("unasked-" + hashlib.sha1(str(ROOT).encode()).hexdigest()[:12])
        store.mkdir(mode=0o700, exist_ok=True)
        # Anyone can pre-create this name in a shared temp folder, and cut applies the patches it finds there.
        if store.is_symlink() or (hasattr(os, "getuid") and store.stat().st_uid != os.getuid()):
            sys.exit(f"{store} belongs to someone else, so it cannot be trusted. Nothing was read or changed.")
    return store


STORE = writable_store()
# Fixed options, so no user or repo config can change the patch shape that a cut replays.
DIFF_OPTIONS = ("--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--binary", "-U1", "--inter-hunk-context=0", "--src-prefix=a/", "--dst-prefix=b/")
GIT_DIFF = ("git", "-c", "core.quotepath=off", "-c", "core.fsmonitor=false", "diff", *DIFF_OPTIONS)


def resolve_base(requested):
    if requested:
        return requested, run("git", "rev-parse", requested + "^{commit}").strip()
    head = run("git", "rev-parse", "--verify", "-q", "HEAD", check=False).strip()
    if not head:
        return "(no commits)", run("git", "hash-object", "-t", "tree", "/dev/null").strip()
    origin = run("git", "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD", check=False).strip()
    for ref in filter(None, (origin, "origin/main", "main", "origin/master", "master")):
        base = run("git", "merge-base", "HEAD", ref, check=False).strip()
        if base:
            return ref, base
    return "HEAD", head


def parse_sections(text):
    """Split a diff into file sections: header lines plus hunks, keeping raw text so a cut can replay it."""
    sections, current, hunk = [], None, None
    for line in text.split("\n"):
        if line.startswith("diff --git ") or line.startswith("diff --no-index"):
            current = {"header": [line], "hunks": [], "path": None, "raw": [line]}
            sections.append(current)
            hunk = None
            continue
        if current is None:
            continue
        current["raw"].append(line)
        match = HUNK.match(line)
        if match:
            hunk = {"old": int(match[1]), "new": int(match[2]), "lines": []}
            current["hunks"].append(hunk)
        elif hunk is not None:
            if line[:1] in (" ", "+", "-", "\\"):
                hunk["lines"].append(line)
        else:
            current["header"].append(line)
    for section in sections:
        # A binary patch ends at a blank line, and git apply needs it.
        raw = "\n".join(section["raw"]).rstrip("\n")
        section["raw"] = raw + ("\n\n" if "GIT binary patch" in raw else "\n")
        for line in section["header"]:
            if line.startswith("+++ ") and line[4:] != "/dev/null":
                section["path"] = line[4:].split("\t")[0].removeprefix("b/")
            elif line.startswith("--- ") and line[4:] != "/dev/null" and not section["path"]:
                section["path"] = line[4:].split("\t")[0].removeprefix("a/")
        if not section["path"]:
            match = re.match(r"diff --git a/(.*) b/\1$", section["header"][0])
            section["path"] = match[1] if match else section["header"][0].split(" b/")[-1]
        section["new_file"] = any(h.startswith("new file mode") or h == "--- /dev/null" for h in section["header"])
    return sections


def real_path(path):
    """Git wraps awkward names in quotes and escapes them. Undo that to reach the file."""
    if not path.startswith('"'):
        return path
    raw = path[1:-1].encode("utf-8", "surrogateescape").decode("unicode_escape").encode("latin-1")
    return re.sub(r"^[ab]/", "", raw.decode("utf-8", "surrogateescape"))


def fingerprint(path):
    """What the file holds now. git apply slides a patch to the nearest match, so in repeated code a moved file means a wrong cut."""
    target = ROOT / real_path(path)
    if target.is_symlink():
        data = os.fsencode(os.readlink(target))
    elif target.is_file():
        data = target.read_bytes()
    else:
        return None
    return hashlib.sha1(data).hexdigest()


def numbered(hunk):
    """Yield (new-file line number or None, line)."""
    new = hunk["new"]
    for line in hunk["lines"]:
        if line.startswith("-") or line.startswith("\\"):
            yield None, line
        else:
            yield new, line
            new += 1


def cmd_collect(args):
    label, base = resolve_base(args.base)
    text = run(*GIT_DIFF, base)
    for path in filter(None, run("git", "ls-files", "-o", "--exclude-standard", "-z").split("\0")):
        text += run(*GIT_DIFF, "--no-index", "--", "/dev/null", path, ok=(0, 1))
    sections = parse_sections(text)
    hunks, count = [], 0
    for index, section in enumerate(sections):
        parts = section["hunks"] or [None]
        for part in parts:
            count += 1
            added = sum(l.startswith("+") for l in part["lines"]) if part else 0
            removed = sum(l.startswith("-") for l in part["lines"]) if part else 0
            hunks.append({"id": f"h{count}", "section": index, "path": section["path"], "added": added, "removed": removed, "old": part["old"] if part else 0, "new": part["new"] if part else 0, "lines": part["lines"] if part else [], "whole_file": part is None, "noise": bool(LOCKFILE.search(section["path"])), "mode_change": bool(part) and any(h.startswith("new mode") for h in section["header"])})
    state = {"id": os.urandom(8).hex(), "files": {s["path"]: fingerprint(s["path"]) for s in sections}, "base": base, "base_label": label, "branch": run("git", "branch", "--show-current").strip() or "(detached)", "sections": [{"path": s["path"], "header": s["header"], "raw": s["raw"], "new_file": s["new_file"]} for s in sections], "hunks": hunks}
    (STORE / "hunks.json").write_text(json.dumps(state, ensure_ascii=True), encoding="utf-8")
    # Item numbers point at hunk ids, which have just changed.
    (STORE / "items.json").unlink(missing_ok=True)
    total = sum(h["added"] + h["removed"] for h in hunks if not h["noise"])
    print(f"base {base[:8]} ({label}) on {state['branch']}: {len(sections)} files, {len(hunks)} hunks, {total} changed lines")
    if not hunks:
        print("No changes against this base. Pass --base REF to compare with something else.")
        return
    long_form = sum(len(h["lines"]) for h in hunks) <= PRINT_LIMIT
    for hunk in hunks:
        print(f"\n{hunk['id']} {hunk['path']} +{hunk['added']} -{hunk['removed']}" + (" (whole file: binary, mode, or empty)" if hunk["whole_file"] else "") + (" (lockfile: not counted)" if hunk["noise"] else "") + (" (file mode also changed; a cut leaves that alone)" if hunk["mode_change"] else ""))
        if hunk["noise"]:
            continue
        print_hunk(hunk, None if long_form else 30)


def print_hunk(hunk, limit):
    rows = list(numbered(hunk))
    for number, line in rows[:limit]:
        print(f"{number or '':>5} {line}")
    if limit and len(rows) > limit:
        print(f"      ... {len(rows) - limit} more lines: unasked.py show {hunk['id']}")


def load_state():
    path = STORE / "hunks.json"
    if not path.exists():
        sys.exit("Run collect first.")
    return json.loads(path.read_text(encoding="utf-8"))


def cmd_show(args):
    state = load_state()
    by_id = {h["id"]: h for h in state["hunks"]}
    for hunk_id in args.hunks:
        if hunk_id not in by_id:
            sys.exit(f"no hunk {hunk_id}")
        print(f"{hunk_id} {by_id[hunk_id]['path']}")
        print_hunk(by_id[hunk_id], None)


def parse_ref(ref, by_id, errors):
    """'h3' or 'h3:17-21' (new-file lines) -> (hunk, set of line positions it selects)."""
    match = re.fullmatch(r"(h\d+)(?::(\d+)(?:-(\d+))?)?", ref)
    if not match or match[1] not in by_id:
        errors.append(f"unknown hunk reference: {ref}")
        return None, set()
    hunk = by_id[match[1]]
    if match[2] is None:
        return hunk, set(range(len(hunk["lines"])))
    low, high = int(match[2]), int(match[3] or match[2])
    rows = list(numbered(hunk))
    chosen = {i for i, (number, line) in enumerate(rows) if number and low <= number <= high and line.startswith("+")}
    if not chosen:
        errors.append(f"{ref} selects no added lines")
        return hunk, chosen
    # A removal directly above a selected addition is what that addition replaced.
    for i in sorted(chosen):
        j = i - 1
        while j >= 0 and rows[j][1].startswith(("-", "\\")):
            chosen.add(j)
            j -= 1
    return hunk, chosen


def changed_positions(hunk):
    return {i for i, line in enumerate(hunk["lines"]) if line.startswith(("+", "-"))}


def squeeze(text):
    return " ".join(text.split()).lower()


def classify(state, data):
    """Every changed line must be traced to the request or named as unasked. Returns claims or exits with every problem."""
    errors = []
    by_id = {h["id"]: h for h in state["hunks"]}
    asks = data.get("ask") or []
    if isinstance(asks, str):
        asks = [asks]
    if not any(a.strip() for a in asks):
        errors.append("ask: quote the user's own words")
    ask_text = squeeze(" ".join(asks))
    claims = {}

    def claim(refs, owner, overlay=False):
        for ref in refs:
            hunk, chosen = parse_ref(ref, by_id, errors)
            if hunk is None or overlay:
                continue
            for position in chosen & changed_positions(hunk) or ({-1} if hunk["whole_file"] else set()):
                existing = claims.get((hunk["id"], position))
                if existing and existing != owner:
                    errors.append(f"{ref}: claimed twice ({existing} and {owner})")
                claims[(hunk["id"], position)] = owner

    for entry in data.get("asked") or []:
        kind = entry.get("kind", "asked")
        if kind not in ("asked", "needed"):
            errors.append(f"asked entry {entry.get('hunks')}: kind must be asked or needed")
        quote = entry.get("quote", "")
        if not quote or squeeze(quote) not in ask_text:
            errors.append(f"asked entry {entry.get('hunks')}: quote must be verbatim from ask, got {quote!r}")
        if kind == "needed" and not entry.get("because"):
            errors.append(f"needed entry {entry.get('hunks')}: say why the request fails without it")
        if not entry.get("hunks"):
            errors.append(f"asked entry {quote!r}: cite the hunks it covers")
        claim(entry.get("hunks") or [], kind)
    items = data.get("items") or []
    for index, item in enumerate(items):
        name = item.get("title") or f"item {index + 1}"
        for field in ("title", "why"):
            if not item.get(field):
                errors.append(f"{name}: {field} is required")
        if item.get("kind") not in KINDS:
            errors.append(f"{name}: kind must be one of {', '.join(KINDS)}")
        if item.get("impact") not in IMPACTS:
            errors.append(f"{name}: impact must be high, med, or low")
        if not item.get("hunks"):
            errors.append(f"{name}: cite the hunks it comes from")
        claim(item.get("hunks") or [], f"item:{index}", overlay=item.get("kind") == "decision")
    for hunk in state["hunks"]:
        if hunk["noise"]:
            continue
        positions = changed_positions(hunk) or {-1}
        loose = sorted(p for p in positions if (hunk["id"], p) not in claims)
        if loose:
            rows = list(numbered(hunk))
            lines = [rows[p][0] for p in loose if p >= 0 and rows[p][0]]
            where = f" (new lines {min(lines)}-{max(lines)})" if lines else ""
            errors.append(f"{hunk['id']} {hunk['path']}{where}: not classified. Trace it to a quote or name it as unasked")
    if errors:
        sys.exit("Fix the classification, then render again:\n- " + "\n- ".join(errors))
    return asks, items, claims


def evidence(state, refs):
    by_id = {h["id"]: h for h in state["hunks"]}
    shown = []
    for ref in refs:
        hunk, chosen = parse_ref(ref, by_id, [])
        rows = list(numbered(hunk))
        near = {i + step for i in chosen for step in (-1, 0, 1)}
        shown.append({"path": hunk["path"], "ref": ref, "rows": [{"n": n, "t": line[:400], "on": i in chosen} for i, (n, line) in enumerate(rows) if i in near] if rows else [{"n": None, "t": "(whole file: binary, mode, or empty)", "on": True}]})
    return shown


def cmd_render(args):
    state = load_state()
    data = json.loads(Path(args.items).read_text(encoding="utf-8"))
    asks, items, claims = classify(state, data)
    order = sorted(range(len(items)), key=lambda i: (KINDS[items[i]["kind"]] == KINDS["decision"], IMPACTS[items[i]["impact"]], KINDS[items[i]["kind"]]))
    numbers = {index: rank + 1 for rank, index in enumerate(order)}

    totals = {"asked": 0, "needed": 0, "unasked": 0}
    item_lines = {i: 0 for i in range(len(items))}
    files = {}
    for hunk in state["hunks"]:
        if hunk["noise"]:
            continue
        row = files.setdefault(hunk["path"], {"path": hunk["path"], "chunks": [], "unasked": 0, "total": 0})
        previous = None
        for position in sorted(changed_positions(hunk)) or [-1]:
            owner = claims[(hunk["id"], position)]
            if owner.startswith("item:"):
                index = int(owner[5:])
                cls, n = "unasked", numbers[index]
                item_lines[index] += 1
            else:
                cls, n = owner, None
            totals[cls] += 1
            row["total"] += 1
            row["unasked"] += cls == "unasked"
            if previous and previous["cls"] == cls and previous["item"] == n:
                previous["lines"] += 1
            else:
                previous = {"cls": cls, "item": n, "lines": 1}
                row["chunks"].append(previous)
    resolved = []
    for index in order:
        item = items[index]
        resolved.append({
            "n": numbers[index],
            "title": item["title"],
            "kind": item["kind"],
            "impact": item["impact"],
            "why": item["why"],
            "question": item.get("question", ""),
            "lines": item_lines[index],
            "hunks": item["hunks"],
            "cuttable": item["kind"] != "decision",
            "evidence": evidence(state, item["hunks"]),
        })
    report = {
        "ask": asks,
        "branch": state["branch"],
        "base": state["base_label"],
        "baseSha": state["base"][:8],
        "totals": totals,
        "files": sorted(files.values(), key=lambda f: (-f["unasked"], -f["total"])),
        "items": resolved,
        "asked": [{"kind": e.get("kind", "asked"), "quote": e["quote"], "because": e.get("because", ""), "hunks": e["hunks"], "paths": sorted({r.split(":")[0] for r in e["hunks"]})} for e in data.get("asked") or []],
    }
    by_id = {h["id"]: h["path"] for h in state["hunks"]}
    for entry in report["asked"]:
        entry["paths"] = sorted({by_id[h] for h in entry["paths"]})
    (STORE / "items.json").write_text(json.dumps(resolved, ensure_ascii=True), encoding="utf-8")
    total = sum(totals.values())
    if not resolved:
        print(f"Nothing unasked: all {total} changed lines trace to the request. No report written.")
        return
    payload = json.dumps(report, ensure_ascii=True).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    out = STORE / "report.html"
    out.write_text(TEMPLATE.read_text(encoding="utf-8").replace("/*DATA*/null", payload), encoding="utf-8")
    share = round(100 * totals["unasked"] / total) if total else 0
    print(f"{totals['unasked']} of {total} changed lines ({share}%) were not asked for. {totals['asked']} asked, {totals['needed']} needed.")
    for item in resolved:
        size = f"{item['lines']} lines" if item["cuttable"] else "inside requested work"
        print(f"{item['n']}. [{item['impact']}] {item['kind']}: {item['title']} ({size})")
    print(f"report: {out}")
    if not args.no_open:
        webbrowser.open(out.as_uri())


def live_cuts(state):
    """Records of the cuts made since this collect and not undone, oldest first."""
    records = [patch_record(path) for path in undo_patches()]
    return [record for record in records if record and record["id"] == state.get("id")]


def net(hunk, positions):
    """How many lines the file loses when these are cut."""
    return sum({"+": 1, "-": -1}.get(hunk["lines"][i][0], 0) for i in positions)


def patch_for(state, refs, gone):
    """Build a patch of the selected hunks, and say which lines it takes. Unselected additions become context, unselected removals vanish.

    `gone` holds the lines earlier cuts took. Line numbers have to be exact, or git apply would settle on the nearest lookalike."""
    by_id = {h["id"]: h for h in state["hunks"]}
    errors = []
    selected = {}
    for ref in refs:
        hunk, chosen = parse_ref(ref, by_id, errors)
        if hunk:
            selected.setdefault(hunk["id"], set()).update(chosen)
    if errors:
        sys.exit("\n".join(errors))
    for hunk_id, chosen in selected.items():
        if chosen & changed_positions(by_id[hunk_id]) & gone.get(hunk_id, set()):
            sys.exit(f"{hunk_id} was already cut, at least in part. Nothing more was cut.")
    out = []
    for index, section in enumerate(state["sections"]):
        hunks = [h for h in state["hunks"] if h["section"] == index and h["id"] in selected]
        if not hunks:
            continue
        if any(line.startswith("index ") and "160000" in line for line in section["header"]):
            sys.exit(f"{section['path']} is a submodule. Change it by hand; nothing was cut.")
        whole = all(selected[h["id"]] >= changed_positions(h) for h in hunks) and len(hunks) == sum(h["section"] == index for h in state["hunks"])
        if hunks[0]["whole_file"] or (whole and section["new_file"]):
            out.append(section["raw"])
            continue
        header = [line for line in section["header"] if not line.startswith(("old mode", "new mode"))]
        if section["new_file"] and not selected[hunks[0]["id"]] | gone.get(hunks[0]["id"], set()) >= changed_positions(hunks[0]):
            # Only part of a new file is going, so the file itself stays: patch it as a modification.
            path = section["path"]
            header = [header[0], f"--- a/{path}", f"+++ b/{path}"]
        out.append("\n".join(header) + "\n")
        earlier = taken = 0
        for hunk in (h for h in state["hunks"] if h["section"] == index):
            before = gone.get(hunk["id"], set())
            start = hunk["new"] - earlier
            earlier += net(hunk, before)
            if hunk["id"] not in selected:
                continue
            chosen = selected[hunk["id"]]
            if not chosen >= changed_positions(hunk) and any(line.startswith("\\") for line in hunk["lines"]):
                sys.exit(f"{hunk['id']} changes a missing final newline, so it can only be cut whole. Change it by hand; nothing was cut.")
            body, previous_kept = [], True
            for i, line in enumerate(hunk["lines"]):
                if line.startswith("\\"):
                    if previous_kept:
                        body.append(line)
                elif i in before:
                    previous_kept = line.startswith("-")
                    if previous_kept:
                        body.append(" " + line[1:])
                elif line.startswith("+") and i not in chosen:
                    body.append(" " + line[1:])
                    previous_kept = True
                elif line.startswith("-") and i not in chosen:
                    previous_kept = False
                else:
                    body.append(line)
                    previous_kept = True
            old = sum(not l.startswith(("+", "\\")) for l in body)
            new = sum(not l.startswith(("-", "\\")) for l in body)
            # An empty side sits at line 0, and the other side then starts at line 1.
            old_start = (start - taken or 1) if old else 0
            out.append(f"@@ -{old_start},{old} +{start if new else 0},{new} @@\n" + "\n".join(body) + "\n")
            taken += net(hunk, chosen)
    return "".join(out), {h: sorted(chosen & changed_positions(by_id[h])) for h, chosen in selected.items()}


def undo_patches():
    return sorted((STORE / "undo").glob("*.patch"), key=lambda p: p.stat().st_mtime_ns)


def patch_record(patch_path):
    """The first line of an undo patch, which git apply skips: what was cut, and what each file held afterwards."""
    with patch_path.open(encoding="utf-8", errors="surrogateescape") as lines:
        first = lines.readline()
    return json.loads(first) if first.startswith("{") else None


def apply_patch(patch_path, reverse):
    flags = ["--recount", "--whitespace=nowarn"] + (["-R"] if reverse else [])
    check = subprocess.run(["git", "apply", "--check", *flags, str(patch_path)], cwd=ROOT, capture_output=True, text=True)
    if check.returncode:
        return check.stderr.strip()
    subprocess.run(["git", "apply", *flags, str(patch_path)], cwd=ROOT, check=True, capture_output=True)
    return ""


def cmd_cut(args):
    state = load_state()
    path = STORE / "items.json"
    if not path.exists():
        sys.exit("Run render first: hunks were renumbered, so earlier item numbers no longer apply.")
    items = {str(item["n"]): item for item in json.loads(path.read_text(encoding="utf-8"))}
    refs = []
    for number in args.items:
        if number not in items:
            sys.exit(f"no item {number}")
        if not items[number]["cuttable"]:
            sys.exit(f"item {number} is a decision inside requested work. Change it by hand; nothing was cut.")
        refs += items[number]["hunks"]
    cuts = live_cuts(state)
    gone, expected = {}, dict(state.get("files", {}))
    for record in cuts:
        expected.update(record["after"])
        for hunk_id, positions in record["cut"].items():
            gone.setdefault(hunk_id, set()).update(positions)
    patch, taken = patch_for(state, refs, gone)
    paths = sorted({h["path"] for h in state["hunks"] if h["id"] in taken})
    before = {path: fingerprint(path) for path in paths}
    moved = [real_path(path) for path in paths if path not in expected or before[path] != expected[path]]
    if moved:
        sys.exit(f"Nothing was cut: {', '.join(moved)} changed since collect, so a cut could land on the wrong lines. Collect and classify again.")
    undo_dir = STORE / "undo"
    undo_dir.mkdir(exist_ok=True)
    undo = undo_dir / f"{time.strftime('%Y%m%d-%H%M%S')}-{'-'.join(args.items)}.patch"
    undo.write_text(patch, errors="surrogateescape", encoding="utf-8")
    failure = apply_patch(undo, reverse=True)
    if failure:
        undo.unlink()
        sys.exit(f"Nothing was cut: those lines no longer match, so collect and classify again.\n{failure}")
    record = {"id": state["id"], "cut": taken, "after": {path: fingerprint(path) for path in paths}}
    undo.write_text(json.dumps(record, ensure_ascii=True) + "\n" + patch, errors="surrogateescape", encoding="utf-8")
    print(f"cut {', '.join(args.items)}. Uncommitted in the working tree; history untouched.")
    print(f"undo patch: {undo}")
    names = ("git", "-c", "core.fsmonitor=false", "diff", "--name-only", "-z")
    staged, unstaged = (set(run(*names, *extra).split("\0")) for extra in (("--cached",), ()))
    behind = sorted({real_path(path) for path in paths} & staged & unstaged)
    if behind:
        print(f"Staged versions were left alone, so a plain commit may still include what was cut: {', '.join(behind)}. Run git add on them before committing.")


def cmd_undo(args):
    patches = undo_patches()
    if not patches:
        sys.exit("Nothing to undo.")
    record = patch_record(patches[-1])
    if not record:
        sys.exit(f"Could not undo: {patches[-1]} has no record of the files it came from, so it could land on the wrong lines. Read it and put the lines back by hand.")
    moved = [real_path(path) for path, was in record["after"].items() if fingerprint(path) != was]
    if moved:
        sys.exit(f"Could not undo: {', '.join(moved)} changed since the cut, so it could land on the wrong lines. Put them back by hand from {patches[-1]}")
    failure = apply_patch(patches[-1], reverse=False)
    if failure:
        sys.exit(f"Could not undo, because those lines have changed since. Patch kept at {patches[-1]}.\n{failure}")
    patches[-1].rename(patches[-1].with_suffix(".restored"))
    print(f"restored from {patches[-1].name}")


def main():
    sys.stdout.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    collect = commands.add_parser("collect")
    collect.add_argument("--base")
    show = commands.add_parser("show")
    show.add_argument("hunks", nargs="+")
    render = commands.add_parser("render")
    render.add_argument("items")
    render.add_argument("--no-open", action="store_true")
    cut = commands.add_parser("cut")
    cut.add_argument("items", nargs="+")
    commands.add_parser("undo")
    args = parser.parse_args()
    {"collect": cmd_collect, "show": cmd_show, "render": cmd_render, "cut": cmd_cut, "undo": cmd_undo}[args.command](args)


if __name__ == "__main__":
    main()
