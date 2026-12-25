#!/usr/bin/env python3
"""context: what a repo already proves, and whether its agent instructions are true. Read-only.

  python3 context.py facts [--root DIR] [--commits N]   commands, versions, boundaries and traps found in the repo and its history
  python3 context.py check [FILE ...] [--root DIR] [--all]   test AGENTS.md, CLAUDE.md and rule files against the repo

facts   reads manifests, lockfiles, CI, generated-file markers and the last N commits (default 1500).
check   with no FILE, finds every context file. "Wrong" lines contradict the repo, "Cut" lines cost tokens on every
        turn for nothing, "Consider" lines need judgement. --all prints every finding.

Exit 0 clean, 1 failed to run, 2 bad command, 4 problems found (Wrong or Cut)."""

import argparse
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

sys.dont_write_bytecode = True  # never leave __pycache__ in a skill folder
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python3 -I leaves this out

import history  # noqa: E402
import repo as facts_of  # noqa: E402
from check import check, floor, ignored, readme_commands  # noqa: E402

NOTABLE = ["next", "react", "react-native", "expo", "vue", "nuxt", "svelte", "@sveltejs/kit", "astro", "solid-js", "@angular/core", "electron", "three", "tailwindcss", "typescript", "vite", "vitest", "jest", "@playwright/test", "prisma", "drizzle-orm", "zod", "express", "hono", "fastify", "eslint",
           "django", "flask", "fastapi", "pydantic", "sqlalchemy", "pytest", "axum", "tokio", "bevy", "flutter_bloc", "flutter_riverpod", "riverpod"]
RISKY = re.compile(r"(^|[:_-])(deploy|release|publish|ship|prod|production|push|reset|drop|seed|migrate|migration|remote|destroy|purge|submit)([:_-]|$)", re.I)
MAKES = re.compile(r"codegen|generate|build_runner|(^|[:_-])gen([:_-]|$)", re.I)
VERIFY = re.compile(r"\b(test|tests|lint|check|clippy|vet|analyze|typecheck|type-check|tsc|mypy|pyright|ruff|eslint|format|fmt|build|vitest|jest|pytest|playwright)\b", re.I)
SENDS = re.compile(r"\bdeploy|\bpublish\b|gh release|wrangler-action|amondnet/vercel|\brsync\b|flyctl|fastlane|docker push|testflight", re.I)
HOSTS = {"vercel.json": "Vercel", "netlify.toml": "Netlify", "wrangler.toml": "Cloudflare", "wrangler.json": "Cloudflare", "wrangler.jsonc": "Cloudflare", "fly.toml": "Fly", "render.yaml": "Render", "railway.json": "Railway", "firebase.json": "Firebase", "app.yaml": "App Engine",
         "Procfile": "Procfile", "Dockerfile": "Docker", "docker-compose.yml": "Compose", "Fastfile": "fastlane", "eas.json": "Expo EAS", "serverless.yml": "Serverless", "cdk.json": "AWS CDK", "CNAME": "GitHub Pages"}


def short(text, n):
    text = " ".join(str(text).split())
    return text if len(text) <= n else text[: n - 3].rstrip() + "..."


def some(items, n):
    items = list(items)
    return ", ".join(items[:n]) + (f" and {len(items) - n} more" if len(items) > n else "")


def gathered(paths):
    """a/b/x.ts + a/b/y.ts as a/b/{x.ts, y.ts}."""
    folders = {str(PurePosixPath(p).parent) for p in paths}
    return f"{folders.pop()}/{{{', '.join(PurePosixPath(p).name for p in paths)}}}" if len(folders) == 1 and "." not in folders else " + ".join(paths)


