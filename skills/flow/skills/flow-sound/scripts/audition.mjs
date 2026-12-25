// One self-contained page where a person listens, marks each sound, and copies the notes back to whoever is designing them.

const MARKS = ['keep', 'too loud', 'too quiet', 'too chimey', 'harsh', 'dull', 'too long', 'wrong feeling'];
const escape = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Runs in the page. */
function wire(kits) {
  const $ = (s, el = document) => el.querySelector(s), all = (s, el = document) => [...el.querySelectorAll(s)];
  const notes = () => {
    $('#notes').value = all('section').map(section => {
      const lines = all('li', section).map(li => {
        const marks = all('[aria-pressed=true]', li).map(b => b.textContent), words = $('input', li).value.trim();
        return marks.length || words ? `${li.dataset.name}: ${[marks.join(', '), words].filter(Boolean).join('. ')}` : '';
      }).filter(Boolean);
      return lines.length ? `Sound notes, ${section.dataset.kit}\n${lines.join('\n')}` : '';
    }).filter(Boolean).join('\n\n');
  };
  let running = [];
  const stop = () => { running.forEach(clearTimeout); running = []; all('.use').forEach(b => { b.textContent = 'Hear 15 seconds of use'; }); };
  all('section').forEach((section, k) => {
    const sounds = kits[k], loops = {};
    const hit = li => {
      const name = li.dataset.name;
      if (loops[name]) { loops[name].stop(600); delete loops[name]; } else { const voice = sounds.play(name); if (li.dataset.role === 'ambient') loops[name] = voice; }
      const b = $('.play', li);
      b.classList.toggle('on', Boolean(loops[name]));
      b.animate([{ transform: 'scale(.985)' }, { transform: 'none' }], 120);
    };
    all('li', section).forEach(li => {
      $('.play', li).onclick = () => hit(li);
      $('.many', li)?.addEventListener('click', () => { for (let i = 0; i < 12; i++) setTimeout(() => sounds.play(li.dataset.name), i * 140); });
      all('[aria-pressed]', li).forEach(b => { b.onclick = () => { b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); notes(); }; });
      $('input', li).oninput = notes;
    });
    $('.use', section).onclick = ({ currentTarget: button }) => {
      if (running.length) return stop();
      button.textContent = 'Stop';
      // Mostly frequent sounds, now and then an occasional one, one rare one at the end: roughly how an app is heard.
      const of = role => all(`li[data-role=${role}]`, section).map(li => li.dataset.name), often = of('frequent'), some = of('occasional'), rare = of('rare');
      const any = a => a[Math.floor(Math.random() * a.length)], base = often.length ? often : some;
      let t = 0, n = 0;
      while (t < 14000 && base.length) { const name = ++n % 6 === 0 && some.length ? any(some) : any(base); running.push(setTimeout(() => sounds.play(name), t)); t += 200 + Math.random() * 900; }
      if (rare.length) running.push(setTimeout(() => sounds.play(any(rare)), t));
      running.push(setTimeout(stop, t + 800));
    };
  });
  $('#volume').oninput = e => kits.forEach(s => { s.volume = e.target.value / 100; });
  $('#copy').onclick = async e => {
    try { await navigator.clipboard.writeText($('#notes').value); } catch { $('#notes').select(); document.execCommand('copy'); }
    e.target.textContent = 'Copied';
    setTimeout(() => { e.target.textContent = 'Copy notes'; }, 1500);
  };
}

export function auditionPage(recipes, moduleFor) {
  const section = ({ name, about, sounds }) => `<section data-kit="${escape(name)}"><header><div><h2>${escape(name)}</h2><p>${escape(about)}</p></div><button class="use">Hear 15 seconds of use</button></header><ul>${Object.entries(sounds).map(([key, { role }]) => `
<li data-name="${escape(key)}" data-role="${role}"><button class="play"><b>${escape(key)}</b><span>${role}</span></button><div class="side"><div class="marks">${role === 'ambient' ? '' : '<button class="many">Play 12 fast</button>'}${MARKS.map(m => `<button aria-pressed="false">${m}</button>`).join('')}</div><input aria-label="Note about ${escape(key)}" placeholder="Anything else"></div></li>`).join('')}</ul></section>`;
  const modules = recipes.map(r => `(() => {\n${moduleFor(r).replace(/^export /gm, '').replace(/<\/script/gi, '<\\/script')}\nreturn createSounds({ storageKey: 'audition' });\n})()`).join(',\n');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Listen: ${escape(recipes.map(r => r.name).join(', '))}</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#f7f6f3,#161618);--card:light-dark(#fff,#1f1f22);--ink:light-dark(#18181b,#f1f0ee);--soft:light-dark(#6b6b73,#a2a2aa);--line:light-dark(#e4e2dc,#34343a);--accent:light-dark(#3a4ebe,#93a4ff)}
*{box-sizing:border-box}body{margin:0 auto;max-width:860px;padding:40px 20px 80px;background:var(--bg);color:var(--ink);font:15px/1.5 ui-sans-serif,system-ui,sans-serif}
h1{font-size:22px;margin:0 0 4px;text-wrap:balance}h2{font-size:17px;margin:0;text-transform:capitalize}p{margin:0;color:var(--soft);max-width:60ch;text-wrap:pretty}
button,input,textarea{font:inherit;color:inherit}button{cursor:pointer;border:1px solid var(--line);background:var(--card);border-radius:8px;padding:7px 12px}
button:hover{border-color:var(--soft)}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.top{display:flex;align-items:center;gap:12px;margin:18px 0 0;color:var(--soft)}input[type=range]{width:180px;accent-color:var(--accent)}
section{margin-top:44px}header{display:flex;gap:20px;justify-content:space-between;align-items:center;margin-bottom:14px}.use{flex:none}
ul{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:14px;background:var(--card);overflow:hidden}li{display:grid;grid-template-columns:190px 1fr;gap:18px;padding:14px;border-top:1px solid var(--line)}li:first-child{border-top:0}
.play{display:flex;flex-direction:column;justify-content:center;text-align:left;min-height:76px;padding:12px 16px;border-radius:10px;background:var(--bg)}.play b{font-size:17px;font-weight:600}.play span{color:var(--soft);font-size:13px}.play.on{border-color:var(--accent)}
.marks{display:flex;flex-wrap:wrap;gap:6px}.marks button{padding:3px 10px;font-size:13px;border-radius:99px;min-height:28px}.many{color:var(--accent)}.marks [aria-pressed=true]{background:var(--ink);color:var(--card);border-color:var(--ink)}
li input{width:100%;margin-top:8px;border:0;border-bottom:1px solid var(--line);background:none;padding:4px 2px}
footer{margin-top:44px}textarea{width:100%;min-height:130px;margin:10px 0;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--card);resize:vertical}
@media(max-width:640px){li{grid-template-columns:1fr}header{flex-direction:column;align-items:flex-start}}
</style>
<h1>Listen and mark</h1><p>Press each sound, then play it 12 times fast: that is where a pleasant sound turns annoying. Use the speakers your visitors will use.</p>
<label class="top">Volume <input id="volume" type="range" min="0" max="100" value="100"></label>
${recipes.map(section).join('\n')}
<footer><h2>Your notes</h2><p>These fill in as you mark sounds. Copy them back into the chat.</p><textarea id="notes" readonly aria-label="Notes"></textarea><button id="copy">Copy notes</button></footer>
<script>(${wire})([${modules}]);</script></html>`;
}
