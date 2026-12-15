import { api } from '../api.js';
import { h, toast, confirmDialog } from '../ui.js';

export async function teamPanel(panel, me) {
  const users = await api.get('/users');
  const reload = () => teamPanel(panel, me).catch((e) => toast(e.message, 'error'));
  const input = (label, props) => h('label', null, label, h('input', { required: true, ...props }));

  const formFor = (action, button, done, ...fields) => h('form', { class: 'form', onSubmit: async (event) => {
    event.preventDefault();
    const form = event.target;
    try {
      await action(Object.fromEntries(new FormData(form)));
      toast(done);
      form.reset();
      await reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  } }, fields, h('button', { class: 'btn' }, button));

  panel.replaceChildren(h('div', { class: 'team' },
    h('div', null,
      h('h3', null, 'Yöneticiler'),
      h('ul', { class: 'rows' }, users.map((u) => h('li', { class: 'row person' },
        h('div', null, h('h3', null, u.name), h('p', null, u.email)),
        u.id === me.id
          ? h('span', { class: 'badge' }, 'Siz')
          : h('button', { type: 'button', class: 'btn danger small', onClick: async () => {
            if (!await confirmDialog('Yönetici kaldırılsın mı?', `${u.name} artık panele giremeyecek.`, 'Kaldır')) return;
            try { await api.delete(`/users/${u.id}`); toast('Hesap kaldırıldı.'); await reload(); } catch (e) { toast(e.message, 'error'); }
          } }, 'Kaldır'))))),
    h('div', { class: 'stack' },
      h('div', null, h('h3', null, 'Yönetici ekle'),
        formFor((v) => api.post('/users', v), 'Yöneticiyi ekle', 'Yönetici eklendi.',
          input('Ad soyad', { name: 'name', autocomplete: 'off' }),
          input('E-posta', { name: 'email', type: 'email', autocomplete: 'off' }),
          input('Geçici parola', { name: 'password', type: 'password', minlength: 10, autocomplete: 'new-password' }))),
      h('div', null, h('h3', null, 'Parolamı değiştir'),
        formFor((v) => api.post('/password', v), 'Parolayı değiştir', 'Parola değiştirildi.',
          input('Mevcut parola', { name: 'current', type: 'password', autocomplete: 'current-password' }),
          input('Yeni parola', { name: 'next', type: 'password', minlength: 10, autocomplete: 'new-password' }))))));
}
