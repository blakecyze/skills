# skills

Coding agents work blind. They write an animation without seeing it move, call a page fixed without loading it, and trust a test nobody has watched fail.

These skills give them the missing senses. Most come with a small script that measures the real thing and hands back a few numbers and, where it helps, one picture.

![A drawer photographed frame by frame. The curve underneath shows it jumping 137 pixels in a single frame when Escape is pressed.](docs/strobe.png)

*"The drawer feels glitchy." [flow-motion](skills/flow/skills/flow-motion/SKILL.md) pressed Escape 60 ms after opening it, and circled the frame that jumps.*

## Install

```bash
npx skills@latest add blakecyze/skills
```

Or in Claude Code, take the libraries you want:

```
/plugin marketplace add blakecyze/skills
/plugin install flow@cyze
/plugin install kanso@cyze
/plugin install litmus@cyze
/plugin install mimesis@cyze
/plugin install reel@cyze
/plugin install overnight@cyze
/plugin install wipe@cyze
/plugin install map@cyze
/plugin install vitrine@cyze
```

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

RESULTS

## How they are built

- One script, one job. It measures, and the agent judges.
- Instructions stay under 75 lines. Detail loads only when a task needs it.
- Nothing to install. Browser tools use Node and the Chromium you already have, and the rest is standard Python. The exceptions: video and GIFs need ffmpeg, Vitrine and Wipe clips need Pillow, and Wipe's full-page capture needs Playwright.
- Findings name a cause and a place. When a tool finds nothing, it says what it did not check.
- Each skill folder works alone in Claude Code, Codex, Cursor, and anything else that reads the [Agent Skills](https://agentskills.io) format.

## Coming from an older version

Thirty-seven skills became eighteen. Delight and Yum are now part of Flow. Swarm is no longer here, since current agents plan and delegate on their own, and it lives on in [its own repository](https://github.com/blakecyze/swarm). Each library's changelog says where its pieces went.

MIT. See [LICENSE](LICENSE).
