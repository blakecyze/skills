---
name: overnight-passes
description: "Use when asked to keep improving something alone, for a number of passes or until a time: \"15 more passes\", \"iterate overnight\", \"I'll be asleep\", \"keep my laptop awake\", \"handle it while I'm away\". Also to undo: \"put it back how it was\", \"go back to the version before\". Saves every pass, drops what is worse, rewinds to any. Not for one-off tasks or comparing finished versions (wipe)."
argument-hint: "[goal] [N passes | until HH:MM]"
---

# Overnight passes

Every pass must beat the last kept one, or it goes. The ledger remembers, so you do not have to.

```
python3 <skill>/scripts/passes.py start --goal "calmer pricing page" --until 07:00 --check "npm test" --awake --shot <temp>/0.png
```

`<skill>` is this file's folder, and `passes` below stands for `python3 <skill>/scripts/passes.py`. Needs git and Python 3.9; the branch, staging area and stash are never touched. Give `--passes N`, `--until`, or both. `--awake` holds the machine awake until then, 12 hours at most, and `finish` releases it. Pick a `--check` that is quick, passes today, and would fail if you broke something. If `start` says files changed while the check ran, settle them with `keep` or `drop` before pass 1: they may be the owner's. `passes --help` lists the rest. Put `passes status` in your task list: after any break or cleared context, run it first and carry on from what it says.

## Each pass

1. **Look at the real thing.** Take the screenshot, run the benchmark, use the feature. Name the single weakest point, as the owner would.
2. **Change that one thing.** Take a different lens from last time: layout, type, colour, motion, copy, empty and error states, small screens, speed, access, code.
3. **Look again**, same view and same conditions, and compare with the last kept pass.
   - Visible work: `passes blind <new.png>` gives you A and B in a random order. Hand them to a fresh subagent with the printed question, then `passes blind --pick A|B|tie`. With no subagent, compare them yourself and say in the report that the judge was not independent.
   - Speed: measure several times before the change and after. A gain smaller than the spread between runs is a tie.
4. **Decide.** Better: `passes keep "<lens>: <what the owner would notice>" --shot <new.png> --score lcp=1240`. Worse, or a tie: `passes drop "<why>"`, which puts the last kept pass back.

Read every `note:` line. It means this pass undoes an earlier one, repeats a dead end, or the screenshot did not change.

Two failed tries at one weakness: drop it and choose another. When nothing you can find beats the last pass, finish early and say so. Do not fill the hours with sideways changes. Equally, do not stop while `status` shows time left and you can still name a weakness.

## Nobody is watching

- Stay inside the repository. No pushes, deploys, purchases, messages, global installs, or deletions elsewhere, and no commits unless asked.
- Never edit the check, or a test it runs, to get a pass through.
- A question only the owner can answer: `passes park "<question>" --did "<sensible default you took>"` and go on.
- If something blocks you, try the harmless routes, then park it and work on something else.
- Files you did not change are moving: the owner may be back. Stop and ask before `drop` or `back`.
- Submodules, nested repositories and ignored files are not saved, so leave them alone. Databases and remote services do not rewind either.

## Putting things back

`passes back 3` restores all of pass 3. `passes back 3 src/mascot.css` restores one file and leaves later work alone, which is usually what "put him back" means. Find the pass in `passes status`. Files the owner never committed are never deleted, and it says so when one stays. The present is saved first, so `back` can itself be undone, and it works after the run has finished.

## Morning

`passes finish` prints the report, makes a contact sheet, and lets the machine sleep. Open the sheet and check it before you send anything. Then write to the owner, shortest useful version first: the best change and its evidence, what changed in order, what was dropped and why, their questions, and the rewind commands. Say what you did not test. Give a judge's vote as a vote, never as proof.