def commands(repo):
    """Lines describing how this repo is installed, run, tested and built, taken from its own files."""
    out = []
    scripts = facts_of.package_scripts(repo)
    for folder in list(scripts)[:6]:
        manager, where, _ = facts_of.package_manager(repo, folder)
        body = scripts[folder]
        if not body and folder:
            continue
        run = {"npm": "npm run", "bun": "bun run"}.get(manager, manager)
        if folder:
            out.append(f"in {folder} ({manager}): {some(sorted(body, key=lambda s: not VERIFY.search(s)), 8)}")
            continue
        out.append(f"{manager} install  ({where})")
        ranked = sorted(body.items(), key=lambda kv: (not re.match(r"(dev|start|build|test|lint|type|check|format)", kv[0]), 0))
        for name, text in ranked[:10]:
            watching = "   watches: never exits, so an agent hangs" if facts_of.WATCHES.search(text) and name.startswith(("test", "check", "lint", "type")) else ""
            out.append(f"{run} {name}  = {short(text, 72)}{watching}")
        if len(ranked) > 10:
            out.append(f"also: {some([n for n, _ in ranked[10:]], 14)}")
    if len(scripts) > 6:
        out.append(f"and {len(scripts) - 6} more packages: {some(list(scripts)[6:], 8)}")
    for kind in ("make", "just", "task"):
        for folder, (targets, _) in list(facts_of.recipes(repo, kind).items())[:3]:
            if targets:
                out.append(f"{kind}{f' (in {folder})' if folder else ''}: {some(sorted(targets), 16)}")
    if repo.has("pyproject.toml") or repo.has("requirements.txt"):
        data = facts_of.toml(repo.text("pyproject.toml"))
        tool = "uv" if repo.has("uv.lock") or "tool.uv" in data else "poetry" if repo.has("poetry.lock") or "tool.poetry" in data else "pdm" if repo.has("pdm.lock") else "pip"
        out.append({"uv": "uv sync, then uv run <command>  (uv)", "poetry": "poetry install, then poetry run <command>  (poetry)", "pdm": "pdm install, then pdm run <command>  (pdm)", "pip": "pip, from " + ("requirements.txt" if repo.has("requirements.txt") else "pyproject.toml")}[tool])
        tasks = [k for t in ("tool.poe.tasks", "tool.pdm.scripts", "tool.taskipy.tasks") for k in data.get(t, {})]
        if tasks:
            out.append(f"tasks: {some(tasks, 12)}")
        for f, name in (("tox.ini", "tox"), ("noxfile.py", "nox")):
            if repo.has(f):
                out.append(f"{name}  ({f})")
    if repo.has("Cargo.toml"):
        out.append("cargo" + ("  (workspace)" if "[workspace]" in repo.text("Cargo.toml") else ""))
    if repo.has("go.mod"):
        out.append("go, module " + (re.search(r"^module\s+(\S+)", repo.text("go.mod"), re.M) or ["", "?"])[1])
    if repo.has("pubspec.yaml"):
        tool = "flutter" if re.search(r"sdk:\s*flutter", repo.text("pubspec.yaml")) else "dart"
        out.append(f"{'fvm ' if repo.has('.fvmrc') else ''}{tool} pub get  (pubspec.yaml{', version pinned with fvm' if repo.has('.fvmrc') else ''})" + ("; build_runner generates code" if "build_runner" in repo.text("pubspec.yaml") else ""))
    if repo.has("project.yml") and "targets:" in repo.text("project.yml"):
        block = re.search(r"^schemes:\s*\n((?:[ \t]+.*\n|\n)*)", repo.text("project.yml") + "\n", re.M) or re.search(r"^targets:\s*\n((?:[ \t]+.*\n|\n)*)", repo.text("project.yml") + "\n", re.M)
        schemes = re.findall(r"^  (\w[\w .-]*):", block[1], re.M)
        out.append(f"xcodegen generate, then xcodebuild with scheme {some(schemes, 5)}")
    elif repo.has("Package.swift"):
        out.append("swift build, swift test  (Package.swift)")
    else:
        schemes = [PurePosixPath(f).stem for f in repo.files if f.endswith(".xcscheme")]
        if schemes:
            out.append(f"xcodebuild, shared schemes: {some(sorted(set(schemes)), 5)}")
    for f, line in (("Gemfile", "bundle install"), ("gradlew", "./gradlew"), ("pom.xml", "mvn"), ("mix.exs", "mix"), ("composer.json", "composer"), ("deno.json", "deno task: " + some(repo.json("deno.json").get("tasks") or {}, 10))):
        if repo.has(f):
            out.append(f"{line}  ({f})")
    return out


