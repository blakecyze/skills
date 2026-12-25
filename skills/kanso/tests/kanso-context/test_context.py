"""Run with: python3 -m unittest discover -s skills/kanso/tests/kanso-context"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PY = os.environ.get("TEST_PYTHON", sys.executable)
SCRIPT = Path(__file__).resolve().parents[2] / "skills" / "kanso-context" / "scripts" / "context.py"
DAY = 86400
START = 1_760_000_000


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="context test ")  # a space in every path
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve() / "my app"
        self.root.mkdir()
        self.now = START

    def git(self, *args):
        when = f"{self.now} +0000"
        env = {"PATH": os.environ["PATH"], "HOME": self.tmp.name, "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "dev", "GIT_AUTHOR_EMAIL": "dev@example.com", "GIT_COMMITTER_NAME": "dev", "GIT_COMMITTER_EMAIL": "dev@example.com", "GIT_AUTHOR_DATE": when, "GIT_COMMITTER_DATE": when}
        subprocess.run(["git", *args], cwd=self.root, env=env, check=True, capture_output=True)

    def write(self, files):
        for name, body in files.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(body if isinstance(body, str) else json.dumps(body, indent=2), encoding="utf-8")

    def commit(self, message, files=None, after=DAY):
        self.now += after
        self.write(files or {})
        if not (self.root / ".git").exists():
            self.git("init", "-q", "-b", "main")
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)

    def run_it(self, *args, code=None):
        done = subprocess.run([PY, str(SCRIPT), *args, "--root", str(self.root)], capture_output=True, text=True, encoding="utf-8", timeout=60, cwd=self.tmp.name)
        self.assertNotIn("Traceback", done.stderr)
        if code is not None:
            self.assertEqual(done.returncode, code, done.stdout + done.stderr)
        return done.stdout


BASE = {
    "package.json": {"name": "shop", "packageManager": "pnpm@9.1.0", "engines": {"node": ">=22"},
                     "scripts": {"dev": "vite", "build": "vite build", "test": "vitest run", "lint": "eslint .", "typecheck": "tsc --noEmit"},
                     "dependencies": {"react": "^19.1.0", "zod": "3.22.3"}, "devDependencies": {"typescript": "^5.8.0", "vite": "^7.0.0", "eslint": "^9.0.0"}},
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    ".nvmrc": "22\n",
    ".gitignore": "dist/\nnode_modules/\n",
    ".prettierrc": "{}\n",
    "README.md": "# Shop\n\nRun `pnpm install` and then `pnpm dev`.\n\nOrders are written to the ledger before the payment provider is called, never after.\n",
    "Makefile": "seed:\n\tnode scripts/seed.mjs\n",
    "scripts/seed.mjs": "write('reports/latest.json')\n",
    "src/lib/tax.ts": "export const rate = 0.2\n",
    "src/lib/money.ts": "export const pence = n => n * 100\n",
    "src/app/[slug]/page.tsx": "export default () => null\n",
    "src/components/Button.tsx": "export const Button = () => null\n",
    "docs/ledger.md": "# Ledger\n",
    "Design Notes/type scale.md": "# Type\n",
}


class Facts(Case):
    def history(self):
        """tax.ts is corrected four times straight after a change; plans.ts and receipt.html always move together."""
        tax = lambda n, tail="": "// tax\n" * 5 + f"export const rate = {n}\n" + "// end\n" * 30 + tail
        self.commit("feat: start", {**BASE, "src/lib/tax.ts": tax(0), "src/billing/plans.ts": "export const price = 0\n", "emails/receipt.html": "<p>0</p>\n", "src/lib/safe.ts": "a\n" * 40})
        for i in range(1, 5):
            self.commit(f"feat: change the rate, round {i}", {"src/lib/tax.ts": tax(i)})
            self.commit(f"fix: rounding of totals {i}", {"src/lib/tax.ts": tax(i + 0.5)}, after=3600)
            self.commit(f"feat: new prices {i}", {"src/billing/plans.ts": f"export const price = {i}\n", "emails/receipt.html": f"<p>{i}</p>\n"})
            # Decoys: a fix elsewhere in the file, and a fix a month later.
            self.commit(f"feat: extend safe {i}", {"src/lib/safe.ts": "a\n" * 40 + "b\n" * i})
            self.commit(f"fix: top of safe {i}", {"src/lib/safe.ts": f"{i}\n" + "a\n" * 39 + "b\n" * i}, after=3600)
            self.commit(f"feat: money {i}", {"src/lib/money.ts": f"x = {i}\n"})
            self.commit(f"fix: money {i}", {"src/lib/money.ts": f"x = {i}.5\n"}, after=30 * DAY)

    def test_history_names_the_traps_and_not_the_decoys(self):
        self.history()
        out = self.run_it("facts", code=0)
        self.assertRegex(out, r'src/lib/tax\.ts  4 of 9 changes\. Latest: \w+ "fix: rounding of totals 4" corrected \w+ "feat: change the rate, round 4"')
        self.assertRegex(out, r"neither file names the other\n  .*plans\.ts.*receipt\.html|neither file names the other\n  .*receipt\.html.*plans\.ts")
        self.assertIn("4 of 4", out)
        self.assertNotRegex(out, r"safe\.ts  \d of")
        self.assertNotRegex(out, r"money\.ts  \d of")
        self.assertIn("type: subject (feat, fix)", out)

    def test_repeated_and_wide_commits_make_no_pairs(self):
        self.commit("start", {**BASE, **{f"src/n{i}.ts": "0\n" for i in range(30)}})
        for i in range(1, 12):
            self.commit(f"reformat {i}", {f"src/n{k}.ts": f"{i}\n" for k in range(30)})
        self.assertNotIn("Change together", self.run_it("facts", code=0))

    def test_manifests_ci_and_boundaries(self):
        self.commit("start", {**BASE, "package-lock.json": "{}", ".nvmrc": "18\n", ".env": "KEY=1\n",
                              "package.json": {**BASE["package.json"], "scripts": {"dev": "vite", "test": "vitest --watch", "deploy": "wrangler deploy", "db:reset": "x", "codegen": "node scripts/gone.mjs"}},
                              "README.md": "Run `pnpm start:local`.\n",
                              "src/gen/api.ts": "// Code generated by openapi. DO NOT EDIT.\n", "src/gen/b.ts": "/* @generated */\n", "scripts/make.mjs": "write(`// Code generated by make. DO NOT EDIT.`)\n",
                              "supabase/migrations/20260101_a.sql": "a", "supabase/migrations/20260102_b.sql": "b",
                              ".github/workflows/ci.yml": "on:\n  push:\n    branches: [main]\njobs:\n  run:\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 20\n      - run: pnpm lint\n      - run: |\n          pnpm test \\\n            --run\n          pnpm wrangler deploy\n"})
        out = self.run_it("facts", code=0)
        for line in ("pnpm dev  = vite", "watches: never exits", "CI runs: pnpm lint; pnpm test --run", 'a push to main deploys: .github/workflows/ci.yml has "pnpm wrangler deploy"', "prettier", "src/gen/ (2 files", "rebuilt by running: codegen",
                     "supabase/migrations/ (2)", "deploy, db:reset", "2 lockfiles", "node version: 18 in .nvmrc, 20 in .github/workflows/ci.yml", "no script called start:local", "script codegen runs scripts/gone.mjs, which does not exist", "env files are committed: .env"):
            self.assertIn(line, out)
        self.assertNotIn("KEY=1", out)
        self.assertNotIn("make.mjs", out)

    def test_a_clean_repo_reports_no_trouble(self):
        self.commit("start", BASE)
        for i in range(12):
            self.commit(f"Add thing {i}", {f"src/thing{i}.ts": f"{i}\n"})
        out = self.run_it("facts", code=0)
        for title in ("disagrees", "A fix rewrote", "Reverted", "Change together", "generated"):
            self.assertNotIn(title, out)

    def test_other_stacks(self):
        for files, expect in (
            ({"pyproject.toml": '[project]\nname = "x"\nrequires-python = ">=3.12"\ndependencies = [\n  "django>=5.1",\n]\n[tool.ruff]\nline-length = 100\n', "uv.lock": ""}, ("uv sync", "python >=3.12", "django >=5.1", "ruff")),
            ({"Cargo.toml": "[workspace]\nmembers = []\n", "justfile": "check: fmt\n  cargo clippy\nfmt:\n  cargo fmt\n"}, ("cargo  (workspace)", "just: check, fmt")),
            ({"go.mod": "module example.com/x\n\ngo 1.23\n", "Makefile": "test:\n\tgo test ./...\n"}, ("go, module example.com/x", "go 1.23", "make: test")),
            ({"pubspec.yaml": "name: x\nenvironment:\n  sdk: ^3.5.0\n  flutter: 3.35.2\ndependencies:\n  flutter:\n    sdk: flutter\n  flutter_bloc: ^9.0.0\ndev_dependencies:\n  build_runner: ^2.0.0\n", "lib/main.dart": "x", "lib/a.g.dart": "x", "lib/b.g.dart": "x", "lib/c.g.dart": "x"}, ("flutter pub get", "build_runner", "flutter 3.35.2", "*.g.dart (3 files")),
            ({"project.yml": "name: X\ntargets:\n  X App:\n    type: application\n    settings:\n      SWIFT_VERSION: 6.0\n  XTests:\n    type: bundle.unit-test\n"}, ("scheme X App, XTests", "swift 6.0", "*.xcodeproj")),
            ({"package.json": {"workspaces": ["apps/*"], "scripts": {"dev": "turbo dev"}}, "apps/web/package.json": {"scripts": {"dev": "next dev", "test": "jest"}}, "bun.lock": ""}, ("bun run dev", "in apps/web (bun): test, dev")),
        ):
            with self.subTest(expect[0]):
                self.setUp()
                self.commit("start", files)
                out = self.run_it("facts", code=0)
                for e in expect:
                    self.assertIn(e, out)

    def test_works_without_git_and_changes_nothing(self):
        self.write(BASE)
        self.assertIn("no git history", self.run_it("facts", code=0))
        self.commit("start")
        index = self.root / ".git" / "index"
        before = (index.read_bytes(), sorted(p.name for p in SCRIPT.parent.iterdir()))
        self.run_it("facts", code=0)
        self.run_it("check", code=0)
        self.assertEqual(before, (index.read_bytes(), sorted(p.name for p in SCRIPT.parent.iterdir())))


# Every line is a plant, with the words that must be reported on that line.
PLANTED = [
    ("Totals are rounded in `src/lib/rounding.ts`.", "is gone: moved to src/lib/money.ts"),
    ("Old reports live in `src/reports/`.", "folder emptied in"),
    ("Taxes come from src/lib/taxes.ts for every order.", "`src/lib/taxes.ts` does not exist"),
    ("Buttons are in `src/ui/Button.tsx`.", "there is a src/components/Button.tsx"),
    ("Locale files match `src/locales/*.json`.", "matches no file"),
    ("Run `pnpm test:unit` before pushing.", "no script called test:unit; nearest is test"),
    ("Check types with `pnpm run typechek`.", "no script called typechek; nearest is typecheck"),
    ("Load data with `make seeds`.", "no make target called seeds; nearest is seed"),
    ("Install with `npm install`, then `npm test`.", "uses npm, but packageManager field says pnpm"),
    ("The site is built on React 18.", "says React 18, but the manifest says ^19.1.0"),
    ("Use Node 20.", "says Node 20, but .nvmrc says 22"),
    ("Zod 3.20 validates every form.", "says Zod 3.20"),
    ("See [the ledger](docs/ledgers.md).", "link to docs/ledgers.md is dead"),
    ("Always write clean, maintainable code.", "nothing to act on"),
    ("Follow best practices.", "nothing to act on"),
    ("You are a senior full-stack engineer.", "boilerplate"),
    ("Use single quotes and no semicolons.", "prettier already enforces this"),
    ("Orders are written to the ledger before the payment provider is called, never after.", "repeats a line of README.md"),
    ("Never use default exports for components.", "contradiction"),
    ("Tally is a comprehensive platform with a robust, seamless editor.", "sales words"),
    ("The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz.", "live credential"),
]

# Lines a careless checker trips over. All of them are true or beyond checking, so all must stay silent.
CLEAN = """# AGENTS.md

