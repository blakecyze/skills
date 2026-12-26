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
present = {p.parent.parent.name: p.parent.parent for shelf in (".", "skills", "deprecated") for p in (ROOT / shelf).glob("*/.claude-plugin/plugin.json")}

for name in sorted(set(present) ^ set(listed)):
    errors.append(f"{name}: in {'the marketplace but not on disk' if name in listed else 'the repo but not in the marketplace'}")
for name in sorted(set(present) & set(listed)):
    library = present[name]
    manifest = json.loads((library / ".claude-plugin/plugin.json").read_text())
    if listed[name]["source"] != f"./{library.relative_to(ROOT)}":
        errors.append(f"{name}: the marketplace points at {listed[name]['source']}")
    if manifest["name"] != name:
        errors.append(f"{name}: plugin.json calls itself {manifest['name']}")
    if manifest["description"] != listed[name]["description"]:
        errors.append(f"{name}: the marketplace and plugin.json describe it differently")
    if library.parent == ROOT / "skills" and f"## {manifest['version']}" not in (library / "CHANGELOG.md").read_text():
        errors.append(f"{name}: no changelog entry for {manifest['version']}")

bundle = json.loads((ROOT / "all/.claude-plugin/plugin.json").read_text())["dependencies"]
if bundle != sorted(name for name, library in present.items() if library.parent == ROOT / "skills"):
    errors.append("all: does not install exactly the libraries in skills/")

readme = (ROOT / "README.md").read_text()
for page in ("README.md", "evals/README.md", "deprecated/README.md"):
    for path in re.findall(r"(?:\]\(|src=\")((?!https?:|#)[^)\"#]+)", (ROOT / page).read_text()):
        if not (ROOT / page).parent.joinpath(path).exists():
            errors.append(f"{page} links to {path}, which does not exist")
for skill in sorted((ROOT / "skills").glob("*/skills/*/SKILL.md")):
    if str(skill.relative_to(ROOT)) not in readme:
        errors.append(f"README.md does not mention {skill.parent.name}")

current = list((ROOT / "skills").glob("*/skills/*/SKILL.md"))
retired = list((ROOT / "deprecated").glob("*/skills/*/SKILL.md"))
shelf = (ROOT / "deprecated/README.md").read_text()
for skill in sorted(retired):
    # Without this flag a plain install would bring the old skills back.
    if "\nmetadata:\n  internal: true\n" not in skill.read_text().split("---\n")[1]:
        errors.append(f"{skill.parent.name}: deprecated but not marked internal")
    if f"`{skill.parent.name}`" not in shelf:
        errors.append(f"deprecated/README.md does not mention {skill.parent.name}")
for name in {s.parent.name for s in retired} & {s.parent.name for s in current}:
    errors.append(f"{name}: both current and deprecated")

print("\n".join(errors) or f"{len(set(s.parents[2] for s in current))} libraries, {len(current)} skills, {len(retired)} deprecated, all consistent")
sys.exit(bool(errors))
