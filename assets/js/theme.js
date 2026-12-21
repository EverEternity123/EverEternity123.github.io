/* ==========================================================================
   theme.js — 明暗主题 & 氛围色系切换（暖纸 / 青岚 / 暮霞）
   优先级：localStorage > 系统偏好
   ========================================================================== */
(function () {
  'use strict';

  var KEY = 'ee-blog-theme';
  var PAL_KEY = 'ee-blog-palette';
  var IMM_KEY = 'ee-immersive';
  var RAIN_KEY = 'ee-rain-on';
  var FONT_KEY = 'ee-font-scale';
  var PALETTES = [
    { id: 'warm', label: '暖纸书房' },
    { id: 'aurora', label: '极光星野' },
    { id: 'mist', label: '翡翠青岚' },
    { id: 'dusk', label: '暮霞黑金' }
  ];
  var THEME_COLORS = {
    warm: { light: '#faf6ef', dark: '#151210' },
    aurora: { light: '#f2f5ff', dark: '#0b0f1a' },
    mist: { light: '#f2f7f7', dark: '#0f1617' },
    dusk: { light: '#faf4f5', dark: '#141013' }
  };
  var root = document.documentElement;

  /* ---------- 全局沉浸阅读 ---------- */
  function isImmersive() {
    return root.classList.contains('is-immersive');
  }
  function showThemeToast(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('err');
    el.classList.add('show');
    clearTimeout(showThemeToast._t);
    showThemeToast._t = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }
  function syncExitPill() {
    var pill = document.getElementById('ee-imm-exit');
    if (isImmersive()) {
      if (!pill) {
        pill = document.createElement('button');
        pill.id = 'ee-imm-exit';
        pill.type = 'button';
        pill.className = 'ee-imm-exit';
        pill.textContent = '退出沉浸';
        pill.addEventListener('click', function () { setImmersive(false); });
        document.body.appendChild(pill);
      }
      pill.classList.add('show');
    } else if (pill) {
      pill.classList.remove('show');
      if (document.activeElement === pill) pill.blur();
    }
  }
  function syncNavImmBtns() {
    var on = isImmersive();
    Array.prototype.forEach.call(document.querySelectorAll('[data-imm-toggle]'), function (b) {
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function setImmersive(on, silent) {
    root.classList.toggle('is-immersive', !!on);
    try {
      if (on) localStorage.setItem(IMM_KEY, '1');
      else localStorage.removeItem(IMM_KEY);
    } catch (e) { /* ignore */ }
    if (document.body) {
      syncExitPill();
      syncNavImmBtns();
    }
    if (!silent) showThemeToast(on ? '已开启全局沉浸阅读（按 Esc 退出）' : '已退出沉浸阅读');
  }
  function syncImmersiveFromStorage() {
    if (document.querySelector('main.admin')) return;
    var on = false;
    try { on = localStorage.getItem(IMM_KEY) === '1'; } catch (e) {}
    root.classList.toggle('is-immersive', on);
    if (document.body) {
      syncExitPill();
      syncNavImmBtns();
    }
  }
  // 尽量早地恢复全局沉浸状态
  syncImmersiveFromStorage();
  // 修复返回键触发浏览器 bfcache 恢复时沉浸状态丢失的 bug
  window.addEventListener('pageshow', syncImmersiveFromStorage);
  window.addEventListener('storage', function (e) {
    if (!e || e.key === IMM_KEY) syncImmersiveFromStorage();
  });

  /* ---------- 全局轻雨声（WebAudio 零依赖合成） ---------- */
  var audioCtx = null, rainNode = null, rainGain = null, rainPlaying = false;
  function rainPref() {
    try { return localStorage.getItem(RAIN_KEY) === '1'; } catch (e) { return false; }
  }
  function startRainAudio() {
    if (rainPlaying) return true;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var bufSize = audioCtx.sampleRate * 2;
      var buf = audioCtx.createBuffer(1, bufSize, audioCtx.sampleRate);
      var data = buf.getChannelData(0);
      var b0 = 0, b1 = 0, b2 = 0;
      for (var i = 0; i < bufSize; i++) {
        var white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.08) * 0.4;
      }
      var src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      var filter = audioCtx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1100;
      rainGain = audioCtx.createGain();
      rainGain.gain.value = 0.001;
      src.connect(filter);
      filter.connect(rainGain);
      rainGain.connect(audioCtx.destination);
      src.start();
      rainGain.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + 0.6);
      rainNode = src;
      rainPlaying = true;
      return true;
    } catch (e) { return false; }
  }
  function stopRainAudio() {
    if (!rainPlaying) return;
    try {
      if (rainGain && audioCtx) {
        rainGain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.3);
      }
      var old = rainNode;
      rainNode = null;
      setTimeout(function () { try { if (old) old.stop(); } catch (e) {} }, 340);
    } catch (e) {}
    rainPlaying = false;
  }
  function setRain(on, silent) {
    try {
      if (on) localStorage.setItem(RAIN_KEY, '1');
      else localStorage.removeItem(RAIN_KEY);
    } catch (e) {}
    if (on) {
      var ok = startRainAudio();
      if (!silent) showThemeToast(ok ? '已开启全局轻雨声 🌧️' : '当前浏览器不支持轻声景');
    } else {
      stopRainAudio();
      if (!silent) showThemeToast('已关闭轻雨声');
    }
  }
  function currentFont() {
    var f = root.getAttribute('data-font');
    return (f === 'sm' || f === 'lg') ? f : 'md';
  }
  function applyFont(sz) {
    if (sz !== 'sm' && sz !== 'lg') sz = 'md';
    root.setAttribute('data-font', sz);
    try { localStorage.setItem(FONT_KEY, sz); } catch (e) {}
  }
  try {
    var savedF = localStorage.getItem(FONT_KEY);
    if (savedF === 'sm' || savedF === 'md' || savedF === 'lg') root.setAttribute('data-font', savedF);
  } catch (e) {}

  function goRandomPost() {
    var prefix = location.pathname.indexOf('/p/') >= 0 ? '../' : '';
    fetch(prefix + 'data/index.json').then(function (r) { return r.json(); }).then(function (list) {
      if (!Array.isArray(list) || !list.length) return;
      var curId = window.EE_POST_ID || '';
      try {
        var m = /[?&]p=([^&]+)/.exec(location.search);
        if (m) curId = decodeURIComponent(m[1]);
      } catch (e) {}
      var pool = list.filter(function (p) { return p && p.id && !p.hidden && p.id !== curId; });
      if (!pool.length) pool = list;
      var pick = pool[Math.floor(Math.random() * pool.length)];
      if (pick && pick.id) location.href = prefix + 'post.html?p=' + encodeURIComponent(pick.id);
    }).catch(function () {
      showThemeToast('随机漫游加载失败，请稍后再试');
    });
  }
  window.EE_AMBIENCE = { setImmersive: setImmersive, setRain: setRain, isImmersive: isImmersive, rainPref: rainPref, goRandomPost: goRandomPost };

  function current() {
    return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function currentPalette() {
    var p = root.getAttribute('data-palette');
    return (p === 'aurora' || p === 'mist' || p === 'dusk') ? p : 'warm';
  }

  // 尽量早地挂上保存的色系，减少首帧切换闪烁
  try {
    var savedPal = localStorage.getItem(PAL_KEY);
    if (savedPal === 'warm' || savedPal === 'aurora' || savedPal === 'mist' || savedPal === 'dusk') {
      root.setAttribute('data-palette', savedPal);
    } else {
      root.setAttribute('data-palette', 'warm');
    }
  } catch (e) {
    root.setAttribute('data-palette', 'warm');
  }

  function syncThemeColor(theme) {
    var meta = document.querySelector('meta[name="theme-color"]');
    var pal = THEME_COLORS[currentPalette()] || THEME_COLORS.warm;
    if (meta) meta.setAttribute('content', pal[theme] || pal.light);
  }

  function apply(theme, animate) {
    if (animate) {
      root.classList.add('theme-anim');
      window.setTimeout(function () { root.classList.remove('theme-anim'); }, 360);
    }
    root.setAttribute('data-theme', theme);
    syncThemeColor(theme);
    try { localStorage.setItem(KEY, theme); } catch (e) { /* 隐私模式忽略 */ }

    var btn = document.querySelector('.theme-toggle');
    if (btn) {
      btn.setAttribute('aria-label', theme === 'dark' ? '切换到浅色模式' : '切换到深色模式');
      btn.setAttribute('title', theme === 'dark' ? '切换到浅色模式' : '切换到深色模式');
    }
  }

  function applyPalette(id, animate) {
    if (animate) {
      root.classList.add('theme-anim');
      window.setTimeout(function () { root.classList.remove('theme-anim'); }, 360);
    }
    root.setAttribute('data-palette', id);
    syncThemeColor(current());
    try { localStorage.setItem(PAL_KEY, id); } catch (e) { /* ignore */ }
    var pBtn = document.querySelector('.palette-toggle');
    if (pBtn) {
      var info = PALETTES[0];
      for (var i = 0; i < PALETTES.length; i++) {
        if (PALETTES[i].id === id) { info = PALETTES[i]; break; }
      }
      var tip = '切换主题（当前：' + info.label + '）';
      pBtn.setAttribute('aria-label', tip);
      pBtn.setAttribute('title', tip);
    }
  }

  function toggle() {
    apply(current() === 'dark' ? 'light' : 'dark', true);
  }

  function cyclePalette() {
    var cur = currentPalette();
    var idx = 0;
    for (var i = 0; i < PALETTES.length; i++) {
      if (PALETTES[i].id === cur) { idx = i; break; }
    }
    applyPalette(PALETTES[(idx + 1) % PALETTES.length].id, true);
  }

  function mountPaletteButton() {
    var nav = document.querySelector('.site-header .nav');
    if (!nav || nav.querySelector('.palette-wrap')) return;
    var isAdmin = !!document.querySelector('main.admin');

    var wrap = document.createElement('div');
    wrap.className = 'palette-wrap';

    var pBtn = document.createElement('button');
    pBtn.type = 'button';
    pBtn.className = 'palette-toggle';
    pBtn.setAttribute('aria-haspopup', 'menu');
    pBtn.setAttribute('aria-expanded', 'false');
    pBtn.innerHTML = '<span class="palette-orb" aria-hidden="true"></span><span class="palette-btn-lbl">主题</span>';

    var menu = document.createElement('div');
    menu.className = 'palette-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;

    function syncMenuState() {
      var cur = currentPalette();
      var immOn = isImmersive();
      var rOn = rainPref();
      var fs = currentFont();
      Array.prototype.forEach.call(menu.querySelectorAll('.palette-opt[data-pal]'), function (b) {
        var on = b.getAttribute('data-pal') === cur;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
        var ck = b.querySelector('.palette-check');
        if (ck) ck.style.opacity = on ? '1' : '0';
      });
      var rBtn = menu.querySelector('.palette-opt[data-toggle="rain"]');
      if (rBtn) {
        rBtn.classList.toggle('on', rOn);
        rBtn.setAttribute('aria-checked', rOn ? 'true' : 'false');
        var rp = rBtn.querySelector('.palette-pill');
        if (rp) rp.textContent = rOn ? '开' : '关';
      }
      var seg = menu.querySelector('.font-seg');
      if (seg) {
        var activeBtn = null;
        Array.prototype.forEach.call(seg.querySelectorAll('button[data-font]'), function (b) {
          var on = b.getAttribute('data-font') === fs;
          b.classList.toggle('on', on);
          if (on) activeBtn = b;
        });
        var thumb = seg.querySelector('.font-thumb');
        if (thumb && activeBtn) {
          thumb.style.width = activeBtn.offsetWidth + 'px';
          thumb.style.transform = 'translate3d(' + activeBtn.offsetLeft + 'px, 0, 0)';
        }
      }
    }

    function renderMenu() {
      if (!menu.childElementCount) {
        var palHtml = PALETTES.map(function (p) {
          return '<button type="button" class="palette-opt" role="menuitemradio" data-pal="' + p.id + '">' +
                 '<span class="palette-swatch sw-' + p.id + '"></span>' +
                 '<span class="palette-name">' + p.label + '</span>' +
                 '<span class="palette-check">✓</span>' +
                 '</button>';
        }).join('');
        var ambHtml = isAdmin ? '' : (
          '<div class="palette-sep"></div>' +
          '<div class="palette-sec">阅读氛围</div>' +
          '<div class="palette-font-row" role="group" aria-label="阅读字号">' +
            '<span class="palette-icon">🅰️</span>' +
            '<span class="palette-name">字号</span>' +
            '<div class="font-seg">' +
              '<span class="font-thumb" aria-hidden="true"></span>' +
              '<button type="button" data-font="sm">小</button>' +
              '<button type="button" data-font="md">中</button>' +
              '<button type="button" data-font="lg">大</button>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="palette-opt" role="menuitemcheckbox" data-toggle="rain">' +
          '<span class="palette-icon">🌧️</span>' +
          '<span class="palette-name">轻雨声</span>' +
          '<span class="palette-pill">关</span>' +
          '</button>' +
          '<button type="button" class="palette-opt" data-toggle="random">' +
          '<span class="palette-icon">🎲</span>' +
          '<span class="palette-name">随便逛逛</span>' +
          '<span class="palette-pill">随机</span>' +
          '</button>');
        menu.innerHTML = palHtml + ambHtml;
      }
      syncMenuState();
      requestAnimationFrame(syncMenuState);
    }

    function openMenu(open) {
      menu.hidden = !open;
      pBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) renderMenu();
    }

    pBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      openMenu(menu.hidden);
    });

    menu.addEventListener('click', function (e) {
      e.stopPropagation();
      var fBtn = e.target.closest ? e.target.closest('button[data-font]') : null;
      if (fBtn) {
        applyFont(fBtn.getAttribute('data-font'));
        syncMenuState();
        return;
      }
      var opt = e.target.closest ? e.target.closest('.palette-opt') : null;
      if (!opt) return;
      var tog = opt.getAttribute('data-toggle');
      if (tog === 'immersive') {
        setImmersive(!isImmersive());
        syncMenuState();
        return;
      }
      if (tog === 'rain') {
        setRain(!rainPref());
        syncMenuState();
        return;
      }
      if (tog === 'random') {
        openMenu(false);
        goRandomPost();
        return;
      }
      var id = opt.getAttribute('data-pal');
      if (id) {
        applyPalette(id, true);
        syncMenuState();
      }
    });

    document.addEventListener('click', function (e) {
      if (!menu.hidden && !wrap.contains(e.target)) openMenu(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!menu.hidden) openMenu(false);
        else if (isImmersive()) setImmersive(false);
      }
    });

    wrap.appendChild(pBtn);
    wrap.appendChild(menu);

    var anchor = nav.querySelector('.sync-btn') || nav.querySelector('.theme-toggle');
    if (anchor) nav.insertBefore(wrap, anchor);
    else nav.appendChild(wrap);
    applyPalette(currentPalette(), false);
  }

  document.addEventListener('DOMContentLoaded', function () {
    mountPaletteButton();
    syncImmersiveFromStorage();
    Array.prototype.forEach.call(document.querySelectorAll('[data-imm-toggle]'), function (b) {
      b.addEventListener('click', function () { setImmersive(!isImmersive()); });
    });
    syncThemeColor(current());
    // 若用户开启了全局轻雨声，页面跳转后在首次交互时自动续播（兼容浏览器自动播放限制）
    if (rainPref() && !document.querySelector('main.admin')) {
      var resumeRain = function () {
        if (rainPref() && !rainPlaying) startRainAudio();
        document.removeEventListener('pointerdown', resumeRain);
        document.removeEventListener('keydown', resumeRain);
      };
      document.addEventListener('pointerdown', resumeRain, { once: true, passive: true });
      document.addEventListener('keydown', resumeRain, { once: true, passive: true });
    }
    var btn = document.querySelector('.theme-toggle');
    if (btn) {
      btn.addEventListener('click', toggle);
      btn.setAttribute('aria-label', current() === 'dark' ? '切换到浅色模式' : '切换到深色模式');
    }

    // 未手动设置过时，跟随系统变化
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function (e) {
        var saved = null;
        try { saved = localStorage.getItem(KEY); } catch (err) { /* ignore */ }
        if (!saved) apply(e.matches ? 'dark' : 'light', true);
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  });
})();
