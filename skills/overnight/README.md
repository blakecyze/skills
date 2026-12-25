# Overnight

Leave an agent working and come back to something better, with a way back to any point. Every pass is checked against the last good one. If it is not better, it goes.

## Install

```bash
npx skills@latest add blakecyze/skills --skill overnight-passes
```

For a local clone, replace `blakecyze/skills` with `.` from the repository root. Claude Code can use `/plugin marketplace add blakecyze/skills` followed by `/plugin install overnight@cyze`.

## Use

```text
15 more passes on the pricing page. Keep my laptop awake.
Iterate on load time until 7am, I'll be asleep.
Put the mascot back how he was before we moved him.
```

[passes.py](skills/overnight-passes/scripts/passes.py) is the ledger and the ratchet:

- It saves the whole working tree before the first change and after each kept pass, untracked files included.
- It runs your check and refuses a pass that breaks it.
- It notices when a pass undoes an earlier one or repeats a dead end.
- It hands two screenshots to a judge in a random order, so the new one gets no favours.
- It holds the machine awake, and lets go when the run ends or its time is up.
- It writes a morning report and a contact sheet.

Going back restores a pass byte for byte, then reads the disk again to prove it. What you had is saved first, so going back can be undone too.

## What it touches

Passes are ordinary git commits under `refs/passes/`, and the ledger sits inside the git folder. Your branch, staging area and stash are left alone, and nothing appears in a diff or an ordinary push. `git push --mirror` would send them, and `git log --all` shows them. `passes.py forget RUN` deletes a finished run.

## Limits

- Needs git, Python 3.9 or later, and macOS or Linux. The contact sheet is HTML, plus a PNG when a Chromium browser is installed.
- Ignored files, submodules, nested repositories, databases and remote services are not saved. Ignored files are never deleted.
- Files you had before the run and never committed are not deleted, even when going back to a pass that lacks them.
- Untracked files that are not ignored are copied into the git folder, secrets and large files too. Ignore them before a run if that matters.
- Closing a laptop lid still puts it to sleep.
- The check decides what counts as broken. A weak check lets weak passes through.

Tests: `python3 -m unittest discover -s skills/overnight/tests/overnight-passes` from the repository root.

MIT. See [LICENSE](LICENSE).
