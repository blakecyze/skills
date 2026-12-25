---
name: litmus-bench
description: "Use when asked is it faster, is this heavy, why is it slow, benchmark this, or to speed up, optimise, or shrink a command, build, script, function, page, bundle, or interaction, and before claiming any performance win. Measures old against new, tells a real change from noise, and names the costliest files and functions. Not for motion feel (flow-motion) or flaky tests (litmus-flakes)."
---

# Litmus bench

Two timings prove nothing: the same command run twice can differ by more than most optimisations gain. Measure the old against the new together, and believe the interval.

```
node <skill>/scripts/bench.mjs cmd "npm run build" "npx vite build"     # A is old, B is new
node <skill>/scripts/bench.mjs fn compare.mjs                            # exports a, b, optional setup()
node <skill>/scripts/bench.mjs page dist                                 # is it heavy? URL, file, or build folder
node <skill>/scripts/bench.mjs page old/dist new/dist                    # which is lighter to load?
node <skill>/scripts/bench.mjs page <url> --do "click #open; wait 300"   # what does this interaction cost?
```

`<skill>` is this file's folder. Needs Node 22, and a Chromium browser for `page`; installs nothing. `--help` lists the flags. It stops once the answer is clear, or near `--time` seconds (default 60). If it asks for more time, give it more.

## Work

1. **Measure first.** Run it on the thing as it is, with input as large as users have, and keep the output outside the repository: add `| tee /tmp/bench-before.txt`.
2. **Take the biggest cost.** `page` lists the largest files and the costliest functions. For a command or function, use the language's own profiler. Halving something that takes 3% of the time gains 1.5%.
3. **Change one thing**, keeping a copy of the old version so both can run side by side. Between commits, use [references/compare-commits.md](references/compare-commits.md).
4. **Measure old against new with the same flags.** Keep the change on FASTER. On TOO CLOSE TO CALL or SLOWER, revert it, unless it earns its place some other way, and say so.
5. **After fixing an interaction, compare the load too**: the same command without `--do`. Work moved out of a click or scroll often lands there.
6. Repeat until the budget is met or the next cost is too small to matter.

| Evidence | Usual cause | Fix |
|---|---|---|
| High blocking time, one function on top | Work done at load that could wait | Defer it, split it, or move it to a worker |
| Most of a large script unused | One bundle for every route | Import on demand; swap the package named beside it |
| Layout ran hundreds of times | Reads size after writing style, in a loop | All reads first, then all writes |
| Slow largest paint, idle main thread | The hero image or font is found late, or is too big | Resize it, preload it, never lazy-load it |
| Late frames, little script | Large blurs, shadows, or repaints | Animate transform and opacity only |
| CPU time differs, elapsed time does not | Waiting on disk, network, or a lock | Do less waiting, or do it in parallel |

## Judgement

- Never rerun until B wins, and never quote the best run. One run, with its interval, is the result.
- Exit 0 covers FASTER and TOO CLOSE TO CALL, 4 is SLOWER or over budget, 1 is no verdict. Read the word before claiming a win.
- Only lines with a verdict are judged. Other rows, such as late frames, are clues.
- "Different output" or "different results" comes first. Fast and wrong is a bug. Pages get no such check, so look at both.
- Weigh production builds. A development server says nothing about users.
- When it prints UNFIT, comparisons still hold but absolute times do not. Plug in, switch off Low Power Mode, or close the programs it names.
- Under about 2%, prefer the simpler code.

## Report

Before and after medians, the change with its interval, the number of runs, the machine line, and the exact command. Name what was not measured: other machines, real phones, real networks, other browsers. For a reverted change, say what the run showed: slower, or no measurable difference.
