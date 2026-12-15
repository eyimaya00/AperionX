const MAX = 3;

/** Yakınlaştırma, sürükleyerek gezinme, iki parmakla büyütme ve kenardan kaydırma. */
export function createViewport(stage, pan, { onZoom, onSwipe }) {
  let zoom = 1;
  let x = 0;
  let y = 0;
  const pointers = new Map();
  let start = null;
  let pinch = null;
  let multi = false;

  function apply() {
    const limitX = (stage.clientWidth * (zoom - 1)) / 2;
    const limitY = (stage.clientHeight * (zoom - 1)) / 2;
    x = Math.max(-limitX, Math.min(limitX, x));
    y = Math.max(-limitY, Math.min(limitY, y));
    pan.style.transform = zoom === 1 ? '' : `translate(${x}px, ${y}px) scale(${zoom})`;
    stage.classList.toggle('zoomed', zoom > 1);
  }

  let settle;
  function setZoom(value) {
    const next = Math.round(Math.max(1, Math.min(MAX, value)) * 100) / 100;
    if (next === 1) x = y = 0;
    else { x *= next / zoom; y *= next / zoom; }
    zoom = next;
    apply();
    clearTimeout(settle);
    settle = setTimeout(() => onZoom(zoom), 180);
    onZoom.label?.(zoom);
  }

  const spread = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  const listeners = {
    pointerdown(e) {
      if (e.target.closest('button')) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) { pinch = { distance: spread(), zoom }; multi = true; }
      start = { x: e.clientX, y: e.clientY, px: x, py: y, time: Date.now(), onBook: Boolean(e.target.closest('.book')) };
    },
    pointermove(e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size === 2) setZoom(pinch.zoom * (spread() / pinch.distance));
      else if (zoom > 1 && !multi && start) {
        x = start.px + e.clientX - start.x;
        y = start.py + e.clientY - start.y;
        stage.classList.add('dragging');
        apply();
      }
    },
    pointerup(e) {
      if (!pointers.delete(e.pointerId)) return;
      stage.classList.remove('dragging');
      // Kitabın üstündeki kaydırmaları StPageFlip işler; burada yalnızca boşluktakiler.
      if (e.type === 'pointerup' && !multi && zoom === 1 && start && !start.onBook) {
        const dx = e.clientX - start.x;
        if (Math.abs(dx) > 45 && Math.abs(e.clientY - start.y) < 80 && Date.now() - start.time < 600) onSwipe(dx < 0 ? 1 : -1);
      }
      if (pointers.size < 2) pinch = null;
      if (!pointers.size) { multi = false; start = null; }
    },
  };

  // İki parmak hareketi sırasında sayfa çevirme kütüphanesinin dokunuşu görmesini engelle.
  let guard = false;
  const touch = (e) => {
    if (e.touches.length > 1) guard = true;
    if (guard) {
      if (e.cancelable) e.preventDefault();
      if (e.type !== 'touchend' && e.type !== 'touchcancel') e.stopPropagation();
      else e.stopImmediatePropagation();
      if (!e.touches.length) guard = false;
    }
  };
  const wheel = (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) setZoom(zoom * Math.exp(-e.deltaY / 200));
    else if (zoom > 1) { x -= e.deltaX; y -= e.deltaY; apply(); }
  };

  for (const [type, fn] of Object.entries(listeners)) stage.addEventListener(type, fn, true);
  stage.addEventListener('pointercancel', listeners.pointerup, true);
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    stage.addEventListener(type, touch, { capture: true, passive: false });
  }
  stage.addEventListener('wheel', wheel, { passive: false });
  const release = (e) => listeners.pointerup(e);
  window.addEventListener('pointerup', release);

  return {
    setZoom,
    refresh: apply,
    get zoom() { return zoom; },
    destroy() { clearTimeout(settle); window.removeEventListener('pointerup', release); },
  };
}
