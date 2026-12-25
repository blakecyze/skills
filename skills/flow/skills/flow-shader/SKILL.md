---
name: flow-shader
description: "Use when writing, fixing, or speeding up a GLSL fragment shader for WebGL, including shaders inside JS, TS, HTML, three.js or Shadertoy code. Also when a canvas effect is black, jagged, banded, shimmering, wrong on phones, slow, or draining battery, or a loop has a seam. Shows the frame, measures faults and GPU cost, and proves an optimisation kept the look. Not for CSS or DOM motion (flow-motion), WebGPU, or 3D scene setup."
---

# Flow shader

You cannot see a shader by reading it. Look at the frame before and after every edit.

```
node <skill>/scripts/shader.mjs look <file>        contact sheet over time, plus a magnified crop
node <skill>/scripts/shader.mjs check <file>       faults, each with its line and a fix (--loop SECONDS for the seam)
node <skill>/scripts/shader.mjs cost <file>        GPU milliseconds per megapixel
node <skill>/scripts/shader.mjs ladder <file>      tries cheaper versions: what each saves, what it does to the picture
node <skill>/scripts/shader.mjs compare <a> <b>    same picture? cheaper? With one file: git HEAD against your edit
node <skill>/scripts/shader.mjs grab <url>         saves the shaders a running page really uses, with uniform values
```

`<skill>` is this file's folder. Needs Node 22 and any Chromium browser; installs nothing. Open every sheet it names. Uniforms are recognised by name; if a line says GUESSED, set the real values with `--set "uSpeed=0.4; uTint=#f63"` before you believe anything else. If the source is assembled at run time, `grab` the page and work on that.

## Work

1. **Look, then check.** Keep a copy of the original outside the repo if git does not have it. Read the crop as closely as the whole frame: speckles, pinholes and stair-steps only show there.
2. **Change one thing**, using the project's own helpers and uniform names.
3. **Look again.** For a fix, `check` again. For a speed-up, `compare`: it must say the picture is unchanged. If the change is slight or visible, show the user both and let them choose.
4. **Name the real target.** `cost` covers this machine's GPU only.

## Making it cheaper

Run `ladder` first; it says where the time goes. In the order that usually pays:

1. Draw fewer pixels: cap the pixel ratio, or render soft effects at half size and scale up. `ladder` compares the half-size picture for you, since `compare` takes two files at one size.
2. Skip what cannot be seen: branch round noise where the mask is 0, leave a loop once the result is settled.
3. Fewer octaves, steps or taps. A dropped octave also dims the sum, so rescale it to match before judging.
4. Sines inside loops, then the hash. Noise read from a small texture beats any hash.

Measured on an M1 Max: skipping masked noise saved 79%, noise from a texture 74%, a triangle wave for a sine in a loop 45%, a sine-free hash 14 to 19%. Swapping `pow` for multiplication, or `exp` for a fraction, saved nothing. Measure before trading away readable maths.

## Taste

- Edges and lines take their softness from `fwidth`, never a fixed number.
- Smooth or dark gradients get half a level of dither, added last.
- Blend colours in linear light, convert to sRGB once at the end.
- `precision highp float;` unless you have proved mediump on a phone.
- Wrap time where the pattern repeats. Guard `pow`, `sqrt`, `log` and `normalize`: one GPU's fine is another's black.
- The canvas caps its pixel ratio, stops offscreen, and holds a good still frame for reduced motion.

Tested code for all of these is in [references/recipes.md](references/recipes.md). Open it when adding one.

## Report

What was wrong, what changed, and the before and after numbers with the GPU they came from. Say what was guessed or skipped, and that phones and other browsers were not tested. Never call it faster or unchanged without a `compare` from after the last edit.
