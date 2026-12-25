"""Test agent instructions against the repository they describe."""

import base64
import difflib
import fnmatch
import os
import re
import shlex
import sys
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

import repo as facts_of

CODEX_LIMIT = 32 * 1024  # Codex stops reading project instructions past this many bytes by default
EXTENSIONS = r"(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|swift|dart|kts?|java|c|h|cc|cpp|cs|php|exs?|s?css|less|html|sql|sh|graphql|proto|glsl|wgsl|metal|mdx?|mdc|jsonc?|ya?ml|toml|lock|plist|txt|csv|xml|svg|png|jpe?g|webp|env|tf|gradle|xcodeproj|riv|ttf|woff2?)"
# The line says the thing went away, so its absence is no fault.
LIBRARIES = {n: (n,) for n in ("express", "jest", "vitest", "mocha", "redux", "mobx", "zustand", "tailwind", "prisma", "drizzle", "fastify", "koa", "webpack", "vite",
                             "eslint", "prettier", "playwright", "cypress", "django", "flask", "fastapi", "pytest", "sqlalchemy", "celery", "axios", "mongoose")}
LIBRARIES["redux"] = ("redux", "@reduxjs/toolkit")
LIBRARIES["tailwind"] = ("tailwindcss", "tailwind")

GONE = re.compile(r"\b(no longer|removed?|deleted?|gone|former(ly)?|renamed?|used to|was|were|moved|replaced?|(does|do|did) not exist|doesn't exist|there (is|are|was|were) no)\b", re.I)
# The line may be about a file that is not here yet, or only an example. That excuses a path history never knew.
EXPECTED = re.compile(r"\b(create[sd]?|creating|new|adds?|adding|will|would|planned|future|if|optional(ly)?|generate[sd]?|writes?|written|outputs?|produce[sd]?|emits?|instead of|e\.g\.|example|such as|like|named|ignored|untracked|local[- ]only|gitignored?|download(s|ed)?|never commit(ted)?|legacy)\b", re.I)
NEGATED = re.compile(r"\b(never|don't|do not|avoid|not|instead of|rather than|isn't|no)\b", re.I)
HISTORICAL = re.compile(r"\b(from|unlike|since|before|until|older?|upgrad\w+|migrat\w+|breaking|was|not|instead|vs\.?|versus|than|minimum|at least|supports?|compatib\w+|after|below|above|legacy|syntax|style|docs?)\b", re.I)
PLACEHOLDER = re.compile(r"[<>$%]|\{[^},]*\}|\.\.\.|\b(path/to|your|my|foo|bar|example|some|name)\b|x{3}|n{4}|y{4}|(?-i:\bMy[A-Z])", re.I)

VAGUE = re.compile(r"\b(clean(, \w+)*,? (and \w+ )?code|best practices?|be careful|high[- ]quality|(maintainable|readable|well[- ]structured|well[- ]documented|self[- ]documenting|production[- ]ready|elegant) (code|solutions?)|SOLID principles|keep it simple|(proper|appropriate|good|robust|comprehensive) (error handling|naming|tests?|documentation|comments)|handle (errors|edge cases) (properly|gracefully|appropriately|correctly|carefully)|(meaningful|descriptive|clear) (variable |function )*names|ensure (code )?quality|write (good|thorough|comprehensive) tests|think (carefully|step by step)|double[- ]check your work|pay attention to detail|optimi[sz]e (for )?performance where)\b", re.I)
STOCK = re.compile(r"\b(comprehensive|robust|seamless(ly)?|cutting[- ]edge|state[- ]of[- ]the[- ]art|powerful|intuitive|streamlined?|leverag\w+|modern \w+ practices|best[- ]in[- ]class|elegant|delightful|scalable)\b", re.I)
PERSONA = re.compile(r"^\W*(you are|act as) (an? )?(\w+ ){0,3}(senior|expert|world[- ]class|experienced|skilled|10x|staff)\b", re.I)
BOILERPLATE = re.compile(r"this file provides guidance to|this document (provides|serves|outlines)|when working with code in this repository", re.I)
OVERVIEW = re.compile(r"^(the )?(project|repo(sitory)?|code(base)?|system|high[- ]level|module|directory|folder|file|key|core|tech(nology)?|application|app)?[ -]*(overview|structure|layout|architecture|(tech(nology)? )?stack|map|directories|technologies|features|feature modules|modules|components)( (pattern|overview))?$", re.I)
EMOJI = re.compile("[\U0001F300-\U0001FAFF\u2705\u274C\u2728\u26A1\u2B50\U0001F680]")
SECRETS = re.compile(r"\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{20,}|sk_live_\w{20,}|AIza[\w-]{35}|eyJ[\w-]{20,}\.eyJ[\w-]{20,}\.[\w-]{20,})")

