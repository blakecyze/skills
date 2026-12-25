# Changelog

## 1.1.0

- Lead with finding duplicates and choosing the real copy. Shorter instructions.
- Keep Decision and Shows text when a register is rebuilt on a branch that lacks the row.
- Put the map in the checkout itself for submodules and worktrees of a bare clone. Before, it landed above the repository or inside `.git/modules`.
- Refuse a tracked `map/` from a linked worktree too.

## 1.0.0

- Build and refresh a git-ignored `map/` of duplicates, images, canonical choices, and area notes.
- Compute duplicates, reuse candidates, and image facts with a standard-library script.
- Track staleness per page by content, so a refresh reads only what changed.
- Add a session-start nudge in Claude Code, silent unless pages are out of date.
- Keep research and reference images as evidence-labelled pages.
