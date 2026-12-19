/* ==========================================================================
   enhance.js — 氛围粒子 / 卡片聚光灯 / 长文目录 / 沉浸阅读+雨声 /
                本地收藏与阅读进度记忆 / Q版猫娘陪伴挂件
   零依赖 · 仅在前台公开页面加载（不影响写作台）
   ========================================================================== */
(function () {
  'use strict';

  var BM_KEY = 'ee-bookmarks';
  var POS_PREFIX = 'ee-readpos:';
  var MASCOT_KEY = 'ee-mascot-hidden';

  function reduceMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function currentPostId() {
    if (window.EE_POST_ID) return String(window.EE_POST_ID);
    try {
      var m = /[?&]p=([^&]+)/.exec(location.search);
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) { return ''; }
  }

  function showToast(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('err');
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { el.classList.remove('show'); }, 2400);
  }

  /* ----------------------------------------------------------------------
     1. 氛围漂浮微粒画布（浅色暖光浮尘 / 深色星空微粒）
     ---------------------------------------------------------------------- */
  function initParticles() {
    if (reduceMotion() || document.getElementById('ee-ambient-canvas')) return;
    var canvas = document.createElement('canvas');
    canvas.id = 'ee-ambient-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.insertBefore(canvas, document.body.firstChild);
    var ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;

    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = 0, h = 0, raf = 0;
    var count = window.innerWidth < 760 ? 22 : 42;
    var pts = [];

    function resize() {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function spawn() {
      pts = [];
      for (var i = 0; i < count; i++) {
        pts.push({
          x: Math.random() * (w || 1200),
          y: Math.random() * (h || 800),
          r: 0.9 + Math.random() * 2.1,
          vx: (Math.random() - 0.5) * 0.22,
          vy: -0.08 - Math.random() * 0.22,
          a: 0.16 + Math.random() * 0.34,
          p: Math.random() * Math.PI * 2
        });
      }
    }

    function paletteTint() {
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      var pal = document.documentElement.getAttribute('data-palette') || 'warm';
      if (pal === 'aurora') return dark ? '138, 180, 255' : '99, 102, 241';
      if (pal === 'mist')   return dark ? '110, 210, 218' : '29, 111, 122';
      if (pal === 'dusk')   return dark ? '242, 160, 178' : '168, 75, 92';
      return dark ? '238, 184, 118' : '180, 110, 40';
    }

    function tick() {
      ctx.clearRect(0, 0, w, h);
      var rgb = paletteTint();
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      var scale = dark ? 1 : 0.6;
      for (var i = 0; i < pts.length; i++) {
        var pt = pts[i];
        pt.x += pt.vx;
        pt.y += pt.vy;
        pt.p += 0.015;
        if (pt.y < -10) { pt.y = h + 10; pt.x = Math.random() * w; }
        if (pt.x < -10) pt.x = w + 10;
        if (pt.x > w + 10) pt.x = -10;
        var alpha = pt.a * (0.65 + 0.35 * Math.sin(pt.p)) * scale;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(' + rgb + ',' + alpha.toFixed(3) + ')';
        ctx.fill();
      }
      raf = window.requestAnimationFrame(tick);
    }

    resize();
    spawn();
    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
      } else if (!raf) {
        raf = window.requestAnimationFrame(tick);
      }
    });
    raf = window.requestAnimationFrame(tick);
  }

  /* ----------------------------------------------------------------------
     2. 卡片鼠标聚光灯（Card Spotlight）
     ---------------------------------------------------------------------- */
  function initSpotlight() {
    var selector = '.hero-inner, .post-card, .year-group, .page-head, .stat-card';
    document.addEventListener('pointermove', function (e) {
      var card = e.target && e.target.closest ? e.target.closest(selector) : null;
      if (!card) return;
      var rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', (e.clientX - rect.left) + 'px');
      card.style.setProperty('--my', (e.clientY - rect.top) + 'px');
    }, { passive: true });
  }

  /* ----------------------------------------------------------------------
     3. 本地收藏（Bookmarks）工具
     ---------------------------------------------------------------------- */
  function readBookmarks() {
    try {
      var arr = JSON.parse(localStorage.getItem(BM_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function saveBookmarks(arr) {
    try { localStorage.setItem(BM_KEY, JSON.stringify(arr)); } catch (e) { /* ignore */ }
  }
  function isBookmarked(id) {
    return !!id && readBookmarks().indexOf(id) >= 0;
  }
  function toggleBookmark(id) {
    var arr = readBookmarks();
    var i = arr.indexOf(id);
    if (i >= 0) { arr.splice(i, 1); saveBookmarks(arr); return false; }
    arr.unshift(id);
    saveBookmarks(arr);
    return true;
  }

  /* ----------------------------------------------------------------------
     4. 文章页增强：自动目录（TOC）+ 沉浸阅读/轻雨声 + 收藏 + 阅读进度记忆
     ---------------------------------------------------------------------- */
  function buildTOC(bodyEl) {
    if (!bodyEl || document.getElementById('post-toc')) return;
    var hs = bodyEl.querySelectorAll('h2, h3');
    if (hs.length < 2) return;

    var aside = document.createElement('aside');
    aside.id = 'post-toc';
    aside.className = 'post-toc';
    aside.setAttribute('aria-label', '文章目录');

    var title = document.createElement('div');
    title.className = 'toc-title';
    title.textContent = '本篇目录';
    aside.appendChild(title);

    var list = document.createElement('nav');
    list.className = 'toc-list';

    var links = [];
    for (var i = 0; i < hs.length; i++) {
      var h = hs[i];
      if (!h.id) h.id = 'sec-' + (i + 1);
      var a = document.createElement('a');
      a.href = '#' + h.id;
      a.textContent = h.textContent.trim();
      a.className = h.tagName === 'H3' ? 'toc-h3' : 'toc-h2';
      list.appendChild(a);
      links.push({ el: h, a: a });
    }
    aside.appendChild(list);
    document.body.appendChild(aside);

    function syncActive() {
      var active = links[0];
      var y = window.scrollY + 130;
      for (var k = 0; k < links.length; k++) {
        if (links[k].el.offsetTop <= y) active = links[k];
      }
      for (var j = 0; j < links.length; j++) {
        links[j].a.classList.toggle('active', links[j] === active);
      }
    }
    window.addEventListener('scroll', syncActive, { passive: true });
    syncActive();
  }

  /* WebAudio 零依赖柔和雨声（粉噪 + 低通滤波） */
  var audioCtx = null, rainNode = null, rainGain = null, rainOn = false;
  function toggleRain(btn) {
    if (!rainOn) {
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) { showToast('当前浏览器不支持轻声景'); return; }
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
        rainOn = true;
        btn.classList.add('is-on');
        btn.querySelector('.lbl').textContent = '雨声开';
        showToast('已开启轻雨声伴读 🌧️');
      } catch (e) {
        showToast('声景启动失败');
      }
    } else {
      try {
        if (rainGain && audioCtx) {
          rainGain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.35);
        }
        setTimeout(function () {
          try { if (rainNode) rainNode.stop(); } catch (e) { /* ignore */ }
          rainNode = null;
        }, 380);
      } catch (e) { /* ignore */ }
      rainOn = false;
      btn.classList.remove('is-on');
      btn.querySelector('.lbl').textContent = '轻雨声';
    }
  }

  function initPostTools() {
    var bodyEl = document.getElementById('post-body');
    if (!bodyEl) return;
    var postId = currentPostId();

    function mountWhenReady() {
      if (!bodyEl.children.length) return false;
      buildTOC(bodyEl);

      // 挂载 收藏 / 沉浸阅读 / 轻雨声 工具按钮
      var tools = document.querySelector('#ai-intro .ai-tools');
      if (tools && !document.getElementById('btn-bookmark')) {
        if (postId) {
          var bm = document.createElement('button');
          bm.id = 'btn-bookmark';
          bm.type = 'button';
          bm.className = 'ai-share ee-tool-pill';
          var setBm = function (on) {
            bm.classList.toggle('is-on', on);
            bm.innerHTML = '<span>' + (on ? '★ 已收藏' : '☆ 收藏') + '</span>';
            bm.setAttribute('aria-pressed', on ? 'true' : 'false');
          };
          setBm(isBookmarked(postId));
          bm.addEventListener('click', function () {
            var nowOn = toggleBookmark(postId);
            setBm(nowOn);
            showToast(nowOn ? '已收藏到本机书签 ★' : '已取消收藏');
          });
          tools.appendChild(bm);
        }

        var imm = document.createElement('button');
        imm.id = 'btn-immersive';
        imm.type = 'button';
        imm.className = 'ai-share ee-tool-pill';
        imm.innerHTML = '<span class="lbl">沉浸阅读</span>';
        imm.addEventListener('click', function () {
          var on = document.documentElement.classList.toggle('is-immersive');
          imm.classList.toggle('is-on', on);
          imm.querySelector('.lbl').textContent = on ? '退出沉浸' : '沉浸阅读';
          if (on) showToast('已进入沉浸阅读（按 Esc 退出）');
        });
        tools.appendChild(imm);

        document.addEventListener('keydown', function (e) {
          if (e.key === 'Escape' && document.documentElement.classList.contains('is-immersive')) {
            document.documentElement.classList.remove('is-immersive');
            imm.classList.remove('is-on');
            imm.querySelector('.lbl').textContent = '沉浸阅读';
          }
        });

        var rain = document.createElement('button');
        rain.id = 'btn-rain';
        rain.type = 'button';
        rain.className = 'ai-share ee-tool-pill';
        rain.innerHTML = '<span class="lbl">轻雨声</span>';
        rain.addEventListener('click', function () { toggleRain(rain); });
        tools.appendChild(rain);
      }

      // 记忆并恢复长文阅读进度
      if (postId && !document.getElementById('ee-resume-pill')) {
        try {
          var saved = Number(localStorage.getItem(POS_PREFIX + postId) || 0);
          var maxH = document.documentElement.scrollHeight - window.innerHeight;
          if (saved > 0.12 && saved < 0.94 && maxH > 700) {
            var pill = document.createElement('button');
            pill.id = 'ee-resume-pill';
            pill.type = 'button';
            pill.className = 'ee-resume-pill';
            pill.innerHTML = '继续阅读（' + Math.round(saved * 100) + '%） <span class="x">×</span>';
            pill.addEventListener('click', function (ev) {
              if (ev.target && ev.target.classList && ev.target.classList.contains('x')) {
                pill.remove();
                return;
              }
              window.scrollTo({ top: Math.round(saved * (document.documentElement.scrollHeight - window.innerHeight)), behavior: 'smooth' });
              pill.remove();
            });
            document.body.appendChild(pill);
            setTimeout(function () { if (pill.parentNode) pill.remove(); }, 9000);
          }
        } catch (e) { /* ignore */ }

        var saveTimer = 0;
        window.addEventListener('scroll', function () {
          clearTimeout(saveTimer);
          saveTimer = setTimeout(function () {
            try {
              var h = document.documentElement.scrollHeight - window.innerHeight;
              if (h <= 400) return;
              var ratio = window.scrollY / h;
              if (ratio > 0.08 && ratio < 0.95) {
                localStorage.setItem(POS_PREFIX + postId, ratio.toFixed(3));
              } else if (ratio >= 0.95) {
                localStorage.removeItem(POS_PREFIX + postId);
              }
            } catch (e) { /* ignore */ }
          }, 300);
        }, { passive: true });
      }

      return true;
    }

    if (!mountWhenReady()) {
      var obs = new MutationObserver(function () {
        if (mountWhenReady()) obs.disconnect();
      });
      obs.observe(bodyEl, { childList: true });
    }
  }

  /* ----------------------------------------------------------------------
     5. 首页 & 归档页：我的收藏快捷入口（有收藏才出现）
     ---------------------------------------------------------------------- */
  function initBookmarkBar() {
    var list = document.getElementById('post-list');
    var bar = document.getElementById('tagbar');
    if (!list || !bar) return;

    function inject() {
      var bms = readBookmarks();
      if (!bms.length || document.getElementById('ee-bm-btn')) return;
      var btn = document.createElement('button');
      btn.id = 'ee-bm-btn';
      btn.type = 'button';
      btn.className = 'tag-btn ee-bm-filter';
      btn.setAttribute('data-tag', '__bm__');
      btn.innerHTML = '★ 我的收藏<span class="count">' + bms.length + '</span>';
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var active = btn.classList.toggle('on');
        var cards = list.querySelectorAll('.post-card');
        if (active) {
          Array.prototype.forEach.call(bar.querySelectorAll('.tag-btn'), function (b) {
            if (b !== btn) b.classList.remove('on');
          });
        }
        var set = {};
        readBookmarks().forEach(function (id) { set[id] = true; });
        var shown = 0;
        for (var i = 0; i < cards.length; i++) {
          var href = cards[i].getAttribute('href') || '';
          var m = /[?&]p=([^&]+)/.exec(href) || /\/p\/([^.\/]+)\.html/.exec(href);
          var id = m ? decodeURIComponent(m[1]) : '';
          var ok = !active || !!set[id];
          cards[i].style.display = ok ? '' : 'none';
          if (ok) shown++;
        }
        if (active && !shown) showToast('当前列表里还没有收藏的文章');
      });
      bar.appendChild(btn);
    }

    var obs = new MutationObserver(inject);
    obs.observe(bar, { childList: true });
    inject();
  }

  /* ----------------------------------------------------------------------
     6. 同款 Q 版猫娘陪伴挂件（左下角，可收起，不挡正文）
     ---------------------------------------------------------------------- */
  function initMascot() {
    if (document.getElementById('ee-mascot')) return;
    // 文章页/首页/归档/关于都有，写作台不挂
    if (document.querySelector('main.admin')) return;

    var lines = [
      '慢慢读，慢慢想～ ✨',
      '今天也来逛博客啦？给你倒杯热茶 🍵',
      '点击右上角小圆球可以换 4 套氛围配色哦 🎨',
      '长文记得试试「沉浸阅读」+「轻雨声」🌧️',
      '摸摸头～遇到喜欢的文章别忘了点收藏 ★',
      '累了就伸个懒腰，远眺一下吧 💖'
    ];

    var hidden = false;
    try { hidden = localStorage.getItem(MASCOT_KEY) === '1'; } catch (e) { /* ignore */ }

    var root = document.createElement('div');
    root.id = 'ee-mascot';
    root.className = 'ee-mascot' + (hidden ? ' is-hidden' : '');

    var bubble = document.createElement('div');
    bubble.className = 'ee-mascot-bubble';
    root.appendChild(bubble);

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ee-mascot-close';
    closeBtn.setAttribute('aria-label', '收起猫娘');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      root.classList.add('is-hidden');
      try { localStorage.setItem(MASCOT_KEY, '1'); } catch (err) { /* ignore */ }
    });
    root.appendChild(closeBtn);

    var avatar = document.createElement('button');
    avatar.type = 'button';
    avatar.className = 'ee-mascot-avatar';
    avatar.setAttribute('aria-label', '戳一戳猫娘');
    var img = document.createElement('img');
    img.src = (location.pathname.indexOf('/p/') >= 0 ? '../' : '') + 'assets/img/mascot-chibi.png';
    img.alt = '猫娘陪伴';
    img.width = 68;
    img.height = 68;
    avatar.appendChild(img);

    var sayTimer = 0;
    function say(text) {
      bubble.textContent = text;
      bubble.classList.add('show');
      clearTimeout(sayTimer);
      sayTimer = setTimeout(function () { bubble.classList.remove('show'); }, 3200);
    }

    var idx = Math.floor(Math.random() * lines.length);
    avatar.addEventListener('click', function () {
      avatar.classList.remove('is-hop');
      void avatar.offsetWidth;
      avatar.classList.add('is-hop');
      say(lines[idx % lines.length]);
      idx++;
    });
    root.appendChild(avatar);

    var summon = document.createElement('button');
    summon.type = 'button';
    summon.className = 'ee-mascot-summon';
    summon.setAttribute('aria-label', '召唤猫娘');
    summon.title = '召唤猫娘';
    summon.textContent = '🐾';
    summon.addEventListener('click', function () {
      root.classList.remove('is-hidden');
      try { localStorage.removeItem(MASCOT_KEY); } catch (err) { /* ignore */ }
      say('喵～我回来啦！');
    });
    root.appendChild(summon);

    document.body.appendChild(root);
  }

  document.addEventListener('DOMContentLoaded', function () {
    initParticles();
    initSpotlight();
    initPostTools();
    initBookmarkBar();
    initMascot();
  });
})();
