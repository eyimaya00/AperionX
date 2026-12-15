import { PageFlip } from '../../vendor/page-flip/page-flip.module.js';
import { h } from '../ui.js';

/** StPageFlip sarmalayıcısı: çift/tek sayfa yerleşimi, kapak ortalama ve gezinme. */
export function createBook(shift, count, onChange) {
  const block = h('div', { class: 'book' });
  shift.append(block);
  const sheets = Array.from({ length: count }, (_, i) =>
    h('div', { class: 'page', 'data-number': i + 1 }, h('img', { alt: `Sayfa ${i + 1}`, draggable: 'false' })));
  let flip = null;
  let index = 0;
  let size = { width: 0, height: 0, single: false };

  const spreadStart = (i) => (size.single || i === 0 ? i : i - ((i - 1) % 2));
  const nextStart = (i) => (size.single || i === 0 ? i + 1 : i + 2);
  const prevStart = (i) => (size.single ? i - 1 : Math.max(0, i - 2));
  const visible = () => (size.single || index === 0 || index + 1 >= count ? [index] : [index, index + 1]);

  function center(at) {
    let x = 0;
    if (!size.single && at === 0) x = -size.width / 2;
    else if (!size.single && at === count - 1 && (count - 1) % 2 === 1) x = size.width / 2;
    shift.style.transform = `translateX(${x}px)`;
  }

  function changed() {
    center(index);
    onChange({ index, visible: visible(), atStart: index === 0, atEnd: nextStart(index) >= count, ...size });
  }

  function layout(next) {
    size = next;
    const blockWidth = next.single ? next.width : next.width * 2;
    shift.classList.toggle('single', next.single);
    shift.style.width = `${blockWidth}px`;
    shift.style.height = `${next.height}px`;
    const apply = () => Object.assign(block.style, {
      width: `${blockWidth}px`, height: `${next.height}px`, minWidth: '0', minHeight: '0',
    });
    apply();

    if (!flip) {
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      flip = new PageFlip(block, {
        width: next.width, height: next.height, size: 'fixed', autoSize: false,
        showCover: true, usePortrait: true, mobileScrollSupport: false,
        maxShadowOpacity: 0.45, flippingTime: calm ? 1 : 750, swipeDistance: 25,
        showPageCorners: matchMedia('(pointer: fine)').matches,
      });
      flip.on('flip', (e) => { index = e.data; changed(); });
      flip.loadFromHTML(sheets);
      tuneRelease();
      apply();
    } else {
      flip.getRender().finishAnimation();
      Object.assign(flip.getSettings(), {
        width: next.width, height: next.height, minWidth: next.width, maxWidth: next.width,
        minHeight: next.height, maxHeight: next.height,
      });
    }
    // Tek sayfada kapak da diğer sayfalar gibi kıvrılır; çift sayfada sert kapaktır.
    flip.getPage(0).setDensity(next.single ? 'soft' : 'hard');
    flip.update();
    index = spreadStart(index);
    flip.turnToPage(index);
    changed();
  }

  /**
   * Tek sayfa görünümünde StPageFlip, ileri çevirmek için parmağın sayfanın en soluna
   * gitmesini ister, geri yönde ise her dokunuşta çevirir. İki yönde de eşiği %40 yapar.
   */
  function tuneRelease() {
    const controller = flip.getFlipController();
    const original = controller.stopMove.bind(controller);
    controller.stopMove = () => {
      const { calc } = controller;
      if (!calc || !size.single) return original();
      const { pageWidth, height } = flip.getBoundsRect();
      const position = calc.getPosition();
      const forward = calc.getDirection() === 0;
      const turn = position.x <= pageWidth * (forward ? 0.6 : -0.4);
      const y = calc.getCorner() === 'bottom' ? height : 0;
      controller.animateFlippingTo(position, { x: turn ? -pageWidth : pageWidth, y }, turn);
    };
  }

  function go(target) {
    if (!flip) return;
    const to = spreadStart(Math.min(count - 1, Math.max(0, target)));
    flip.getRender().finishAnimation();
    if (to === index) return;
    if (to === nextStart(index)) { center(to); flip.flipNext('bottom'); }
    else if (to === prevStart(index)) { center(to); flip.flipPrev('bottom'); }
    else flip.turnToPage(to);
  }

  return {
    layout,
    go,
    next() { flip?.getRender().finishAnimation(); if (nextStart(index) < count) go(nextStart(index)); },
    prev() { flip?.getRender().finishAnimation(); if (index > 0) go(prevStart(index)); },
    get index() { return index; },
    destroy() {
      if (!flip) return;
      const render = flip.getRender();
      flip.destroy();
      render.render = () => {}; // kütüphanenin animasyon döngüsünü boşa al
    },
  };
}