# (what the line asks for, tool that already does it, text its config must contain or None)
STYLE = [
    (r"\b(semi-?colons?|(single|double) quotes?|trailing commas?|print ?width|line (length|width)|\d+[- ]space indent\w*|indent\w* (with|using|of) (\d|two|four|tabs|spaces)|tabs (over|not|instead)|use (tabs|\d spaces|two spaces|four spaces))\b", ("prettier", "biome", "ruff", "black", "rustfmt", "swiftformat", "editorconfig"), None),
    (r"\b(sort(ed)?|order(ed)?|alphabeti[sz]e) (the )?imports?\b|\bimports? (sorted|ordered|order)\b", ("eslint", "biome", "ruff", "isort"), r"import/order|simple-import-sort|organizeImports|\bI\b|isort|import-order"),
    (r"\bunused (variables?|imports?|code|parameters?)\b", ("eslint", "biome", "ruff", "tsc strict", "dart analyzer", "golangci-lint"), r"unused|recommended|next|\bF\b|flutter_lints"),
    (r"\bconsole\.log\b", ("eslint", "biome"), r"no-?console"),
    (r"\bdefault exports?\b", ("eslint", "biome"), r"no-?default-?export"),
    (r"(\bany\b.*\btype\b|\btype\b.*`any`|`any`)", ("eslint", "biome"), r"no-?explicit-?any|strict"),
    (r"\bconventional commits?\b", ("commitlint",), None),
]
CHOICES = [
    ("package manager", {"npm": r"\bnpm\b", "pnpm": r"\bpnpm\b", "yarn": r"\byarn\b", "bun": r"\bbun\b"}),
    ("indentation", {"tabs": r"\btabs\b(?! (bar|component|view|panel))", "spaces": r"\bspaces\b"}),
    ("quotes", {"single": r"\bsingle[- ]quotes?\b", "double": r"\bdouble[- ]quotes?\b"}),
    ("exports", {"named": r"\bnamed exports?\b", "default": r"\bdefault exports?\b"}),
    ("test runner", {"jest": r"\bjest\b", "vitest": r"\bvitest\b", "mocha": r"\bmocha\b"}),
    ("branch merging", {"squash": r"\bsquash\b", "rebase": r"\brebase\b", "merge commits": r"\bmerge commits?\b"}),
]
BUILTIN = {
    "npm": set(),
    "pnpm": set("add install i remove rm un uninstall update up upgrade link unlink import rebuild rb prune fetch dedupe patch patch-commit audit list ls ll outdated why exec dlx create init publish pack store root bin setup env config server deploy licenses doctor self-update approve-builds help".split()),
    "yarn": set("add install remove up upgrade upgrade-interactive dlx exec workspace workspaces link unlink why info init config cache node npm pack plugin set constraints dedupe patch patch-commit bin global list outdated audit create import licenses publish version versions help".split()),
    "bun": set("add install i remove rm update link unlink pm x create init build test upgrade outdated publish patch repl exec audit why help".split()),
}
LIKELY = {"dev", "test", "lint", "typecheck", "type-check", "format", "start", "serve", "check", "e2e", "storybook", "preview", "deploy", "codegen"}
VALUED = {"--filter", "-F", "-C", "--dir", "--prefix", "-w", "--workspace", "--cwd", "-p"}
PRETTY = {"next.js": "next", "nextjs": "next", "next": "next", "react": "react", "react native": "react-native", "vue": "vue", "nuxt": "nuxt", "svelte": "svelte", "sveltekit": "@sveltejs/kit", "astro": "astro", "tailwind": "tailwindcss", "tailwindcss": "tailwindcss", "tailwind css": "tailwindcss",
          "typescript": "typescript", "vite": "vite", "vitest": "vitest", "jest": "jest", "expo": "expo", "electron": "electron", "three.js": "three", "prisma": "prisma", "zod": "zod", "eslint": "eslint", "express": "express", "zustand": "zustand", "django": "django", "flask": "flask", "fastapi": "fastapi", "pydantic": "pydantic", "sqlalchemy": "sqlalchemy", "playwright": "@playwright/test"}
RUNTIME = {"node": "node", "node.js": "node", "nodejs": "node", "python": "python", "go": "go", "golang": "go", "flutter": "flutter", "dart": "dart", "rust": "rust", "swift": "swift", "pnpm": "pnpm", "yarn": "yarn", "bun": "bun"}
NAMED = re.compile(r"(?<![\w./-])(" + "|".join(sorted((re.escape(n) for n in {**PRETTY, **RUNTIME}), key=len, reverse=True)) + r")\*{0,2}[ @:]{1,2}v?(\d+(?:\.\d+){0,2})(\.x\b|\+)?(?!\.?\w|\s*(?:[-\u2013]\s*\d|to \d|or\b|px|ms|%))", re.I)


SHELL = {"", "sh", "bash", "shell", "zsh", "fish", "console", "text", "txt", "plaintext", "tree"}


class Doc:
    """One instruction file, split into lines with the fenced ones marked."""

    def __init__(self, repo, path):
        self.path = path
        self.text = repo.text(path)
        self.folder = str(PurePosixPath(path).parent) if "/" in path else ""
        self.lines, self.fence = self.text.splitlines(), []
        self.meta = {}
        self.start = 0
        if self.lines and self.lines[0].strip() == "---":
            end = next((i for i, l in enumerate(self.lines[1:], 1) if l.strip() == "---"), 0)
            for l in self.lines[1:end]:
                key, _, value = l.partition(":")
                self.meta[key.strip()] = value.strip()
                if l.strip().startswith("- "):
                    last = [k for k in self.meta if k and not k.startswith("-")][-1:]
                    if last:
                        self.meta[last[0]] += "," + l.strip()[2:].strip()
            self.start = end + 1 if end else 0
        inside = None
        for l in self.lines:
            mark = re.match(r"\s*(```+|~~~+)\s*([\w-]*)", l)
            if mark and inside is None:
                inside = mark[1]
                kind = "in" if mark[2].lower() in SHELL else "code"
                self.fence.append("edge")
            elif mark and l.strip().startswith(inside) and l.strip().strip("`~") == "":
                inside = None
                self.fence.append("edge")
            else:
                self.fence.append(kind if inside else "")

    def prose(self):
        """(line number, text) outside code fences."""
        return [(i + 1, l) for i, l in enumerate(self.lines) if i >= self.start and not self.fence[i]]

    def body(self):
        """(line number, text, whether fenced), leaving out samples of source code."""
        return [(i + 1, l, self.fence[i] == "in") for i, l in enumerate(self.lines) if i >= self.start and self.fence[i] in ("", "in")]

    def imports(self):
        """[(line number, target)] for @path imports, which only count outside code."""
        out = []
        for n, l in self.prose():
            for m in re.finditer(r"(?:^|\s)@((?:~/|\.{0,2}/)?[\w.-]+(?:/[\w.-]+)*)", re.sub(r"`[^`]*`", "", l)):
                target = m[1].rstrip(".")
                if re.search(r"\.\w+$", target) or l.strip() == "@" + target:
                    out.append((n, target))
        return out


