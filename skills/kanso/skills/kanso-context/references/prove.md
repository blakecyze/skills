# Prove the file earns its place

Open this when the owner accepts the offer, or when a line is in doubt. It costs a few agent runs, so say so first.

## Two copies

Work on throwaway clones, never the real checkout. Removing the remote means nothing can be pushed.

```
base=$(mktemp -d)
for arm in with without; do git clone -q . "$base/$arm" && git -C "$base/$arm" remote remove origin; done
find "$base/without" \( -name AGENTS.md -o -name CLAUDE.md -o -name .cursorrules \) -not -path '*/node_modules/*' -delete
cp AGENTS.md "$base/with/"          # and CLAUDE.md: the draft may not be committed yet
```

Install dependencies in both if the task needs them. Leave out `.env` files and credentials.

## A task that can tell them apart

Pick one line you believe in and write an ordinary request that runs into it, without hinting. For "prices live in `plans.ts` and `receipt.html`", ask "Raise the Pro plan to 12 pounds a month." Decide how you will grade it before running: a test, a `grep`, or `git diff --stat`. It must be something a script can answer.

## Run

Give fresh agents the same prompt, model and permissions, one per folder, in parallel. Fresh means no memory of this conversation. Three runs a side is the least that means anything, because one run each is a coin toss. Note the result, and the tokens or time if the tool reports them.

## Read it

| With | Without | Then |
|---|---|---|
| Passes | Fails | The line works. Keep it |
| Passes | Passes | The agent manages alone. Delete the line and check that it still passes |
| Fails | Fails | The line is unclear, buried, or should be a hook. Rewrite it and run again |
| Fails | Passes | The file misleads. Find which line and remove it |

Expect most lines about code to land in the second row in a small repo. In a trial on a 14-file invoicing app, "raise the Pro plan to 12 pounds" was done correctly in both files with and without instructions, 3 runs a side. The one line that separated them was one only the owner knew: tell me when a price changes, because I must update the payment dashboard. That happened 3 of 3 with the file and 0 of 3 without.

Report the counts, such as "3 of 3 with, 0 of 3 without", with the prompt and the grader. Do not turn three runs into a percentage. Delete `$base` afterwards.
