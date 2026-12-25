/* ==========================================================================
   app.js — 前台公开页面渲染与交互
   依赖：markdown.js
   数据源（严格仅公开数据，隐藏文章完全隔离）：
     · data/index.json      —— 公开文章列表元数据（不含正文）
     · data/search.json     —— 公开全文检索索引（仅搜索时懒加载）
     · data/c/<id>.json     —— 单篇公开文章正文（动态 post.html 按需加载）
     · data/order.json      —— 可选文章/标签自定义顺序
   ========================================================================== */
(function () {
  'use strict';

  var INDEX_URL = 'data/index.json';
  var SEARCH_URL = 'data/search.json';
  var CONTENT_DIR = 'data/c/';
  var ORDER_URL = 'data/order.json';

  var ORDER_TAGS = [];
  var DEFAULT_AUTHOR = 'Ever Eternity';
  var SITE_ORIGIN = 'https://evereternity123.github.io';
  var SITE_NAME = 'Ever Eternity';

  var STATIC_ID = typeof window.EE_POST_ID === 'string' ? window.EE_POST_ID : '';

  var POSTS = [];
  var SEARCH_PROMISE = null;
  var SEARCH_ITEMS = null;
  var FULL_TEXT_DONE = false;

  var MONTHS = ['一月', '二月', '三月', '四月', '五月', '六月',
                '七月', '八月', '九月', '十月', '十一月', '十二月'];

  var READING_HINT = '字数＝去掉代码块和空白后的正文字数；阅读时长按每分钟 350 字估算';
  var SCORE_HINT = '值得阅读程度（满分 100）';
  var SCORE_LABEL = '评分';

  var SYNC_KEY = 'ee-sync';
  var SYNC_TTL = 11 * 60 * 1000;
  var LIST_POS_KEY = 'ee-list-scroll';

  var revealObserver = null;
  var toastTimer = null;

  /* ---------- 工具 ---------- */

  function $(sel, ctx) { return (ctx || document).querySelector(sel); }

  function esc(s) {
    if (window.MD && typeof window.MD.escape === 'function') return window.MD.escape(s);
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isHidden(p) { return !p || p.hidden === true; }

  function visiblePosts() {
    return POSTS.filter(function (p) { return !isHidden(p); });
  }

  function authorOf(p) { return (p && p.author) || DEFAULT_AUTHOR; }

  function isOriginal(p) { return !p.author || p.author === DEFAULT_AUTHOR; }

  function fmtDate(iso, style) {
    var p = String(iso || '').split('-');
    if (p.length < 3) return iso || '';
    var y = p[0], m = Number(p[1]), d = Number(p[2]);
    if (style === 'long')  return y + ' 年 ' + m + ' 月 ' + d + ' 日';
    if (style === 'month') return MONTHS[m - 1] || '';
    return y + '.' + String(m).padStart(2, '0') + '.' + String(d).padStart(2, '0');
  }

  /* 严格只在公开文章列表中查找，绝不暴露隐藏文章 */
  function byPublicId(id) {
    if (!id) return null;
    for (var i = 0; i < POSTS.length; i++) {
      if (POSTS[i] && !isHidden(POSTS[i]) && POSTS[i].id === id) return POSTS[i];
    }
    return null;
  }

  function wordsOf(p) {
    if (!p) return 0;
    if (typeof p.words === 'number') return p.words;
    return (window.MD && MD.charCount) ? MD.charCount(p.content || '') : 0;
  }

  function readingShort(p) {
    var mins = (window.MD && MD.readingTimeFromChars)
      ? MD.readingTimeFromChars(wordsOf(p))
      : Math.max(1, Math.round(wordsOf(p) / 350));
    return '约 ' + mins + ' 分钟';
  }

  function readingLong(post) {
    if (post && post.content && window.MD && MD.readingLabel) {
      return MD.readingLabel(post.content);
    }
    var w = wordsOf(post);
    var mins = (window.MD && MD.readingTimeFromChars)
      ? MD.readingTimeFromChars(w)
      : Math.max(1, Math.round(w / 350));
    return w > 0 ? (w + ' 字 · 约 ' + mins + ' 分钟读完') : ('约 ' + mins + ' 分钟读完');
  }

  function scoreOf(p) {
    return (p && typeof p.score === 'number') ? p.score : null;
  }

  function scoreBadge(p) {
    var n = scoreOf(p);
    if (n === null) return '';
    return '<span class="badge-score" title="' + SCORE_HINT + '">' +
           SCORE_LABEL + ' ' + n + '</span>';
  }

  function postUrl(id) { return 'post.html?p=' + encodeURIComponent(id); }

  function param(name) {
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(window.location.search);
    if (!m) return '';
    try { return decodeURIComponent(m[1].replace(/\+/g, ' ')); }
    catch (e) { return ''; }
  }

  function allTags(list) {
    var seen = Object.create(null);
    var out = [];
    (list || visiblePosts()).forEach(function (p) {
      (p.tags || []).forEach(function (t) {
        if (!t) return;
        if (!seen[t]) { seen[t] = 0; out.push(t); }
        seen[t]++;
      });
    });
    if (window.EE_ORDER) out = window.EE_ORDER.sortTags(out, ORDER_TAGS);
    return { list: out, count: seen };
  }

  function renderMathSafe(el) {
    if (!el || !window.MD || typeof window.MD.renderMath !== 'function') return;
    try {
      var res = window.MD.renderMath(el);
      if (res && typeof res.catch === 'function') {
        res.catch(function (err) { console.warn('[app] KaTeX 渲染失败', err); });
      }
    } catch (e) {
      console.warn('[app] KaTeX 渲染异常', e);
    }
  }

  /* ---------- 绕开 GitHub Pages CDN 缓存的 11 分钟新鲜窗口 ---------- */

  function syncFresh() {
    try {
      var v = Number(sessionStorage.getItem(SYNC_KEY) || 0);
      if (!v) return false;
      if (Date.now() - v > SYNC_TTL) {
        sessionStorage.removeItem(SYNC_KEY);
        return false;
      }
      return true;
    } catch (e) { return false; }
  }

  function bustPath(url) {
    var m = url.lastIndexOf('/');
    if (m < 0) return url;
    var n = 3 + (Date.now() % 200);
    return url.slice(0, m) + new Array(n + 1).join('/') + url.slice(m + 1);
  }

  function bust(url) {
    return syncFresh() ? bustPath(url) : url;
  }

  function fetchJSON(url) {
    return fetch(bust(url)).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  /* ---------- 全文索引（公开 data/search.json，懒加载并与 cmdk.js 共享） ---------- */

  function hydrateSearchIntoPosts(items) {
    if (!Array.isArray(items) || !POSTS.length) return;
    var map = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it && it.id) map[it.id] = it;
    }
    for (var j = 0; j < POSTS.length; j++) {
      var p = POSTS[j];
      var hit = p && map[p.id];
      if (!hit) continue;
      if (typeof hit.x === 'string') p._searchText = hit.x;
      if (typeof hit.e === 'string' && !p.excerpt) p.excerpt = hit.e;
    }
  }

  function loadSearchIndex() {
    if (SEARCH_ITEMS) return Promise.resolve(SEARCH_ITEMS);
    if (SEARCH_PROMISE) return SEARCH_PROMISE;
    SEARCH_PROMISE = fetchJSON(SEARCH_URL).then(function (list) {
      if (!Array.isArray(list)) {
        SEARCH_PROMISE = null;
        return null;
      }
      SEARCH_ITEMS = list;
      hydrateSearchIntoPosts(list);
      FULL_TEXT_DONE = true;
      return list;
    }).catch(function (err) {
      console.warn('[app] data/search.json 未加载，搜索仅覆盖标题、标签与摘要', err);
      SEARCH_PROMISE = null;
      return null;
    });
    return SEARCH_PROMISE;
  }

  function startFullText() {
    return loadSearchIndex().then(function (list) { return !!list; });
  }

  window.EE_SEARCH = {
    load: loadSearchIndex,
    get: function () { return SEARCH_ITEMS; },
    isDone: function () { return FULL_TEXT_DONE; }
  };

  /* ---------- 公开列表数据加载 ---------- */

  function loadPosts() {
    return Promise.all([
      fetchJSON(INDEX_URL),
      fetch(bust(ORDER_URL))
        .then(function (res) { return res.ok ? res.json() : null; })
        .catch(function () { return null; })
    ]).then(function (both) {
      var list = both[0];
      var order = both[1];
      if (!Array.isArray(list)) throw new Error('索引数据格式不对');
      // 二次防御：过滤掉任何异常携带 hidden:true 的条目
      var clean = list.filter(function (p) { return p && p.id && p.hidden !== true; });
      var ord = window.EE_ORDER;
      if (ord) {
        ORDER_TAGS = ord.tagsOf(order);
        return ord.apply(clean, ord.idsOf(order));
      }
      return clean.slice().sort(function (a, b) {
        return String(b.date || '').localeCompare(String(a.date || ''));
      });
    });
  }

  /* ---------- 预渲染检测与正文按需加载 ---------- */

  function isPrerendered(postId) {
    var bodyEl = $('#post-body');
    if (!bodyEl) return false;
    var attr = bodyEl.getAttribute('data-prerendered');
    if (attr && (!postId || attr === postId)) return true;
    return !!(window.EE_PRERENDERED && STATIC_ID && (!postId || STATIC_ID === postId) &&
              bodyEl.children.length > 0 && !bodyEl.querySelector('.ee-skel-article'));
  }

  function currentPost() {
    if (!$('#post-body')) return null;
    var id = STATIC_ID || param('p');
    if (id) return byPublicId(id);
    var shown = visiblePosts();
    return shown[0] || null;
  }

  function applyContent(post, d) {
    if (!d || typeof d !== 'object') return false;
    if (d.hidden === true) return false;
    post.content = typeof d.content === 'string' ? d.content : '';
    if (typeof d.ai === 'string') post.ai = d.ai;
    if (d.aiOff === true) post.aiOff = true;
    return true;
  }

  /* 严格隔离：仅在公开列表中找到的文章才去取 data/c/<id>.json；
     对预渲染的 p/<id>.html（且非刚点过「同步最新」），直接复用静态 DOM 零闪烁。 */
  function preloadPostContent() {
    var post = currentPost();
    if (!post) return Promise.resolve();
    if (isPrerendered(post.id) && !syncFresh()) return Promise.resolve();
    if (typeof post.content === 'string' && post.content.length > 0) return Promise.resolve();
    return fetchJSON(CONTENT_DIR + encodeURIComponent(post.id) + '.json')
      .then(function (d) {
        if (!applyContent(post, d)) post._missing = true;
      })
      .catch(function (err) {
        console.warn('[app] 单篇正文未找到', err);
        if (!isPrerendered(post.id)) post._missing = true;
      });
  }

  /* ---------- 骨架屏与错误态 ---------- */

  function setLoading() {
    var list = $('#post-list');
    if (list) {
      var sk = '';
      for (var i = 0; i < 6; i++) {
        sk += '<div class="ee-skel-card" aria-hidden="true">' +
                '<div class="ee-skel-line w-75"></div>' +
                '<div class="ee-skel-line w-100"></div>' +
                '<div class="ee-skel-line w-50"></div>' +
              '</div>';
      }
      list.innerHTML = sk;
    }
    var arch = $('#archive-list');
    if (arch) {
      arch.innerHTML =
        '<div class="ee-skel-card" aria-hidden="true"><div class="ee-skel-line w-40"></div><div class="ee-skel-line w-100"></div><div class="ee-skel-line w-75"></div></div>' +
        '<div class="ee-skel-card" aria-hidden="true"><div class="ee-skel-line w-40"></div><div class="ee-skel-line w-100"></div><div class="ee-skel-line w-60"></div></div>';
    }
    var postMain = $('#post-main');
    if (postMain && !isPrerendered(STATIC_ID) && !postMain.classList.contains('ee-content-ready')) {
      postMain.classList.add('is-loading');
      var body = $('#post-body');
      if (body && !body.children.length) {
        body.innerHTML =
          '<div class="ee-skel-article" aria-hidden="true">' +
            '<div class="ee-skel-line w-100"></div>' +
            '<div class="ee-skel-line w-90"></div>' +
            '<div class="ee-skel-line w-75"></div>' +
            '<div class="ee-skel-line w-100"></div>' +
            '<div class="ee-skel-line w-60"></div>' +
          '</div>';
      }
    }
  }

  function showLoadError(err) {
    var tip = '文章加载失败' + (err && err.message ? '（' + err.message + '）' : '') +
              '，刷新试试。';
    var safeTip = esc(tip);
    var list = $('#post-list');
    if (list) list.innerHTML = '<div class="empty">' + safeTip + '</div>';
    var arch = $('#archive-list');
    if (arch) arch.innerHTML = '<div class="empty">' + safeTip + '</div>';
    var main = $('#post-main');
    if (main && !isPrerendered(STATIC_ID)) {
      main.classList.remove('is-loading');
      main.innerHTML =
        '<a class="back-link" href="index.html">← 返回首页</a>' +
        '<h1 style="font-family:var(--font-serif);margin:0 0 12px">文章加载失败</h1>' +
        '<p style="color:var(--text-2)">' + safeTip + '</p>';
    }
    console.error('[app] ' + tip, err);
  }

  /* ---------- 卡片 ---------- */

  function cardHTML(p) {
    var tags = (p.tags || []).map(function (t) {
      return '<span class="tag" data-tag="' + esc(t) + '">' + esc(t) + '</span>';
    }).join('');
    var isFeatured = (p.tags || []).indexOf('站长推荐') >= 0 || Number(p.score) >= 90;
    var primaryTag = (p.tags && p.tags.length) ? esc(p.tags[0]) : '';

    var who = (p.author && p.author !== DEFAULT_AUTHOR)
      ? '<span class="byline">' + esc(p.author) + '</span>'
      : (isOriginal(p) ? '<span class="badge-original">原创</span>' : '');

    // 顺序：日期 · 作者/原创 · 阅读时长 · 标签 · 评分（评分永远排最后）
    var bits = [
      '<time datetime="' + esc(p.date || '') + '">' + esc(fmtDate(p.date, 'long')) + '</time>'
    ];
    if (who) bits.push(who);
    bits.push('<span title="' + READING_HINT + '">' + readingShort(p) + '</span>');
    if (tags) bits.push(tags);
    var score = scoreBadge(p);
    if (score) bits.push(score);

    return '' +
      '<a class="post-card reveal' + (isFeatured ? ' is-featured' : '') + '"' +
         (primaryTag ? ' data-primary-tag="' + primaryTag + '"' : '') +
         ' href="' + postUrl(p.id) + '">' +
        '<h3>' + esc(p.title || '') + '</h3>' +
        '<p class="excerpt">' + esc(p.lede || p.excerpt || '') + '</p>' +
        '<div class="post-meta">' + bits.join('<span class="dot"></span>') + '</div>' +
      '</a>';
  }

  /* ---------- 入场动画（复用单个 IntersectionObserver，避免重复创建泄漏） ---------- */
  function observeReveal() {
    var items = document.querySelectorAll('.reveal:not(.in)');
    if (!items.length) return;

    if (!('IntersectionObserver' in window)) {
      Array.prototype.forEach.call(items, function (el) { el.classList.add('in'); });
      return;
    }

    if (!revealObserver) {
      revealObserver = new IntersectionObserver(function (entries) {
        var idx = 0;
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          var el = en.target;
          var delay = Math.min(idx++, 8) * 45;
          window.setTimeout(function () { el.classList.add('in'); }, delay);
          revealObserver.unobserve(el);
        });
      }, { rootMargin: '0px 0px -6% 0px', threshold: 0.04 });
    }

    Array.prototype.forEach.call(items, function (el) { revealObserver.observe(el); });
  }

  /* ---------- 「同步最新」：同时清空 SW 缓存 + 切换路径变体绕开 CDN ---------- */

  function clearSwCaches() {
    var tasks = [];

    // 1. 通知运行中的 Service Worker 清空缓存
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      tasks.push(new Promise(function (resolve) {
        var settled = false;
        var finish = function () { if (!settled) { settled = true; resolve(); } };
        var timer = setTimeout(finish, 700);
        try {
          var ch = new MessageChannel();
          ch.port1.onmessage = function () { clearTimeout(timer); finish(); };
          navigator.serviceWorker.controller.postMessage({ type: 'EE_CLEAR_CACHE' }, [ch.port2]);
        } catch (e) {
          clearTimeout(timer);
          finish();
        }
      }));
    }

    // 2. 双保险：页面侧直接清空 CacheStorage
    if (window.caches && typeof window.caches.keys === 'function') {
      tasks.push(
        window.caches.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) { return window.caches.delete(k); }));
        }).catch(function () {})
      );
    }

    return tasks.length ? Promise.all(tasks) : Promise.resolve();
  }

  function syncVariantUrl() {
    if (!/^https?:$/.test(location.protocol)) return location.href;
    var slashes = new Array(2 + (Date.now() % 200) + 1).join('/');
    var path = location.pathname.replace(/^\/+/, '');
    return location.origin + '/' + slashes + path + location.search + location.hash;
  }

  function triggerSyncFresh(btn) {
    try { sessionStorage.setItem(SYNC_KEY, String(Date.now())); } catch (e) { /* ignore */ }
    if (btn) {
      btn.classList.add('is-busy');
      btn.disabled = true;
    }
    clearSwCaches().then(function () {
      location.replace(syncVariantUrl());
    }, function () {
      location.replace(syncVariantUrl());
    });
  }

  function initSync() {
    var btn = $('.sync-btn');
    if (!btn) return;
    btn.addEventListener('click', function () { triggerSyncFresh(btn); });
  }

  window.EE_SYNC_FRESH = function () { triggerSyncFresh($('.sync-btn')); };

  /* ---------- PWA Service Worker 注册（仅公开阅读页，绝不在写作台注册） ---------- */

  function initServiceWorker() {
    if (document.querySelector('main.admin')) return;
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' &&
        !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;

    window.addEventListener('load', function () {
      var swUrl = 'sw.js';
      var scope = './';
      try {
        swUrl = new URL('sw.js', document.baseURI).href;
        scope = new URL('./', document.baseURI).pathname;
      } catch (e) { /* keep relative */ }
      navigator.serviceWorker.register(swUrl, { scope: scope }).catch(function () {
        /* 离线或受限环境下静默忽略 */
      });
    });
  }

  /* ---------- 回到顶部 ---------- */
  function initToTop() {
    if ($('.to-top')) return;

    var btn = document.createElement('button');
    btn.className = 'to-top';
    btn.type = 'button';
    btn.setAttribute('aria-label', '回到顶部');
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
                    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                    '<path d="M12 19V5M5 12l7-7 7 7"/></svg>';
    btn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.body.appendChild(btn);

    var onScroll = function () {
      btn.classList.toggle('show', window.scrollY > 520);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* ---------- 返回上一页（保留标签筛选与滚动位置） ---------- */

  function isListPage() {
    return !!(document.getElementById('post-list') ||
              document.getElementById('archive-list'));
  }

  function rememberListPos() {
    try {
      sessionStorage.setItem(LIST_POS_KEY, String(window.pageYOffset || 0));
    } catch (e) { /* ignore */ }
  }

  function restoreListPos() {
    if (!isListPage()) return;
    var v = null;
    try {
      v = sessionStorage.getItem(LIST_POS_KEY);
      sessionStorage.removeItem(LIST_POS_KEY);
    } catch (e) { return; }
    if (v === null) return;
    var y = parseInt(v, 10);
    if (!isFinite(y) || y <= 0) return;
    requestAnimationFrame(function () { window.scrollTo(0, y); });
  }

  function cameFromThisSite() {
    if (history.length < 2) return false;
    var ref = document.referrer || '';
    if (!ref) return false;
    try {
      return new URL(ref).origin === location.origin;
    } catch (e) {
      return false;
    }
  }

  function initBack() {
    var link = document.getElementById('back-link');
    if (!link || link.dataset.backBound) return;
    link.dataset.backBound = '1';
    link.addEventListener('click', function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
      if (!cameFromThisSite()) return;
      e.preventDefault();
      history.back();
    });
  }

  /* ---------- 提示条 ---------- */

  function toast(msg, isError) {
    var el = $('#toast');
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
    el.classList.toggle('err', !!isError);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  /* ---------- 分享文章链接 ---------- */

  function siteOrigin() {
    if (location.protocol === 'file:' ||
        /^(localhost|127\.|\[::1\])/.test(location.hostname)) return SITE_ORIGIN;
    return location.origin;
  }

  function shareUrl(id) {
    return siteOrigin() + '/p/' + encodeURIComponent(id) + '.html';
  }

  function shareText(post) {
    var title = String((post && post.title) || '').trim();
    var head = title ? title + ' - ' : '';
    return head + SITE_NAME + '的博客 - ' + shareUrl(post && post.id);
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
      ta.setSelectionRange(0, ta.value.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('浏览器不让复制'));
    });
  }

  function initShare(post) {
    if (!post) return;
    var btns = document.querySelectorAll('[data-share]');
    if (!btns.length) return;

    var box = $('#post-share');

    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        if (btn.dataset.shareBound) return;
        btn.dataset.shareBound = '1';
        var label = $('.share-text', btn);
        var resetTimer = null;

        btn.addEventListener('click', function () {
          copyText(shareText(post)).then(function () {
            toast('已复制标题和链接');
            if (!label) return;
            label.textContent = '已复制';
            btn.classList.add('done');
            clearTimeout(resetTimer);
            resetTimer = setTimeout(function () {
              label.textContent = '分享本文';
              btn.classList.remove('done');
            }, 1800);
          }).catch(function () {
            toast('复制失败，长按地址栏手动复制吧', true);
          });
        });
      })(btns[i]);
    }

    if (box) box.hidden = false;
  }

  /* ---------- 保存长图 ---------- */

  function longImageFooter() {
    var site = (window.SITE && window.SITE.data) || {};
    var hero = String((site.hero && site.hero.title) || '').trim();
    if (!hero) {
      var el = document.querySelector('#hero-title');
      hero = el ? String(el.textContent || '').trim() : '';
    }
    return hero ? SITE_NAME + ' · ' + hero : SITE_NAME;
  }

  function initLongImage(post) {
    var btn = $('#btn-longimg');
    if (!btn || !post || btn.dataset.liBound) return;
    btn.dataset.liBound = '1';
    btn.addEventListener('click', function () {
      if (!window.LongImage) { toast('长图功能没加载出来', true); return; }
      var label = $('span', btn);
      var old = label ? label.textContent : '';
      btn.disabled = true;
      if (label) label.textContent = '生成中…';
      toast('正在生成长图，文章越长越慢…');
      setTimeout(function () {
        var opts = {
          title: post.title || '',
          subtitle: fmtDate(post.date, 'long') + ' · ' + authorOf(post),
          body: $('#post-body'),
          footer: longImageFooter(),
          theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
        };
        LongImage.make(opts).then(function (canvases) {
          LongImage.show(canvases, opts.title || '文章', null, opts);
          toast('长图已生成');
        }).catch(function (err) {
          toast('长图生成失败：' + (err && err.message ? err.message : '未知错误'), true);
        }).then(function () {
          btn.disabled = false;
          if (label) label.textContent = old;
        });
      }, 30);
    });
  }

  /* ---------- 统一客户端全文匹配（支持多关键词与 search.json 纯文本） ---------- */

  function matchesQuery(p, qLower) {
    if (!qLower) return true;
    var terms = qLower.split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    var hay = [
      p.title || '',
      p.lede || '',
      p.excerpt || '',
      (p.tags || []).join(' '),
      p.author || '',
      p._searchText || ''
    ].join(' ').toLowerCase();
    for (var i = 0; i < terms.length; i++) {
      if (hay.indexOf(terms[i]) === -1) return false;
    }
    return true;
  }

  /* ---------- 首页 ---------- */
  function initIndex() {
    var listEl = $('#post-list');
    if (!listEl) return;

    var shown = visiblePosts();
    var tags = allTags(shown);
    var tagbarEl = $('#tagbar');
    var searchEl = $('#search');
    var state = { tag: '', q: '' };

    function readBookmarkMap() {
      var map = Object.create(null);
      try {
        var raw = JSON.parse(localStorage.getItem('ee-bookmarks') || '[]');
        if (Array.isArray(raw)) {
          raw.forEach(function (id) { if (id) map[String(id)] = true; });
        }
      } catch (e) { /* ignore */ }
      return map;
    }

    function countValidBookmarks(map) {
      var n = 0;
      for (var i = 0; i < shown.length; i++) {
        if (map[shown[i].id]) n++;
      }
      return n;
    }

    if (tagbarEl) {
      var html = '<button type="button" class="tag-btn on" data-tag="">全部<span class="count">' +
                 shown.length + '</span></button>';
      tags.list.forEach(function (t) {
        html += '<button type="button" class="tag-btn" data-tag="' + esc(t) + '">' +
                esc(t) + '<span class="count">' + tags.count[t] + '</span></button>';
      });
      var bmCount = countValidBookmarks(readBookmarkMap());
      if (bmCount > 0) {
        html += '<button type="button" class="tag-btn ee-bm-filter" data-tag="__bm__">★ 我的收藏<span class="count">' +
                bmCount + '</span></button>';
      }
      tagbarEl.innerHTML = html;

      tagbarEl.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.tag-btn') : null;
        if (!btn) return;
        setTag(btn.getAttribute('data-tag'));
        render();
        listEl.classList.remove('ee-list-fade');
        void listEl.offsetWidth;
        listEl.classList.add('ee-list-fade');
      });
    }

    function hasTagBtn(tag) {
      if (!tagbarEl) return false;
      for (var i = 0; i < tagbarEl.children.length; i++) {
        if (tagbarEl.children[i].getAttribute('data-tag') === tag) return true;
      }
      return false;
    }

    function setTag(t) {
      state.tag = t || '';
      if (!tagbarEl) return;
      Array.prototype.forEach.call(tagbarEl.children, function (b) {
        var on = b.getAttribute('data-tag') === state.tag;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }

    if (searchEl) {
      searchEl.addEventListener('focus', startFullText);

      var composing = false;
      var lastQ = null;
      function runSearch() {
        var q = searchEl.value.trim().toLowerCase();
        if (q === lastQ) return;
        lastQ = q;
        state.q = q;
        render();
        if (state.q && !FULL_TEXT_DONE) {
          startFullText().then(function (ok) { if (ok) render(); });
        }
      }
      searchEl.addEventListener('compositionstart', function () { composing = true; });
      searchEl.addEventListener('compositionend', function () {
        composing = false;
        runSearch();
      });
      searchEl.addEventListener('input', function (e) {
        if (composing || e.isComposing) return;
        runSearch();
      });
    }

    function syncUrl() {
      var qs = [];
      if (state.tag) qs.push('tag=' + encodeURIComponent(state.tag));
      if (state.q) qs.push('q=' + encodeURIComponent(state.q));
      var url = location.pathname + (qs.length ? '?' + qs.join('&') : '') + location.hash;
      try { history.replaceState(null, '', url); } catch (e) { /* ignore */ }
    }

    var bmMapCache = Object.create(null);

    function match(p) {
      if (state.tag === '__bm__') {
        if (!bmMapCache[p.id]) return false;
      } else if (state.tag && (p.tags || []).indexOf(state.tag) === -1) {
        return false;
      }
      return matchesQuery(p, state.q);
    }

    var VIEW_KEY = 'ee-home-view';
    var PAGE_SIZE = 36;
    var visibleLimit = PAGE_SIZE;

    function flipSwitchView(mode) {
      var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      var cards = Array.prototype.slice.call(listEl.querySelectorAll('.post-card')).slice(0, 36);
      var first = new Map();
      if (!reduced) {
        cards.forEach(function (el) {
          var r = el.getBoundingClientRect();
          if (r.width && r.height && r.bottom > -120 && r.top < window.innerHeight + 240) {
            first.set(el, r);
          }
        });
      }
      listEl.setAttribute('data-view', mode);
      if (reduced || !first.size) return;
      first.forEach(function (fr, el) {
        var lr = el.getBoundingClientRect();
        var dx = fr.left - lr.left;
        var dy = fr.top - lr.top;
        var sx = lr.width ? fr.width / lr.width : 1;
        var sy = lr.height ? fr.height / lr.height : 1;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02) return;
        el.style.transition = 'none';
        el.style.transformOrigin = 'top left';
        el.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + sx + ',' + sy + ')';
        el.offsetHeight;
        el.style.transition = 'transform .46s cubic-bezier(.22, 1, .36, 1)';
        el.style.transform = 'translate3d(0,0,0) scale(1,1)';
        setTimeout(function () {
          el.style.transition = '';
          el.style.transform = '';
          el.style.transformOrigin = '';
        }, 490);
      });
    }

    function moveSwitchThumb(sw) {
      if (!sw) return;
      var thumb = sw.querySelector('.vs-thumb');
      var active = sw.querySelector('button.on');
      if (!thumb || !active) return;
      thumb.style.width = active.offsetWidth + 'px';
      thumb.style.transform = 'translate3d(' + active.offsetLeft + 'px, 0, 0)';
    }

    function applyView(mode, animate) {
      if (mode !== 'grid2' && mode !== 'list') mode = 'grid3';
      if (animate) flipSwitchView(mode);
      else listEl.setAttribute('data-view', mode);
      try { localStorage.setItem(VIEW_KEY, mode); } catch (e) { /* ignore */ }
      var sw = document.getElementById('ee-view-switch');
      if (sw) {
        Array.prototype.forEach.call(sw.querySelectorAll('button[data-view]'), function (b) {
          var on = b.getAttribute('data-view') === mode;
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        moveSwitchThumb(sw);
      }
    }

    (function mountViewSwitch() {
      var toolbar = document.querySelector('.toolbar');
      if (!toolbar || document.getElementById('ee-view-switch')) return;
      var right = toolbar.querySelector('.toolbar-right');
      var sw = document.createElement('div');
      sw.id = 'ee-view-switch';
      sw.className = 'view-switch';
      sw.setAttribute('role', 'group');
      sw.setAttribute('aria-label', '切换列表布局');
      sw.innerHTML =
        '<span class="vs-thumb" aria-hidden="true"></span>' +
        '<button type="button" data-view="grid3" title="三列网格">三列</button>' +
        '<button type="button" data-view="grid2" title="两列网格">两列</button>' +
        '<button type="button" data-view="list" title="单列列表">列表</button>';
      sw.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('button[data-view]') : null;
        if (!btn) return;
        applyView(btn.getAttribute('data-view'), true);
      });
      var searchBox = toolbar.querySelector('.search-box');
      if (searchBox && searchBox.parentNode === toolbar) {
        toolbar.insertBefore(sw, searchBox);
      } else if (right) {
        right.appendChild(sw);
      } else {
        toolbar.appendChild(sw);
      }
      var saved = 'grid3';
      try { saved = localStorage.getItem(VIEW_KEY) || 'grid3'; } catch (e) { /* ignore */ }
      applyView(saved, false);
      requestAnimationFrame(function () { moveSwitchThumb(sw); });
      window.addEventListener('resize', function () { moveSwitchThumb(sw); }, { passive: true });
    })();

    function render(keepLimit) {
      syncUrl();
      if (!keepLimit) visibleLimit = PAGE_SIZE;
      if (state.tag === '__bm__') bmMapCache = readBookmarkMap();
      var result = shown.filter(match);
      if (!result.length) {
        var pending = state.q && !FULL_TEXT_DONE ? '（全文索引加载中，完成后会自动重搜）' : '';
        listEl.innerHTML = shown.length
          ? '<div class="empty">没有找到相关的文章。' + pending + '</div>'
          : '<div class="empty">还没有公开文章。去 <a href="write.html" ' +
            'style="color:var(--accent)">写作台</a> 写第一篇吧。</div>';
        return;
      }
      var slice = result.slice(0, visibleLimit);
      var rest = result.length - slice.length;
      listEl.innerHTML = slice.map(cardHTML).join('') +
        (rest > 0
          ? '<div class="load-more-wrap">' +
              '<button type="button" class="load-more-btn" id="btn-load-more">' +
                '展开更多文章（还有 ' + rest + ' 篇）' +
              '</button>' +
              '<button type="button" class="load-more-btn is-ghost" id="btn-load-all">显示全部</button>' +
            '</div>'
          : '');
      var moreBtn = document.getElementById('btn-load-more');
      if (moreBtn) {
        moreBtn.addEventListener('click', function () {
          visibleLimit += PAGE_SIZE;
          render(true);
        });
      }
      var allBtn = document.getElementById('btn-load-all');
      if (allBtn) {
        allBtn.addEventListener('click', function () {
          visibleLimit = result.length;
          render(true);
        });
      }
      observeReveal();
    }

    var urlTag = param('tag');
    if (urlTag && hasTagBtn(urlTag)) {
      setTag(urlTag);
    }
    if (searchEl) {
      var urlQ = param('q');
      if (urlQ) searchEl.value = urlQ;
      state.q = searchEl.value.trim().toLowerCase();
    }

    render();

    if (state.q && !FULL_TEXT_DONE) {
      startFullText().then(function (ok) { if (ok) render(); });
    }
  }

  /* ---------- 文章页：AI 摘要 + 原文链接 + 分享行 ---------- */

  function initAiIntro(post, prerendered) {
    var box = $('#ai-intro');
    if (!box) return;

    var btn = $('#ai-toggle');
    var inner = $('#ai-intro-inner');
    var srcEl = $('#post-source');

    var hasPreAi = !!(prerendered && inner && inner.innerHTML.trim().length > 0);
    var text = (post.ai || '').trim();
    var showAi = (!!text && post.aiOff !== true) || (hasPreAi && post.aiOff !== true);
    var src = (post.source || '').trim();
    var gone = post.sourceGone === true;

    if (showAi && inner) {
      if (!hasPreAi || syncFresh()) {
        inner.innerHTML = MD.render(text);
      }
      renderMathSafe(inner);
      if (btn && !btn.dataset.aiBound) {
        btn.dataset.aiBound = '1';
        btn.addEventListener('click', function () {
          var open = btn.getAttribute('aria-expanded') === 'true';
          btn.setAttribute('aria-expanded', open ? 'false' : 'true');
          box.classList.toggle('open', !open);
        });
      }
    } else if (btn) {
      btn.remove();
    }

    if (srcEl) {
      if (!src && !gone) {
        srcEl.remove();
      } else {
        srcEl.hidden = false;
        var safeSrc = (src && /^https?:\/\//i.test(src) && window.MD && MD.safeUrl)
          ? MD.safeUrl(src, { allowMailto: false }) : '';
        if (safeSrc) srcEl.href = safeSrc;
        else srcEl.removeAttribute('href');
        if (gone && !srcEl.dataset.goneBound) {
          srcEl.dataset.goneBound = '1';
          srcEl.addEventListener('click', function (e) {
            e.preventDefault();
            toast('原文已删除');
          });
        }
      }
    }

    box.hidden = false;
  }

  /* ---------- 正文图片点击放大（灯箱） ---------- */

  function initLightbox(bodyEl) {
    if (!bodyEl || bodyEl.dataset.lbBound) return;
    bodyEl.dataset.lbBound = '1';

    var box = null;

    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    }

    function close() {
      if (!box) return;
      var cur = box;
      box = null;
      cur.classList.remove('is-open');
      cur.classList.add('is-closing');
      document.body.classList.remove('lb-open');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () { if (cur.parentNode) cur.remove(); }, 220);
    }

    function open(src, alt) {
      if (!src) return;
      close();
      box = document.createElement('div');
      box.className = 'img-lightbox';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-label', alt || '查看大图');
      var im = document.createElement('img');
      im.src = src;
      im.alt = alt || '';
      box.appendChild(im);
      document.body.appendChild(box);
      requestAnimationFrame(function () { if (box) box.classList.add('is-open'); });
      document.body.classList.add('lb-open');
      box.addEventListener('click', close);
      document.addEventListener('keydown', onKey);
    }

    bodyEl.addEventListener('click', function (e) {
      var t = e.target;
      var img = t && t.closest ? t.closest('img.md-img') : null;
      if (!img) return;
      open(img.getAttribute('src'), img.getAttribute('alt') || '');
    });
  }

  /* ---------- 代码块一键复制 ---------- */
  function initCodeCopy(bodyEl) {
    if (!bodyEl) return;
    var pres = bodyEl.querySelectorAll('.md-pre');
    for (var i = 0; i < pres.length; i++) {
      (function (pre) {
        if (pre.querySelector('.code-copy-btn')) return;
        var code = pre.querySelector('code');
        if (!code) return;
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'code-copy-btn';
        btn.textContent = '复制';
        btn.setAttribute('aria-label', '复制代码');
        btn.addEventListener('click', function () {
          var text = code.textContent || '';
          var done = function (ok) {
            btn.textContent = ok ? '已复制' : '失败';
            btn.classList.toggle('is-copied', ok);
            setTimeout(function () {
              btn.textContent = '复制';
              btn.classList.remove('is-copied');
            }, 1800);
          };
          copyText(text).then(function () { done(true); }, function () { done(false); });
        });
        pre.appendChild(btn);
      })(pres[i]);
    }
  }

  /* ---------- 文章页主初始化 ---------- */
  function initPost() {
    var bodyEl = $('#post-body');
    if (!bodyEl) return;

    var shown = visiblePosts();
    var id = STATIC_ID || param('p');
    var post = id ? byPublicId(id) : (shown[0] || null);
    var wrap = $('#post-main');

    // 不存在的文章或隐藏文章：严格展示干净的「文章不存在」状态，绝不泄漏隐藏内容
    if (!post || post._missing) {
      document.title = '文章不存在 · Ever Eternity';
      if (wrap) {
        wrap.classList.remove('is-loading');
        wrap.innerHTML =
          '<a class="back-link" id="back-link" href="index.html">← 返回首页</a>' +
          '<section class="notfound-card" aria-labelledby="nf-post-title">' +
            '<div class="page-eyebrow" aria-hidden="true">404 · ARTICLE NOT FOUND</div>' +
            '<h1 id="nf-post-title">找不到这篇文章</h1>' +
            '<p class="sub">文章不存在、尚未公开，或者链接里的地址不对。</p>' +
            '<div class="notfound-acts">' +
              '<a class="nf-btn nf-primary" href="index.html">返回首页</a>' +
              '<a class="nf-btn" href="archive.html">全部文章</a>' +
            '</div>' +
          '</section>';
        initBack();
      }
      return;
    }

    var prerendered = isPrerendered(post.id) && !syncFresh();

    document.title = post.title + ' · Ever Eternity';

    var titleEl = $('#post-title');
    if (titleEl && (!prerendered || !titleEl.textContent.trim())) {
      titleEl.textContent = post.title;
    }
    var dateEl = $('#post-date');
    if (dateEl && (!prerendered || !dateEl.textContent.trim())) {
      dateEl.textContent = fmtDate(post.date, 'long');
    }
    var authorEl = $('#post-author');
    if (authorEl && (!prerendered || !authorEl.textContent.trim())) {
      authorEl.textContent = authorOf(post);
    }

    var timeEl = $('#post-time');
    if (timeEl) {
      if (!prerendered || !timeEl.textContent.trim()) {
        timeEl.textContent = readingLong(post);
      }
      timeEl.title = READING_HINT;
    }

    var tagsWrap = $('#post-meta-tags-wrap');
    var tagsEl = $('#post-meta-tags');
    if (tagsWrap && tagsEl) {
      var tagHtml = (post.tags || []).map(function (t) {
        return '<span class="tag" data-tag="' + esc(t) + '">' + esc(t) + '</span>';
      }).join('');
      tagsWrap.hidden = !tagHtml;
      if (!prerendered || !tagsEl.innerHTML.trim()) tagsEl.innerHTML = tagHtml;
    }

    var scoreWrap = $('#post-meta-score-wrap');
    var scoreEl = $('#post-meta-score');
    if (scoreWrap && scoreEl) {
      var badge = scoreBadge(post);
      scoreWrap.hidden = !badge;
      if (!prerendered || !scoreEl.innerHTML.trim()) scoreEl.innerHTML = badge;
    }

    var originalEl = $('#post-original');
    if (originalEl) originalEl.hidden = !isOriginal(post);

    var ledeEl = $('#post-lede');
    if (ledeEl) {
      if (post.lede) {
        if (!prerendered || !ledeEl.textContent.trim()) ledeEl.textContent = post.lede;
      } else {
        ledeEl.remove();
      }
    }

    initAiIntro(post, prerendered);
    initShare(post);

    if (!prerendered) {
      bodyEl.innerHTML = MD.render(post.content || '');
      if (wrap) {
        wrap.classList.remove('is-loading');
        var hdr = $('.post-header', wrap);
        [hdr, bodyEl].forEach(function (el) {
          if (!el) return;
          el.classList.remove('ee-content-ready');
          void el.offsetWidth;
          el.classList.add('ee-content-ready');
        });
      }
    } else if (wrap) {
      wrap.classList.remove('is-loading');
    }

    // 自托管懒加载 KaTeX（仅在正文包含 .md-math 时发起网络请求）
    renderMathSafe(bodyEl);

    initLightbox(bodyEl);
    initCodeCopy(bodyEl);
    initLongImage(post);

    // 挂载可插拔评论区或编辑联系卡片
    if (window.EE_COMMENTS && typeof window.EE_COMMENTS.mount === 'function') {
      try { window.EE_COMMENTS.mount(post); } catch (e) { console.warn('[app] 评论区挂载失败', e); }
    }

    // 延伸阅读推荐（按共同标签 + 同作者 + 高分，仅在公开文章中挑选）
    var navEl = $('#post-nav');
    if (navEl && !$('#post-related')) {
      var myTags = Object.create(null);
      (post.tags || []).forEach(function (t) { myTags[t] = true; });
      var cands = shown.filter(function (p) { return p.id !== post.id; }).map(function (p) {
        var pts = 0;
        (p.tags || []).forEach(function (t) { if (myTags[t]) pts += 3; });
        if (p.author && p.author === post.author) pts += 1;
        if (Number(p.score) >= 85) pts += 0.5;
        return { p: p, pts: pts };
      }).filter(function (x) { return x.pts > 0; }).sort(function (a, b) {
        if (b.pts !== a.pts) return b.pts - a.pts;
        return String(b.p.date || '').localeCompare(String(a.p.date || ''));
      }).slice(0, 3);
      if (cands.length) {
        var rel = document.createElement('section');
        rel.id = 'post-related';
        rel.className = 'post-related';
        rel.innerHTML =
          '<h2 class="related-head">延伸阅读</h2>' +
          '<div class="related-grid">' +
            cands.map(function (x) {
              var p = x.p;
              var tgs = (p.tags || []).slice(0, 2).map(function (t) {
                return '<span class="tag" data-tag="' + esc(t) + '">' + esc(t) + '</span>';
              }).join('');
              return '<a class="related-card" href="' + postUrl(p.id) + '">' +
                '<div class="related-ttl">' + esc(p.title) + '</div>' +
                '<div class="related-meta"><time>' + esc(fmtDate(p.date)) + '</time>' + tgs + '</div>' +
              '</a>';
            }).join('') +
          '</div>';
        navEl.parentNode.insertBefore(rel, navEl);
      }
    }

    // 上一篇 / 下一篇（严格仅在公开文章之间导航）
    if (navEl) {
      var idx = shown.indexOf(post);
      if (idx < 0) {
        navEl.innerHTML = '';
      } else {
        var newer = idx > 0 ? shown[idx - 1] : null;
        var older = idx < shown.length - 1 ? shown[idx + 1] : null;
        var out = '';
        out += older
          ? '<a class="prev" href="' + postUrl(older.id) + '"><span class="dir">← 上一篇</span>' +
            '<span class="ttl">' + esc(older.title) + '</span></a>'
          : '<span></span>';
        out += newer
          ? '<a class="next" href="' + postUrl(newer.id) + '"><span class="dir">下一篇 →</span>' +
            '<span class="ttl">' + esc(newer.title) + '</span></a>'
          : '<span></span>';
        navEl.innerHTML = out;
      }
    }

    // 顶部阅读进度条（防重复挂载）
    if (!$('.reading-progress')) {
      var bar = document.createElement('div');
      bar.className = 'reading-progress';
      document.body.appendChild(bar);

      var onScroll = function () {
        var h = document.documentElement.scrollHeight - window.innerHeight;
        bar.style.width = (h > 0 ? Math.min(100, (window.scrollY / h) * 100) : 0) + '%';
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('resize', onScroll, { passive: true });
      onScroll();
    }

    // 通知 enhance.js 等模块：文章已就绪（供 TOC / 收藏 / 进度记忆挂载）
    try {
      window.dispatchEvent(new CustomEvent('ee:post-rendered', {
        detail: { post: post, prerendered: prerendered }
      }));
    } catch (e) { /* ignore */ }
  }

  /* ---------- 全部文章页（archive.html） ---------- */
  function initArchive() {
    var el = $('#archive-list');
    if (!el) return;

    var stat = $('#archive-stat');
    var all = visiblePosts();
    var cloud = $('#tag-cloud');
    var searchEl = $('#archive-search');

    var state = { tag: param('tag') || '', q: (param('q') || '').trim() };

    function syncUrl() {
      var qs = [];
      if (state.tag) qs.push('tag=' + encodeURIComponent(state.tag));
      if (state.q) qs.push('q=' + encodeURIComponent(state.q));
      var url = location.pathname + (qs.length ? '?' + qs.join('&') : '');
      try { history.replaceState(null, '', url); } catch (e) { /* ignore */ }
    }

    function match(p) {
      if (state.tag && (p.tags || []).indexOf(state.tag) === -1) return false;
      return matchesQuery(p, state.q.toLowerCase());
    }

    function renderCloud() {
      if (!cloud) return;
      var t = allTags(all);
      var qOnly = state.q ? '?q=' + encodeURIComponent(state.q) : '';
      var qAnd = state.q ? '&q=' + encodeURIComponent(state.q) : '';
      var chips = '<a class="chip' + (state.tag ? '' : ' on') +
                  '" href="archive.html' + qOnly + '">全部' +
                  '<span class="count">' + all.length + '</span></a>';
      chips += t.list.map(function (x) {
        return '<a class="chip' + (x === state.tag ? ' on' : '') +
               '" data-tag="' + esc(x) +
               '" href="archive.html?tag=' + encodeURIComponent(x) + qAnd + '">' +
               esc(x) + '<span class="count">' + t.count[x] + '</span></a>';
      }).join('');
      cloud.innerHTML = chips;
    }

    /* 统计与洞察面板只依赖全部公开文章，初始化时渲染一次即可，避免搜索打字时反复重建 DOM */
    function renderStatsDashboard() {
      var head = document.querySelector('.page-head');
      if (!head) return;
      var box = head.querySelector('.archive-stats');
      if (!box) {
        box = document.createElement('div');
        box.className = 'archive-stats';
        head.appendChild(box);
      }
      var years = Object.create(null);
      var totalWords = 0;
      var origCount = 0;
      all.forEach(function (p) {
        var y = String(p.date || '').slice(0, 4);
        if (y) years[y] = true;
        totalWords += wordsOf(p);
        if (p.original === true || isOriginal(p)) origCount++;
      });
      var yList = Object.keys(years).sort();
      var span = yList.length ? (yList.length === 1 ? yList[0] : (yList[0] + '–' + yList[yList.length - 1])) : '—';
      var wordsText = totalWords >= 10000 ? (totalWords / 10000).toFixed(1) + ' 万' : String(totalWords);
      box.innerHTML =
        '<div class="stat-card"><span class="stat-num">' + all.length + '</span><span class="stat-lbl">公开文章</span></div>' +
        '<div class="stat-card"><span class="stat-num">' + wordsText + '</span><span class="stat-lbl">总字数</span></div>' +
        '<div class="stat-card"><span class="stat-num">' + span + '</span><span class="stat-lbl">跨越年份</span></div>' +
        '<div class="stat-card"><span class="stat-num">' + origCount + '</span><span class="stat-lbl">原创随笔</span></div>';

      var ins = head.querySelector('.archive-insights');
      if (!ins) {
        ins = document.createElement('div');
        ins.className = 'archive-insights';
        head.appendChild(ins);
      }

      // 1) 连续年代柱状分布
      var decCounts = Object.create(null);
      var minDec = 9999, maxDec = 0;
      all.forEach(function (p) {
        var yr = parseInt(String(p.date || '').slice(0, 4), 10);
        if (!yr || isNaN(yr)) return;
        var dec = Math.floor(yr / 10) * 10;
        decCounts[dec] = (decCounts[dec] || 0) + 1;
        if (dec < minDec) minDec = dec;
        if (dec > maxDec) maxDec = dec;
      });
      var decList = [];
      if (minDec <= maxDec) {
        for (var d = minDec; d <= maxDec; d += 10) decList.push(d);
      }
      var maxDC = 1;
      decList.forEach(function (d) { if ((decCounts[d] || 0) > maxDC) maxDC = decCounts[d]; });
      var decBars = decList.map(function (d) {
        var c = decCounts[d] || 0;
        var pct = c ? Math.max(10, Math.round((c / maxDC) * 100)) : 3;
        return '<button type="button" class="dec-col' + (c ? '' : ' is-empty') + '" data-dec="' + d +
               '" title="' + d + 's · ' + c + ' 篇">' +
               '<span class="dec-num">' + (c || '') + '</span>' +
               '<span class="dec-track"><i style="height:' + pct + '%"></i></span>' +
               '<span class="dec-lbl">' + String(d).slice(2) + 's</span></button>';
      }).join('');
      var decSpanLabel = (minDec <= maxDec) ? ('（' + minDec + 's–' + maxDec + 's）') : '';

      // 2) 近 12 个月发文热力格
      var now = new Date();
      var mCounts = Object.create(null);
      all.forEach(function (p) {
        var ym = String(p.date || '').slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(ym)) mCounts[ym] = (mCounts[ym] || 0) + 1;
      });
      var monthList = [];
      var maxMC = 1;
      for (var mi = 11; mi >= 0; mi--) {
        var md = new Date(now.getFullYear(), now.getMonth() - mi, 1);
        var ymKey = md.getFullYear() + '-' + String(md.getMonth() + 1).padStart(2, '0');
        var mc = mCounts[ymKey] || 0;
        if (mc > maxMC) maxMC = mc;
        monthList.push({ ym: ymKey, m: (md.getMonth() + 1) + '月', c: mc });
      }
      var mCells = monthList.map(function (it) {
        var lv = it.c === 0 ? 0 : Math.min(4, Math.ceil((it.c / maxMC) * 4));
        return '<div class="m-cell lv-' + lv + '" title="' + it.ym + ' · ' + it.c + ' 篇">' +
               '<span class="m-cnt">' + (it.c || '·') + '</span>' +
               '<span class="m-lbl">' + it.m + '</span></div>';
      }).join('');

      // 3) 高频标签 Top 6
      var tg = allTags(all);
      var topTags = tg.list.slice().sort(function (a, b) {
        return (tg.count[b] || 0) - (tg.count[a] || 0);
      }).slice(0, 6);
      var maxTC = topTags.length ? (tg.count[topTags[0]] || 1) : 1;
      var bars = topTags.map(function (t) {
        var cnt = tg.count[t] || 0;
        var pct = Math.max(8, Math.round((cnt / maxTC) * 100));
        return '<a class="ins-bar-row" data-tag="' + esc(t) +
               '" href="archive.html?tag=' + encodeURIComponent(t) + '">' +
               '<span class="ins-bar-lbl">' + esc(t) + '</span>' +
               '<span class="ins-bar-track"><i style="width:' + pct + '%"></i></span>' +
               '<span class="ins-bar-num">' + cnt + '</span></a>';
      }).join('');

      ins.innerHTML =
        '<div class="ins-panel">' +
          '<div class="ins-title">近 12 个月活跃度<span>连续无缺口</span></div>' +
          '<div class="m-grid">' + mCells + '</div>' +
          '<div class="ins-title ins-sub-title">全站年代分布' + decSpanLabel + '<span>点击直达</span></div>' +
          '<div class="dec-chart">' + decBars + '</div>' +
        '</div>' +
        '<div class="ins-panel">' +
          '<div class="ins-title">高频标签 Top 6<span>按篇数</span></div>' +
          '<div class="ins-bars">' + bars + '</div>' +
        '</div>';

      Array.prototype.forEach.call(ins.querySelectorAll('.dec-col'), function (btn) {
        btn.addEventListener('click', function () {
          var dec = parseInt(btn.getAttribute('data-dec'), 10);
          var heads = document.querySelectorAll('.year-head');
          for (var i = 0; i < heads.length; i++) {
            var y = parseInt(heads[i].textContent.trim(), 10);
            if (y >= dec && y < dec + 10) {
              heads[i].scrollIntoView({ behavior: 'smooth', block: 'start' });
              break;
            }
          }
        });
      });
    }

    function statText(n) {
      if (state.q) {
        return '搜索「' + state.q + '」' +
               (state.tag ? ' · 标签：' + state.tag : '') +
               ' · 共 ' + n + ' 篇';
      }
      if (state.tag) return '标签：' + state.tag + ' · 共 ' + n + ' 篇';
      return '';
    }

    function render() {
      syncUrl();
      renderCloud();

      var shown = all.filter(match);

      if (!shown.length) {
        var pending = state.q && !FULL_TEXT_DONE ? '（全文索引加载中，完成后会自动重搜）' : '';
        el.innerHTML = '<div class="empty">' +
          (state.q ? '没有找到相关的文章。' + pending
                   : state.tag ? '没有标签是「' + esc(state.tag) + '」的文章。'
                               : '还没有文章。') +
          '</div>';
        if (stat) stat.textContent = statText(0) || '共 0 篇';
        return;
      }

      var groups = Object.create(null);
      var order = [];
      shown.forEach(function (p) {
        var y = String(p.date || '').slice(0, 4) || '未知';
        if (!groups[y]) { groups[y] = []; order.push(y); }
        groups[y].push(p);
      });
      order.sort(function (a, b) { return b.localeCompare(a); });

      el.innerHTML = order.map(function (y) {
        var items = groups[y].map(function (p) {
          var sc = scoreOf(p);
          return '<a class="arch-item" href="' + postUrl(p.id) + '">' +
                   '<time datetime="' + esc(p.date || '') + '">' + esc(fmtDate(p.date)) + '</time>' +
                   '<span class="t">' + esc(p.title || '') + '</span>' +
                   (sc === null ? '' :
                     '<span class="s" title="' + SCORE_HINT + '">' +
                     SCORE_LABEL + ' ' + sc + '</span>') +
                   '<span class="a">' + esc(authorOf(p)) + '</span>' +
                 '</a>';
        }).join('');
        return '<section class="year-group">' +
                 '<h2 class="year-head"><span class="year-dot"></span>' + esc(y) +
                 '<span class="year-count">' + groups[y].length + ' 篇</span></h2>' + items +
               '</section>';
      }).join('');
      el.classList.remove('ee-content-ready');
      void el.offsetWidth;
      el.classList.add('ee-content-ready');

      if (stat) {
        if (state.q || state.tag) {
          stat.textContent = statText(shown.length);
        } else {
          var words = shown.reduce(function (n, p) { return n + wordsOf(p); }, 0);
          stat.textContent = '共 ' + shown.length + ' 篇 · 约 ' +
                             (words / 1000).toFixed(1) + ' 千字';
        }
      }
    }

    if (searchEl) {
      if (state.q) searchEl.value = state.q;
      searchEl.addEventListener('focus', startFullText);

      var composing = false;
      var lastQ = null;
      function runSearch() {
        var q = searchEl.value.trim();
        if (q === lastQ) return;
        lastQ = q;
        state.q = q;
        render();
        if (state.q && !FULL_TEXT_DONE) {
          startFullText().then(function (ok) { if (ok) render(); });
        }
      }
      searchEl.addEventListener('compositionstart', function () { composing = true; });
      searchEl.addEventListener('compositionend', function () {
        composing = false;
        runSearch();
      });
      searchEl.addEventListener('input', function (e) {
        if (composing || e.isComposing) return;
        runSearch();
      });
    }

    renderStatsDashboard();
    render();

    if (state.q && !FULL_TEXT_DONE) {
      startFullText().then(function (ok) { if (ok) render(); });
    }
  }

  /* ---------- 导航高亮 ---------- */
  function highlightNav() {
    var page = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
    Array.prototype.forEach.call(document.querySelectorAll('.nav a'), function (a) {
      var href = (a.getAttribute('href') || '').toLowerCase();
      if (href === page || (page === '' && href === 'index.html')) {
        a.classList.add('active');
        a.setAttribute('aria-current', 'page');
      }
    });
  }

  /* ---------- 公开只读接口（供 cmdk.js / enhance.js 复用） ---------- */
  window.EE_POSTS = function () { return visiblePosts(); };

  /* ---------- 启动 ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    highlightNav();
    initToTop();
    initBack();
    initSync();
    initServiceWorker();
    setLoading();

    // 若为预渲染的 p/<id>.html，先立刻激活公式、灯箱和代码块复制，不等 index.json
    if (STATIC_ID && isPrerendered(STATIC_ID)) {
      var preBody = $('#post-body');
      if (preBody) {
        renderMathSafe(preBody);
        renderMathSafe($('#ai-intro-inner'));
        initLightbox(preBody);
        initCodeCopy(preBody);
      }
    }

    if (isListPage() && 'scrollRestoration' in history) {
      history.scrollRestoration = 'manual';
    }

    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('.post-card, .arch-item')) rememberListPos();
    });

    window.addEventListener('pageshow', function (e) {
      if (e.persisted) restoreListPos();
    });

    if (window.SITE) {
      window.SITE.load().then(window.SITE.apply).catch(function (err) {
        console.warn('[app] 站点信息未读到，沿用静态兜底内容', err);
      }).then(window.SITE.reveal, window.SITE.reveal);
    }

    loadPosts().then(function (list) {
      POSTS = list;
      if (SEARCH_ITEMS) hydrateSearchIntoPosts(SEARCH_ITEMS);
      initIndex();
      initArchive();
      return preloadPostContent();
    }).then(function () {
      initPost();
      observeReveal();
      restoreListPos();
    }).catch(showLoadError);
  });
})();
