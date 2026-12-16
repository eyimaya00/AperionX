/* Animasyon yardımcıları: eğilme, giriş → oyun geçişi, sayaç, konfeti. */
window.HG = window.HG || {};
(function (HG) {
  'use strict';
  var mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  var fine = window.matchMedia('(hover: hover) and (pointer: fine)');

  function reduced() { return mq.matches; }

  function tilt(card) {
    card.addEventListener('pointermove', function (e) {
      if (reduced() || !fine.matches || !card.classList.contains('is-ready') || card.classList.contains('is-done')) return;
      var r = card.getBoundingClientRect();
      card.style.setProperty('--ry', (((e.clientX - r.left) / r.width - .5) * 5).toFixed(2) + 'deg');
      card.style.setProperty('--rx', ((.5 - (e.clientY - r.top) / r.height) * 5).toFixed(2) + 'deg');
    });
    card.addEventListener('pointerleave', function () { reset(card); });
  }
  function reset(card) { card.style.removeProperty('--rx'); card.style.removeProperty('--ry'); }

  /* Giriş ekranındaki kartların konumundan oyun kartlarına akış (FLIP). */
  function morph(fromRects, cards) {
    if (reduced() || !fromRects || !cards[0].animate) return;
    cards.forEach(function (card, i) {
      var from = fromRects[i], to = card.getBoundingClientRect();
      if (!from || !to.width) return;
      var dx = from.left + from.width / 2 - (to.left + to.width / 2);
      var dy = from.top + from.height / 2 - (to.top + to.height / 2);
      card.animate([
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + from.width / to.width + ',' + from.height / to.height + ') rotate(' + (i ? 7 : -7) + 'deg)' },
        { transform: 'none' }
      ], { duration: 520, easing: 'cubic-bezier(.3,.75,.2,1)' });
    });
  }

  function countUp(el, to, format, duration) {
    if (reduced()) { el.textContent = format(to); return; }
    var start = null;
    el.textContent = format(0);
    requestAnimationFrame(function step(t) {
      if (start === null) start = t;
      var p = Math.min(1, (t - start) / duration);
      el.textContent = format(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1 && el.isConnected) requestAnimationFrame(step);
    });
  }

  function confetti(host) {
    if (reduced()) return;
    var cv = document.createElement('canvas');
    cv.className = 'hg-confetti';
    cv.setAttribute('aria-hidden', 'true');
    host.appendChild(cv);
    var dpr = Math.min(2, window.devicePixelRatio || 1), W = window.innerWidth, H = window.innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    var c = cv.getContext('2d');
    c.scale(dpr, dpr);
    var colors = ['#6366f1', '#4f46e5', '#818cf8', '#c7d2fe', '#94a3b8'];
    var bits = [];
    for (var i = 0; i < 110; i++) {
      bits.push({ x: Math.random() * W, y: -20 - Math.random() * H * .45, vx: (Math.random() - .5) * 90,
        vy: 180 + Math.random() * 190, w: 5 + Math.random() * 5, a: Math.random() * 6, va: (Math.random() - .5) * 8,
        color: colors[i % colors.length] });
    }
    var t0 = null, last = null, DUR = 2800;
    requestAnimationFrame(function frame(t) {
      if (t0 === null) { t0 = last = t; }
      var dt = Math.min(.05, (t - last) / 1000); last = t;
      c.clearRect(0, 0, W, H);
      c.globalAlpha = Math.max(0, Math.min(1, (DUR - (t - t0)) / 700));
      bits.forEach(function (b) {
        b.x += b.vx * dt; b.y += b.vy * dt; b.a += b.va * dt;
        c.save(); c.translate(b.x, b.y); c.rotate(b.a);
        c.fillStyle = b.color; c.fillRect(-b.w / 2, -b.w / 4, b.w, b.w / 2);
        c.restore();
      });
      if (t - t0 < DUR && cv.isConnected) requestAnimationFrame(frame); else cv.remove();
    });
  }

  HG.fx = { reduced: reduced, tilt: tilt, resetTilt: reset, morph: morph, countUp: countUp, confetti: confetti };
})(window.HG);
