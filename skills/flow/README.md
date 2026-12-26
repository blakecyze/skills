# Flow

An agent edits an interface by reading its source, which is like tuning a piano from the sheet music. Flow lets it look, watch, and listen first. Each skill has one script that measures the real thing and returns a few numbers and one picture.

## Install

```bash
npx skills@latest add blakecyze/skills --skill flow flow-motion flow-shader flow-sound
```

In Claude Code: `/plugin marketplace add blakecyze/skills`, then `/plugin install flow@cyze`.

## The skills

| Skill | Say | It |
|---|---|---|
| [flow](skills/flow/SKILL.md) | "something looks off", "is it ok on phones?" | Renders the page at phone and desktop sizes, light and dark, and boxes what is out of true |
| [flow-motion](skills/flow-motion/SKILL.md) | "the drawer jumps", "it feels glitchy" | Tries every control, photographs the motion frame by frame, and names the frame that is wrong |
| [flow-shader](skills/flow-shader/SKILL.md) | "make it lighter but keep the look" | Shows the frame, finds faults, measures GPU cost, and compares the old picture with the new |
| [flow-sound](skills/flow-sound/SKILL.md) | "too chime-y, more like felt" | Builds interface sounds from a recipe, then checks loudness, ringing and harshness |

Needs Node 22 and any Chromium browser. Installs nothing.

## Limits

- Chromium only, with an emulated phone. Safari and real touch hardware are not covered.
- On pages it had never seen, the layout check found 60 to 75% of planted faults. Look at the picture as well as the list.
- `--all` in Flow motion does not try drags, page transitions, or entrance animations.
- Nobody but you can say whether a sound is nice.

## Moving from 3.x

`flow-access` is now a reference inside `flow`, along with the feedback advice from Delight and the source list from Yum. The token scanners and their default scale are gone: Flow measures the page and leaves your scale alone. The old skills still work and are kept in `deprecated/` at the top of this repository. Your installer may leave the old folders behind, and you can remove them.

MIT. See [LICENSE](LICENSE).