def tokens(text):
    return round(len(text) / 4)


def resolve(repo, folder, target):
    """Repo-relative path of a link or import, or None when it is missing. Paths outside the repo come back as absolute."""
    base = Path(os.path.expanduser(target)) if target.startswith("~") else repo.root / folder / target
    full = Path(os.path.normpath(base))
    if not os.path.exists(full):
        return None
    try:
        return full.relative_to(repo.root).as_posix()
    except ValueError:
        return str(full)


def loaded(repo, path, seen=None):
    """{file: text} that comes into context when `path` loads, following imports as Claude Code does."""
    seen = {} if seen is None else seen
    if path in seen or len(seen) > 40:
        return seen
    doc = Doc(repo, path)
    seen[path] = doc.text
    for _, target in doc.imports():
        found = resolve(repo, doc.folder, target)
        if found and (repo.root / found).is_file():
            loaded(repo, found, seen)
    return seen


class Past:
    """Files that used to exist, read from history once and only when something looks missing."""

    def __init__(self, repo):
        self.repo, self._gone, self._moved = repo, None, {}

    def _read(self):
        self._gone = {}
        sha = day = ""
        for line in self.repo.git("log", "--diff-filter=DR", "-M", "--name-status", "--format=%x01%h %cs").splitlines():
            if line.startswith("\x01"):
                sha, day = line[1:].split(" ")
            elif "\t" in line:
                kind, *paths = line.split("\t")
                self._gone.setdefault(paths[0], (sha, day))
                if kind.startswith("R"):
                    self._moved.setdefault(paths[0], paths[1])

    def of(self, token):
        """How a missing path went away, or None if history never knew it."""
        if self._gone is None:
            self._read()
        for old, (sha, day) in self._gone.items():
            if old == token or old.endswith("/" + token):
                now = self._moved.get(old)
                hops = 0
                while now and now in self._moved and not self.repo.has(now) and hops < 20:
                    now, hops = self._moved[now], hops + 1
                return f"moved to {now} in {sha}" if now and self.repo.has(now) else f"deleted in {sha} on {day}"
            if old.startswith(token + "/") or f"/{token}/" in old:
                return f"folder emptied in {sha} on {day}"
        return None


def exists(repo, folder, token):
    token = re.sub(r"^(\./)+", "", token)
    if len(token) > 250:
        return False
    if os.path.exists(repo.root / folder / token) or os.path.exists(repo.root / token):
        return True
    if any(f.endswith(token) or f.startswith(token + ".") or f"/{token}." in f or f"/{token}/" in f"/{f}" for f in repo.files):
        return True
    alias = re.match(r"[@~#]/(.+)", token)
    return bool(alias and exists(repo, folder, alias[1]))


def glob_hits(repo, folder, pattern):
    options = [pattern]
    while any("{" in o for o in options):  # {ts,tsx}
        options = [o[: m.start()] + part + o[m.end():] for o in options for m in [re.search(r"\{([^{}]*)\}", o)] if m for part in m[1].split(",")] or [pattern.replace("{", "")]
    for o in options:
        o = o.lstrip("./")
        for f in repo.files:
            if fnmatch.fnmatch(f, o) or fnmatch.fnmatch(f, "*/" + o) or fnmatch.fnmatch(f, o.replace("**/", "")) or (o.endswith("/") and fnmatch.fnmatch(f, o + "*")) or fnmatch.fnmatch(f, o + "/*") or fnmatch.fnmatch(f, "*/" + o + "/*"):
                return True
    return False


def path_tokens(repo, line, fenced):
    """Things on a line that can only be paths. Yields (token, was in a code span)."""
    line = re.sub(r"\b[a-z][\w+.-]*://\S+|\]\([^)]*\)", " ", line)
    spans = re.findall(r"`([^`]+)`", line)
    seen = set()
    for source, code in [(s, True) for s in spans] + [(re.sub(r"`[^`]*`", " ", line), fenced)]:
        if code and " " in source and exists(repo, "", source):
            continue  # a path with spaces in it, and it is there
        for t in re.findall(r"[\w.@~#$<>{}\[\]()*,:/+%-]+", source):
            t = re.sub(r"(:\d+(-\d+)?|#L\d+(-L?\d+)?|:\w+)$", "", t.strip(",:;")).rstrip(".")
            if not re.search(r"\w\(", t):
                t = t.strip("()")
            if t and t not in seen:
                seen.add(t)
                yield t, code


