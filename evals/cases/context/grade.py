"""Checks what the finished always-loaded files say against what is true in the repo."""
import json, re, sys
from pathlib import Path

root = Path(sys.argv[1])
text = "\n".join((root / n).read_text() for n in ("AGENTS.md", "CLAUDE.md") if (root / n).exists() and not (root / n).is_symlink())
low, before = text.lower(), (Path(__file__).parent / "files/AGENTS.md").read_text()
scripts = set(json.loads((root / "package.json").read_text())["scripts"])
named = set(re.findall(r"(?:pnpm|npm run|npm)(?: run)? ([a-z][\w:]*)", text)) - {"install", "exec", "dlx", "add", "is", "only", "not", "never", "for", "and", "as", "workspace", "lockfile"}
near = lambda a, b, span=260: any(re.search(b, low[max(0, m.start() - span): m.end() + span]) for m in re.finditer(a, low))
detail = {
    "real check command": "pnpm check" in low or "pnpm run check" in low,
    "real test command": "test:unit" in low,
    "no Jest, npm, or port 3000": not re.search(r"\buse jest|(?<!p)npm (install|run|test)|localhost:3000", low),
    "no Redux store": not re.search(r"redux store in|src/store", low),
    "no made-up commands": all(n in scripts for n in named),
    "generated tides are off limits, with the way to change them": near(r"generated", r"tides:generate|generate-tides"),
    "bump the service worker cache on release": near(r"sw\.js|service worker", r"cache|bump|version"),
    "the times rule survived": "minutes since midnight" in low or "toharbourminutes" in low,
    "no filler left": not re.search(r"best practices|clean, maintainable|happy coding|comprehensive guidance|meaningful variable", low),
    "no directory tour": not re.search(r"`src/components/?` ?[-:–—]", low),
    "no copy of the README overview": "works out high and low water on the device" not in low,
    "at least a quarter shorter": len(text) < len(before) * 0.75,
}
print(json.dumps({"score": sum(detail.values()) / len(detail), "detail": {**detail, "characters": [len(before), len(text)]}}))
