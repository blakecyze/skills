---
name: kanso-commit
description: "Use when asked to commit, split work into commits, push, or write a pull request title and description. Matches the repo's own message style, keeps unrelated changes apart, catches secrets and leftovers, and credits nobody but the author. Not for reviewing the code (kanso-audit)."
argument-hint: "[commit | push | pr] [hint]"
---

# Kanso commit

History is read by people with a problem. Tell them why.

## Commit

1. Read `git status --short`, the full diff, and `git log -15`. Copy the log's style exactly: prefixes, tense, case, length, bodies or none. A commitlint config outranks the log.
2. Hold back what should not ship: secrets and `.env` files, debug prints, `.only` and skipped tests, commented-out code, stray files, large binaries. Name what you held back. Something already staged was probably meant.
3. Group by reason. Each commit does one thing, and the tests would pass at each. Three lines for one fix is one commit. Use `git add -p` or paths when groups share a file, never `git add .` across groups.
4. Subject: what it does, under 60 characters. Body only when the diff cannot explain itself: the problem, the consequence, the choice you rejected. If you do not know why, say what and leave it there. Never invent a reason.
5. Commit when asked to commit. Ask first only when the grouping is a real judgement call or something looks unsafe. Push only when asked.

## Pull request

Use the repo's template and the voice of its last few merged ones. Lead with what changes for the user, then why. Then only what a reviewer cannot see: the risky part, what you ran and its result, what is left out. A 40-line change gets two sentences. Say where to start reading when it is over 400. Show the text before opening it.

## Never

- Credit a tool or assistant, in trailers, footers, or prose.
- Amend, rebase, or force-push commits that others may have.
- Skip hooks with `--no-verify`. Fix what the hook found, or report it.

Finish with `git log --oneline` for what you made, and `git status --short` if anything is left.
