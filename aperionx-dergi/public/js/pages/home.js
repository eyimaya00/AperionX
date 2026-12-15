import { api } from '../api.js';
import { h, issueLine, formatDate } from '../ui.js';

const href = (m) => `${window.__BASE__ || ''}/oku/${m.slug}`;

const card = (m) => h('li', { class: 'issue' },
  h('a', { href: href(m) },
    h('div', { class: 'cover' }, h('img', { src: m.cover, alt: `${m.title} kapağı`, loading: 'lazy' })),
    h('h3', null, m.title),
    h('p', null, issueLine(m))));

const emptyShelf = () => h('div', { class: 'notice' },
  h('span', { class: 'logo mark' }),
  h('h2', null, 'İlk sayı hazırlanıyor'),
  h('p', { class: 'muted' }, 'Henüz yayınlanmış bir dergi yok. Yayın ekibi ilk PDF’i yönetim panelinden ekleyebilir.'),
  h('a', { class: 'btn ghost', href: `${window.__BASE__ || ''}/yonetim` }, 'Yönetim panelini aç'));

function hero(m) {
  const tome = h('a', { class: 'tome', href: href(m), 'aria-label': `${m.title} dergisini aç` },
    h('span', { class: 'leaf' }),
    h('span', { class: 'front' }, h('img', { src: m.cover, alt: '', fetchpriority: 'high' })));
  tome.style.setProperty('--ratio', `${m.pageWidth} / ${m.pageHeight}`);
  return h('section', { class: 'hero' }, h('div', { class: 'wrap' },
    h('div', null,
      h('h1', null, m.title),
      h('p', { class: 'meta' }, `${issueLine(m)}, ${m.pageCount} sayfa`),
      m.description && h('p', { class: 'desc' }, m.description),
      h('div', { class: 'actions' },
        h('a', { class: 'btn', href: href(m) }, 'Okumaya başla'),
        h('a', { class: 'btn ghost', href: `${window.__BASE__ || ''}/kesfet` }, 'Tüm sayılar'))),
    h('div', { class: 'showcase' }, tome)));
}

export async function homePage(main) {
  document.title = 'APERIONX Dergi';
  const list = await api.get('/magazines');
  if (!list.length) return main.append(emptyShelf());
  main.append(
    hero(list[0]),
    h('section', { class: 'section wrap' },
      h('div', { class: 'section-head' }, h('h2', null, 'Keşfet'), h('a', { class: 'btn ghost small', href: `${window.__BASE__ || ''}/kesfet` }, 'Sayılarda ara')),
      h('ul', { class: 'shelf' }, list.slice(0, 8).map(card))),
    h('section', { class: 'manifesto wrap' },
      h('blockquote', null, 'Bilimsel merak, cevabı ezberlemek değil, soruyu doğru sormaktır.'),
      h('p', null, 'APERIONX’te bilimi basit bir haber akışı olarak değil, kanıtlarıyla ve sınırlarıyla birlikte anlatılması gereken bir süreç olarak görüyoruz. Her yazıda bulgunun ne olduğunu, nasıl elde edildiğini ve henüz bilinmeyenleri açıkça ayırmaya çalışıyoruz.')));
}

export async function explorePage(main) {
  document.title = 'Keşfet | APERIONX Dergi';
  const list = await api.get('/magazines');
  if (!list.length) return main.append(emptyShelf());
  const shelf = h('ul', { class: 'shelf' });
  const none = h('p', { class: 'muted', role: 'status', hidden: true }, 'Aramanızla eşleşen sayı yok. Farklı bir kelime deneyin.');
  const search = h('input', { type: 'search', class: 'field-search', placeholder: 'Başlık veya konu ara', 'aria-label': 'Dergilerde ara', onInput: paint });
  const years = [...new Set(list.map((m) => m.date.slice(0, 4)))];
  const year = h('select', { 'aria-label': 'Yıla göre süz', onChange: paint },
    h('option', { value: '' }, 'Tüm yıllar'), years.map((y) => h('option', { value: y }, y)));
  function paint() {
    const term = search.value.trim().toLocaleLowerCase('tr');
    const found = list.filter((m) => (!year.value || m.date.startsWith(year.value))
      && `${m.title} ${m.issue} ${m.description} ${formatDate(m.date)}`.toLocaleLowerCase('tr').includes(term));
    shelf.replaceChildren(...found.map(card));
    none.hidden = found.length > 0;
  }
  paint();
  main.append(h('section', { class: 'section wrap' },
    h('div', { class: 'section-head' }, h('h2', null, 'Tüm sayılar'), h('div', { class: 'filters' }, search, years.length > 1 && year)),
    shelf, none));
}
