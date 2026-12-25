# Compare two commits

A worktree checks out the old commit in its own folder and leaves the current one, uncommitted edits included, alone. Pick a folder outside the repository.

```
OLD=$(mktemp -d)/old
git worktree add --detach "$OLD" main          # or a tag, a hash, HEAD~3
(cd "$OLD" && npm ci)                          # same lockfile, or dependencies are part of the comparison
```

**Commands.** `bench.mjs cmd "cd '$OLD' && npm test" "npm test"`. Clear caches with `--before` when a cold run is what matters; without it, both are measured warm.

**Functions.** Write a small file outside the repository:

```js
export { parse as a } from '/path/to/old/src/parse.js';
export { parse as b } from '/path/to/repo/src/parse.js';
export const setup = () => makeRealisticInput();
```

`setup()` returns the one argument passed to both. If the function takes several, wrap it: `export const a = ([x, y]) => old(x, y)`. TypeScript files load directly from Node 22.18.

**Pages.** Build both and compare the folders: `bench.mjs page "$OLD/dist" dist`.

If the page needs its own server, start the production server of each on its own port and compare the addresses:

```
(cd "$OLD" && npm run build && PORT=4101 exec npm start) & A=$!
(npm run build && PORT=4102 exec npm start) & B=$!
bench.mjs page localhost:4101/shop localhost:4102/shop
kill $A $B
```

Both must use the same data, environment, and build mode. Compare the `elements` row: a page that renders less will look faster.

**Clean up** the worktree, by the path you made: `git worktree remove "$OLD"`. Add `--force` only if all it holds is build output.
