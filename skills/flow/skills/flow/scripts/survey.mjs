// Runs inside the page. Measures layout faults and lists the text, controls and values the driver needs.
// Self-contained: plumb.mjs sends the source of these functions to the browser.

/** Puts shared helpers on window.__plumb. Call once per page, then again after the layout changes. */
export function install({ scope, ignore }) {
  const styles = new Map(), rects = new Map(), shows = new Map();
  const S = el => styles.get(el) ?? styles.set(el, getComputedStyle(el)).get(el);
  const R = el => {
    if (rects.has(el)) return rects.get(el);
    const r = el.getBoundingClientRect(), x = r.x + scrollX, y = r.y + scrollY;
    const box = { l: x, t: y, r: x + r.width, b: y + r.height, w: r.width, h: r.height, cx: x + r.width / 2, cy: y + r.height / 2 };
    rects.set(el, box);
    return box;
  };
  const px = v => parseFloat(v) || 0;
  const up = el => el.parentElement ?? el.getRootNode()?.host ?? null;
  const chain = (el, stop) => { const out = []; for (let p = up(el); p && p !== stop; p = up(p)) out.push(p); return out; };

  const shown = el => {
    if (shows.has(el)) return shows.get(el);
    const s = S(el), r = R(el), parent = up(el);
    const hiddenForReaders = r.w <= 2 && r.h <= 2 || /inset\((50|100)%/.test(s.clipPath) || /rect\((0|1)px,? (0|1)px/.test(s.clip);
    const ok = s.display !== 'none' && s.visibility === 'visible' && Number(s.opacity) > 0.05 && !(ignore && el.matches(ignore))
      && !(hiddenForReaders && s.display !== 'contents') && (!parent || parent === document.documentElement || visibleEnough(parent))
      && (el.checkVisibility?.({ contentVisibilityAuto: true }) ?? true);
    shows.set(el, ok);
    return ok;
  };
  // A hidden parent may have a visible child only through visibility, so test that separately from opacity.
  const visibleEnough = el => {
    const s = S(el);
    return s.visibility === 'visible' ? shown(el) || s.display === 'contents' : chain(el).every(p => Number(S(p).opacity) > 0.05);
  };

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const colours = new Map();
  /** Any CSS colour as [r, g, b, alpha], including oklch and color-mix results. */
  const rgba = value => {
    if (!colours.has(value)) {
      ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      const plain = value.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
      colours.set(value, plain ? [+plain[1], +plain[2], +plain[3], plain[4] === undefined ? 1 : +plain[4]] : [r, g, b, a / 255]);
    }
    return colours.get(value);
  };
  const metrics = new Map();
  /** Font measurements in px: content-area ascent and descent, cap height, x height. */
  const font = el => {
    const s = S(el), key = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    if (!metrics.has(key)) {
      ctx.font = key;
      const m = ctx.measureText('H'), x = ctx.measureText('x'), p = ctx.measureText('p');
      metrics.set(key, { up: m.fontBoundingBoxAscent, down: m.fontBoundingBoxDescent, cap: m.actualBoundingBoxAscent, x: x.actualBoundingBoxAscent, drop: p.actualBoundingBoxDescent });
    }
    return metrics.get(key);
  };

  const inlineBox = el => /^(inline|contents|ruby)$/.test(S(el).display);
  const bare = node => node.nodeType === 3 && node.data.trim() !== '';
  const letters = /[\p{L}\p{N}]/u;

  /** The text of one block, laid out: each line with its words and ink bounds. */
  const layouts = new Map();
  const layout = block => {
    if (layouts.has(block)) return layouts.get(block);
    const lines = [], broken = [];
    const visit = node => {
      for (const child of node.childNodes) {
        if (bare(child)) {
          const owner = child.parentElement;
          if (!shown(owner)) continue;
          const f = font(owner), transform = S(owner).textTransform;
          for (const { 0: word, index } of child.data.slice(0, 6000).matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(child, index); range.setEnd(child, index + word.length);
            const parts = [...range.getClientRects()].filter(r => r.width > 0.2);
            if (parts.length > 1 && Math.abs(parts[0].top - parts.at(-1).top) > f.x && S(owner).hyphens !== 'auto' && !/[-\u00ad\u200b/@._‐–—]/.test(word) && !/[\u0E00-\u0E7F\u3000-\u9FFF\uAC00-\uD7AF]/.test(word)) broken.push(word);
            for (const r of parts) {
              const top = r.top + scrollY, base = top + r.height * f.up / (f.up + f.down || 1);
              const at = { l: r.left + scrollX, r: r.right + scrollX - Math.max(0, px(S(owner).letterSpacing)), t: base - f.cap, b: base, low: base + f.drop, top, bottom: top + r.height };
              const line = lines.findLast(n => Math.min(n.b, at.b) - Math.max(n.t, at.t) > 0.5 * Math.min(n.b - n.t, at.b - at.t));
              if (line) {
                line.words.push(word); line.boxes.push(at);
                Object.assign(line, { l: Math.min(line.l, at.l), r: Math.max(line.r, at.r), t: Math.min(line.t, at.t), b: Math.max(line.b, at.b), low: Math.max(line.low, at.low), top: Math.min(line.top, at.top), bottom: Math.max(line.bottom, at.bottom) });
              } else lines.push({ ...at, words: [word], boxes: [at], owner, transform });
            }
          }
        } else if (child.nodeType === 1 && inlineBox(child) && shown(child) && !/^(svg|script|style|select|textarea)$/.test(child.localName)) visit(child);
      }
    };
    visit(block);
    const out = { lines, broken, text: lines.map(l => l.words.join(' ')).join(' ') };
    layouts.set(block, out);
    return out;
  };

  /** A selector that works in querySelector and stays short. */
  const names = new Map();
  const good = c => !/[:[\]/!@%&.]|^\d|^-|^_/.test(c) && c.length < 32;
  const only = (sel, el) => { try { const hits = document.querySelectorAll(sel); return hits.length === 1 && hits[0] === el; } catch { return false; } };
  const base = el => el.localName + [...el.classList].filter(good).slice(0, 2).map(c => `.${CSS.escape(c)}`).join('');
  const name = el => {
    if (names.has(el)) return names.get(el);
    const find = () => {
      if (el === document.body || el === document.documentElement) return el.localName;
      if (el.id && good(el.id) && only(`#${CSS.escape(el.id)}`, el)) return `#${CSS.escape(el.id)}`;
      const own = base(el);
      if (only(own, el)) return own;
      const parent = el.parentElement;
      if (!parent) return own;
      const same = [...parent.children].filter(c => c.localName === el.localName);
      const nth = same.length > 1 ? `:nth-of-type(${same.indexOf(el) + 1})` : '';
      for (const p of chain(el)) {
        const from = p.id && good(p.id) ? `#${CSS.escape(p.id)}` : base(p);
        for (const tail of [own, own + nth]) if (only(`${from} ${tail}`, el)) return `${from} ${tail}`;
      }
      return `${name(parent)} > ${own}${nth}`;
    };
    const found = find();
    names.set(el, found);
    return found;
  };
  /** Elements that repeat one design share a signature, so their faults are reported once. */
  const signature = el => `${el.parentElement ? base(el.parentElement) : ''}>${el.localName}.${[...el.classList].sort().join('.')}#${el.id.replace(/\d+/g, '')}`;
  const snippet = el => { const t = ((el.innerText ?? el.textContent ?? '').trim() || el.getAttribute('aria-label') || el.placeholder || '').trim().replace(/\s+/g, ' '); return t.length > 26 ? `${t.slice(0, 24)}…` : t; };

  const root = scope ? document.querySelector(scope) : document.body;
  const all = [];
  const walk = el => {
    if (all.length >= 8000 || /^(script|style|noscript|template|br|wbr|iframe|object)$/.test(el.localName)) return;
    if (ignore && el.matches(ignore)) return;
    all.push(el);
    if (el.localName === 'svg') return;
    for (const c of (el.shadowRoot ?? el).children) walk(c);
  };
  if (root) walk(root);

  const looping = new Set();
  for (const a of document.getAnimations()) if (a.effect?.getComputedTiming().iterations === Infinity) looping.add(a.effect.target);
  const CONTROL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=radio]';
  const painted = s => rgba(s.backgroundColor)[3] > 0.04 || s.backgroundImage !== 'none';
  const sides = ['Top', 'Right', 'Bottom', 'Left'];
  const bordered = s => sides.every(k => px(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== 'none' && rgba(s[`border${k}Color`])[3] > 0.04);
  /** True when a person can see where this box starts and ends. */
  const edged = el => {
    const s = S(el);
    if (el === document.body || el === document.documentElement || inlineBox(el) && !painted(s)) return false;
    if (bordered(s) || s.boxShadow !== 'none' && !/ 0px 0px 0px 0px$/.test(s.boxShadow)) return true;
    if (!painted(s)) return false;
    const behind = chain(el).find(p => painted(S(p)));
    return !behind || S(behind).backgroundColor !== s.backgroundColor || s.backgroundImage !== 'none';
  };
  const containing = el => {
    const s = S(el), list = chain(el);
    if (s.position === 'fixed') return [];
    if (s.position !== 'absolute') return list;
    const at = list.findIndex(p => S(p).position !== 'static' || S(p).transform !== 'none');
    return at < 0 ? [] : list.slice(at);
  };
  /** Ancestors that can clip this element, nearest first, with absolutely positioned steps respected. */
  const clippers = el => {
    const found = [];
    let at = el;
    for (let guard = 0; guard < 60; guard++) {
      const next = containing(at)[0];
      if (!next || next === document.body || next === document.documentElement) return found;
      found.push(next);
      at = next;
    }
    return found;
  };
  const inner = el => { const r = R(el), s = S(el); return { l: r.l + px(s.borderLeftWidth), r: r.r - px(s.borderRightWidth), t: r.t + px(s.borderTopWidth), b: r.b - px(s.borderBottomWidth) }; };
  /** The part of an element's surroundings that is not clipped away, or null when nothing of it shows. */
  const window_ = el => {
    const w = { l: -1e6, t: -1e6, r: 1e6, b: 1e6 };
    for (const p of clippers(el)) {
      const s = S(p), c = inner(p);
      if (s.overflowX !== 'visible') { w.l = Math.max(w.l, c.l); w.r = Math.min(w.r, c.r); }
      if (s.overflowY !== 'visible') { w.t = Math.max(w.t, c.t); w.b = Math.min(w.b, c.b); }
    }
    return w;
  };
  window.__plumb = { S, R, px, up, chain, shown, rgba, font, inlineBox, bare, letters, layout, name, base, signature, snippet, root, all, looping, CONTROL, painted, edged, clippers, inner, window_ };
  return { elements: all.length, pictures: all.filter(el => /^(img|svg|canvas|video)$/.test(el.localName)).length, found: Boolean(root), full: all.length >= 8000 };
}

/** Faults that depend on the real viewport: sideways scroll, a page slightly too tall, things pinned off screen. */
export function viewportFaults({ phone }) {
  const { S, R, name, signature, shown, all, chain, px, CONTROL, layout, snippet } = window.__plumb;
  const de = document.documentElement, W = de.clientWidth, H = innerHeight, out = [];
  const add = (level, kind, el, text, box = R(el), extra = {}) => out.push({ level, kind, sel: name(el), sig: signature(el), text, box: [box.l, box.t, box.w ?? box.r - box.l, box.h ?? box.b - box.t], ...extra });

  const cutX = [de, document.body].map(el => S(el).overflowX);
  const noScrollX = /hidden|clip/.test(cutX[0]) || cutX[0] === 'visible' && /hidden|clip/.test(cutX[1]);
  if (phone && !document.querySelector('meta[name=viewport]')) add('problem', 'overflow', document.body, 'no <meta name="viewport">, so a real phone lays the page out 980 px wide and shrinks it', { l: 0, t: 0, w: W, h: 60 });

  /** Finds what makes `area` scroll sideways by experiment: hide one thing at a time and see whether that stops it. */
  const sideways = (area, over, what, edge) => {
    const hidden = [], reach = el => el.getBoundingClientRect().right;
    const set = (el, prop, value) => { const was = el.style.cssText; el.style.setProperty(prop, value, 'important'); return () => { el.style.cssText = was; }; };
    const helps = el => { const before = over(), undo = set(el, 'display', 'none'), gain = before - Math.max(0, over()); undo(); return gain; };
    for (let k = 0; k < 3 && over() > 1; k++) {
      let at = area, gain = over();
      while (!/^(table|pre|svg)$/.test(at.localName)) {
        const kids = [...at.children].filter(c => !/^(script|style|link)$/.test(c.localName)).sort((a, b) => reach(b) - reach(a)).slice(0, 60);
        const next = kids.map(c => [c, helps(c)]).filter(([, g]) => g >= gain * 0.8).sort((a, b) => b[1] - a[1])[0];
        if (!next) break;
        [at, gain] = next;
      }
      if (at === area && k) break;
      const by = Math.round(over()), box = R(at), parent = at.parentElement, enough = Math.max(1, by - gain + 1);
      const wide = [...at.querySelectorAll('*')].filter(c => S(c).whiteSpace === 'nowrap' && !S(c.parentElement).whiteSpace.includes('nowrap'));
      const tracks = el => (/grid/.test(S(el).display) ? S(el).gridTemplateColumns.split(' ').map(parseFloat).filter(v => v >= 0) : []);
      const own = tracks(at), outer = tracks(parent), track = Math.floor(Math.min(...own));
      const even = own.length > 1 && Math.max(...own) - track < 2, shrink = list => (list.length > 1 ? `repeat(${list.length}, minmax(0, 1fr))` : 'minmax(0, 1fr)');
      const fixed = 'its width is fixed', wraps = 'its text is not allowed to wrap', rigid = 'it cannot shrink below its content';
      const tries = at.localName === 'table' ? [[[at], 'wrap', '', 'a table is as wide as its cells need']] : at.localName === 'pre' ? [[[at], 'overflow-x', 'auto', 'its lines do not wrap']] : [
        [[at], 'max-width', '100%', fixed], [[at], 'min-width', '0', rigid], [[at], 'white-space', 'normal', wraps], [[at], 'overflow-wrap', 'anywhere', 'it holds a long unbroken word'], [[at], 'box-sizing', 'border-box', 'its padding is added to its width'], [[at], 'width', 'auto', fixed], [[at], 'flex-wrap', 'wrap', 'its items cannot wrap'], [[at], 'margin-right', '0', 'its right margin pushes it out'],
        [wide, 'white-space', 'normal', 'text inside it is not allowed to wrap'], [[parent], 'flex-wrap', 'wrap', 'its row cannot wrap'], [[parent], 'min-width', '0', rigid],
        // The width the columns have now comes first, because it keeps the wide layout as it is.
        ...(even ? [track, 280, 240, 200, 160].filter((v, i) => !i || v < track).map(v => [[at], 'grid-template-columns', `repeat(auto-fit, minmax(min(100%, ${v}px), 1fr))`, `its ${own.length} columns need ${track} px each`]) : []),
        ...(own.length ? [[[at], 'grid-template-columns', shrink(own), 'its columns cannot shrink below their content']] : []), ...(outer.length ? [[[parent], 'grid-template-columns', shrink(outer), 'its grid column cannot shrink below its content']] : []),
      ];
      const works = tries.filter(([els, prop, value]) => {
        if (prop === 'wrap') return true;
        if (!els.length) return false;
        const undo = els.map(el => set(el, prop, value)), stops = over() <= enough;
        for (const u of undo.reverse()) u();
        return stops;
      });
      add('problem', 'overflow', at, `makes ${what} scroll sideways by ${by} px (${Math.round(box.w)} px wide, reaching ${edge + by} where the screen ends at ${edge})`, box, { cause: works[0]?.[3] ?? '', tries: works.map(([els, prop, value]) => ({ on: els.map(name), prop, value, self: els[0] === at })) });
      if (at === area) break;
      hidden.push(set(at, 'display', 'none'));
    }
    for (const undo of hidden.reverse()) undo();
  };
  const over = () => Math.max(de.scrollWidth, cutX[1] === 'visible' ? document.body.scrollWidth : 0) - W;
  if (over() > 1 && !noScrollX) sideways(document.body, over, 'the page', W);
  // In an app shell the main panel scrolls instead of the page.
  for (const el of all) if (/auto|scroll/.test(S(el).overflowY) && /auto|scroll/.test(S(el).overflowX) && el !== document.body && el.clientWidth > W * 0.5 && el.clientHeight > H * 0.5 && el.scrollWidth - el.clientWidth > 1 && el.children.length > 1 && shown(el)) sideways(el, () => el.scrollWidth - el.clientWidth, name(el), Math.round(R(el).r));

  const tall = de.scrollHeight - H;
  if (tall > 0.5 && tall <= 160 && !/hidden|clip/.test(S(de).overflowY + S(document.body).overflowY)) {
    const screen = all.filter(el => shown(el) && Math.abs(R(el).h - H) < 1 && R(el).b >= de.scrollHeight - 24).at(-1);
    if (screen) add('problem', 'scroll', screen, `is a full screen tall (${Math.round(R(screen).h)} px) but starts at ${Math.round(R(screen).t)} px, so the page scrolls by ${Math.round(tall)} px for nothing`);
  }
  for (const el of all) {
    const s = S(el);
    if (!shown(el)) continue;
    if (/auto|scroll/.test(s.overflowY) && el.localName !== 'textarea' && el !== document.body) {
      const by = el.scrollHeight - el.clientHeight;
      if (by >= 1 && by <= 12) add(by <= 4 ? 'problem' : 'note', 'scroll', el, `scrolls by only ${by} px: its content is just too tall for it`);
    }
    if (s.position !== 'fixed') continue;
    // A pinned element cannot be scrolled into view, so anything past the edge is lost.
    const box = R(el), inside = [el, ...el.querySelectorAll('*')].filter(e => shown(e) && (e.matches(CONTROL) || [...e.childNodes].some(window.__plumb.bare)));
    if (box.r <= 1 || box.l >= W - 1 || box.b <= 1 || box.t >= H - 1) continue;
    for (const e of inside) {
      if (chain(e, el.parentElement).some(p => /auto|scroll/.test(S(p).overflowY + S(p).overflowX))) continue;
      const r = R(e), past = { bottom: r.b - H, right: r.r - W, left: -r.l, top: -r.t };
      const [side, by] = Object.entries(past).sort((a, b) => b[1] - a[1])[0];
      if (by > 2) { add('problem', 'cut', e, `"${snippet(e)}" is pinned ${Math.round(by)} px past the ${side} of the screen and cannot be scrolled to`); break; }
    }
  }
  // A page that cannot scroll loses whatever is below the screen.
  if (/hidden|clip/.test(S(de).overflowY + S(document.body).overflowY) && !/auto|scroll/.test(S(document.body).overflowY)) {
    const lost = all.filter(el => shown(el) && (el.matches(CONTROL) || [...el.childNodes].some(window.__plumb.bare)) && R(el).b > H + 2 && R(el).l < W && R(el).r > 0
      && [el, ...chain(el)].every(p => /static|relative/.test(S(p).position) && S(p).transform === 'none' && (p === document.body || p === de || S(p).overflowY === 'visible')));
    if (lost.length) add('problem', 'cut', lost[0], `"${snippet(lost[0])}" ends ${Math.round(R(lost[0]).b - H)} px below the screen${lost.length > 1 ? `, with ${lost.length - 1} more after it,` : ''} and the page cannot scroll (overflow: hidden)`, R(lost[0]), { pinned: true });
  }
  // A bar pinned to the top or bottom hides whatever cannot be scrolled out from behind it.
  const bars = all.filter(el => S(el).position === 'fixed' && shown(el) && R(el).w > W * 0.8 && R(el).h < H * 0.4 && R(el).h > 8 && window.__plumb.painted(S(el)));
  for (const bar of bars) {
    const b = R(bar), top = b.t < 2, bottom = b.b > H - 2, lift = Math.max(0, de.scrollHeight - H);
    if (top === bottom) continue;
    const under = all.find(el => shown(el) && !bar.contains(el) && ![el, ...chain(el)].some(p => /fixed|sticky/.test(S(p).position)) && (el.matches(`${CONTROL},img`) || [...el.childNodes].some(window.__plumb.bare)) && (el.localName === 'img' ? R(el).h < H * 0.4 ? [R(el)] : [] : layout(el).lines).some(l => (top ? l.t < b.b - 2 && l.b > b.t : l.b > b.t + lift + 2 && l.t < b.b + lift) && l.r > b.l && l.l < b.r));
    if (under) add(top ? 'problem' : 'note', 'overlap', under, `${snippet(under) ? `"${snippet(under)}"` : 'it'} is hidden behind ${name(bar)} and cannot be scrolled clear of it (${Math.round(b.h)} px bar pinned to the ${top ? 'top' : 'bottom'})`, R(under), { pinned: top });
  }
  if (phone) {
    const small = all.filter(el => /^(input|select|textarea)$/.test(el.localName) && !/^(checkbox|radio|range|button|submit|reset|file|color|hidden|image)$/.test(el.type) && shown(el) && px(S(el).fontSize) < 16);
    if (small.length) add('note', 'type', small[0], `${small.length > 1 ? `${small.length} fields have` : 'field has'} text under 16 px (${S(small[0]).fontSize}), so iOS Safari zooms the page when one is focused`);
  }
  return out;
}

/** Faults in how things sit next to each other. */
export async function layoutFaults({ phone }) {
  const P = window.__plumb, { S, R, px, up, chain, shown, font, inlineBox, bare, letters, layout, name, signature, snippet, all, looping, CONTROL, painted, edged, clippers, inner } = P;
  const out = [], W = document.documentElement.clientWidth;
  const n = (v, d = 1) => Number(v.toFixed(d));
  const add = (level, kind, el, text, box = R(el), extra = {}) => out.push({ level, kind, sel: name(el), sig: signature(el), text, box: [box.l, box.t, box.w ?? box.r - box.l, box.h ?? box.b - box.t], ...extra });
  const hidesX = [document.documentElement, document.body].some(el => /hidden|clip/.test(S(el).overflowX));
  const quoted = el => { const t = snippet(el); return t ? `"${t}" ` : ''; };
  const visible = all.filter(shown);
  const flow = el => /static|relative|sticky/.test(S(el).position) && S(el).float === 'none';
  const still = el => S(el).transform === 'none' && S(el).translate === 'none' && S(el).rotate === 'none';
  const moving = el => [el, ...chain(el)].some(p => looping.has(p));
  const isFlex = el => /flex/.test(S(el).display), isGrid = el => /grid/.test(S(el).display);
  const isRowFlex = el => isFlex(el) && !/column/.test(S(el).flexDirection);
  /** The value most of the list shares, if at least `share` of it does. */
  const shared = (list, share = 0.6, least = 2) => {
    let best = null, count = 0;
    for (const v of list) { const c = list.filter(x => Math.abs(x - v) < 0.6).length; if (c > count) [best, count] = [v, c]; }
    return count >= least && count >= list.length * share ? best : null;
  };
  const near = (a, b, t = 0.6) => a !== null && b !== null && Math.abs(a - b) < t;
  const blocks = visible.filter(el => (!inlineBox(el) || !el.parentElement) && el.localName !== 'svg' && [...el.childNodes].some(c => bare(c) || c.nodeType === 1 && inlineBox(c)) && layout(el).lines.length);
  const isBlock = new Set(blocks);

  // ---- Text and boxes cut off, or spilling out ----
  const fades = el => {
    const s = S(el);
    if (s.maskImage !== 'none' && s.maskImage) return true;
    if (['::before', '::after'].some(p => { const q = getComputedStyle(el, p); return q.content !== 'none' && /gradient/.test(q.backgroundImage); })) return true;
    return [...el.children].some(c => S(c).position === 'absolute' && /gradient/.test(S(c).backgroundImage) && !c.textContent.trim());
  };
  // Carousels, marquees and sliding panels cut their content on purpose.
  const slides = (el, clip) => {
    for (const p of [el, ...chain(el, up(clip))]) {
      if (!still(p) || looping.has(p) || S(p).scrollSnapType !== 'none' || fades(p)) return true;
      if (p !== el) { const row = [...p.children].filter(shown); if (row.length > 2 && R(row.at(-1)).l > R(row[0]).r - 1 && R(row.at(-1)).r > inner(clip).r + 1 && isRowFlex(p)) return true; }
      if (p === clip) break;
    }
    return false;
  };
  const cut = new Set();
  const covers = el => clippers(el).some(p => cut.has(p));
  for (const el of blocks) {
    // Text hidden from screen readers is decoration, such as a giant word bleeding off a panel.
    if (el.closest('[aria-hidden=true]')) continue;
    const { lines } = layout(el);
    let doneX = false, doneY = false;
    for (const clip of [el, ...clippers(el)]) {
      const s = S(clip), box = inner(clip);
      if (/auto|scroll/.test(s.overflowX)) doneX = true;
      if (/auto|scroll/.test(s.overflowY)) doneY = true;
      const x = !doneX && /hidden|clip/.test(s.overflowX), y = !doneY && /hidden|clip/.test(s.overflowY);
      if (!x && !y || box.b - box.t < 4 || box.r - box.l < 4) continue;
      const right = Math.max(...lines.map(l => l.r)) - box.r, left = box.l - Math.min(...lines.map(l => l.l));
      const seenX = lines.some(l => l.l < box.r - 1 && l.r > box.l + 1);
      if (x && seenX && Math.max(right, left) > 1.5 && !cut.has(clip)) {
        if (s.textOverflow === 'ellipsis' && clip.scrollWidth > clip.clientWidth) add('note', 'truncated', clip, `${quoted(el)}is shortened with an ellipsis: ${Math.round(100 * (box.r - box.l) / clip.scrollWidth)}% of the text fits`);
        else if (!slides(el, clip) && !moving(el)) add('problem', 'cut', el, `${quoted(el)}loses ${Math.round(Math.max(right, left))} px at its ${right > left ? 'right' : 'left'}${clip === el ? '' : `, cut by ${name(clip)}`} (overflow: ${s.overflowX})`);
        cut.add(clip).add(el);
        break;
      }
      const starts = lines.filter(l => l.t < box.b - 1 && l.b > box.t + 1);
      const hangs = /[gjpqy]/.test(lines.at(-1).words.join('')) && lines.at(-1).transform !== 'uppercase', low = Math.max(lines.at(-1).b, hangs ? lines.at(-1).low - 0.5 : 0) - box.b, high = box.t - Math.min(...lines.map(l => l.t));
      if (y && seenX && starts.length && Math.max(low, high) > 1 && !cut.has(clip)) {
        const clamped = s.webkitLineClamp !== 'none' && s.webkitLineClamp;
        const gone = lines.length - lines.filter(l => l.b <= box.b + 1 && l.t >= box.t - 1).length;
        if (clamped) add('note', 'truncated', clip, `${quoted(el)}is clamped to ${s.webkitLineClamp} lines and hides ${lines.length - Number(s.webkitLineClamp)}`);
        else if (!slides(el, clip) && !moving(el)) add('problem', 'cut', el, `${quoted(el)}is cut off at the ${low > high ? 'bottom' : 'top'}: ${gone ? `${gone} of ${lines.length} line${lines.length > 1 ? 's' : ''} not fully visible` : 'the tails of its letters are missing'} in ${clip === el ? `its ${n(box.b - box.t, 0)} px box` : `${name(clip)} (${n(box.b - box.t, 0)} px tall)`}, overflow: ${s.overflowY}`);
        cut.add(clip).add(el);
        break;
      }
    }
    // A page that hides sideways overflow cuts off whatever reaches past the screen.
    const past = Math.max(...lines.map(l => l.r)) - W;
    if (hidesX && past > 1.5 && !cut.has(el) && !covers(el) && !doneX && Math.min(...lines.map(l => l.l)) < W - 1 && ![el, ...chain(el)].some(p => S(p).position === 'fixed') && !slides(el, document.body) && !moving(el)) {
      add('problem', 'cut', el, `${quoted(el)}runs ${Math.round(past)} px past the right of the screen, where the page hides it (overflow-x: hidden)`);
      cut.add(el);
    }
    // Text past the edge of the visible box that should hold it.
    if (cut.has(el) || covers(el) || moving(el)) continue;
    const holder = [el, ...chain(el)].find(p => edged(p) || /auto|scroll|hidden|clip/.test(S(p).overflowX + S(p).overflowY));
    if (!holder || holder === document.documentElement || !edged(holder) || /auto|scroll|hidden|clip/.test(S(holder).overflowX + S(holder).overflowY)) continue;
    const between = [el, ...chain(el, holder)].filter(p => p !== holder);
    if (between.some(p => !flow(p) || !still(p) || px(S(p).marginLeft) < 0 || px(S(p).marginRight) < 0 || px(S(p).marginTop) < 0 || px(S(p).marginBottom) < 0)) continue;
    const box = R(holder), right = Math.max(...lines.map(l => l.r)) - box.r, low = Math.max(...lines.map(l => l.b)) - box.b;
    if (right > 1.5 || low > 1.5) add('problem', 'spill', el, `${quoted(el)}spills ${Math.round(Math.max(right, low))} px out of the ${right > low ? 'right' : 'bottom'} of ${holder === el ? 'its own box' : name(holder)} (${n(box.w, 0)}x${n(box.h, 0)})`);
  }
  for (const el of visible) {
    if (!(el.matches(CONTROL) || edged(el)) || inlineBox(el) || covers(el) || cut.has(el) || moving(el) || !snippet(el) && !el.matches(CONTROL)) continue;
    const box = R(el), around = clippers(el);
    if (hidesX && box.r - W > 1.5 && box.l < W - 24 && !around.some(p => S(p).overflowX !== 'visible' || cut.has(p)) && ![el, ...chain(el)].some(p => S(p).position === 'fixed') && !slides(el, document.body)) {
      add('problem', 'cut', el, `${quoted(el)}has its right edge ${Math.round(box.r - W)} px past the screen, where the page hides it (overflow-x: hidden)`);
      cut.add(el);
      continue;
    }
    for (const clip of around) {
      const s = S(clip);
      if (/auto|scroll/.test(s.overflowX + s.overflowY)) break;
      if (!/hidden|clip/.test(s.overflowX + s.overflowY)) continue;
      const c = inner(clip), past = {};
      if (/hidden|clip/.test(s.overflowX)) Object.assign(past, { left: c.l - box.l, right: box.r - c.r });
      if (/hidden|clip/.test(s.overflowY)) Object.assign(past, { top: c.t - box.t, bottom: box.b - c.b });
      const worst = Object.entries(past).filter(([, v]) => v > 1.5).sort((a, b) => b[1] - a[1]);
      if (!worst.length) continue;
      const overlap = Math.min(box.r, c.r) - Math.max(box.l, c.l) > 4 && Math.min(box.b, c.b) - Math.max(box.t, c.t) > 4;
      if (overlap && !slides(el, clip)) { add('problem', 'cut', el, `${quoted(el)}has its ${worst.map(w => w[0]).join(' and ')} edge${worst.length > 1 ? 's and corner' : ''} hidden: ${worst.map(w => `${Math.round(w[1])} px`).join(' and ')} past ${name(clip)}`); cut.add(el); }
      break;
    }
  }

  // Whole lines missing below the fold of a box that cannot scroll.
  for (const clip of visible) {
    const s = S(clip), box = inner(clip);
    if (!/hidden|clip/.test(s.overflowY) || cut.has(clip) || covers(clip) || box.b - box.t < 40 || clip.scrollHeight - clip.clientHeight < 8 || s.webkitLineClamp !== 'none' && s.webkitLineClamp) continue;
    const inside = blocks.filter(el => clip !== el && clip.contains(el) && !cut.has(el) && clippers(el).find(p => S(p).overflowY !== 'visible') === clip);
    const gone = inside.filter(el => layout(el).lines[0].t > box.b - 1 && layout(el).lines[0].l < box.r && layout(el).lines[0].r > box.l);
    if (!gone.length || gone.length === inside.length || slides(gone[0], clip) || moving(gone[0])) continue;
    add('problem', 'cut', clip, `is ${n(box.b - box.t, 0)} px tall and hides ${gone.length} of the ${inside.length} pieces of text in it, from "${snippet(gone[0])}" down (overflow: ${s.overflowY})`);
    cut.add(clip);
  }

  // ---- A child's square corner over its parent's round one ----
  const opaque = el => S(el).backgroundImage !== 'none' || P.rgba(S(el).backgroundColor)[3] > 0.9 || /^(img|video|canvas)$/.test(el.localName);
  for (const el of visible) {
    const s = S(el), radius = px(s.borderTopLeftRadius);
    if (radius < 5 || !edged(el) || /hidden|clip|auto|scroll/.test(s.overflowX) || s.clipPath !== 'none') continue;
    const box = inner(el);
    for (const child of [...el.children, ...[...el.children].flatMap(c => [...c.children])]) {
      if (!shown(child) || !flow(child) || !opaque(child) || !still(child)) continue;
      if (S(child).backgroundColor === s.backgroundColor && !/^(img|video|canvas)$/.test(child.localName) && S(child).backgroundImage === 'none') continue;
      const c = R(child), cs = S(child), hits = [];
      for (const [v, h] of [['Top', 'Left'], ['Top', 'Right'], ['Bottom', 'Left'], ['Bottom', 'Right']]) {
        const dx = h === 'Left' ? c.l - box.l : box.r - c.r, dy = v === 'Top' ? c.t - box.t : box.b - c.b;
        const own = px(cs[`border${v}${h}Radius`]), want = px(s[`border${v}${h}Radius`]) - px(s[`border${h}Width`]);
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && want - own > 3) hits.push(`${v} ${h}`.toLowerCase());
      }
      if (hits.length) { add('problem', 'corner', child, `has square corners over the ${radius} px rounded corners of ${name(el)} (${hits.join(', ')})`); break; }
    }
  }

  // ---- Edges that nearly line up, gaps that nearly match, heights that nearly agree ----
  const baseline = el => { const b = [el, ...el.querySelectorAll('*')].find(e => isBlock.has(e)); return b ? layout(b).lines[0].b : null; };
  const kidsOf = el => [...el.children].filter(c => shown(c) && flow(c) && still(c) && R(c).w > 1 && R(c).h > 1 && (!inlineBox(c) || isFlex(el) || isGrid(el)));
  // Large type is often pulled left a little so its strokes look level.
  const hung = (el, by) => by < 0 && isBlock.has(el) && px(S(el).fontSize) >= 28 && -by <= px(S(el).fontSize) * 0.1;
  const seen = new Set();
  const offLine = (el, axis, by, line, what, level = 'problem') => {
    if (seen.has(el) || chain(el).some(p => seen.has(p))) return;
    seen.add(el);
    const side = axis === 'x' ? (by > 0 ? 'right' : 'left') : (by > 0 ? 'below' : 'above');
    add(level, 'align', el, `${quoted(el)}sits ${n(Math.abs(by))} px ${axis === 'x' ? `to the ${side} of` : side} ${what}`, R(el), { guide: { axis, at: line } });
  };
  for (const parent of visible) {
    if (/^(svg|select|table|colgroup)$/.test(parent.localName)) continue;
    const kids = kidsOf(parent);
    if (kids.length < 2 || kids.length > 400) continue;
    const r = kids.map(R);
    const rows = [];
    kids.forEach((k, i) => {
      const row = rows.at(-1), last = row && R(row.at(-1));
      if (row && r[i].l >= last.r - Math.max(1, Math.min(r[i].w, last.w) * 0.5) && Math.min(r[i].b, last.b) - Math.max(r[i].t, last.t) > 0.4 * Math.min(r[i].h, last.h)) row.push(k); else rows.push([k]);
    });
    const alike = list => list.every(k => signature(k) === signature(list[0]));
    const stacked = rows.length === kids.length;

    if (stacked && kids.length >= 3) {
      const L = shared(r.map(b => b.l)), C = shared(r.map(b => b.cx)), Rt = shared(r.map(b => b.r));
      const sameWidth = shared(r.map(b => b.w)) !== null;
      kids.forEach((k, i) => {
        const by = L === null ? 0 : r[i].l - L, far = Math.abs(by) > 3.5;
        if (Math.abs(by) < 0.75 || Math.abs(by) > 16 || near(r[i].cx, C) || !sameWidth && near(r[i].r, Rt)) return;
        if (hung(k, by)) return;
        if (far && !(kids.length >= 4 && alike(kids) && shared(r.map(b => b.l), 0.74, 3) !== null)) return;
        offLine(k, 'x', by, L, `the left edge that ${r.filter(b => near(b.l, L)).length} of its ${kids.length - 1} siblings share`);
      });
    }
    for (const row of rows) {
      if (row.length < 2) continue;
      const b = row.map(R), T = shared(b.map(x => x.t)), M = shared(b.map(x => x.cy)), B = shared(b.map(x => x.b));
      const flat = /baseline/.test(S(parent).alignItems) || !isFlex(parent) && !isGrid(parent);
      if (row.length >= 3) row.forEach((k, i) => {
        const by = T === null ? 0 : b[i].t - T;
        if (Math.abs(by) < 0.75 || Math.abs(by) > 3.5 || near(b[i].cy, M) || B !== null && near(b[i].b, B) && shared(b.map(x => x.h)) === null || flat && near(baseline(k), shared(row.map(baseline).filter(v => v !== null)))) return;
        offLine(k, 'y', by, T, `the top edge that ${b.filter(x => near(x.t, T)).length} others in its row share`);
      });
      // Boxes with visible edges that start level should end level.
      const solid = row.filter(k => edged(k) && !/^(img|svg|video)$/.test(k.localName)), tools = solid.filter(k => k.matches(CONTROL) && !/^(checkbox|radio|range)$/.test(k.type));
      const boxes = solid.length === row.length ? solid : tools.length > 1 && R(tools.at(-1)).l - R(tools[0]).r < 40 * tools.length + tools.reduce((a, k) => a + R(k).w, 0) ? tools : [];
      if (boxes.length >= 2) {
        const h = boxes.map(k => R(k).h), spread = Math.max(...h) - Math.min(...h);
        const level = boxes.every(k => near(R(k).t, R(boxes[0]).t));
        const controls = boxes.every(k => k.matches(CONTROL));
        const masonry = rows.length === 1 && boxes.some(k => kidsOf(k).filter(edged).length > 1);
        if (spread >= 1 && !masonry && (level && (alike(boxes) || spread <= 40) || controls && spread <= 6)) {
          const short = boxes[h.indexOf(Math.min(...h))], long = boxes[h.indexOf(Math.max(...h))];
          add('problem', 'heights', short, `${quoted(short)}is ${n(R(short).h)} px tall beside ${quoted(long)}at ${n(R(long).h)} px`, { l: Math.min(...b.map(x => x.l)), r: Math.max(...b.map(x => x.r)), t: Math.min(...b.map(x => x.t)), b: Math.max(...b.map(x => x.b)) }, level ? { guide: { axis: 'y', at: R(short).b } } : {});
        }
      }
    }
    const gapCheck = (list, start, end, axis) => {
      if (list.length < 3 || !alike(list)) return;
      const gaps = list.slice(1).map((k, i) => R(k)[start] - R(list[i])[end]);
      if (gaps.length === 2) {
        // Two gaps cannot say which is wrong, only that they were probably meant to match.
        const by = Math.abs(gaps[0] - gaps[1]);
        if (by >= 0.9 && by <= 3.5 && Math.min(...gaps) >= 4 && !list.some(k => seen.has(k))) add('note', 'gap', list[1], `has ${n(gaps[0])} px before it and ${n(gaps[1])} px after it, among three alike`);
        return;
      }
      const usual = shared(gaps, 0.6);
      if (usual === null) return;
      gaps.forEach((g, i) => {
        const by = g - usual, k = list[i + 1];
        if (Math.abs(by) < 0.9 || seen.has(k) || seen.has(list[i])) return;
        if (Math.abs(by) > 3.5 && (usual < 4 || Math.abs(by) > usual)) return;
        if (i > 0 && seen.has(list[i - 1])) return;
        const a = R(list[i]), c = R(k);
        const box = axis === 'x' ? { l: a.r, r: c.l, t: Math.min(a.t, c.t), b: Math.max(a.b, c.b) } : { l: Math.min(a.l, c.l), r: Math.max(a.r, c.r), t: a.b, b: c.t };
        add('problem', 'gap', k, `has a ${n(g)} px gap before it; the other gaps between these siblings are ${n(usual)} px`, box);
        seen.add(k);
      });
    };
    if (stacked) gapCheck(kids, 't', 'b', 'y');
    else for (const row of rows) gapCheck(row, 'l', 'r', 'x');

    // The boxes may line up while the text inside one of them does not.
    for (const tag of new Set(kids.map(k => k.localName))) {
      const mates = kids.filter(k => k.localName === tag && isBlock.has(k) && !/center|right|end/.test(S(k).textAlign));
      if (mates.length < 4) continue;
      const starts = mates.map(k => layout(k).lines[0].l - R(k).l), usual = shared(starts, 0.5, 3), most = shared(starts, 0.74, 3);
      if (stacked && usual !== null) mates.forEach((k, i) => {
        const by = starts[i] - usual;
        if (Math.abs(by) >= 0.9 && Math.abs(by) <= (most !== null && alike(mates) ? 12 : 3.5)) offLine(k, 'x', by, R(k).l + usual, `where the text of ${starts.filter(v => near(v, usual)).length} rows beside it starts`);
      });
    }
    for (const row of rows) {
      const mates = row.filter(k => isBlock.has(k) && layout(k).lines.length === 1 && S(k).fontSize === S(row[0]).fontSize), line = shared(mates.map(k => layout(k).lines[0].b), 0.6);
      if (mates.length >= 3 && line !== null) for (const k of mates) { const by = layout(k).lines[0].b - line; if (Math.abs(by) >= 0.9 && Math.abs(by) <= 3.5) offLine(k, 'y', by, line, `the baseline that ${mates.length - 1} others in its row share`); }
    }

    // The same part of each repeated item should sit in the same place.
    if (kids.length >= 3 && alike(kids)) {
      const parts = new Map();
      const visit = (el, kid, path, depth) => {
        kidsOf(el).slice(0, 12).forEach((c, i) => {
          const key = `${path}/${c.localName}${i}`;
          (parts.get(key) ?? parts.set(key, []).get(key)).push({ el: c, kid, prev: kidsOf(el)[i - 1] });
          if (depth < 4) visit(c, kid, key, depth + 1);
        });
      };
      for (const k of kids) if (!seen.has(k)) visit(k, k, '', 1);
      for (const list of parts.values()) {
        if (list.length < 3 || list.length < kids.length * 0.7) continue;
        const rel = list.map(({ el, kid }) => ({ l: R(el).l - R(kid).l, r: R(kid).r - R(el).r, c: R(el).cx - R(kid).cx, t: R(el).t - R(kid).t, m: R(el).cy - R(kid).cy, w: R(el).w }));
        const L = shared(rel.map(x => x.l)), Rt = shared(rel.map(x => x.r)), C = shared(rel.map(x => x.c));
        const widths = shared(list.map(x => (x.prev ? R(x.prev).w : 0)));
        list.forEach(({ el, kid, prev }, i) => {
          const by = L === null ? 0 : rel[i].l - L;
          if (Math.abs(by) < 0.75 || Math.abs(by) > 3.5 || near(rel[i].c, C) || shared(rel.map(x => x.w)) === null && near(rel[i].r, Rt)) return;
          const sameRow = prev && R(prev).r <= R(el).l + 1;
          if (sameRow && !near(R(prev).w, widths)) return;
          offLine(el, 'x', by, R(kid).l + L, `where the same part sits in ${rel.filter(x => near(x.l, L)).length} of its ${list.length - 1} neighbours`);
        });
        const words = list.filter(x => isBlock.has(x.el) && layout(x.el).lines.length === 1);
        if (words.length === list.length && list.length >= 4) {
          const end = /right|end/.test(S(list[0].el).textAlign), inset = words.map(({ el }) => { const l = layout(el).lines[0]; return end ? R(el).r - l.r : l.l - R(el).l; }), usual = /center/.test(S(list[0].el).textAlign) ? null : shared(inset, 0.6, 3);
          if (usual !== null) words.forEach(({ el }, i) => {
            const by = (inset[i] - usual) * (end ? -1 : 1);
            if (Math.abs(by) >= 0.9 && Math.abs(by) <= 3.5) offLine(el, 'x', by, end ? R(el).r - usual : R(el).l + usual, `where the same text ${end ? 'ends' : 'starts'} in ${inset.filter(v => near(v, usual)).length} of its ${list.length - 1} neighbours`);
          });
        }
        const inRow = rows.find(row => row.length >= 3 && list.every(x => row.includes(x.kid)));
        if (!inRow) continue;
        const T = shared(rel.map(x => x.t)), M = shared(rel.map(x => x.m));
        list.forEach(({ el, kid }, i) => {
          const by = T === null ? 0 : rel[i].t - T;
          if (Math.abs(by) < 0.75 || Math.abs(by) > 3.5 || near(rel[i].m, M)) return;
          offLine(el, 'y', by, R(kid).t + T, `where the same part sits in ${rel.filter(x => near(x.t, T)).length} of its ${list.length - 1} neighbours`);
        });
      }
    }
  }

  // ---- Left edges down the page, across different parents ----
  const column = visible.filter(el => !seen.has(el) && flow(el) && still(el) && !inlineBox(el) && (isBlock.has(el) && !/center|right|end/.test(S(el).textAlign) || /^(img|video|table|form)$/.test(el.localName) || edged(el)) && !chain(el).some(p => seen.has(p) || !flow(p) || !still(p)) && R(el).w > 40)
    .map(el => ({ el, l: isBlock.has(el) && !edged(el) ? Math.min(...layout(el).lines.map(l => l.l)) : R(el).l, t: R(el).t, b: R(el).b })).filter(x => !edged(x.el) || !isBlock.has(x.el)).sort((a, b) => a.t - b.t);
  for (const [i, x] of column.entries()) {
    const others = column.filter(y => y !== x && !y.el.contains(x.el) && !x.el.contains(y.el));
    const line = others.find(y => Math.abs(y.l - x.l) >= 1.5 && Math.abs(y.l - x.l) <= 3.5)?.l;
    if (line === undefined || hung(x.el, x.l - line)) continue;
    const on = others.filter(y => near(y.l, line)), with_ = others.filter(y => near(y.l, x.l, 1));
    if (on.length < 4 || with_.length || new Set(on.map(y => y.el.parentElement)).size < 2) continue;
    const before = column.slice(0, i).findLast(y => y.b <= x.t + 1 && !y.el.contains(x.el)), after = column.slice(i + 1).find(y => y.t >= x.b - 1);
    if (before && !near(before.l, line) || after && !near(after.l, line) || !before && !after) continue;
    offLine(x.el, 'x', x.l - line, line, `the left edge ${on.length} other elements share`);
  }

  // ---- Near misses of up to 14 px, among things that otherwise line up ----
  const LOW = 3.5, HIGH = 14.5, kin = (a, b) => a.localName === b.localName && (!a.classList.length && !b.classList.length || [...a.classList].some(c => b.classList.contains(c)));
  const flagged = el => seen.has(el) || chain(el).some(p => seen.has(p));
  const reach = list => { const b = list.map(R); return { l: Math.min(...b.map(x => x.l)), r: Math.max(...b.map(x => x.r)), t: Math.min(...b.map(x => x.t)), b: Math.max(...b.map(x => x.b)) }; };
  const indents = [];
  for (const parent of visible) {
    if (/^(svg|select|table|colgroup|ul|ol|dl|fieldset|details)$/.test(parent.localName)) continue;
    const kids = kidsOf(parent), r = kids.map(R);
    if (kids.length < 2 || kids.length > 60) continue;

    // A line of text a few px in from the column it belongs to.
    if (kids.every((k, i) => !i || r[i].t >= r[i - 1].b - 1)) {
      const links = kids.some(k => k.matches(CONTROL)), text = k => isBlock.has(k) && !edged(k);
      // Padding only counts as an indent when nothing else, such as an icon, sits in it.
      const start = (k, i) => r[i].l + (text(k) && !links && !painted(S(k)) && !k.children.length && ['::before', '::after'].every(p => /none|normal/.test(getComputedStyle(k, p).content)) ? px(S(k).paddingLeft) : 0);
      const starts = kids.map(start), line = kids.length > 2 ? shared(starts, 0.6) : starts[0];
      if (line !== null) kids.forEach((k, i) => {
        const by = starts[i] - line, s = S(k), heading = kids[i - 1];
        if (Math.abs(by) <= LOW || Math.abs(by) >= HIGH || !text(k) || flagged(k) || /center|right|end/.test(s.textAlign) || px(s.borderLeftWidth) || !/^(p|div|span|h[1-6]|small|time)$/.test(k.localName)) return;
        const own = (by > 0 ? px(s.marginLeft) + px(s.paddingLeft) + px(s.left) : px(s.marginLeft));
        if (Math.abs(own - by) > 1 || near(layout(k).lines[0].l, line, 1)) return;
        if (hung(k, by)) return;
        const on = starts.filter(v => near(v, line)).length;
        if (kids.length === 2 && !/^h[1-6]$/.test(heading?.localName ?? '')) return;
        indents.push({ k, by, line, on, tie: on < 3, heading: heading && /^h[1-6]$/.test(heading.localName) });
      });
    }

    const rows = [];
    kids.forEach((k, i) => { const row = rows.at(-1); if (row && r[i].l >= R(row.at(-1)).r - 1 && r[i].t < R(row.at(-1)).b) row.push(k); else rows.push([k]); });
    for (const row of rows) {
      const cards = row.length > 1 && row.every(k => edged(k) && !k.matches(CONTROL) && kin(k, row[0]) && R(k).h > 72 && R(k).w > 100);
      if (!cards) continue;
      const b = row.map(R), T = shared(b.map(x => x.t)), B = shared(b.map(x => x.b));
      if (row.length > 2 && T !== null) row.forEach((k, i) => {
        const by = b[i].t - T, foot = B === null ? 0 : b[i].b - B;
        // Equal growth at both ends, or a whole card moved with others moved too, is a design.
        if (Math.abs(by) <= LOW || Math.abs(by) >= HIGH || flagged(k) || Math.abs(by + foot) < 2 || b.filter(x => !near(x.t, T)).length > 1) return;
        const box = reach(row);
        add('note', 'align', k, `${quoted(k)}starts ${n(Math.abs(by))} px ${by > 0 ? 'below' : 'above'} the other ${row.length - 1} cards in its row${near(foot, 0, 1) ? ' and ends level with them' : ''}; leave it if that is meant to make it stand out`, { ...box, b: Math.min(box.b, box.t + 90) }, { guide: { axis: 'y', at: T }, whole: true });
      });
      // Cards that end level show it when the buttons at their feet do not.
      if (b.every(x => near(x.b, b[0].b, 1))) {
        const last = row.map(card => {
          const button = [...card.querySelectorAll('button,a[href],[role=button],input[type=submit]')].filter(c => shown(c) && flow(c) && still(c) && edged(c)).at(-1);
          return button && ![...card.querySelectorAll('*')].some(e => shown(e) && (isBlock.has(e) || /^(img|svg)$/.test(e.localName)) && !button.contains(e) && !e.contains(button) && R(e).b > R(button).t + 1) ? button : null;
        });
        if (last.every(Boolean)) {
          const mids = last.map(x => R(x).cy), most = shared(mids), spread = Math.max(...mids) - Math.min(...mids);
          const odd = last.find((x, i) => (most === null ? near(mids[i], Math.max(...mids)) : !near(mids[i], most)));
          if (spread >= 2 && !flagged(odd)) {
            const slip = most !== null && spread < HIGH, line = most ?? Math.min(...mids);
            add(slip ? 'problem' : 'note', 'align', odd, `${quoted(odd)}is up to ${n(spread)} px off the line of the buttons in this row of ${row.length} cards, though the cards end level${slip ? '' : '; leave it if they are meant to follow the text above them'}`, reach(last), { guide: { axis: 'y', at: line }, whole: true });
          }
        }
      }
    }

    // Columns that stop just short of the edge other boxes reach.
    const grid = isGrid(parent) || isRowFlex(parent), first = rows[0];
    if (grid && first.length > 1 && first.every(k => edged(k) && kin(k, first[0]) && R(k).w > 100 && near(R(k).w, R(first[0]).w)) && !/auto|scroll|hidden|clip/.test(S(parent).overflowX) && !edged(parent)) {
      const right = R(parent).r - px(S(parent).paddingRight), left = R(parent).l + px(S(parent).paddingLeft), end = reach(first), by = right - end.r;
      const edge = visible.find(e => edged(e) && !e.contains(parent) && !parent.contains(e) && flow(e) && R(e).w > 100 && near(R(e).r, right, 1) && near(R(e).l, left, 1));
      if (by >= 2 && by < HIGH && near(end.l, left, 1) && edge) add('problem', 'align', parent, `its ${first.length} columns end ${n(by)} px short of the right edge that ${name(edge)} reaches`, { ...end, r: right }, { guide: { axis: 'x', at: right } });
    }
  }
  // The same indent on several elements is a style. On one element it is probably a slip.
  for (const { k, by, line, on, tie, heading } of indents) {
    if (indents.filter(x => near(x.by, by, 1)).length > 1) continue;
    const sure = !tie && Math.abs(by) <= 8;
    add(sure ? 'problem' : 'note', 'align', k, `${quoted(k)}starts ${n(Math.abs(by))} px to the ${by > 0 ? 'right' : 'left'} of ${heading ? 'the heading above it' : 'the text around it'}${tie ? '' : ` and ${on - (heading ? 1 : 0)} other elements`}${sure ? '' : '; leave it if the indent is meant'}`, R(k), { guide: { axis: 'x', at: line } });
    seen.add(k);
  }

  // ---- A bar with more room at one end than the other ----
  for (const bar of visible) {
    if (!isFlex(bar) && !isGrid(bar) || isFlex(bar) && !isRowFlex(bar) || !(edged(bar) || /^(header|nav|footer)$/.test(bar.localName)) || R(bar).w < W * 0.6 || R(bar).h > 140 || /reverse/.test(S(bar).flexDirection)) continue;
    // Walk in from each end, adding up only space that a margin or padding explains.
    const walk = side => {
      const [far, near_] = side === 'l' ? ['Left', (a, b) => a.l - b.l] : ['Right', (a, b) => b.r - a.r];
      let at = bar, sum = 0, margin = null;
      for (let d = 0; d < 6; d++) {
        sum += px(S(at)[`border${far}Width`]) + px(S(at)[`padding${far}`]);
        const kids = [...at.children].filter(c => shown(c) && flow(c) && still(c) && R(c).w > 1).sort((a, b) => near_(R(a), R(b)));
        if (!kids.length || kids.length === 1 && at === bar) return at === bar ? null : { sum, margin };
        const slack = Math.abs((side === 'l' ? R(kids[0]).l : R(kids[0]).r) - (side === 'l' ? R(at).l : R(at).r)) - px(S(at)[`border${far}Width`]) - px(S(at)[`padding${far}`]), own = px(S(kids[0])[`margin${far}`]);
        if (Math.abs(slack) >= 1 && Math.abs(slack - own) >= 1) return null;
        if (slack >= 3) margin = { el: kids[0], by: slack };
        sum += Math.max(0, slack); at = kids[0];
        if (at.matches(CONTROL) || edged(at) || isBlock.has(at) && ![...at.children].some(c => c.matches(CONTROL)) || /^(svg|img)$/.test(at.localName)) return { sum, margin, at };
      }
      return null;
    };
    const L = walk('l'), Rt = walk('r');
    if (!L?.at || !Rt?.at || L.at === Rt.at) continue;
    const by = Rt.sum - L.sum, wide = by > 0 ? Rt : L;
    // Padding inside an unboxed link or icon can make up the difference on purpose, so measure to the ink as well.
    const ink = [L.at, Rt.at].map((el, i) => { if (edged(el)) return 0; const pic = el.querySelector('svg,img'), lines = pic ? [R(pic)] : layout(el).lines; return !lines.length ? 0 : i ? R(el).r - Math.max(...lines.map(l => l.r)) : Math.min(...lines.map(l => l.l)) - R(el).l; });
    const seenBy = by + ink[1] - ink[0];
    if (Math.abs(by) < 4 || Math.abs(seenBy) < 4 || Math.abs(by) > (wide.margin ? 40 : HIGH) || Math.sign(by) !== Math.sign(seenBy)) continue;
    const side = by > 0 ? 'right' : 'left', sure = wide.margin && Math.abs(wide.margin.by - Math.abs(by)) < 1;
    add(sure ? 'problem' : 'note', 'padding', bar, `has ${n(L.sum)} px of space at its left end and ${n(Rt.sum)} at its right${sure ? `, because of the ${n(wide.margin.by)} px ${side} margin on ${name(wide.margin.el)}` : '; leave it if that is meant'}`);
  }

  // ---- Icons beside a line of text ----
  const icons = visible.filter(el => (/^(svg|img)$/.test(el.localName) || /^(checkbox|radio)$/.test(el.type) || el.localName === 'i' && !el.textContent.trim()) && R(el).h >= 8 && R(el).h <= 32 && Math.abs(R(el).w - R(el).h) < R(el).h && still(el) && flow(el));
  for (const icon of icons) {
    const row = up(icon), holder = inlineBox(row) || !isBlock.has(row) && row.children.length === 1 ? up(row) : row;
    if (!holder) continue;
    const box = R(icon);
    const beside = blocks.filter(b => holder.contains(b)).flatMap(b => layout(b).lines.map((l, i) => ({ l, i, b })))
      .filter(({ l }) => l.top < box.b && l.bottom > box.t && (l.l >= box.r - 1 && l.l - box.r < 24 || l.r <= box.l + 1 && box.l - l.r < 24))[0];
    if (!beside) continue;
    const { l, b } = beside, all_ = layout(b).lines, f = font(l.owner);
    const middle = [l.b - f.cap / 2, l.b - f.x / 2, (l.top + l.bottom) / 2, (all_[0].top + all_.at(-1).bottom) / 2, R(b).cy, R(holder).cy];
    if (beside.i > 0) continue;
    const by = middle.map(m => box.cy - m).sort((p, q) => Math.abs(p) - Math.abs(q))[0];
    const group = [...holder.children].filter(c => shown(c) && !c.contains(icon) && !b.contains(c) && !c.contains(b));
    if (Math.abs(by) > 1.75 && Math.abs(by) < 9 && !group.length) {
      add(Math.abs(by) >= 2.5 ? 'problem' : 'note', 'align', icon, `${icon.type ?? 'icon'} sits ${n(Math.abs(by))} px ${by > 0 ? 'below' : 'above'} the middle of "${l.words.join(' ').slice(0, 24)}" beside it`, { l: Math.min(box.l, l.l), r: Math.max(box.r, l.r), t: Math.min(box.t, l.top), b: Math.max(box.b, l.bottom) }, { guide: { axis: 'y', at: l.b - f.cap / 2 } });
    }
  }

  // An icon laid over a field or button should share its middle.
  for (const icon of visible) {
    if (!/^(svg|img)$/.test(icon.localName) || R(icon).h > 32 || R(icon).h < 8 || ![icon, up(icon)].some(p => S(p).position === 'absolute')) continue;
    const i = R(icon), field = [...(icon.closest('label,div,form,span')?.parentElement ?? document.body).querySelectorAll('input,select')].find(f => shown(f) && !/checkbox|radio|range/.test(f.type) && R(f).l <= i.l && R(f).r >= i.r && R(f).t < i.cy && R(f).b > i.cy);
    const by = field ? i.cy - R(field).cy : 0;
    if (Math.abs(by) > 1.5) add(Math.abs(by) >= 2 ? 'problem' : 'note', 'align', icon, `icon sits ${n(Math.abs(by))} px ${by > 0 ? 'below' : 'above'} the middle of ${name(field)}`, R(field), { guide: { axis: 'y', at: R(field).cy } });
  }

  // ---- Space inside boxes ----
  for (const el of visible) {
    if (!edged(el) || cut.has(el) || /^(img|svg|input|select|textarea|video|canvas|html|td|th|tr)$/.test(el.localName)) continue;
    const s = S(el), box = inner(el), w = box.r - box.l, h = box.b - box.t;
    const pad = { l: px(s.paddingLeft), r: px(s.paddingRight), t: px(s.paddingTop), b: px(s.paddingBottom) };
    const text = [el, ...el.querySelectorAll('*')].filter(e => isBlock.has(e) && [e, ...chain(e, el)].every(p => p === el || flow(p)));
    const lines = text.flatMap(e => layout(e).lines);
    const media = [...el.querySelectorAll('svg,img')].filter(e => shown(e) && !e.parentElement.closest('svg') && [e, ...chain(e, el)].every(flow)).map(R);
    const small = h <= 72 && lines.length <= 1 && (lines.length || media.length);
    if (small && still(el)) {
      const parts = [...lines, ...media], L = Math.min(...parts.map(p => p.l)) - box.l, Rt = box.r - Math.max(...parts.map(p => p.r));
      const centred = lines.length ? (isFlex(el) || isGrid(el) ? /center/.test(s.justifyContent + s.justifyItems) : s.textAlign === 'center') : L >= 0 && Rt >= 0 && Math.abs(L - Rt) < 12;
      const nested = [...el.querySelectorAll('*')].some(c => shown(c) && edged(c));
      const off = L - Rt, need = lines.length ? 3 : 1.5;
      if (centred && !nested && L > -1 && Rt > -1 && Math.abs(off) >= need && Math.abs(off) < w / 2) {
        const spacing = lines.length ? px(S(lines[0].owner).letterSpacing) : 0;
        const why = Math.abs(pad.l - pad.r) >= 1 ? `padding is ${n(pad.l)} left, ${n(pad.r)} right` : spacing >= Math.abs(off) - 0.7 && off < 0 ? `letter-spacing adds ${n(spacing)} px after the last letter` : 'something invisible takes up space';
        add(Math.abs(off) >= (lines.length ? 4 : 2) ? 'problem' : 'note', 'padding', el, `${quoted(el)}content is off centre: ${n(L)} px on the left, ${n(Rt)} on the right (${why})`);
      } else if (lines.length && h >= 16 && !nested) {
        const T = lines[0].t - box.t, B = box.b - lines[0].b;
        if (Math.abs(T - B) >= 3 && Math.abs(T - B) > h * 0.08 && T > 0 && B > 0 && (el.matches(CONTROL) || !(up(el) && (isGrid(up(el)) || isRowFlex(up(el))) && /stretch|normal/.test(S(up(el)).alignItems))) && /[A-Z0-9]/.test(lines[0].words.join('') + (lines[0].transform === 'uppercase' ? 'A' : ''))) add(Math.abs(T - B) >= 4 ? 'problem' : 'note', 'padding', el, `${quoted(el)}text sits ${n(Math.abs(T - B) / 2)} px too ${T > B ? 'low' : 'high'}: ${n(T)} px above the capitals, ${n(B)} below the baseline`);
      } else if (!lines.length && media.length === 1 && !nested) {
        const T = media[0].t - box.t, B = box.b - media[0].b;
        if (Math.abs(T - B) >= 1.5 && T >= 0 && B >= 0) add(Math.abs(T - B) >= 2 ? 'problem' : 'note', 'padding', el, `icon is off centre: ${n(T)} px above, ${n(B)} below`);
      }
      // A round thing at the end of a pill looks right when the space around it is even.
      const round = [...el.children].filter(c => shown(c) && flow(c) && opaque(c) && px(S(c).borderTopLeftRadius) >= R(c).h / 2 - 0.5 && Math.abs(R(c).w - R(c).h) < 1 && R(c).h > h * 0.5);
      if (lines.length && round.length && px(s.borderTopLeftRadius) >= h / 2 - 1) for (const c of round) {
        const side = R(c).cx < (box.l + box.r) / 2 ? R(c).l - box.l : box.r - R(c).r, above = R(c).t - box.t;
        if (Math.abs(side - above) >= 2 && side < h) add('note', 'padding', c, `round end sits ${n(side)} px from the side and ${n(above)} px from the top of its pill; equal looks intended`);
      }
      continue;
    }
    if (lines.length < 2 && !media.length) continue;
    // Edge margins inside padding: the usual reason a card has more room at the bottom than the top.
    const kids = kidsOf(el), first = kids[0], last = kids.at(-1);
    if (kids.length && Math.abs(pad.t - pad.b) < 0.6 && pad.t >= 8) {
      const deepest = (kid, edge) => { let at = kid, sum = 0; for (let d = 0; at && d < 4; d++) { sum = Math.max(sum, px(S(at)[edge])); const k = kidsOf(at); if (edged(at) || px(S(at).paddingTop) || px(S(at).paddingBottom) || isFlex(at) || isGrid(at)) break; at = edge === 'marginTop' ? k[0] : k.at(-1); } return sum; };
      const above = R(first).t - box.t - pad.t, below = box.b - pad.b - Math.max(...kids.map(k => R(k).b));
      const mt = deepest(first, 'marginTop'), mb = deepest(last, 'marginBottom');
      if (below >= 6 && Math.abs(below - mb) < 1 && Math.abs(above - below) >= 6) add('problem', 'padding', el, `has ${n(pad.t + above)} px of space at the top and ${n(pad.b + below)} at the bottom, because the ${n(mb)} px bottom margin of ${name(last)} adds to the padding`);
      else if (above >= 6 && Math.abs(above - mt) < 1 && Math.abs(above - below) >= 6) add('problem', 'padding', el, `has ${n(pad.t + above)} px of space at the top and ${n(pad.b + Math.max(0, below))} at the bottom, because the ${n(mt)} px top margin of ${name(first)} adds to the padding`);
    }
    for (const [a, b, x, y] of [['left', 'right', pad.l, pad.r], ['top', 'bottom', pad.t, pad.b]]) {
      const by = Math.abs(x - y);
      if (by >= 1 && by <= 3 && Math.min(x, y) >= 6 && h > 72) add('note', 'padding', el, `padding is ${n(x)} px ${a} and ${n(y)} px ${b}, close enough to look like a slip`);
    }
  }

  // ---- Wrapping ----
  const label = el => el.matches('button,[role=button],[role=tab],label,nav a,summary') || el.matches('a[href]') && edged(el) || edged(el) && R(el).h < 72 && px(S(el).borderTopLeftRadius) > 3 && !el.children.length;
  for (const el of blocks) {
    const { lines, broken, text } = layout(el), s = S(el), box = R(el), size = px(s.fontSize);
    if (broken.length) add('problem', 'wrap', el, `breaks "${broken[0].slice(0, 24)}" in the middle of the word`);
    if (lines.length < 2 || chain(el).some(p => p.localName === 'pre') || /pre/.test(s.whiteSpace) || el.querySelector('br')) continue;
    const words = text.split(/\s+/), last = lines.at(-1), widest = Math.max(...lines.map(l => l.r - l.l));
    const holder = [el, ...chain(el)].slice(0, 3).find(label);
    if (holder && words.length <= 5 && text.length <= 34 && layout(holder === el ? el : holder).lines.length !== 1 && [...holder.querySelectorAll('*')].filter(c => isBlock.has(c)).length <= 1) {
      const room = holder.matches('button,[role=button],a[href]') && edged(holder);
      add(room ? 'problem' : 'note', 'wrap', holder, `"${text}" wraps onto ${lines.length} lines (${n(R(holder).w, 0)} px wide)`);
    } else if ((/^h[1-4]$/.test(el.localName) || size >= 22) && words.length > 3 && last.words.length === 1 && last.r - last.l < widest * 0.35) {
      add('note', 'wrap', el, `heading ends with "${last.words[0]}" alone on line ${lines.length}; text-wrap: balance may help (not tried)`);
    }
    const letters_ = text.length / lines.length;
    if (lines.length >= 4 && letters_ < 12 && box.w < W * 0.45 && size < 30 && words.length >= 6 || lines.length >= 3 && letters_ < 8 && words.length >= 3 && size < 30) add(lines.length >= 4 && words.length >= 6 ? 'problem' : 'note', 'wrap', el, `${quoted(el)}is squeezed into ${n(box.w, 0)} px: ${lines.length} lines of about ${Math.round(letters_)} characters`);
    // Bullets typed or inlined as text let the second line slide under the bullet.
    const before = getComputedStyle(el, '::before'), mark = lines[0].words[0], twin = mark.length === 1 && [...(el.parentElement?.children ?? [])].some(c => c !== el && isBlock.has(c) && layout(c).lines[0].words[0] === mark);
    const typed = /^[•·‣▪◦●○■✓✔]$/.test(mark) || /^[–→›»*-]$/.test(mark) && twin;
    const inlineMark = before.content !== 'none' && before.content !== 'normal' && before.position === 'static' && before.float === 'none' && /inline/.test(before.display) && !isFlex(el) && !isGrid(el) && el.localName === 'li' && !/^["'][“"']/.test(before.content);
    const inside = s.display === 'list-item' && s.listStyleType !== 'none' && s.listStylePosition === 'inside';
    if ((typed || inlineMark || inside) && !/center|right/.test(s.textAlign)) {
      const start = R(el).l + px(s.paddingLeft) + px(s.borderLeftWidth), second = lines[1].l;
      if (second - start < 2 && px(s.textIndent) >= 0) add('problem', 'list', el, `${quoted(el)}wraps under its bullet: line 2 starts ${n(Math.max(0, second - start))} px from the bullet instead of under the text`, box, { guide: { axis: 'x', at: second } });
    }
  }
  for (const el of visible) {
    // Bare text beside inline tags in a flex container turns one sentence into separate columns.
    if (isFlex(el) && !/column/.test(S(el).flexDirection)) {
      const pieces = [...el.childNodes].filter(c => bare(c) || c.nodeType === 1 && shown(c) && /^(strong|b|em|i|a|code|span|mark|abbr)$/.test(c.localName) && c.textContent.trim());
      const loose = pieces.filter(bare);
      if (loose.length && pieces.length >= 2) {
        const tall = pieces.map(p => { const g = document.createRange(); g.selectNodeContents(p); return new Set([...g.getClientRects()].filter(q => q.width > 1).map(q => Math.round(q.top))).size; });
        const words = el.textContent.trim().split(/\s+/).length;
        if (words >= 5 && (Math.max(...tall) > 1)) add('problem', 'wrap', el, `${quoted(el)}reads as one sentence but display: flex splits it into ${pieces.length} columns; wrap the text in one element`);
      }
    }
    if (/^(ul|ol)$/.test(el.localName)) {
      const item = [...el.children].find(c => c.localName === 'li' && shown(c));
      if (!item || !letters.test(item.textContent) || S(item).display !== 'list-item' || S(item).listStyleType === 'none' || S(item).listStylePosition === 'inside') continue;
      const inset = R(item).l - (R(el).l + px(S(el).borderLeftWidth)), need = px(S(item).fontSize) * (el.localName === 'ol' ? 1.2 : 0.9);
      if (inset >= need) continue;
      const beside = [...(el.parentElement?.children ?? [])].find(c => c !== el && isBlock.has(c) && near(R(c).l, R(el).l));
      const clip = clippers(item).find(p => /hidden|clip|auto|scroll/.test(S(p).overflowX)), wall = clip ? inner(clip).l : 0;
      if (R(item).l - need < wall) add('problem', 'list', el, `bullets are cut off: only ${n(R(item).l - wall)} px of room to the left of the text`, { l: Math.max(0, R(el).l - 24), r: R(el).r, t: R(el).t, b: R(el).b });
      else if (beside) add('note', 'list', el, `bullets hang outside the text column: the list has ${n(inset)} px of indent, so they sit left of ${name(beside)}`, { l: R(el).l - 24, r: R(el).r, t: R(el).t, b: R(el).b });
    }
  }

  // ---- Text on top of other text ----
  const inks = blocks.filter(el => ![el, ...chain(el)].some(p => /fixed|sticky/.test(S(p).position) || !still(p) || looping.has(p) || p.getAttribute('aria-hidden') === 'true'))
    .flatMap(el => {
      // Lines hidden by a clamp or a clipping box are not printed over anything.
      const w = P.window_(el), own = inner(el), s = S(el);
      if (s.overflowY !== 'visible') { w.t = Math.max(w.t, own.t); w.b = Math.min(w.b, own.b); }
      if (s.overflowX !== 'visible') { w.l = Math.max(w.l, own.l); w.r = Math.min(w.r, own.r); }
      return layout(el).lines.flatMap(l => l.boxes).map(b => ({ el, l: Math.max(b.l, w.l), r: Math.min(b.r, w.r), t: Math.max(b.t, w.t), b: Math.min(b.b, w.b) })).filter(b => b.r > b.l && b.b > b.t).map(b => ({ ...b, h: b.b - b.t }));
    }).sort((a, b) => a.t - b.t);
  // Text in the normal flow should not land on a field; labels and icons placed there on purpose are absolute.
  const fields = visible.filter(el => /^(input|select|textarea|button)$/.test(el.localName) && !/checkbox|radio|range/.test(el.type) && edged(el) && flow(el));
  for (const el of blocks) {
    if (![el, ...chain(el)].every(p => p === document.documentElement || flow(p) && still(p))) continue;
    for (const f of fields) {
      if (f.contains(el) || el.contains(f)) continue;
      const box = R(f), line = layout(el).lines.find(l => Math.min(l.r, box.r) - Math.max(l.l, box.l) > 4 && Math.min(l.b, box.b) - Math.max(l.t, box.t) > 2);
      if (line && ![f, ...chain(f)].some(p => !flow(p) || /auto|scroll|hidden/.test(S(p).overflowY))) { add('problem', 'overlap', el, `${quoted(el)}lands on ${name(f)} (${n(Math.min(line.b, box.b) - Math.max(line.t, box.t), 0)} px of overlap)`, { l: Math.min(box.l, line.l), r: Math.max(box.r, line.r), t: Math.min(box.t, line.t), b: Math.max(box.b, line.b) }); break; }
    }
  }
  const backTo = scrollY, clash = new Set();
  for (let i = 0; i < inks.length; i++) for (let j = i + 1; j < inks.length && inks[j].t < inks[i].b; j++) {
    const a = inks[i], b = inks[j];
    if (a.el === b.el || a.el.contains(b.el) && inlineBox(b.el) || clash.has(a.el) || clash.has(b.el)) continue;
    const w = Math.min(a.r, b.r) - Math.max(a.l, b.l), h = Math.min(a.b, b.b) - Math.max(a.t, b.t);
    if (w < 4 || h < Math.max(1.5, 0.12 * Math.min(a.h, b.h))) continue;
    // Skip it when something opaque lies between the two, as with an open menu over the page.
    const x = Math.max(a.l, b.l) + w / 2, y = Math.max(a.t, b.t) + h / 2;
    scrollTo({ top: Math.max(0, y - innerHeight / 2), behavior: 'instant' });
    const stack = document.elementsFromPoint(x - scrollX, y - scrollY);
    const at = [a.el, b.el].map(el => stack.findIndex(s => s === el || el.contains(s)));
    if (at.every(k => k < 0)) continue;
    if (at.some(k => k < 0)) {
      // Text hanging out of its own box cannot be hit there, so fall back on the two being plain neighbours.
      if ([a.el, b.el].some(el => !flow(el) || painted(S(el))) || a.el.parentElement !== b.el.parentElement) continue;
      at.fill(0);
    }
    const [top, low] = at[0] < at[1] ? [at[0], at[1]] : [at[1], at[0]];
    if (stack.slice(top, low).some(s => P.rgba(S(s).backgroundColor)[3] > 0.6 || /^(img|video)$/.test(s.localName))) continue;
    clash.add(a.el).add(b.el);
    add('problem', 'overlap', b.el, `${quoted(b.el)}prints over ${quoted(a.el)}(${Math.round(w)}x${Math.round(h)} px of overlap)`, { l: Math.min(a.l, b.l), r: Math.max(a.r, b.r), t: Math.min(a.t, b.t), b: Math.max(a.b, b.b) });
  }

  // ---- Touch targets ----
  if (phone) {
    const targets = visible.filter(el => el.matches(CONTROL) && !el.disabled && S(el).pointerEvents !== 'none' && !el.closest('[inert]') && !(el.localName === 'input' && el.type === 'range'));
    const boxOf = el => { const own = R(el), tag = el.closest('label') ?? (el.id && el.labels?.[0]); return tag && shown(tag) && /checkbox|radio|file/.test(el.type) ? { l: Math.min(own.l, R(tag).l), r: Math.max(own.r, R(tag).r), t: Math.min(own.t, R(tag).t), b: Math.max(own.b, R(tag).b) } : own; };
    const short = [];
    for (const el of targets) {
      const box = boxOf(el), w = box.r - box.l, h = box.b - box.t;
      if (w >= 44 && h >= 44) continue;
      let row = up(el);
      while (row && inlineBox(row)) row = up(row);
      const prose = inlineBox(el) && layout(row).text.replace(/\s/g, '').length > el.textContent.replace(/\s/g, '').length * 1.5 && !el.closest('nav');
      if (prose) continue;
      // Padding can come from a pseudo-element, so probe what a finger would actually hit.
      const cx = (box.l + box.r) / 2, cy = (box.t + box.b) / 2;
      if (!moving(el)) scrollTo({ top: Math.max(0, cy - innerHeight / 2), behavior: 'instant' });
      const hits = (dx, dy) => { const hit = document.elementFromPoint(cx + dx - scrollX, cy + dy - scrollY); return hit && (hit === el || el.contains(hit) || hit.closest('label')?.control === el); };
      const reach = (dx, dy) => { let k = 0; while (k < 22 && hits(dx * (k + 1), dy * (k + 1))) k++; return k; };
      if (!hits(0, 0)) continue;
      const rw = Math.max(w, reach(-1, 0) + reach(1, 0) + 1), rh = Math.max(h, reach(0, -1) + reach(0, 1) + 1);
      if (rw >= 43 && rh >= 43) continue;
      short.push({ el, w: rw, h: rh, cx, cy });
    }
    for (const a of short) {
      if (Math.min(a.w, a.h) >= 23.5) continue;
      // WCAG 2.5.8 allows a small target if a 24 px circle on it touches no other target.
      const crowd = targets.find(b => { if (b === a.el || b.contains(a.el) || a.el.contains(b)) return false; const r = boxOf(b), dx = Math.max(r.l - a.cx, 0, a.cx - r.r), dy = Math.max(r.t - a.cy, 0, a.cy - r.b); return Math.hypot(dx, dy) < 12 || Math.min(r.r - r.l, r.b - r.t) < 24 && Math.hypot((r.l + r.r) / 2 - a.cx, (r.t + r.b) / 2 - a.cy) < 24; });
      if (!crowd) continue;
      a.told = true;
      add('problem', 'target', a.el, `${quoted(a.el)}is a ${n(a.w, 0)}x${n(a.h, 0)} px touch target, and ${name(crowd)} is close enough to hit by mistake`);
    }
    const rest = short.filter(a => !a.told);
    if (rest.length) {
      const a = rest.sort((p, q) => Math.min(p.w, p.h) - Math.min(q.w, q.h))[0];
      add('note', 'target', a.el, rest.length > 1 ? `${rest.length} touch targets under the comfortable 44 px; the smallest is ${n(a.w, 0)}x${n(a.h, 0)}` : `touch target is ${n(a.w, 0)}x${n(a.h, 0)}, under the comfortable 44 px`, R(a.el), { sig: 'targets-44' });
    }
  }
  scrollTo({ top: backTo, behavior: 'instant' });

  // ---- Pictures: enough pixels, not far too many, not stretched ----
  const pixels = src => new Promise(ok => { const i = new Image(), t = setTimeout(() => ok(null), 4000); i.onload = () => { clearTimeout(t); ok([i.naturalWidth, i.naturalHeight]); }; i.onerror = () => { clearTimeout(t); ok(null); }; i.src = src; });
  const vector = src => /\.svg([?#]|$)|^data:image\/svg/i.test(src);
  const judge = (el, [nw, nh], box, fit, what) => {
    const sx = box.w / nw, sy = box.h / nh, scale = fit === 'contain' || fit === 'scale-down' ? Math.min(sx, sy) : fit === 'cover' ? Math.max(sx, sy) : Math.max(sx, sy);
    const have = 1 / (scale * 2), size = `${nw}x${nh} ${what} shown at ${n(box.w, 0)}x${n(box.h, 0)}`;
    if (S(el).imageRendering !== 'pixelated' && nw > 2 && nh > 2) {
      if (have < 0.75) add('problem', 'image', el, `blurry: ${size}, ${n(1 / scale)}x density where a sharp screen needs 2x`);
      else if (have < 0.95) add('note', 'image', el, `slightly soft: ${size}, ${n(1 / scale)}x density`);
      else if (have > 3 && nw * nh > 4e5) add('note', 'image', el, `wasteful: ${size}, ${n(have)}x more pixels each way than a 2x screen can use`);
    }
    if (fit === 'fill' && Math.abs(sx / sy - 1) > 0.04) add('problem', 'image', el, `stretched: ${size}, ${n(Math.abs(sx / sy - 1) * 100, 0)}% out of proportion`);
  };
  for (const el of visible) {
    const s = S(el), box = { w: R(el).w - px(s.paddingLeft) - px(s.paddingRight) - px(s.borderLeftWidth) - px(s.borderRightWidth), h: R(el).h - px(s.paddingTop) - px(s.paddingBottom) - px(s.borderTopWidth) - px(s.borderBottomWidth) };
    if (box.w < 12 || box.h < 12 || !still(el)) continue;
    if (el.localName === 'img') {
      const src = el.currentSrc || el.src;
      if (!src) continue;
      if (el.complete && !el.naturalWidth && !vector(src)) { add('problem', 'image', el, `did not load: ${src.slice(0, 80)}`); continue; }
      if (vector(src)) continue;
      const size = await pixels(src);
      if (size?.[0]) judge(el, size, box, s.objectFit, 'image');
    } else if (el.localName === 'canvas') {
      if (el.width > 1 && el.height > 1 && box.w > 24) judge(el, [el.width, el.height], box, 'cover', 'canvas');
    } else if (el.localName === 'video' && el.videoWidth) judge(el, [el.videoWidth, el.videoHeight], box, s.objectFit === 'fill' ? 'contain' : s.objectFit, 'video');
    else {
      const url = s.backgroundImage.match(/^url\("?(.+?)"?\)$/)?.[1];
      if (!url || vector(url) || !/cover|contain/.test(s.backgroundSize)) continue;
      const size = await pixels(url);
      if (size?.[0]) judge(el, size, box, s.backgroundSize, 'background');
    }
  }
  return out;
}

/** Everything with ink on it, for the contrast pass, plus the values the page actually uses. */
export function inventory() {
  const { S, R, px, chain, shown, rgba, bare, letters, name, signature, snippet, all, CONTROL, window_ } = window.__plumb;
  // Pale boxes with text in them, to compare between themes.
  const grounds = [], solid = el => rgba(S(el).backgroundColor), canvas = /dark/.test(S(document.documentElement).colorScheme) && matchMedia('(prefers-color-scheme: dark)').matches ? [18, 18, 18, 1] : [255, 255, 255, 1];
  for (const el of all) {
    if (!shown(el) || el === document.body || solid(el)[3] < 0.95 || S(el).backgroundImage !== 'none' || R(el).w < 120 || R(el).h < 32 || el.closest(`${CONTROL},svg,[contenteditable]`) || !letters.test(el.innerText ?? '')) continue;
    const s = S(el), colour = solid(el), under = chain(el).find(p => solid(p)[3] > 0.95 || S(p).backgroundImage !== 'none');
    if (Math.max(...colour.slice(0, 3)) - Math.min(...colour.slice(0, 3)) > 24 || under && S(under).backgroundImage !== 'none') continue;
    const r = R(el);
    grounds.push({ sel: name(el), sig: signature(el), box: [r.l, r.t, r.w, r.h], colour: colour.slice(0, 3), behind: (under ? solid(under) : canvas).slice(0, 3), framed: s.boxShadow !== 'none' || px(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none' });
  }
  const texts = [], tally = { type: {}, colour: {}, radius: {}, gap: {} };
  const count = (kind, value, el) => { const t = tally[kind][value] ??= { n: 0, sel: name(el), box: null }; t.n++; if (!t.box) { const r = R(el); t.box = [r.l, r.t, r.w, r.h]; } };
  const hex = c => `#${c.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  const push = (el, rects, colour, more = {}) => {
    const s = S(el), up_ = [el, ...chain(el)];
    const w = window_(el);
    rects = rects.map(([x, y, rw, rh]) => { const l = Math.max(x, w.l), t = Math.max(y, w.t); return [l, t, Math.min(x + rw, w.r) - l, Math.min(y + rh, w.b) - t]; }).filter(r => r[2] > 2 && r[3] > 4);
    if (!rects.length || el.closest('[aria-disabled=true],:disabled,[inert]') || !more.icon && el.closest('[aria-hidden=true]') || el.closest('label')?.control?.disabled) return;
    const clipText = up_.slice(0, 3).some(p => /text/.test(S(p).backgroundClip));
    texts.push({
      sel: name(el), sig: signature(el), words: snippet(el), rects, colour: rgba(colour), size: px(s.fontSize), weight: Number(s.fontWeight) || 400,
      // Opacity, blending and filters change the colour after CSS decides it, so those are read from the pixels.
      fromPixels: clipText || up_.some(p => Number(S(p).opacity) < 1 || S(p).filter !== 'none' || S(p).mixBlendMode !== 'normal') || s.webkitTextStrokeWidth !== '0px', ...more,
    });
  };
  for (const el of all) {
    if (!shown(el)) continue;
    const s = S(el), box = R(el);
    if (el.localName === 'svg') {
      for (const t of el.querySelectorAll('text')) if (letters.test(t.textContent) && t.checkVisibility()) { const r = t.getBoundingClientRect(); push(t, [[r.x + scrollX, r.y + scrollY, r.width, r.height]], getComputedStyle(t).fill, { fromPixels: true }); }
      const control = el.closest(CONTROL);
      if (control && !letters.test(control.innerText ?? '') && box.w >= 8 && box.h >= 8) push(el, [[box.l, box.t, box.w, box.h]], s.color, { icon: true, fromPixels: true });
      continue;
    }
    if (/^(input|textarea)$/.test(el.localName) && !/^(checkbox|radio|range|color|file|hidden|image|password)$/.test(el.type)) {
      const text = el.value || el.placeholder;
      if (text && box.h > 8) push(el, [[box.l + px(s.paddingLeft), box.t + px(s.paddingTop), box.w - px(s.paddingLeft) - px(s.paddingRight), box.h - px(s.paddingTop) - px(s.paddingBottom)]], el.value ? s.color : getComputedStyle(el, '::placeholder').color, { words: text.slice(0, 24), placeholder: !el.value });
    }
    const own = [...el.childNodes].filter(c => bare(c) && letters.test(c.data));
    if (own.length) {
      const rects = [];
      for (const node of own) { const g = document.createRange(); g.selectNodeContents(node); for (const r of g.getClientRects()) if (r.width > 2 && r.height > 4) rects.push([r.x + scrollX, r.y + scrollY, r.width, r.height]); }
      push(el, rects.slice(0, 40), s.webkitTextFillColor || s.color);
      if (!el.closest('code,pre,kbd,sup,sub,small')) count('type', px(s.fontSize), el);
      const c = rgba(s.color);
      if (c[3] === 1) count('colour', hex(c), el);
    }
    const radius = px(s.borderTopLeftRadius);
    if (radius && /px$/.test(s.borderTopLeftRadius.split(' ')[0]) && radius < Math.min(box.w, box.h) / 2 - 0.5) count('radius', radius, el);
    if (/flex|grid/.test(s.display) && el.children.length > 1) for (const g of new Set([px(s.rowGap), px(s.columnGap)])) if (g) count('gap', g, el);
  }
  return { texts, tally, grounds };
}
