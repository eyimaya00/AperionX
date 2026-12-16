/* Hangisi Gerçek? — oyun durumu, ekranlar ve etkileşimler. */
(function (HG) {
  'use strict';
  var root = document.getElementById('hangisi-gercek');
  if (!root) return;

  var cfg = Object.assign({ assetBase: 'assets/', homeUrl: '/', themeStorageKey: 'theme', controlsTarget: '', stageSize: 5, passCorrect: 0 }, window.HG_CONFIG);
  var TOTAL = 30, SAVE = 'hg:save:v2', BEST = 'hg:best';
  var LOGO_WORD = cfg.assetBase + 'logos/aperionx-wordmark.png';
  var LOGO_MARK = cfg.assetBase + 'logos/aperionx-mark-small.png';
  var fx = HG.fx, sound = HG.sound;
  var STAGE = TOTAL % cfg.stageSize === 0 ? cfg.stageSize : 5;   // aşama başına soru
  var STAGES = TOTAL / STAGE;
  var PASS = cfg.passCorrect >= 1 && cfg.passCorrect <= STAGE ? cfg.passCorrect : Math.ceil(STAGE * .6);   // aşama barajı

  /* Unvan, geçilen aşama sayısına göre verilir. "Deha": tüm aşamalar tekrarsız ve 30/30. */
  var TITLES = ['Meraklı Başlangıç', 'Bilim Meraklısı', 'Genç Araştırmacı', 'Bilim Dedektifi', 'Gerçek Avcısı', 'Gerçek Avcısı', 'Bilim Ustası'];
  var GENIUS = 'Gerçeğin Peşindeki Deha';
  function titleFor(passed, correct, retries) {
    if (passed >= STAGES) return correct === TOTAL && !retries ? GENIUS : TITLES[6];
    return TITLES[Math.min(5, Math.floor(passed * 6 / STAGES))];
  }

  /* ---------- Depolama ---------- */
  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  };

  /* ---------- Veri doğrulama ---------- */
  function validate(qs) {
    var errors = [];
    if (!Array.isArray(qs)) return ['questions.js yüklenemedi.'];
    var ids = new Set(), texts = new Set();
    qs.forEach(function (q) {
      var tag = 'Soru ' + q.id + ': ';
      ids.add(q.id);
      if (!q.category) errors.push(tag + 'kategori yok.');
      if (!Array.isArray(q.options) || q.options.length !== 2) { errors.push(tag + 'tam olarak iki seçenek olmalı.'); return; }
      if (q.options.filter(function (o) { return o.isCorrect === true; }).length !== 1) errors.push(tag + 'yalnızca bir doğru bilgi olmalı.');
      if (q.options[0].id === q.options[1].id) errors.push(tag + 'seçenek kimlikleri aynı.');
      q.options.forEach(function (o) { if (!o.text) errors.push(tag + 'boş seçenek.'); texts.add(o.text); });
      if (!q.explanation) errors.push(tag + 'açıklama yok.');
    });
    if (qs.length !== TOTAL || ids.size !== TOTAL || texts.size !== TOTAL * 2) errors.push('Toplam 30 benzersiz soru bulunmalı.');
    return errors;
  }

  /* ---------- İkonlar ---------- */
  function icon(d, size) {
    return '<svg width="' + (size || 20) + '" height="' + (size || 20) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + d + '</svg>';
  }
  var I = {
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.2-2.5 3.8"/><path d="M12 17.2h.01"/>',
    soundOn: '<path d="M11 5 6.5 9H3v6h3.5L11 19z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
    soundOff: '<path d="M11 5 6.5 9H3v6h3.5L11 19z"/><path d="m16 9.5 5 5m0-5-5 5"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    cross: '<path d="m6 6 12 12M18 6 6 18"/>',
    select: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/>',
    exit: '<path d="M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9"/>',
    chev: '<path d="m6 9 6 6 6-6"/>',
    trophy: '<path d="M8 4h8v6a4 4 0 0 1-8 0zM8 6H4.5a3.5 3.5 0 0 0 3.7 4M16 6h3.5a3.5 3.5 0 0 1-3.7 4M12 14v4M8.5 20h7"/>'
  };

  function back(cls) {
    return '<span class="hg-back ' + (cls || '') + '"><span class="hg-back__frame"></span><span class="hg-back__seal"><img src="' + LOGO_MARK + '" alt="" width="52" height="54"></span></span>';
  }

  function helix() {
    var a = '', b = '', r = '';
    for (var y = 0; y <= 320; y += 5) {
      var x = 40 + 30 * Math.sin(y / 30);
      a += (y ? 'L' : 'M') + x.toFixed(1) + ' ' + y;
      b += (y ? 'L' : 'M') + (80 - x).toFixed(1) + ' ' + y;
      if (y % 20 === 0) r += 'M' + x.toFixed(1) + ' ' + y + 'H' + (80 - x).toFixed(1);
    }
    return '<svg class="d1" viewBox="0 0 80 320" fill="none" stroke="currentColor" stroke-width="1.2"><path d="' + a + b + r + '"/></svg>';
  }
  var DECO = '<div class="hg-deco" aria-hidden="true">' + helix() +
    '<svg class="d2" viewBox="0 0 200 200" fill="none" stroke="currentColor"><ellipse cx="100" cy="100" rx="90" ry="34"/><ellipse cx="100" cy="100" rx="90" ry="34" transform="rotate(60 100 100)"/><ellipse cx="100" cy="100" rx="90" ry="34" transform="rotate(120 100 100)"/><circle cx="100" cy="100" r="7" fill="currentColor"/><circle cx="190" cy="100" r="4" fill="currentColor"/></svg>' +
    '<svg class="d3" viewBox="0 0 180 140" fill="none" stroke="currentColor"><path d="M20 70l26-15 26 15v30l-26 15-26-15zM72 70l28-16 28 16M100 54V22M128 70l30-10M128 70v34"/><g fill="currentColor"><circle cx="100" cy="22" r="5"/><circle cx="158" cy="60" r="5"/><circle cx="128" cy="104" r="4"/><circle cx="20" cy="70" r="3"/></g></svg>' +
    '<svg class="d4" viewBox="0 0 130 130" fill="currentColor"><circle cx="20" cy="30" r="3"/><circle cx="70" cy="12" r="2"/><circle cx="108" cy="54" r="4"/><circle cx="52" cy="74" r="2"/><circle cx="90" cy="108" r="3"/><path d="M20 30 70 12l38 42-56 20 38 34" fill="none" stroke="currentColor"/></svg></div>';

  /* ---------- İskelet ---------- */
  var controlsHost = cfg.controlsTarget ? document.querySelector(cfg.controlsTarget) : null;
  var controls = document.createElement('div');
  controls.className = 'hg-controls';
  controls.innerHTML =
    '<button type="button" class="hg-textbtn" data-act="howto" aria-label="Nasıl oynanır?">' + icon(I.help) + '<span>Nasıl Oynanır?</span></button>' +
    '<button type="button" class="hg-iconbtn" data-act="sound"></button>' +
    '<button type="button" class="hg-iconbtn" data-act="theme"></button>';

  root.innerHTML =
    (controlsHost ? '' : '<header class="hg-header"><div class="hg-header__in"><a class="hg-logo" data-act="home" href="' + cfg.homeUrl + '" aria-label="AperionX ana sayfa">' +
      '<img class="hg-logo__word" src="' + LOGO_WORD + '" alt="AperionX" width="138" height="40"><img class="hg-logo__mark" src="' + LOGO_MARK + '" alt="AperionX" width="34" height="35"></a></div></header>') +
    DECO + '<main class="hg-main"></main><div class="hg-sr" aria-live="polite" aria-atomic="true"></div>';
  if (cfg.controlsTarget && !controlsHost) console.warn('HG: controlsTarget bulunamadı:', cfg.controlsTarget);
  (controlsHost || root.querySelector('.hg-header__in')).appendChild(controls);

  var main = root.querySelector('main');
  var live = root.querySelector('[aria-live]');

  function announce(msg) {
    live.textContent = '';
    setTimeout(function () { live.textContent = msg; }, 60);
  }

  /* ---------- Tema ve ses ---------- */
  var html = document.documentElement;
  function isDark() { return html.getAttribute('data-theme') === 'dark'; }
  function paintControls() {
    var t = controls.querySelector('[data-act="theme"]'), s = controls.querySelector('[data-act="sound"]');
    t.innerHTML = icon(isDark() ? I.sun : I.moon);
    t.setAttribute('aria-label', isDark() ? 'Açık temaya geç' : 'Koyu temaya geç');
    s.innerHTML = icon(sound.enabled ? I.soundOn : I.soundOff);
    s.setAttribute('aria-label', sound.enabled ? 'Sesi kapat' : 'Sesi aç');
    s.setAttribute('aria-pressed', String(sound.enabled));
  }
  function toggleTheme() {
    var next = isDark() ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
    try { localStorage.setItem(cfg.themeStorageKey, next); } catch (e) {}
  }
  new MutationObserver(paintControls).observe(html, { attributes: true, attributeFilter: ['data-theme'] });
  window.addEventListener('storage', function (e) {
    if (e.key === cfg.themeStorageKey && (e.newValue === 'dark' || e.newValue === 'light')) html.setAttribute('data-theme', e.newValue);
  });

  /* ---------- Oyun durumu ---------- */
  var byId = new Map();
  var state = null;           // { order, swap, answers, finished, prevBest, newRecord }
  var view = 'intro';
  var phase = 'idle';         // dealing | ready | revealing | answered
  var round = 0;              // bekleyen zamanlayıcıları geçersiz kılar
  var timers = [];

  function later(fn, ms) {
    var r = round;
    timers.push(setTimeout(function () { if (r === round) fn(); }, fx.reduced() ? Math.min(ms, 30) : ms));
  }
  function newRound() { round++; timers.forEach(clearTimeout); timers = []; }

  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function options(index) {
    var q = byId.get(state.order[index]);
    return state.swap[index] ? [q.options[1], q.options[0]] : [q.options[0], q.options[1]];
  }
  function chosenOption(index) {
    return byId.get(state.order[index]).options.find(function (o) { return o.id === state.answers[index]; });
  }
  function stats() {
    var correct = 0, wrong = 0, run = 0, longest = 0;
    state.answers.forEach(function (_, i) {
      if ((state.breaks || []).indexOf(i) > -1) run = 0;    // tekrar denemesi seriyi sıfırlar
      if (chosenOption(i).isCorrect) { correct++; run++; longest = Math.max(longest, run); }
      else { wrong++; run = 0; }
    });
    var passed = 0;
    for (var n = 0; (n + 1) * STAGE <= state.answers.length; n++) if (stageCorrect(n) >= PASS) passed++;
    return { correct: correct, wrong: wrong, streak: run, longest: longest, score: correct * 100, percent: Math.round(correct / TOTAL * 100),
      passed: passed, title: titleFor(passed, correct, state.retries) };
  }
  function stageCorrect(n) {
    var c = 0;
    for (var i = n * STAGE; i < (n + 1) * STAGE; i++) if (chosenOption(i).isCorrect) c++;
    return c;
  }
  function save() { store.set(SAVE, state); }
  function bestScore() { var b = store.get(BEST); return typeof b === 'number' && b >= 0 && b <= TOTAL * 100 ? b : null; }

  function loadSave() {
    var s = store.get(SAVE);
    var ok = s && Array.isArray(s.order) && s.order.length === TOTAL && new Set(s.order).size === TOTAL &&
      s.order.every(function (id) { return byId.has(id); }) && Array.isArray(s.swap) && s.swap.length === TOTAL &&
      Array.isArray(s.answers) && s.answers.length <= TOTAL &&
      s.answers.every(function (a, i) { return byId.get(s.order[i]).options.some(function (o) { return o.id === a; }); });
    return ok ? s : null;
  }

  function newGame() {
    state = {
      order: shuffle(Array.from(byId.keys())),
      swap: Array.from({ length: TOTAL }, function () { return Math.random() < .5; }),
      answers: [], retries: 0, breaks: [], finished: false, newRecord: false
    };
    save();
  }

  function inProgress() { return !!state && !state.finished && state.answers.length > 0; }

  /* ---------- Ekranlar ---------- */
  function show(name, markup) {
    newRound();
    root.querySelectorAll('.hg-confetti').forEach(function (c) { c.remove(); });
    view = name; phase = 'idle';
    main.innerHTML = markup;
  }
  function focusHeading() {
    var h = main.querySelector('h1, h2');
    if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
  }
  function scrollTop() {
    var y = root.getBoundingClientRect().top + window.scrollY;
    if (window.scrollY > y) window.scrollTo({ top: y, behavior: fx.reduced() ? 'auto' : 'smooth' });
  }

  function showIntro() {
    state = loadSave();
    var resume = state && !state.finished && state.answers.length > 0;
    var best = bestScore();
    show('intro',
      '<section class="hg-screen hg-intro">' +
      '<p class="hg-eyebrow">APERIONX BİLİM OYUNLARI</p>' +
      '<h1>Hangisi <em>Gerçek?</em></h1>' +
      '<p class="hg-intro__lead"><span>İki şaşırtıcı bilgi, yalnızca bir gerçek.</span><span>Bilimsel sezgilerine ne kadar güveniyorsun?</span></p>' +
      '<div class="hg-deck" aria-hidden="true"><div class="hg-deck__card">' + back() + '</div><div class="hg-deck__card">' + back() + '</div></div>' +
      '<p class="hg-facts"><span>' + STAGES + ' Aşama</span><i>•</i><span>Aşama başı ' + STAGE + ' Soru</span><i>•</i><span>Baraj ' + PASS + ' Doğru</span></p>' +
      (resume ? '<p class="hg-resume-note">Yarım kalan oyunun var: Aşama ' + (Math.floor((state.answers.length - (state.pending ? 1 : 0)) / STAGE) + 1) + ' / ' + STAGES + ', ' + state.answers.length + ' soru yanıtlandı, ' + stats().score + ' puan. Unvanın: ' + stats().title + '.</p>' : '') +
      '<div class="hg-actions">' + (resume
        ? '<button type="button" class="hg-btn hg-btn--primary hg-btn--lg" data-act="resume">Devam Et ' + icon(I.arrow) + '</button><button type="button" class="hg-btn hg-btn--lg" data-act="ask-new">Yeni Oyun</button>'
        : '<button type="button" class="hg-btn hg-btn--primary hg-btn--lg" data-act="start">Oyuna Başla ' + icon(I.arrow) + '</button>') + '</div>' +
      '<button type="button" class="hg-link" data-act="howto">Nasıl oynanır?</button>' +
      (state && state.finished ? '<button type="button" class="hg-link" data-act="results">Son sonucumu gör</button>' : '') +
      (best !== null ? '<p class="hg-best">' + icon(I.trophy, 16) + ' En yüksek skorun: <strong>' + best + ' puan</strong></p>' : '') +
      '</section>');
  }

  function deckRects() {
    var d = main.querySelectorAll('.hg-deck__card');
    return d.length === 2 ? Array.from(d, function (el) { return el.getBoundingClientRect(); }) : null;
  }

  function cardMarkup(i) {
    var letter = 'AB'[i];
    return '<button type="button" class="hg-card" data-card="' + i + '" disabled>' +
      '<span class="hg-card__tilt"><span class="hg-card__inner">' +
      '<span class="hg-card__face hg-back" aria-hidden="true"><span class="hg-back__frame"></span><span class="hg-back__seal"><img src="' + LOGO_MARK + '" alt="" width="52" height="54"></span></span>' +
      '<span class="hg-card__face hg-card__front">' +
      '<span class="hg-card__top"><span class="hg-card__letter">' + letter + '</span><img class="hg-card__wm" src="' + LOGO_MARK + '" alt="" width="30" height="31"></span>' +
      '<span class="hg-card__text"></span>' +
      '<span class="hg-card__foot"><span class="hg-card__pick">' + icon(I.select, 16) + 'Bu kartı seç</span></span>' +
      '</span></span></span></button>';
  }

  function showGame(fromRects) {
    show('game',
      '<section class="hg-screen hg-game">' +
      '<div class="hg-status">' +
      '<p class="hg-status__q"></p>' +
      '<div class="hg-progress" role="progressbar" aria-label="İlerleme" aria-valuemin="0" aria-valuemax="' + STAGE + '"><i></i></div>' +
      '<p class="hg-status__score">Puan: <span></span></p>' +
      '<div class="hg-substatus"><p class="hg-counts"><span>✓ <b data-c></b> Doğru</span><span>× <b data-w></b> Yanlış</span></p>' +
      '<button type="button" class="hg-exit" data-act="exit">' + icon(I.exit, 16) + 'Oyundan çık</button></div>' +
      '</div>' +
      '<div class="hg-head"><div class="hg-chips"></div><h2>Hangisi gerçek?</h2><p>Doğru olduğunu düşündüğün kartı seç.</p></div>' +
      '<div class="hg-cards">' + cardMarkup(0) + cardMarkup(1) + '<span class="hg-or" aria-hidden="true">veya</span></div>' +
      '<div class="hg-slot"></div></section>');
    if (fromRects) main.querySelector('.hg-screen').style.animation = 'none';
    main.querySelectorAll('.hg-card').forEach(fx.tilt);
    loadQuestion(fromRects);
  }

  function updateStatus() {
    var s = stats(), answered = state.answers.length;
    var current = phase === 'answered' || phase === 'revealing' ? answered : answered + 1;
    var stage = Math.ceil(current / STAGE), before = (stage - 1) * STAGE;
    main.querySelector('.hg-status__q').textContent = 'AŞAMA ' + stage + ' / ' + STAGES + ' · SORU ' + (current - before) + ' / ' + STAGE;
    main.querySelector('.hg-progress i').style.transform = 'scaleX(' + (answered - before) / STAGE + ')';
    main.querySelector('.hg-progress').setAttribute('aria-valuenow', answered - before);
    main.querySelector('.hg-status__score span').textContent = s.score;
    main.querySelector('[data-c]').textContent = s.correct;
    main.querySelector('[data-w]').textContent = s.wrong;
    var chips = main.querySelector('.hg-chips'), old = chips.querySelector('.hg-chip--streak');
    if (old) old.remove();
    if (s.streak >= 3) {
      var el = document.createElement('span');
      el.className = 'hg-chip hg-chip--streak';
      el.textContent = s.streak === 5 ? '5 soruluk doğru serisi!' : s.streak + ' doğru üst üste!';
      chips.appendChild(el);
    }
  }

  /* Geçerli soruyu yükler. Yanıtlanmışsa (yenileme sonrası) sonucu doğrudan gösterir. */
  function loadQuestion(fromRects) {
    newRound();
    // Son yanıt verilmiş ama "Sonraki" denmemişse o soruda kal.
    var index = state.pending ? state.answers.length - 1 : state.answers.length;
    var restored = !!state.pending;
    var q = byId.get(state.order[index]), opts = options(index);
    phase = restored ? 'answered' : 'dealing';

    main.querySelector('.hg-slot').innerHTML = '';
    main.querySelector('.hg-chips').innerHTML = '<span class="hg-chip hg-chip--cat">' + q.category + '</span>';
    var cards = Array.from(main.querySelectorAll('.hg-card'));
    cards.forEach(function (card, i) {
      card.className = 'hg-card';
      card.disabled = true;
      card.removeAttribute('aria-disabled');
      card.setAttribute('aria-label', 'ABc'[i] + ' kartı kapalı');
      fx.resetTilt(card);
      card.querySelectorAll('.hg-mark').forEach(function (m) { m.remove(); });
      card.querySelector('.hg-card__text').textContent = opts[i].text;
      card.querySelector('.hg-card__foot').innerHTML = '<span class="hg-card__pick">' + icon(I.select, 16) + 'Bu kartı seç</span>';
    });
    updateStatus();

    if (restored) {
      cards.forEach(function (c) { c.classList.add('is-open', 'is-ready'); c.disabled = false; });
      reveal(index, true);
      return;
    }
    if (fromRects) fx.morph(fromRects, cards);
    var lead = fromRects ? 560 : state.answers.length % STAGE ? 160 : 300;
    cards.forEach(function (card, i) {
      later(function () { card.classList.add('is-open'); sound.play('flip'); }, lead + i * 110);
    });
    later(function () {
      phase = 'ready';
      cards.forEach(function (card, i) {
        card.disabled = false;
        card.classList.add('is-ready');
        card.setAttribute('aria-label', 'AB'[i] + ' kartı: ' + opts[i].text + ' Seçmek için Enter veya ' + 'AB'[i] + ' tuşu.');
      });
      announce('Soru ' + (index + 1) + ', ' + q.category + '. A: ' + opts[0].text + ' B: ' + opts[1].text);
    }, lead + 110 + 590);
  }

  function choose(i) {
    if (view !== 'game' || phase !== 'ready') return;   // çift tıklama / erken seçim koruması
    phase = 'revealing';
    var index = state.answers.length;
    state.answers.push(options(index)[i].id);
    state.pending = true;
    save();                                             // yanıt hemen kilitlenir
    var card = main.querySelectorAll('.hg-card')[i];
    fx.resetTilt(card);
    card.classList.add('is-selected');
    main.querySelectorAll('.hg-card').forEach(function (c) { c.setAttribute('aria-disabled', 'true'); });
    sound.play('select');
    later(function () { phase = 'answered'; reveal(index, false); }, 300);
  }

  function reveal(index, restored) {
    var opts = options(index), chosen = state.answers[index], ok = chosenOption(index).isCorrect;
    var q = byId.get(state.order[index]), last = index === TOTAL - 1;
    main.querySelectorAll('.hg-card').forEach(function (card, i) {
      var o = opts[i], mine = o.id === chosen;
      card.classList.remove('is-selected');
      card.classList.add('is-done');
      if (mine) card.classList.add('is-selected');
      if (o.isCorrect) card.classList.add('is-correct');
      else if (mine) card.classList.add('is-wrong', 'is-shake');
      card.setAttribute('aria-disabled', 'true');
      var verdict = o.isCorrect ? 'Doğru cevap' : 'Yanlış bilgi';
      card.setAttribute('aria-label', 'AB'[i] + ' kartı: ' + o.text + ' ' + verdict + (mine ? ', senin seçimin.' : '.'));
      card.querySelector('.hg-card__foot').innerHTML =
        '<span class="hg-tag hg-tag--' + (o.isCorrect ? 'ok' : 'no') + '">' + icon(o.isCorrect ? I.check : I.cross, 14) + verdict + '</span>' +
        (mine ? '<span class="hg-tag">Senin seçimin</span>' : '');
      if (o.isCorrect || mine) {
        card.querySelector('.hg-card__front').insertAdjacentHTML('beforeend',
          '<svg class="hg-mark hg-mark--' + (o.isCorrect ? 'ok' : 'no') + '" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="23"/><path d="' +
          (o.isCorrect ? 'm15 27 8 8 15-17' : 'm18 18 16 16M34 18 18 34') + '"/></svg>');
      }
    });
    updateStatus();

    var slot = main.querySelector('.hg-slot');
    slot.innerHTML =
      '<div class="hg-explain"><div><h3 class="' + (ok ? 'is-ok' : 'is-no') + '">' + (ok ? 'Doğru bildin!' : 'Bu kez olmadı!') + '</h3>' +
      '<p class="hg-explain__label">İşin bilimi</p><p class="hg-explain__text"></p></div>' +
      '<div><button type="button" class="hg-btn hg-btn--primary" data-act="next">' + (last && stageCorrect(STAGES - 1) >= PASS ? 'Sonuçları Gör ' : (index + 1) % STAGE === 0 ? 'Aşamayı Bitir ' : 'Sonraki Soru ') + icon(I.arrow) + '</button>' +
      '<p class="hg-explain__hint">Enter ↵</p></div></div>';
    slot.querySelector('.hg-explain__text').textContent = q.explanation;

    var s = stats();
    if (!restored) {
      sound.play(ok ? 'correct' : 'wrong');
      if (ok) {
        var f = document.createElement('span');
        f.className = 'hg-float';
        f.textContent = '+100';
        main.querySelector('.hg-status__score').appendChild(f);
        later(function () { f.remove(); }, 1300);
      }
    }
    announce((ok ? 'Doğru bildin! 100 puan kazandın.' : 'Bu kez olmadı.') + ' Puan: ' + s.score + '. İşin bilimi: ' + q.explanation);
    later(function () {
      var btn = slot.querySelector('[data-act="next"]');
      if (!btn || document.querySelector('.hg-overlay')) return;
      btn.focus({ preventScroll: true });
      var panel = slot.firstElementChild;
      if (panel.getBoundingClientRect().bottom > window.innerHeight) panel.scrollIntoView({ block: 'nearest', behavior: fx.reduced() ? 'auto' : 'smooth' });
    }, restored ? 0 : 420);
  }

  function next() {
    if (view !== 'game' || phase !== 'answered') return;
    phase = 'dealing';
    state.pending = false;
    if (state.answers.length % STAGE === 0) {
      if (state.answers.length >= TOTAL && stageCorrect(STAGES - 1) >= PASS) { finish(); return; }
      state.stageBreak = true; save(); showStage(); return;
    }
    save();
    var cards = main.querySelectorAll('.hg-card');
    cards.forEach(function (c) {
      c.disabled = true;
      c.classList.remove('is-open', 'is-ready', 'is-shake', 'is-selected');
    });
    main.querySelector('.hg-slot').innerHTML = '';
    newRound();
    scrollTop();
    later(function () { loadQuestion(); }, 580);        // kartlar kapandıktan sonra yeni metin
  }

  /* Aşama sonu: baraj geçildiyse yeni unvan, geçilemediyse tekrar. */
  function showStage() {
    var done = state.answers.length / STAGE, s = stats(), correct = stageCorrect(done - 1), ok = correct >= PASS;
    var map = '';
    for (var k = 1; k <= STAGES; k++) {
      var cleared = k < done || (k === done && ok), current = ok ? k === done + 1 : k === done;
      map += '<li class="' + (cleared ? 'is-done' : current ? 'is-next' : '') + '">' + (cleared ? icon(I.check, 16) : k) +
        '<span class="hg-sr">. aşama' + (cleared ? ' geçildi' : '') + '</span></li>';
    }
    var promoted = ok && s.title !== titleFor(s.passed - 1, 0, 1);
    show('stage',
      '<section class="hg-screen hg-intro hg-stage">' +
      '<p class="hg-eyebrow">AŞAMA ' + done + ' / ' + STAGES + '</p>' +
      '<h2>' + (ok ? done + '. aşamayı geçtin!' : 'Bu aşamayı geçemedin') + '</h2>' +
      '<ol class="hg-map">' + map + '</ol>' +
      '<p class="hg-stage__score">' + correct + ' / ' + STAGE + ' doğru</p>' +
      '<p class="hg-stage__total">' + (ok
        ? 'Bu aşamada ' + correct * 100 + ' puan · Toplam ' + s.score + ' puan'
        : 'Geçmek için en az ' + PASS + ' doğru gerekiyor.') + '</p>' +
      '<p class="hg-stage__rank">' + (promoted ? 'Yeni unvanın' : 'Unvanın') + '<strong>' + s.title + '</strong></p>' +
      '<div class="hg-actions">' + (ok
        ? '<button type="button" class="hg-btn hg-btn--primary hg-btn--lg" data-act="nextStage">' + (done + 1) + '. Aşamaya Geç ' + icon(I.arrow) + '</button>'
        : '<button type="button" class="hg-btn hg-btn--primary hg-btn--lg" data-act="retry">Aşamayı Tekrar Dene ' + icon(I.arrow) + '</button>') +
      '<button type="button" class="hg-btn hg-btn--lg" data-act="pause">Mola Ver</button></div>' +
      '<p class="hg-stage__note">' + (ok ? 'İlerlemen kaydedildi; istediğin zaman kaldığın yerden devam edebilirsin.'
        : 'Aynı sorular farklı sırayla gelir. Bu denemenin puanı sayılmaz.') + '</p>' +
      '</section>');
    window.scrollTo(0, 0);
    main.querySelector('.hg-btn--primary').focus({ preventScroll: true });
    if (ok) sound.play('finish');
    announce((ok ? done + '. aşamayı geçtin. ' : 'Bu aşamayı geçemedin. ') + correct + ' doğru. Unvanın: ' + s.title);
  }

  /* Başarısız aşamanın cevaplarını siler; soruları ve kart yerlerini yeniden karıştırır. */
  function retryStage() {
    var from = state.answers.length - STAGE;
    state.answers.length = from;
    Array.prototype.splice.apply(state.order, [from, STAGE].concat(shuffle(state.order.slice(from, from + STAGE))));
    for (var i = from; i < from + STAGE; i++) state.swap[i] = Math.random() < .5;
    state.retries++;
    state.breaks.push(from);
    state.stageBreak = false;
    save(); showGame(); focusHeading();
  }

  function finish() {
    var s = stats(), prev = bestScore();
    state.finished = true;
    state.newRecord = prev !== null && s.score > prev;
    if (prev === null || s.score > prev) store.set(BEST, s.score);
    save();
    showResults(true);
  }

  function showResults(celebrate) {
    var s = stats(), best = bestScore();
    var msg = s.title === GENIUS ? 'Kusursuz bir tur: tüm aşamaları ilk denemede, 30 doğruyla geçtin.'
      : state.retries ? 'Tüm aşamaları ' + state.retries + ' tekrar denemesiyle geçtin. Vazgeçmemek de bilimin bir parçası.'
      : 'Tüm aşamaları ilk denemede geçtin. Deha unvanı için 30 sorunun tamamını doğru bil.';
    var R = 82, C = 2 * Math.PI * R;
    show('results',
      '<section class="hg-screen hg-result">' +
      '<img src="' + LOGO_WORD + '" alt="AperionX" width="128" height="37">' +
      '<h1>Gerçekleri keşfettin!</h1>' +
      '<div class="hg-ring" role="img" aria-label="Başarı yüzdesi ' + s.percent + '"><svg viewBox="0 0 188 188"><circle class="bg" cx="94" cy="94" r="' + R + '"/>' +
      (s.percent ? '<circle class="fg" cx="94" cy="94" r="' + R + '" stroke-dasharray="' + C + '" stroke-dashoffset="' + C * (1 - s.percent / 100) + '"/>' : '') +
      '</svg><b aria-hidden="true">%' + s.percent + '</b></div>' +
      '<p class="hg-result__points">' + s.score + ' / 3000 Puan</p>' +
      '<p class="hg-result__title">' + s.title + '</p><p class="hg-result__msg">' + msg + '</p>' +
      (state.newRecord ? '<p class="hg-record">' + icon(I.trophy, 16) + 'Yeni Rekor!</p>' : '') +
      '<dl class="hg-stats">' + [
        ['Toplam puan', s.score], ['Doğru cevap', s.correct], ['Yanlış cevap', s.wrong],
        ['Başarı yüzdesi', '%' + s.percent], ['En uzun doğru serisi', s.longest], ['Kişisel en yüksek skor', best === null ? s.score : best]
      ].map(function (r) { return '<div><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>'; }).join('') + '</dl>' +
      '<div class="hg-result__actions">' +
      '<button type="button" class="hg-btn hg-btn--primary" data-act="start">Tekrar Oyna</button>' +
      '<button type="button" class="hg-btn" data-act="review">Cevaplarımı İncele</button>' +
      '<button type="button" class="hg-btn" data-act="share">Sonucumu Paylaş</button>' +
      '<button type="button" class="hg-btn" data-act="home">AperionX\'e Dön</button></div>' +
      '<button type="button" class="hg-link" data-act="story">Instagram hikâyesi görseli oluştur</button>' +
      '</section>');
    window.scrollTo(0, 0);
    focusHeading();
    if (celebrate) {
      sound.play('finish');
      var fg = main.querySelector('.hg-ring .fg');
      if (fg && fg.animate && !fx.reduced()) fg.animate([{ strokeDashoffset: C }, { strokeDashoffset: C * (1 - s.percent / 100) }], { duration: 1300, easing: 'cubic-bezier(.3,.7,.2,1)' });
      fx.countUp(main.querySelector('.hg-ring b'), s.percent, function (v) { return '%' + v; }, 1300);
      if (s.correct >= 21) fx.confetti(root);
    }
    announce('Oyun tamamlandı. ' + s.correct + ' doğru, ' + s.score + ' puan. Unvanın: ' + s.title);
  }

  function showReview() {
    var s = stats();
    var items = state.answers.map(function (_, i) {
      var q = byId.get(state.order[i]), mine = chosenOption(i), right = q.options.find(function (o) { return o.isCorrect; });
      var ok = mine.isCorrect;
      return '<article class="hg-item" data-ok="' + ok + '"><h3><button type="button" class="hg-item__head" data-act="toggle" aria-expanded="false" aria-controls="hg-b' + i + '">' +
        '<span class="hg-item__n">' + String(i + 1).padStart(2, '0') + '</span><span class="hg-item__cat">' + q.category + '</span>' +
        '<span class="hg-tag hg-tag--' + (ok ? 'ok' : 'no') + '">' + icon(ok ? I.check : I.cross, 14) + '<span>' + (ok ? 'Doğru' : 'Yanlış') + '</span><b class="hg-sr">' + (ok ? 'Doğru cevapladın' : 'Yanlış cevapladın') + '</b></span>' +
        '<span class="hg-item__chev">' + icon(I.chev, 18) + '</span></button></h3>' +
        '<div class="hg-item__body" id="hg-b' + i + '" hidden>' +
        '<div class="hg-row hg-row--' + (ok ? 'ok' : 'no') + '"><small>Senin seçtiğin bilgi</small><p>' + mine.text + '</p></div>' +
        '<div class="hg-row hg-row--ok"><small>Doğru bilgi</small><p>' + right.text + '</p></div>' +
        '<div class="hg-row"><small>İşin bilimi</small><p>' + q.explanation + '</p></div></div></article>';
    }).join('');
    show('review',
      '<section class="hg-screen hg-review"><h1>Cevaplarım</h1>' +
      '<div class="hg-filters" role="group" aria-label="Filtre">' +
      [['all', 'Tümü', TOTAL], ['true', 'Doğru cevaplarım', s.correct], ['false', 'Yanlış cevaplarım', s.wrong]].map(function (f, i) {
        return '<button type="button" class="hg-filter" data-act="filter" data-f="' + f[0] + '" aria-pressed="' + !i + '">' + f[1] + ' (' + f[2] + ')</button>';
      }).join('') + '</div><div>' + items + '</div><p class="hg-empty" hidden>Bu filtrede gösterilecek soru yok.</p>' +
      '<div class="hg-actions"><button type="button" class="hg-btn" data-act="results">Sonuçlara Dön</button><button type="button" class="hg-btn hg-btn--primary" data-act="start">Tekrar Oyna</button></div></section>');
    window.scrollTo(0, 0);
    focusHeading();
  }

  function filter(btn) {
    var f = btn.dataset.f, shown = 0;
    main.querySelectorAll('.hg-filter').forEach(function (b) { b.setAttribute('aria-pressed', String(b === btn)); });
    main.querySelectorAll('.hg-item').forEach(function (it) {
      it.hidden = f !== 'all' && it.dataset.ok !== f;
      if (!it.hidden) shown++;
    });
    main.querySelector('.hg-empty').hidden = shown > 0;
  }

  /* ---------- Pencereler ---------- */
  var modal = null;
  function openModal(title, body, onAction) {
    closeModal();
    var opener = document.activeElement;
    var el = document.createElement('div');
    el.className = 'hg-overlay';
    el.innerHTML = '<div class="hg-modal" role="dialog" aria-modal="true" aria-labelledby="hg-mt"><h2 id="hg-mt">' + title + '</h2>' +
      '<button type="button" class="hg-iconbtn hg-modal__x" data-m="close" aria-label="Kapat">' + icon(I.cross) + '</button>' + body + '</div>';
    var down = null;
    el.addEventListener('pointerdown', function (e) { down = e.target; });
    el.addEventListener('click', function (e) {
      if (e.target === el && down === el) return closeModal();
      var b = e.target.closest('[data-m]');
      if (!b) return;
      if (b.dataset.m === 'close') closeModal(); else if (onAction) onAction(b.dataset.m);
    });
    root.appendChild(el);
    var siblings = Array.from(root.children).filter(function (c) { return c !== el; });
    siblings.forEach(function (c) { c.inert = true; });
    modal = { el: el, opener: opener, siblings: siblings, overflow: html.style.overflow };
    html.style.overflow = 'hidden';
    (el.querySelector('[data-focus]') || el.querySelector('.hg-modal__x')).focus();
  }
  function closeModal() {
    if (!modal) return;
    var m = modal; modal = null;
    m.siblings.forEach(function (c) { c.inert = false; });
    m.el.remove();
    html.style.overflow = m.overflow;
    if (m.opener && m.opener.isConnected && m.opener.focus) m.opener.focus({ preventScroll: true });
  }
  function toast(msg) {
    var old = root.querySelector('.hg-toast');
    if (old) old.remove();
    var t = document.createElement('div');
    t.className = 'hg-toast';
    t.textContent = msg;
    root.appendChild(t);
    announce(msg);
    setTimeout(function () { t.remove(); }, 3200);
  }

  function howTo() {
    openModal('Nasıl Oynanır?',
      '<ol class="hg-steps">' + [
        ['Kartları oku.', 'Oyun ' + STAGES + ' aşamadan oluşur; her aşamada ' + STAGE + ' soru var. Her turda karşına iki şaşırtıcı bilimsel bilgi çıkacak.'],
        ['Gerçeği seç.', 'Doğru olduğunu düşündüğün karta tıkla.'],
        ['Cevabı keşfet.', 'Seçiminin ardından bilimsel açıklamayı incele.'],
        ['Skorunu yükselt.', 'Her doğru cevapla 100 puan kazan. Aşamayı geçmek için en az ' + PASS + ' doğru gerekir; geçtikçe unvanın yükselir.']
      ].map(function (s, i) { return '<li><b>0' + (i + 1) + '</b><div><strong>' + s[0] + '</strong><span>' + s[1] + '</span></div></li>'; }).join('') +
      '</ol><div class="hg-actions"><button type="button" class="hg-btn hg-btn--primary" data-m="close" data-focus>Anladım</button></div>');
  }

  function confirmBox(title, msg, yes, onYes) {
    openModal(title, '<p class="hg-modal__p">' + msg + '</p><div class="hg-actions"><button type="button" class="hg-btn" data-m="close" data-focus>Vazgeç</button><button type="button" class="hg-btn hg-btn--primary" data-m="yes">' + yes + '</button></div>',
      function () { closeModal(); onYes(); });
  }

  function leaveMessage() {
    return store.set('hg:probe', 1)
      ? 'İlerlemen bu tarayıcıda saklanır ve daha sonra “Devam Et” ile sürdürebilirsin.'
      : 'Tarayıcın kayıt tutmaya izin vermiyor; çıkarsan ilerlemen kaybolacak.';
  }

  var leaving = false;
  function goHome() {
    var go = function () {
      if (location.protocol === 'file:' && cfg.homeUrl === '/') { showIntro(); toast('Ana sayfa bağlantısı siteye eklenince çalışır.'); return; }
      leaving = true;
      location.assign(cfg.homeUrl);
    };
    if (view === 'game' && inProgress()) confirmBox('Oyundan ayrılıyorsun', leaveMessage(), 'Ayrıl', go); else go();
  }

  function share() {
    var s = stats();
    HG.share.shareText(s).then(function (how) {
      if (how === 'copied') toast(HG.share.link() ? 'Sonuç metni ve bağlantı panoya kopyalandı.' : 'Sonuç metni panoya kopyalandı.');
      if (how === 'manual') {
        openModal('Sonucunu kopyala', '<textarea class="hg-copybox" readonly aria-label="Paylaşım metni" data-focus></textarea><div class="hg-actions"><button type="button" class="hg-btn hg-btn--primary" data-m="close">Kapat</button></div>');
        var box = modal.el.querySelector('textarea');
        box.value = HG.share.text(s) + (HG.share.link() ? '\n\n' + HG.share.link() : '');
        box.select();
      }
    });
  }

  var busy = false;
  function story() {
    if (busy) return;
    busy = true;
    HG.share.storyImage(stats()).then(function (cv) {
      cv.toBlob(function (blob) {
        busy = false;
        if (!blob) return toast('Görsel oluşturulamadı.');
        var name = 'aperionx-hangisi-gercek.png', file = null, canShare = false;
        try {
          file = new File([blob], name, { type: 'image/png' });
          canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
        } catch (e) {}
        var url = cv.toDataURL('image/png');
        openModal('Hikâye görselin hazır',
          '<img class="hg-story-preview" alt="Sonuç hikâyesi görseli" src="' + url + '">' +
          '<div class="hg-actions"><button type="button" class="hg-btn hg-btn--primary" data-m="download" data-focus>İndir</button>' +
          (canShare ? '<button type="button" class="hg-btn" data-m="send">Paylaş</button>' : '') + '</div>',
          function (act) {
            if (act === 'download') {
              var a = document.createElement('a'), href = URL.createObjectURL(blob);
              a.href = href; a.download = name;
              modal.el.appendChild(a); a.click(); a.remove();
              setTimeout(function () { URL.revokeObjectURL(href); }, 5000);
            } else if (act === 'send') {
              navigator.share({ files: [file] }).catch(function () {});
            }
          });
      }, 'image/png');
    }).catch(function () { busy = false; toast('Görsel oluşturulamadı.'); });
  }

  /* ---------- Olaylar ---------- */
  var actions = {
    howto: howTo,
    sound: function () { sound.toggle(); paintControls(); },
    theme: toggleTheme,
    start: function () {
      if (view === 'game') return;
      var rects = view === 'intro' ? deckRects() : null;
      newGame(); window.scrollTo(0, 0); showGame(rects); focusHeading();
    },
    resume: function () {
      var rects = deckRects();
      state = loadSave();
      if (!state) return showIntro();
      if (state.finished) return showResults(false);
      if (state.stageBreak) return showStage();
      showGame(rects); focusHeading();
    },
    'ask-new': function () {
      confirmBox('Yeni oyun başlatılsın mı?', 'Yarım kalan oyunundaki ilerleme silinecek. En yüksek skorun korunur.', 'Yeni Oyun', actions.start);
    },
    next: next,
    nextStage: function () {
      if (view !== 'stage') return;
      state.stageBreak = false; save(); showGame(); focusHeading();
    },
    retry: function () { if (view === 'stage') retryStage(); },
    pause: function () { showIntro(); window.scrollTo(0, 0); focusHeading(); },
    exit: function () {
      var leave = function () { showIntro(); window.scrollTo(0, 0); focusHeading(); };
      if (inProgress()) confirmBox('Oyundan çıkılsın mı?', leaveMessage(), 'Çık', leave); else leave();
    },
    home: goHome,
    results: function () { state = state || loadSave(); if (state && state.finished) showResults(false); },
    review: showReview,
    filter: filter,
    toggle: function (btn) {
      var open = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(open));
      document.getElementById(btn.getAttribute('aria-controls')).hidden = !open;
    },
    share: share,
    story: story
  };

  function onClick(e) {
    if (e.target.closest('.hg-overlay')) return;
    var card = e.target.closest('.hg-card');
    if (card && root.contains(card)) return choose(+card.dataset.card);
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var act = b.dataset.act;
    if (act === 'home') {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
    }
    // Çift tıklamanın ikinci vuruşu yeni ekrandaki düğmeye taşınmasın.
    if (e.detail > 1 && (act === 'start' || act === 'resume' || act === 'next' || act === 'nextStage' || act === 'retry' || act === 'review' || act === 'results')) return;
    actions[act](b);
  }

  function onKey(e) {
    if (modal) {
      if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
      else if (e.key === 'Tab') {
        var f = modal.el.querySelectorAll('button, textarea, a[href]');
        var first = f[0], lastEl = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); first.focus(); }
      }
      return;
    }
    if (view !== 'game' || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
    if (e.repeat) { if (e.key === 'Enter') e.preventDefault(); return; }
    var k = e.key.toLowerCase();
    if (k === 'a' || k === 'b') { e.preventDefault(); choose(k === 'a' ? 0 : 1); return; }
    if (e.key === 'Enter' && phase === 'answered') {
      // Odak bir düğme/bağlantıdaysa tarayıcı kendi tıklamasını yapar (kartlar hariç).
      var el = t.closest('button, a');
      if (el && !el.classList.contains('hg-card')) return;
      e.preventDefault();
      next();
    }
  }

  /* ---------- Başlat ---------- */
  var errors = validate(HG.questions);
  if (errors.length) {
    main.innerHTML = '<section class="hg-screen hg-intro"><h2>Oyun yüklenemedi</h2><p class="hg-intro__lead">Soru verisi doğrulanamadı.</p></section>';
    controls.hidden = true;
    console.error('HG veri doğrulaması başarısız:\n' + errors.join('\n'));
    return;
  }
  HG.questions.forEach(function (q) { byId.set(q.id, q); });

  root.addEventListener('click', onClick);
  if (controlsHost) controls.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', function (e) {
    if (!leaving && view === 'game' && inProgress()) { e.preventDefault(); e.returnValue = ''; }
  });

  paintControls();
  showIntro();
})(window.HG);
