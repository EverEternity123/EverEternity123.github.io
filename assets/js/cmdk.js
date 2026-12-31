/* ==========================================================================
   cmdk.js — 全局命令面板（Cmd/Ctrl+K）+ 键盘快捷键 + 快捷键速查弹层（?）
   --------------------------------------------------------------------------
   零依赖 · 独立运行于所有公开页面（index / archive / post / p/* / about / 404），
   不在写作台（main.admin）启用。
   全文搜索仅使用公开 data/search.json（优先复用 app.js 的 window.EE_SEARCH）。
   ========================================================================== */
(function (global) {
  'use strict';

  var SEARCH_PATH = 'data/search.json';
  var HISTORY_KEY = 'ee-read-history';
  var localSearchCache = null;
  var localSearchPromise = null;
  var searchLoadFailed = false;

  var paletteEl = null;
  var inputEl = null;
  var listEl = null;
  var kbdEl = null;

  var isOpen = false;
  var isKbdOpen = false;
  var activeIdx = 0;
  var flatItems = [];
  var prevFocus = null;
  var kbdPrevFocus = null;
  var composing = false;
  var lastListSig = '';

  /* ---------- 基础工具 ---------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function rootPrefix() {
    if (document.querySelector('base')) return '';
    if (/^https?:$/.test(location.protocol)) return '/';
    return location.pathname.indexOf('/p/') >= 0 ? '../' : '';
  }

  function pageHref(rel) {
    return rootPrefix() + rel;
  }

  /* 统一平滑跳转：若命令面板正打开则先平滑收起再过渡切页，避免闪切或截到暗色遮罩 */
  function navigateTo(url) {
    var wasOpen = isOpen;
    if (wasOpen) closePalette();
    var delay = wasOpen ? 120 : 0;
    if (typeof global.EE_NAVIGATE === 'function') {
      global.EE_NAVIGATE(url, { delay: delay });
    } else if (delay > 0) {
      setTimeout(function () { location.href = url; }, delay);
    } else {
      location.href = url;
    }
  }

  function isTypingTarget(el) {
    if (!el) return false;
    var tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return !!el.isContentEditable;
  }

  function getFocusable(container) {
    if (!container) return [];
    var sel = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.prototype.slice.call(container.querySelectorAll(sel)).filter(function (el) {
      return el.offsetParent !== null;
    });
  }

  function trapFocus(e, container) {
    if (e.key !== 'Tab') return;
    var items = getFocusable(container);
    if (!items.length) return;
    var first = items[0];
    var last = items[items.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !container.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last || !container.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  /* ---------- 公开全文索引加载（与 app.js 共享缓存） ---------- */

  function loadSearchData() {
    searchLoadFailed = false;
    if (global.EE_SEARCH && typeof global.EE_SEARCH.load === 'function') {
      return global.EE_SEARCH.load().then(function (data) {
        if (!data) searchLoadFailed = true;
        return data;
      });
    }
    if (localSearchCache) return Promise.resolve(localSearchCache);
    if (localSearchPromise) return localSearchPromise;
    localSearchPromise = fetch(rootPrefix() + SEARCH_PATH)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (list) {
        if (!Array.isArray(list)) {
          localSearchPromise = null;
          searchLoadFailed = true;
          return null;
        }
        localSearchCache = list;
        return list;
      })
      .catch(function () {
        localSearchPromise = null;
        searchLoadFailed = true;
        return null;
      });
    return localSearchPromise;
  }

  function cachedSearchData() {
    if (global.EE_SEARCH && typeof global.EE_SEARCH.get === 'function') {
      var fromApp = global.EE_SEARCH.get();
      if (Array.isArray(fromApp)) return fromApp;
    }
    return localSearchCache;
  }

  /* 0ms 一阶段索引兜底：全文索引尚未下完时直接复用已加载的 index.json（window.EE_POSTS） */
  function quickIndexItems() {
    if (typeof global.EE_POSTS !== 'function') return null;
    var posts = global.EE_POSTS();
    if (!Array.isArray(posts) || !posts.length) return null;
    return posts.map(function (p) {
      return {
        id: p.id,
        t: p.title || '',
        a: p.author || '',
        d: p.date || '',
        tags: Array.isArray(p.tags) ? p.tags : [],
        s: typeof p.score === 'number' ? p.score : null,
        e: p.lede || p.excerpt || '',
        x: p._searchText || ''
      };
    });
  }

  var CMD_ICONS = {
    home: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/></svg>',
    archive: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/></svg>',
    about: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg>',
    random: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5"/><path d="M4 20L21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/></svg>',
    sun: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    auto: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3v18"/><path d="M12 7.5l4.5 4.5-4.5 4.5"/></svg>',
    imm: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/></svg>',
    rain: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 13a4 4 0 0 0 0-8h-.3A5.5 5.5 0 0 0 5 6.8 4.2 4.2 0 0 0 6 15h10"/><path d="M8 18.5l-1 2.5M12 18.5l-1 2.5M16 18.5l-1 2.5"/></svg>',
    font: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19L9.5 5 15 19"/><path d="M6.2 14.2h6.6"/><path d="M17.5 11v8"/><path d="M14.5 15h6"/></svg>',
    serif: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6h14M12 6v13M8 19h8"/></svg>',
    measure: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/><path d="M17 15l3 3-3 3"/></svg>',
    pet: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="9" r="1.5"/><circle cx="16" cy="9" r="1.5"/><circle cx="12" cy="7" r="1.5"/><path d="M7.5 16.5c0-2.2 2-3.5 4.5-3.5s4.5 1.3 4.5 3.5c0 1.4-1.2 2.5-4.5 2.5s-4.5-1.1-4.5-2.5z"/></svg>',
    sync: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 11a8.5 8.5 0 1 0-2.2 5.8"/><path d="M20.5 5.5V11H15"/></svg>',
    kbd: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M9 13h6"/></svg>',
    doc: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/></svg>',
    book: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5z"/><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>'
  };

  function buildRecentItems() {
    var hist = [];
    try {
      var raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      if (Array.isArray(raw)) hist = raw;
    } catch (e) { hist = []; }
    if (!hist.length) return [];
    var postsById = Object.create(null);
    if (typeof global.EE_POSTS === 'function') {
      (global.EE_POSTS() || []).forEach(function (p) { if (p && p.id) postsById[p.id] = p; });
    }
    var out = [];
    for (var i = 0; i < hist.length && out.length < 4; i++) {
      var h = hist[i];
      if (!h || !h.id) continue;
      var live = postsById[h.id];
      var ttl = (live && live.title) || h.title || '';
      if (!ttl) continue;
      var pct = Math.max(0, Math.min(100, Math.round((Number(h.pct) || 0) * 100)));
      var meta = h.done || pct >= 92 ? '已读' : (pct > 5 ? '读到 ' + pct + '%' : '最近打开');
      (function (pid) {
        out.push({
          id: 'recent-' + pid,
          group: '最近阅读',
          iconHtml: h.done || pct >= 92 ? CMD_ICONS.check : CMD_ICONS.book,
          title: ttl,
          sub: (live && live.date) ? live.date + (live.author ? ' · ' + live.author : '') : '继续上次阅读进度',
          meta: meta,
          run: function () { navigateTo(pageHref('p/' + encodeURIComponent(pid) + '.html')); }
        });
      })(h.id);
    }
    return out;
  }

  /* ---------- 高亮片段生成（严格先转义、再包裹 <mark>） ---------- */

  function highlightEscaped(rawText, terms) {
    var raw = String(rawText || '');
    if (!raw) return '';
    var cleanTerms = (terms || []).filter(Boolean).slice(0, 12).sort(function (a, b) {
      return b.length - a.length;
    });
    if (!cleanTerms.length) return esc(raw);
    var re = new RegExp(cleanTerms.map(escRegExp).join('|'), 'gi');
    var out = '';
    var last = 0;
    var m;
    while ((m = re.exec(raw)) !== null) {
      if (m.index > last) out += esc(raw.slice(last, m.index));
      out += '<mark class="ee-cmdk-mark">' + esc(m[0]) + '</mark>';
      last = m.index + m[0].length;
      if (m[0].length === 0) re.lastIndex++;
    }
    if (last < raw.length) out += esc(raw.slice(last));
    return out;
  }

  function makeSnippet(item, terms) {
    var excerpt = String(item.e || '').trim();
    var body = String(item.x || '').trim();
    var pool = body || excerpt;
    if (!pool) return '';
    var lower = pool.toLowerCase();
    var hitPos = -1;
    for (var i = 0; i < terms.length; i++) {
      var pos = lower.indexOf(terms[i]);
      if (pos >= 0 && (hitPos === -1 || pos < hitPos)) hitPos = pos;
    }
    var raw = '';
    if (hitPos >= 0) {
      var start = Math.max(0, hitPos - 26);
      var end = Math.min(pool.length, hitPos + 68);
      raw = (start > 0 ? '…' : '') + pool.slice(start, end).trim() + (end < pool.length ? '…' : '');
    } else {
      var base = excerpt || pool;
      raw = base.length > 88 ? base.slice(0, 88).trim() + '…' : base;
    }
    return highlightEscaped(raw, terms);
  }

  /* ---------- 导航与快捷指令定义 ---------- */

  function currentThemeMode() {
    return (global.EE_THEME && global.EE_THEME.current()) ||
           (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  }

  function currentPaletteId() {
    return (global.EE_THEME && global.EE_THEME.currentPalette()) ||
           (document.documentElement.getAttribute('data-palette') || 'warm');
  }

  function currentFontSize() {
    return (global.EE_THEME && global.EE_THEME.currentFont()) ||
           (document.documentElement.getAttribute('data-font') || 'md');
  }

  function buildNavItems() {
    return [
      {
        id: 'nav-home',
        group: '快速导航',
        iconHtml: CMD_ICONS.home,
        title: '首页',
        sub: '最新文章与标签筛选',
        keywords: 'home index shouye 首页 主页',
        meta: '页面',
        run: function () { navigateTo(pageHref('index.html')); }
      },
      {
        id: 'nav-archive',
        group: '快速导航',
        iconHtml: CMD_ICONS.archive,
        title: '全部文章',
        sub: '按年份归档、活跃热力与标签云',
        keywords: 'archive all wenzhang guidang 全部文章 归档',
        meta: '页面',
        run: function () { navigateTo(pageHref('archive.html')); }
      },
      {
        id: 'nav-about',
        group: '快速导航',
        iconHtml: CMD_ICONS.about,
        title: '关于我',
        sub: '博客简介、此刻状态与联系方式',
        keywords: 'about guanyu 关于 联系',
        meta: '页面',
        run: function () { navigateTo(pageHref('about.html')); }
      },
      {
        id: 'nav-random',
        group: '快速导航',
        iconHtml: CMD_ICONS.random,
        title: '随便逛逛',
        sub: '随机打开一篇公开文章',
        keywords: 'random suibian 随便逛逛 随机 漫游',
        meta: '随机',
        run: function () {
          closePalette();
          if (global.EE_AMBIENCE && global.EE_AMBIENCE.goRandomPost) {
            global.EE_AMBIENCE.goRandomPost();
          }
        }
      }
    ];
  }

  function buildActionItems() {
    var dark = currentThemeMode() === 'dark';
    var tMode = (global.EE_THEME && global.EE_THEME.currentMode) ? global.EE_THEME.currentMode() : 'system';
    var pal = currentPaletteId();
    var imm = !!(global.EE_AMBIENCE && global.EE_AMBIENCE.isImmersive());
    var rain = !!(global.EE_AMBIENCE && global.EE_AMBIENCE.rainPref());
    var font = currentFontSize();
    var fontLabels = { sm: '小', md: '中', lg: '大' };
    var nextFont = font === 'sm' ? 'md' : (font === 'md' ? 'lg' : 'sm');
    var measure = (global.EE_THEME && global.EE_THEME.currentMeasure) ? global.EE_THEME.currentMeasure() : 'std';

    var list = [
      {
        id: 'act-theme',
        group: '快捷操作',
        iconHtml: dark ? CMD_ICONS.sun : CMD_ICONS.moon,
        title: dark ? '切换到浅色模式' : '切换到深色模式',
        sub: '明暗外观实时切换',
        keywords: 'theme dark light mingan 主题 深色 浅色 夜间 明暗',
        meta: tMode === 'system' ? '自动 · ' + (dark ? '深色' : '浅色') : (dark ? '当前深色' : '当前浅色'),
        run: function () {
          if (global.EE_THEME) global.EE_THEME.toggle();
          renderPalette();
        }
      },
      {
        id: 'act-theme-auto',
        group: '快捷操作',
        iconHtml: CMD_ICONS.auto,
        title: '外观模式：跟随系统自动切换',
        sub: '根据设备昼夜外观自动同步浅色与深色',
        keywords: 'system auto gensui 跟随系统 自动 昼夜 主题',
        meta: tMode === 'system' ? '✓ 当前' : '切换',
        run: function () {
          if (global.EE_THEME && global.EE_THEME.setMode) global.EE_THEME.setMode('system', true, false);
          renderPalette();
        }
      },
      {
        id: 'act-pal-warm',
        group: '快捷操作',
        iconHtml: '<span class="palette-swatch sw-warm"></span>',
        title: '主题色：暖纸书房',
        sub: '温润米白与琥珀墨色',
        keywords: 'palette warm nuanzhi 暖纸书房 配色 主题色',
        meta: pal === 'warm' ? '✓ 当前' : '切换',
        run: function () {
          if (global.EE_THEME) global.EE_THEME.applyPalette('warm', true);
          renderPalette();
        }
      },
      {
        id: 'act-pal-aurora',
        group: '快捷操作',
        iconHtml: '<span class="palette-swatch sw-aurora"></span>',
        title: '主题色：极光星野',
        sub: '清透靛蓝与天光微光',
        keywords: 'palette aurora jiguang 极光星野 配色 主题色',
        meta: pal === 'aurora' ? '✓ 当前' : '切换',
        run: function () {
          if (global.EE_THEME) global.EE_THEME.applyPalette('aurora', true);
          renderPalette();
        }
      },
      {
        id: 'act-pal-mist',
        group: '快捷操作',
        iconHtml: '<span class="palette-swatch sw-mist"></span>',
        title: '主题色：翡翠青岚',
        sub: '松石雾青与书卷清气',
        keywords: 'palette mist qinglan 翡翠青岚 配色 主题色',
        meta: pal === 'mist' ? '✓ 当前' : '切换',
        run: function () {
          if (global.EE_THEME) global.EE_THEME.applyPalette('mist', true);
          renderPalette();
        }
      },
      {
        id: 'act-pal-dusk',
        group: '快捷操作',
        iconHtml: '<span class="palette-swatch sw-dusk"></span>',
        title: '主题色：暮霞黑金',
        sub: '晚霞绯红与暗金余韵',
        keywords: 'palette dusk muxia 暮霞黑金 配色 主题色',
        meta: pal === 'dusk' ? '✓ 当前' : '切换',
        run: function () {
          if (global.EE_THEME) global.EE_THEME.applyPalette('dusk', true);
          renderPalette();
        }
      },
      {
        id: 'act-imm',
        group: '快捷操作',
        iconHtml: CMD_ICONS.imm,
        title: imm ? '退出沉浸阅读' : '开启沉浸阅读',
        sub: '隐藏页头导航，专注阅读正文',
        keywords: 'immersive zen chenjin 沉浸 专注 阅读',
        meta: imm ? '已开启' : '未开启',
        run: function () {
          closePalette();
          if (global.EE_AMBIENCE) global.EE_AMBIENCE.toggleImmersive();
        }
      },
      {
        id: 'act-rain',
        group: '快捷操作',
        iconHtml: CMD_ICONS.rain,
        title: rain ? '关闭轻雨声伴读' : '开启轻雨声伴读',
        sub: '零依赖柔和白噪音雨声',
        keywords: 'rain audio yusheng 雨声 轻雨声 白噪音 伴读',
        meta: rain ? '播放中' : '已关闭',
        run: function () {
          if (global.EE_AMBIENCE) global.EE_AMBIENCE.toggleRain();
          renderPalette();
        }
      },
      {
        id: 'act-font',
        group: '快捷操作',
        iconHtml: CMD_ICONS.font,
        title: '切换阅读字号（' + fontLabels[font] + ' → ' + fontLabels[nextFont] + '）',
        sub: '在小 / 中 / 大三档之间循环切换',
        keywords: 'font size zihao 字号 字体 大小',
        meta: '当前：' + fontLabels[font],
        run: function () {
          if (global.EE_THEME) global.EE_THEME.applyFont(nextFont);
          renderPalette();
        }
      },
      {
        id: 'act-font-family',
        group: '快捷操作',
        iconHtml: CMD_ICONS.serif,
        title: (global.EE_THEME && global.EE_THEME.currentFontFamily && global.EE_THEME.currentFontFamily() === 'sans')
          ? '正文字体：切换为衬线体' : '正文字体：切换为无衬线体',
        sub: '在经典书卷衬线与现代清朗无衬线间切换',
        keywords: 'font family serif sans chenxian 衬线 无衬线 字体风格',
        meta: (global.EE_THEME && global.EE_THEME.currentFontFamily && global.EE_THEME.currentFontFamily() === 'sans') ? '当前无衬线' : '当前衬线',
        run: function () {
          if (global.EE_THEME && global.EE_THEME.applyFontFamily) {
            var nextFF = global.EE_THEME.currentFontFamily() === 'sans' ? 'serif' : 'sans';
            global.EE_THEME.applyFontFamily(nextFF);
          }
          renderPalette();
        }
      },
      {
        id: 'act-measure',
        group: '快捷操作',
        iconHtml: CMD_ICONS.measure,
        title: measure === 'wide' ? '阅读版心：切回标准书页（720px）' : '阅读版心：切换为宽版（880px）',
        sub: '宽版适合阅读含长公式、代码与宽表格的文章',
        keywords: 'measure width banxin kuanban 版心 宽度 宽版 标准',
        meta: measure === 'wide' ? '当前宽版' : '当前标准',
        run: function () {
          if (global.EE_THEME && global.EE_THEME.applyMeasure) {
            global.EE_THEME.applyMeasure(measure === 'wide' ? 'std' : 'wide');
          }
          renderPalette();
        }
      }
    ];

    if (global.EE_MASCOT) {
      var mHidden = global.EE_MASCOT.isHidden();
      list.push({
        id: 'act-mascot',
        group: '快捷操作',
        iconHtml: CMD_ICONS.pet,
        title: mHidden ? '显示猫娘陪伴挂件' : '隐藏猫娘陪伴挂件',
        sub: '切换左下角常驻猫娘显隐状态',
        keywords: 'mascot pet cat maoniang 猫娘 挂件 隐藏 显示',
        meta: mHidden ? '已隐藏' : '显示中',
        run: function () {
          global.EE_MASCOT.toggleHidden();
          renderPalette();
        }
      });
    }

    if (global.EE_SYNC_FRESH) {
      list.push({
        id: 'act-sync',
        group: '快捷操作',
        iconHtml: CMD_ICONS.sync,
        title: '同步最新内容',
        sub: '清除离线缓存并向源站拉取最新版本',
        keywords: 'sync refresh reload 同步 最新 刷新 缓存',
        meta: '强刷',
        run: function () {
          closePalette();
          global.EE_SYNC_FRESH();
        }
      });
    }

    list.push({
      id: 'act-kbd',
      group: '快捷操作',
      iconHtml: CMD_ICONS.kbd,
      title: '查看键盘快捷键',
      sub: '按 ? 也可随时打开速查表',
      keywords: 'shortcut keymap help kuaijiejian 快捷键 帮助',
      meta: '?',
      run: function () {
        closePalette();
        openShortcuts();
      }
    });

    return list;
  }

  /* ---------- 文章全文检索打分 ---------- */

  function searchArticles(query, items) {
    if (!Array.isArray(items) || !items.length) return [];
    var q = query.trim().toLowerCase();
    if (!q) return [];
    var terms = q.split(/\s+/).filter(Boolean);
    if (!terms.length) return [];

    var scored = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || !it.id) continue;
      if (it._lcT === undefined) {
        it._lcT = String(it.t || '').toLowerCase();
        it._lcA = String(it.a || 'Ever Eternity').toLowerCase();
        it._lcTags = Array.isArray(it.tags) ? it.tags.join(' ').toLowerCase() : '';
        it._lcE = String(it.e || '').toLowerCase();
        it._lcX = String(it.x || '').toLowerCase();
      }
      var t = it._lcT;
      var a = it._lcA;
      var tags = it._lcTags;
      var e = it._lcE;
      var x = it._lcX;

      var score = 0;
      var matchedAll = true;
      for (var k = 0; k < terms.length; k++) {
        var term = terms[k];
        var pts = 0;
        if (t === term) pts = 120;
        else if (t.indexOf(term) === 0) pts = 90;
        else if (t.indexOf(term) >= 0) pts = 60;
        else if (tags.indexOf(term) >= 0) pts = 38;
        else if (a.indexOf(term) >= 0) pts = 32;
        else if (e.indexOf(term) >= 0) pts = 24;
        else if (x.indexOf(term) >= 0) pts = 12;
        if (!pts) { matchedAll = false; break; }
        score += pts;
      }
      if (matchedAll) {
        scored.push({ item: it, score: score });
      }
    }

    scored.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.item.d || '').localeCompare(String(a.item.d || ''));
    });

    return scored.slice(0, 12).map(function (entry) {
      var it = entry.item;
      var metaParts = [];
      if (it.d) metaParts.push(it.d);
      if (Array.isArray(it.tags) && it.tags.length) metaParts.push(it.tags[0]);
      if (typeof it.s === 'number') metaParts.push('评分 ' + it.s);
      return {
        id: 'post-' + it.id,
        group: '文章搜索结果',
        iconHtml: CMD_ICONS.doc,
        titleHtml: highlightEscaped(it.t || '', terms),
        subHtml: makeSnippet(it, terms),
        meta: metaParts.join(' · '),
        run: function () {
          navigateTo(pageHref('p/' + encodeURIComponent(it.id) + '.html'));
        }
      };
    });
  }

  function filterCommands(commands, qLower) {
    if (!qLower) return commands;
    var terms = qLower.split(/\s+/).filter(Boolean);
    return commands.filter(function (cmd) {
      var hay = (cmd.title + ' ' + cmd.sub + ' ' + (cmd.keywords || '')).toLowerCase();
      for (var i = 0; i < terms.length; i++) {
        if (hay.indexOf(terms[i]) === -1) return false;
      }
      return true;
    });
  }

  /* ---------- 命令面板 DOM 与渲染 ---------- */

  function ensurePaletteDOM() {
    if (paletteEl) return;

    var bd = document.createElement('div');
    bd.id = 'ee-cmdk';
    bd.className = 'ee-cmdk-backdrop';
    bd.setAttribute('aria-hidden', 'true');
    bd.innerHTML =
      '<div class="ee-cmdk-dialog" role="dialog" aria-modal="true" aria-label="全局搜索与快捷指令">' +
        '<div class="ee-cmdk-head">' +
          '<svg class="ee-cmdk-search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">' +
            '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>' +
          '</svg>' +
          '<input class="ee-cmdk-input" type="search" autocomplete="off" spellcheck="false" ' +
                 'role="combobox" aria-expanded="true" aria-controls="ee-cmdk-list" aria-autocomplete="list" ' +
                 'placeholder="搜索文章标题、标签或正文，或输入快捷指令…">' +
          '<button type="button" class="ee-cmdk-kbd ee-cmdk-close-btn" aria-label="关闭搜索面板">Esc</button>' +
        '</div>' +
        '<div class="ee-cmdk-body" id="ee-cmdk-list" role="listbox"></div>' +
        '<div class="ee-cmdk-foot">' +
          '<span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>' +
          '<span><kbd>↵</kbd> 执行</span>' +
          '<span><kbd>Esc</kbd> 关闭</span>' +
          '<span><kbd>?</kbd> 快捷键</span>' +
        '</div>' +
      '</div>';

    document.body.appendChild(bd);
    paletteEl = bd;
    inputEl = bd.querySelector('.ee-cmdk-input');
    listEl = bd.querySelector('.ee-cmdk-body');

    bd.addEventListener('click', function (e) {
      if (e.target === bd || (e.target.closest && e.target.closest('.ee-cmdk-close-btn'))) {
        closePalette();
      }
    });

    var searchLoadTimer = 0;
    function maybeTriggerFullText() {
      var q = inputEl ? inputEl.value.trim() : '';
      if (q.replace(/\s+/g, '').length < 2 || cachedSearchData()) return;
      clearTimeout(searchLoadTimer);
      searchLoadTimer = setTimeout(function () {
        if (!isOpen || cachedSearchData()) return;
        loadSearchData().then(function () {
          if (isOpen) renderPalette(true);
        });
      }, 150);
    }

    inputEl.addEventListener('compositionstart', function () { composing = true; });
    inputEl.addEventListener('compositionend', function () {
      composing = false;
      activeIdx = 0;
      renderPalette();
      maybeTriggerFullText();
    });
    inputEl.addEventListener('input', function (e) {
      if (composing || e.isComposing) return;
      activeIdx = 0;
      renderPalette();
      maybeTriggerFullText();
    });

    bd.addEventListener('keydown', function (e) {
      if (!isOpen) return;
      if (e.key === 'Tab') {
        trapFocus(e, bd.querySelector('.ee-cmdk-dialog'));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closePalette();
        return;
      }
      if (composing || e.isComposing) return;

      if (e.key === 'ArrowDown' || (e.ctrlKey && e.key.toLowerCase() === 'n')) {
        e.preventDefault();
        if (flatItems.length) {
          activeIdx = (activeIdx + 1) % flatItems.length;
          syncActiveItem();
        }
        return;
      }
      if (e.key === 'ArrowUp' || (e.ctrlKey && e.key.toLowerCase() === 'p')) {
        e.preventDefault();
        if (flatItems.length) {
          activeIdx = (activeIdx - 1 + flatItems.length) % flatItems.length;
          syncActiveItem();
        }
        return;
      }
      if (e.key === 'Enter') {
        if (flatItems[activeIdx]) {
          e.preventDefault();
          flatItems[activeIdx].run();
        }
      }
    });

    listEl.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.ee-cmdk-item') : null;
      if (!btn) return;
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      if (flatItems[idx]) flatItems[idx].run();
    });

    listEl.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch') return;
      var btn = e.target.closest ? e.target.closest('.ee-cmdk-item') : null;
      if (!btn) return;
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      if (!isNaN(idx) && idx !== activeIdx) {
        activeIdx = idx;
        syncActiveItem(true);
      }
    });
  }

  function syncActiveItem(noScroll) {
    if (!listEl) return;
    var nodes = listEl.querySelectorAll('.ee-cmdk-item');
    var activeId = '';
    for (var i = 0; i < nodes.length; i++) {
      var on = i === activeIdx;
      nodes[i].classList.toggle('is-active', on);
      nodes[i].setAttribute('aria-selected', on ? 'true' : 'false');
      if (on) {
        activeId = nodes[i].id;
        if (!noScroll && nodes[i].scrollIntoView) {
          nodes[i].scrollIntoView({ block: 'nearest' });
        }
      }
    }
    if (inputEl) {
      if (activeId) inputEl.setAttribute('aria-activedescendant', activeId);
      else inputEl.removeAttribute('aria-activedescendant');
    }
  }

  function renderPalette(animateSwap) {
    if (!listEl || !inputEl) return;
    var q = inputEl.value.trim();
    var qLower = q.toLowerCase();
    var searchData = cachedSearchData();
    var poolData = searchData || quickIndexItems();

    var groups = [];
    if (q) {
      if (poolData) {
        var hits = searchArticles(q, poolData);
        if (hits.length) groups.push({ title: '文章（' + hits.length + (searchData ? '' : ' · 正在补全正文索引') + '）', items: hits });
      }
      var matchedNav = filterCommands(buildNavItems(), qLower);
      var matchedAct = filterCommands(buildActionItems(), qLower);
      if (matchedNav.length) groups.push({ title: '快速导航', items: matchedNav });
      if (matchedAct.length) groups.push({ title: '快捷操作', items: matchedAct });
    } else {
      var recent = buildRecentItems();
      if (recent.length) groups.push({ title: '最近阅读', items: recent });
      groups.push({ title: '快速导航', items: buildNavItems() });
      groups.push({ title: '快捷操作', items: buildActionItems() });
    }

    flatItems = [];
    var html = '';

    if (q && !searchData) {
      html += searchLoadFailed
        ? '<div class="ee-cmdk-loading">正文全文索引暂时不可用，当前展示标题、标签与摘要结果</div>'
        : '<div class="ee-cmdk-loading">' + (poolData ? '正在后台补充全文正文匹配…' : '正在加载全文索引…') + '</div>';
    }

    for (var g = 0; g < groups.length; g++) {
      var grp = groups[g];
      html += '<div class="ee-cmdk-group">' +
              '<div class="ee-cmdk-group-title">' + esc(grp.title) + '</div>';
      for (var i = 0; i < grp.items.length; i++) {
        var it = grp.items[i];
        var idx = flatItems.length;
        flatItems.push(it);
        var optId = 'ee-cmdk-opt-' + idx;
        var titlePart = it.titleHtml != null ? it.titleHtml : esc(it.title || '');
        var subPart = it.subHtml != null ? it.subHtml : esc(it.sub || '');
        html +=
          '<button type="button" class="ee-cmdk-item" id="' + optId + '" tabindex="-1" ' +
                  'role="option" aria-selected="false" data-idx="' + idx + '">' +
            '<span class="ee-cmdk-item-icon" aria-hidden="true">' + (it.iconHtml || esc(it.icon || '•')) + '</span>' +
            '<span class="ee-cmdk-item-main">' +
              '<span class="ee-cmdk-item-title">' + titlePart + '</span>' +
              (subPart ? '<span class="ee-cmdk-item-sub">' + subPart + '</span>' : '') +
            '</span>' +
            (it.meta ? '<span class="ee-cmdk-item-meta">' + esc(it.meta) + '</span>' : '') +
          '</button>';
      }
      html += '</div>';
    }

    if (!flatItems.length && (searchData || searchLoadFailed)) {
      html = '<div class="ee-cmdk-empty">没有找到与「' + esc(q) + '」匹配的文章或指令</div>';
    }

    var sig = qLower + '|' + (searchData ? '1' : '0') + '|' + flatItems.map(function (x) { return x.id; }).join(',');
    var changed = sig !== lastListSig;
    lastListSig = sig;

    listEl.innerHTML = html;
    if (animateSwap !== false && changed) {
      listEl.classList.remove('ee-cmdk-swap');
      void listEl.offsetWidth;
      listEl.classList.add('ee-cmdk-swap');
    }
    if (activeIdx >= flatItems.length) activeIdx = 0;
    syncActiveItem(true);
  }

  function openPalette(initialQuery) {
    if (document.querySelector('main.admin')) return;
    if (isKbdOpen) closeShortcuts();
    ensurePaletteDOM();
    if (typeof initialQuery === 'string') {
      inputEl.value = initialQuery;
    }
    activeIdx = 0;
    lastListSig = '';
    renderPalette(false);

    if (!isOpen) {
      prevFocus = document.activeElement;
      isOpen = true;
      paletteEl.setAttribute('aria-hidden', 'false');
      document.body.classList.add('lb-open');
      // 强制提交初始隐藏帧，确保首次点击「搜索」也有完整的毛玻璃与弹入动效
      void paletteEl.offsetWidth;
      requestAnimationFrame(function () {
        if (!isOpen || !paletteEl) return;
        paletteEl.classList.add('is-open');
        if (inputEl) {
          inputEl.focus();
          inputEl.select();
        }
      });
    } else {
      requestAnimationFrame(function () {
        if (inputEl) {
          inputEl.focus();
          inputEl.select();
        }
      });
    }

    // 延迟至用户输入 >= 2 字时再按需拉取 1.8MB 全文索引，仅切指令时不白耗流量
    if (typeof initialQuery === 'string' && initialQuery.trim().length >= 2 && !cachedSearchData()) {
      loadSearchData().then(function () {
        if (isOpen) renderPalette(true);
      });
    }
  }

  function hasOtherOverlay() {
    return !!document.querySelector(
      '.li-overlay, .img-lightbox.is-open, .ee-quote-modal, .ee-toc-sheet-backdrop.is-open, #ee-feed-modal.is-open'
    );
  }

  function closePalette() {
    if (!isOpen || !paletteEl) return;
    isOpen = false;
    paletteEl.classList.remove('is-open');
    paletteEl.setAttribute('aria-hidden', 'true');
    if (!isKbdOpen && !hasOtherOverlay()) {
      document.body.classList.remove('lb-open');
    }
    if (prevFocus && typeof prevFocus.focus === 'function') {
      try { prevFocus.focus(); } catch (e) { /* ignore */ }
    }
    prevFocus = null;
  }

  function togglePalette() {
    if (isOpen) closePalette();
    else openPalette();
  }

  /* ---------- 键盘快捷键速查弹层（?） ---------- */

  function ensureShortcutsDOM() {
    if (kbdEl) return;
    var bd = document.createElement('div');
    bd.id = 'ee-kbd-modal';
    bd.className = 'ee-kbd-backdrop';
    bd.setAttribute('aria-hidden', 'true');
    bd.innerHTML =
      '<div class="ee-kbd-dialog" role="dialog" aria-modal="true" aria-label="键盘快捷键">' +
        '<div class="ee-kbd-head">' +
          '<h3>键盘快捷键</h3>' +
          '<button type="button" class="ee-kbd-close" aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="ee-kbd-grid">' +
          '<div class="ee-kbd-row"><span class="ee-kbd-desc">打开全局搜索与快捷指令</span><span class="ee-kbd-keys"><kbd>⌘</kbd><kbd>K</kbd> / <kbd>Ctrl</kbd><kbd>K</kbd></span></div>' +
          '<div class="ee-kbd-row"><span class="ee-kbd-desc">聚焦搜索框（无搜索框时打开面板）</span><span class="ee-kbd-keys"><kbd>/</kbd></span></div>' +
          '<div class="ee-kbd-row"><span class="ee-kbd-desc">文章页：上一篇 / 下一篇</span><span class="ee-kbd-keys"><kbd>[</kbd> / <kbd>]</kbd></span></div>' +
          '<div class="ee-kbd-row"><span class="ee-kbd-desc">关闭弹层 / 灯箱 / 退出沉浸阅读</span><span class="ee-kbd-keys"><kbd>Esc</kbd></span></div>' +
          '<div class="ee-kbd-row"><span class="ee-kbd-desc">显示或隐藏此快捷键说明</span><span class="ee-kbd-keys"><kbd>?</kbd></span></div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(bd);
    kbdEl = bd;

    bd.addEventListener('click', function (e) {
      if (e.target === bd || (e.target.closest && e.target.closest('.ee-kbd-close'))) {
        closeShortcuts();
      }
    });

    bd.addEventListener('keydown', function (e) {
      if (!isKbdOpen) return;
      if (e.key === 'Tab') {
        trapFocus(e, bd.querySelector('.ee-kbd-dialog'));
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeShortcuts();
      }
    });
  }

  function openShortcuts() {
    if (document.querySelector('main.admin')) return;
    if (isOpen) closePalette();
    ensureShortcutsDOM();
    if (isKbdOpen) return;
    kbdPrevFocus = document.activeElement;
    isKbdOpen = true;
    kbdEl.setAttribute('aria-hidden', 'false');
    document.body.classList.add('lb-open');
    void kbdEl.offsetWidth;
    requestAnimationFrame(function () {
      if (!isKbdOpen || !kbdEl) return;
      kbdEl.classList.add('is-open');
      var closeBtn = kbdEl.querySelector('.ee-kbd-close');
      if (closeBtn) closeBtn.focus();
    });
  }

  function closeShortcuts() {
    if (!isKbdOpen || !kbdEl) return;
    isKbdOpen = false;
    kbdEl.classList.remove('is-open');
    kbdEl.setAttribute('aria-hidden', 'true');
    if (!isOpen && !hasOtherOverlay()) {
      document.body.classList.remove('lb-open');
    }
    if (kbdPrevFocus && typeof kbdPrevFocus.focus === 'function') {
      try { kbdPrevFocus.focus(); } catch (e) { /* ignore */ }
    }
    kbdPrevFocus = null;
  }

  /* ---------- 全局键盘与点击监听 ---------- */

  function init() {
    if (document.querySelector('main.admin')) return;

    // 委托任何 [data-cmdk-open] 触发按钮
    document.addEventListener('click', function (e) {
      var trigger = e.target && e.target.closest ? e.target.closest('[data-cmdk-open]') : null;
      if (!trigger) return;
      e.preventDefault();
      openPalette();
    });

    document.addEventListener('keydown', function (e) {
      // Cmd/Ctrl + K：随时切换命令面板（若图片灯箱正打开则先不抢占焦点）
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key && e.key.toLowerCase() === 'k') {
        if (!isOpen && document.querySelector('.img-lightbox.is-open')) return;
        e.preventDefault();
        togglePalette();
        return;
      }

      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (isOpen) {
          e.preventDefault();
          closePalette();
          return;
        }
        if (isKbdOpen) {
          e.preventDefault();
          closeShortcuts();
          return;
        }
        return;
      }

      // '?'：切换快捷键速查弹层（已打开时再次按 ? 直接收起）
      if (e.key === '?' && !e.altKey && !e.metaKey && !e.ctrlKey && !isOpen && !hasOtherOverlay() && !isTypingTarget(e.target)) {
        e.preventDefault();
        if (isKbdOpen) closeShortcuts();
        else openShortcuts();
        return;
      }

      // 弹层/灯箱/长图工坊打开或正在输入时，屏蔽单键全局快捷键
      if (isOpen || isKbdOpen || hasOtherOverlay() || isTypingTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey) return;

      // '/'：聚焦当前页搜索框，若当前页没有则直接打开命令面板
      if (e.key === '/' && !e.altKey) {
        e.preventDefault();
        var inlineSearch = document.getElementById('search') || document.getElementById('archive-search');
        if (inlineSearch && inlineSearch.offsetParent !== null) {
          inlineSearch.focus();
          inlineSearch.select();
        } else {
          openPalette();
        }
        return;
      }

      // '[' / ']'：文章页切换上一篇 / 下一篇（不劫持浏览器原生 Alt+←/→）
      var isPrev = !e.altKey && e.key === '[';
      var isNext = !e.altKey && e.key === ']';
      if (isPrev || isNext) {
        var navLink = document.querySelector(isPrev ? '#post-nav a.prev' : '#post-nav a.next');
        if (navLink && navLink.href) {
          e.preventDefault();
          navigateTo(navLink.href);
        }
      }
    });
  }

  global.EE_CMDK = {
    open: openPalette,
    close: closePalette,
    toggle: togglePalette,
    openShortcuts: openShortcuts,
    closeShortcuts: closeShortcuts
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
