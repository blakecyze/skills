# Shader recipes

Each block has been run through `check`. Paste the part you need and match the names in the file you are editing.

## Hash without sine, and dither

A sine hash breaks into stripes or black at 16 bits and differs between GPUs. This one does neither. Dither is the last thing added, after all colour work.

```glsl
float hash12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
vec3 dither(vec3 col) { return col + (hash12(gl_FragCoord.xy) - .5) / 255.; }
```

## Edges, lines and fine patterns

`d` is any distance or field, negative inside. `fwidth` gives its change across one pixel, so the edge stays one pixel soft at every size. WebGL 1 needs `#extension GL_OES_standard_derivatives : enable`.

```glsl
float fill(float d) { float w = fwidth(d); return 1. - smoothstep(-w, w, d); }
float line(float d, float halfWidth) { return fill(abs(d) - halfWidth); }
// Stripes across x that fade to their average once they are finer than a pixel can hold.
float stripes(float x) {
  float w = fwidth(x), s = abs(fract(x) - .5) - .25;
  return mix(1. - smoothstep(-w, w, s), .5, smoothstep(.35, .7, w));
}
```

`fwidth` spikes where the input jumps: at a `fract` or `floor` seam, or where `atan` wraps. Take it from the value before the jump, as `stripes` does. For a line thinner than a pixel, hold its width at one pixel and lower its opacity instead.

## Blend in linear light

Mixing sRGB values directly turns the middle of a gradient muddy and dark. Convert in, blend, convert out once at the end.

```glsl
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + .055) / 1.055, vec3(2.4)), step(.04045, c)); }
vec3 toSrgb(vec3 c) { c = max(c, 0.); return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c)); }
```

three.js does the second step itself when the shader includes `<colorspace_fragment>`. Do not do it twice.

## Time that never runs out, and exact loops

Wrap time in JavaScript, where numbers have the digits to spare. The period has to be one the picture repeats on, or it will jump.

```glsl
// Loops exactly: walk a circle through the noise, once per u_period seconds.
vec2 orbit(float t, float period, float radius) { float a = 6.2831853 * fract(t / period); return radius * vec2(cos(a), sin(a)); }
```

Use `noise(p + orbit(u_time, 12., 1.5))` in place of `noise(p + u_time)`, then prove it with `check --loop 12`.

## Noise from a texture

One filtered read replaces four hashes. Upload 256x256 random bytes as `LUMINANCE` or `R8`, with `REPEAT` and `LINEAR`, and no mipmaps. 8-bit filtering is coarse, so keep it for soft detail and do not magnify it far.

```glsl
uniform sampler2D u_noise;
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return texture2D(u_noise, (i + f + .5) / 256.).r; }
```

## The canvas around it

Caps pixels, stops offscreen and in hidden tabs, shows one still frame for reduced motion, wraps time, and comes back after a lost context. `setup(gl)` compiles and returns `draw(width, height, seconds)`.

```js
export function mount(canvas, setup, { maxDpr = 1.5, maxPixels = 2e6, period = 600, still = 4 } = {}) {
  const gl = canvas.getContext('webgl2', { antialias: false, powerPreference: 'low-power' });
  if (!gl) return () => {};
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let draw = setup(gl), seen = false, frame = 0, clock = 0, last = 0;
  const paint = () => { if (canvas.width && canvas.height) draw(canvas.width, canvas.height, calm.matches ? still : clock); };
  const tick = now => {
    clock = (clock + Math.min(now - last, 100) / 1000) % period;
    last = now;
    paint();
    frame = requestAnimationFrame(tick);
  };
  const update = () => {
    cancelAnimationFrame(frame);
    if (!draw || !seen) return;
    if (calm.matches) paint(); else { last = performance.now(); frame = requestAnimationFrame(tick); }
  };
  const fit = () => {
    const box = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio, maxDpr, Math.sqrt(maxPixels / Math.max(1, box.width * box.height)));
    canvas.width = Math.round(box.width * dpr);
    canvas.height = Math.round(box.height * dpr);
    if (draw && seen) paint();
  };
  const lost = e => { e.preventDefault(); draw = null; update(); }, back = () => { draw = setup(gl); update(); };
  const size = new ResizeObserver(fit), sight = new IntersectionObserver(([e]) => { seen = e.isIntersecting; update(); });
  size.observe(canvas); sight.observe(canvas); calm.addEventListener('change', update);
  canvas.addEventListener('webglcontextlost', lost); canvas.addEventListener('webglcontextrestored', back);
  return () => { cancelAnimationFrame(frame); size.disconnect(); sight.disconnect(); calm.removeEventListener('change', update); canvas.removeEventListener('webglcontextlost', lost); canvas.removeEventListener('webglcontextrestored', back); };
}
```

The canvas needs a CSS size of its own, or setting `width` will resize it and the observer will loop. `requestAnimationFrame` already pauses in hidden tabs, and the 100 ms cap keeps the picture from leaping on return.
