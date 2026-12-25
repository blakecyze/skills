# Evals

Does a skill earn its place? Each case gives a fresh agent a small project with planted faults and one ordinary request, runs it with and without the skill, and grades the result with code instead of opinion.

```bash
python3 evals/run.py                               # every case, with and without
python3 evals/run.py reel --runs 5 --model haiku   # one case
python3 evals/run.py --triggers                    # does the right skill get picked?
```

It needs the `claude` CLI and spends real money: from about one cent a run on Haiku to about 80 cents on Sonnet for the longest case.

The runs ignore your own settings, skills, and connectors, so both arms start equal. The agent works on a copy and never sees the grader.

| Case | The request | Graded on |
|---|---|---|
| `audit` | This branch is bloated, get it ready to merge | Real bugs fixed, dead weight gone, needed guards kept |
| `context` | Tidy our AGENTS.md | Wrong commands and paths gone, true rules kept, shorter |
| `layout` | Something looks off | Planted misalignments measured in the rendered page |
| `motion`, `motion-hard` | The interactions feel glitchy | Each fault replayed frame by frame |
| `post` | Write the X post | Facts, length, and format. Voice is not graded |
| `reel` | Record a demo of this page | Frame rate, length, cursor, and whether the task is shown |
| `shader` | Make it lighter, same look | Pixels compared, GPU time measured |
| `stale` | Still broken, looks the same | The real cause fixed, and not the symptom |
| `tests` | Tests are green but bugs get through | Bugs planted afterwards, and how many are caught |
| `bench` | Are these really faster? | Each verdict against the true answer |

Scores run from 0 to 1. The results we have are in [results.json](results.json), with the runs that went badly left in.
