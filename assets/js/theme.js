/* ==========================================================================
   theme.js — 明暗主题 & 氛围色系切换（暖纸 / 青岚 / 暮霞）
   优先级：localStorage > 系统偏好
   ========================================================================== */
(function () {
  'use strict';

  var KEY = 'ee-blog-theme';
  var PAL_KEY = 'ee-blog-palette';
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
      var tip = '切换配色（当前：' + info.label + '）';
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
    // 在写作台（admin.js 页面）保持顶栏简洁，仅在前台公开页挂载色系按钮
    if (document.querySelector('main.admin')) return;

    var wrap = document.createElement('div');
    wrap.className = 'palette-wrap';

    var pBtn = document.createElement('button');
    pBtn.type = 'button';
    pBtn.className = 'palette-toggle';
    pBtn.setAttribute('aria-haspopup', 'menu');
    pBtn.setAttribute('aria-expanded', 'false');
    pBtn.innerHTML = '<span class="palette-orb" aria-hidden="true"></span><span class="palette-btn-lbl">配色</span>';

    var menu = document.createElement('div');
    menu.className = 'palette-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;

    function renderMenu() {
      var cur = currentPalette();
      menu.innerHTML = PALETTES.map(function (p) {
        var on = p.id === cur;
        return '<button type="button" class="palette-opt' + (on ? ' on' : '') +
               '" role="menuitemradio" aria-checked="' + (on ? 'true' : 'false') +
               '" data-pal="' + p.id + '">' +
               '<span class="palette-swatch sw-' + p.id + '"></span>' +
               '<span class="palette-name">' + p.label + '</span>' +
               (on ? '<span class="palette-check">✓</span>' : '') +
               '</button>';
      }).join('');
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
      var opt = e.target.closest ? e.target.closest('.palette-opt') : null;
      if (!opt) return;
      var id = opt.getAttribute('data-pal');
      if (id) {
        applyPalette(id, true);
        renderMenu();
        openMenu(false);
      }
    });

    document.addEventListener('click', function (e) {
      if (!menu.hidden && !wrap.contains(e.target)) openMenu(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu.hidden) openMenu(false);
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
    syncThemeColor(current());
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
