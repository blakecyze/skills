---
name: map
description: "Use when the same helper keeps being rebuilt, or to find duplicated code, components, or images and decide which copy is the real one: \"find the duplication\", \"we already have one of these\", \"which button is canonical\", \"map this repo\", \"refresh the map\". Also keeps reference images and research as pages agents can search. Not for AGENTS.md (kanso-context) or reviewing one branch (kanso-audit)."
argument-hint: "[scope] [build|refresh|check|dedupe|research] [apply]"
---

# Map

Record only what search cannot answer: which of several copies is canonical, what an image shows, what breaks when something else changes. Agents find the rest by searching, and overviews cost more than they help.

`python3 <skill>/scripts/map.py <command>` inside the repo, with `<skill>` this file's folder. Everything lives in a git-ignored `map/`.

| Command | Gives |
|---|---|
| `init` | Creates `map/` and ignores it. If it refuses a folder it did not make, ask |
| `scan` · `symbols [glob]` | Code by area · exports ranked by how many files mention them |
| `dupes --write` · `images --write` | Rebuilds a register and keeps the column you filled in, even for rows this branch lacks |
| `stamp [pages]` | Marks a page as true of the code today |
| `check` | Broken and stale pages, naming what changed. Exit 0 is clean |

## Dedupe

The usual reason to be here. `init` if needed, `dupes --write`, then open every location of each undecided row, largest first. Write `canonical: <path>` for the one that is most used, best tested, or best placed, or `accepted: <why>` when the likeness is coincidence. Report the rows worth merging. Edit source only when asked to: one group at a time, callers updated, tests run between groups. Stop at a failure you cannot explain.

## Build

1. `init`, `scan`. List vendored and generated paths in `map/.ignore`.
2. `dupes --write`, `images --write`. Open the images agents will choose between and fill in Shows.
3. `reuse.md`, a table of `Name | Where | Use when`: only names that mislead, or several alike with one right answer. Usually under 20 rows.
4. `notes/<area>.md` only for traps the code does not reveal. Most small repos need none.
5. `README.md`, under 80 lines, routes by task and links every page. Pages below it open with a title, `Up:` their parent, and `Covers:` the exact files they make claims about. No line numbers, no pasted code.
6. Add one line to `AGENTS.md` or `CLAUDE.md`, whichever exists: `Project map: map/README.md (git-ignored, may be absent). Before adding a component, helper, or image, check map/reuse.md and map/images.md.`
7. `stamp`, then `check` until clean.

To refresh, run `check`, reread only what it names, correct those pages, stamp those pages. For research that should outlast the session, follow [research.md](references/research.md).

Search it by path, `rg term map/`, because search tools skip ignored folders. In a worktree the map is in the main checkout, and the script finds it. Submodules and worktrees of a bare clone each keep their own.

Report the largest duplicates, the decisions, the `check` result, and any tracked file you touched.
