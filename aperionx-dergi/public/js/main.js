import { h, themeButton } from './ui.js';
import { homePage, explorePage } from './pages/home.js';

const app = document.getElementById('app');
const BASE = window.__BASE__ || '';
export const toUrl = (p) => `${BASE}${p.startsWith('/') ? p : '/' + p}`;
const stripBase = (p) => (BASE && p.startsWith(BASE) ? p.slice(BASE.length) || '/' : p);
let dispose = null;
let turn = 0;

export function navigate(path) {
  history.pushState(null, '', toUrl(stripBase(path)));
  route();
}

function shell(path) {
  const main = h('main', { id: 'main' });
  const link = (href, label) => h('a', { href: toUrl(href), 'aria-current': path === href ? 'page' : null }, label);
  app.replaceChildren(
    h('header', { class: 'site-header' }, h('div', { class: 'wrap' },
      h('a', { href: toUrl('/'), class: 'brand-link', 'aria-label': 'APERIONX ana sayfa' }, h('span', { class: 'logo word' })),
      h('nav', { class: 'site-nav', 'aria-label': 'Ana menü' }, link('/kesfet', 'Keşfet'), themeButton()))),
    main,
    h('footer', { class: 'site-footer' }, h('div', { class: 'wrap' },
      h('span', { class: 'logo mark', role: 'img', 'aria-label': 'APERIONX' }),
      h('span', null, `© ${new Date().getFullYear()} APERIONX Bilim Dergisi`),
      h('a', { href: toUrl('/yonetim') }, 'Yönetim paneli'))),
  );
  return main;
}

async function route() {
  const mine = ++turn;
  dispose?.();
  dispose = null;
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  const path = stripBase(location.pathname).replace(/\/+$/, '') || '/';
  const reader = path.match(/^\/(?:oku|dergi)\/([^/]+)$/);
  window.scrollTo(0, 0);
  try {
    if (reader) {
      const { readerPage } = await import('./reader/reader.js');
      if (mine === turn) dispose = readerPage(app, decodeURIComponent(reader[1]));
      return;
    }
    const main = shell(path);
    if (path === '/') await homePage(main);
    else if (path === '/kesfet') await explorePage(main);
    else if (path === '/yonetim') await (await import('./pages/admin.js')).adminPage(main);
    else main.append(h('div', { class: 'notice wrap' }, h('h2', null, 'Sayfa bulunamadı'), h('a', { class: 'btn', href: toUrl('/') }, 'Ana sayfaya dön')));
  } catch (error) {
    if (mine !== turn) return;
    (document.getElementById('main') || app).replaceChildren(h('div', { class: 'notice wrap' },
      h('h2', null, 'Sayfa yüklenemedi'), h('p', { class: 'muted' }, error.message),
      h('button', { class: 'btn', onClick: route }, 'Tekrar dene')));
  }
}

document.addEventListener('click', (event) => {
  const a = event.target.closest('a[href^="/"]');
  if (!a || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || a.target) return;
  event.preventDefault();
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', route);
route();
