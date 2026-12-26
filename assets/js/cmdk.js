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
          icon: h.done || pct >= 92 ? '✓' : '📖',
          title: ttl,
          sub: (live && live.date) ? live.date + (live.author ? ' · ' + live.author : '') : '继续上次阅读进度',
          meta: meta,
          run: function () { location.href = pageHref('post.html?p=' + encodeURIComponent(pid)); }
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
        icon: '🏠',
        title: '首页',
        sub: '最新文章与标签筛选',
        keywords: 'home index shouye 首页 主页',
        meta: '页面',
        run: function () { location.href = pageHref('index.html'); }
      },
      {
        id: 'nav-archive',
        group: '快速导航',
        icon: '📚',
        title: '全部文章',
        sub: '按年份归档、活跃热力与标签云',
        keywords: 'archive all wenzhang guidang 全部文章 归档',
        meta: '页面',
        run: function () { location.href = pageHref('archive.html'); }
      },
      {
        id: 'nav-about',
        group: '快速导航',
        icon: '✨',
        title: '关于我',
        sub: '博客简介、此刻状态与联系方式',
        keywords: 'about guanyu 关于 联系',
        meta: '页面',
        run: function () { location.href = pageHref('about.html'); }
      },
      {
        id: 'nav-random',
        group: '快速导航',
        icon: '🎲',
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
    var pal = currentPaletteId();
    var imm = !!(global.EE_AMBIENCE && global.EE_AMBIENCE.isImmersive());
    var rain = !!(global.EE_AMBIENCE && global.EE_AMBIENCE.rainPref());
    var font = currentFontSize();
    var fontLabels = { sm: '小', md: '中', lg: '大' };
    var nextFont = font === 'sm' ? 'md' : (font === 'md' ? 'lg' : 'sm');

    var list = [
      {
        id: 'act-theme',
        group: '快捷操作',
        icon: dark ? '☀️' : '🌙',
        title: dark ? '切换到浅色模式' : '切换到深色模式',
        sub: '明暗外观实时切换',
        keywords: 'theme dark light mingan 主题 深色 浅色 夜间 明暗',
        meta: dark ? '当前深色' : '当前浅色',
        run: function () {
          if (global.EE_THEME) global.EE_THEME.toggle();
          renderPalette();
        }
      },
      {
        id: 'act-pal-warm',
        group: '快捷操作',
        icon: '📜',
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
        icon: '🌌',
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
        icon: '🌿',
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
        icon: '🌇',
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
        icon: '🧘',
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
        icon: '🌧️',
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
        icon: '🅰️',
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
        icon: '✒️',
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
      }
    ];

    if (global.EE_MASCOT) {
      var mHidden = global.EE_MASCOT.isHidden();
      list.push({
        id: 'act-mascot',
        group: '快捷操作',
        icon: '🐾',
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
        icon: '🔄',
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
      icon: '⌨️',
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
        icon: '📄',
        titleHtml: highlightEscaped(it.t || '', terms),
        subHtml: makeSnippet(it, terms),
        meta: metaParts.join(' · '),
        run: function () {
          location.href = pageHref('post.html?p=' + encodeURIComponent(it.id));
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

    inputEl.addEventListener('compositionstart', function () { composing = true; });
    inputEl.addEventListener('compositionend', function () {
      composing = false;
      activeIdx = 0;
      renderPalette();
    });
    inputEl.addEventListener('input', function (e) {
      if (composing || e.isComposing) return;
      activeIdx = 0;
      renderPalette();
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

  function renderPalette() {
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
            '<span class="ee-cmdk-item-icon" aria-hidden="true">' + esc(it.icon || '•') + '</span>' +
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

    listEl.innerHTML = html;
    if (activeIdx >= flatItems.length) activeIdx = 0;
    syncActiveItem(true);
  }

  function openPalette(initialQuery) {
    if (document.querySelector('main.admin')) return;
    if (isKbdOpen) closeShortcuts();
    ensurePaletteDOM();
    if (!isOpen) {
      prevFocus = document.activeElement;
      isOpen = true;
      paletteEl.classList.add('is-open');
      paletteEl.setAttribute('aria-hidden', 'false');
      document.body.classList.add('lb-open');
    }
    if (typeof initialQuery === 'string') {
      inputEl.value = initialQuery;
    }
    activeIdx = 0;
    renderPalette();
    // 打开面板即预加载公开 data/search.json（若未加载）
    if (!cachedSearchData()) {
      loadSearchData().then(function () {
        if (isOpen) renderPalette();
      });
    }
    requestAnimationFrame(function () {
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
      }
    });
  }

  function hasOtherOverlay() {
    return !!document.querySelector('.li-overlay, .img-lightbox.is-open, .ee-quote-modal');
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
    kbdEl.classList.add('is-open');
    kbdEl.setAttribute('aria-hidden', 'false');
    document.body.classList.add('lb-open');
    requestAnimationFrame(function () {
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

      // '?'：切换快捷键速查弹层
      if (e.key === '?' && !e.altKey) {
        e.preventDefault();
        openShortcuts();
        return;
      }

      // '[' / ']'：文章页切换上一篇 / 下一篇（不劫持浏览器原生 Alt+←/→）
      var isPrev = !e.altKey && e.key === '[';
      var isNext = !e.altKey && e.key === ']';
      if (isPrev || isNext) {
        var navLink = document.querySelector(isPrev ? '#post-nav a.prev' : '#post-nav a.next');
        if (navLink && navLink.href) {
          e.preventDefault();
          location.href = navLink.href;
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
