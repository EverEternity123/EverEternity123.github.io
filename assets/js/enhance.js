/* ==========================================================================
   enhance.js — 氛围粒子 / 卡片聚光灯 / 长文目录 / 本地收藏与进度记忆 /
                划词金句 / Q版猫娘陪伴挂件
   零依赖 · 仅在前台公开页面加载（不影响写作台）
   ========================================================================== */
(function () {
  'use strict';

  var BM_KEY = 'ee-bookmarks';
  var POS_PREFIX = 'ee-readpos:';

  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function assetPrefix() {
    if (document.querySelector('base')) return '';
    if (/^https?:$/.test(location.protocol)) return '/';
    return location.pathname.indexOf('/p/') >= 0 ? '../' : '';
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
    if (!el && document.body) {
      el = document.createElement('div');
      el.id = 'toast';
      el.className = 'toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('err');
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { el.classList.remove('show'); }, 2400);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('copy failed'));
    });
  }

  /* ----------------------------------------------------------------------
     1. 层次氛围微粒画布（3层景深 + 滚动惯性拖尾 + 指针微风连线 + 4套双色和声）
        严格尊重 prefers-reduced-motion 与页面可见性（后台标签自动停帧）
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
    var stopped = false;
    var isMobile = window.innerWidth < 760;
    var count = isMobile ? 26 : 52;
    var pts = [];
    var mouse = { x: -9999, y: -9999, active: false };
    var lastY = window.scrollY || 0;
    var scrollVel = 0;
    var cachedTints = ['180, 110, 40', '88, 148, 118'];
    var cachedDark = false;

    function refreshPaletteTints() {
      cachedDark = document.documentElement.getAttribute('data-theme') === 'dark';
      var pal = document.documentElement.getAttribute('data-palette') || 'warm';
      if (pal === 'aurora') cachedTints = cachedDark ? ['138, 180, 255', '88, 214, 255'] : ['99, 102, 241', '56, 189, 248'];
      else if (pal === 'mist') cachedTints = cachedDark ? ['103, 194, 205', '132, 214, 180'] : ['29, 111, 122', '61, 145, 132'];
      else if (pal === 'dusk') cachedTints = cachedDark ? ['238, 152, 174', '194, 158, 240'] : ['168, 75, 92', '156, 112, 188'];
      else cachedTints = cachedDark ? ['238, 184, 118', '138, 196, 165'] : ['180, 110, 40', '88, 148, 118'];
    }

    function resize() {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (var i = 0; i < pts.length; i++) {
        if (pts[i].x > w + 16) pts[i].x = Math.random() * w;
        if (pts[i].y > h + 20) pts[i].y = Math.random() * h;
      }
    }

    function spawn() {
      pts = [];
      for (var i = 0; i < count; i++) {
        var z = 0.35 + Math.random() * 0.65;
        pts.push({
          x: Math.random() * (w || 1200),
          y: Math.random() * (h || 800),
          z: z,
          r: (0.8 + Math.random() * 1.8) * (0.65 + z * 0.55),
          vx: (Math.random() - 0.5) * 0.24 * z,
          vy: (-0.08 - Math.random() * 0.22) * z,
          a: (0.16 + Math.random() * 0.36) * (0.6 + z * 0.5),
          p: Math.random() * Math.PI * 2,
          tone: i % 2
        });
      }
    }

    window.addEventListener('ee:theme-change', refreshPaletteTints);

    window.addEventListener('scroll', function () {
      var curY = window.scrollY || 0;
      var dy = curY - lastY;
      lastY = curY;
      scrollVel = Math.max(-42, Math.min(42, scrollVel + dy * 0.16));
    }, { passive: true });

    if (!isMobile) {
      window.addEventListener('pointermove', function (e) {
        if (e.pointerType === 'touch') return;
        mouse.x = e.clientX;
        mouse.y = e.clientY;
        mouse.active = true;
      }, { passive: true });
      window.addEventListener('pointerleave', function () {
        mouse.active = false;
      });
    }

    function tick() {
      if (stopped || document.hidden) { raf = 0; return; }
      ctx.clearRect(0, 0, w, h);
      var tints = cachedTints;
      var dark = cachedDark;
      var scale = dark ? 1 : 0.68;

      var maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      var progress = Math.max(0, Math.min(1, (window.scrollY || 0) / maxScroll));
      var progBoost = 1 + progress * 0.28;

      scrollVel *= 0.88;
      if (Math.abs(scrollVel) < 0.04) scrollVel = 0;
      var speedMag = Math.abs(scrollVel);

      for (var i = 0; i < pts.length; i++) {
        var pt = pts[i];
        var boostY = -scrollVel * pt.z * 0.45;

        if (mouse.active) {
          var dx = pt.x - mouse.x;
          var dy = pt.y - mouse.y;
          var d2 = dx * dx + dy * dy;
          if (d2 > 1 && d2 < 12100) {
            var dist = Math.sqrt(d2);
            var force = (1 - dist / 110) * 0.55 * pt.z;
            pt.x += (dx / dist) * force;
            pt.y += (dy / dist) * force;
          }
        }

        pt.x += pt.vx;
        pt.y += pt.vy + boostY;
        pt.p += 0.016 + speedMag * 0.002;

        if (pt.y < -20) { pt.y = h + 20; pt.x = Math.random() * w; }
        if (pt.y > h + 20) { pt.y = -20; pt.x = Math.random() * w; }
        if (pt.x < -16) pt.x = w + 16;
        if (pt.x > w + 16) pt.x = -16;

        var rgb = tints[pt.tone];
        var alpha = Math.min(0.75, pt.a * (0.68 + 0.32 * Math.sin(pt.p)) * scale * progBoost);

        if (speedMag > 1.2) {
          var streak = Math.min(26, speedMag * pt.z * 1.15);
          var dir = scrollVel > 0 ? 1 : -1;
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y);
          ctx.lineTo(pt.x, pt.y + dir * streak);
          ctx.strokeStyle = 'rgba(' + rgb + ',' + (alpha * 0.55).toFixed(3) + ')';
          ctx.lineWidth = Math.max(0.9, pt.r * 0.9);
          ctx.lineCap = 'round';
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(' + rgb + ',' + alpha.toFixed(3) + ')';
        ctx.fill();

        if (mouse.active && pt.z > 0.55) {
          var mdx = pt.x - mouse.x;
          var mdy = pt.y - mouse.y;
          var md = Math.sqrt(mdx * mdx + mdy * mdy);
          if (md < 95) {
            ctx.beginPath();
            ctx.moveTo(pt.x, pt.y);
            ctx.lineTo(mouse.x, mouse.y);
            ctx.strokeStyle = 'rgba(' + rgb + ',' + ((1 - md / 95) * (dark ? 0.14 : 0.09)).toFixed(3) + ')';
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }
      }
      raf = window.requestAnimationFrame(tick);
    }

    function startLoop() {
      if (!stopped && !document.hidden && !raf) {
        raf = window.requestAnimationFrame(tick);
      }
    }

    function stopLoop() {
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
    }

    refreshPaletteTints();
    resize();
    spawn();
    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stopLoop();
      else startLoop();
    });

    // 若用户运行中开启了系统「减少动态效果」，立即停帧并隐藏画布
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      var onMotion = function (e) {
        if (e.matches) {
          stopped = true;
          stopLoop();
          ctx.clearRect(0, 0, w, h);
          canvas.style.display = 'none';
        } else {
          stopped = false;
          canvas.style.display = '';
          startLoop();
        }
      };
      if (mq.addEventListener) mq.addEventListener('change', onMotion);
      else if (mq.addListener) mq.addListener(onMotion);
    }

    startLoop();
  }

  /* ----------------------------------------------------------------------
     2. 卡片鼠标聚光灯（Card Spotlight，触摸屏与减少动画模式自动跳过）
     ---------------------------------------------------------------------- */
  function initSpotlight() {
    if (reduceMotion()) return;
    var selector = '.hero-inner, .post-card, .year-group, .page-head, .stat-card, .about-hero, .notfound-card';
    document.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch') return;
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
     4. 文章页增强：自动目录（TOC）+ 收藏 + 长文阅读进度记忆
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
      for (var k = 0; k < links.length; k++) {
        if (links[k].el.getBoundingClientRect().top <= 136) active = links[k];
      }
      for (var j = 0; j < links.length; j++) {
        links[j].a.classList.toggle('active', links[j] === active);
      }
    }
    window.addEventListener('scroll', syncActive, { passive: true });
    window.addEventListener('resize', syncActive, { passive: true });
    syncActive();
  }

  function initPostTools() {
    var bodyEl = document.getElementById('post-body');
    if (!bodyEl) return;

    var mounted = false;

    function isRealPostContent() {
      var cur = document.getElementById('post-body');
      if (!cur || !cur.children.length) return false;
      if (cur.querySelector('.ee-skel-article')) return false;
      return true;
    }

    function mountWhenReady(detailPost) {
      if (mounted) return true;
      if (!isRealPostContent()) return false;
      mounted = true;

      var curBody = document.getElementById('post-body');
      var postId = (detailPost && detailPost.id) || currentPostId();

      buildTOC(curBody);

      // 挂载收藏按钮
      var tools = document.querySelector('#ai-intro .ai-tools');
      if (tools && postId && !document.getElementById('btn-bookmark')) {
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
            pill.innerHTML = '继续阅读（' + Math.round(saved * 100) + '%） <span class="x" aria-hidden="true">×</span>';
            pill.addEventListener('click', function (ev) {
              if (ev.target && ev.target.classList && ev.target.classList.contains('x')) {
                pill.remove();
                return;
              }
              window.scrollTo({
                top: Math.round(saved * (document.documentElement.scrollHeight - window.innerHeight)),
                behavior: 'smooth'
              });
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

    // 1. 优先响应 app.js 的精准事件（支持动态页与预渲染页）
    window.addEventListener('ee:post-rendered', function (ev) {
      mountWhenReady(ev && ev.detail && ev.detail.post);
    });

    // 2. 兜底：若预渲染页已就绪或 DOM 变更完成
    if (!mountWhenReady(null)) {
      var obs = new MutationObserver(function () {
        if (mountWhenReady(null)) obs.disconnect();
      });
      obs.observe(bodyEl, { childList: true });
    }
  }

  /* ----------------------------------------------------------------------
     5. 常驻 Q 版猫娘陪伴挂件（3形态 / 9动作 / 拖拽 / 滚轮缩放 / 零重叠气泡）
     ---------------------------------------------------------------------- */
  function initMascot() {
    if (document.getElementById('ee-mascot')) return;
    if (document.querySelector('main.admin')) return;

    var basePrefix = assetPrefix();
    var MODE_KEY = 'ee-pet-mode';
    var SCALE_KEY = 'ee-pet-scale';
    var POS_KEY = 'ee-pet-pos';
    var HIDE_KEY = 'ee-pet-hidden';

    var QUIPS = [
      '喵呜~ 今天也要慢慢读、慢慢想哦 ✨',
      '摸摸头好舒服呀，紫蓝猫耳都要竖起来啦 💖',
      '按 ⌘K / Ctrl+K 可以秒开全局搜索与快捷指令哦 ⌨️',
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
    var startHidden = false;
    try { startHidden = localStorage.getItem(HIDE_KEY) === '1'; } catch (e) {}
    root.className = 'ee-mascot' + (startHidden ? ' is-hidden' : '');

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
      '<button type="button" data-act="random" title="随便推荐一篇">🎲<span>推荐</span></button>' +
      '<button type="button" data-act="shrink" title="缩小">−<span>缩小</span></button>' +
      '<button type="button" data-act="grow" title="放大">+<span>放大</span></button>' +
      '<button type="button" data-act="hide" title="隐藏猫娘">🙈<span>隐藏</span></button>';
    root.appendChild(actions);

    var summon = document.createElement('button');
    summon.type = 'button';
    summon.id = 'ee-mascot-summon';
    summon.className = 'ee-mascot-summon';
    summon.setAttribute('aria-label', '开启猫娘');
    summon.title = '开启猫娘';
    summon.innerHTML = '🐾';

    document.body.appendChild(summon);
    document.body.appendChild(root);

    var sayTimer = 0;
    function syncBubbleOffset() {
      var above = root.classList.contains('actions-above');
      var open = root.classList.contains('actions-open') || root.matches(':hover') || root.matches(':focus-within');
      if (above && open) {
        // 优先使用未受 transform: scale(...) 影响的布局高度 offsetHeight，避免过渡帧测量偏矮导致气泡重叠
        var ah = actions.offsetHeight || Math.ceil(actions.getBoundingClientRect().height) || 46;
        root.style.setProperty('--ee-bubble-gap', Math.ceil(ah + 20) + 'px');
      } else {
        root.style.setProperty('--ee-bubble-gap', '14px');
      }
    }

    function say(text, ms) {
      if (root.classList.contains('is-hidden')) return;
      bubble.textContent = text;
      syncBubbleOffset();
      requestAnimationFrame(syncBubbleOffset);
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

    function shouldAnimateSheet() {
      return MODES[modeIdx].type === 'sheet' &&
             !document.hidden &&
             !root.classList.contains('is-hidden');
    }

    function renderLoop(ts) {
      if (!shouldAnimateSheet()) {
        rafId = 0;
        return;
      }
      if (sheetReady && ctx) {
        var cfg = ANIMS[currAnim] || ANIMS.idle;
        if (ts - lastFrameTs >= 1000 / cfg.fps) {
          lastFrameTs = ts;
          ctx.clearRect(0, 0, CELL_W, CELL_H);
          ctx.drawImage(sheetImg, frameIdx * CELL_W, cfg.row * CELL_H, CELL_W, CELL_H, 0, 0, CELL_W, CELL_H);
          frameIdx = (frameIdx + 1) % cfg.frames;
        }
      }
      rafId = window.requestAnimationFrame(renderLoop);
    }

    function syncSheetLoop() {
      if (shouldAnimateSheet()) {
        if (!rafId) rafId = window.requestAnimationFrame(renderLoop);
      } else if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    document.addEventListener('visibilitychange', syncSheetLoop);

    function applyMode() {
      var m = MODES[modeIdx];
      try { localStorage.setItem(MODE_KEY, String(modeIdx)); } catch (e) {}
      if (m.type === 'sheet') {
        ensureSheet();
        img.style.display = 'none';
        canvas.style.display = 'block';
      } else {
        img.src = m.url;
        img.style.display = 'block';
        canvas.style.display = 'none';
      }
      syncSheetLoop();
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
      var ah = actions.offsetHeight || 46;
      var aw = actions.offsetWidth || 320;
      var halfW = Math.min(185, Math.ceil(aw / 2) + 12);
      var spaceLeft = left + width / 2;
      var spaceRight = window.innerWidth - spaceLeft;
      root.classList.toggle('actions-above', top + height > window.innerHeight - Math.max(80, ah + 28));
      root.classList.toggle('actions-left', spaceLeft < halfW && spaceLeft <= spaceRight);
      root.classList.toggle('actions-right', spaceRight < halfW && spaceRight < spaceLeft);
      root.classList.toggle('bubble-right', left < 145);
    }

    var logicalLeft = null, logicalTop = null;

    function clampPos(targetL, targetT, lockDir) {
      var w = Math.round(118 * petScale);
      var h = Math.round(128 * petScale);
      var rect = wrap.getBoundingClientRect();
      var pad = 6;
      var maxL = Math.max(pad, window.innerWidth - w - pad);
      var maxT = Math.max(pad, window.innerHeight - h - pad);
      var curL = targetL !== null ? targetL : (logicalLeft !== null ? logicalLeft : rect.left);
      var curT = targetT !== null ? targetT : (logicalTop !== null ? logicalTop : rect.top);
      var cl = Math.max(pad, Math.min(maxL, curL));
      var ct = Math.max(pad, Math.min(maxT, curT));
      logicalLeft = cl;
      logicalTop = ct;
      if (targetL !== null || targetT !== null || Math.abs(cl - rect.left) > 1 || Math.abs(ct - rect.top) > 1) {
        root.style.right = 'auto';
        root.style.bottom = 'auto';
        root.style.left = Math.round(cl) + 'px';
        root.style.top = Math.round(ct) + 'px';
        try { localStorage.setItem(POS_KEY, JSON.stringify({ left: Math.round(cl), top: Math.round(ct) })); } catch (e) {}
      }
      if (!lockDir) updateDirs(cl, ct, w, h);
      syncBubbleOffset();
    }

    function applyScale(silent, anchorBtn, prevScale) {
      var oldScale = (typeof prevScale === 'number') ? prevScale : petScale;
      var oldW = Math.round(118 * oldScale);
      var oldH = Math.round(128 * oldScale);
      var newW = Math.round(118 * petScale);
      var newH = Math.round(128 * petScale);
      try { localStorage.setItem(SCALE_KEY, petScale.toFixed(2)); } catch (e) {}

      if (anchorBtn) {
        if (logicalLeft === null || logicalTop === null) {
          var r = root.getBoundingClientRect();
          logicalLeft = r.left;
          logicalTop = r.top;
        }
        var dw = newW - oldW;
        var dh = newH - oldH;
        var dx = root.classList.contains('actions-left') ? 0
               : root.classList.contains('actions-right') ? -dw
               : -dw / 2;
        var dy = root.classList.contains('actions-above') ? 0 : -dh;
        root.classList.add('is-resizing');
        clampPos(logicalLeft + dx, logicalTop + dy, true);
        clearTimeout(applyScale._rt);
        applyScale._rt = setTimeout(function () {
          root.classList.remove('is-resizing');
          syncBubbleOffset();
        }, 350);
      }

      wrap.style.width = newW + 'px';
      wrap.style.height = newH + 'px';
      if (!silent) showToast('猫娘大小：' + Math.round(petScale * 100) + '%');
      if (!anchorBtn) clampPos(null, null, false);
    }

    function adjustScale(delta, anchorBtn) {
      var prev = petScale;
      var next = Math.max(0.45, Math.min(2.0, +(petScale + delta).toFixed(2)));
      if (next === prev) return;
      petScale = next;
      applyScale(false, anchorBtn, prev);
    }

    function setHidden(hidden, silent) {
      var hide = !!hidden;
      root.classList.remove('actions-open');
      root.classList.toggle('is-hidden', hide);
      summon.classList.toggle('show', hide);
      try {
        if (hide) localStorage.setItem(HIDE_KEY, '1');
        else localStorage.removeItem(HIDE_KEY);
      } catch (e) {}
      syncSheetLoop();
      if (!hide) {
        clampPos(null, null, false);
        if (!silent) say('喵～我回来啦！✨');
      } else if (!silent) {
        showToast('猫娘已隐藏，点左下角 🐾 可随时开启');
      }
    }

    summon.addEventListener('click', function () { setHidden(false); });
    summon.classList.toggle('show', startHidden);

    var savedPos = null;
    try {
      savedPos = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
        root.style.right = 'auto';
        root.style.bottom = 'auto';
        root.style.left = savedPos.left + 'px';
        root.style.top = savedPos.top + 'px';
        logicalLeft = savedPos.left;
        logicalTop = savedPos.top;
      }
    } catch (e) { savedPos = null; }

    applyMode();
    applyScale(true);
    if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
      clampPos(savedPos.left, savedPos.top, false);
    }
    window.addEventListener('resize', function () { clampPos(null, null, false); }, { passive: true });

    // 滚轮缩放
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
      try { wrap.setPointerCapture && wrap.setPointerCapture(e.pointerId); } catch (err) {}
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
      if (moved) clampPos(sl + dx, st + dy, false);
    });
    function endPointer(e) {
      if (!dragging) return;
      dragging = false;
      try {
        if (e && e.pointerId != null && wrap.releasePointerCapture) {
          wrap.releasePointerCapture(e.pointerId);
        }
      } catch (err) {}
      wrap.classList.remove('is-press', 'is-drag');
      wrap.style.removeProperty('--ee-tilt');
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
    actions.addEventListener('transitionend', syncBubbleOffset);

    actions.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-act]') : null;
      if (!btn) return;
      var act = btn.getAttribute('data-act');
      if (act === 'wave') {
        isSleeping = false;
        wrap.classList.remove('pet-sleep');
        if (MODES[modeIdx].type === 'sheet') setAnim('wave', 1800);
        else {
          wrap.classList.add('pet-vibe');
          setTimeout(function () { if (!isVibing) wrap.classList.remove('pet-vibe'); }, 1400);
        }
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
      } else if (act === 'random') {
        spawnParticle('🎲');
        say('带你去逛一篇旧文喵~');
        setTimeout(function () {
          if (window.EE_AMBIENCE && window.EE_AMBIENCE.goRandomPost) window.EE_AMBIENCE.goRandomPost();
        }, 280);
      } else if (act === 'shrink') {
        adjustScale(-0.14, btn);
      } else if (act === 'grow') {
        adjustScale(0.14, btn);
      } else if (act === 'hide') {
        setHidden(true);
      }
    });

    // 暴露给命令面板（cmdk.js）控制猫娘显隐
    window.EE_MASCOT = {
      isHidden: function () { return root.classList.contains('is-hidden'); },
      setHidden: setHidden,
      toggleHidden: function () { setHidden(!root.classList.contains('is-hidden')); },
      say: say,
      nextMode: function () {
        modeIdx = (modeIdx + 1) % MODES.length;
        applyMode();
        say('已切换为：' + MODES[modeIdx].name + ' ✨');
      }
    };
  }

  /* ----------------------------------------------------------------------
     6. 平滑切页过渡（不支持原生 View Transitions 时的轻度降级）
     ---------------------------------------------------------------------- */
  function initPageTransitions() {
    if (reduceMotion()) return;
    window.addEventListener('pageshow', function () {
      document.documentElement.classList.remove('ee-page-leaving');
    });
    if (window.CSS && CSS.supports && CSS.supports('view-transition-name', 'root')) {
      return;
    }
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      if (a.target && a.target !== '_self') return;
      if (a.hasAttribute('download')) return;
      var raw = a.getAttribute('href') || '';
      if (!raw || raw.charAt(0) === '#' || /^javascript:|^mailto:|^tel:/i.test(raw)) return;
      var url;
      try { url = new URL(a.href, location.href); } catch (err) { return; }
      if (url.origin !== location.origin) return;
      if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
      e.preventDefault();
      document.documentElement.classList.add('ee-page-leaving');
      setTimeout(function () { location.href = url.href; }, 165);
    });
  }

  /* ----------------------------------------------------------------------
     7. 划词金句浮层（复制金句 / Canvas 一键生成金句图）
     ---------------------------------------------------------------------- */
  function initQuoteTools() {
    var bodyEl = document.getElementById('post-body');
    if (!bodyEl) return;

    var bar = document.createElement('div');
    bar.id = 'ee-quote-bar';
    bar.className = 'ee-quote-bar';
    bar.hidden = true;
    bar.innerHTML =
      '<button type="button" data-q="copy">📋 复制金句</button>' +
      '<button type="button" data-q="card">🖼️ 生成金句图</button>';
    document.body.appendChild(bar);

    var curText = '';
    function hideBar() { bar.hidden = true; curText = ''; }

    function checkSel() {
      if (document.querySelector('.ee-cmdk-backdrop.is-open, .ee-kbd-backdrop.is-open')) {
        hideBar();
        return;
      }
      var curBody = document.getElementById('post-body');
      if (!curBody) { hideBar(); return; }
      var sel = window.getSelection && window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) { hideBar(); return; }
      var range = sel.getRangeAt(0);
      if (!curBody.contains(range.commonAncestorContainer)) { hideBar(); return; }
      var txt = sel.toString().replace(/\s+/g, ' ').trim();
      if (txt.length < 6 || txt.length > 360) { hideBar(); return; }
      curText = txt;
      var rect = range.getBoundingClientRect();
      bar.hidden = false;
      var bw = bar.offsetWidth || 200;
      var left = Math.max(12, Math.min(window.innerWidth - bw - 12, rect.left + rect.width / 2 - bw / 2));
      var top = Math.max(14, rect.top - 48);
      bar.style.left = Math.round(left) + 'px';
      bar.style.top = Math.round(top) + 'px';
    }

    document.addEventListener('mouseup', function () { setTimeout(checkSel, 20); });
    document.addEventListener('touchend', function () { setTimeout(checkSel, 80); });
    document.addEventListener('mousedown', function (e) {
      if (!bar.hidden && !bar.contains(e.target)) hideBar();
    });
    window.addEventListener('scroll', hideBar, { passive: true });

    function renderQuoteCard(quote) {
      var title = (document.getElementById('post-title') && document.getElementById('post-title').textContent) || 'Ever Eternity';
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      var W = 900, pad = 72;
      var c = document.createElement('canvas');
      var ctx = c.getContext('2d');
      ctx.font = '500 32px Georgia, "Songti SC", "Noto Serif SC", serif';

      var maxW = W - pad * 2;
      var lines = [], line = '';
      for (var i = 0; i < quote.length; i++) {
        var ch = quote[i];
        var test = line + ch;
        if (ctx.measureText(test).width > maxW && line) {
          lines.push(line);
          line = ch;
        } else {
          line = test;
        }
      }
      if (line) lines.push(line);

      var lineH = 54;
      var H = Math.max(420, 210 + lines.length * lineH + 110);
      c.width = W;
      c.height = H;

      var grad = ctx.createLinearGradient(0, 0, W, H);
      if (dark) {
        grad.addColorStop(0, '#18151c');
        grad.addColorStop(1, '#121826');
      } else {
        grad.addColorStop(0, '#fdf8f0');
        grad.addColorStop(1, '#f2f6f8');
      }
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);

      ctx.strokeStyle = dark ? 'rgba(232,165,94,0.28)' : 'rgba(180,83,9,0.22)';
      ctx.lineWidth = 2;
      ctx.strokeRect(28, 28, W - 56, H - 56);

      ctx.fillStyle = dark ? 'rgba(232,165,94,0.45)' : 'rgba(180,83,9,0.32)';
      ctx.font = '700 84px Georgia, serif';
      ctx.fillText('“', pad - 8, 126);

      ctx.fillStyle = dark ? '#eee8df' : '#2b2723';
      ctx.font = '500 32px Georgia, "Songti SC", "Noto Serif SC", serif';
      for (var k = 0; k < lines.length; k++) {
        ctx.fillText(lines[k], pad, 186 + k * lineH);
      }

      var footY = H - 86;
      ctx.fillStyle = dark ? 'rgba(255,255,255,0.14)' : 'rgba(43,39,35,0.12)';
      ctx.fillRect(pad, footY - 28, 72, 2);

      ctx.fillStyle = dark ? '#b8b0a5' : '#6b6258';
      ctx.font = '500 22px -apple-system, "PingFang SC", sans-serif';
      var shortT = title.length > 26 ? title.slice(0, 25) + '…' : title;
      ctx.fillText('——《' + shortT + '》', pad, footY + 6);

      ctx.fillStyle = dark ? '#8a8278' : '#968b7e';
      ctx.font = '400 18px -apple-system, "PingFang SC", sans-serif';
      ctx.fillText('Ever Eternity · evereternity123.github.io', pad, footY + 38);

      var dataUrl = c.toDataURL('image/png');
      var modal = document.createElement('div');
      modal.className = 'ee-quote-modal';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-label', '金句卡片预览');
      modal.innerHTML =
        '<div class="ee-quote-sheet">' +
          '<img src="' + dataUrl + '" alt="金句卡片">' +
          '<div class="ee-quote-ops">' +
            '<a class="btn btn-primary" download="quote-' + Date.now() + '.png" href="' + dataUrl + '">保存金句图</a>' +
            '<button type="button" class="btn" data-close>关闭</button>' +
          '</div>' +
        '</div>';

      function closeModal() {
        document.removeEventListener('keydown', onModalKey);
        if (modal.parentNode) modal.remove();
      }
      function onModalKey(ev) {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          closeModal();
        }
      }

      modal.addEventListener('click', function (ev) {
        if (ev.target === modal || (ev.target.hasAttribute && ev.target.hasAttribute('data-close'))) {
          closeModal();
        }
      });
      document.addEventListener('keydown', onModalKey);
      document.body.appendChild(modal);
    }

    bar.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-q]') : null;
      if (!btn || !curText) return;
      var q = btn.getAttribute('data-q');
      var text = curText;
      hideBar();
      if (q === 'copy') {
        var title = (document.getElementById('post-title') && document.getElementById('post-title').textContent) || '';
        var clip = '「' + text + '」\n——《' + title + '》 ' + location.href;
        copyText(clip).then(function () { showToast('已复制金句 📋'); }, function () {});
      } else if (q === 'card') {
        renderQuoteCard(text);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initPageTransitions();
    initParticles();
    initSpotlight();
    initPostTools();
    initMascot();
    initQuoteTools();
  });
})();
