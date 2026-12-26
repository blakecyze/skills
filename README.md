# skills

Coding agents work blind. They write an animation without seeing it move, call a page fixed without loading it, and trust a test nobody has watched fail.

These skills give them the missing senses. Most come with a small script that measures the real thing and hands back a few numbers and, where it helps, one picture.

![A drawer photographed frame by frame. The curve underneath shows it jumping 137 pixels in a single frame when Escape is pressed.](docs/strobe.png)

*"The drawer feels glitchy." [flow-motion](skills/flow/skills/flow-motion/SKILL.md) pressed Escape 60 ms after opening it, and circled the frame that jumps.*

## Install

```bash
npx skills@latest add blakecyze/skills
```

That works for Claude Code, Codex, Gemini, Cursor, and most other agents. In Claude Code you can use plugins instead, which can update themselves:

```
/plugin marketplace add blakecyze/skills
/plugin install all@cyze
```

For one library, swap `all` for its name: `flow`, `kanso`, `litmus`, `mimesis`, `reel`, `overnight`, `wipe`, `map`, or `vitrine`.

Then talk normally. There are no commands to learn.

## What they do

### See, watch, listen: [flow](skills/flow)

| Skill | Say |
|---|---|
| [flow](skills/flow/skills/flow/SKILL.md) | "Something looks off on this page" |
| [flow-motion](skills/flow/skills/flow-motion/SKILL.md) | "The card jitters when my mouse is near the bottom" |
| [flow-shader](skills/flow/skills/flow-shader/SKILL.md) | "Make this background lighter without changing the look" |
| [flow-sound](skills/flow/skills/flow-sound/SKILL.md) | "Too chime-y, make it feel like felt" |

### Prove it: [litmus](skills/litmus) and [kanso](skills/kanso)

| Skill | Say |
|---|---|
| [still-broken](skills/kanso/skills/still-broken/SKILL.md) | "Still broken, it looks exactly the same" |
| [litmus-tests](skills/litmus/skills/litmus-tests/SKILL.md) | "Would these tests even catch a bug?" |
| [litmus-bench](skills/litmus/skills/litmus-bench/SKILL.md) | "Is it really faster?" |
| [kanso-audit](skills/kanso/skills/kanso-audit/SKILL.md) | "Look over my branch, I think it's bloated" |

### Set up, hand over, tidy: [kanso](skills/kanso) and [map](skills/map)

| Skill | Say |
|---|---|
| [kanso-context](skills/kanso/skills/kanso-context/SKILL.md) | "Walk me through setting up AGENTS.md" |
| [kanso-commit](skills/kanso/skills/kanso-commit/SKILL.md) | "Commit this in sensible chunks" |
| [kanso-handoff](skills/kanso/skills/kanso-handoff/SKILL.md) | "I'm about to /clear" |
| [kanso-unasked](skills/kanso/skills/kanso-unasked/SKILL.md) | "What did you add that I didn't ask for?" |
| [map](skills/map/skills/map/SKILL.md) | "Which of these four buttons is the real one?" |

### Leave it running: [overnight](skills/overnight)

| Skill | Say |
|---|---|
| [overnight-passes](skills/overnight/skills/overnight-passes/SKILL.md) | "15 more passes while I sleep, and keep the laptop awake" |

### Show your work: [reel](skills/reel), [wipe](skills/wipe), [vitrine](skills/vitrine), [mimesis](skills/mimesis)

| Skill | Say |
|---|---|
| [demo-reel](skills/reel/skills/demo-reel/SKILL.md) | "Record a quick demo for my post" |
| [wipe](skills/wipe/skills/wipe/SKILL.md) | "Make a before and after" |
| [vitrine](skills/vitrine/skills/vitrine/SKILL.md) | "Our thumbnails all look the same" |
| [mimesis-human](skills/mimesis/skills/mimesis-human/SKILL.md) | "This screams AI, fix it" |

![A cursor opens a form, types a bird sighting, saves it, and the new card appears in the grid](docs/reel.gif)

*Filmed by demo-reel from eight lines of storyboard. The page runs on a stopped clock, so no frame is dropped.*

## Do they help?

Sometimes. Each case hands a fresh agent a project with planted faults and one ordinary request, then grades the finished files with code. These are medians out of 1, three runs or more on each side, on 25 December 2026.

| Request | Haiku alone | Haiku with | Sonnet alone | Sonnet with |
|---|---|---|---|---|
| Record a demo video | 0.56 | **0.89** | 1.00 | 1.00, at half the cost |
| Find every animation glitch | 0.80 | **0.90** | 1.00 | 1.00, but four times slower |
| Judge five "faster" functions | 1.00 | 1.00, in half the time | 1.00 | 1.00, seven times sooner |
| Tidy a stale AGENTS.md | 0.75 | **0.83** | 0.92 | 0.92 |
| "Still broken, looks the same" | 0.80 | 0.80 | 1.00 | 1.00 |
| Make a shader cheaper, same look | | | 0.80 | 0.80 |
| Fix a page that looks off | | | 1.00 | 1.00 |
| Strengthen weak tests | | | 1.00 | 1.00 |

A strong model already finds most faults that show in the code, and there a skill mostly adds evidence you can check. Smaller models gain more, and so does anything the code cannot show, such as whether a video stutters. With this few runs, treat small gaps as noise. The laptop was busy throughout, so times are rough.

Asked in plain words, Sonnet picked the right skill, or rightly picked none, for 31 of 34 requests. The [cases, graders and every run](evals) are in the repo.

## How they are built

- One script, one job. It measures, and the agent judges.
- Instructions stay under 75 lines. Detail loads only when a task needs it.
- Nothing to install. Browser tools use Node and the Chromium you already have, and the rest is standard Python. The exceptions: video and GIFs need ffmpeg, Vitrine and Wipe clips need Pillow, and Wipe's full-page capture needs Playwright.
- Findings name a cause and a place. When a tool finds nothing, it says what it did not check.
- Each skill folder works alone in Claude Code, Codex, Cursor, and anything else that reads the [Agent Skills](https://agentskills.io) format.

## Coming from an older version

Thirty-seven skills became eighteen. The other old ones are in [deprecated](deprecated/README.md): they still work, a normal install leaves them out, and that page says what replaced each and how to get one back.

To move a full install over, add the new ones, then remove the old ones you no longer want:

```bash
npx skills@latest add blakecyze/skills
npx skills@latest remove
```

If you installed for your whole computer, add `-g` to both.

MIT. See [LICENSE](LICENSE).
