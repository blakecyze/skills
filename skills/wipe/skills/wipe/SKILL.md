---
name: wipe
description: "Use to keep, compare, or show versions of a UI: \"wipe as we go\", \"snapshot this version\", \"before and after\", \"which pass was better\", \"show me what changed\", \"make a before/after GIF or video\". Web pages and native app screenshots. Not for pass/fail visual tests, or for recording an interaction (demo-reel)."
argument-hint: "[snap|show|clip] [route…] [note]"
---

# Wipe

Keep every UI pass as a version, compare any two on a slider page, and render the change as a clip.

`python3 <skill>/scripts/wipe.py <command>` from inside the project, with `<skill>` this file's folder. With no verb: `snap` when nothing is saved yet, otherwise `show`.

| Command | Does |
|---|---|
| `snap [routes] --note "…" --url <base>` | Saves the next version. Later snaps reuse the routes, viewport, theme, and URL |
| `snap [route] --note "…" --image <png>` | Saves a screenshot you took, for native apps. One `--image` per route |
| `show [A B]` | Opens a page comparing two versions: wipe, side by side, onion skin, diff |
| `clip [--versions 0,2,3]` | Writes `clip.mp4` and `clip.gif`. `--receipt`, `--outro "…"`, `--scroll`, `--no-loop`, `--out <dir>` |
| `embed A B` | Writes a before/after snippet for docs or a portfolio |
| `base <ref>` | Checks out old code in a temporary worktree and prints its path |
| `list` · `clean [--all]` | Shows runs · removes worktrees, and with `--all` the saved versions |

Snap flags: `--viewport 1280x800`, `--theme light|dark|both`, `--full` and `--measure` (both need Playwright), `--production` only when the user says the URL is a production build. `--run <name>` separates runs; the default is the branch.

## Work

1. **Baseline before the first edit**, noted `before`.
   If editing already began, the current state is not "before". Run `base HEAD` when the edits are uncommitted, or `base <commit before the work>`. Start that copy on a free port the same way the project starts, and snap it as v0 from the project folder, never from inside the worktree. Stop it, then snap the current state with `--url` back on the project's server.
2. **One snap per pass that changes what the user sees.** Write the note in their words, "tightened card spacing". Skip broken states.
3. **Same conditions every time**: data, sign-in, scroll position, device. The script checks viewport, theme, and routes, and prints `warning:` when they differ. Tell the user, then snap again with matching settings or leave that version out.
4. Stop every server you started and run `clean` when a base worktree is done. `.wipe/` is already kept out of git; never commit it.

Native screenshots: `xcrun simctl io booted screenshot <temp>/s.png`, or `adb exec-out screencap -p > <temp>/s.png`.

## Report

Say the version and its note, or give the path, and repeat every `warning:` and `note:` in plain words. Look at the clip or page before calling it good.

Exit 3 means an optional tool is missing: say what was not made and pass on the install line it prints. Clips need ffmpeg and Pillow. A receipt card shows measured numbers only when the first and last versions were both snapped with `--measure` on one host; numbers from localhost are labelled that way, so never call them production numbers. The diff view gives no percentage, so quote none.
