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
  var HISTORY_KEY = 'ee-read-history';
  var CONTINUE_DISMISS_KEY = 'ee-continue-dismissed';
  var currentVisibleLimit = 36;
  var homeRefreshBookmarks = null;

  var revealObserver = null;
  var toastTimer = null;

  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function listPosStorageKey() {
    var clean = (location.pathname || '/').replace(/^\/+/, '/');
    return LIST_POS_KEY + ':' + clean;
  }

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

  function postUrl(id) { return 'p/' + encodeURIComponent(id) + '.html'; }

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
      if (typeof hit.x === 'string') {
        p._searchText = hit.x;
        p._lcHay = null;
      }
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
    var id = STATIC_ID || param('p') || param('id');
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

  var prefetchedPostId = '';
  var prefetchedPostPromise = null;

  /* 动态 post.html?p=<id> 兜底页：与 loadPosts() 并发拉取单篇正文，消除串行瀑布延迟；
     应用前仍严格经过 byPublicId() 公开白名单校验，绝不暴露隐藏文章。 */
  function startEarlyPostFetch() {
    if (!$('#post-body')) return;
    var id = STATIC_ID || param('p') || param('id');
    if (!id) return;
    if (isPrerendered(id) && !syncFresh()) return;
    prefetchedPostId = id;
    prefetchedPostPromise = fetchJSON(CONTENT_DIR + encodeURIComponent(id) + '.json')
      .catch(function () { return null; });
  }

  /* 严格隔离：仅在公开列表中找到的文章才去取 data/c/<id>.json；
     对预渲染的 p/<id>.html（且非刚点过「同步最新」），直接复用静态 DOM 零闪烁。 */
  function preloadPostContent() {
    var post = currentPost();
    if (!post) return Promise.resolve();
    if (isPrerendered(post.id) && !syncFresh()) return Promise.resolve();
    if (typeof post.content === 'string' && post.content.length > 0) return Promise.resolve();
    var p = (prefetchedPostPromise && prefetchedPostId === post.id)
      ? prefetchedPostPromise
      : fetchJSON(CONTENT_DIR + encodeURIComponent(post.id) + '.json');
    return p
      .then(function (d) {
        if (!d || !applyContent(post, d)) {
          if (!isPrerendered(post.id)) post._missing = true;
        }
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

  function cardHTML(p, instant, enterDelayMs) {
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

    var cls = 'post-card' +
              (instant ? ' reveal in' : ' reveal') +
              (typeof enterDelayMs === 'number' ? ' ee-card-enter' : '') +
              (isFeatured ? ' is-featured' : '');
    var styleAttr = typeof enterDelayMs === 'number'
      ? ' style="--ee-d:' + enterDelayMs + 'ms"'
      : '';

    return '' +
      '<a class="' + cls + '"' + styleAttr +
         (primaryTag ? ' data-primary-tag="' + primaryTag + '"' : '') +
         ' href="' + postUrl(p.id) + '">' +
        '<h3>' + esc(p.title || '') + '</h3>' +
        '<p class="excerpt">' + esc(p.lede || p.excerpt || '') + '</p>' +
        '<div class="post-meta">' + bits.join('<span class="dot"></span>') + '</div>' +
      '</a>';
  }

  function replayAnim(el, cls) {
    if (!el || reduceMotion()) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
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

    // 2. 双保险：页面侧仅清空本站 ee-* 缓存，不误伤同源其他缓存
    if (window.caches && typeof window.caches.keys === 'function') {
      tasks.push(
        window.caches.keys().then(function (keys) {
          return Promise.all(
            keys.filter(function (k) { return k.indexOf('ee-') === 0; })
              .map(function (k) { return window.caches.delete(k); })
          );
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

    var swNotified = false;
    try {
      navigator.serviceWorker.addEventListener('message', function (ev) {
        if (swNotified || !ev || !ev.data || ev.data.type !== 'EE_DATA_UPDATED') return;
        swNotified = true;
        toast('站点有内容更新，可点右上角同步最新');
      });
    } catch (e) { /* ignore */ }

    window.addEventListener('load', function () {
      var swUrl = location.origin + '/sw.js';
      var scope = '/';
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
      window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
    });
    document.body.appendChild(btn);

    var onScroll = function () {
      btn.classList.toggle('show', window.scrollY > 520);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  /* ---------- 返回上一页（按页面路径隔离保存滚动位置与分页展开条数） ---------- */

  function isListPage() {
    return !!(document.getElementById('post-list') ||
              document.getElementById('archive-list'));
  }

  function readSavedListState() {
    try {
      var raw = sessionStorage.getItem(listPosStorageKey());
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : { y: parseInt(raw, 10) || 0 };
    } catch (e) { return null; }
  }

  function rememberListPos() {
    try {
      sessionStorage.setItem(listPosStorageKey(), JSON.stringify({
        y: Math.round(window.pageYOffset || 0),
        limit: currentVisibleLimit
      }));
    } catch (e) { /* ignore */ }
  }

  function restoreListPos() {
    if (!isListPage()) return;
    var st = readSavedListState();
    try { sessionStorage.removeItem(listPosStorageKey()); } catch (e) { /* ignore */ }
    if (!st) return;
    var y = parseInt(st.y, 10);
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
      if (typeof window.EE_NAVIGATE_BACK === 'function') window.EE_NAVIGATE_BACK();
      else history.back();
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
          url: shareUrl(post.id),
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

  /* ---------- 友好 RSS / JSON Feed 订阅弹层 ---------- */
  function initFeedModal() {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      var a = e.target && e.target.closest ? e.target.closest('[data-feed-trigger]') : null;
      if (!a) return;
      e.preventDefault();

      var rssUrl = siteOrigin() + '/feed.xml';
      var jsonUrl = siteOrigin() + '/feed.json';
      var old = document.getElementById('ee-feed-modal');
      if (old && old.parentNode) old.remove();

      var prevFocus = document.activeElement;
      var bd = document.createElement('div');
      bd.id = 'ee-feed-modal';
      bd.className = 'ee-kbd-backdrop';
      bd.innerHTML =
        '<div class="ee-kbd-dialog ee-feed-dialog" role="dialog" aria-modal="true" aria-label="订阅本站更新">' +
          '<div class="ee-kbd-head">' +
            '<h3>订阅更新（RSS / JSON Feed）</h3>' +
            '<button type="button" class="ee-kbd-close" aria-label="关闭">×</button>' +
          '</div>' +
          '<p class="ee-feed-desc">把下方任一订阅源地址添加到 Follow、Inoreader、NetNewsWire 或 Reeder，即可无打扰获取最新公开文章全文。</p>' +
          '<div class="ee-feed-list">' +
            '<div class="ee-feed-row">' +
              '<div><strong>RSS 2.0</strong><span>通用全文订阅源</span></div>' +
              '<div class="ee-feed-acts">' +
                '<button type="button" class="ee-feed-btn is-primary" data-copy-feed="' + esc(rssUrl) + '">复制地址</button>' +
                '<a class="ee-feed-btn" href="feed.xml" target="_blank" rel="noopener noreferrer">打开 XML</a>' +
              '</div>' +
            '</div>' +
            '<div class="ee-feed-row">' +
              '<div><strong>JSON Feed 1.1</strong><span>现代结构化订阅源</span></div>' +
              '<div class="ee-feed-acts">' +
                '<button type="button" class="ee-feed-btn is-primary" data-copy-feed="' + esc(jsonUrl) + '">复制地址</button>' +
                '<a class="ee-feed-btn" href="feed.json" target="_blank" rel="noopener noreferrer">打开 JSON</a>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';

      function closeFeed() {
        document.removeEventListener('keydown', onFeedKey);
        bd.classList.remove('is-open');
        if (!document.querySelector('.ee-cmdk-backdrop.is-open, .ee-toc-sheet-backdrop.is-open, .img-lightbox.is-open, .li-overlay, .ee-quote-modal')) {
          document.body.classList.remove('lb-open');
        }
        if (prevFocus && typeof prevFocus.focus === 'function') {
          try { prevFocus.focus(); } catch (err) {}
        }
        setTimeout(function () { if (bd.parentNode) bd.remove(); }, 200);
      }
      function onFeedKey(ev) {
        if (ev.key === 'Tab') {
          var focusables = Array.prototype.slice.call(
            bd.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')
          ).filter(function (el) { return !el.hidden && el.offsetParent !== null; });
          if (focusables.length) {
            var first = focusables[0], last = focusables[focusables.length - 1];
            if (ev.shiftKey && (document.activeElement === first || !bd.contains(document.activeElement))) {
              ev.preventDefault(); last.focus();
            } else if (!ev.shiftKey && document.activeElement === last) {
              ev.preventDefault(); first.focus();
            }
          }
          return;
        }
        if (ev.key === 'Escape' && !ev.defaultPrevented) {
          ev.preventDefault();
          closeFeed();
        }
      }

      bd.addEventListener('click', function (ev) {
        if (ev.target === bd || (ev.target.closest && ev.target.closest('.ee-kbd-close'))) {
          closeFeed();
          return;
        }
        var cp = ev.target.closest ? ev.target.closest('[data-copy-feed]') : null;
        if (cp) {
          var u = cp.getAttribute('data-copy-feed');
          copyText(u).then(function () {
            toast('已复制订阅地址：' + u);
            cp.textContent = '已复制 ✓';
            setTimeout(function () { cp.textContent = '复制地址'; }, 1600);
          }, function () {
            toast('复制失败，请手动打开并复制地址栏', true);
          });
        }
      });
      document.addEventListener('keydown', onFeedKey);
      document.body.appendChild(bd);
      document.body.classList.add('lb-open');
      void bd.offsetWidth;
      requestAnimationFrame(function () {
        if (!bd.parentNode) return;
        bd.classList.add('is-open');
        var closeBtn = bd.querySelector('.ee-kbd-close');
        if (closeBtn) closeBtn.focus();
      });
    });
  }

  /* ---------- 统一客户端全文匹配（缓存小写语料 + 多关键词 + 统一默认作者） ---------- */

  function matchesQuery(p, qLower) {
    if (!qLower) return true;
    var terms = qLower.split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    if (!p._lcHay) {
      p._lcHay = [
        p.title || '',
        p.lede || '',
        p.excerpt || '',
        (p.tags || []).join(' '),
        authorOf(p),
        p._searchText || ''
      ].join(' ').toLowerCase();
    }
    for (var i = 0; i < terms.length; i++) {
      if (p._lcHay.indexOf(terms[i]) === -1) return false;
    }
    return true;
  }

  function sortPostsList(list, sortMode) {
    if (!sortMode || sortMode === 'default') return list;
    var copy = list.slice();
    if (sortMode === 'score') {
      copy.sort(function (a, b) {
        var sa = scoreOf(a) === null ? -1 : scoreOf(a);
        var sb = scoreOf(b) === null ? -1 : scoreOf(b);
        if (sb !== sa) return sb - sa;
        return String(b.date || '').localeCompare(String(a.date || ''));
      });
    } else if (sortMode === 'latest') {
      copy.sort(function (a, b) {
        return String(b.date || '').localeCompare(String(a.date || ''));
      });
    } else if (sortMode === 'words') {
      copy.sort(function (a, b) {
        var dw = wordsOf(b) - wordsOf(a);
        if (dw !== 0) return dw;
        return String(b.date || '').localeCompare(String(a.date || ''));
      });
    }
    return copy;
  }

  function readHistoryList() {
    try {
      var raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (e) { return []; }
  }

  function readBookmarkMapFromStorage() {
    var map = Object.create(null);
    try {
      var raw = JSON.parse(localStorage.getItem('ee-bookmarks') || '[]');
      if (Array.isArray(raw)) {
        raw.forEach(function (id) { if (id) map[String(id)] = true; });
      }
    } catch (e) { /* ignore */ }
    return map;
  }

  var ICON_BOOK = '<svg class="ui-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
  var ICON_BM = '<svg class="ui-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';
  var ICON_ZOOM_IN = '<svg class="ui-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M11 8v6M8 11h6"/></svg>';
  var ICON_ZOOM_OUT = '<svg class="ui-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35M8 11h6"/></svg>';

  function needsFullText(q) {
    return String(q || '').replace(/\s+/g, '').length >= 2;
  }

  /* ---------- 首页 ---------- */
  function initIndex() {
    var listEl = $('#post-list');
    if (!listEl) return null;

    var shown = visiblePosts();
    var tags = allTags(shown);
    var tagbarEl = $('#tagbar');
    var searchEl = $('#search');
    var state = { tag: '', q: '', sort: 'default', only: '' };

    function countValidBookmarks(map) {
      var n = 0;
      for (var i = 0; i < shown.length; i++) {
        if (map[shown[i].id]) n++;
      }
      return n;
    }

    var lastContinueSig = '';

    function dismissContinueWrap(wrap) {
      if (!wrap || !wrap.parentNode || wrap.dataset.closing) return;
      wrap.dataset.closing = '1';
      wrap.classList.remove('is-open');
      wrap.classList.add('is-closing');
      setTimeout(function () { if (wrap.parentNode) wrap.remove(); }, 380);
    }

    function renderContinueRibbon() {
      var old = document.getElementById('ee-continue-reading');
      try {
        if (sessionStorage.getItem(CONTINUE_DISMISS_KEY) === '1') {
          if (old) dismissContinueWrap(old);
          lastContinueSig = '';
          return;
        }
      } catch (e) {}
      var hist = readHistoryList();
      if (!hist.length) {
        if (old) dismissContinueWrap(old);
        lastContinueSig = '';
        return;
      }
      var byId = Object.create(null);
      shown.forEach(function (p) { byId[p.id] = p; });
      var unfinished = [];
      for (var i = 0; i < hist.length && unfinished.length < 3; i++) {
        var h = hist[i];
        if (!h || !h.id || h.done) continue;
        var pct = Number(h.pct) || 0;
        if (pct < 0.08 || pct >= 0.92) continue;
        var p = byId[h.id];
        if (!p) continue;
        unfinished.push({ p: p, pct: Math.round(pct * 100) });
      }
      if (!unfinished.length) {
        if (old) dismissContinueWrap(old);
        lastContinueSig = '';
        return;
      }
      var sig = unfinished.map(function (it) { return it.p.id + ':' + it.pct; }).join('|');
      if (old && !old.dataset.closing && sig === lastContinueSig) return;
      lastContinueSig = sig;

      var itemsHtml = unfinished.map(function (it) {
        return '<a class="continue-item" href="' + postUrl(it.p.id) + '">' +
          '<span class="continue-ttl">' + esc(it.p.title || '') + '</span>' +
          '<span class="continue-meta">' +
            '<span class="continue-bar"><i style="width:' + it.pct + '%"></i></span>' +
            '<span class="continue-pct">' + it.pct + '%</span>' +
          '</span>' +
        '</a>';
      }).join('');

      if (old && !old.dataset.closing) {
        var itemsBox = old.querySelector('.continue-items');
        if (itemsBox) {
          itemsBox.innerHTML = itemsHtml;
          replayAnim(itemsBox, 'ee-list-fade');
          return;
        }
      }
      if (old && old.parentNode) old.remove();

      var wrap = document.createElement('div');
      wrap.id = 'ee-continue-reading';
      wrap.className = 'continue-ribbon-wrap';
      wrap.innerHTML =
        '<div class="continue-ribbon-clip">' +
          '<section class="continue-ribbon" aria-label="继续阅读">' +
            '<div class="continue-head">' +
              '<span class="continue-label">' + ICON_BOOK + '<span>继续上次阅读</span></span>' +
              '<button type="button" class="continue-dismiss" aria-label="本次隐藏继续阅读提示">收起</button>' +
            '</div>' +
            '<div class="continue-items">' + itemsHtml + '</div>' +
          '</section>' +
        '</div>';
      wrap.querySelector('.continue-dismiss').addEventListener('click', function () {
        try { sessionStorage.setItem(CONTINUE_DISMISS_KEY, '1'); } catch (e) {}
        lastContinueSig = '';
        dismissContinueWrap(wrap);
      });
      if (tagbarEl && tagbarEl.parentNode) {
        tagbarEl.parentNode.insertBefore(wrap, tagbarEl);
      } else {
        listEl.parentNode.insertBefore(wrap, listEl);
      }
      void wrap.offsetWidth;
      requestAnimationFrame(function () {
        if (wrap.parentNode && !wrap.dataset.closing) wrap.classList.add('is-open');
      });
    }

    function renderTagbar() {
      if (!tagbarEl) return;
      var html = '<button type="button" class="tag-btn' + (state.tag === '' ? ' on' : '') +
                 '" data-tag="" aria-pressed="' + (state.tag === '' ? 'true' : 'false') + '">全部<span class="count">' +
                 shown.length + '</span></button>';
      tags.list.forEach(function (t) {
        var on = state.tag === t;
        html += '<button type="button" class="tag-btn' + (on ? ' on' : '') +
                '" data-tag="' + esc(t) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
                esc(t) + '<span class="count">' + tags.count[t] + '</span></button>';
      });
      var bmCount = countValidBookmarks(readBookmarkMapFromStorage());
      if (bmCount > 0) {
        var bmOn = state.tag === '__bm__';
        html += '<button type="button" class="tag-btn ee-bm-filter' + (bmOn ? ' on' : '') +
                '" data-tag="__bm__" aria-pressed="' + (bmOn ? 'true' : 'false') + '">' + ICON_BM + '我的收藏<span class="count">' +
                bmCount + '</span></button>';
      } else if (state.tag === '__bm__') {
        state.tag = '';
      }
      tagbarEl.innerHTML = html;
    }

    if (tagbarEl) {
      renderTagbar();
      tagbarEl.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.tag-btn') : null;
        if (!btn) return;
        setTag(btn.getAttribute('data-tag'));
        render(false, true);
      });
    }

    // 挂载轻量排序与精选筛选条（默认 | 高分 | 最新 | 长文 + 原创 / 90+ 精选）
    var filterBarEl = document.getElementById('ee-home-filters');
    if (!filterBarEl && tagbarEl && tagbarEl.parentNode) {
      filterBarEl = document.createElement('div');
      filterBarEl.id = 'ee-home-filters';
      filterBarEl.className = 'filter-strip';
      filterBarEl.innerHTML =
        '<div class="sort-pills" role="group" aria-label="排序方式">' +
          '<button type="button" class="sort-pill on" data-sort="default" aria-pressed="true">默认排序</button>' +
          '<button type="button" class="sort-pill" data-sort="score" aria-pressed="false">高分优先</button>' +
          '<button type="button" class="sort-pill" data-sort="latest" aria-pressed="false">最新发布</button>' +
          '<button type="button" class="sort-pill" data-sort="words" aria-pressed="false">深度长文</button>' +
        '</div>' +
        '<div class="quick-pills" role="group" aria-label="快速过滤">' +
          '<button type="button" class="quick-pill" data-only="orig" aria-pressed="false">仅看原创</button>' +
          '<button type="button" class="quick-pill" data-only="top" aria-pressed="false">90+ 精选</button>' +
        '</div>';
      tagbarEl.parentNode.insertBefore(filterBarEl, listEl);

      filterBarEl.addEventListener('click', function (e) {
        var sb = e.target.closest ? e.target.closest('[data-sort]') : null;
        if (sb) {
          var nextSort = sb.getAttribute('data-sort') || 'default';
          if (nextSort === state.sort) return;
          state.sort = nextSort;
          syncFilterStrip();
          render(false, true);
          return;
        }
        var qb = e.target.closest ? e.target.closest('[data-only]') : null;
        if (qb) {
          var nextOnly = qb.getAttribute('data-only') || '';
          state.only = state.only === nextOnly ? '' : nextOnly;
          syncFilterStrip();
          render(false, true);
        }
      });
    }

    function syncFilterStrip() {
      if (!filterBarEl) return;
      Array.prototype.forEach.call(filterBarEl.querySelectorAll('[data-sort]'), function (b) {
        var on = b.getAttribute('data-sort') === state.sort;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      Array.prototype.forEach.call(filterBarEl.querySelectorAll('[data-only]'), function (b) {
        var on = b.getAttribute('data-only') === state.only;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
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
      var composing = false;
      var lastQ = null;
      var searchTimer = 0;
      function runSearch() {
        var q = searchEl.value.trim().toLowerCase();
        if (q === lastQ) return;
        lastQ = q;
        state.q = q;
        render(false, true);
        if (needsFullText(state.q) && !FULL_TEXT_DONE) {
          startFullText().then(function (ok) { if (ok) render(false, true); });
        }
      }
      function scheduleSearch() {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(runSearch, 90);
      }
      searchEl.addEventListener('compositionstart', function () { composing = true; });
      searchEl.addEventListener('compositionend', function () {
        composing = false;
        runSearch();
      });
      searchEl.addEventListener('input', function (e) {
        if (composing || e.isComposing) return;
        scheduleSearch();
      });
    }

    function syncUrl() {
      var qs = [];
      if (state.tag) qs.push('tag=' + encodeURIComponent(state.tag));
      if (state.q) qs.push('q=' + encodeURIComponent(state.q));
      if (state.sort && state.sort !== 'default') qs.push('sort=' + encodeURIComponent(state.sort));
      if (state.only) qs.push('only=' + encodeURIComponent(state.only));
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
      if (state.only === 'orig' && !isOriginal(p)) return false;
      if (state.only === 'top' && (scoreOf(p) === null || scoreOf(p) < 90)) return false;
      return matchesQuery(p, state.q);
    }

    var VIEW_KEY = 'ee-home-view';
    var PAGE_SIZE = 36;
    var savedPosState = readSavedListState();
    var visibleLimit = (savedPosState && savedPosState.limit > PAGE_SIZE) ? savedPosState.limit : PAGE_SIZE;
    currentVisibleLimit = visibleLimit;

    var flipCleanupTimer = 0;
    function flipSwitchView(mode) {
      var reduced = reduceMotion();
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

      // 批量读取全部目标位置，再统一写入，避免 36 次强制同步回流
      var animItems = [];
      first.forEach(function (fr, el) {
        var lr = el.getBoundingClientRect();
        var dx = fr.left - lr.left;
        var dy = fr.top - lr.top;
        var sx = lr.width ? fr.width / lr.width : 1;
        var sy = lr.height ? fr.height / lr.height : 1;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02) return;
        animItems.push({ el: el, dx: dx, dy: dy, sx: sx, sy: sy });
      });
      if (!animItems.length) return;

      clearTimeout(flipCleanupTimer);
      animItems.forEach(function (it) {
        it.el.style.transition = 'none';
        it.el.style.transformOrigin = 'top left';
        it.el.style.transform = 'translate3d(' + it.dx + 'px,' + it.dy + 'px,0) scale(' + it.sx + ',' + it.sy + ')';
      });
      void listEl.offsetHeight;
      animItems.forEach(function (it) {
        it.el.style.transition = 'transform .44s cubic-bezier(.22, 1, .36, 1)';
        it.el.style.transform = 'translate3d(0,0,0) scale(1,1)';
      });
      flipCleanupTimer = setTimeout(function () {
        animItems.forEach(function (it) {
          it.el.style.transition = '';
          it.el.style.transform = '';
          it.el.style.transformOrigin = '';
        });
      }, 480);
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
      var defaultMode = window.innerWidth <= 560 ? 'grid2' : 'grid3';
      var saved = defaultMode;
      try { saved = localStorage.getItem(VIEW_KEY) || defaultMode; } catch (e) { /* ignore */ }
      applyView(saved, false);
      requestAnimationFrame(function () { moveSwitchThumb(sw); });
      window.addEventListener('resize', function () { moveSwitchThumb(sw); }, { passive: true });
    })();

    var renderedResult = [];
    var renderedCount = 0;

    function buildLoadMoreHTML(rest) {
      if (rest <= 0) return '';
      return '<div class="load-more-wrap">' +
        '<button type="button" class="load-more-btn" id="btn-load-more">' +
          '展开更多文章（还有 ' + rest + ' 篇）' +
        '</button>' +
        '<button type="button" class="load-more-btn is-ghost" id="btn-load-all">显示全部</button>' +
      '</div>';
    }

    function bindLoadMore(result) {
      var moreBtn = document.getElementById('btn-load-more');
      if (moreBtn) {
        moreBtn.addEventListener('click', function () {
          visibleLimit += PAGE_SIZE;
          appendMoreCards(result);
        });
      }
      var allBtn = document.getElementById('btn-load-all');
      if (allBtn) {
        allBtn.addEventListener('click', function () {
          visibleLimit = result.length;
          appendMoreCards(result);
        });
      }
    }

    /* 展开更多文章时仅平滑追加新卡片，绝不闪刷屏幕上已读到的旧卡片 */
    function appendMoreCards(result) {
      currentVisibleLimit = visibleLimit;
      var nextSlice = result.slice(renderedCount, visibleLimit);
      var oldWrap = listEl.querySelector('.load-more-wrap');
      if (oldWrap && oldWrap.parentNode) oldWrap.remove();
      if (nextSlice.length) {
        var html = nextSlice.map(function (p, i) {
          return cardHTML(p, true, Math.min(i, 12) * 28);
        }).join('');
        listEl.insertAdjacentHTML('beforeend', html);
        renderedCount += nextSlice.length;
      }
      var rest = result.length - renderedCount;
      if (rest > 0) {
        listEl.insertAdjacentHTML('beforeend', buildLoadMoreHTML(rest));
        bindLoadMore(result);
      }
    }

    function render(keepLimit, interactive) {
      syncUrl();
      if (!keepLimit) visibleLimit = PAGE_SIZE;
      currentVisibleLimit = visibleLimit;
      if (state.tag === '__bm__') bmMapCache = readBookmarkMapFromStorage();
      var result = sortPostsList(shown.filter(match), state.sort);
      renderedResult = result;
      if (!result.length) {
        renderedCount = 0;
        var pending = state.q && !FULL_TEXT_DONE ? '（全文索引加载中，完成后会自动重搜）' : '';
        listEl.innerHTML = shown.length
          ? '<div class="empty">没有找到相关的文章。' + pending + '</div>'
          : '<div class="empty">还没有公开文章。去 <a href="write.html" ' +
            'style="color:var(--accent)">写作台</a> 写第一篇吧。</div>';
        replayAnim(listEl, 'ee-list-fade');
        return;
      }
      var slice = result.slice(0, visibleLimit);
      renderedCount = slice.length;
      var rest = result.length - slice.length;
      // 交互式搜索/筛选/排序与首次脱骨加载均采用整列表丝滑淡入，杜绝 IntersectionObserver 引起的空白闪烁
      var useInstant = !!interactive || !!listEl.querySelector('.ee-skel-card');
      listEl.innerHTML = slice.map(function (p) { return cardHTML(p, useInstant); }).join('') +
        buildLoadMoreHTML(rest);
      bindLoadMore(result);
      if (useInstant) {
        replayAnim(listEl, 'ee-list-fade');
      } else {
        observeReveal();
      }
    }

    homeRefreshBookmarks = function () {
      renderTagbar();
      renderContinueRibbon();
      if (state.tag === '__bm__') render(true, true);
    };

    var urlTag = param('tag');
    if (urlTag && hasTagBtn(urlTag)) {
      setTag(urlTag);
    }
    var urlSort = param('sort');
    if (urlSort === 'score' || urlSort === 'latest' || urlSort === 'words') state.sort = urlSort;
    var urlOnly = param('only');
    if (urlOnly === 'orig' || urlOnly === 'top') state.only = urlOnly;
    syncFilterStrip();

    if (searchEl) {
      var urlQ = param('q');
      if (urlQ) searchEl.value = urlQ;
      state.q = searchEl.value.trim().toLowerCase();
    }

    renderContinueRibbon();
    render(visibleLimit > PAGE_SIZE);

    if (needsFullText(state.q) && !FULL_TEXT_DONE) {
      return startFullText().then(function (ok) { if (ok) render(true); });
    }
    return null;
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
    } else {
      box.classList.remove('open');
      if (inner) inner.innerHTML = '';
      if (btn) btn.remove();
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

  /* ---------- 正文图片画廊灯箱（多图切换 / 2×缩放 / 标题说明 / 键盘无障碍） ---------- */

  function initLightbox(bodyEl) {
    if (!bodyEl) return;
    var imgs = bodyEl.querySelectorAll('img.md-img');
    for (var ii = 0; ii < imgs.length; ii++) {
      if (!imgs[ii].hasAttribute('tabindex')) {
        imgs[ii].setAttribute('tabindex', '0');
        imgs[ii].setAttribute('role', 'button');
        imgs[ii].setAttribute('aria-label', (imgs[ii].getAttribute('alt') || '查看图片') + '（点击放大）');
      }
    }
    if (bodyEl.dataset.lbBound) return;
    bodyEl.dataset.lbBound = '1';

    var box = null;
    var gallery = [];
    var curIdx = 0;
    var zoomed = false;
    var prevFocus = null;

    function syncZoomBtn() {
      var zb = box && box.querySelector('.lb-zoom-btn');
      if (!zb) return;
      zb.setAttribute('aria-pressed', zoomed ? 'true' : 'false');
      zb.setAttribute('aria-label', zoomed ? '还原图片尺寸' : '放大图片');
      zb.innerHTML = (zoomed ? ICON_ZOOM_OUT : ICON_ZOOM_IN) + '<span>' + (zoomed ? '还原' : '放大') + '</span>';
    }

    function refreshSlide(dir) {
      if (!box || !gallery.length) return;
      var item = gallery[curIdx];
      var im = box.querySelector('.lb-img');
      var cap = box.querySelector('.lb-caption');
      var cnt = box.querySelector('.lb-counter');
      var prevBtn = box.querySelector('.lb-prev');
      var nextBtn = box.querySelector('.lb-next');
      var stage = box.querySelector('.lb-stage');
      zoomed = false;
      syncZoomBtn();
      if (stage) { stage.scrollTop = 0; stage.scrollLeft = 0; }
      if (im) {
        im.classList.remove('is-zoomed', 'lb-swap-next', 'lb-swap-prev');
        im.src = item.src;
        im.alt = item.alt;
        if (dir && !reduceMotion()) {
          void im.offsetWidth;
          im.classList.add(dir > 0 ? 'lb-swap-next' : 'lb-swap-prev');
        }
      }
      if (cap) {
        cap.textContent = item.alt || '';
        cap.hidden = !item.alt;
      }
      if (cnt) {
        cnt.textContent = (curIdx + 1) + ' / ' + gallery.length;
        cnt.hidden = gallery.length <= 1;
      }
      if (prevBtn) prevBtn.hidden = gallery.length <= 1;
      if (nextBtn) nextBtn.hidden = gallery.length <= 1;
    }

    function step(delta) {
      if (gallery.length <= 1) return;
      curIdx = (curIdx + delta + gallery.length) % gallery.length;
      refreshSlide(delta);
    }

    function onKey(e) {
      if (e.defaultPrevented) return;
      if (e.key === 'Tab' && box) {
        var focusables = Array.prototype.slice.call(
          box.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter(function (el) { return !el.hidden && el.offsetParent !== null; });
        if (focusables.length) {
          var first = focusables[0], last = focusables[focusables.length - 1];
          if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) {
            e.preventDefault(); last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault(); first.focus();
          }
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        step(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        step(1);
      }
    }

    function close() {
      if (!box) return;
      var cur = box;
      box = null;
      cur.classList.remove('is-open');
      cur.classList.add('is-closing');
      if (!document.querySelector('.ee-cmdk-backdrop.is-open, .ee-kbd-backdrop.is-open, .ee-toc-sheet-backdrop.is-open, .li-overlay, .ee-quote-modal')) {
        document.body.classList.remove('lb-open');
      }
      document.removeEventListener('keydown', onKey);
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus(); } catch (err) {}
      }
      prevFocus = null;
      setTimeout(function () { if (cur.parentNode) cur.remove(); }, 220);
    }

    function openAt(clickedImg) {
      var src = clickedImg && clickedImg.getAttribute('src');
      if (!src) return;
      var validImgs = Array.prototype.slice.call(bodyEl.querySelectorAll('img.md-img'))
        .filter(function (el) { return !!el.getAttribute('src'); });
      gallery = validImgs.map(function (el) {
        return { src: el.getAttribute('src') || '', alt: el.getAttribute('alt') || '' };
      });
      curIdx = Math.max(0, validImgs.indexOf(clickedImg));
      close();
      prevFocus = document.activeElement;

      box = document.createElement('div');
      box.className = 'img-lightbox';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-label', '图片画廊预览');
      box.innerHTML =
        '<div class="lb-topbar">' +
          '<span class="lb-counter" hidden></span>' +
          '<div class="lb-top-acts">' +
            '<button type="button" class="lb-btn lb-zoom-btn" aria-pressed="false" aria-label="放大图片">' + ICON_ZOOM_IN + '<span>放大</span></button>' +
            '<button type="button" class="lb-btn lb-close-btn" aria-label="关闭大图">×</button>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="lb-nav lb-prev" aria-label="上一张" hidden>‹</button>' +
        '<div class="lb-stage"><img class="lb-img" src="" alt=""></div>' +
        '<button type="button" class="lb-nav lb-next" aria-label="下一张" hidden>›</button>' +
        '<div class="lb-caption" hidden></div>';

      document.body.appendChild(box);
      refreshSlide(0);
      void box.offsetWidth;
      requestAnimationFrame(function () {
        if (box) {
          box.classList.add('is-open');
          var closeBtn = box.querySelector('.lb-close-btn');
          if (closeBtn) closeBtn.focus();
        }
      });
      document.body.classList.add('lb-open');

      var touchX = 0;
      box.addEventListener('touchstart', function (ev) {
        if (ev.touches && ev.touches.length === 1) touchX = ev.touches[0].clientX;
      }, { passive: true });
      box.addEventListener('touchend', function (ev) {
        if (zoomed || !ev.changedTouches || !ev.changedTouches.length) return;
        var dx = ev.changedTouches[0].clientX - touchX;
        if (Math.abs(dx) > 54) step(dx > 0 ? -1 : 1);
      }, { passive: true });

      box.addEventListener('click', function (ev) {
        if (ev.target.closest && ev.target.closest('.lb-close-btn')) { close(); return; }
        if (ev.target.closest && ev.target.closest('.lb-prev')) { step(-1); return; }
        if (ev.target.closest && ev.target.closest('.lb-next')) { step(1); return; }
        if (ev.target.closest && (ev.target.closest('.lb-zoom-btn') || ev.target.classList.contains('lb-img'))) {
          var im = box && box.querySelector('.lb-img');
          if (im) {
            zoomed = !zoomed;
            im.classList.toggle('is-zoomed', zoomed);
            syncZoomBtn();
          }
          return;
        }
        if (ev.target === box || ev.target.classList.contains('lb-stage')) close();
      });
      document.addEventListener('keydown', onKey);
    }

    bodyEl.addEventListener('click', function (e) {
      var img = e.target && e.target.closest ? e.target.closest('img.md-img') : null;
      if (img) openAt(img);
    });
    bodyEl.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var img = e.target && e.target.closest ? e.target.closest('img.md-img') : null;
      if (img) {
        e.preventDefault();
        openAt(img);
      }
    });
  }

  /* ---------- 代码块外层固定头栏 + 一键复制（横向滚动时标签与按钮永不漂走） ---------- */
  function initCodeCopy(bodyEl) {
    if (!bodyEl) return;
    var pres = bodyEl.querySelectorAll('.md-pre');
    for (var i = 0; i < pres.length; i++) {
      (function (pre) {
        if (pre.parentNode && pre.parentNode.classList && pre.parentNode.classList.contains('md-pre-wrap')) return;
        var code = pre.querySelector('code');
        if (!code) return;
        var lang = pre.getAttribute('data-lang') || '';
        var wrap = document.createElement('div');
        wrap.className = 'md-pre-wrap';
        var bar = document.createElement('div');
        bar.className = 'md-pre-bar';
        if (lang) {
          var badge = document.createElement('span');
          badge.className = 'md-pre-lang';
          badge.textContent = lang;
          bar.appendChild(badge);
        }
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
        bar.appendChild(btn);
        pre.parentNode.insertBefore(wrap, pre);
        wrap.appendChild(bar);
        wrap.appendChild(pre);
        pre.classList.add('has-bar');
      })(pres[i]);
    }
  }

  /* ---------- 多篇系列连载自动归组（如《关于AI For Math的一些思考（一）~（四）》） ---------- */
  var CN_PART_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10, '上': 1, '中': 2, '下': 3 };

  function parseSeriesInfo(title) {
    var m = /^(.*?)\s*[（(]([一二三四五六七八九十上中下]|\d+)[）)]\s*$/.exec(String(title || '').trim());
    if (!m) return null;
    var stem = m[1].trim();
    if (stem.length < 4) return null;
    var rawNum = m[2];
    var order = CN_PART_NUM[rawNum] || parseInt(rawNum, 10) || 0;
    return { stem: stem, order: order, label: rawNum };
  }

  function mountSeriesCard(post, shown) {
    var old = document.getElementById('post-series');
    if (old && old.parentNode) old.remove();
    var info = parseSeriesInfo(post.title);
    if (!info) return;
    var parts = [];
    for (var i = 0; i < shown.length; i++) {
      var sp = parseSeriesInfo(shown[i].title);
      if (sp && sp.stem === info.stem) {
        parts.push({ post: shown[i], order: sp.order, label: sp.label });
      }
    }
    if (parts.length < 2) return;
    parts.sort(function (a, b) {
      if (a.order !== b.order) return a.order - b.order;
      return String(a.post.date || '').localeCompare(String(b.post.date || ''));
    });
    var curIdx = -1;
    for (var k = 0; k < parts.length; k++) {
      if (parts[k].post.id === post.id) { curIdx = k; break; }
    }
    var readDone = Object.create(null);
    readHistoryList().forEach(function (h) { if (h && h.id && h.done) readDone[h.id] = true; });
    var nextPart = (curIdx >= 0 && curIdx < parts.length - 1) ? parts[curIdx + 1] : null;

    var card = document.createElement('section');
    card.id = 'post-series';
    card.className = 'post-series';
    card.setAttribute('aria-label', '系列连载目录');
    card.innerHTML =
      '<div class="series-head">' +
        '<span class="series-badge">系列连载</span>' +
        '<strong class="series-title">' + esc(info.stem) + '</strong>' +
        '<span class="series-count">第 ' + (curIdx + 1) + ' / ' + parts.length + ' 篇</span>' +
      '</div>' +
      '<ol class="series-list">' +
        parts.map(function (it, idx) {
          var isCur = it.post.id === post.id;
          var doneMark = readDone[it.post.id] && !isCur ? '<span class="series-done" title="已读">✓</span>' : '';
          return '<li class="' + (isCur ? 'is-current' : '') + '">' +
            (isCur
              ? '<span class="series-cur-item"><span class="series-idx">' + (idx + 1) + '.</span> ' + esc(it.post.title) + '<span class="series-now">正在阅读</span></span>'
              : '<a href="' + postUrl(it.post.id) + '"><span class="series-idx">' + (idx + 1) + '.</span> ' + esc(it.post.title) + doneMark + '</a>') +
          '</li>';
        }).join('') +
      '</ol>' +
      (nextPart
        ? '<div class="series-foot"><a class="series-next" href="' + postUrl(nextPart.post.id) + '">下一篇连载：' + esc(nextPart.post.title) + ' →</a></div>'
        : '');

    var navEl = $('#post-nav');
    var commentsEl = $('#post-comments');
    var anchor = $('#post-related') || commentsEl || navEl;
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(card, anchor);
    }
  }

  function ensureReadingProgress() {
    if ($('.reading-progress')) return;
    var bar = document.createElement('div');
    bar.className = 'reading-progress';
    document.body.appendChild(bar);

    var progRaf = 0;
    var updateBar = function () {
      progRaf = 0;
      var h = document.documentElement.scrollHeight - window.innerHeight;
      var ratio = h > 0 ? Math.max(0, Math.min(1, window.scrollY / h)) : 0;
      bar.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
    };
    var scheduleBar = function () {
      if (!progRaf) progRaf = window.requestAnimationFrame(updateBar);
    };
    window.addEventListener('scroll', scheduleBar, { passive: true });
    window.addEventListener('resize', scheduleBar, { passive: true });
    updateBar();
  }

  /* ---------- 文章页主初始化 ---------- */
  function initPost() {
    var bodyEl = $('#post-body');
    if (!bodyEl) return;

    var shown = visiblePosts();
    var id = STATIC_ID || param('p') || param('id');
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
            '<h1 id="nf-post-title">找不到这篇文章</h1>' +
            '<p class="sub">文章不存在、尚未公开，或者链接里的地址不对。</p>' +
            '<div class="notfound-acts">' +
              '<a class="nf-btn nf-primary" href="index.html">返回首页</a>' +
              '<a class="nf-btn" href="archive.html">全部文章</a>' +
            '</div>' +
          '</section>';
        initBack();
      }
      try { window.dispatchEvent(new CustomEvent('ee:post-not-found')); } catch (e) {}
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
        return '<a class="tag" data-tag="' + esc(t) + '" href="archive.html?tag=' + encodeURIComponent(t) + '">' + esc(t) + '</a>';
      }).join('');
      tagsWrap.hidden = !tagHtml;
      if (!prerendered || !tagsEl.innerHTML.trim() || syncFresh()) tagsEl.innerHTML = tagHtml;
    }

    var scoreWrap = $('#post-meta-score-wrap');
    var scoreEl = $('#post-meta-score');
    if (scoreWrap && scoreEl) {
      var badge = scoreBadge(post);
      scoreWrap.hidden = !badge;
      if (!prerendered || !scoreEl.innerHTML.trim() || syncFresh()) scoreEl.innerHTML = badge;
    }

    var originalEl = $('#post-original');
    if (originalEl) originalEl.hidden = !isOriginal(post);

    var ledeEl = $('#post-lede');
    if (ledeEl) {
      if (post.lede) {
        ledeEl.hidden = false;
        if (!prerendered || !ledeEl.textContent.trim() || syncFresh()) ledeEl.textContent = post.lede;
      } else {
        ledeEl.hidden = true;
        ledeEl.textContent = '';
      }
    }

    initAiIntro(post, prerendered);
    initShare(post);

    if (!prerendered) {
      bodyEl.innerHTML = MD.render(post.content || '');
      if (wrap) {
        wrap.classList.remove('is-loading');
        var hdr = $('.post-header', wrap);
        var aiBox = $('#ai-intro');
        var shareBox = $('#post-share');
        [hdr, aiBox, bodyEl, shareBox].forEach(function (el) {
          if (el && !el.hidden) replayAnim(el, 'ee-content-ready');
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

    // 多篇连载系列导航卡片（如《关于AI For Math的一些思考（一）~（四）》）
    mountSeriesCard(post, shown);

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

    // 顶部阅读进度条（GPU scaleX + rAF 节流，零 Layout 回流）
    ensureReadingProgress();

    // 动态加载页顺带平滑浮现连载/延伸阅读/评论/相邻导航，消除任何突兀弹出
    if (!prerendered) {
      [$('#post-series'), $('#post-related'), $('#post-comments'), $('#post-nav')].forEach(function (el) {
        if (el && !el.hidden) replayAnim(el, 'ee-content-ready');
      });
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
    if (!el) return null;

    var stat = $('#archive-stat');
    var all = visiblePosts();
    var cloud = $('#tag-cloud');
    var searchEl = $('#archive-search');

    var state = {
      tag: param('tag') || '',
      q: (param('q') || '').trim(),
      sort: param('sort') || 'year',
      ym: param('ym') || ''
    };
    if (state.sort !== 'score' && state.sort !== 'words') state.sort = 'year';
    var bmMapCache = Object.create(null);

    function syncUrl() {
      var qs = [];
      if (state.tag) qs.push('tag=' + encodeURIComponent(state.tag));
      if (state.q) qs.push('q=' + encodeURIComponent(state.q));
      if (state.sort && state.sort !== 'year') qs.push('sort=' + encodeURIComponent(state.sort));
      if (state.ym) qs.push('ym=' + encodeURIComponent(state.ym));
      var url = location.pathname + (qs.length ? '?' + qs.join('&') : '');
      try { history.replaceState(null, '', url); } catch (e) { /* ignore */ }
    }

    function match(p) {
      if (state.tag === '__bm__') {
        if (!bmMapCache[p.id]) return false;
      } else if (state.tag && (p.tags || []).indexOf(state.tag) === -1) {
        return false;
      }
      if (state.ym && String(p.date || '').slice(0, 7) !== state.ym) return false;
      return matchesQuery(p, state.q.toLowerCase());
    }

    var lastArchBmCount = -1;
    function renderCloud() {
      if (!cloud) return;
      var bmMap = readBookmarkMapFromStorage();
      var bmCnt = 0;
      for (var bi = 0; bi < all.length; bi++) if (bmMap[all[bi].id]) bmCnt++;
      if (state.tag === '__bm__' && bmCnt === 0) state.tag = '';

      // 仅在首次或收藏数量变化时重建 DOM，平时原地切 .on 以保留完整 CSS 过渡动效
      if (!cloud.childElementCount || bmCnt !== lastArchBmCount) {
        lastArchBmCount = bmCnt;
        var t = allTags(all);
        var chips = '<button type="button" class="chip' + (state.tag ? '' : ' on') +
                    '" data-tag="" aria-pressed="' + (state.tag ? 'false' : 'true') + '">全部' +
                    '<span class="count">' + all.length + '</span></button>';
        chips += t.list.map(function (x) {
          var on = x === state.tag;
          return '<button type="button" class="chip' + (on ? ' on' : '') +
                 '" data-tag="' + esc(x) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
                 esc(x) + '<span class="count">' + t.count[x] + '</span></button>';
        }).join('');
        if (bmCnt > 0) {
          var bmOn = state.tag === '__bm__';
          chips += '<button type="button" class="chip ee-bm-filter' + (bmOn ? ' on' : '') +
                   '" data-tag="__bm__" aria-pressed="' + (bmOn ? 'true' : 'false') + '">' + ICON_BM + '我的收藏' +
                   '<span class="count">' + bmCnt + '</span></button>';
        }
        cloud.innerHTML = chips;
      } else {
        Array.prototype.forEach.call(cloud.querySelectorAll('[data-tag]'), function (btn) {
          var on = (btn.getAttribute('data-tag') || '') === state.tag;
          btn.classList.toggle('on', on);
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      }
    }

    if (cloud) {
      cloud.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('[data-tag]') : null;
        if (!btn) return;
        state.tag = btn.getAttribute('data-tag') || '';
        render();
      });
    }

    // 归档页排序控制条（按年份 | 高分优先 | 深度长文）
    var archSortBar = document.getElementById('ee-arch-sort');
    if (!archSortBar && cloud && cloud.parentNode) {
      archSortBar = document.createElement('div');
      archSortBar.id = 'ee-arch-sort';
      archSortBar.className = 'filter-strip archive-filter-strip';
      archSortBar.innerHTML =
        '<div class="sort-pills" role="group" aria-label="归档排序方式">' +
          '<button type="button" class="sort-pill" data-asort="year">按年份</button>' +
          '<button type="button" class="sort-pill" data-asort="score">高分优先</button>' +
          '<button type="button" class="sort-pill" data-asort="words">深度长文</button>' +
        '</div>' +
        '<div class="arch-ym-pill" id="ee-arch-ym" hidden></div>';
      cloud.parentNode.insertBefore(archSortBar, el);
      archSortBar.addEventListener('click', function (e) {
        var sb = e.target.closest ? e.target.closest('[data-asort]') : null;
        if (sb) {
          state.sort = sb.getAttribute('data-asort') || 'year';
          syncArchControls();
          render();
          return;
        }
        var clearYm = e.target.closest ? e.target.closest('[data-clear-ym]') : null;
        if (clearYm) {
          state.ym = '';
          syncArchControls();
          render();
        }
      });
    }

    var ymHideTimer = 0;
    function syncArchControls() {
      if (archSortBar) {
        Array.prototype.forEach.call(archSortBar.querySelectorAll('[data-asort]'), function (b) {
          var on = b.getAttribute('data-asort') === state.sort;
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        var ymPill = document.getElementById('ee-arch-ym');
        if (ymPill) {
          clearTimeout(ymHideTimer);
          if (state.ym) {
            var nextHtml = '<span>筛选月份：' + esc(state.ym) + '</span>' +
              '<button type="button" data-clear-ym aria-label="清除月份筛选">×</button>';
            if (ymPill.innerHTML !== nextHtml) ymPill.innerHTML = nextHtml;
            ymPill.hidden = false;
            ymPill.classList.remove('is-closing');
            void ymPill.offsetWidth;
            requestAnimationFrame(function () { ymPill.classList.add('is-open'); });
          } else if (!ymPill.hidden) {
            ymPill.classList.remove('is-open');
            ymPill.classList.add('is-closing');
            ymHideTimer = setTimeout(function () {
              ymPill.hidden = true;
              ymPill.classList.remove('is-closing');
              ymPill.innerHTML = '';
            }, 200);
          }
        }
      }
      Array.prototype.forEach.call(document.querySelectorAll('.m-cell[data-ym]'), function (c) {
        var on = c.getAttribute('data-ym') === state.ym;
        c.classList.toggle('is-selected', on);
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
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
      replayAnim(box, 'ee-panel-reveal');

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
               '" aria-label="' + d + '年代，共 ' + c + ' 篇" title="' + d + 's · ' + c + ' 篇">' +
               '<span class="dec-num">' + (c || '') + '</span>' +
               '<span class="dec-track"><i style="height:' + pct + '%"></i></span>' +
               '<span class="dec-lbl">' + String(d).slice(2) + 's</span></button>';
      }).join('');
      var decSpanLabel = (minDec <= maxDec) ? ('（' + minDec + 's–' + maxDec + 's）') : '';

      // 2) 近 12 个月发文热力格（可点击按月筛选）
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
        return '<button type="button" class="m-cell lv-' + lv + '" data-ym="' + it.ym +
               '" aria-pressed="false" aria-label="筛选 ' + it.ym + ' 的文章（' + it.c + ' 篇）" title="' + it.ym + ' · ' + it.c + ' 篇">' +
               '<span class="m-cnt">' + (it.c || '·') + '</span>' +
               '<span class="m-lbl">' + it.m + '</span></button>';
      }).join('');

      // 3) 高频标签 Top 6（客户端即时筛选，零刷新）
      var tg = allTags(all);
      var topTags = tg.list.slice().sort(function (a, b) {
        return (tg.count[b] || 0) - (tg.count[a] || 0);
      }).slice(0, 6);
      var maxTC = topTags.length ? (tg.count[topTags[0]] || 1) : 1;
      var bars = topTags.map(function (t) {
        var cnt = tg.count[t] || 0;
        var pct = Math.max(8, Math.round((cnt / maxTC) * 100));
        return '<button type="button" class="ins-bar-row" data-top-tag="' + esc(t) + '">' +
               '<span class="ins-bar-lbl">' + esc(t) + '</span>' +
               '<span class="ins-bar-track"><i style="width:' + pct + '%"></i></span>' +
               '<span class="ins-bar-num">' + cnt + '</span></button>';
      }).join('');

      ins.innerHTML =
        '<div class="ins-panel">' +
          '<div class="ins-title">近 12 个月活跃度<span>点击按月筛选</span></div>' +
          '<div class="m-grid">' + mCells + '</div>' +
          '<div class="ins-title ins-sub-title">全站年代分布' + decSpanLabel + '<span>点击直达</span></div>' +
          '<div class="dec-chart">' + decBars + '</div>' +
        '</div>' +
        '<div class="ins-panel">' +
          '<div class="ins-title">高频标签 Top 6<span>点击即时筛选</span></div>' +
          '<div class="ins-bars">' + bars + '</div>' +
        '</div>';
      replayAnim(ins, 'ee-panel-reveal');

      // 年代柱点击直达（使用 data-year，彻底修复原 parseInt("202642 篇") 的 100% 失效 Bug）
      Array.prototype.forEach.call(ins.querySelectorAll('.dec-col'), function (btn) {
        btn.addEventListener('click', function () {
          var dec = parseInt(btn.getAttribute('data-dec'), 10);
          if (state.sort !== 'year') {
            state.sort = 'year';
            syncArchControls();
            render();
          }
          var heads = document.querySelectorAll('.year-head[data-year]');
          for (var i = 0; i < heads.length; i++) {
            var y = parseInt(heads[i].getAttribute('data-year'), 10);
            if (y >= dec && y < dec + 10) {
              heads[i].scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
              break;
            }
          }
        });
      });

      // 热力月格点击按月筛选
      Array.prototype.forEach.call(ins.querySelectorAll('.m-cell[data-ym]'), function (btn) {
        btn.addEventListener('click', function () {
          var ym = btn.getAttribute('data-ym') || '';
          state.ym = state.ym === ym ? '' : ym;
          syncArchControls();
          render();
          el.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
        });
      });

      // Top 6 标签点击即时筛选
      Array.prototype.forEach.call(ins.querySelectorAll('[data-top-tag]'), function (btn) {
        btn.addEventListener('click', function () {
          var tag = btn.getAttribute('data-top-tag') || '';
          state.tag = state.tag === tag ? '' : tag;
          render();
          el.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
        });
      });
    }

    function statText(n) {
      var parts = [];
      if (state.q) parts.push('搜索「' + state.q + '」');
      if (state.tag === '__bm__') parts.push('我的收藏');
      else if (state.tag) parts.push('标签：' + state.tag);
      if (state.ym) parts.push('月份：' + state.ym);
      if (!parts.length) return '';
      return parts.join(' · ') + ' · 共 ' + n + ' 篇';
    }

    function render() {
      syncUrl();
      renderCloud();
      syncArchControls();
      if (state.tag === '__bm__') bmMapCache = readBookmarkMapFromStorage();

      var shown = all.filter(match);
      var readMap = Object.create(null);
      readHistoryList().forEach(function (h) { if (h && h.id) readMap[h.id] = h; });

      if (!shown.length) {
        var pending = state.q && !FULL_TEXT_DONE ? '（全文索引加载中，完成后会自动重搜）' : '';
        el.innerHTML = '<div class="empty">' +
          (state.q ? '没有找到相关的文章。' + pending
                   : state.ym ? state.ym + ' 暂无符合条件的文章。'
                   : state.tag === '__bm__' ? '还没有收藏文章。'
                   : state.tag ? '没有标签是「' + esc(state.tag) + '」的文章。'
                               : '还没有文章。') +
          '</div>';
        replayAnim(el, 'ee-list-fade');
        if (stat) stat.textContent = statText(0) || '共 0 篇';
        return;
      }

      function renderArchRow(p) {
        var sc = scoreOf(p);
        var hist = readMap[p.id];
        var readBadge = '';
        if (hist) {
          if (hist.done) readBadge = '<span class="arch-read-badge is-done">已读</span>';
          else if (hist.pct >= 0.1) readBadge = '<span class="arch-read-badge">' + Math.round(hist.pct * 100) + '%</span>';
        }
        return '<a class="arch-item" href="' + postUrl(p.id) + '">' +
                 '<time datetime="' + esc(p.date || '') + '">' + esc(fmtDate(p.date)) + '</time>' +
                 '<span class="t">' + esc(p.title || '') + readBadge + '</span>' +
                 (sc === null ? '' :
                   '<span class="s" title="' + SCORE_HINT + '">' +
                   SCORE_LABEL + ' ' + sc + '</span>') +
                 '<span class="a">' + esc(authorOf(p)) + '</span>' +
               '</a>';
      }

      if (state.sort === 'score' || state.sort === 'words') {
        var sorted = sortPostsList(shown, state.sort);
        var headLabel = state.sort === 'score' ? '按评分从高到低' : '按正文字数从长到短';
        el.innerHTML =
          '<section class="year-group">' +
            '<h2 class="year-head"><span class="year-dot"></span>' + headLabel +
            '<span class="year-count">' + sorted.length + ' 篇</span></h2>' +
            sorted.map(renderArchRow).join('') +
          '</section>';
      } else {
        var groups = Object.create(null);
        var order = [];
        shown.forEach(function (p) {
          var y = String(p.date || '').slice(0, 4) || '未知';
          if (!groups[y]) { groups[y] = []; order.push(y); }
          groups[y].push(p);
        });
        order.sort(function (a, b) { return b.localeCompare(a); });

        el.innerHTML = order.map(function (y) {
          var items = groups[y].map(renderArchRow).join('');
          return '<section class="year-group">' +
                   '<h2 class="year-head" data-year="' + esc(y) + '"><span class="year-dot"></span>' + esc(y) +
                   '<span class="year-count">' + groups[y].length + ' 篇</span></h2>' + items +
                 '</section>';
        }).join('');
      }

      replayAnim(el, 'ee-list-fade');

      if (stat) {
        if (state.q || state.tag || state.ym) {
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

      var composing = false;
      var lastQ = null;
      var archSearchTimer = 0;
      function runSearch() {
        var q = searchEl.value.trim();
        if (q === lastQ) return;
        lastQ = q;
        state.q = q;
        render();
        if (needsFullText(state.q) && !FULL_TEXT_DONE) {
          startFullText().then(function (ok) { if (ok) render(); });
        }
      }
      function scheduleArchSearch() {
        clearTimeout(archSearchTimer);
        archSearchTimer = setTimeout(runSearch, 90);
      }
      searchEl.addEventListener('compositionstart', function () { composing = true; });
      searchEl.addEventListener('compositionend', function () {
        composing = false;
        runSearch();
      });
      searchEl.addEventListener('input', function (e) {
        if (composing || e.isComposing) return;
        scheduleArchSearch();
      });
    }

    renderStatsDashboard();
    render();

    if (needsFullText(state.q) && !FULL_TEXT_DONE) {
      return startFullText().then(function (ok) { if (ok) render(); });
    }
    return null;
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
    initFeedModal();
    initServiceWorker();
    setLoading();

    // 若为预渲染的 p/<id>.html，先立刻激活公式、AI 摘要开关、进度条、灯箱和代码块复制，不等 index.json
    if (STATIC_ID && isPrerendered(STATIC_ID)) {
      var preBody = $('#post-body');
      if (preBody) {
        renderMathSafe(preBody);
        renderMathSafe($('#ai-intro-inner'));
        initLightbox(preBody);
        initCodeCopy(preBody);
        ensureReadingProgress();
      }
      var preAiBox = $('#ai-intro');
      var preAiBtn = $('#ai-toggle');
      if (preAiBox && preAiBtn && !preAiBtn.dataset.aiBound) {
        preAiBtn.dataset.aiBound = '1';
        preAiBtn.addEventListener('click', function () {
          var open = preAiBtn.getAttribute('aria-expanded') === 'true';
          preAiBtn.setAttribute('aria-expanded', open ? 'false' : 'true');
          preAiBox.classList.toggle('open', !open);
        });
      }
    }

    // 动态 post.html?p=<id> 提前并发拉取正文，避免等 index.json 完再串行请求
    startEarlyPostFetch();

    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('.post-card, .arch-item, .continue-item')) rememberListPos();
    });

    window.addEventListener('pageshow', function (e) {
      if (e.persisted) {
        restoreListPos();
        if (homeRefreshBookmarks) homeRefreshBookmarks();
      }
    });
    window.addEventListener('storage', function (e) {
      if (e && (e.key === 'ee-bookmarks' || e.key === HISTORY_KEY) && homeRefreshBookmarks) {
        homeRefreshBookmarks();
      }
    });

    if (window.SITE) {
      window.SITE.load().then(window.SITE.apply).catch(function (err) {
        console.warn('[app] 站点信息未读到，沿用静态兜底内容', err);
      }).then(window.SITE.reveal, window.SITE.reveal);
    }

    loadPosts().then(function (list) {
      POSTS = list;
      if (SEARCH_ITEMS) hydrateSearchIntoPosts(SEARCH_ITEMS);
      var p1 = initIndex();
      var p2 = initArchive();
      return Promise.all([
        preloadPostContent(),
        p1 || Promise.resolve(),
        p2 || Promise.resolve()
      ]);
    }).then(function () {
      initPost();
      observeReveal();
      restoreListPos();
    }).catch(showLoadError);
  });
})();
