# Recipe format

```json
{
  "name": "desk", "about": "one line",
  "room": { "decay": 110, "mix": 0.12 },
  "vary": { "pitch": 0.3, "level": 1, "tone": 2 },
  "sounds": {
    "tap": { "role": "frequent", "level": -35, "layers": [
      { "voice": "strike", "material": "wood", "pitch": 640, "decay": 48, "hardness": 0.4 }
    ] }
  }
}
```

`room` and `vary` at the top apply to every sound; a sound can carry its own. Times are ms, pitches Hz, gains dB. Unknown settings are refused, so a typo cannot pass quietly.

**Sound**: `role` (frequent, occasional, rare, ambient), `level` (loudness in LUFS; the renderer sets the gain to reach it, so changing layers never changes loudness), `layers`, and optionally `seed`, `about`, `loop` (length in ms, joined without a seam; layers without `repeat` sustain).

**Vary**: how far repeats may wander. `pitch` in semitones, `level` in dB, `tone` in dB per partial. The defaults shown are right for most sounds.

## Voices

Every layer is brought to the same peak, then `gain` sets its place, so gains compare directly. All voices take `gain`, `delay`, `pan` (-1 to 1), `width` (0 to 1), `filter`, `repeat`.

| Voice | Makes | Settings |
|---|---|---|
| `strike` | One object hitting another | `material`, `pitch`, `decay`, `hardness` 0 to 1, `contact` 0 to 2, `damp`, `split`, `partials` |
| `tone` | Bubbles, pops, bloops | `pitch`, `glide`, `wave` sine or triangle, `attack`, `hold`, `decay` |
| `noise` | Air, cloth, paper, scuffs | `filter`, `attack`, `hold`, `decay` |

- `decay` is the time to fall 60 dB. The ear hears about 40 dB of that. A tone is 15 dB down after a quarter of its decay, so a glide has to finish by then or nobody hears it: give it a short `hold`.
- `pitch` on a tone, and `freq`, `gain` and `pan` anywhere, take a list to glide through, over `glide` ms: `[900, 5200, 2600]`.
- `hardness` is what does the striking: 0.1 felt, 0.4 fingertip, 0.7 fingernail, 0.9 steel. It decides how many partials wake up.
- `contact` is the scuff of the two surfaces. More of it reads as touch, less as an instrument.
- `damp` is how much faster high partials die. `split` doubles each partial slightly apart, as round objects do, and shimmers when the sound is long.
- `partials` replaces a material's own list: `[[1, 0], [3.93, -9], [9.24, -20]]` is a tuned marimba bar, as ratio and dB. Whole-number ratios sound like an instrument, not an object.
- `filter`: `{ "type": "bandpass", "freq": 2600, "q": 0.8 }`, or lowpass, highpass.
- `repeat`: `{ "notes": [0, 7], "every": 95 }` plays steps in semitones, in order. `{ "count": 40, "over": 220, "spread": 9, "fade": 24 }` scatters hits at random with up to 9 semitones and 24 dB between them, which makes crackle, rain and sparkle.

Materials: `glass`, `bowl` (a round glass or singing bowl, which rings), `wood`, `metal`, `skin` (a drum), `felt`.

## Building by ear you do not have

- Water: a `tone` gliding up by about an octave in 25 ms. Add a -20 dB noise tick for the splash.
- Paper: `noise` through a bandpass that falls, plus scattered 6 ms grains for crackle.
- A switch or latch: a faint scrape, then two strikes 30 to 60 ms apart, the second lower and heavier.
- Whoosh: `noise` with 70 ms or more of attack, a bandpass rising then falling, and `pan` across.
- On and off: the same two contacts, upward for on, downward for off.
- Error: lower and duller than success, in the same material. No buzzer.
- Ambient: `loop` of 8000 or more, a wide noise bed with a slow filter list that ends where it began, and sparse scattered events.