- Install with `pnpm install`. Never run `npm install`: it writes a second lockfile.
- Verify with `pnpm lint && pnpm typecheck && pnpm test`. One file: `pnpm vitest run src/lib/tax.ts`.
- `make seed` fills the database. Make sure the database is empty first, and make changes in small steps.
- Money is integer pence. Convert in `src/lib/money.ts`, or `money.ts` for short, and nowhere else.
- Routes such as `/api/orders` and `src/app/[slug]/page.tsx` are public. `src/app/{route}/page.tsx` is the pattern.
- `dist/` is build output, and `src/old/` no longer exists. Do not create `src/helpers/`.
- Import from `@/lib/tax`, `react/jsx-runtime` or `@scope/pkg`. Types are `application/json`.
- React 19, TypeScript 5.9 and Node 22+. We moved from React 17 in 2025. Next.js is not used.
- `scripts/seed.mjs` writes `reports/latest.json`, then read `reports/latest.json` for failures.
- Put tests next to the code as `Thing.test.tsx`, one for each `src/**/*.tsx`.
- Type sizes are in `Design Notes/type scale.md`.
- Branch names look like feat/short-name, and pull requests go to origin/main and/or a release branch.
- Read [the ledger notes](docs/ledger.md#rules) or https://example.com/docs/guide.html before touching orders.
- Email support@example.com. Mention @someone in the pull request.
- Never edit an applied migration. Always add a new one.
- New migrations are named `db/YYYYMMDD_name.sql`, and new widgets `src/widgets/MyWidget.tsx`.
- The app uses Node 22 and TypeScript 5.9 on every
  machine; Node 18 breaks the install.

```ts
import { rate } from '../lib/nothing.ts'
```

- Vite serves on port 5173 and takes 3 seconds. Three.js/WebGL is out of scope.
"""


class Check(Case):
    def start(self, agents, more=None):
        self.commit("start", {**{k: v for k, v in BASE.items() if k != "src/lib/money.ts"}, "src/lib/rounding.ts": BASE["src/lib/money.ts"], "src/reports/a.ts": "a\n" * 9})
        shutil.rmtree(self.root / "src/reports")
        (self.root / "src/lib/rounding.ts").rename(self.root / "src/lib/money.ts")
        self.commit("Rename rounding", {"AGENTS.md": agents, **(more or {})})

    def test_every_plant_is_reported_on_its_own_line(self):
        rules = "Always use default exports for components.\n"
        self.start("\n\n".join(line for line, _ in PLANTED) + "\n", {".cursor/rules/a.mdc": "---\nalwaysApply: true\n---\n" + rules})
        out = self.run_it("check", "--all", code=4)
        for i, (line, words) in enumerate(PLANTED):
            with self.subTest(line):
                near = [l for l in out.splitlines() if re.match(rf"  (AGENTS\.md|\.cursor/rules/a\.mdc):{i * 2 + 1}\b", l) or f"AGENTS.md:{i * 2 + 1} " in l]
                self.assertTrue(any(words in l for l in near), f"{words!r} not on line {i * 2 + 1} of\n{out}")
        self.assertNotIn("abcdefghijklmnop", out)

    def test_clean_file_is_silent(self):
        self.start(CLEAN, {"CLAUDE.md": "@AGENTS.md\n"})
        out = self.run_it("check", code=0)
        self.assertIn("No dead paths, commands, versions or waste found", out)
        self.assertNotIn("Consider", out)
        tokens = round(len(CLEAN) / 4)
        self.assertIn(f"Claude Code {tokens + 3}", out)

    def test_drawings_overviews_and_length(self):
        tree = "```\nsrc/\n├── app/   # routes\n├── lib/   # helpers\n└── ui/\n    └── x.tsx\n```\n"
        flow = "```\nclient ──┐\n         ├─→ queue → worker\nadmin  ──┘\n         │\n```\n"
        self.start("# A\n\n" + tree + "\n## Project overview\n\n" + "It sells things.\n" * 7 + "\n## Flow\n\n" + flow + "\nx\n" * 100)
        out = self.run_it("check", code=4)
        self.assertRegex(out, r"AGENTS\.md:4-8  drawing of the folders")
        self.assertEqual(out.count("drawing of the folders"), 1)
        self.assertIn('"Project overview"', out)
        self.assertRegex(out, r"AGENTS\.md  \d{3} lines\. Claude Code")

    def test_copies_imports_and_rule_scopes(self):
        self.start(CLEAN, {"CLAUDE.md": CLEAN, "GEMINI.md": "@docs/missing.md\n", ".cursor/rules/dead.mdc": "---\nglobs: src/**/*.vue\n---\nx\n", ".cursor/rules/never.mdc": "---\nalwaysApply: false\n---\nx\n",
                           ".cursor/rules/fine.mdc": '---\nglobs: "src/**/*.{ts,tsx}"\n---\nx\n', ".claude/rules/fine.md": '---\npaths:\n  - "src/**/*.ts"\n---\nx\n'})
        out = self.run_it("check", code=4)
        self.assertIn("CLAUDE.md  the same text as AGENTS.md. Keep one: make this file the single line @AGENTS.md", out)
        self.assertIn("import @docs/missing.md points at nothing", out)
        self.assertRegex(out, r"dead\.mdc  its scope src/\*\*/\*\.vue matches no file")
        self.assertRegex(out, r"never\.mdc  never loads by itself")
        self.assertNotRegex(out, r"fine\.mdc?  (its|never)")

    def test_codex_limit_and_import_cost(self):
        self.start("- A true line about orders.\n" * 1300, {"CLAUDE.md": "@AGENTS.md\n@docs/big.md\n", "docs/big.md": "x" * 8000})
        out = self.run_it("check", code=4)
        self.assertIn("Codex stops reading at 32 KB", out)
        self.assertIn("imports docs/big.md (about 2,000)", out)

    def test_ci_gate_nobody_mentions(self):
        self.start("- Run `pnpm test`.\n", {".github/workflows/ci.yml": "jobs:\n  a:\n    steps:\n      - run: pnpm typecheck\n      - run: pnpm test\n"})
        self.assertIn("CI runs typecheck, which no instruction file mentions", self.run_it("check", code=0))

    def test_orders_to_edit_generated_files(self):
        made = {"src/api/client.ts": "// Code generated by openapi. DO NOT EDIT.\nexport const a = 1;\n", "openapi.yaml": "openapi: 3.1.0\n"}
        self.start("- To add an endpoint, edit `src/api/client.ts` by hand.\n", made)
        self.assertIn("sends an agent to edit `src/api/client.ts`, which is generated", self.run_it("check", code=4))
        self.write({"AGENTS.md": "- Never edit `src/api/client.ts`. Change `openapi.yaml` instead.\n"})
        self.assertNotIn("sends an agent", self.run_it("check"))

    def test_a_library_nobody_installed(self):
        self.start("- The API uses Express.\n", {"package.json": {"name": "a", "dependencies": {"hono": "4.0.0"}}})
        self.assertRegex(self.run_it("check"), r"says it uses Express, which no manifest lists")
        self.write({"package.json": {"name": "a", "dependencies": {"express": "5.0.0"}}})
        self.assertNotIn("no manifest lists", self.run_it("check"))

    def test_awkward_input(self):
        self.write({"a.txt": "x"})
        self.assertIn("No AGENTS.md", self.run_it("check", code=0))
        self.run_it("check", "nope.md", code=1)
        self.run_it("facts", "nope.md", code=2)
        self.write({"AGENTS.md": "", "package.json": "{ not json", "CLAUDE.md": "@CLAUDE.md\n@AGENTS.md\n---\n```\nunclosed\n"})
        self.run_it("check", code=0)
        self.run_it("facts", code=0)
        (self.root / "AGENTS.md").write_bytes(b"\xff\xfe\x00 `src/x` " * 50_000)
        self.run_it("check")
        self.write({"AGENTS.md": "`" + "x/" * 5000 + "a.ts`\n" + "eyJ" + "a" * 21 + ".eyJ" + "b" * 22 + "." + "c" * 21})
        self.run_it("check", "--all", "AGENTS.md")
        gone = subprocess.run([PY, str(SCRIPT), "facts", "--root", str(self.root / "nowhere")], capture_output=True, text=True)
        self.assertEqual(gone.returncode, 1)


if __name__ == "__main__":
    unittest.main()
