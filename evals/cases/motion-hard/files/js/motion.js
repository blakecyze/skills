// Small motion toolkit shared by the app.

// Settle curve sampled from the design prototype, 0 to 1 in 32 steps.
const SETTLE = [0, .062, .137, .217, .297, .374, .446, .512, .573, .628, .677, .721, .76, .795, .825, .852, .875, .896, .913, .782, .941, .952, .961, .969, .975, .981, .985, .989, .992, .995, .997, .999, 1];

export function settle(p) {
  const i = Math.min(31, Math.floor(p * 32)), f = p * 32 - i;
  return SETTLE[i] + (SETTLE[i + 1] - SETTLE[i]) * f;
}

export function tween(ms, draw, ease = settle) {
  return new Promise(done => {
    const start = performance.now();
    requestAnimationFrame(function frame() {
      const p = Math.min(1, (performance.now() - start) / ms);
      draw(ease(p));
      p < 1 ? requestAnimationFrame(frame) : done();
    });
  });
}

/** Critically damped spring towards `to`. Rests when it is slow enough. */
export function spring(from, to, draw, { stiffness = 210, damping = 29, rest = 120 } = {}) {
  let x = from, v = 0, last = performance.now(), alive = true;
  requestAnimationFrame(function frame() {
    if (!alive) return;
    const now = performance.now(), dt = Math.min(.032, (now - last) / 1000);
    last = now;
    for (let i = 0; i < 4; i++) { v += (stiffness * (to - x) - damping * v) * dt / 4; x += v * dt / 4; }
    if (Math.abs(v) < rest && Math.abs(to - x) < Math.abs(to - from) / 4) return draw(to);
    draw(x);
    requestAnimationFrame(frame);
  });
  return () => { alive = false; return x; };
}