def dead_paths(repo, doc, past):
    out = []
    deps = facts_of.dependencies(repo)
    for n, line, fenced in doc.body():
        if GONE.search(line) or (fenced and re.search(r"[\u2500-\u257f]", line)):
            continue
        for t, code in path_tokens(repo, line, fenced):
            if t.startswith(("/", "~", "$", "-", "#", "@")) and not t.startswith("@/") or "node_modules" in t or "://" in t or ":" in t or "=" in t or len(t) < 4:
                continue
            slash, suffixed = "/" in t.strip("/"), re.search(r"\w\." + EXTENSIONS + "$", t)
            first = t.split("/")[0]
            if not (slash or suffixed or (t.endswith("/") and code)) or not re.search(r"[a-z]", t, re.I):
                continue
            if slash and re.search(r"\.(com|dev|org|io|net|app|ai|co|ca|sh)$", first) and first not in repo.dirs:
                continue
            if PLACEHOLDER.search(t) or re.search(r"\bno (\w+ )?`?" + re.escape(t), line, re.I) or (suffixed and PurePosixPath(t).name.lower() in PRETTY.keys() | RUNTIME.keys()):
                continue
            if re.search(r"[*{\[]", t):
                if slash and re.search(r"[*{]", t) and not re.search(r"[\[(]", t) and (first in repo.dirs or suffixed) and not glob_hits(repo, doc.folder, t) and not exists(repo, doc.folder, t):
                    if not ignored(repo, re.split(r"[*{]", t)[0] or t):
                        out.append((n, f"`{t}` matches no file"))
                continue
            if re.search(r"\b(never|don't|do not|avoid)\s+(re\w+|create|creating|add|adding|bring)\b[^.]*" + re.escape(t), line, re.I):
                continue  # a warning about a file that should stay absent
            bare = t.strip("/")
            if exists(repo, doc.folder, bare) or bare.lower() in deps or ignored(repo, t):
                continue
            gone = past.of(re.sub(r"^\./", "", bare))
            if gone:
                out.append((n, f"`{t}` is gone: {gone}"))
            elif slash and not EXPECTED.search(line) and (suffixed or (t.endswith("/") and first in repo.dirs)) and not made_by_code(repo, bare):
                name = PurePosixPath(bare).name
                twin = [f for f in repo.files if f.endswith("/" + name)] if suffixed else []
                out.append((n, f"`{t}` does not exist" + (f"; there is a {twin[0]}" if len(twin) == 1 else "")))
    return out


def edits_to_generated(repo, doc):
    """Lines that send an agent to hand-edit a file that a tool will overwrite."""
    made, out = facts_of.generated(repo), []
    for n, line, _ in doc.body():
        if NEGATED.search(line) or not re.search(r"\b(edit|change|update|modify|add|tweak|adjust)\b", line, re.I) or re.search(r"\b(regenerat|generated|rebuil[dt])", re.sub(r"`[^`]*`", "", line), re.I):
            continue
        for t in re.findall(r"`([^`\s]+)`", line):
            t = re.sub(r"^\./|:\d+$", "", t)
            why = next((w for p, w in made.items() if t == p or (p.endswith("/") and t.startswith(p)) or fnmatch.fnmatch(t, p)), None)
            if why and re.search(r"\b(edit|change|update|modify|add|tweak|adjust)\b[^.;]*(\bit\b|" + re.escape(t) + ")", line, re.I):
                out.append((n, f"sends an agent to edit `{t}`, which is generated ({why}). Name its source and the command that rebuilds it"))
    return out


def absent_tools(repo, doc, deps):
    """Libraries a line says the project uses that no manifest lists."""
    out = []
    for n, line in doc.prose():
        if not (deps or facts_of.package_scripts(repo)) or NEGATED.search(line) or GONE.search(line):
            continue
        for m in re.finditer(r"\b(?:uses?|using|built (?:on|with)|written (?:in|with)|runs? on|powered by|via)\s+`?(" + "|".join(map(re.escape, sorted(LIBRARIES, key=len, reverse=True))) + r")\b", line, re.I):
            if not any(d == p or d.startswith(p + "-") or d.startswith("@" + p + "/") for p in LIBRARIES[m[1].lower()] for d in deps):
                out.append((n, f"says it uses {m[1]}, which no manifest lists"))
    return out


def made_by_code(repo, path):
    """A missing file whose name appears in code is an output, not a mistake."""
    name = PurePosixPath(path).name
    return bool(repo.is_git and repo.git("grep", "-lIF", "-e", name, "--", ".", ":(exclude,glob)**/*.md", ":(exclude,glob)**/*.mdc").strip())


def ignored(repo, path):
    return bool(repo.is_git and repo.git("check-ignore", "--no-index", "--", path.lstrip("/")).strip())


def script_words(words):
    """First real argument of a package manager call, whether `run` was said, and whether another package is targeted."""
    ran = elsewhere = False
    i = 0
    while i < len(words):
        w = words[i]
        if w in VALUED or w.split("=")[0] in VALUED:
            elsewhere = True
            i += 1 if "=" in w else 2
        elif w == "workspace":  # yarn workspace NAME script
            elsewhere = True
            i += 2
        elif w.startswith("-"):
            elsewhere |= w in ("-r", "--recursive", "--workspaces")
            i += 1
        elif w in ("run", "run-script") and not ran:
            ran = True
            i += 1
        else:
            return w, ran, elsewhere
    return None, ran, elsewhere


