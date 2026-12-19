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
     6. 同款常驻 Q 版猫娘陪伴挂件（参考 2612 工作台：3形态/9动作/拖拽/滚轮缩放）
     ---------------------------------------------------------------------- */
  function initMascot() {
    if (document.getElementById('ee-mascot')) return;
    if (document.querySelector('main.admin')) return;

    var basePrefix = location.pathname.indexOf('/p/') >= 0 ? '../' : '';
    var MODE_KEY = 'ee-pet-mode';
    var SCALE_KEY = 'ee-pet-scale';
    var POS_KEY = 'ee-pet-pos';

    var QUIPS = [
      '喵呜~ 今天也要慢慢读、慢慢想哦 ✨',
      '摸摸头好舒服呀，紫蓝猫耳都要竖起来啦 💖',
      '点右上角小圆球可以展开 4 套氛围配色哦 🎨',
      '长文记得试试「沉浸阅读」+「轻雨声」🌧️',
      '遇到喜欢的文章别忘了点「☆ 收藏」★',
      '累了就伸个懒腰，远眺一下窗外吧 🍵',
      '鼠标滚轮或者点 +/- 可以调我的大小哦~',
      '按住我就能拖到屏幕任意角落啦！',
      '点 🔄 可以切换 Q 版、正比和 9 动作帧动画精灵 ✨'
    ];

    var CELL_W = 192, CELL_H = 208;
    var ANIMS = {
      idle:     { row: 0, frames: 6, fps: 5 },
      runRight: { row: 1, frames: 8, fps: 10 },
      runLeft:  { row: 2, frames: 8, fps: 10 },
      wave:     { row: 3, frames: 4, fps: 6 },
      jump:     { row: 4, frames: 5, fps: 8 },
      sleep:    { row: 5, frames: 8, fps: 3 },
      cheer:    { row: 6, frames: 6, fps: 7 },
      dance:    { row: 7, frames: 6, fps: 8 },
      wink:     { row: 8, frames: 6, fps: 6 }
    };

    var MODES = [
      { type: 'img', url: basePrefix + 'assets/img/mascot-chibi.png', name: 'Q 版猫娘' },
      { type: 'img', url: basePrefix + 'assets/img/gemini/02_gemini_adult.png', name: '正比猫娘' },
      { type: 'sheet', url: basePrefix + 'assets/img/gemini/spritesheet.webp', name: '9 动作精灵' }
    ];

    var modeIdx = 0;
    try { modeIdx = Math.max(0, Number(localStorage.getItem(MODE_KEY) || 0)) % MODES.length; } catch (e) {}
    var defaultScale = window.innerWidth <= 760 ? 0.66 : 0.88;
    var petScale = defaultScale;
    try {
      var ss = Number(localStorage.getItem(SCALE_KEY) || 0);
      if (ss >= 0.45 && ss <= 2.0) petScale = ss;
    } catch (e) {}

    var isSleeping = false, isVibing = false;
    var currAnim = 'idle', frameIdx = 0, lastFrameTs = 0, tempAnimTimer = 0;
    var sheetImg = null, sheetReady = false, rafId = 0;

    var root = document.createElement('div');
    root.id = 'ee-mascot';
    root.className = 'ee-mascot';

    var bubble = document.createElement('div');
    bubble.className = 'ee-mascot-bubble';
    root.appendChild(bubble);

    var wrap = document.createElement('div');
    wrap.className = 'ee-mascot-wrap';

    var img = document.createElement('img');
    img.className = 'ee-mascot-img';
    img.alt = '猫娘陪伴';
    img.draggable = false;

    var canvas = document.createElement('canvas');
    canvas.className = 'ee-mascot-canvas';
    canvas.width = CELL_W;
    canvas.height = CELL_H;
    var ctx = canvas.getContext && canvas.getContext('2d');

    wrap.appendChild(img);
    wrap.appendChild(canvas);
    root.appendChild(wrap);

    var actions = document.createElement('div');
    actions.className = 'ee-mascot-actions';
    actions.innerHTML =
      '<button type="button" data-act="wave" title="挥手">👋<span>挥手</span></button>' +
      '<button type="button" data-act="jump" title="跳跃">⬆️<span>跳跃</span></button>' +
      '<button type="button" data-act="sleep" title="睡觉">💤<span>睡觉</span></button>' +
      '<button type="button" data-act="dance" title="摇摆">💃<span>摇摆</span></button>' +
      '<button type="button" data-act="mode" title="切换形态">🔄<span>形态</span></button>' +
      '<button type="button" data-act="shrink" title="缩小">−<span>缩小</span></button>' +
      '<button type="button" data-act="grow" title="放大">+<span>放大</span></button>';
    root.appendChild(actions);

    document.body.appendChild(root);

    var sayTimer = 0;
    function syncBubbleOffset() {
      if (root.classList.contains('actions-above') && root.classList.contains('actions-open')) {
        var h = actions.offsetHeight || 42;
        root.style.setProperty('--ee-bubble-gap', (h + 16) + 'px');
      } else {
        root.style.setProperty('--ee-bubble-gap', '12px');
      }
    }
    function say(text, ms) {
      bubble.textContent = text;
      syncBubbleOffset();
      bubble.classList.add('show');
      clearTimeout(sayTimer);
      sayTimer = setTimeout(function () { bubble.classList.remove('show'); }, ms || 3200);
    }

    function spawnParticle(emoji) {
      var el = document.createElement('div');
      el.className = 'ee-pet-heart';
      el.textContent = emoji;
      wrap.appendChild(el);
      setTimeout(function () { if (el.parentNode) el.remove(); }, 950);
    }

    function ensureSheet() {
      if (sheetImg) return;
      sheetImg = new Image();
      sheetImg.onload = function () { sheetReady = true; };
      sheetImg.src = MODES[2].url;
      say('正在加载 9 动作精灵形态…', 2200);
    }

    function renderLoop(ts) {
      if (MODES[modeIdx].type === 'sheet' && sheetReady && ctx) {
        var cfg = ANIMS[currAnim] || ANIMS.idle;
        if (ts - lastFrameTs >= 1000 / cfg.fps) {
          lastFrameTs = ts;
          ctx.clearRect(0, 0, CELL_W, CELL_H);
          ctx.drawImage(sheetImg, frameIdx * CELL_W, cfg.row * CELL_H, CELL_W, CELL_H, 0, 0, CELL_W, CELL_H);
          frameIdx = (frameIdx + 1) % cfg.frames;
        }
      }
      if (MODES[modeIdx].type === 'sheet') rafId = window.requestAnimationFrame(renderLoop);
      else rafId = 0;
    }

    function applyMode() {
      var m = MODES[modeIdx];
      try { localStorage.setItem(MODE_KEY, String(modeIdx)); } catch (e) {}
      if (m.type === 'sheet') {
        ensureSheet();
        img.style.display = 'none';
        canvas.style.display = 'block';
        if (!rafId) rafId = window.requestAnimationFrame(renderLoop);
      } else {
        img.src = m.url;
        img.style.display = 'block';
        canvas.style.display = 'none';
        if (rafId) { window.cancelAnimationFrame(rafId); rafId = 0; }
      }
    }

    function setAnim(name, durationMs) {
      if (!ANIMS[name]) return;
      currAnim = name;
      frameIdx = 0;
      clearTimeout(tempAnimTimer);
      if (durationMs > 0) {
        tempAnimTimer = setTimeout(function () {
          if (isSleeping) currAnim = 'sleep';
          else if (isVibing) currAnim = 'dance';
          else currAnim = 'idle';
          frameIdx = 0;
        }, durationMs);
      }
    }

    function updateDirs(left, top, width, height) {
      root.classList.toggle('actions-above', top + height > window.innerHeight - 76);
      root.classList.toggle('actions-left', left < 180);
      root.classList.toggle('actions-right', left + width > window.innerWidth - 180);
      root.classList.toggle('bubble-right', left < 140);
    }

    function clampPos(targetL, targetT) {
      var rect = wrap.getBoundingClientRect();
      var pad = 6;
      var maxL = Math.max(pad, window.innerWidth - rect.width - pad);
      var maxT = Math.max(pad, window.innerHeight - rect.height - pad);
      var curL = targetL !== null ? targetL : rect.left;
      var curT = targetT !== null ? targetT : rect.top;
      var cl = Math.max(pad, Math.min(maxL, curL));
      var ct = Math.max(pad, Math.min(maxT, curT));
      if (targetL !== null || targetT !== null || Math.abs(cl - rect.left) > 1 || Math.abs(ct - rect.top) > 1) {
        root.style.right = 'auto';
        root.style.bottom = 'auto';
        root.style.left = Math.round(cl) + 'px';
        root.style.top = Math.round(ct) + 'px';
        try { localStorage.setItem(POS_KEY, JSON.stringify({ left: Math.round(cl), top: Math.round(ct) })); } catch (e) {}
      }
      updateDirs(cl, ct, rect.width, rect.height);
    }

    function applyScale(silent, anchorBtn) {
      var oldW = wrap.offsetWidth || Math.round(118 * petScale);
      var oldH = wrap.offsetHeight || Math.round(128 * petScale);
      var newW = Math.round(118 * petScale);
      var newH = Math.round(128 * petScale);
      try { localStorage.setItem(SCALE_KEY, petScale.toFixed(2)); } catch (e) {}

      if (anchorBtn) {
        var r = root.getBoundingClientRect();
        var dw = newW - oldW;
        var dh = newH - oldH;
        // 计算锚点补偿：让正在按的「− / +」按钮在平滑缩放期间位置保持不动
        var dx = root.classList.contains('actions-left') ? 0
               : root.classList.contains('actions-right') ? -dw
               : -dw / 2;
        var dy = root.classList.contains('actions-above') ? 0 : -dh;
        root.classList.add('is-resizing');
        clampPos(r.left + dx, r.top + dy);
        clearTimeout(applyScale._rt);
        applyScale._rt = setTimeout(function () { root.classList.remove('is-resizing'); }, 350);
      }

      wrap.style.width = newW + 'px';
      wrap.style.height = newH + 'px';
      if (!silent) showToast('猫娘大小：' + Math.round(petScale * 100) + '%');
      if (!anchorBtn) clampPos(null, null);
    }

    function adjustScale(delta, anchorBtn) {
      var next = Math.max(0.45, Math.min(2.0, +(petScale + delta).toFixed(2)));
      if (next === petScale) return;
      petScale = next;
      applyScale(false, anchorBtn);
    }

    // 恢复上次位置
    try {
      var savedPos = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
        root.style.right = 'auto';
        root.style.bottom = 'auto';
        root.style.left = savedPos.left + 'px';
        root.style.top = savedPos.top + 'px';
      }
    } catch (e) {}

    applyMode();
    applyScale(true);
    window.addEventListener('resize', function () { clampPos(null, null); }, { passive: true });

    // 滚轮调大小
    wrap.addEventListener('wheel', function (e) {
      e.preventDefault();
      adjustScale(e.deltaY < 0 ? 0.1 : -0.1);
    }, { passive: false });

    // 拖拽 + Q弹按下/倾斜拖动/松手回弹 + 点击摸头
    var dragging = false, moved = false, sx = 0, sy = 0, sl = 0, st = 0, lastX = 0;
    wrap.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true;
      moved = false;
      sx = e.clientX;
      sy = e.clientY;
      lastX = e.clientX;
      var r = wrap.getBoundingClientRect();
      sl = r.left;
      st = r.top;
      wrap.classList.remove('is-hop', 'is-release');
      wrap.classList.add('is-press');
      wrap.setPointerCapture && wrap.setPointerCapture(e.pointerId);
    });
    wrap.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        moved = true;
        wrap.classList.remove('is-press');
        wrap.classList.add('is-drag');
        var vx = e.clientX - lastX;
        lastX = e.clientX;
        var tilt = Math.max(-6, Math.min(6, vx * 0.45));
        wrap.style.setProperty('--ee-tilt', tilt.toFixed(1) + 'deg');
      }
      if (moved) clampPos(sl + dx, st + dy);
    });
    function endPointer() {
      if (!dragging) return;
      dragging = false;
      wrap.classList.remove('is-press', 'is-drag');
      wrap.style.removeProperty('--ee-tilt');
      // 松手弹性回弹动画
      wrap.classList.remove('is-release');
      void wrap.offsetWidth;
      wrap.classList.add('is-release');
      setTimeout(function () { wrap.classList.remove('is-release'); }, 520);
      if (!moved) {
        isSleeping = false;
        wrap.classList.remove('pet-sleep');
        if (MODES[modeIdx].type === 'sheet') setAnim('cheer', 1800);
        else {
          wrap.classList.remove('is-hop');
          void wrap.offsetWidth;
          wrap.classList.add('is-hop');
        }
        spawnParticle(Math.random() > 0.5 ? '💖' : '✨');
        say(QUIPS[Math.floor(Math.random() * QUIPS.length)]);
      } else {
        spawnParticle('💫');
      }
    }
    wrap.addEventListener('pointerup', endPointer);
    wrap.addEventListener('pointercancel', endPointer);

    var actionsHideTimer = 0;
    function showActions() {
      clearTimeout(actionsHideTimer);
      root.classList.add('actions-open');
      syncBubbleOffset();
    }
    function hideActionsSoon() {
      clearTimeout(actionsHideTimer);
      actionsHideTimer = setTimeout(function () {
        root.classList.remove('actions-open');
        syncBubbleOffset();
      }, 450);
    }
    root.addEventListener('pointerenter', showActions);
    root.addEventListener('pointerleave', hideActionsSoon);
    actions.addEventListener('pointerenter', showActions);
    actions.addEventListener('pointerleave', hideActionsSoon);

    // 动作按钮
    actions.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-act]') : null;
      if (!btn) return;
      var act = btn.getAttribute('data-act');
      if (act === 'wave') {
        isSleeping = false;
        wrap.classList.remove('pet-sleep');
        if (MODES[modeIdx].type === 'sheet') setAnim('wave', 1800);
        else { wrap.classList.add('pet-vibe'); setTimeout(function () { if (!isVibing) wrap.classList.remove('pet-vibe'); }, 1400); }
        spawnParticle('👋');
        say('嗨嗨！我一直陪着你呢~ ✨');
      } else if (act === 'jump') {
        isSleeping = false;
        wrap.classList.remove('pet-sleep', 'is-hop');
        void wrap.offsetWidth;
        wrap.classList.add('is-hop');
        if (MODES[modeIdx].type === 'sheet') setAnim('jump', 1200);
        spawnParticle('🌟');
        say('起飞喵~！');
      } else if (act === 'sleep') {
        isSleeping = !isSleeping;
        isVibing = false;
        wrap.classList.toggle('pet-sleep', isSleeping);
        wrap.classList.remove('pet-vibe');
        if (MODES[modeIdx].type === 'sheet') setAnim(isSleeping ? 'sleep' : 'idle', 0);
        say(isSleeping ? '呼噜呼噜…小睡一会儿 💤' : '伸个懒腰，睡醒啦！☀️');
      } else if (act === 'dance') {
        isVibing = !isVibing;
        isSleeping = false;
        wrap.classList.remove('pet-sleep');
        wrap.classList.toggle('pet-vibe', isVibing);
        if (MODES[modeIdx].type === 'sheet') setAnim(isVibing ? 'dance' : 'idle', 0);
        spawnParticle('🎵');
        say(isVibing ? '跟着节奏一起摇摆喵~ 🎶' : '好啦，歇一会儿~');
      } else if (act === 'mode') {
        modeIdx = (modeIdx + 1) % MODES.length;
        applyMode();
        spawnParticle('🔄');
        say('已切换为：' + MODES[modeIdx].name + ' ✨');
      } else if (act === 'shrink') {
        adjustScale(-0.14, btn);
      } else if (act === 'grow') {
        adjustScale(0.14, btn);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initParticles();
    initSpotlight();
    initPostTools();
    initBookmarkBar();
    initMascot();
  });
})();
