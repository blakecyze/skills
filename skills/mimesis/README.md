# Mimesis

> μίμησις: imitation.

Writing that sounds like the person who signs it. One skill reads your own posts to learn how you write, works from your facts, and checks the draft for machine habits and invented claims.

## Install

```bash
npx skills@latest add blakecyze/skills --skill mimesis-human
```

In Claude Code: `/plugin marketplace add blakecyze/skills`, then `/plugin install mimesis@cyze`.

## Use

```text
this screams AI, fix it
write it like my last post, but with the numbers from the changelog
make it half as long
```

[mimesis-human](skills/mimesis-human/SKILL.md) covers posts, READMEs, changelogs, release notes, emails, and prompts for a model. Its two scripts run on their own as well:

```bash
python3 lint.py draft.md --from notes.md    # machine habits, and any number, name or quote the notes do not contain
python3 voice.py learn my-posts/            # measures how you write; the profile stays on your machine
python3 voice.py compare draft.md           # where the draft stops sounding like you
```

## Limits

- The linter finds habits, so a clean result is weak evidence. It misses more than half of fluent machine prose.
- `--from` compares numbers, names and quotes. It cannot see an invented claim that has none.
- One voice profile per machine. Learning a second replaces the first.
- No promise about AI detectors. They also flag real people.

Version 1.0 folds six skills into one. `mimesis-concise`, `mimesis-tone`, `mimesis-compile` and `mimesis-principles` became parts of it, and the design checks moved to Flow.

MIT. See [LICENSE](LICENSE).
