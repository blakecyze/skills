---
name: kanso-handoff
description: "Use before clearing context, switching sessions, or passing work on: \"before I /clear\", \"handoff\", \"save where we are\", \"package this session\", \"carry this over\". Also on \"continue where we left off\". Writes one short file the next session can start from. Not for permanent repo guidance (kanso-context)."
argument-hint: "[what to focus on]"
---

# Kanso handoff

Write what the next session would otherwise get wrong or work out again. Git already holds the rest.

## Pack

1. Run `git status --short`, `git log -5 --oneline`, and the check command, so the state is observed and not remembered.
2. Write `.claude/handoff.md`, replacing the old one. Hard limit 80 lines; most need 25. Leave out empty sections.

```markdown
<date, time> · <branch> @ <short sha> · <uncommitted: n files>

## Goal
<what the user wants, in their words>
## State
<done and checked, with the command> / <changed, not checked> / <not started>
## Decided
<choice: reason. Include what the user rejected and why>
## Next
1. <first action, exact enough to start cold: file, command, expected result>
## Traps
<what failed and why, what looks wrong but is deliberate>
## Running
<servers, ports, devices, open pages the next session needs>
```

3. The user's taste is the easiest thing to lose. Quote their corrections: "too chime-y, more like glass".
4. No secrets. Say where one lives, never what it is.
5. If `git check-ignore .claude/handoff.md` prints nothing, add the path to the file that `git rev-parse --git-path info/exclude` names.
6. End with exactly: `Saved. Start the next session with: read .claude/handoff.md and continue`

## Resume

Read the file, then compare its sha and file count with the repo now. Say in two lines what you are picking up and what changed since. Check anything marked "not checked" before building on it. Then do the first item under Next.
