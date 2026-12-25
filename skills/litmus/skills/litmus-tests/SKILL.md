---
name: litmus-tests
description: "Use when writing, fixing or reviewing tests, when asked whether tests are any good, would catch a bug, or are fake green, after a bug fix that needs a regression test, or when a test is flaky, intermittent, or passes locally and fails in CI. Plants small bugs in the changed code and lists the ones no test noticed; reruns flaky tests and names the likely cause. Not for speed (litmus-bench)."
---

# Litmus tests

A passing test proves nothing until you have seen it fail. Plant a bug and watch.

```
python3 <skill>/scripts/mutate.py "npx vitest run src/cart.test.ts"
python3 <skill>/scripts/flakes.py "pytest tests/test_login.py"
```

`<skill>` is this file's folder. Needs Python 3.9; installs nothing. `mutate.py` aims at the lines changed on this branch, uncommitted work included. `--file PATH` (with `--lines A-B`) or `--all` aims elsewhere; outside a git repository, give one of them. Exit code 4 means bugs were missed, not that the tool failed. Bugs go into a throwaway copy, never your files. It reads JS, TS, JSX, Python, Dart, Swift, Go, Rust, Kotlin, Java, Ruby and PHP. Give the narrowest command that covers the code. Read [running.md](references/running.md) when only the copy fails, or a run takes minutes.

## Work

1. **Bug fix: test first.** See the test fail on the broken code, for the reason in the report. Then fix.
2. **Run `mutate.py`** once the tests pass. It plants at most 30 bugs, spread over functions and kinds. When the first line says some were NOT TRIED, raise `--max`, or report how many.
3. **Kill what it missed.** Add or sharpen an assertion that fails with the bug and passes without it. `catch it` says what kind.
4. **Judge the rest.** Some bugs change nothing anyone could see: `<` for `<=` when both give the same answer, a tuning number, a cache. Leave them and say why.
5. **Run it again** with the same command.
6. **Look for missing checks yourself.** Planting only breaks code that exists. Try input each function should refuse: negative, empty, duplicate, too large.

| Output | Usual cause | Fix |
|---|---|---|
| NEVER CHECKED | No test reaches it, or errors are swallowed | Test it through whatever uses it |
| Hardly anything checks it | Assertions stop at "defined", "called" or an unread snapshot | Assert the exact values that come out |
| `remove call`, `return early` | The collaborator is a mock | Use a small fake and assert its final state |
| `boundary`, `off by one` | Inputs sit far from the limit | Test the limit and its neighbour |
| `empty catch body`, `remove throw` | Only the happy path runs | Make it fail and assert what the user gets |
| Assignment or `.strip()` removed | Only return values are checked, with tidy inputs | Assert the state afterwards; pass stray spaces, mixed case |
| `drop await` | The fake resolves at once | Resolve it late, or reject it |

## Flaky tests

`flakes.py` reruns the tests as given, shuffled, one at a time, alone, under load and in other time zones. It reports the failure rate and likely cause, and with pytest the test that pollutes the failing one.

- Keep the first failing log.
- Fix the cause. A longer sleep, a retry or a skip hides it. Quarantine only if the user agrees.
- Afterwards run `flakes.py --count-only --runs N` with the N it printed.

## Rules

- Never weaken, skip or delete an assertion, or refresh a snapshot, to get green. If it is wrong, show why.
- Assert what a caller or user can observe, not how the code does it.
- Expected values come from the requirement or from working it out by hand, never from what the code printed.
- If a planted bug exposes a real one, report it before writing a test that locks it in.

## Report

Bugs planted, caught, missed and not tried, before and after. Misses you judged harmless, and why. Missing checks you found. What was not run. "0 missed" covers only the bugs that were planted.
