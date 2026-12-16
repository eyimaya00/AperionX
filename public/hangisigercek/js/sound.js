/* Kısa sentez sesleri (Web Audio). Varsayılan: kapalı. */
window.HG = window.HG || {};
(function (HG) {
  'use strict';
  var KEY = 'hg:sound', ctx = null, on = false;
  try { on = localStorage.getItem(KEY) === 'on'; } catch (e) {}

  // [frekans, başlangıç, süre, ses, dalga]
  var SOUNDS = {
    flip:    [[320, 0, .07, .035, 'triangle'], [480, .05, .07, .03, 'triangle']],
    select:  [[520, 0, .08, .06, 'sine']],
    correct: [[659, 0, .14, .07, 'sine'], [988, .09, .22, .06, 'sine']],
    wrong:   [[233, 0, .16, .07, 'triangle'], [175, .11, .22, .06, 'triangle']],
    finish:  [[523, 0, .18, .06, 'sine'], [659, .12, .18, .06, 'sine'], [784, .24, .18, .06, 'sine'], [1047, .36, .42, .06, 'sine']]
  };

  function context() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) ctx = new AC();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  HG.sound = {
    get enabled() { return on; },
    toggle: function () {
      on = !on;
      try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (e) {}
      if (on) this.play('select');
      return on;
    },
    play: function (name) {
      if (!on) return;
      try {
        var c = context();
        if (!c) return;
        SOUNDS[name].forEach(function (n) {
          var t = c.currentTime + n[1], osc = c.createOscillator(), g = c.createGain();
          osc.type = n[4];
          osc.frequency.value = n[0];
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(n[3], t + .012);
          g.gain.exponentialRampToValueAtTime(0.0001, t + n[2]);
          osc.connect(g); g.connect(c.destination);
          osc.start(t); osc.stop(t + n[2] + .02);
        });
      } catch (e) { /* ses isteğe bağlıdır */ }
    }
  };
})(window.HG);
