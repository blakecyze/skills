# Changelog

## 1.1.0

- Halve the instructions.
- Refuse to run when `.wipe`, or anything in the run's folder, is a symlink. `clean --all` could delete a folder outside the project through one.
- Give branches and runs named outside a-z their own folder. They used to share `index`. Plain names keep their folders; to reach an older run, pass its folder name to `--run`.
- Stop `embed --out` when the folder already holds files of the same names that Wipe did not write.
- Keep a complete screenshot when Chrome fails while shutting down, and try once more when there is none.

## 1.0.1

- Draw clip labels and the version strip about 1.6 times larger, so they stay readable when a clip plays at phone width.

## 1.0.0

- Save each UI pass as a numbered version, captured with headless Chrome, Playwright, or screenshots you supply.
- Compare any two versions on a page with wipe, side by side, onion skin, and diff modes.
- Render a looping MP4 and GIF that wipe through the versions, with an optional receipt card of measured numbers.
- Write a standalone before/after snippet for docs or a portfolio.
- Rebuild an old git ref in a temporary worktree to recover a baseline after the edits have started.
- Warn when two versions were captured under different conditions.