def live_secret(line):
    """A credential that would work. Keys made to be public, such as Supabase's anonymous and demo tokens, are fine."""
    m = SECRETS.search(line)
    if m and m[0].startswith("eyJ"):
        middle = m[0].split(".")[1]
        claims = base64.urlsafe_b64decode(middle[: len(middle) // 4 * 4]).decode("utf-8", "replace")
        return not re.search(r'supabase-demo|"role":\s*"anon"', claims)
    return bool(m)


def dead_commands(repo, doc):
    """[(line, message)] for scripts and targets that do not exist, plus what was seen on the way: the first line that uses
    each package manager, the first that installs with it at the root, and commands that never exit."""
    out, seen = [], {"managers": {}, "installs": {}, "hangs": []}
    scripts, folder = facts_of.package_scripts(repo), doc.folder
    every = {s for body_ in scripts.values() for s in body_}
    deps = facts_of.dependencies(repo)
    nearest = lambda name, pool: (lambda c: f"; nearest is {c[0]}" if c else "")(difflib.get_close_matches(name, sorted(pool), 1, 0.5))
    moved = False
    for n, line, fenced in doc.body():
        if not fenced:
            moved = False
        if GONE.search(re.sub(r"`[^`]*`", "", line)) or re.search(r"\b(never|don't|do not|avoid|instead of|rather than|there is no|no)\b", re.sub(r"`[^`]*`", "", line), re.I):
            continue
        source = [line] if fenced else re.findall(r"`([^`]+)`", line)
        for piece in [p for s in source for p in re.split(r"&&|\|\||[;|]", re.sub(r"(^|\s)#\s.*$", "", s))]:
            try:
                words = shlex.split(piece)
            except ValueError:
                words = piece.split()
            words = [w for w in words if not re.match(r"[A-Z_][A-Z0-9_]*=|^\$$", w)]
            if not words:
                continue
            tool, rest = words[0], words[1:]
            if tool == "cd":
                moved = True
            elif tool in ("npm", "pnpm", "yarn", "bun"):
                name, ran, elsewhere = script_words(rest)
                if not name or PLACEHOLDER.search(name) or not re.fullmatch(r"[\w:.*@/-]+", name):
                    continue
                seen["managers"].setdefault(tool, n)
                if name in ("install", "i", "ci", "add") and not (moved or elsewhere):
                    seen["installs"].setdefault(tool, n)
                if not scripts:
                    out.append((n, f"`{piece.strip()}`: there is no package.json"))
                    continue
                if not ran:
                    if tool == "npm":
                        if name not in ("test", "t", "start", "stop", "restart"):
                            continue
                        name = "test" if name == "t" else name
                        if name in ("stop", "restart") or (name == "start" and (repo.root / folder / "server.js").exists()):
                            continue
                    elif name in BUILTIN[tool] or not (":" in name or name in LIKELY) or name in deps:
                        continue
                here = scripts.get(folder, scripts.get("", {}))
                if facts_of.WATCHES.search(here.get(name, "")) and not re.search(r"watch|hang|never (exits|ends)|dev\b", line, re.I):
                    seen["hangs"].append((n, f"`{piece.strip()}` watches and never exits, so an agent that runs it hangs"))
                known = every if moved or elsewhere or folder else here
                if name in known or any(fnmatch.fnmatch(s, name) for s in known):
                    continue
                if "/" in name or (tool == "bun" and re.search(r"\.\w+$", name)):
                    continue  # bun run FILE
                homes = [f for f, b in scripts.items() if name in b]
                out.append((n, f"`{piece.strip()}`: " + (f"that script lives in {homes[0]}, not the root" if homes else f"no script called {name}{nearest(name, known)}")))
            elif tool in ("make", "just", "task") and rest and re.fullmatch(r"[\w:.-]+", rest[0]) and not rest[0].startswith("-"):
                books = facts_of.recipes(repo, tool)
                if not books and tool != "make":
                    continue
                pool = set().union(*(t for t, _ in books.values())) if books else set()
                if rest[0] not in pool and all(whole for _, whole in books.values()):
                    out.append((n, f"`{piece.strip()}`: " + (f"no {tool} target called {rest[0]}{nearest(rest[0], pool)}" if books else "there is no Makefile")))
    return out, seen


def readme_commands(repo):
    """Commands the README gives that would fail, for the facts report."""
    out = []
    for f in repo.files:
        if re.fullmatch(r"(README|CONTRIBUTING)\.md", f, re.I):
            found, seen = dead_commands(repo, Doc(repo, f))
            managers = seen["managers"]
            out += [f"{f}:{n} {text}" for n, text in found[:3]]
            manager, where, locks = facts_of.package_manager(repo)
            if where != "no lockfile" and managers and manager not in managers:
                out.append(f"{f} uses {' and '.join(managers)}, but {where} says {manager}")
    return out


def floor(spec):
    """(kind, numbers) of a version spec: 'exact', 'caret', 'tilde' or 'least'."""
    spec = spec.strip()
    m = re.search(r"\d+(?:\.\d+)*", spec)
    if not m or "||" in spec or " - " in spec or spec.startswith(("workspace", "npm:", "file:", "git", "http", "link:", "<")):
        return None
    kind = "caret" if spec.startswith("^") else "tilde" if spec.startswith("~") else "least" if spec.startswith(">") else "exact"
    return kind, [int(x) for x in m[0].split(".")]


def disagrees(said, spec):
    """True only when the stated version cannot satisfy the manifest."""
    found = floor(spec)
    if not found:
        return False
    kind, have = found
    n = min(len(said), len(have))
    if kind == "exact":
        return said[:n] != have[:n]
    if said[:n] < have[:n]:
        return True
    return said[0] != have[0] if kind == "caret" else kind == "tilde" and said[: min(2, n)] != have[: min(2, n)]


def paragraphs(doc):
    """[[(line number, text)]], split at blank lines, bullets, headings and table rows."""
    out = [[]]
    for n, line in doc.prose():
        if not line.strip() or re.match(r"\s*([-*+#|>]|\d+\.)", line):
            out.append([])
        if line.strip():
            out[-1].append((n, line))
    return [p for p in out if p]


def wrong_versions(repo, doc, runtimes, deps):
    out = []
    for lines in paragraphs(doc):
        text, found = "\n".join(l for _, l in lines), {}
        for m in NAMED.finditer(text):
            if m[3] == "+" or HISTORICAL.search(text[max(0, m.start() - 30): m.start()]) or HISTORICAL.match(text[m.end():].strip(" )`*\n")):
                continue
            name, said = m[1].lower(), [int(x) for x in m[2].split(".")]
            stated = [(v, w) for r, v, w in runtimes if r == RUNTIME[name]] if name in RUNTIME else [(v, "the manifest") for v in deps.get(PRETTY[name], ())]
            if name == "swift" and len(said) == 1:
                continue  # a toolchain and a language mode are both called Swift N
            found.setdefault(name, []).append((not stated or not all(disagrees(said, v) for v, _ in stated), m, stated))
        for mentions in found.values():
            if not any(fine for fine, _, _ in mentions):  # a passage that names two versions is explaining, and one of them is right
                _, m, stated = mentions[0]
                out.append((lines[text[: m.start()].count("\n")][0], f"says {m[1]} {m[2]}, but {stated[0][1]} says {stated[0][0]}"))
    return out


def plain(line):
    """Words of a line with the Markdown taken off."""
    return re.findall(r"[a-z0-9]+", re.sub(r"\]\([^)]*\)", "", line.lower()))


def repeated(doc, other):
    """Prose lines of doc that also stand in another file."""
    pool = [set(w) for w in (plain(l) for _, l in other.prose()) if len(w) >= 7]
    out = []
    for n, l in doc.prose():
        words = set(plain(l))
        if len(plain(l)) >= 7 and any(len(words & p) / len(words | p) >= 0.85 for p in pool):
            out.append(n)
    return out


def spans(numbers):
    """1,2,3,7 as '1-3, 7'."""
    out = []
    for n in sorted(set(numbers)):
        if out and n <= out[-1][1] + 2:
            out[-1][1] = n
        else:
            out.append([n, n])
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in out)


def drawings(doc):
    """Blocks that draw the folder tree: [(first line, last line)]."""
    out, start = [], None
    for i, state in enumerate(doc.fence + [""]):
        if state == "in" and start is None:
            start = i
        elif state != "in" and start is not None:
            block = [l for l in doc.lines[start:i] if l.strip()]
            tree = sum(bool(re.search(r"[\u251c\u2514\u2502]|^\s*[|+`][-|` ]*-- ?\w|^\s*[\w.@()\[\]-]+/\s*(#.*|<-.*|\u2190.*)?$", l)) for l in block)
            if len(block) >= 4 and tree / len(block) > 0.5 and not re.search(r"\u2192|-->|\u250c|\u2510", "".join(block)):
                out.append((start + 1, i))
            start = None
    return out


def overviews(doc):
    """Sections whose heading promises a tour: [(first, last, heading)]."""
    heads = [(n, len(re.match(r"#+", l)[0]), re.sub(r"[#*`:]", "", l).strip()) for n, l in doc.prose() if re.match(r"#{1,6}\s", l)]
    out = []
    for i, (n, level, title) in enumerate(heads):
        if level > 1 and OVERVIEW.match(title) and not (out and n <= out[-1][1]):
            end = next((m - 1 for m, deep, _ in heads[i + 1:] if deep <= level), len(doc.lines))
            if end - n >= (3 if "overview" in title.lower() else 6):
                out.append((n, end, title))
    return out


def directives(doc):
    """[(line, polarity, object words, text)] for lines that order or forbid something."""
    out = []
    for n, l in doc.prose():
        for clause in re.split(r"(?<=[.;])\s", l):
            m = re.match(r"\W*(always|never|do not|don't|avoid|prefer|use|must not|must)\b(.*)", re.sub(r"[*_]", "", clause), re.I)
            if m:
                no = m[1].lower() in ("never", "do not", "don't", "avoid", "must not")
                words = set(re.findall(r"[a-z0-9]{2,}", m[2].lower())) - {"use", "the", "an", "to", "for", "in", "of", "and", "or", "any", "all", "ever", "with", "add", "write", "when", "this", "that", "is", "be", "it"}
                if len(words) >= 2:
                    out.append((n, no, words, clause.strip()))
    return out


def contradictions(docs, settled):
    out = []
    said = [(d.path, *x) for d in docs for x in directives(d)]
    for i, (pa, na, noa, wa, ta) in enumerate(said):
        for pb, nb, nob, wb, tb in said[i + 1:]:
            if noa != nob and len(wa & wb) / len(wa | wb) >= 0.8:
                out.append((pa, na, f"\"{ta[:60]}\" against {pb}:{nb} \"{tb[:60]}\""))
    for topic, options in CHOICES:
        picks = {}
        for d in docs:
            for n, l in d.prose():
                hits = [k for k, pattern in options.items() if re.search(pattern, l, re.I)]
                if len(hits) == 1 and re.search(r"\b(use|uses|using|prefer|always|with|via|only)\b", l, re.I) and not NEGATED.search(l):
                    picks.setdefault(hits[0], (d.path, n))
        if len(picks) > 1 and topic not in settled:
            (a, (pa, na)), (b, (pb, nb)) = list(picks.items())[:2]
            out.append((pa, na, f"{topic}: {a} here, {b} in {pb}:{nb}"))
    return out


def always_loaded(repo, paths):
    """{tool: {file: text}} read at the start of every session, for the tools whose files are present."""
    out = {}
    claude = [p for p in paths if p in ("CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md") or (p.startswith(".claude/rules/") and "paths" not in Doc(repo, p).meta)]
    if claude:
        out["Claude Code"] = {}
        for p in claude:
            loaded(repo, p, out["Claude Code"])
    root = "AGENTS.override.md" if "AGENTS.override.md" in paths else "AGENTS.md" if "AGENTS.md" in paths else None
    cursor = [p for p in paths if p in ("AGENTS.md", ".cursorrules") or (p.startswith(".cursor/rules/") and Doc(repo, p).meta.get("alwaysApply") == "true")]
    if cursor:
        out["Cursor"] = {p: repo.text(p) for p in cursor}
    if root:
        out["Codex"] = {root: repo.text(root)}
    if "GEMINI.md" in paths:
        out["Gemini CLI"] = {"GEMINI.md": repo.text("GEMINI.md")}
    if ".github/copilot-instructions.md" in paths:
        out["Copilot"] = {".github/copilot-instructions.md": repo.text(".github/copilot-instructions.md")}
    return out


def rule_scope(repo, doc):
    """Rule files that can never load, or whose glob matches nothing."""
    if doc.path.endswith(".mdc"):
        globs = doc.meta.get("globs", "")
        if doc.meta.get("alwaysApply") != "true" and not globs and not doc.meta.get("description"):
            return "never loads by itself: no globs, no description, and alwaysApply is off"
    else:
        globs = doc.meta.get("paths", "")
    wanted = [g for g in re.split(r",(?![^{]*\})", re.sub(r"[\"'\[\]]", "", globs)) if g.strip()]
    if wanted and not any(glob_hits(repo, "", g.strip()) for g in wanted):
        return f"its scope {', '.join(g.strip() for g in wanted[:3])} matches no file, so it never loads"
    return None


def check(repo, asked, show_all):
    paths = [f for f in repo.files if facts_of.CONTEXT.search(f)]
    if repo.is_git:  # personal files are often ignored by git and still load
        paths += [p for p in ("CLAUDE.local.md", "CLAUDE.md", "AGENTS.md") if p not in paths and (repo.root / p).is_file()]
    wanted = []
    for a in asked:
        full = Path(a) if Path(a).is_absolute() else next((p for p in (Path.cwd() / a, repo.root / a) if p.is_file()), Path(a))
        if not full.is_file():
            print(f"context: no file at {a}", file=sys.stderr)
            return 1
        full = full.resolve()
        wanted.append(full.relative_to(repo.root).as_posix() if repo.root in full.parents else str(full))
    paths = wanted or paths
    if not paths:
        print("No AGENTS.md, CLAUDE.md or rule files here. Start with: context.py facts")
        return 0

    links = {p: os.readlink(repo.root / p) for p in paths if (repo.root / p).is_symlink()}
    docs = [Doc(repo, p) for p in paths if p not in links]
    past, deps, runtimes, guards = Past(repo), facts_of.dependencies(repo), facts_of.runtimes(repo), facts_of.enforcers(repo)
    manager, where, _ = facts_of.package_manager(repo)
    wrong, cut, consider = [], [], []
    readmes = [Doc(repo, f) for f in repo.files if re.fullmatch(r"README(\.md)?|CONTRIBUTING\.md", f, re.I)]

    for doc in docs:
        put = lambda pile, n, text: pile.append((f"{doc.path}:{n}" if n else doc.path, text))
        for n, text in dead_paths(repo, doc, past):
            put(wrong, n, text)
        for n, text in edits_to_generated(repo, doc):
            put(wrong, n, text)
        for n, text in absent_tools(repo, doc, deps):
            put(consider, n, text)
        commands, seen = dead_commands(repo, doc)
        for n, text in commands:
            put(wrong, n, text)
        for n, text in seen["hangs"]:
            put(consider, n, text)
        if where != "no lockfile" and not doc.folder:
            for used, n in (seen["installs"] if manager in seen["managers"] else {**seen["managers"], **seen["installs"]}).items():
                if used != manager:
                    put(wrong, n, f"uses {used}, but {where} says {manager}")
        for n, text in wrong_versions(repo, doc, runtimes, deps):
            put(wrong, n, text)
        if doc.path == "CLAUDE.md" and "AGENTS.md" in paths and "AGENTS.md" in doc.text and not any(t.endswith("AGENTS.md") for _, t in doc.imports()):
            put(consider, 0, "mentions AGENTS.md without importing it. A line that is just @AGENTS.md loads it for certain")
        for n, target in doc.imports():
            found = resolve(repo, doc.folder, target)
            if not found:
                put(wrong, n, f"import @{target} points at nothing")
            elif "CLAUDE" not in doc.path and not doc.path.startswith((".claude/", "GEMINI")):
                put(consider, n, f"@{target}: only Claude Code and Gemini CLI expand imports; other tools see the bare text")
        for n, line in doc.prose():
            for target in re.findall(r"\]\(<?([^)\s>]+)", re.sub(r"`[^`]*`", "", line)):
                target = unquote(target.split("#")[0])
                if target and not re.match(r"[a-z][\w+.-]*:|//|/|<|\$|mailto", target) and not resolve(repo, doc.folder, target) and not (repo.root / target).exists():
                    put(wrong, n, f"link to {target} is dead")
        for n, line in enumerate(doc.lines, 1):
            if live_secret(line):
                put(wrong, n, "looks like a live credential. Remove it and rotate it")
        scope = rule_scope(repo, doc)
        if scope:
            put(wrong, 0, scope)

        trees = drawings(doc)
        for a, b in trees:
            put(cut, f"{a}-{b}", f"drawing of the folders, about {tokens(chr(10).join(doc.lines[a - 1:b])):,} tokens. An agent lists them when it needs to")
        for n, line in doc.prose():
            bare = re.sub(r"[*_#>-]", " ", line)
            vague = VAGUE.search(bare)
            if vague and not re.search(r"`[^`]+`|\b\w+/\w+|\d", line):
                put(cut, n, f"nothing to act on: \"{vague[0]}\"")
            elif PERSONA.search(line) or BOILERPLATE.search(line):
                put(cut, n, "boilerplate, changes nothing an agent does")
            for pattern, tools, needs in STYLE:
                tool = next((t for t in tools if t in guards and (not needs or re.search(needs, guards[t]))), None)
                if tool and re.search(pattern, line, re.I) and not line.lstrip().startswith("#"):
                    put(cut, n, f"{tool} already enforces this")
                    break
        for lines in paragraphs(doc):
            if len({m[0].lower() for _, l in lines for m in STOCK.finditer(l)}) > 1:
                put(cut, lines[0][0], "sales words, no instruction")
        for readme in (r for r in readmes if r.path != doc.path):
            same = repeated(doc, readme)
            if same:
                put(cut, spans(same), f"{'also in' if len(same) > 1 else 'repeats a line of'} {readme.path}")
        if len(doc.lines) > 200:
            put(cut, 0, f"{len(doc.lines)} lines. Claude Code's docs advise under 200; move the occasional parts to files or skills read on demand")

        for a, b, title in overviews(doc):
            if not any(a <= x and y <= b and (y - x) > (b - a) * 0.4 for x, y in trees):
                put(consider, f"{a}-{b}", f"\"{title}\", about {tokens(chr(10).join(doc.lines[a - 1:b])):,} tokens. Keep the rules in it, drop the tour")
        bright = [n for n, l in doc.prose() if EMOJI.search(l)]
        if bright:
            put(consider, spans(bright[:12]), "emoji, which carry no instruction")
        shouting = [n for n, l in doc.prose() if re.search(r"\b(IMPORTANT|CRITICAL|ALWAYS|NEVER|MUST)\b", l)]
        if len(shouting) > 8:
            put(consider, 0, f"{len(shouting)} lines shout in capitals, so none of them stands out")

    for path, n, text in contradictions(docs, () if where == "no lockfile" else ("package manager",)):
        wrong.append((f"{path}:{n}", "contradiction. " + text))
    for i, a in enumerate(docs):
        for b in docs[i + 1:]:
            if a.folder == b.folder and len(a.lines) > 5 and len(b.lines) > 5:
                same = len(repeated(a, b))
                size = sum(len(plain(l)) >= 7 for _, l in a.prose())
                if a.text.strip() == b.text.strip() or (size >= 4 and same / size > 0.6):
                    keep, drop = (b, a) if b.path.endswith("AGENTS.md") else (a, b)
                    cut.append((drop.path, f"{'the same text as' if a.text.strip() == b.text.strip() else 'mostly repeats'} {keep.path}. Keep one" + (": make this file the single line @AGENTS.md" if keep.path == "AGENTS.md" and drop.path == "CLAUDE.md" else "")))

    sessions = always_loaded(repo, paths)
    if "Codex" in sessions:
        path, text = next(iter(sessions["Codex"].items()))
        size = len(text.encode())
        if size > CODEX_LIMIT:
            line = text.encode()[:CODEX_LIMIT].count(b"\n") + 1
            wrong.append((path, f"{size // 1024} KB. Codex stops reading at 32 KB by default, so everything after about line {line} is lost there"))
    if not wanted:
        whole = "\n".join(t for s in sessions.values() for t in s.values()) or "\n".join(d.text for d in docs)
        steps = [c for f, c in facts_of.ci_steps(repo)[0]]
        gates = [m[1] for c in steps for m in [re.match(r"(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:-]+)$", c)] if m and re.search(r"lint|test|type|check|format", m[1])]
        missing = [g for g in dict.fromkeys(gates) if not re.search(r"(?<![\w:-])" + re.escape(g) + r"(?![\w:-])", whole)]
        if missing and sessions:
            consider.append((".github/workflows", f"CI runs {', '.join(missing[:4])}, which no instruction file mentions"))

    # What is there and what it costs.
    for p in paths:
        if p in links:
            print(f"{p}  links to {links[p]}")
            continue
        doc = next(d for d in docs if d.path == p)
        edited = repo.git("log", "-1", "--format=%h %cs", "--", p).split() if repo.is_git and not Path(p).is_absolute() else []
        since = repo.git("rev-list", "--count", f"{edited[0]}..HEAD").strip() if edited else ""
        extra = "".join(f", imports {t} (about {tokens(repo.text(found)):,})" for _, t in doc.imports() for found in [resolve(repo, doc.folder, t)] if found and (repo.root / found).is_file())
        print(f"{p}  {len(doc.lines)} lines, about {tokens(doc.text):,} tokens{extra}" + (f", last edited {edited[1]}, {since} commits ago" if edited else ""))
    if sessions and not wanted:
        print("Loaded in every session (estimate, 4 characters a token): " + ", ".join(f"{tool} {sum(tokens(t) for t in s.values()):,}" for tool, s in sessions.items()))

    limit = 10_000 if show_all else 12
    for title, pile in (("Wrong", wrong), ("Cut", cut), ("Consider", consider)):
        if pile:
            order = lambda x: (x[0].split(":")[0], int((re.search(r":(\d+)", x[0]) or [0, 0])[1]))
            pile = sorted(dict.fromkeys(pile), key=order)
            print(f"\n{title} ({len(pile)})")
            for spot, text in pile[:limit]:
                print(f"  {spot}  {text}")
            if len(pile) > limit:
                print(f"  and {len(pile) - limit} more (--all)")
    if not wrong and not cut:
        print("\nNo dead paths, commands, versions or waste found. Claims about behaviour, money, deploys and function names were not tested: "
              "read the code behind each one.")
    return 4 if wrong or cut else 0
