/* Sonuç paylaşımı: metin (Web Share / pano) ve 1080x1920 hikâye görseli. */
window.HG = window.HG || {};
(function (HG) {
  'use strict';
  // "26'sını", "9'unu" ... (0–30 için belirtme eki)
  var SUFFIX = ['ını','ini','sini','ünü','ünü','ini','sını','sini','ini','unu','unu','ini','sini','ünü','ünü','ini','sını','sini','ini','unu','sini','ini','sini','ünü','ünü','ini','sını','sini','ini','unu','unu'];

  function link() {
    var cfg = window.HG_CONFIG || {};
    if (cfg.shareUrl) return cfg.shareUrl;
    return /^https?:$/.test(location.protocol) ? location.href.split('#')[0] : '';
  }

  function text(r) {
    return 'AperionX Hangisi Gerçek? oyununda 30 sorudan ' + r.correct + '\'' + SUFFIX[r.correct] + ' doğru bildim!\n\n' +
      'Başarı oranım %' + r.percent + '.\nUnvanım ' + r.title + '.\n\nPeki sen kaç tanesini bilebilirsin?';
  }

  function copy(str) {
    function legacy() {
      var ta = document.createElement('textarea');
      ta.value = str; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      ta.remove();
      return ok ? Promise.resolve() : Promise.reject(new Error('copy'));
    }
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(str).catch(legacy);
    return legacy();
  }

  /* Döner: 'shared' | 'copied' | 'cancelled' | 'manual' */
  function shareText(r) {
    var url = link(), body = text(r), full = url ? body + '\n\n' + url : body;
    function fallback() { return copy(full).then(function () { return 'copied'; }, function () { return 'manual'; }); }
    if (navigator.share) {
      var data = { title: 'Hangisi Gerçek?', text: body };
      if (url) data.url = url;
      return navigator.share(data).then(function () { return 'shared'; }, function (e) {
        return e && e.name === 'AbortError' ? 'cancelled' : fallback();
      });
    }
    return fallback();
  }

  function image(src) {
    return new Promise(function (res, rej) {
      var i = new Image();
      i.onload = function () { res(i); };
      i.onerror = rej;
      i.src = src;
    });
  }

  function storyImage(r) {
    var font = "'HG Inter', Inter, Manrope, sans-serif";
    var fonts = document.fonts ? Promise.all([500, 700, 800].map(function (w) {
      return document.fonts.load(w + ' 40px "HG Inter"', 'AĞİŞığışçöü%0123').catch(function () {});
    })) : Promise.resolve();
    return Promise.all([image(HG.logos.wordmark), fonts]).then(function (a) {
      var logo = a[0], cv = document.createElement('canvas');
      cv.width = 1080; cv.height = 1920;
      var c = cv.getContext('2d');
      c.fillStyle = '#ffffff'; c.fillRect(0, 0, 1080, 1920);

      // köşelerde ince bilimsel çizgiler
      c.strokeStyle = 'rgba(99,102,241,.16)'; c.lineWidth = 3;
      [0, 60, 120].forEach(function (deg) {
        c.beginPath(); c.ellipse(1010, 300, 210, 72, deg * Math.PI / 180, 0, Math.PI * 2); c.stroke();
        c.beginPath(); c.ellipse(70, 1560, 190, 64, deg * Math.PI / 180, 0, Math.PI * 2); c.stroke();
      });

      var lw = 460, lh = lw * logo.height / logo.width;
      c.drawImage(logo, (1080 - lw) / 2, 150, lw, lh);

      c.textAlign = 'center'; c.textBaseline = 'alphabetic';
      function t(str, y, size, weight, color) {
        c.fillStyle = color;
        do { c.font = weight + ' ' + size + 'px ' + font; size -= 2; } while (c.measureText(str).width > 940);
        c.fillText(str, 540, y);
      }
      c.font = '800 104px ' + font;
      var w1 = c.measureText('Hangisi ').width, w2 = c.measureText('Gerçek?').width, x = 540 - (w1 + w2) / 2;
      c.textAlign = 'left';
      c.fillStyle = '#1e293b'; c.fillText('Hangisi ', x, 450);
      c.fillStyle = '#6366f1'; c.fillText('Gerçek?', x + w1, 450);
      c.textAlign = 'center';

      c.lineWidth = 34; c.lineCap = 'round';
      c.strokeStyle = '#e2e8f0'; c.beginPath(); c.arc(540, 830, 250, 0, Math.PI * 2); c.stroke();
      if (r.percent > 0) {
        c.strokeStyle = '#6366f1'; c.beginPath();
        c.arc(540, 830, 250, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * r.percent / 100); c.stroke();
      }
      t('%' + r.percent, 868, 150, 800, '#1e293b');
      t('başarı', 940, 40, 500, '#64748b');

      t(r.correct + ' / 30 doğru', 1232, 68, 800, '#1e293b');
      t(r.score + ' puan', 1296, 40, 500, '#64748b');
      t('UNVANIM', 1420, 30, 700, '#64748b');
      t(r.title, 1500, 70, 800, '#4f46e5');

      c.fillStyle = '#4f46e5';
      c.beginPath();
      if (c.roundRect) c.roundRect(80, 1630, 920, 170, 36); else c.rect(80, 1630, 920, 170);
      c.fill();
      t('Sen kaç tanesini bilebilirsin?', 1731, 48, 700, '#ffffff');
      return cv;
    });
  }

  HG.share = { text: text, link: link, shareText: shareText, storyImage: storyImage };
})(window.HG);
