import { api } from '../api.js';
import { h, icon, iconButton, themeButton, issueLine, toast } from '../ui.js';
import { loadPdf } from '../pdf.js';
import { createPageStore } from './pages.js';
import { createBook } from './book.js';
import { createViewport } from './gestures.js';
import { createThumbs } from './thumbs.js';

export function readerPage(app, slug) {
  const cleanups = [];
  let dead = false;
  const on = (target, type, fn) => {
    target.addEventListener(type, fn);
    cleanups.push(() => target.removeEventListener(type, fn));
  };

  const title = h('div', { class: 'reader-title' }, h('h1', null, 'Dergi'), h('p'));
  const back = h('a', { class: 'icon-btn', href: `${window.__BASE__ || ''}/kesfet`, 'aria-label': 'Sayılara dön', title: 'Sayılara dön' }, icon('back'));
  const fullButton = iconButton('expand', 'Tam ekran', () => toggleFullscreen());
  const stage = h('div', { class: 'stage' });
  const progress = h('progress', { max: 1, 'aria-label': 'Dergi yükleniyor' });
  const loading = h('div', { class: 'loading', role: 'status' }, h('p', null, 'Dergi açılıyor'), progress);
  const bottom = h('nav', { class: 'reader-bar bottom', 'aria-label': 'Sayfa denetimleri', hidden: true });
  const exit = iconButton('shrink', 'Tam ekrandan çık', () => toggleFullscreen(), { class: 'icon-btn exit-immersive' });
  const root = h('main', { class: 'reader', id: 'main' },
    h('header', { class: 'reader-bar top' }, back, title, themeButton(), fullButton),
    stage, bottom, exit);
  app.replaceChildren(root);
  stage.append(loading);

  function toggleFullscreen() {
    if (document.fullscreenElement) return document.exitFullscreen();
    if (root.classList.contains('immersive')) return setImmersive(false);
    // iPhone Safari öğe tam ekranını desteklemez; çubukları gizleyerek karşılanır.
    if (root.requestFullscreen) return root.requestFullscreen().catch(() => setImmersive(true));
    return setImmersive(true);
  }
  function setImmersive(value) {
    root.classList.toggle('immersive', value);
  }
  on(document, 'fullscreenchange', () => {
    const active = Boolean(document.fullscreenElement);
    fullButton.replaceChildren(icon(active ? 'shrink' : 'expand'));
    fullButton.setAttribute('aria-label', active ? 'Tam ekrandan çık' : 'Tam ekran');
  });
  cleanups.push(() => document.fullscreenElement && document.exitFullscreen().catch(() => {}));

  async function start() {
    const magazine = await api.get(`/magazines/${encodeURIComponent(slug)}`);
    if (dead) return;
    document.title = `${magazine.title} | APERIONX Dergi`;
    title.firstChild.textContent = magazine.title;
    title.lastChild.textContent = issueLine(magazine) + (magazine.published ? '' : ' (taslak)');

    const task = loadPdf({ url: magazine.pdf, disableAutoFetch: true, disableStream: true, rangeChunkSize: 512 * 1024 });
    cleanups.push(() => task.destroy());
    task.onProgress = ({ loaded, total }) => { if (total) progress.value = Math.min(1, loaded / total); };
    const doc = await task.promise;
    if (dead) return;
    build(magazine, doc);
  }

  function build(magazine, doc) {
    const ratio = magazine.pageWidth / magazine.pageHeight;
    const count = doc.numPages;
    const shift = h('div', { class: 'book-shift' });
    const pan = h('div', { class: 'pan' }, shift);
    let state = { visible: [0], width: 0, single: false };

    const store = createPageStore(doc, stage);
    const book = createBook(shift, count, update);
    const thumbs = createThumbs(doc, ratio, (i) => book.go(i));
    const zoomLabel = h('button', { type: 'button', class: 'zoom-level', title: 'Yakınlaştırmayı sıfırla', onClick: () => view.setZoom(1) }, '100%');
    const zoomed = () => request();
    zoomed.label = (z) => {
      zoomLabel.textContent = `${Math.round(z * 100)}%`;
      zoomOut.disabled = z <= 1;
      zoomIn.disabled = z >= 3;
    };
    const view = createViewport(stage, pan, { onZoom: zoomed, onSwipe: (dir) => (dir > 0 ? book.next() : book.prev()) });
    cleanups.push(() => { thumbs.destroy(); book.destroy(); store.destroy(); view.destroy(); });

    const prevSide = iconButton('left', 'Önceki sayfa', () => book.prev(), { class: 'icon-btn side-arrow prev' });
    const nextSide = iconButton('right', 'Sonraki sayfa', () => book.next(), { class: 'icon-btn side-arrow next' });
    const prevButton = iconButton('left', 'Önceki sayfa', () => book.prev());
    const nextButton = iconButton('right', 'Sonraki sayfa', () => book.next());
    const zoomOut = iconButton('minus', 'Uzaklaştır', () => view.setZoom(view.zoom - 0.25), { disabled: true });
    const zoomIn = iconButton('plus', 'Yakınlaştır', () => view.setZoom(view.zoom + 0.25));
    const pageInput = h('input', {
      inputmode: 'numeric', 'aria-label': 'Sayfa numarası', autocomplete: 'off',
      onChange: () => {
        const n = parseInt(pageInput.value, 10);
        if (n >= 1 && n <= count) book.go(n - 1);
        update();
        pageInput.blur();
      },
      onFocus: () => pageInput.select(),
    });
    const thumbButton = iconButton('grid', 'Sayfa önizlemeleri', () => {
      thumbs.element.hidden = !thumbs.element.hidden;
      thumbButton.setAttribute('aria-pressed', String(!thumbs.element.hidden));
      thumbs.mark(state.visible);
    }, { 'aria-pressed': 'false' });
    const pageLabel = h('span', { class: 'sr-only', 'aria-live': 'polite' });

    bottom.append(thumbButton, h('span', { class: 'sep' }), prevButton,
      h('span', { class: 'pager' }, pageInput, `/ ${count}`, pageLabel), nextButton,
      h('span', { class: 'sep' }), zoomOut, zoomLabel, zoomIn);
    bottom.hidden = false;
    root.insertBefore(thumbs.element, bottom);
    stage.append(pan, prevSide, nextSide);

    function request() {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const width = Math.round(Math.min(2400, state.width * dpr * view.zoom));
      const first = state.visible[0];
      const last = state.visible.at(-1);
      store.want(state.visible, [last + 1, last + 2, first - 1, first - 2], Math.max(width, 500));
    }

    function update(next) {
      if (next) state = next;
      const numbers = state.visible.map((i) => i + 1).join('–');
      pageInput.value = numbers;
      pageLabel.textContent = `Sayfa ${numbers} / ${count}`;
      prevButton.disabled = prevSide.disabled = state.atStart;
      nextButton.disabled = nextSide.disabled = state.atEnd;
      thumbs.mark(state.visible);
      request();
    }

    let last = '';
    function relayout() {
      const W = stage.clientWidth;
      const H = stage.clientHeight;
      if (!W || !H) return;
      const single = W <= 760 || W / H < 1.05;
      const padX = W <= 760 ? 20 : 150;
      const padY = H < 500 ? 16 : 40;
      const height = Math.floor(Math.min(H - padY, (W - padX) / ((single ? 1 : 2) * ratio)));
      const width = Math.floor(height * ratio);
      const key = `${width}x${height}x${single}`;
      view.refresh();
      if (key === last || width < 50) return;
      last = key;
      book.layout({ width, height, single });
    }
    relayout();
    loading.remove();
    let frame;
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(relayout); });
    observer.observe(stage);
    cleanups.push(() => observer.disconnect());

    on(document, 'keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea, select, dialog')) return;
      const actions = {
        ArrowRight: () => book.next(), PageDown: () => book.next(),
        ArrowLeft: () => book.prev(), PageUp: () => book.prev(),
        Home: () => book.go(0), End: () => book.go(count - 1),
        '+': () => view.setZoom(view.zoom + 0.25), '=': () => view.setZoom(view.zoom + 0.25),
        '-': () => view.setZoom(view.zoom - 0.25), 0: () => view.setZoom(1),
        f: toggleFullscreen, t: () => thumbButton.click(),
        Escape: () => (view.zoom > 1 ? view.setZoom(1) : setImmersive(false)),
      };
      if (!actions[e.key]) return;
      e.preventDefault();
      actions[e.key]();
    });
  }

  start().catch((error) => {
    if (dead) return;
    console.error(error);
    loading.replaceChildren(
      h('h2', null, 'Dergi açılamadı'),
      h('p', { class: 'muted' }, error.status === 404 ? 'Bu sayı yayında değil ya da kaldırılmış.' : 'PDF indirilemedi. Bağlantınızı kontrol edip sayfayı yenileyin.'),
      h('a', { class: 'btn', href: `${window.__BASE__ || ''}/kesfet` }, 'Sayılara dön'));
    stage.append(loading);
    toast('Dergi açılamadı.', 'error');
  });

  return () => {
    dead = true;
    cleanups.splice(0).forEach((fn) => fn());
  };
}
