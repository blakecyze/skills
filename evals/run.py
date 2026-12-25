#!/usr/bin/env python3
"""Run each case with and without its skill, then grade the finished files with code.

  python3 evals/run.py                          every case, both arms, 3 runs
  python3 evals/run.py motion tests --runs 5    some cases
  python3 evals/run.py --arm old=/path/to/old/plugins   add an arm that loads plugins from another folder
  python3 evals/run.py --triggers               does the right skill fire for each prompt in triggers.json?

A case is a folder: case.json (plugin, skill, prompt), files/ (copied to a fresh temp folder), and grade.py or grade.mjs, which is
run with the finished folder as its argument and prints {"score": 0..1, "detail": {...}}. Agents never see the grader.
Needs the claude CLI. Every run spends tokens on your own account.
"""

import argparse
import json
import os
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGINS = HERE.parent / "skills"
BLOCKED = ["Bash(git push *)", "Bash(npm publish *)", "Bash(sudo *)", "WebFetch", "WebSearch", "Agent", "Workflow"]


def ask(prompt, cwd, model, plugins, timeout, stop_on_skill=False):
    command = ["claude", "-p", prompt, "--model", model, "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence",
               "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits",
               "--allowedTools", "Bash", "Read", "Edit", "Write", "Glob", "Grep", "Skill", "--disallowedTools", *BLOCKED]
    for plugin in plugins:
        command += ["--plugin-dir", str(plugin)]
    started = time.time()
    child = subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True)
    seen = {"skills": [], "answer": "", "cost": 0, "turns": 0, "tools": 0, "error": None}

    def end(*_):
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):  # already gone; macOS reports EPERM
            pass

    timer = threading.Timer(timeout, lambda: (seen.update(error="timed out"), end()))
    timer.start()
    try:
        for line in child.stdout:
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            for block in (event.get("message") or {}).get("content") or [] if event.get("type") == "assistant" else []:
                if block.get("type") == "tool_use":
                    seen["tools"] += 1
                    if block["name"] == "Skill":
                        seen["skills"].append(block["input"].get("skill", "").split(":")[-1])
                    if stop_on_skill and (seen["skills"] or seen["tools"] >= 4):
                        end()
            if event.get("type") == "result":
                seen.update(answer=event.get("result") or "", cost=event.get("total_cost_usd", 0), turns=event.get("num_turns", 0),
                            output=(event.get("usage") or {}).get("output_tokens", 0), error=event.get("subtype") if event.get("is_error") else None)
    finally:
        timer.cancel()
        end()
        child.wait()
    seen["seconds"] = round(time.time() - started)
    return seen