def disagreements(repo, runtimes):
    """Places where the repo contradicts itself, which is where an agent picks the wrong one."""
    out = []
    manager, where, locks = facts_of.package_manager(repo)
    if len({facts_of.LOCKS[l] for l in locks}) > 1:
        out.append(f"{len(locks)} lockfiles at the root ({', '.join(locks)}): which one is real?")
    by_name = {}
    for name, value, source in runtimes:
        if not re.search(r"[<>^~*|]", value):
            by_name.setdefault(name, {}).setdefault(value, source)
    for name, found in by_name.items():
        clean = {tuple(v.split(".")): f"{v} in {s}" for v, s in found.items()}
        if any(a[: min(len(a), len(b))] != b[: min(len(a), len(b))] for a in clean for b in clean):
            out.append(f"{name} version: {some(clean.values(), 4)}")
    out += readme_commands(repo)
    for folder, scripts in facts_of.package_scripts(repo).items():
        for name, body in scripts.items():
            for target in re.findall(r"(?:^|&&\s*|;\s*)(?:node|tsx|bun|python3?|sh|bash)\s+(?:--?[\w-]+\s+)*(\.?[\w./-]+\.(?:[cm]?[jt]s|py|sh))\b", body):
                if not (repo.root / folder / target).exists() and not ignored(repo, f"{folder}/{target}" if folder else target):
                    out.append(f"script {name} runs {target}, which does not exist")
    after = floor(sorted(facts_of.dependencies(repo).get("next", [""]))[0])
    if after and after[1][0] >= 16 and "next lint" in repo.json("package.json").get("scripts", {}).get("lint", ""):
        out.append("the lint script calls `next lint`, which Next.js 16 removed")
    held = [f for f in repo.git("ls-files", "-z").split("\0") if re.search(r"(^|/)\.env(\.(local|prod\w*|staging|dev\w*))?$", f)]
    if held:
        out.append(f"env files are committed: {some(held, 3)}")
    return out


def bundled_docs(repo):
    """Installed packages that carry documentation for their own version, which beats a model's memory of an older one."""
    out = []
    for name in facts_of.dependencies(repo):
        base = repo.root / "node_modules" / name
        for inside in ("AGENTS.md", "llms.txt", "dist/docs", "docs/llms.txt"):
            if (base / inside).exists():
                out.append(f"node_modules/{name}/{inside}")
                break
    return out


