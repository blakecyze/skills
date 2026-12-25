---
name: flow
description: "Use when polishing, reviewing, or finishing the look of a web page or component: spacing, alignment, padding, wrapping, hierarchy, type, colour, contrast, dark mode, mobile layout, blurry images, focus. Also when something looks off, cramped, misaligned, cut off, uneven, or generic. Measures the rendered page and pictures what is out of true. Not for motion (flow-motion) or shaders (flow-shader)."
---

# Flow

Source code does not show a layout. Render it, measure it, look at it, then change it.

```
node <skill>/scripts/plumb.mjs <url|file> --out <tmp>/before.png
```

`<skill>` is this file's folder; `<tmp>` is any folder outside the repo. Needs Node 22 and any Chromium browser; installs nothing. It checks a phone and a desktop size in light and dark, and prints numbered findings with selectors. Exit code 4 means it ran and found problems; 1 means it failed. Open the sheet it names: each number is boxed there, and a dashed green line marks the edge that was missed. `--scope SEL` narrows it, `--before "click #open"` reaches a state, `--pages` saves whole-page pictures, `--help` lists the rest.

## Work

1. **Look first.** Run it on the untouched page and open the sheet. For a broad polish also use `--pages` and read them. Say in one line what the page is for and what gives it its character. That character stays.
2. **Fix the cause, once.** Ten findings often share one token, one component, or one margin. Use the project's own scale and components. A note may be deliberate, so look before changing it. Say what you leave, or pass `--ignore SEL`.
3. **Then use your eyes** for what numbers miss, with the list below.
4. **Run it again** with the same flags plus `--since <tmp>/before.json`, which reports fixed, remaining, and new, with notes counted apart. Look at the new sheet beside the old one. A clean run means no measured fault, which is less than good design.

Check the states people reach: open menu, error, empty, long name, loading. Each needs its own run with `--before`.

| Finding | Usual cause | Fix |
|---|---|---|
| overflow | Fixed width, `nowrap`, or a grid column that cannot shrink | The tested fix if it prints one (whole page measured again at each size), else the cause it names |
| cut, spill | Fixed height around text | `min-height`, or let it grow |
| scroll | `100vh` plus a header or margin | Grid or flex shell with one `1fr` row |
| list, wrap | Bullet typed as text, or flex on a sentence | Real list with padding; wrap the text in one element |
| heights, align, gap | One item with its own margin, border, or `align-self`; fixed columns that stop short | Put the rule on the parent; pin card buttons with `margin-top: auto` |
| padding | First or last child's margin, letter-spacing, line height | Zero the edge margins; use `gap` |
| theme, or contrast in one theme | A colour written by hand instead of by role | Fix the token, then check both themes |

## Judgement

- **Rank before you decorate.** Squint at the picture: one thing should win, then a clear second. If everything is medium, make the main thing bigger and the rest quieter.
- **Fewer boxes.** Space and a shared edge group things well. A card earns its border when it can be picked, moved, or compared. Never nest them.
- **Left by default.** Centre a short hero or an empty state, not paragraphs, lists, or every section.
- **Space tells the story.** More between groups than inside them. Equal gaps everywhere read as a template.
- **Keep the identity.** Do not swap the font, palette, radius, or tone, or add gradients, badges, icons, or sections nobody asked for.
- **Copy counts.** Buttons say what happens. Cut the line that repeats its heading. Leave prices, claims, and legal text alone.

Open [references/access.md](references/access.md) when you change a control, dialog, or form, or are asked about accessibility. Open [references/feedback.md](references/feedback.md) when you design a response to an action: saving, errors, empty states, celebration. Open [references/sources.md](references/sources.md) when a decision needs a real example to compare with.

## Report

What was wrong, what changed, and the before and after counts. Name what you left on purpose and what was not checked, such as Safari or a real phone. If asked only for a review, change nothing. Never call it done from the code alone.