def attempt(case, arm, plugins, run, args):
    spec = json.loads((case / "case.json").read_text())
    work = Path(tempfile.mkdtemp(prefix=f"eval-{case.name}-"))
    project = work / "project"
    server = None
    try:
        shutil.copytree(case / "files", project)
        env = {**os.environ, "GIT_AUTHOR_NAME": "dev", "GIT_AUTHOR_EMAIL": "dev@example.com", "GIT_COMMITTER_NAME": "dev", "GIT_COMMITTER_EMAIL": "dev@example.com"}
        port = str(20000 + (zlib.crc32(f"{case.name}{arm}{run}".encode()) % 20000))
        if (case / "setup.sh").exists():
            subprocess.run(["bash", str(case / "setup.sh"), port], cwd=project, check=True, capture_output=True, env=env)
        if spec.get("serve"):
            server = subprocess.Popen(["python3", "-m", "http.server", port, "--bind", "127.0.0.1"], cwd=project / spec["serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        prompt = spec["prompt"].replace("{port}", port)
        # The agent gets a copy, so it cannot wander from the plugin folder into the graders.
        loaded = [Path(shutil.copytree(plugins / spec["plugin"], work / spec["plugin"]))] if plugins and (plugins / spec["plugin"]).exists() else []
        result = ask(prompt, project, args.model, loaded, spec.get("timeout", 900))
        (work / "answer.txt").write_text(result["answer"])
        grader = ["node", str(case / "grade.mjs")] if (case / "grade.mjs").exists() else [sys.executable, str(case / "grade.py")]
        graded = subprocess.run([*grader, str(project), str(work / "answer.txt"), port], capture_output=True, text=True, timeout=400)
        try:
            grade = json.loads(graded.stdout.strip().splitlines()[-1])
        except (IndexError, json.JSONDecodeError):
            grade = {"score": None, "detail": f"grader failed: {graded.stderr[-400:]}"}
        record = {"case": case.name, "arm": arm, "run": run, "fired": spec["skill"] in result["skills"], **grade, **result}
        if args.keep:
            kept = Path(args.keep) / f"{case.name}-{arm}-{run}"
            shutil.rmtree(kept, ignore_errors=True)
            shutil.copytree(project, kept, symlinks=True)
            (kept / "_answer.txt").write_text(result["answer"])
        score = "none" if record["score"] is None else f"{record['score']:.2f}"
        print(f"  {case.name:<14} {arm:<7} run {run + 1}  score {score}  ${record['cost']:.2f}  {record['seconds']}s  {'skill used' if record['fired'] else ''}{record['error'] or ''}", flush=True)
        return record
    finally:
        if server:
            server.kill()
        shutil.rmtree(work, ignore_errors=True)


def triggers(args):
    prompts = json.loads((HERE / "triggers.json").read_text())
    plugins = [p for p in sorted(PLUGINS.iterdir()) if (p / ".claude-plugin").exists()]

    def one(item):
        with tempfile.TemporaryDirectory() as temp:
            # "This page" and "this module" mean nothing in an empty folder.
            project = Path(shutil.copytree(HERE / "small-project", Path(temp) / "notes-app"))
            for command in (["init", "-q"], ["add", "-A"], ["-c", "user.name=dev", "-c", "user.email=dev@example.com", "commit", "-qm", "Search notes by tag"]):
                subprocess.run(["git", *command], cwd=project, check=True)
            fired = ask(item["say"], project, args.model, plugins, 120, stop_on_skill=True)["skills"]
        got = fired[0] if fired else None
        want = item["expect"]
        ok = got in want if isinstance(want, list) else got == want
        print(f"  {'ok  ' if ok else 'MISS'} wanted {want or 'none'}, got {got or 'none'}: {item['say'][:90]}", flush=True)
        return ok

    with ThreadPoolExecutor(args.jobs) as pool:
        results = list(pool.map(one, prompts))
    print(f"\n{sum(results)} of {len(results)} prompts chose the right skill")
    return 0 if all(results) else 4


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("cases", nargs="*")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--model", default="sonnet")
    parser.add_argument("--jobs", type=int, default=4)
    parser.add_argument("--arm", action="append", default=[], metavar="NAME=FOLDER")
    parser.add_argument("--only", help="comma-separated arms to run: without, with, or an --arm name")
    parser.add_argument("--keep", help="copy finished projects here")
    parser.add_argument("--out", default=str(HERE / "results.json"))
    parser.add_argument("--triggers", action="store_true")
    args = parser.parse_args()
    if args.triggers:
        return triggers(args)

    cases = [c for c in sorted((HERE / "cases").iterdir()) if (c / "case.json").exists() and (not args.cases or c.name in args.cases)]
    if not cases:
        sys.exit("No such case. Cases: " + ", ".join(sorted(c.name for c in (HERE / "cases").iterdir())))
    arms = {"without": None, "with": PLUGINS, **{a.split("=")[0]: Path(a.split("=", 1)[1]).resolve() for a in args.arm}}
    if args.only:
        arms = {k: v for k, v in arms.items() if k in args.only.split(",")}
    jobs = [(c, name, plugins, r) for c in cases for r in range(args.runs) for name, plugins in arms.items()]
    print(f"{len(jobs)} runs on {args.model}")
    with ThreadPoolExecutor(args.jobs) as pool:
        records = list(pool.map(lambda j: attempt(*j, args), jobs))

    out = Path(args.out)
    earlier = json.loads(out.read_text())["records"] if out.exists() else []
    redone = {(r["case"], r["arm"]) for r in records}
    records += [r for r in earlier if (r["case"], r["arm"]) not in redone]
    for r in records:
        r.pop("answer", None)
    records.sort(key=lambda r: (r["case"], r["arm"], r["run"]))
    out.write_text(json.dumps({"model": args.model, "date": time.strftime("%Y-%m-%d"), "records": records}, indent=1) + "\n")
    print()
    for case in sorted({r["case"] for r in records}):
        for arm in ("without", *[a for a in arms if a not in ("without", "with")], "with"):
            rows = [r for r in records if r["case"] == case and r["arm"] == arm and r["score"] is not None]
            if rows:
                scores = [r["score"] for r in rows]
                print(f"{case:<14} {arm:<8} median {statistics.median(scores):.2f}  range {min(scores):.2f} to {max(scores):.2f}  n={len(rows)}  ${statistics.mean(r['cost'] for r in rows):.2f} a run  {statistics.mean(r['seconds'] for r in rows):.0f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
