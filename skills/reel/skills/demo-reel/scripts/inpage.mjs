// Runs inside the filmed page, after the clock shim and before any of the page's own code.

export function inPage(hide) {
  const frozen = window.__clock;
  frozen.freeze();
  if (window !== window.top) return;

  // Carets blink and smooth scrolling runs on real time, so both are taken over and driven by the frozen clock.
  const fixed = new CSSStyleSheet(), blink = new CSSStyleSheet();
  fixed.replaceSync(`*{caret-animation:manual!important;scroll-behavior:auto!important}${hide.length ? `${hide.join(',')}{display:none!important}` : ''}`);
  blink.replaceSync('*{caret-color:transparent!important}');
  blink.disabled = true;
  const wear = () => { if (!document.adoptedStyleSheets.includes(fixed)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, fixed, blink]; };
  wear();

  const ease = t => t * t * t * (10 + t * (6 * t - 15));
  const scrollers = el => {
    const out = [];
    for (let p = el; p; p = p.parentElement ?? p.getRootNode().host) if (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1) out.push(p);
    if (!out.includes(document.scrollingElement)) out.push(document.scrollingElement);
    return out.filter(Boolean);
  };
  const place = (el, x, y) => native.to.call(el, { left: x, top: y, behavior: 'instant' });
  const native = { to: Element.prototype.scrollTo, by: Element.prototype.scrollBy, into: Element.prototype.scrollIntoView };
  /** Finds where a scroll would end by doing it, reading the result, and undoing it within the same task. */
  const plan = (el, jump) => {
    const list = scrollers(el), from = list.map(s => [s.scrollLeft, s.scrollTop]);
    jump();
    const moves = list.map((s, i) => ({ s, from: from[i], to: [s.scrollLeft, s.scrollTop] })).filter(m => Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1]) >= 1);
    moves.forEach(m => place(m.s, ...m.from));
    return moves;
  };
  const put = (moves, p) => moves.forEach(m => place(m.s, m.from[0] + (m.to[0] - m.from[0]) * p, m.from[1] + (m.to[1] - m.from[1]) * p));

  const cssSmooth = el => { fixed.disabled = true; const is = getComputedStyle(el).scrollBehavior === 'smooth'; fixed.disabled = false; return is; };
  const glide = (el, jump) => {
    const moves = plan(el, jump), start = performance.now(), ms = 550;
    requestAnimationFrame(function go() { const t = Math.min(1, (performance.now() - start) / ms); put(moves, ease(t)); if (t < 1) requestAnimationFrame(go); });
  };
  const wrap = (owner, name, call, element) => {
    owner[name] = function (...a) {
      const el = element(this), o = typeof a[0] === 'object' && a[0] !== null ? a[0] : null;
      const instant = o ? [{ ...o, behavior: 'instant' }] : name === 'scrollIntoView' ? [{ block: a[0] === false ? 'end' : 'start', behavior: 'instant' }] : [{ left: a[0], top: a[1], behavior: 'instant' }];
      const smooth = o?.behavior === 'smooth' || (o?.behavior !== 'instant' && cssSmooth(name === 'scrollIntoView' ? scrollers(el)[0] : el));
      const jump = () => call.apply(el, instant);
      smooth ? glide(el, jump) : jump();
    };
  };
  const self = el => el, root = () => document.scrollingElement;
  for (const [name, call] of [['scrollTo', native.to], ['scroll', native.to], ['scrollBy', native.by]]) { wrap(Element.prototype, name, call, self); wrap(window, name, call, root); }
  wrap(Element.prototype, 'scrollIntoView', native.into, self);
  addEventListener('click', e => {
    const a = e.target.closest?.('a[href*="#"]');
    if (!a || e.defaultPrevented || a.pathname !== location.pathname || a.host !== location.host || !cssSmooth(document.documentElement)) return;
    const to = document.getElementById(decodeURIComponent(a.hash.slice(1)));
    if (!to) return;
    e.preventDefault();
    history.pushState(null, '', a.hash);
    to.scrollIntoView({ behavior: 'smooth' });
  });

  // Evidence that an input did something, kept apart from pixels because an ambient animation also changes pixels.
  let signals = 0, focus = 0;
  const note = () => { signals++; };
  const observer = new MutationObserver(list => { if (list.some(m => !document.head?.contains(m.target))) note(); });
  const watch = node => observer.observe(node, { subtree: true, childList: true, attributes: true, characterData: true });
  watch(document);
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) { const r = attach.call(this, init); watch(r); return r; };
  for (const type of ['input', 'change', 'toggle', 'scroll', 'hashchange', 'popstate']) addEventListener(type, note, true);
  addEventListener('focusin', () => { focus++; }, true);

  const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
  const deep = (node, s) => {
    const hits = [...node.querySelectorAll(s)];
    if (!hits.length) for (const el of node.querySelectorAll('*')) if (el.shadowRoot) hits.push(...deep(el.shadowRoot, s));
    return hits;
  };
  const label = el => (el.innerText || el.getAttribute('aria-label') || el.placeholder || el.value || '').trim().replace(/\s+/g, ' ');
  const find = s => {
    if (!s.startsWith('text=')) { const hits = deep(document, s); return hits.find(shown) ?? hits[0]; }
    const want = s.slice(5).trim().toLowerCase();
    const hits = deep(document.body, '*').filter(el => !/^(script|style)$/.test(el.localName) && label(el).toLowerCase().includes(want) && shown(el));
    const exact = hits.filter(el => label(el).toLowerCase() === want), pool = exact.length ? exact : hits;
    // The innermost match, preferring something that can be pressed over a heading with the same words.
    const inner = pool.filter(el => !pool.some(o => o !== el && el.contains(o)));
    return inner.find(el => el.closest('a,button,input,textarea,select,label,summary,[role=button],[role=tab],[role=menuitem],[role=option]')) ?? inner[0];
  };
  const at = (x, y) => { let el = document.elementFromPoint(x, y); while (el?.shadowRoot?.elementFromPoint(x, y) && el.shadowRoot.elementFromPoint(x, y) !== el) el = el.shadowRoot.elementFromPoint(x, y); return el; };
  const name = el => !el ? 'nothing' : el.id ? `#${el.id}` : `${el.localName}${[...el.classList].slice(0, 2).map(c => `.${c}`).join('')}${label(el) ? ` "${label(el).slice(0, 30)}"` : ''}`;
  const editable = el => !!el && (el.isContentEditable || el.localName === 'textarea' || (el.localName === 'input' && !/^(button|submit|checkbox|radio|range|color|file|reset|image)$/.test(el.type)));
  const fontIn = box => {
    // The largest text inside a box: if even that is too small to read, the rest is too.
    let best = null;
    const walk = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    for (let n, i = 0; (n = walk.nextNode()) && i < 20000; i++) {
      if (!n.data.trim() || !shown(n.parentElement)) continue;
      const range = document.createRange(); range.selectNodeContents(n);
      const r = range.getBoundingClientRect(), cx = r.x + r.width / 2, cy = r.y + r.height / 2;
      if (cx < box[0] || cy < box[1] || cx > box[0] + box[2] || cy > box[1] + box[3]) continue;
      const px = parseFloat(getComputedStyle(n.parentElement).fontSize) * (r.height && n.parentElement.offsetHeight ? n.parentElement.getBoundingClientRect().height / n.parentElement.offsetHeight || 1 : 1);
      if (!best || px > best.px) best = { px, text: n.data.trim().slice(0, 40) };
    }
    return best;
  };

  let moves = [];
  window.__reel = {
    async tick(ms, x, y, caret) {
      wear();
      blink.disabled = caret;
      for (const f of [window, ...Array.from(window.frames)]) try { await f.__clock?.step(ms); } catch { /* another origin keeps its own time */ }
      const el = at(x, y), style = el ? getComputedStyle(el).cursor : 'auto';
      return { cursor: style === 'auto' && editable(el) ? 'text' : style, signals, focus, scroll: [scrollX, scrollY] };
    },
    target(s) {
      const el = find(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      // In a wide row with a short label, a person presses the label, not the middle of the row.
      const range = document.createRange(); range.selectNodeContents(el);
      const ink = range.getBoundingClientRect(), wide = !editable(el) && ink.width > 0 && r.width > ink.width * 1.6;
      return { x: r.x, y: r.y, w: r.width, h: r.height, press: wide ? [ink.x, ink.width] : [r.x, r.width], shown: shown(el), editable: editable(el), draggable: !!el.closest('[draggable=true]'), name: name(el), font: fontIn([r.x, r.y, r.width, r.height]) };
    },
    /** What sits under a point, and whether that is the thing we meant to reach. */
    hit(s, x, y) {
      const el = find(s), top = at(x, y);
      return { ok: !!el && !!top && (el.contains(top) || top.contains(el) && top.closest('label,button,a') === top || top.control === el || (top.getRootNode().host && el.contains(top.getRootNode().host))), by: name(top) };
    },
    /** True while a hover transition on the target still runs. */
    busy(s) { const el = find(s); return document.getAnimations().some(a => a instanceof CSSTransition && a.effect?.target && (el?.contains(a.effect.target) || a.effect.target.contains(el)) && a.currentTime < a.effect.getComputedTiming().endTime); },
    planScroll(to, inside) {
      const box = inside ? find(inside) : root();
      if (typeof to === 'number' || to === 'top' || to === 'bottom') {
        const y = to === 'top' ? 0 : to === 'bottom' ? 1e9 : box.scrollTop + to;
        moves = plan(box, () => place(box, box.scrollLeft, y));
      } else {
        const el = find(to);
        if (!el) return null;
        moves = plan(el, () => native.into.call(el, { block: el.getBoundingClientRect().height < innerHeight * 0.8 ? 'center' : 'start', inline: 'nearest', behavior: 'instant' }));
      }
      return Math.max(0, ...moves.map(m => Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1])));
    },
    scroll: p => put(moves, p),
    fontIn,
    field() { let el = document.activeElement; while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement; return { name: name(el), editable: editable(el), value: el?.value ?? el?.innerText ?? '' }; },
    /** Things that can change in this box without a mutation: drawn surfaces, and a control that has just taken focus. */
    silent: ([x, y, w, h], focused) => [...deep(document, 'canvas,iframe,video,object,embed'), ...(focused && document.activeElement !== document.body ? [document.activeElement] : [])]
      .some(el => { const r = el.getBoundingClientRect(); return r.x < x + w && r.right > x && r.y < y + h && r.bottom > y; }),
    onScreen: () => [...new Set(deep(document, 'a,button,input,textarea,select,summary,[role=button],[role=tab]').filter(el => { const r = el.getBoundingClientRect(); return shown(el) && r.bottom > 0 && r.top < innerHeight; }).map(el => el.id ? `#${el.id}` : label(el) ? `text=${label(el).slice(0, 30)}` : null).filter(Boolean))].slice(0, 12),
  };
}
