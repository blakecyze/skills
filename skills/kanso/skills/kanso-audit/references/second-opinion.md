# A second opinion from other agents

Open this when the user asks for one. It sends their code to another company's service, so never start it on your own initiative.

```
bash <skill>/scripts/second.sh <base> [codex] [cursor]
```

`<base>` is the branch or commit to compare with: `main`, or `HEAD` for uncommitted work only. Name the tools the user named, or leave them out to ask every one installed. Skip the tool you are running in. Allow about 6 minutes, in the background if your shell has a shorter limit.

Each reviewer works read-only in a throwaway worktree that includes uncommitted work. Ignored files such as `.env` are left behind, and the worktree is removed at the end. Models stay at the tool's own default.

Do your own review before reading theirs, so that you are not anchored.

## Merge

- The same defect within a few lines of the same file is one finding. Note who found it: `(you, codex)`.
- Agreement is a reason to look. Running it is the proof. Check every finding yourself, the ones you missed first.
- Keep a bug only one reviewer found if you can confirm it. Drop a style remark only one made.
- Where they disagree and nothing you can run settles it, show both positions in one line each.

Report in the normal format, with one line on top naming who took part and who failed. The Fix rules in SKILL.md still apply.
