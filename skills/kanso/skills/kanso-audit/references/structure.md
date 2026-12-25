# The deep structural pass

Open this for "nuclear", "harsh", or a review of a whole module. Working code is the starting point here. The question is whether it will be harder to read a year from now.

```
python3 <skill>/scripts/earn.py --all src/billing                        # unused code, copies, dead options
python3 <skill>/scripts/earn.py --all --check "<narrow check>" --budget 500 src/billing
git ls-files src/billing | tr '\n' '\0' | xargs -0 wc -l | sort -rn | head -20
git log --since=6.months --format= --name-only -- src/billing | sort | uniq -c | sort -rn | head -20
```

Files that are both long and often changed come first. Read those whole before judging them.

## Look for, in this order

1. **A missed simplification.** Can the change be reframed so that whole branches, modes, or layers disappear? Name the idea and what it deletes. Moving the same difficulty to another file is relocation.
2. **Wrong-layer logic.** One feature's rules in a shared module, or a private helper where the codebase has a standard one. Say where it belongs.
3. **Spaghetti growth.** Another boolean parameter, another special case in a flow that does not care about it. Three conditionals on the same thing mean a type or a table is missing.
4. **Abstraction theatre.** Wrappers that only forward, a factory with one product, casts and optional fields that hide an unclear promise.
5. **File sprawl.** The moment a file crosses roughly 600 lines matters more than its size. Leave it whole if it is about one thing.

## Test the idea before proposing it

Try the largest simplification in a throwaway copy of the project and run the check. Report the real line count and result. If it did not work, say what stopped it, or drop it.

Give at most five findings, each with the lines it removes and what it risks. Two structural problems with a plan beat twenty nits. Then follow the Report and Fix rules in SKILL.md: structure changes that touch public names or behaviour are asked about first.
