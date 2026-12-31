/* ==========================================================================
   enhance.js — 氛围粒子 / 卡片聚光灯 / 长文目录 / 本地收藏与进度记忆 /
                划词金句 / Q版猫娘陪伴挂件
   零依赖 · 仅在前台公开页面加载（不影响写作台）
   ========================================================================== */
(function () {
  'use strict';

  var BM_KEY = 'ee-bookmarks';
  var POS_PREFIX = 'ee-readpos:';
  var HISTORY_KEY = 'ee-read-history';

  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function scrollSmooth(opts) {
    if (reduceMotion() && opts && opts.behavior === 'smooth') {
      var copy = Object.assign({}, opts, { behavior: 'auto' });
      window.scrollTo(copy);
      return;
    }
    window.scrollTo(opts);
  }

  function scrollIntoViewSmooth(el, block) {
    if (!el || !el.scrollIntoView) return;
    el.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: block || 'start' });
  }

  /* 全局修复 <base href="../"> 劫持 p/<id>.html 页内 #hash 锚点（TOC / 脚注 / skip-link）的 P0 缺陷 */
  function initFragmentAnchorFix() {
    if (document.documentElement.dataset.eeHashFix) return;
    document.documentElement.dataset.eeHashFix = '1';
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      var rawHref = (a.getAttribute('href') || '').trim();
      if (!rawHref) return;
      var hashId = '';
      if (rawHref.charAt(0) === '#') {
        hashId = rawHref.slice(1);
      } else if (rawHref.indexOf('#') > 0) {
        try {
          var u = new URL(a.href, location.href);
          if (u.origin === location.origin && u.pathname === location.pathname && u.search === location.search && u.hash) {
            hashId = u.hash.slice(1);
          }
        } catch (err) { /* ignore */ }
      }
      if (!hashId) return;
      var decoded = hashId;
      try { decoded = decodeURIComponent(hashId); } catch (err) { /* keep */ }
      var target = document.getElementById(decoded) || document.getElementById(hashId);
      if (!target) return;
      e.preventDefault();
      scrollIntoViewSmooth(target, 'start');
      try {
        history.replaceState(null, '', location.pathname + location.search + '#' + encodeURIComponent(decoded));
      } catch (err) { /* ignore */ }
    });
  }

  function recordReadHistory(postId, title, pct, done) {
    if (!postId) return;
    try {
      var list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      if (!Array.isArray(list)) list = [];
      var existing = null;
      list = list.filter(function (it) {
        if (it && it.id === postId) { existing = it; return false; }
        return !!(it && it.id);
      });
      var cleanPct = Math.max(0, Math.min(1, Number(pct) || 0));
      var prevDone = !!(existing && existing.done);
      list.unshift({
        id: postId,
        title: title || (existing && existing.title) || '',
        pct: done ? 1 : Math.max(cleanPct, 0),
        done: !!(done || prevDone || cleanPct >= 0.92),
        ts: Date.now()
      });
      if (list.length > 15) list = list.slice(0, 15);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch (e) { /* ignore */ }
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
    var cachedMaxScroll = 1;

    function refreshMaxScroll() {
      cachedMaxScroll = Math.max(1, (document.documentElement.scrollHeight || 0) - window.innerHeight);
    }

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
      refreshMaxScroll();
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
      if (stopped || document.hidden || document.documentElement.classList.contains('is-immersive')) {
        ctx.clearRect(0, 0, w, h);
        raf = 0;
        return;
      }
      ctx.clearRect(0, 0, w, h);
      var tints = cachedTints;
      var dark = cachedDark;
      var scale = dark ? 1 : 0.68;

      var progress = Math.max(0, Math.min(1, (window.scrollY || 0) / cachedMaxScroll));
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
      if (!stopped && !document.hidden && !document.documentElement.classList.contains('is-immersive') && !raf) {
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
    window.addEventListener('ee:immersive-change', function (e) {
      if (e && e.detail && e.detail.immersive) {
        stopLoop();
        ctx.clearRect(0, 0, w, h);
      } else {
        startLoop();
      }
    });
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      try {
        var ro = new ResizeObserver(refreshMaxScroll);
        ro.observe(document.body);
      } catch (e) { /* ignore */ }
    }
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
    var pendingEvt = null;
    var spotRaf = 0;
    function flushSpotlight() {
      spotRaf = 0;
      var e = pendingEvt;
      pendingEvt = null;
      if (!e) return;
      var card = e.target && e.target.closest ? e.target.closest(selector) : null;
      if (!card) return;
      var rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', (e.clientX - rect.left) + 'px');
      card.style.setProperty('--my', (e.clientY - rect.top) + 'px');
    }
    document.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch') return;
      pendingEvt = e;
      if (!spotRaf) spotRaf = window.requestAnimationFrame(flushSpotlight);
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
     4. 文章页增强：桌面/移动端双端目录（TOC）+ 标题锚点复制 + 脚注浮窗 + 收藏 + 进度记忆
     ---------------------------------------------------------------------- */
  var tocCleanup = null;

  function teardownTOC() {
    if (tocCleanup) {
      tocCleanup();
      tocCleanup = null;
    }
    ['post-toc', 'ee-toc-fab', 'ee-toc-sheet', 'btn-toc-inline'].forEach(function (id) {
      var node = document.getElementById(id);
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });
  }

  function slugifyHeading(text, idx, used) {
    var base = String(text || '').trim()
      .replace(/[^\u4e00-\u9fffA-Za-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .slice(0, 32);
    var id = base ? ('h-' + base) : ('sec-' + (idx + 1));
    if (used[id]) {
      var n = 2;
      while (used[id + '-' + n]) n++;
      id = id + '-' + n;
    }
    used[id] = true;
    return id;
  }

  function buildTOC(bodyEl, detailPost) {
    teardownTOC();
    if (!bodyEl) return;
    var hs = bodyEl.querySelectorAll('h2, h3');
    if (hs.length < 2) return;

    var hasBase = !!document.querySelector('base');
    var fragPrefix = hasBase ? (location.pathname + location.search) : '';
    var usedIds = Object.create(null);

    // 1. 桌面端右侧浮动目录（含进度条与剩余阅读时间）
    var aside = document.createElement('aside');
    aside.id = 'post-toc';
    aside.className = 'post-toc';
    aside.setAttribute('aria-label', '文章目录');
    if (document.documentElement.classList.contains('is-immersive')) {
      try { aside.inert = true; } catch (e) {}
    }

    var title = document.createElement('div');
    title.className = 'toc-title';
    title.innerHTML = '<span>本篇目录</span><span class="toc-pct" id="ee-toc-pct">0%</span>';
    aside.appendChild(title);

    var progTrack = document.createElement('div');
    progTrack.className = 'toc-prog-track';
    progTrack.innerHTML = '<div class="toc-prog-fill" id="ee-toc-prog"></div>';
    aside.appendChild(progTrack);

    var list = document.createElement('nav');
    list.className = 'toc-list';

    var totalWords = (detailPost && typeof detailPost.words === 'number' && detailPost.words > 0)
      ? detailPost.words
      : (window.MD && MD.charCount ? MD.charCount(bodyEl.textContent || '') : (bodyEl.textContent || '').length);
    var totalMins = Math.max(1, Math.round(totalWords / 350));

    var links = [];
    for (var i = 0; i < hs.length; i++) {
      var h = hs[i];
      var cleanTitle = (h.textContent || '').replace(/#$/, '').trim();
      if (!h.id) h.id = slugifyHeading(cleanTitle, i, usedIds);
      else usedIds[h.id] = true;

      // 给正文标题挂载柔和的 # 锚点复制按钮（通过 CSS ::before 渲染 #，避免拖选正文时混入多余 #）
      if (!h.querySelector('.ee-h-anchor')) {
        var anchorBtn = document.createElement('button');
        anchorBtn.type = 'button';
        anchorBtn.className = 'ee-h-anchor';
        anchorBtn.setAttribute('aria-label', '复制小节链接：' + cleanTitle);
        anchorBtn.title = '复制小节链接';
        (function (hid) {
          anchorBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            var url = location.origin + location.pathname + location.search + '#' + encodeURIComponent(hid);
            copyText(url).then(function () { showToast('已复制小节链接'); }, function () {});
          });
        })(h.id);
        h.appendChild(anchorBtn);
      }

      var a = document.createElement('a');
      a.href = fragPrefix + '#' + encodeURIComponent(h.id);
      a.textContent = cleanTitle;
      a.className = h.tagName === 'H3' ? 'toc-h3' : 'toc-h2';
      list.appendChild(a);
      links.push({ el: h, a: a, title: cleanTitle, id: h.id, isH3: h.tagName === 'H3' });
    }
    aside.appendChild(list);

    var foot = document.createElement('div');
    foot.className = 'toc-foot';
    foot.id = 'ee-toc-rem';
    foot.textContent = '全文约 ' + totalMins + ' 分钟';
    aside.appendChild(foot);
    document.body.appendChild(aside);
    void aside.offsetWidth;
    requestAnimationFrame(function () { aside.classList.add('is-ready'); });

    // 2. 移动端 / 平板端（<= 1200px）抽屉式目录（顶部工具栏按钮 + 底部悬浮胶囊 + 毛玻璃底抽屉）
    var sheet = document.createElement('div');
    sheet.id = 'ee-toc-sheet';
    sheet.className = 'ee-toc-sheet-backdrop';
    sheet.setAttribute('aria-hidden', 'true');
    sheet.innerHTML =
      '<div class="ee-toc-sheet" role="dialog" aria-modal="true" aria-label="本篇目录">' +
        '<div class="ee-toc-sheet-head">' +
          '<strong>本篇目录 <span class="ee-toc-sheet-cnt">(' + links.length + ' 节)</span></strong>' +
          '<button type="button" class="ee-toc-sheet-close" aria-label="关闭目录">×</button>' +
        '</div>' +
        '<div class="ee-toc-sheet-list"></div>' +
      '</div>';
    var sheetList = sheet.querySelector('.ee-toc-sheet-list');
    var sheetLinks = [];
    for (var si = 0; si < links.length; si++) {
      var sa = document.createElement('a');
      sa.href = fragPrefix + '#' + encodeURIComponent(links[si].id);
      sa.textContent = links[si].title;
      sa.className = links[si].isH3 ? 'toc-h3' : 'toc-h2';
      sheetList.appendChild(sa);
      sheetLinks.push(sa);
    }
    document.body.appendChild(sheet);

    var fab = document.createElement('button');
    fab.id = 'ee-toc-fab';
    fab.type = 'button';
    fab.className = 'ee-toc-fab';
    fab.setAttribute('aria-label', '打开文章目录');
    fab.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h11M4 18h14"/></svg>' +
      '<span class="ee-toc-fab-lbl">目录</span>' +
      '<span class="ee-toc-fab-idx">1/' + links.length + '</span>';
    document.body.appendChild(fab);

    var tools = document.querySelector('#ai-intro .ai-tools');
    if (tools && !document.getElementById('btn-toc-inline')) {
      var inlineBtn = document.createElement('button');
      inlineBtn.id = 'btn-toc-inline';
      inlineBtn.type = 'button';
      inlineBtn.className = 'ai-share ee-tool-pill ee-toc-inline-btn';
      inlineBtn.innerHTML =
        '<svg class="tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h11M4 18h14"/></svg>' +
        '<span>目录 (' + links.length + ')</span>';
      inlineBtn.addEventListener('click', function () { setSheetOpen(true); });
      tools.appendChild(inlineBtn);
    }

    var sheetOpen = false;
    var sheetPrevFocus = null;
    function setSheetOpen(open) {
      sheetOpen = !!open;
      if (sheetOpen) {
        void sheet.offsetWidth;
        sheetPrevFocus = document.activeElement;
        document.body.classList.add('lb-open');
        sheet.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(function () {
          if (!sheetOpen) return;
          sheet.classList.add('is-open');
          var act = sheetList.querySelector('a.active');
          if (act && act.scrollIntoView) act.scrollIntoView({ block: 'center' });
          var closeBtn = sheet.querySelector('.ee-toc-sheet-close');
          if (closeBtn) closeBtn.focus();
        });
      } else {
        sheet.classList.remove('is-open');
        sheet.setAttribute('aria-hidden', 'true');
        if (!document.querySelector('.ee-cmdk-backdrop.is-open, .ee-kbd-backdrop.is-open, .img-lightbox.is-open, .li-overlay, .ee-quote-modal')) {
          document.body.classList.remove('lb-open');
        }
        if (sheetPrevFocus && typeof sheetPrevFocus.focus === 'function') {
          try { sheetPrevFocus.focus(); } catch (e) {}
        }
        sheetPrevFocus = null;
      }
    }

    fab.addEventListener('click', function () { setSheetOpen(true); });
    sheet.addEventListener('click', function (ev) {
      if (ev.target === sheet || (ev.target.closest && ev.target.closest('.ee-toc-sheet-close'))) {
        setSheetOpen(false);
        return;
      }
      var link = ev.target.closest ? ev.target.closest('a[href]') : null;
      if (link) setSheetOpen(false);
    });
    function onSheetKey(ev) {
      if (!sheetOpen) return;
      if (ev.key === 'Escape' && !ev.defaultPrevented) {
        ev.preventDefault();
        setSheetOpen(false);
      } else if (ev.key === 'Tab') {
        var dialog = sheet.querySelector('.ee-toc-sheet');
        if (!dialog) return;
        var items = Array.prototype.slice.call(dialog.querySelectorAll('a[href], button:not([disabled])'));
        if (!items.length) return;
        var first = items[0], last = items[items.length - 1];
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault(); last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault(); first.focus();
        }
      }
    }
    document.addEventListener('keydown', onSheetKey);

    var tocRaf = 0;
    var lastActiveIdx = -1;
    function syncActiveNow() {
      tocRaf = 0;
      var activeIdx = 0;
      for (var k = 0; k < links.length; k++) {
        if (links[k].el.getBoundingClientRect().top <= 140) activeIdx = k;
      }
      if (activeIdx !== lastActiveIdx) {
        lastActiveIdx = activeIdx;
        for (var j = 0; j < links.length; j++) {
          var isAct = j === activeIdx;
          links[j].a.classList.toggle('active', isAct);
          if (sheetLinks[j]) sheetLinks[j].classList.toggle('active', isAct);
        }
        // 自动滚入桌面端目录可视区，防止长文章目录高亮项跑出视野
        var activeEl = links[activeIdx].a;
        if (activeEl && list.scrollHeight > list.clientHeight) {
          var topOff = activeEl.offsetTop - list.clientHeight / 2 + activeEl.offsetHeight / 2;
          list.scrollTop = Math.max(0, topOff);
        }
        var idxSpan = fab.querySelector('.ee-toc-fab-idx');
        if (idxSpan) idxSpan.textContent = (activeIdx + 1) + '/' + links.length;
      }

      var maxH = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      var ratio = Math.max(0, Math.min(1, (window.scrollY || 0) / maxH));
      var pctNum = Math.round(ratio * 100);
      var pctEl = document.getElementById('ee-toc-pct');
      var progEl = document.getElementById('ee-toc-prog');
      var remEl = document.getElementById('ee-toc-rem');
      if (pctEl) pctEl.textContent = pctNum + '%';
      if (progEl) progEl.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
      if (remEl) {
        var remMins = Math.max(0, Math.ceil(totalMins * (1 - ratio)));
        remEl.textContent = pctNum >= 96 ? '已读至文末 ✓' : ('还剩约 ' + Math.max(1, remMins) + ' 分钟');
      }
      fab.classList.toggle('show', (window.scrollY || 0) > 260);
    }

    function scheduleSync() {
      if (!tocRaf) tocRaf = window.requestAnimationFrame(syncActiveNow);
    }

    window.addEventListener('scroll', scheduleSync, { passive: true });
    window.addEventListener('resize', scheduleSync, { passive: true });
    syncActiveNow();

    tocCleanup = function () {
      if (tocRaf) window.cancelAnimationFrame(tocRaf);
      window.removeEventListener('scroll', scheduleSync);
      window.removeEventListener('resize', scheduleSync);
      document.removeEventListener('keydown', onSheetKey);
    };
  }

  /* 行内脚注浮窗预览（桌面悬停/聚焦 + 触屏轻点就地预览，避免长文来回跳转丢失阅读位置） */
  function initFootnotePopover(bodyEl) {
    if (!bodyEl || bodyEl.dataset.fnPopBound) return;
    var refs = bodyEl.querySelectorAll('.md-fn-ref a');
    if (!refs.length) return;
    bodyEl.dataset.fnPopBound = '1';

    var pop = document.getElementById('ee-fn-popover');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'ee-fn-popover';
      pop.className = 'ee-fn-popover';
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', '脚注预览');
      pop.hidden = true;
      document.body.appendChild(pop);
    }

    var hideTimer = 0;
    var activeAnchor = null;
    function hidePop() {
      clearTimeout(hideTimer);
      activeAnchor = null;
      if (pop.hidden) return;
      pop.classList.remove('is-open');
      hideTimer = setTimeout(function () { pop.hidden = true; }, 160);
    }

    function showPop(a, showJump) {
      clearTimeout(hideTimer);
      var num = a.getAttribute('data-fn') || '';
      var fnEl = document.getElementById('fn-' + num);
      var fnBody = fnEl && fnEl.querySelector('.md-footnote-body');
      if (!fnBody) return false;
      activeAnchor = a;
      pop.innerHTML =
        '<div class="ee-fn-pop-head">' +
          '<span>脚注 [' + num + ']</span>' +
          (showJump ? '<button type="button" class="ee-fn-pop-jump" data-fn-jump="' + num + '">跳至文末 ↵</button>' : '') +
        '</div>' +
        '<div class="ee-fn-pop-body">' + fnBody.innerHTML + '</div>';
      pop.hidden = false;
      var pw = Math.min(340, window.innerWidth - 24);
      pop.style.maxWidth = pw + 'px';
      pop.style.left = '0px';
      pop.style.top = '0px';
      var rect = a.getBoundingClientRect();
      var ph = pop.offsetHeight || 96;
      var left = Math.max(12, Math.min(window.innerWidth - pw - 12, rect.left + rect.width / 2 - pw / 2));
      var top = rect.top - ph - 10;
      if (top < 72) top = Math.min(window.innerHeight - ph - 16, rect.bottom + 10);
      pop.style.left = Math.round(left) + 'px';
      pop.style.top = Math.round(Math.max(12, top)) + 'px';
      void pop.offsetWidth;
      requestAnimationFrame(function () { pop.classList.add('is-open'); });
      return true;
    }

    var isCoarse = function () {
      return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    };

    bodyEl.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('.md-fn-ref a') : null;
      if (!a || !isCoarse()) return;
      if (activeAnchor === a && !pop.hidden) {
        hidePop();
        return;
      }
      if (showPop(a, true)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    pop.addEventListener('click', function (e) {
      var jb = e.target && e.target.closest ? e.target.closest('[data-fn-jump]') : null;
      if (!jb) return;
      var num = jb.getAttribute('data-fn-jump');
      hidePop();
      var target = document.getElementById('fn-' + num);
      if (target) scrollIntoViewSmooth(target, 'center');
    });

    bodyEl.addEventListener('pointerover', function (e) {
      if (e.pointerType === 'touch') return;
      var a = e.target && e.target.closest ? e.target.closest('.md-fn-ref a') : null;
      if (a) showPop(a, false);
    });
    bodyEl.addEventListener('pointerout', function (e) {
      if (e.pointerType === 'touch') return;
      var a = e.target && e.target.closest ? e.target.closest('.md-fn-ref a') : null;
      if (a) {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hidePop, 220);
      }
    });
    bodyEl.addEventListener('focusin', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('.md-fn-ref a') : null;
      if (a) showPop(a, false);
    });
    bodyEl.addEventListener('focusout', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('.md-fn-ref a') : null;
      if (!a) return;
      var next = e.relatedTarget;
      if (next && pop.contains(next)) return;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hidePop, 120);
    });
    pop.addEventListener('focusout', function (e) {
      var next = e.relatedTarget;
      if (next && (pop.contains(next) || (activeAnchor && next === activeAnchor))) return;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hidePop, 120);
    });
    pop.addEventListener('pointerenter', function () { clearTimeout(hideTimer); });
    pop.addEventListener('pointerleave', hidePop);
    document.addEventListener('pointerdown', function (e) {
      if (!pop.hidden && !pop.contains(e.target) && !(e.target.closest && e.target.closest('.md-fn-ref a'))) {
        hidePop();
      }
    }, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !pop.hidden) hidePop();
    });
    window.addEventListener('scroll', hidePop, { passive: true });
  }

  function initPostTools() {
    var bodyEl = document.getElementById('post-body');
    if (!bodyEl) return;

    var toolsMountedFor = '';
    var scrollListenerBound = false;

    function isRealPostContent() {
      var cur = document.getElementById('post-body');
      if (!cur || !cur.children.length) return false;
      if (cur.querySelector('.ee-skel-article')) return false;
      return true;
    }

    function dismissResumePill(pill) {
      if (!pill || !pill.parentNode || pill.dataset.closing) return;
      pill.dataset.closing = '1';
      pill.classList.remove('is-open');
      pill.classList.add('is-closing');
      setTimeout(function () { if (pill.parentNode) pill.remove(); }, 240);
    }

    function mountWhenReady(detailPost, forceRebuildToc) {
      if (!isRealPostContent()) return false;

      var curBody = document.getElementById('post-body');
      var postId = (detailPost && detailPost.id) || currentPostId();
      var postTitle = (detailPost && detailPost.title) ||
                      (document.getElementById('post-title') && document.getElementById('post-title').textContent.trim()) || '';

      if (forceRebuildToc || !document.getElementById('post-toc')) {
        buildTOC(curBody, detailPost);
      }
      initFootnotePopover(curBody);

      if (toolsMountedFor === postId && postId) return true;
      toolsMountedFor = postId || 'ready';

      // 记录打开历史（用于首页「继续阅读」与 ⌘K「最近阅读」）
      if (postId) {
        var existingPct = 0;
        try { existingPct = Number(localStorage.getItem(POS_PREFIX + postId) || 0); } catch (e) {}
        recordReadHistory(postId, postTitle, existingPct, false);
      }

      // 挂载收藏按钮
      var tools = document.querySelector('#ai-intro .ai-tools');
      if (tools && postId && !document.getElementById('btn-bookmark')) {
        var bm = document.createElement('button');
        bm.id = 'btn-bookmark';
        bm.type = 'button';
        bm.className = 'ai-share ee-tool-pill';
        var setBm = function (on) {
          bm.classList.toggle('is-on', on);
          bm.innerHTML =
            '<svg class="tool-icon" viewBox="0 0 24 24" fill="' + (on ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>' +
            '<span>' + (on ? '已收藏' : '收藏') + '</span>';
          bm.setAttribute('aria-pressed', on ? 'true' : 'false');
        };
        setBm(isBookmarked(postId));
        bm.addEventListener('click', function () {
          var nowOn = toggleBookmark(postId);
          setBm(nowOn);
          showToast(nowOn ? '已收藏到本机书签' : '已取消收藏');
        });
        tools.appendChild(bm);
      }

      // 记忆并恢复长文阅读进度（无障碍双按钮 + 平滑淡出）
      if (postId && !document.getElementById('ee-resume-pill')) {
        try {
          var saved = Number(localStorage.getItem(POS_PREFIX + postId) || 0);
          var maxH = document.documentElement.scrollHeight - window.innerHeight;
          if (saved > 0.12 && saved < 0.94 && maxH > 700) {
            var pill = document.createElement('div');
            pill.id = 'ee-resume-pill';
            pill.className = 'ee-resume-pill';
            pill.setAttribute('role', 'region');
            pill.setAttribute('aria-label', '恢复阅读进度');
            pill.innerHTML =
              '<button type="button" class="ee-resume-go">继续阅读（' + Math.round(saved * 100) + '%）</button>' +
              '<button type="button" class="ee-resume-x" aria-label="关闭继续阅读提示">×</button>';
            pill.querySelector('.ee-resume-go').addEventListener('click', function () {
              scrollSmooth({
                top: Math.round(saved * (document.documentElement.scrollHeight - window.innerHeight)),
                behavior: 'smooth'
              });
              dismissResumePill(pill);
            });
            pill.querySelector('.ee-resume-x').addEventListener('click', function () {
              dismissResumePill(pill);
            });
            document.body.appendChild(pill);
            void pill.offsetWidth;
            requestAnimationFrame(function () {
              if (pill.parentNode && !pill.dataset.closing) pill.classList.add('is-open');
            });
            setTimeout(function () { dismissResumePill(pill); }, 9000);
          }
        } catch (e) { /* ignore */ }
      }

      if (postId && !scrollListenerBound) {
        scrollListenerBound = true;
        var saveTimer = 0;
        window.addEventListener('scroll', function () {
          clearTimeout(saveTimer);
          saveTimer = setTimeout(function () {
            try {
              var h = document.documentElement.scrollHeight - window.innerHeight;
              if (h <= 400) return;
              var ratio = Math.max(0, Math.min(1, window.scrollY / h));
              var curTitle = (document.getElementById('post-title') && document.getElementById('post-title').textContent.trim()) || postTitle;
              if (ratio > 0.08 && ratio < 0.95) {
                localStorage.setItem(POS_PREFIX + postId, ratio.toFixed(3));
                recordReadHistory(postId, curTitle, ratio, false);
              } else if (ratio >= 0.95) {
                localStorage.removeItem(POS_PREFIX + postId);
                recordReadHistory(postId, curTitle, 1, true);
              }
            } catch (e) { /* ignore */ }
          }, 300);
        }, { passive: true });
      }

      return true;
    }

    // 1. 响应 app.js 的精准事件（支持 syncFresh() 重绘后同步重建 TOC）
    window.addEventListener('ee:post-rendered', function (ev) {
      var d = ev && ev.detail;
      mountWhenReady(d && d.post, !(d && d.prerendered));
    });

    // 2. 若文章被判定为 404/隐藏，立即卸载可能残留的 TOC 与进度胶囊
    window.addEventListener('ee:post-not-found', function () {
      teardownTOC();
      var rp = document.getElementById('ee-resume-pill');
      if (rp && rp.parentNode) rp.remove();
    });

    // 3. 兜底：若预渲染页已就绪或 DOM 变更完成
    if (!mountWhenReady(null, false)) {
      var obs = new MutationObserver(function () {
        if (mountWhenReady(null, false)) obs.disconnect();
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
      { type: 'img', url: basePrefix + 'assets/img/mascot-chibi.webp', name: 'Q 版猫娘' },
      { type: 'img', url: basePrefix + 'assets/img/gemini/02_gemini_adult.webp', name: '正比猫娘' },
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

    function ensureSheet(announce) {
      if (sheetReady) return;
      if (sheetImg) return;
      // 加载精灵图期间保持 Q 版静态形象可见，杜绝黑屏隐身；失败自动回退
      if (!img.src) img.src = MODES[0].url;
      img.style.display = 'block';
      canvas.style.display = 'none';
      sheetImg = new Image();
      sheetImg.onload = function () {
        sheetReady = true;
        if (MODES[modeIdx].type === 'sheet') {
          img.style.display = 'none';
          canvas.style.display = 'block';
          syncSheetLoop();
        }
      };
      sheetImg.onerror = function () {
        sheetImg = null;
        sheetReady = false;
        if (MODES[modeIdx].type === 'sheet') {
          modeIdx = 0;
          applyMode(false);
          showToast('精灵图加载失败，已自动切回 Q 版猫娘');
        }
      };
      sheetImg.src = MODES[2].url;
      if (announce) say('正在加载 9 动作精灵形态…', 2200);
    }

    function shouldAnimateSheet() {
      return MODES[modeIdx].type === 'sheet' &&
             sheetReady &&
             !reduceMotion() &&
             !document.hidden &&
             !root.classList.contains('is-hidden') &&
             !document.documentElement.classList.contains('is-immersive');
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
    window.addEventListener('ee:immersive-change', syncSheetLoop);

    var modeLoaded = false;
    function applyMode(announce) {
      modeLoaded = true;
      var m = MODES[modeIdx];
      try { localStorage.setItem(MODE_KEY, String(modeIdx)); } catch (e) {}
      if (m.type === 'sheet') {
        if (sheetReady) {
          img.style.display = 'none';
          canvas.style.display = 'block';
        } else {
          ensureSheet(!!announce);
        }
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
      root.classList.toggle('bubble-left', left + width > window.innerWidth - 145);
      root.classList.toggle('bubble-below', top < 140);
    }

    var logicalLeft = null, logicalTop = null;
    var hasCustomPos = false;

    function clampPos(targetL, targetT, lockDir, persist) {
      var w = Math.round(118 * petScale);
      var h = Math.round(128 * petScale);
      var rect = root.getBoundingClientRect();
      var pad = 6;
      var padTop = 66; // 给顶部导航栏留出安全净空，不钻进页头下方
      var maxL = Math.max(pad, window.innerWidth - w - pad);
      var maxT = Math.max(padTop, window.innerHeight - h - pad);

      // 若用户从未主动拖拽过，保持 CSS 默认 bottom 贴底锚定，避免手机地址栏收起 resize 时把猫娘悬空钉在半屏
      if (targetL === null && targetT === null && !hasCustomPos) {
        if (!lockDir) updateDirs(rect.left, rect.top, w, h);
        syncBubbleOffset();
        return;
      }

      var curL = targetL !== null ? targetL : (logicalLeft !== null ? logicalLeft : rect.left);
      var curT = targetT !== null ? targetT : (logicalTop !== null ? logicalTop : rect.top);
      var cl = Math.max(pad, Math.min(maxL, curL));
      var ct = Math.max(padTop, Math.min(maxT, curT));
      logicalLeft = cl;
      logicalTop = ct;
      if (targetL !== null || targetT !== null || hasCustomPos) {
        hasCustomPos = true;
        root.style.right = 'auto';
        root.style.bottom = 'auto';
        root.style.left = Math.round(cl) + 'px';
        root.style.top = Math.round(ct) + 'px';
        if (persist !== false) {
          try { localStorage.setItem(POS_KEY, JSON.stringify({ left: Math.round(cl), top: Math.round(ct) })); } catch (e) {}
        }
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
        // 若向上/向下生长触碰边缘，保持操作条坐标绝对不动
        var targetL = logicalLeft + dx;
        var targetT = logicalTop + dy;
        clampPos(targetL, targetT, true, true);
        clearTimeout(applyScale._rt);
        applyScale._rt = setTimeout(function () {
          root.classList.remove('is-resizing');
          syncBubbleOffset();
        }, 350);
      }

      wrap.style.width = newW + 'px';
      wrap.style.height = newH + 'px';
      if (!silent) showToast('猫娘大小：' + Math.round(petScale * 100) + '%');
      if (!anchorBtn) clampPos(null, null, false, false);
    }

    function adjustScale(delta, anchorBtn) {
      var prev = petScale;
      var next = Math.max(0.45, Math.min(2.0, +(petScale + delta).toFixed(2)));
      if (next === prev) return;
      // 放大前若靠近底边且动作条在上方，先限制最大可安全放大的尺寸或保持按钮原位
      if (anchorBtn && delta > 0 && root.classList.contains('actions-above')) {
        var curTop = logicalTop !== null ? logicalTop : root.getBoundingClientRect().top;
        var maxFitH = window.innerHeight - curTop - 6;
        if (Math.round(128 * next) > maxFitH) {
          // 向上略移只影响挂件本体，同时微调动作条位移补偿，避免正在点击的放大按钮上移
          var overflow = Math.round(128 * next) - maxFitH;
          if (overflow > 0 && curTop - overflow < 66) {
            next = Math.max(prev, Math.floor((window.innerHeight - 72) / 128 * 100) / 100);
          }
        }
      }
      if (next === prev) return;
      petScale = next;
      applyScale(false, anchorBtn, prev);
    }

    function setHidden(hidden, silent) {
      var hide = !!hidden;
      root.classList.remove('actions-open');
      root.classList.toggle('is-hidden', hide);
      summon.classList.toggle('show', hide);
      try { root.inert = hide; summon.inert = !hide; } catch (e) {}
      try {
        if (hide) localStorage.setItem(HIDE_KEY, '1');
        else localStorage.removeItem(HIDE_KEY);
      } catch (e) {}
      syncSheetLoop();
      if (!hide) {
        if (!modeLoaded) applyMode(false);
        clampPos(null, null, false, false);
        if (!silent) say('喵～我回来啦！✨');
      } else if (!silent) {
        showToast('猫娘已隐藏，点左下角按钮可随时开启');
      }
    }

    summon.addEventListener('click', function () { setHidden(false); });
    summon.classList.toggle('show', startHidden);
    try { root.inert = startHidden; summon.inert = !startHidden; } catch (e) {}

    var savedPos = null;
    try {
      savedPos = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
      if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
        hasCustomPos = true;
        root.style.right = 'auto';
        root.style.bottom = 'auto';
        root.style.left = savedPos.left + 'px';
        root.style.top = savedPos.top + 'px';
        logicalLeft = savedPos.left;
        logicalTop = savedPos.top;
      }
    } catch (e) { savedPos = null; }

    // 隐藏态完全跳过图片下载，零流量开销；开启时再按需加载
    if (!startHidden) applyMode(false);
    applyScale(true);
    if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
      clampPos(savedPos.left, savedPos.top, false, false);
    }
    window.addEventListener('resize', function () { clampPos(null, null, false, false); }, { passive: true });

    // 按住 Alt/Ctrl + 滚轮缩放，不再劫持正常页面滚动
    wrap.addEventListener('wheel', function (e) {
      if (!e.altKey && !e.ctrlKey) return;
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
      // 读取外层 root（无浮动动画偏移），消除起拖瞬间的 3-6px 跳动
      var r = root.getBoundingClientRect();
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
      if (moved) clampPos(sl + dx, st + dy, false, true);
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
        // 触屏端轻点清晰切换动作面板展开/收起，彻底告别 450ms 闪退
        if (e && e.pointerType === 'touch') {
          var nextOpen = !root.classList.contains('actions-open');
          root.classList.toggle('actions-open', nextOpen);
          syncBubbleOffset();
        }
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
    function showActions(e) {
      if (e && e.pointerType === 'touch') return;
      clearTimeout(actionsHideTimer);
      root.classList.add('actions-open');
      syncBubbleOffset();
    }
    function hideActionsSoon(e) {
      if (e && e.pointerType === 'touch') return;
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
    document.addEventListener('pointerdown', function (e) {
      if (root.classList.contains('actions-open') && !root.contains(e.target)) {
        root.classList.remove('actions-open');
        syncBubbleOffset();
      }
    }, { passive: true });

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
        applyMode(true);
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
     6. 统一平滑切页过渡（准确检测跨文档 MPA View Transitions 与优雅降级，并暴露给搜索/随机漫游/返回）
     ---------------------------------------------------------------------- */
  function supportsViewTransition() {
    return ('onpagereveal' in window) &&
           !!(window.CSS && CSS.supports && CSS.supports('view-transition-name', 'root'));
  }

  function smoothNavigate(url, opts) {
    if (!url) return;
    var target;
    try { target = new URL(url, location.href).href; } catch (e) { target = url; }
    if (reduceMotion()) {
      location.href = target;
      return;
    }
    var delay = (opts && typeof opts.delay === 'number') ? opts.delay : 0;
    if (supportsViewTransition()) {
      if (delay > 0) setTimeout(function () { location.href = target; }, delay);
      else location.href = target;
      return;
    }
    document.documentElement.classList.add('ee-page-leaving');
    setTimeout(function () { location.href = target; }, Math.max(165, delay));
  }

  function smoothNavigateBack() {
    if (reduceMotion() || supportsViewTransition()) {
      history.back();
      return;
    }
    document.documentElement.classList.add('ee-page-leaving');
    setTimeout(function () { history.back(); }, 165);
  }

  window.EE_NAVIGATE = smoothNavigate;
  window.EE_NAVIGATE_BACK = smoothNavigateBack;

  function initPageTransitions() {
    window.addEventListener('pageshow', function () {
      document.documentElement.classList.remove('ee-page-leaving');
    });
    if (reduceMotion() || supportsViewTransition()) {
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
      smoothNavigate(url.href);
    });
  }

  /* ----------------------------------------------------------------------
     6.5 悬停/触控意图预加载（提前把 p/<id>.html 预热进 SW 与浏览器缓存，点进文章即秒开）
     ---------------------------------------------------------------------- */
  function initLinkPrefetch() {
    if (!/^https?:$/.test(location.protocol) || typeof window.fetch !== 'function') return;
    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn && (conn.saveData || /(?:^|-)2g$/i.test(String(conn.effectiveType || '')))) return;

    var seen = Object.create(null);
    var count = 0;
    var hoverTimer = 0;

    function resolveTarget(el) {
      var a = el && el.closest ? el.closest('a[href]') : null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return '';
      var raw = (a.getAttribute('href') || '').trim();
      if (!raw || raw.charAt(0) === '#' || /^javascript:|^mailto:|^tel:/i.test(raw)) return '';
      var u;
      try { u = new URL(a.href, location.href); } catch (e) { return ''; }
      if (u.origin !== location.origin) return '';
      if (u.pathname === location.pathname && u.search === location.search) return '';
      // 仅预加载公开文章静态页与主导航页，绝不触碰 write.html 或数据文件
      var okPath = /^\/p\/[^/]+\.html$/i.test(u.pathname) ||
                   u.pathname === '/' ||
                   /^\/(?:index|archive|about)\.html$/i.test(u.pathname);
      if (!okPath) return '';
      u.hash = '';
      return u.href;
    }

    function warm(href) {
      if (!href || seen[href] || count >= 48) return;
      seen[href] = true;
      count++;
      try {
        fetch(href, {
          credentials: 'same-origin',
          headers: { 'Accept': 'text/html,application/xhtml+xml' },
          priority: 'low'
        }).catch(function () {});
      } catch (e) {
        try {
          fetch(href, {
            credentials: 'same-origin',
            headers: { 'Accept': 'text/html,application/xhtml+xml' }
          }).catch(function () {});
        } catch (err) {}
      }
    }

    document.addEventListener('pointerover', function (e) {
      if (e.pointerType === 'touch') return;
      var href = resolveTarget(e.target);
      if (!href || seen[href]) return;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(function () { warm(href); }, 45);
    }, { passive: true });

    document.addEventListener('focusin', function (e) {
      var href = resolveTarget(e.target);
      if (href) warm(href);
    }, { passive: true });

    document.addEventListener('touchstart', function (e) {
      var href = resolveTarget(e.target);
      if (href) warm(href);
    }, { passive: true });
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
      '<button type="button" data-q="copy">' +
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
        '<span>复制金句</span>' +
      '</button>' +
      '<button type="button" data-q="card">' +
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-6 6"/></svg>' +
        '<span>生成金句图</span>' +
      '</button>';
    document.body.appendChild(bar);

    var curText = '';
    var barHideTimer = 0;
    function hideBar() {
      curText = '';
      if (bar.hidden) return;
      bar.classList.remove('is-open');
      clearTimeout(barHideTimer);
      barHideTimer = setTimeout(function () { bar.hidden = true; }, 160);
    }

    function checkSel(isTouch) {
      if (document.querySelector('.ee-cmdk-backdrop.is-open, .ee-kbd-backdrop.is-open, .li-overlay')) {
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
      clearTimeout(barHideTimer);
      var rect = range.getBoundingClientRect();
      bar.hidden = false;
      var bw = bar.offsetWidth || 200;
      var bh = bar.offsetHeight || 38;
      var left = Math.max(12, Math.min(window.innerWidth - bw - 12, rect.left + rect.width / 2 - bw / 2));
      // 触屏端或靠近顶部导航栏时放到选区下方，避免被系统复制菜单或页头遮挡
      var top = (isTouch || rect.top < 78)
        ? Math.min(window.innerHeight - bh - 16, rect.bottom + 12)
        : Math.max(72, rect.top - bh - 10);
      bar.style.left = Math.round(left) + 'px';
      bar.style.top = Math.round(top) + 'px';
      void bar.offsetWidth;
      requestAnimationFrame(function () { bar.classList.add('is-open'); });
    }

    var selChangeTimer = 0;
    document.addEventListener('mouseup', function () { setTimeout(function () { checkSel(false); }, 20); });
    document.addEventListener('touchend', function () { setTimeout(function () { checkSel(true); }, 100); });
    document.addEventListener('selectionchange', function () {
      clearTimeout(selChangeTimer);
      selChangeTimer = setTimeout(function () {
        var coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        if (coarse) checkSel(true);
      }, 160);
    });
    document.addEventListener('mousedown', function (e) {
      if (!bar.hidden && !bar.contains(e.target)) hideBar();
    });
    window.addEventListener('scroll', hideBar, { passive: true });

    var NO_START = '，。？！；：、）》」』】〉〕〗”’—…～·%,.!?:;)]}';

    function wrapQuoteLines(ctx, text, maxW) {
      var tokens = String(text || '').match(/[A-Za-z0-9]+(?:[._'’\/-][A-Za-z0-9]+)*%?|[\s\S]/gu) || [];
      var lines = [];
      var line = '';
      for (var i = 0; i < tokens.length; i++) {
        var tk = tokens[i];
        if (tk === ' ' && !line) continue;
        var test = line + tk;
        if (ctx.measureText(test).width > maxW && line) {
          if (tk.length === 1 && NO_START.indexOf(tk) >= 0 && line.length > 1) {
            var prevCh = line.slice(-1);
            lines.push(line.slice(0, -1));
            line = prevCh + tk;
          } else {
            lines.push(line.replace(/\s+$/, ''));
            line = tk === ' ' ? '' : tk;
          }
        } else {
          line = test;
        }
      }
      if (line) lines.push(line.replace(/\s+$/, ''));
      return lines;
    }

    function renderQuoteCard(quote) {
      var title = (document.getElementById('post-title') && document.getElementById('post-title').textContent) || 'Ever Eternity';
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      var pal = document.documentElement.getAttribute('data-palette') || 'warm';
      var PAL_CARD = {
        warm:   dark ? ['#191613', '#12100e', '#eaa760', '#ece7df', '#b5aca1', '#877e73'] : ['#fdf8f0', '#f5eee3', '#a65314', '#26221e', '#5c534a', '#73685c'],
        aurora: dark ? ['#0e1426', '#0a0e1a', '#818cf8', '#e8eeff', '#a8b3d6', '#7b87ad'] : ['#f6f8ff', '#eaf0ff', '#4f46e5', '#171c2e', '#4b5575', '#687394'],
        mist:   dark ? ['#101b1d', '#0d1517', '#65c6ce', '#e4f0ef', '#9eb8b9', '#769193'] : ['#f3faf9', '#e6f3f1', '#156b74', '#162628', '#465e61', '#627c7f'],
        dusk:   dark ? ['#1b1218', '#130e11', '#ec99aa', '#f2e8eb', '#bfa9b0', '#917a82'] : ['#fdf5f7', '#f6eaed', '#9c3d52', '#291c20', '#634d54', '#7e666e']
      };
      var t = PAL_CARD[pal] || PAL_CARD.warm;
      var W = 900, pad = 72;
      var c = document.createElement('canvas');
      var ctx = c.getContext('2d');
      ctx.font = '500 32px Georgia, "Songti SC", "Noto Serif SC", serif';

      var maxW = W - pad * 2;
      var lines = wrapQuoteLines(ctx, quote, maxW);

      var lineH = 54;
      var H = Math.max(420, 210 + lines.length * lineH + 110);
      c.width = W;
      c.height = H;

      var grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, t[0]);
      grad.addColorStop(1, t[1]);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      ctx.globalAlpha = dark ? 0.34 : 0.24;
      ctx.strokeStyle = t[2];
      ctx.lineWidth = 2;
      ctx.strokeRect(28, 28, W - 56, H - 56);
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = dark ? 0.5 : 0.35;
      ctx.fillStyle = t[2];
      ctx.font = '700 84px Georgia, serif';
      ctx.fillText('“', pad - 8, 126);
      ctx.restore();

      ctx.fillStyle = t[3];
      ctx.font = '500 32px Georgia, "Songti SC", "Noto Serif SC", serif';
      for (var k = 0; k < lines.length; k++) {
        ctx.fillText(lines[k], pad, 186 + k * lineH);
      }

      var footY = H - 86;
      ctx.save();
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = t[2];
      ctx.fillRect(pad, footY - 28, 72, 2);
      ctx.restore();

      ctx.fillStyle = t[4];
      ctx.font = '500 22px -apple-system, "PingFang SC", sans-serif';
      var shortT = title.length > 26 ? title.slice(0, 25) + '…' : title;
      ctx.fillText('——《' + shortT + '》', pad, footY + 6);

      ctx.fillStyle = t[5];
      ctx.font = '400 18px -apple-system, "PingFang SC", sans-serif';
      var hostLbl = (location.host && location.host.indexOf('127.0.0.1') < 0 && location.host.indexOf('localhost') < 0)
        ? location.host : 'evereternity123.github.io';
      ctx.fillText('Ever Eternity · ' + hostLbl, pad, footY + 38);

      function openQuoteModalWithUrl(imgUrl, isObjUrl) {
        var prevFocus = document.activeElement;
        var modal = document.createElement('div');
        modal.className = 'ee-quote-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-label', '金句卡片预览');
        modal.innerHTML =
          '<div class="ee-quote-sheet">' +
            '<img src="' + imgUrl + '" alt="金句卡片">' +
            '<div class="ee-quote-ops">' +
              '<a class="btn btn-primary" download="quote-' + Date.now() + '.png" href="' + imgUrl + '">保存金句图</a>' +
              '<button type="button" class="btn" data-close>关闭</button>' +
            '</div>' +
          '</div>';

        var modalClosed = false;
        function closeModal() {
          if (modalClosed) return;
          modalClosed = true;
          document.removeEventListener('keydown', onModalKey);
          modal.classList.remove('is-open');
          modal.classList.add('is-closing');
          if (!document.querySelector('.ee-cmdk-backdrop.is-open, .ee-kbd-backdrop.is-open, .ee-toc-sheet-backdrop.is-open, .img-lightbox.is-open, .li-overlay')) {
            document.body.classList.remove('lb-open');
          }
          if (prevFocus && typeof prevFocus.focus === 'function') {
            try { prevFocus.focus(); } catch (e) {}
          }
          setTimeout(function () {
            if (modal.parentNode) modal.remove();
            if (isObjUrl) { try { URL.revokeObjectURL(imgUrl); } catch (e) {} }
          }, 220);
        }
        function onModalKey(ev) {
          if (ev.key === 'Escape' && !ev.defaultPrevented) {
            ev.preventDefault();
            closeModal();
          } else if (ev.key === 'Tab') {
            var focusables = Array.prototype.slice.call(modal.querySelectorAll('a[href], button:not([disabled])'));
            if (!focusables.length) return;
            var f0 = focusables[0], f1 = focusables[focusables.length - 1];
            if (ev.shiftKey && document.activeElement === f0) { ev.preventDefault(); f1.focus(); }
            else if (!ev.shiftKey && document.activeElement === f1) { ev.preventDefault(); f0.focus(); }
          }
        }

        modal.addEventListener('click', function (ev) {
          if (ev.target === modal || (ev.target.hasAttribute && ev.target.hasAttribute('data-close'))) {
            closeModal();
          }
        });
        document.addEventListener('keydown', onModalKey);
        document.body.appendChild(modal);
        document.body.classList.add('lb-open');
        void modal.offsetWidth;
        requestAnimationFrame(function () {
          if (!modalClosed) {
            modal.classList.add('is-open');
            var closeBtn = modal.querySelector('[data-close]');
            if (closeBtn) closeBtn.focus();
          }
        });
      }

      if (c.toBlob) {
        c.toBlob(function (blob) {
          c.width = 0;
          c.height = 0;
          if (blob) {
            openQuoteModalWithUrl(URL.createObjectURL(blob), true);
          }
        }, 'image/png');
      } else {
        var dataUrl = c.toDataURL('image/png');
        c.width = 0;
        c.height = 0;
        openQuoteModalWithUrl(dataUrl, false);
      }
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
        copyText(clip).then(function () { showToast('已复制金句'); }, function () {});
      } else if (q === 'card') {
        renderQuoteCard(text);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initFragmentAnchorFix();
    initPageTransitions();
    initLinkPrefetch();
    initParticles();
    initSpotlight();
    initPostTools();
    initMascot();
    initQuoteTools();
  });
})();
