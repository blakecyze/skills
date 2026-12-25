---
name: kanso-context
description: "Use when setting up, writing, or fixing a project's AGENTS.md, CLAUDE.md, or Cursor rules: \"set up agents.md\", \"walk me through it\", \"audit my CLAUDE.md\", \"it's too long\", or \"agents keep making the same mistake here\". Researches the repo and its git history, interviews the owner briefly, writes a short file, and tests every line against the code. Not for READMEs (mimesis-human) or writing skills."
argument-hint: "[a context file to repair, or nothing]"
---

# Kanso context

Agents read this file on every turn, so each line must prevent a mistake they would otherwise make. In published tests, context files raised cost by over 20% and overviews did not help.

```
python3 <skill>/scripts/context.py facts     # what the repo and its history already prove
python3 <skill>/scripts/context.py check     # which existing lines are false, wasted, or doubtful
```

`<skill>` is this file's folder. Run it from the project. Needs Python 3.9 and only reads.

## Work

1. **Research.** Run both. Open the files and commits behind the three strongest findings, so you can ask about causes.
2. **Say what you have in three lines**: what the repo already answers, what is wrong with any existing file, where agents probably slip.
3. **Interview.** One question a message, two if they belong together, about five in all. Ask only what the code cannot show, quote the evidence, and offer the answer you would bet on. Let each reply choose the next question, and do not draft before you know what makes a change done. If they say "just do it", or nobody can answer, take your best answers and list them as guesses at the end.
4. **Draft and show it.** For an existing file, show deletions first, each with its reason. Take edits, then write it. Tests and fixes you spot on the way are suggestions for the report.
5. **Run `check` until it exits clean.** Correct a false line, delete a wasted one.
6. **Offer to prove it**: one small task by a fresh agent with the file, and one without. See [references/prove.md](references/prove.md).

| Evidence | A question worth asking |
|---|---|
| A fix rewrote the previous change, repeatedly | "`lib/tax.ts` was corrected straight after 4 of its 9 changes, last for rounding. I think it must round per invoice, not per line. Right?" |
| Files move together, neither names the other | "`plans.ts` and `receipt.html` changed together 4 times out of 4. Is that a rule, and is there a third place?" |
| A push deploys, a script touches real systems | "`main` deploys on push. May an agent push, or stop at a pull request?" |
| The repo disagrees with itself | "npm and pnpm lockfiles are both here. CI uses pnpm, so I would keep that. Agreed?" |
| Nothing in the code shows it | "What did an agent last do here that you had to undo?" "What must be true before you call a change done?" |

## The file

Keep a line only if an agent would get it wrong without it and it is true today. Aim under 60 lines; 15 can be right. In this order:

1. **Commands**: exact, naming the one that proves a change works and any that hang or cost money.
2. **Boundaries**: what never to touch or run, and what to do instead.
3. **Conventions the code does not show**: the trap, with its reason in a few words.
4. **Read when needed**: a path and when to open it. Docs shipped inside an installed package beat a model's memory.

Write as you would to a capable new colleague: plain statements and real paths, with no summary, folder tour, emoji, or shouting. "Round tax once per invoice in `lib/tax.ts`; per line loses pennies" is a rule. "Handle money carefully" is noise.

Some things belong elsewhere, so say so instead of writing them down. Must happen every time: a hook, linter rule, or CI step. Long and occasional: a skill or a doc. True in one folder: a nested `AGENTS.md`.

Keep one source of truth, `AGENTS.md`. For Claude Code, `CLAUDE.md` is the single line `@AGENTS.md`.

## Report

Lines and tokens before and after, what was cut and added, the last `check` result, guesses to confirm, and any hook worth adding. Do not commit unless asked. When an agent slips later, add one line about that slip.
