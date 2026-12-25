---
name: mimesis-human
description: "Use when writing or fixing words people will read: humanise this, it screams AI, make it concise, punchier, more casual, blunter or warmer, match my voice, or follow this example post with real data. Covers X and LinkedIn posts, READMEs, changelogs, release notes, emails, and prompts for a model. Measures a draft against the person's own writing and its source facts. Not for interface design (mimesis-design) or code."
argument-hint: "[text or file] [what it is for]"
---

# Mimesis human

Writing sounds like a machine when it has nothing to say. Get the facts and the opinion first, then the voice, then cut, then check.

```
python3 <skill>/scripts/lint.py draft.md --from original.md     # tells, invented facts, old and new size
python3 <skill>/scripts/voice.py learn <their own writing>      # replaces the last profile; then: show
python3 <skill>/scripts/voice.py compare draft.md               # how the draft differs from them
```

`<skill>` is this file's folder. Needs Python 3.9. The voice file is private and lives outside the repo. Never commit it.

Asked only whether it sounds like AI? Run the linter, list what you found by line, and edit nothing.

## Work

1. **Save the original** text or notes to a temp file. It is the only source of facts.
2. **Find the content**: numbers, names, dates, what broke, what was chosen and why, what the writer thinks. Look in the repo, commits, and conversation, and add what you find to that file. Ask once, three questions at most. Anything still missing becomes `[need: signups since launch]` in the text. Never invent a fact, quote, feeling, or experience.
3. **Get the voice** from `voice.py show`. With no profile, learn from writing they have shared, or ask for some. Copy the habits and leave the topics, the anecdotes, and any "I" the source does not support. With no samples, pick from [references/voices.md](references/voices.md).
4. **Write from the fact list with the old draft closed.** Line edits keep the machine's skeleton. Open with the fact a reader would repeat to a friend.
5. **Cut** warm-ups, recaps, and any sentence that would fit someone else's post. "Concise" means about half, facts kept.
6. **Check** with lint, and compare if there is a profile. Repair a tell by rethinking the sentence, since a synonym leaves the shape. Confirm or remove every fact listed as NEW. It only spots numbers, names and quotes, so compare claims such as "works offline" with the source yourself.
7. **Read it as a stranger.** The linter misses more than half of fluent machine prose, so silence proves little. Look for paragraphs that all land neatly, points given equal weight, a moral at the end, and a cost the source admits but the draft hides. If it is clean and still wrong, open [references/rewrites.md](references/rewrites.md).

**Following an example post:** copy its order, line lengths, punctuation, and how it opens and stops. Take none of its facts. Give `--from` their notes only, so anything leaked from the example shows as NEW.

## Formats

| For | Give it | Leave out |
|---|---|---|
| X post | One fact or opinion, the number in line one, under 280 characters | Hashtags, a closing question |
| LinkedIn | What happened and what it cost, 80 to 150 words in real paragraphs | One-line paragraphs, the lesson |
| README | What it does in a sentence, a command that runs, real output, limits | Adjectives, emoji headings |
| Changelog | A line per change a user would notice: what was wrong, what happens now | "Various improvements", refactors |
| Release notes | The biggest change with before and after, then who has to act | Thanks, excitement |
| Email | The ask and the date in the first two lines | Hoping it finds them well |

If the reader is a model, skip the linter and use [references/prompts.md](references/prompts.md).

## House rules

- No em dashes or stand-ins. `--allow-dashes` only when the person asks.
- Keep their spelling, British or American. Never plant a typo to look human.
- A finding that is how this person really writes can stay. `--voice FILE` on the linter skips their known habits.
- Never promise that text will pass an AI detector.

## Report

The text, then at most one line: `412 to 187 words. Needs: launch date.` Explain changes only when asked. Edit the file in place if they gave you one.
