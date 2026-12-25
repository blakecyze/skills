# Running mutate.py on awkward projects

## Make it fast

Each planted bug costs one run of the command, so the command decides the time.

| Runner | Narrow command |
|---|---|
| Vitest | `npx vitest related --run src/cart.ts` |
| Jest | `npx jest --findRelatedTests src/cart.ts` |
| pytest | `pytest tests/test_cart.py` (`-x` is added for you) |
| Go | `go test ./cart/` |
| Cargo | `cargo test --lib cart::` |
| Flutter, Dart | `flutter test test/cart_test.dart` |
| Swift | `swift test --filter CartTests` |

`--max` sets how many bugs (30), `--budget` how many seconds (540), `--jobs` how many copies run at once (up to 4). Bugs are planted most telling first and spread over files, functions and kinds. The first line of the report counts the ones not tried. `--list` shows them without running anything, and `--json` prints every count and the full lists.

## The clean run fails in the copy

The copy holds the working tree as it is now, ignored files included. Causes, in order of likelihood:

- **It fails in the project too.** Run the command there with `CI=1`, which is how the copy runs it. A snapshot that was never recorded fails under `CI=1`, and should.
- **A path outside the repository**, such as a sibling folder. Use `--in-place`.
- **Absolute paths baked in by a tool**: Xcode projects, CMake, some containers. Use `--in-place`.
- **A git worktree or submodule**: the copy has no `.git`, so tests that call git fail. Use `--in-place`.

`--in-place` edits the live file, one bug at a time, after saving the original in `.git/litmus-backup`. It restores the file on every exit. If the process is killed outright, the next run restores it, or `mutate.py --restore` does. Do not edit the files while it runs, and do not leave a dev server watching them.

## Reading odd results

- **One copy at a time**: the tests share a port, file or database, so copies collide. That will also make them flaky in CI.
- **Did not compile**: the type checker caught the bug. It counts for neither side.
- **Hung**: the bug caused an endless loop, and the timeout caught it.
- **Never checked, yet you can see a test calling it**: something on the way swallows errors, or the command runs other tests than you think.

A copy isolates files only. Tests that write to a shared database or a live service do so once per planted bug. Point them at something disposable first.
