import { api } from '../api.js';
import { h, toast, confirmDialog, issueLine, formatSize } from '../ui.js';
import { magazineForm } from './admin-form.js';
import { teamPanel } from './admin-team.js';

export async function adminPage(main) {
  document.title = 'Yönetim paneli | APERIONX Dergi';
  const session = await api.get('/session');
  if (!session.user) return authForm(main, session.needsSetup);
  dashboard(main, session.user);
}

const field = (label, props) => h('label', null, label, h('input', props));

function authForm(main, setup) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn' }, setup ? 'Hesabı oluştur' : 'Giriş yap');
  const form = h('form', { class: 'form', onSubmit: async (event) => {
    event.preventDefault();
    error.hidden = true;
    submit.disabled = true;
    try {
      await api.post(setup ? '/setup' : '/login', Object.fromEntries(new FormData(form)));
      main.replaceChildren();
      await adminPage(main);
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
      submit.disabled = false;
    }
  } },
  setup && field('Kurulum kodu', { name: 'code', required: true, autocomplete: 'off' }),
  setup && field('Ad soyad', { name: 'name', required: true, autocomplete: 'name' }),
  field('E-posta', { name: 'email', type: 'email', required: true, autocomplete: 'username' }),
  field('Parola', { name: 'password', type: 'password', required: true, minlength: setup ? 10 : null, autocomplete: setup ? 'new-password' : 'current-password' }),
  error, submit);
  main.append(h('div', { class: 'auth wrap' },
    h('h1', null, setup ? 'İlk yönetici hesabı' : 'Yönetici girişi'),
    h('p', { class: 'muted' }, setup
      ? 'Kurulum kodu, sunucuyu başlattığınız terminalde yazar. Parola en az 10 karakter olmalı.'
      : 'Dergi eklemek ve düzenlemek için giriş yapın.'),
    form));
}

function dashboard(main, user) {
  const panel = h('div');
  const tabs = [['Dergiler', () => library(panel)], ['Ekip', () => teamPanel(panel, user)]].map(([label, show], i) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(i === 0), onClick: (e) => {
      tabs.forEach((t) => t.setAttribute('aria-selected', String(t === e.target)));
      guard(show);
    } }, label));
  const guard = async (show) => {
    try { await show(); } catch (e) {
      if (e.status === 401) { main.replaceChildren(); return adminPage(main); }
      toast(e.message, 'error');
    }
  };
  main.append(h('div', { class: 'admin wrap' },
    h('div', { class: 'section-head' },
      h('div', null, h('h2', null, 'Yönetim paneli'), h('p', { class: 'muted' }, `${user.name} olarak giriş yapıldı.`)),
      h('button', { type: 'button', class: 'btn ghost small', onClick: async () => {
        await api.post('/logout');
        main.replaceChildren();
        await adminPage(main);
      } }, 'Çıkış yap')),
    h('div', { class: 'tabs', role: 'tablist' }, tabs),
    panel));
  guard(() => library(panel));
}

async function library(panel) {
  const list = await api.get('/admin/magazines');
  const reload = () => library(panel).catch((e) => toast(e.message, 'error'));
  const act = async (button, task, done) => {
    button.disabled = true;
    try {
      await task();
      toast(done);
      await reload();
    } catch (e) {
      toast(e.message, 'error');
      button.disabled = false;
    }
  };

  const row = (m) => h('li', { class: 'row', 'data-id': m.id },
    h('img', { src: m.cover, alt: '' }),
    h('div', null,
      h('h3', null, m.title, h('span', { class: `badge ${m.published ? 'live' : ''}` }, m.published ? 'Yayında' : 'Taslak')),
      h('p', null, `${issueLine(m)}. ${m.pageCount} sayfa, ${formatSize(m.pdfSize)}`)),
    h('div', { class: 'actions' },
      h('a', { class: 'btn ghost small', href: `${window.__BASE__ || ''}/oku/${m.slug}` }, 'Görüntüle'),
      h('button', { type: 'button', class: 'btn ghost small', onClick: () => magazineForm(m, reload) }, 'Düzenle'),
      h('button', { type: 'button', class: 'btn ghost small', onClick: (e) => act(e.target, () => {
        const data = new FormData();
        data.set('published', String(!m.published));
        return api.upload('PATCH', `/admin/magazines/${m.id}`, data);
      }, m.published ? 'Yayından kaldırıldı.' : 'Yayınlandı.') }, m.published ? 'Yayından kaldır' : 'Yayınla'),
      h('button', { type: 'button', class: 'btn danger small', onClick: async (e) => {
        const button = e.target;
        const yes = await confirmDialog('Dergi silinsin mi?', `“${m.title}” ve PDF dosyası kalıcı olarak silinecek.`, 'Kalıcı olarak sil');
        if (yes) act(button, () => api.delete(`/admin/magazines/${m.id}`), 'Dergi silindi.');
      } }, 'Sil')));

  panel.replaceChildren(
    h('div', { class: 'section-head' },
      h('p', { class: 'muted' }, list.length ? `${list.length} dergi, ${list.filter((m) => m.published).length} tanesi yayında.` : 'Henüz dergi eklenmedi. İlk PDF’inizi yükleyin.'),
      h('button', { type: 'button', class: 'btn', onClick: () => magazineForm(null, reload) }, 'Yeni dergi ekle')),
    h('ul', { class: 'rows' }, list.map(row)));
}
