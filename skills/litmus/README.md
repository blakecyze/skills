# Litmus

Two questions an agent likes to answer from memory: would these tests notice a bug, and is it really faster? Litmus answers both by running them.

## Install

```bash
npx skills@latest add blakecyze/skills --skill litmus-tests litmus-bench
```

In Claude Code: `/plugin marketplace add blakecyze/skills`, then `/plugin install litmus@cyze`.

## Use

```text
bugs keep getting past our tests, are they any good?
this test fails one time in ten on CI
is the new parser actually faster?
why is this page slow, and prove the fix
```

- [litmus-tests](skills/litmus-tests/SKILL.md) plants small bugs in a throwaway copy of the code you changed and lists the ones no test noticed. It also reruns a flaky test under six conditions and names the likely cause. Twelve languages, any test command.
- [litmus-bench](skills/litmus-bench/SKILL.md) compares two commands, two functions, or two builds of a page. Runs are shuffled, each side is also compared with itself, and the answer is faster, slower, or too close to call.

Needs Python 3.9 for tests, Node 22 for benchmarks, and a Chromium browser for pages. Installs nothing.

## Limits

- A planted-bug score covers the bugs that were planted. Some change nothing a user could see, and the skill has to say which.
- A benchmark describes the machine it ran on. On a busy one it says so, and calls fewer results.

Version 2.0 replaces the general QA checklist with these two. `litmus-flakes` is part of `litmus-tests`.

MIT. See [LICENSE](LICENSE).
