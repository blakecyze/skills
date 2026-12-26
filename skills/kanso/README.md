# Kanso

> 簡素: elimination of clutter.

I kept watching agents write code that ran fine and still felt puffy: a helper used once, a comment repeating the line under it, a fix reported as done that never reached the page. Kanso is for the working loop around the code. Six skills, each one something I ask for every week.

## Install

```bash
npx skills@latest add blakecyze/skills --skill kanso-audit still-broken kanso-context kanso-commit kanso-handoff kanso-unasked
```

In Claude Code: `/plugin marketplace add blakecyze/skills`, then `/plugin install kanso@cyze`.

## The skills

| Skill | Say | It |
|---|---|---|
| [still-broken](skills/still-broken/SKILL.md) | "still broken, looks the same" | Proves whether your change reached the page before touching the code again: stale server, cached file, overridden rule |
| [kanso-audit](skills/kanso-audit/SKILL.md) | "look over my branch", "it's bloated" | Finds bugs and code that has not earned its place, and proves a line is dead before cutting it |
| [kanso-context](skills/kanso-context/SKILL.md) | "set up agents.md, walk me through it" | Researches the repo and its history, asks about five questions, writes a short file, tests each line against the code |
| [kanso-commit](skills/kanso-commit/SKILL.md) | "commit this", "write the PR" | Splits by reason, in your repo's own style, and credits nobody but you |
| [kanso-handoff](skills/kanso-handoff/SKILL.md) | "I'm about to /clear" | Packs the session into one short file the next one can start from |
| [kanso-unasked](skills/kanso-unasked/SKILL.md) | "what did you add that I didn't ask for" | Traces every changed line to your words and cuts what you reject |

In Claude Code a small hook also lints each file as it is edited. It is silent when things pass or no linter is installed. Set `KANSO_VERIFY_HOOK=0` to turn it off.

## Moving from 0.x

`kanso-nuclear`, `kanso-refactor`, `kanso-council` and `kanso-principles` are now part of `kanso-audit`, and `kanso-pr` is part of `kanso-commit`. `kanso-task` and `kanso-prompting` are gone: current models do this unprompted. The old skills still work and are kept in `deprecated/` at the top of this repository. Your installer may leave the old folders behind, and you can remove them.

MIT. See [LICENSE](LICENSE).
