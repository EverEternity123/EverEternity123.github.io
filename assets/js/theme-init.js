/* ==========================================================================
   theme-init.js — 首屏零闪烁主题初始化（阻塞于 <head>，消除内联脚本）
   --------------------------------------------------------------------------
   1. 同步恢复 data-theme / data-palette / data-font / data-font-family / is-immersive
   2. 立即同步 <meta name="theme-color">，消除移动端暗色状态栏闪白
   3. 同步读取 <meta name="ee-post-id"> 与 <meta name="ee-prerendered"> 暴露到
      window.EE_POST_ID / window.EE_PRERENDERED，供文章页脚本零内联使用
   ========================================================================== */
(function () {
  'use strict';
  try {
    var root = document.documentElement;
    var saved = localStorage.getItem('ee-blog-theme');
    var mode = (saved === 'light' || saved === 'dark' || saved === 'system') ? saved : 'system';
    var sys = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    var theme = (mode === 'light' || mode === 'dark') ? mode : sys;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-theme-mode', mode);

    var pal = localStorage.getItem('ee-blog-palette');
    if (pal !== 'warm' && pal !== 'aurora' && pal !== 'mist' && pal !== 'dusk') {
      pal = root.getAttribute('data-palette') || 'warm';
    }
    root.setAttribute('data-palette', pal);

    var fs = localStorage.getItem('ee-font-scale');
    if (fs === 'sm' || fs === 'md' || fs === 'lg') root.setAttribute('data-font', fs);

    var ff = localStorage.getItem('ee-font-family');
    if (ff === 'serif' || ff === 'sans') root.setAttribute('data-font-family', ff);

    var ms = localStorage.getItem('ee-measure');
    if (ms === 'wide' || ms === 'std') root.setAttribute('data-measure', ms);

    var isAdmin = /\/write(?:\.html)?$/i.test(location.pathname || '');
    if (!isAdmin && localStorage.getItem('ee-immersive') === '1') {
      root.classList.add('is-immersive');
    }

    var COLORS = {
      warm:   { light: '#faf7f1', dark: '#131210' },
      aurora: { light: '#f3f6ff', dark: '#0a0e1a' },
      mist:   { light: '#f2f8f7', dark: '#0e1516' },
      dusk:   { light: '#fbf4f5', dark: '#140f12' }
    };
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta && COLORS[pal]) {
      meta.setAttribute('content', COLORS[pal][theme] || COLORS[pal].light);
    }

    var pidMeta = document.querySelector('meta[name="ee-post-id"]');
    if (pidMeta) {
      var pid = pidMeta.getAttribute('content');
      if (pid) window.EE_POST_ID = pid;
    }
    var preMeta = document.querySelector('meta[name="ee-prerendered"]');
    if (preMeta && preMeta.getAttribute('content') === '1') {
      window.EE_PRERENDERED = true;
    }
  } catch (e) { /* ignore storage restrictions */ }
})();
