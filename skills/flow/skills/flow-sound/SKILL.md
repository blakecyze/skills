---
name: flow-sound
description: "Use when an interface needs sound, or its sound needs work: clicks, taps, toggles, success, error, whoosh, pops, ambient loops, sfx, sonic feedback. Also when sounds are described as chime-y, dinging, annoying, harsh, cheap, too loud, or overused. Synthesises them from a recipe, then measures and draws them. Not for music, speech, or editing recordings."
argument-hint: "[what needs sound, and how it should feel]"
---

# Flow sound

You cannot hear. Measure the sound, look at it, and let the user be the ears.

```
node <skill>/scripts/foley.mjs look <recipe.json|kit|file.wav> --out <temp>/sounds.png
```

`<skill>` is this file's folder. Needs Node 22; installs nothing. `kits` lists eight starting recipes: glass, wood, metal, felt, water, paper, skin, pop. `--help` lists the rest.

## Work

1. **Ask how often each sound will be heard**, or work it out from the interface. That sets its `role`: frequent (tap, tick), occasional (toggle, send), rare (celebration), ambient. Most things need no sound. Leave hover, scroll and page load silent unless the user asks for them.
2. **Choose one material** for the whole family and copy the nearest kit out of `kits/` into the project. A family is one object touched in different ways. Edit the recipe with [references/recipe.md](references/recipe.md) open.
3. **Look.** Read the numbers, then open the sheet. Flat dark lines are pitch, vertical smears are contact, slopes are glides. Compare against something the user already likes by naming its file too.
4. **Fix and look again** until it exits clean. Add `--takes 6` to see that repeats vary without changing character.
5. **Let the user listen.** `audition <recipe>` writes one page with every sound, a rapid-fire button, 15 seconds of simulated use, and marks they can copy back to you. Offer two versions when unsure. Use `play` only if they ask to hear it now.
6. **Ship** with `export <recipe> --out src/sounds.js`: a player with no files, volume, a remembered mute, unlock on first press, and a different take each time. Give the interface a visible mute. `render` writes WAV files where a player will not do, such as native apps.

| The user says | Look at | Change |
|---|---|---|
| Too chime-y, dinging | pitched above 70% for more than 70 ms (often heard) or 250 ms (rarely) | Halve `decay`, raise `contact`, swap a strike for a `tone` that glides |
| Annoying, overused | Where it plays | Remove it from repeated items first, then shorten and lower `level` by 4 |
| Harsh, piercing | harsh above 60%, thin lines at 2 to 5 kHz | Lower `pitch`, then `hardness` |
| Cheap, beepy | One flat line, no vertical smear | More partials, more `contact`, a quiet second layer an octave down |
| Thin, or lost on a phone | centre and phone loss | Body between 400 and 900 Hz, not more bass |
| Boring | Everything the same length | Change rhythm before adding notes |
| Late | attack | Shorten `attack` and `delay` |

## Taste

- Subtle wins. A tap should be missed when it is gone and barely noticed while it is there.
- One sound in a set may sing. The others are touch, air and pops.
- ASMR closeness comes from quiet detail: small contact noise, short decays, little room. Long reverb pushes the sound away.
- Playful means quick upward pops and uneven rhythm, with the same restraint on level.
- Never let sound carry a message alone. The screen must say it too.

## Report

Name each sound, its role, loudness and length, and what changed. Say plainly that you have not heard any of it, and give the audition page. Phone loss is an estimate, and the limits for each role are this tool's judgement, not a standard.
