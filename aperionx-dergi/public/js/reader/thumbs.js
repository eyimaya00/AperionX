import { h } from '../ui.js';
import { renderPage } from '../pdf.js';

/** Küçük sayfa önizlemeleri: yalnızca görünür hâle geldikçe çizilir. */
export function createThumbs(doc, ratio, onPick) {
  const strip = h('div', { class: 'thumbs', hidden: true, role: 'group', 'aria-label': 'Sayfa önizlemeleri' });
  const urls = [];
  let chain = Promise.resolve();
  let dead = false;

  const buttons = Array.from({ length: doc.numPages }, (_, i) => {
    const sheet = h('span', { class: 'sheet' });
    sheet.style.aspectRatio = ratio;
    return h('button', { type: 'button', class: 'thumb', 'aria-label': `Sayfa ${i + 1}`, onClick: () => onPick(i) }, sheet, String(i + 1));
  });
  strip.append(...buttons);

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries.filter((e) => e.isIntersecting)) {
      observer.unobserve(entry.target);
      const number = buttons.indexOf(entry.target) + 1;
      chain = chain.then(async () => {
        if (dead) return;
        const url = URL.createObjectURL(await renderPage(doc, number, 180, 0.8));
        urls.push(url);
        entry.target.querySelector('.sheet').append(h('img', { src: url, alt: '' }));
      }).catch(() => {});
    }
  }, { root: strip, rootMargin: '0px 200px' });
  buttons.forEach((b) => observer.observe(b));

  function mark(visible) {
    buttons.forEach((b, i) => (visible.includes(i) ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
    if (!strip.hidden) {
      const target = buttons[visible[0]];
      strip.scrollTo({ left: target.offsetLeft - strip.clientWidth / 2 + target.clientWidth, behavior: 'smooth' });
    }
  }

  return {
    element: strip,
    mark,
    destroy() { dead = true; observer.disconnect(); urls.forEach(URL.revokeObjectURL); },
  };
}
