import { spring, tween } from './motion.js';
import { notes } from './notes.js';

const $ = id => document.getElementById(id);
const list = $('list');

for (const note of notes) {
  const li = document.createElement('li');
  li.dataset.id = note.id;
  li.innerHTML = `<b>${note.title}</b><br><small>${note.text}</small>`;
  li.onclick = () => openNote(note);
  list.append(li);
}

// Tabs
let stop = () => 0, line = { x: 0, w: 0 };
function moveUnderline(button, jump) {
  const from = { ...line }, to = { x: button.offsetLeft, w: button.offsetWidth };
  stop();
  const draw = p => { line = { x: from.x + (to.x - from.x) * p, w: from.w + (to.w - from.w) * p }; $('underline').style.transform = `translateX(${line.x}px) scaleX(${line.w})`; };
  if (jump) return draw(1);
  stop = spring(0, 1, draw, { rest: 1.2 });
}
moveUnderline(document.querySelector('#tabs .on'), true);
$('tabs').onclick = e => {
  if (!e.target.dataset.tab) return;
  document.querySelector('#tabs .on').classList.remove('on');
  e.target.classList.add('on');
  moveUnderline(e.target);
};

// Counter
let shown = 0, target = 0;
$('log').onclick = () => {
  const from = shown;
  target += 10 * 11;
  const to = target;
  tween(700, p => { shown = Math.round(from + (to - from) * p); $('count').textContent = shown; }, p => 1 - (1 - p) ** 3);
};

// Sort, animated from old places to new
let byLength = false;
$('sort').onclick = () => {
  byLength = !byLength;
  const items = [...list.children], before = new Map(items.map(li => [li, li.getBoundingClientRect().top]));
  items.sort((a, b) => byLength ? a.textContent.length - b.textContent.length : a.dataset.id - b.dataset.id);
  list.append(...items);
  for (const li of items) {
    const dy = before.get(li) - li.getBoundingClientRect().top;
    if (dy) tween(420, p => { li.style.transform = `translateY(${dy * (1 - p)}px)`; });
  }
};

// Toasts
$('toast').onclick = () => {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = `Reminder ${new Date().getSeconds() % 7 + 1} set`;
  $('stack').append(el);
  tween(240, p => { el.style.opacity = p; el.style.transform = `translateY(${16 * (1 - p)}px)`; }, p => 1 - (1 - p) ** 3);
  setTimeout(async () => { await tween(200, p => { el.style.opacity = 1 - p; }, p => p); el.remove(); }, 2600);
};

// Header shrinks once the page scrolls
addEventListener('scroll', () => { $('bar').classList.toggle('small', scrollY > 24); }, { passive: true });

// Note dialog
function openNote({ title, text }) {
  const box = $('note');
  box.querySelector('h2').textContent = title;
  box.querySelector('p').textContent = text;
  box.showModal();
  tween(260, p => { box.style.opacity = p; box.style.transform = `scale(${.94 + .06 * p})`; }, p => 1 - (1 - p) ** 3);
}
$('close').onclick = () => tween(160, p => { $('note').style.opacity = 1 - p; }, p => p).then(() => $('note').close());
