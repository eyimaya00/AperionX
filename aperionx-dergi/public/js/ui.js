const SVG = 'http://www.w3.org/2000/svg';

/** Küçük DOM yardımcısı. Metinler daima metin düğümü olur; HTML olarak yorumlanmaz. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = value;
    else if (key === 'value' || key === 'checked') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const PATHS = {
  left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7', back: 'M11 5l-7 7 7 7M4 12h16',
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  expand: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  shrink: 'M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5',
  sun: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 019.5 4a8.5 8.5 0 1010.5 10.5z',
};
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}
export const iconButton = (name, label, onClick, extra = {}) =>
  h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onClick, ...extra }, icon(name));

export function themeButton() {
  const root = document.documentElement;
  const button = iconButton('moon', 'Temayı değiştir', () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('ax-theme', root.dataset.theme); } catch { /* yok say */ }
    paint();
  });
  const paint = () => {
    const dark = root.dataset.theme === 'dark';
    const label = dark ? 'Açık temaya geç' : 'Koyu temaya geç';
    button.replaceChildren(icon(dark ? 'sun' : 'moon'));
    button.setAttribute('aria-label', label);
    button.title = label;
  };
  paint();
  return button;
}

export function toast(message, type = '') {
  const el = h('div', { class: `toast ${type}` }, message);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), 4500);
}

export function openDialog(content, { narrow = false, locked = () => false } = {}) {
  const dialog = h('dialog', { class: narrow ? 'narrow' : '' }, content);
  dialog.addEventListener('cancel', (e) => { if (locked()) e.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function confirmDialog(title, message, action) {
  return new Promise((resolve) => {
    let answer = false;
    const dialog = openDialog([
      h('h2', null, title),
      h('p', { class: 'muted' }, message),
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn ghost', autofocus: true, onClick: () => dialog.close() }, 'Vazgeç'),
        h('button', { type: 'button', class: 'btn danger', onClick: () => { answer = true; dialog.close(); } }, action)),
    ], { narrow: true });
    dialog.addEventListener('close', () => resolve(answer));
  });
}

export const formatDate = (iso) => new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
export const issueLine = (m) => [m.issue, formatDate(m.date)].filter(Boolean).join(', ');
export const formatSize = (bytes) => `${(bytes / 1048576).toFixed(1).replace('.', ',')} MB`;
