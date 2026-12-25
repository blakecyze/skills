---
name: still-broken
description: "Use when a fix did not work: \"still broken\", \"still there\", \"looks exactly the same\", \"nothing changed\", \"that didn't work\", \"issue persists\", \"it's back\", or a second attempt at the same bug. Also before telling the user a visible bug is fixed. Finds out why the last fix failed before touching code again. Not for a first look at a new bug."
---

# Still broken

The last explanation was wrong, or the last edit never ran. Find out which before editing again. The user's eyes outrank your reading of the code.

## 1. Own the miss

Write two lines, to the user: what the last fix assumed, and what they saw that contradicts it. Read their message and screenshot again word for word: which element, which screen size, which theme, which moment. Many repeat bugs are the right fix on the wrong element.

## 2. Is the edit running?

For a web page, run this inside the repo, with the address the user is looking at:

```
node <skill>/scripts/proof.mjs served <url>
node <skill>/scripts/proof.mjs why <url> "<selector>" <css-property>
```

`served` says whether your changed lines reached the browser. `why` names the rule that wins and the file and line it lives in, and how many elements match. `--do "click #menu"` reaches the state first; `--size` and `--theme` match what the user has. `<skill>` is this file's folder. Needs Node 22 and a Chromium browser.

Anywhere else, plant a canary: make one unmissable temporary change on the same line, run it the way the user runs it, and look. No canary means stale build, cached bundle, wrong branch, another checkout, or a file nobody uses. Remove the canary.

## 3. See it fail yourself

Reproduce it with the user's steps and measure the thing they named: a screenshot, a logged value, a failing test. If it will not reproduce, compare what differs (data, account, device, production build), or add one log line and ask the user to run it. A guess is not a third option.

## 4. Explain everything, then edit

State a cause that accounts for the original bug **and** for why the last fix changed nothing. Test it with the cheapest observation that could prove it wrong. If it worked before, `git log -p -- <file>` or `git bisect` beats theory.

Undo the failed fix unless it was right on its own, so attempts do not pile up. Then make one change at the cause, no wider than the cause: take out the one declaration or condition that wins, since the rule around it does other work.

After two failed explanations, stop refining. List what you have actually observed, question the assumption all of them share, and look one layer up: parent, caller, framework, data.

## 5. Prove it the way they will check it

Repeat the measurement from step 3, on the same screen, and look at the result. Check the neighbours the change could have hit. Then report: the cause in one sentence, why the earlier fix missed, and the evidence from after the last edit. If you could not observe it, say "changed, not confirmed" and what to look for.
