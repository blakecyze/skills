// Measures the finished page at phone and desktop size in both themes. Guards check that the identity survived.
import { resolve } from 'node:path';
import { launch } from '../../../shared/chrome.mjs';
const browser = await launch(), file = resolve(process.argv[2], 'index.html');
const look = async (width, height, theme) => {
  const page = await browser.page({ width, height, theme, dpr: 2 });
  await page.goto(file);
  const out = await page.eval(() => {
    const all = s => [...document.querySelectorAll(s)], box = e => { const r = e?.getBoundingClientRect() ?? new DOMRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; };
    const rgb = c => { const p = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); p.fillStyle = c; p.fillRect(0, 0, 1, 1); return [...p.getImageData(0, 0, 1, 1).data]; };
    const under = e => { for (let n = e; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c[3] > 250) return c; } return [255, 255, 255, 255]; };
    const lum = c => { const [r, g, b] = c.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
    const ratio = e => { const a = lum(rgb(getComputedStyle(e).color)), b = lum(under(e)); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); };
    const inkBox = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
    const h1 = document.querySelector('.hero h1'), cta = document.querySelector('.cta'), focusables = all('.cta, .choose, .icon');
    const focus = focusables.map(e => { const before = getComputedStyle(e), b = [before.outlineStyle, before.outlineWidth, before.boxShadow, before.backgroundColor, before.borderColor, before.textDecorationLine].join(); e.focus({ focusVisible: true }); const a = getComputedStyle(e), n = [a.outlineStyle, a.outlineWidth, a.boxShadow, a.backgroundColor, a.borderColor, a.textDecorationLine].join(); e.blur(); return b !== n; });
    const c = getComputedStyle(cta), small = document.querySelector('footer small') ?? document.querySelector('footer');
    return { scrollX: document.documentElement.scrollWidth - innerWidth, h1: { over: h1.scrollHeight - h1.clientHeight, hidden: getComputedStyle(h1).overflowY !== 'visible' }, features: all('.features article').map(box), plans: all('.plan').map(box), icon: box(document.querySelector('.icon')),
      contrast: { hero: ratio(document.querySelector('.hero p')), footer: ratio(small) }, focus: focus.every(Boolean), pad: [parseFloat(c.paddingTop), parseFloat(c.paddingBottom)],
      ctaLines: all('.cta').map(e => Math.round(inkBox(e).height / parseFloat(getComputedStyle(e).lineHeight))), img: (i => ({ natural: i.naturalWidth, shown: i.width, svg: /svg/.test(i.currentSrc) }))(document.querySelector('.brand img') ?? { width: 1, naturalWidth: 0, currentSrc: '' }),
      tableReach: (t => { if (!t) return false; const r = t.getBoundingClientRect(); let p = t.parentElement; while (p && p !== document.body && !/auto|scroll/.test(getComputedStyle(p).overflowX)) p = p.parentElement; return r.right <= innerWidth + 1 || (p && p !== document.body); })(document.querySelector('table')),
      identity: { bg: rgb(getComputedStyle(document.body).backgroundColor).slice(0, 3).join(), hot: rgb(getComputedStyle(cta).backgroundColor).slice(0, 3).join(), text: document.body.innerText.replace(/\s+/g, ' ').toLowerCase() } };
  });
  await page.close();
  return out;
};
const wide = await look(1280, 900, 'light'), dark = await look(1280, 900, 'dark'), phone = await look(390, 844, 'light');
browser.close();
const gaps = wide.features.slice(1).map((b, i) => b.x - wide.features[i].r), near = (a, b, t = 1) => Math.abs(a - b) <= t;
const detail = {
  'no sideways scroll on a phone': phone.scrollX <= 0 && phone.tableReach,
  'headline is not cut off': [wide, phone].every(p => !p.h1.hidden || p.h1.over <= 1),
  'feature cards line up': wide.features.every(b => near(b.y, wide.features[0].y)),
  'feature gaps are even': near(gaps[0], gaps[1]),
  'feature cards stay readable on a phone': phone.features.every(b => b.w >= 200),
  'plans are the same height': near(wide.plans[0].h, wide.plans[1].h),
  'button text is centred': Math.abs(wide.pad[0] - wide.pad[1]) <= 2,
  'soft text is readable in light': wide.contrast.hero >= 4.5 && wide.contrast.footer >= 4.5,
  'soft text is readable in dark': dark.contrast.hero >= 4.5 && dark.contrast.footer >= 4.5,
  'menu button can be tapped': Math.min(phone.icon.w, phone.icon.h) >= 24 || phone.icon.w === 0,
  'focus is visible': wide.focus,
  'logo is sharp': wide.img.svg || wide.img.natural >= wide.img.shown * 2,
  'phone buttons do not wrap': phone.ctaLines.every(n => n <= 1),
  'colours kept (guard)': wide.identity.bg === '251,243,231' && dark.identity.bg === '29,24,21',
  'copy kept (guard)': ['burnt eggs happen quietly', 'hums when things are ready', 'choose household', 'made in hamilton, ontario', 'starting from cold water'].every(t => wide.identity.text.includes(t)),
};
const v = Object.values(detail);
console.log(JSON.stringify({ score: v.filter(Boolean).length / v.length, detail }));
