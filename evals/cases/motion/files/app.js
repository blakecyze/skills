const $ = id => document.getElementById(id);
const drawer = $('drawer'), menu = $('menu'), menuButton = $('menu-button');

$('drawer-button').onclick = () => toggleDrawer(!drawer.classList.contains('open'));
$('drawer-close').onclick = () => toggleDrawer(false);
document.addEventListener('keydown', e => { if (e.key === 'Escape') toggleDrawer(false); });

function toggleDrawer(open) {
  if (!open && !drawer.classList.contains('open')) return;
  drawer.classList.toggle('open', open);
  drawer.classList.toggle('closing', !open);
  drawer.setAttribute('aria-hidden', String(!open));
}

let menuTimer;
menuButton.onclick = () => {
  clearTimeout(menuTimer);
  menuTimer = setTimeout(() => {
    menu.hidden = !menu.hidden;
    menuButton.setAttribute('aria-expanded', String(!menu.hidden));
  }, 220);
};

for (const button of document.querySelectorAll('.save')) {
  button.onclick = () => {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = 'Saved to your notes';
    $('toasts').replaceChildren(toast);
    setTimeout(() => {
      toast.classList.add('out');
      setTimeout(() => toast.remove(), 160);
    }, 1200);
  };
}
