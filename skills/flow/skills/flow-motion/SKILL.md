---
name: flow-motion
description: "Use when building, fixing, or reviewing anything that moves in a web UI: transitions, hover states, gestures, springs, page or modal animation. Also when motion is described as jittery, laggy, choppy, janky, abrupt, flickering, or just off. Photographs the interaction frame by frame and measures it. Not for static layout (flow) or shaders (flow-shader)."
---

# Flow motion

You cannot see motion in source code. Photograph it, read the sheet, then change it.

```
node <skill>/scripts/strobe.mjs <url|file> --all                                    # tries every kind of control, lists the faults
node <skill>/scripts/strobe.mjs <url|file> --do "click #open; wait 60; press Escape" --out <temp>/before.png
```

`<skill>` is this file's folder. Needs Node 22 and any Chromium browser; installs nothing. `--help` lists the actions and flags. Open the sheet it names: film on top, one dot per frame below, so dots far apart mean fast.

## Work

1. **Find it, then record it, before editing.** A vague complaint starts with `--all`; a specific one goes straight to `--do`. `--all` takes a few minutes and only runs on local pages, so run it once at the start and once at the end, and check each fix with its own `--do`. It blocks requests that could change data, so a control that waits for a save may look dead: record that one with `--do`. If a glance at the code already gives you the cause, fix it and record once at the end. Save the sheet and the printed numbers. If the complaint does not show up, change the recording until it does: `--edges SEL` for hover flicker, `--real` for dropped frames, a second action partway through for interruptions, `--before` to reach the right state.
2. **Name the cause from the evidence.** The table is a starting point.
3. **Fix that cause**, reusing the project's own motion tokens and components.
4. **Record again with the same command.** Compare the two sheets. A clean exit means no measured fault; whether it feels right is your judgement from the sheet, and finally the user's.

| Evidence | Usual cause | Fix |
|---|---|---|
| Hover flickers at an edge | The hovered element moves off the pointer | Hover on a still parent, move a child |
| Teleport right after an input | Interrupted animation restarts from its first keyframe | Use a transition or spring, which retargets from the current value |
| Teleport mid-way | Two things write the same property, or state swaps before the exit ends | One owner per property |
| Nothing for over 100 ms | Waiting on a request, a timeout, or a mount | Respond to the press at once, then load |
| Shaking | Rounding, or a measure-and-set loop | Animate transform, not layout; measure once |
| Late frames with `--real` | Layout, paint, or script on every frame | Transform and opacity; move work out of the frame |

## Taste

- Things people do all day get little motion or none. Save expression for rare moments.
- Interface motion usually sits between 120 and 300 ms, with exits faster than entrances. Bigger travel earns more time.
- Enter and exit with ease-out, move between places with ease-in-out. Bounce only follows a throw or a celebration.
- Grow from the thing that was pressed. Scale from 0.95, never from 0.
- Reduced motion keeps the meaning and drops the travel: fade in place.

## Report

What was wrong, what changed, and the before and after numbers. Say what was not recorded, such as real touch hardware or Safari. Never call motion smooth without a recording from after the last edit.
