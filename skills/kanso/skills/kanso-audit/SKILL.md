---
name: kanso-audit
description: "Use when asked to review, audit, check, or look over code, a diff, branch, or PR, or to clean up, simplify, tighten, refactor, or de-slop it, or when code feels bloated. Also for \"is this ready to merge\", \"harsh\" or \"nuclear\" structural reviews, and a second opinion from codex or cursor. Finds real bugs, then takes added code out piece by piece to see what the tests never miss. Not for tracing changes to the request (kanso-unasked)."
argument-hint: "[path|branch|PR] [nuclear] [second opinion]"
---

# Kanso audit

Make the change right, then make it smaller. Delete before you add: every line earns its place.

```
python3 <skill>/scripts/earn.py --check "<test command>" [--base REF] [paths]
```

In a throwaway copy, uncommitted work included, it takes out each added function, guard, handler, and statement, runs the check, and lists what nobody missed. `<skill>` is this file's folder. Needs Python 3.9 and git.

The check runs once per removal: pick the narrowest one that covers the change, stop it at the first failure (`pytest -x`, `vitest run --bail 1`), and never use one that deploys or writes to a shared database. Exit code 4 means it found something. Without `--check` it prints static facts only. For a large branch, add `--budget 500` and run it in the background.

## Work

1. **Read the intent:** the request or PR text, the repo's agent notes, and enough neighbouring code to know its habits. For a PR that is not checked out, work in a `git worktree` of its branch.
2. **Start earn.py**, and read the diff while it runs.
3. **Bugs first.** Follow each changed path with input that is empty, huge, negative, repeated, concurrent, or hostile, from another folder, and with the service behind it down. Check callers the diff does not show.
4. **Prove each bug.** Run something that shows it: a failing test, a one-line script. If you cannot, mark it `unverified`.
5. **Judge what earn.py printed.** Unproven code is not wrong code: validation, security checks, and cleanup usually need the test, not the delete key.

| It says | It means | Do |
|---|---|---|
| Guard or branch, unproven | Phantom guard, or a missing test | Read the callers: can that state happen? A typo, an empty list, a negative total? Test it if so, delete it if not |
| Error handler, unproven | Defensive theatre, or an untested failure | Ask before removing: callers will see the error |
| `never runs; nothing refers to it` | Dead | Delete |
| Untested edit | The old lines do as well | For a fix, write the test that fails without it |
| Never loaded | No test reaches that file | Find a check that does, or say so |
| Duplicate | Written twice, or a vanilla reimplementation | Call the existing one |
| Never passed, one implementation | Premature abstraction | Inline it |
| Changed tests pass on the old code | Fake test coverage, unless it is a refactor | Test what changed |

## Report

Worst first, one line each, then stop:

```
1. src/pay.ts:88  bug: a retry charges twice, because the key is made inside the loop (ran it: 2 charges)
2. src/pay.ts:31  phantom guard: `if (!user)` cannot happen after requireUser (-3 lines)
```

Say what goes wrong for whom. Leave out what a linter catches and anything you would not fix yourself. Zero findings is a fine result: say what you checked. End with an offer to fix.

## Fix

- A plain review is read-only: wait for the answer.
- "Clean this up" covers cuts that keep behaviour. Make them now, and leave public names alone.
- Changes to behaviour are always asked about, including removing a handler that hides errors. A bare "yes" to a mixed list covers only the cuts.
- Write a bug's failing test before its fix. Keep refactors and behaviour changes in separate commits.
- If a cut breaks a test, it changed behaviour: put it back. Never edit a test to make a cut pass.

Finish with the project's own check command, its exit code, and the lines before and after. If there is no check, say the result is unverified.

For "nuclear", "harsh", or a whole module, open [references/structure.md](references/structure.md). For a second opinion or "council", open [references/second-opinion.md](references/second-opinion.md).