def facts(repo, limit):
    say = []

    def section(title, lines):
        lines = [l for l in lines if l]
        if lines:
            say.append(f"\n{title}")
            say.extend(f"  {l}" for l in lines)

    kinds = Counter(PurePosixPath(f).suffix[1:] for f in repo.files if PurePosixPath(f).suffix in facts_of.TEXT)
    commits, cut = history.read(repo, limit) if repo.is_git else ([], False)
    commits = [c for c in commits if "[bot]" not in c["who"]]
    day = lambda at: datetime.fromtimestamp(at, timezone.utc).strftime("%Y-%m-%d")
    span = f", {len(commits)}{' most recent' if cut or len(commits) >= limit else ''} commits by {len({c['who'] for c in commits})} from {day(commits[-1]['at'])} to {day(commits[0]['at'])}" if commits else ", no git history to read"
    say.append(f"{repo.root.name}: {len(repo.files)} files ({some([f'{n} {k}' for k, n in kinds.most_common(4)], 4)}){span}")

    existing = [f for f in repo.files if facts_of.CONTEXT.search(f)]
    section("Agent instructions now", [f"{some([f'{f} ({len(repo.text(f).splitlines())} lines)' for f in existing], 8)}. Run check." if existing else "none"])
    section("Commands, from the repo itself", commands(repo))

    steps, _ = facts_of.ci_steps(repo)
    gates = list(dict.fromkeys(c for _, c in steps if VERIFY.search(c) and not re.match(r"(echo|if|fi|curl|git|gh|npm (ci|install)|for|done|sudo|mkdir|cp|cat)\b", c)))
    automation = [f"CI runs: {short('; '.join(gates), 420)}"] if gates else []
    for f in [f for f in repo.files if re.match(r"\.github/workflows/[^/]+\.ya?ml$", f)]:
        body = repo.text(f)
        branch = re.search(r"push:\s*\n\s+branches:\s*(?:\[([^\]]+)\]|((?:\n?\s*-\s*\S+)+))", body)
        sends = next((l.strip(" -") for l in body.splitlines() if re.match(r"\s*(-\s+)?(uses|run|command):", l) and SENDS.search(l)), None) or next((c for w, c in steps if w == f and SENDS.search(c)), None)
        if branch and sends:
            names = re.sub(r"['\"]", "", branch[1] or ", ".join(re.findall(r"-\s*(\S+)", branch[2])))
            automation.append(f'a push to {names} deploys: {f} has "{short(sends, 60)}"')
    guards = facts_of.enforcers(repo)
    if guards:
        automation.append(f"already enforced, so never write it down: {', '.join(guards)}")
    section("Automation", automation)

    runtimes = facts_of.runtimes(repo)
    deps = facts_of.dependencies(repo)
    major = [f"{n} {short(sorted(deps[n])[0], 14)}" for n in NOTABLE if n in deps and re.search(r"\d", "".join(deps[n]))]
    section("Versions", [some(dict.fromkeys(f"{n} {v} ({w})" for n, v, w in runtimes), 6), some(major, 12)])
    docs = bundled_docs(repo)
    section("Docs that match the installed version (worth one pointer line)", [some(docs, 5)] if docs else [])

    made = facts_of.generated(repo)
    risky = [f"{folder + ': ' if folder else ''}{s}" for folder, body in facts_of.package_scripts(repo).items() for s in body if RISKY.search(s)]
    risky += [f"{kind} {t}" for kind in ("make", "just", "task") for targets, _ in facts_of.recipes(repo, kind).values() for t in sorted(targets) if RISKY.search(t)]
    makers = [s for body in facts_of.package_scripts(repo).values() for s in body if MAKES.search(s)]
    hosts = sorted({f"{HOSTS[f.rsplit('/', 1)[-1]]} ({f})" for f in repo.files if f.rsplit("/", 1)[-1] in HOSTS}, key=lambda h: h.count("/"))
    section("Boundary candidates", [
        f"generated or vendored: {some([f'{p} ({why})' for p, why in made.items()], 6)}" if made else "",
        f"rebuilt by running: {some(dict.fromkeys(makers), 5)}" if made and makers else "",
        f"migrations already applied somewhere? {some([f'{d} ({n})' for d, n in facts_of.migrations(repo).items()], 3)}" if facts_of.migrations(repo) else "",
        f"commands that may touch real systems: {some(dict.fromkeys(risky), 10)}" if risky else "",
        f"deploy config: {some(hosts, 5)}" if hosts else ""])
    section("The repo disagrees with itself", disagreements(repo, runtimes))

    if len(commits) >= 10:
        trouble = []
        for path, pairs, times in history.fixed_after(repo, commits)[:6]:
            fix, before = pairs[-1]
            trouble.append(f'{path}  {len(pairs)} of {times} changes. Latest: {fix["sha"]} "{short(fix["subject"], 60)}" corrected {before["sha"]} "{short(before["subject"], 45)}"')
        section("A fix rewrote lines the previous change had just written (within 3 days)", trouble)
        section("Reverted", [f'{c["sha"]} "{short(c["subject"], 90)}"' for c in history.reverts(commits)[:4]])
        linked = history.groups(history.together(repo, commits)[:40])
        silent = [g for g in linked if not g["named"]][:5]
        row = lambda g: f"{gathered(list(g['files'])[:4])}  {g['least'][0]} of {g['least'][1]}" + (f"  (and {len(g['files']) - 4} more files)" if len(g["files"]) > 4 else "")
        section("Change together, though neither file names the other", [row(g) for g in silent])
        if not silent:
            section("Change together (the link is visible in the code)", [row(g) for g in linked[:3]])
        busy = Counter(p for c in commits for p in c["files"] if history.relevant(p) and repo.has(p))
        section("Changed most", [some([f"{p} ({n})" for p, n in busy.most_common(6)], 6)])
        section("Commit subjects", [history.convention(commits)])

    prose = sorted((f for f in repo.files if f.endswith((".md", ".mdx")) and f.count("/") <= 2 and not facts_of.CONTEXT.search(f) and re.search(r"(^|/)(docs?|adr|architecture|design|contributing|conventions|styleguide|readme|decisions|runbook|testing|deploy\w*|security)\b", f, re.I)), key=lambda f: (f.count("/"), f))
    skills = [f.split("/")[-2] for f in repo.files if re.match(r"\.(agents|claude)/skills/[^/]+/SKILL\.md$", f)]
    section("Could be pointed to instead of repeated", [some([f"{f} ({len(repo.text(f).splitlines())} lines)" for f in prose], 8), f"repo skills: {some(sorted(set(skills)), 8)}" if skills else ""])
    print("\n".join(say))
    return 0


def main():
    parser = argparse.ArgumentParser(prog="context.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("facts", "check"))
    parser.add_argument("files", nargs="*")
    parser.add_argument("--root", default=".")
    parser.add_argument("--commits", type=int, default=1500)
    parser.add_argument("--all", action="store_true")
    args = parser.parse_intermixed_args()
    if args.command == "facts" and args.files:
        parser.error("facts takes no files; use --root DIR")
    if not Path(args.root).is_dir():
        print(f"context: no folder at {args.root}", file=sys.stderr)
        return 1
    repo = facts_of.Repo(args.root)
    if not repo.files:
        print(f"context: {repo.root} has no files to read", file=sys.stderr)
        return 1
    return facts(repo, max(1, args.commits)) if args.command == "facts" else check(repo, args.files, args.all)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except BrokenPipeError:
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
