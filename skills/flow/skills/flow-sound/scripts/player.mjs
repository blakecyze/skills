import { renderSound } from './synth.mjs';
const RECIPE = {};

const TAKES = 6;
const memory = () => { try { return globalThis.localStorage; } catch { return null; } };

/** Plays the recipe. Safe to import on a server: nothing touches the page until a sound is asked for or a visitor acts. */
export function createSounds({ volume = 1, storageKey = 'sounds-muted' } = {}) {
  let context, output, muted = memory()?.getItem(storageKey) === '1';
  const takes = new Map(), recent = new Map();

  function open() {
    if (context) return context;
    // On iPhones, mix with the visitor's music and obey the silent switch.
    try { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; } catch { /* older browsers */ }
    context = new AudioContext({ latencyHint: 'interactive' });
    output = new GainNode(context, { gain: muted ? 0 : volume });
    output.connect(context.destination);
    return context;
  }
  function buffer(name, take) {
    const made = takes.get(name) ?? takes.set(name, []).get(name);
    if (!made[take]) {
      const [left, right] = renderSound(RECIPE[name], take);
      made[take] = context.createBuffer(2, left.length, 48000);
      made[take].copyToChannel(left, 0); made[take].copyToChannel(right, 1);
    }
    return made[take];
  }
  /** Renders ahead of need, one sound at a time so typing and scrolling are not held up. */
  function warm(names = Object.keys(RECIPE)) {
    const jobs = names.flatMap(name => Array.from({ length: RECIPE[name].loop ? 1 : TAKES }, (_, take) => [name, take])).sort((a, b) => a[1] - b[1]);
    const later = globalThis.requestIdleCallback ?? (fn => setTimeout(fn, 30));
    (function next() { const job = jobs.shift(); if (job) { buffer(...job); later(next); } })();
  }
  /** Browsers keep audio locked until the visitor presses something. */
  const wake = () => { const cold = !context; if (open().state !== 'running') context.resume().catch(() => {}); if (cold) warm(); };

  const sounds = {
    names: Object.keys(RECIPE),
    /** Returns { stop } so a loop, or a long sound, can be faded out. */
    play(name, { volume: level = 1, pan = 0 } = {}) {
      if (!RECIPE[name]) throw new Error(`No sound called "${name}". There is: ${sounds.names.join(', ')}.`);
      const silent = { stop() {} };
      if (typeof AudioContext === 'undefined' || (muted && !RECIPE[name].loop) || globalThis.document?.hidden) return silent;
      // Before the first press, drop the sound. Queued sounds would all fire at once on unlock.
      if (context?.state !== 'running' && !navigator.userActivation?.isActive) return silent;
      wake();
      // Fast repeats get quieter, and anything under 30 ms apart is one event, so sweeping over a list stays calm.
      const now = performance.now(), last = recent.get(name) ?? { at: -1e9, run: 0, take: 0 }, gap = now - last.at;
      if (gap < 30) return silent;
      const run = gap < 250 ? Math.min(last.run + 1, 5) : 0;
      const count = RECIPE[name].loop ? 1 : TAKES, take = count > 1 ? (last.take + 1 + Math.floor(Math.random() * (count - 1))) % count : 0;
      recent.set(name, { at: now, run, take });
      const source = new AudioBufferSourceNode(context, { buffer: buffer(name, take), loop: Boolean(RECIPE[name].loop) });
      const gain = new GainNode(context, { gain: level * 0.85 ** run });
      source.connect(gain).connect(new StereoPannerNode(context, { pan })).connect(output);
      source.start();
      return { stop(ms = 250) { const t = context.currentTime; gain.gain.setTargetAtTime(0, t, ms / 4000); source.stop(t + ms / 1000 + 0.05); } };
    },
    get muted() { return muted; },
    set muted(on) {
      muted = Boolean(on);
      memory()?.setItem(storageKey, muted ? '1' : '0');
      output?.gain.setTargetAtTime(muted ? 0 : volume, context.currentTime, 0.015);
    },
    get volume() { return volume; },
    set volume(v) { volume = Math.min(1, Math.max(0, v)); if (!muted) output?.gain.setTargetAtTime(volume, context.currentTime, 0.015); },
  };
  if (globalThis.document) for (const type of ['pointerdown', 'keydown', 'touchend']) addEventListener(type, () => { if (context?.state !== 'running') wake(); }, { capture: true, passive: true });
  return sounds;
}

export const sounds = createSounds();
