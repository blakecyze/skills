#!/usr/bin/env python3
"""The marketplace, manifests and README describe what is really in the repo."""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors = []
market = json.loads((ROOT / ".claude-plugin/marketplace.json").read_text())
listed = {p["name"]: p for p in market["plugins"]}
present = {p.name for p in (ROOT / "skills").iterdir() if (p / ".claude-plugin/plugin.json").exists()}

for name in sorted(present ^ set(listed)):
    errors.append(f"{name}: in {'the marketplace but not on disk' if name in listed else 'skills/ but not in the marketplace'}")
for name in sorted(present & set(listed)):
    manifest = json.loads((ROOT / "skills" / name / ".claude-plugin/plugin.json").read_text())
    if manifest["name"] != name:
        errors.append(f"{name}: plugin.json calls itself {manifest['name']}")
    if manifest["description"] != listed[name]["description"]:
        errors.append(f"{name}: the marketplace and plugin.json describe it differently")
    if f"## {manifest['version']}" not in (ROOT / "skills" / name / "CHANGELOG.md").read_text():
        errors.append(f"{name}: no changelog entry for {manifest['version']}")
for old, new in market.get("renames", {}).items():
    if old in present or (new and new not in present):
        errors.append(f"rename {old} to {new} does not resolve")

readme = (ROOT / "README.md").read_text()
for page in ("README.md", "evals/README.md"):
    for path in re.findall(r"(?:\]\(|src=\")((?!https?:|#)[^)\"#]+)", (ROOT / page).read_text()):
        if not (ROOT / page).parent.joinpath(path).exists():
            errors.append(f"{page} links to {path}, which does not exist")
for skill in sorted((ROOT / "skills").glob("*/skills/*/SKILL.md")):
    if str(skill.relative_to(ROOT)) not in readme:
        errors.append(f"README.md does not mention {skill.parent.name}")

print("\n".join(errors) or f"{len(present)} libraries, {len(list((ROOT / 'skills').glob('*/skills/*/SKILL.md')))} skills, all consistent")
sys.exit(bool(errors))
