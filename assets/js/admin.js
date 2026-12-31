/* ==========================================================================
   admin.js — 写作台逻辑（纯前端零构建，直接读写 GitHub 仓库）
   依赖：markdown.js、site.js、order.js、theme.js、write.config.js
   保存 = 原子 commit（Git Data API）同步更新：
     data/posts.json + data/index.json + data/search.json + data/c/<id>.json
     + p/<id>.html + sitemap.xml + feed.xml（+ 可选 data/order.json）

   令牌仅保存在本设备的 localStorage（键 ee-gh-token），不经过任何第三方服务器。
   ========================================================================== */
(function () {
  'use strict';

  var CFG = window.BLOG_CONFIG || {};
  var API = 'https://api.github.com';
  var TOKEN_KEY = 'ee-gh-token';
  var AI_TOKEN_KEY = 'ee-ai-token';
  var AI_CFG_KEY = 'ee-ai-cfg';
  var AI_ENDPOINT = 'https://api-inference.modelscope.cn/v1/chat/completions';
  var AI_MODELS_ENDPOINT = 'https://api-inference.modelscope.cn/v1/models';
  var AI_DEFAULT_MODEL = 'Qwen/Qwen4-35B-A3B';
  var AI_PRESET_MODELS = [
    'Qwen/Qwen4-35B-A3B',
    'Qwen/Qwen3.8-27B',
    'Qwen/Qwen3.8-Flash-Next',
    'deepseek-ai/DeepSeek-V4.1-Flash-1214',
    'deepseek-ai/DeepSeek-V4.1-Flash-1017',
    'inclusionAI/Ling-3.0-flash:auto'
  ];
  var DRAFT_PREFIX = 'ee-draft:';
  var EDIT_MODE_KEY = 'ee-edit-mode';
  var META_COLLAPSE_KEY = 'ee-meta-collapsed';
  var ADMIN_VIEW_KEY = 'ee-admin-view';

  var MAX_TAG_LEN = 24;
  var MAX_TAGS = 8;
  var EXCERPT_LIMIT = 92;
  var SPLIT_MIN_WIDTH = 960;

  /* 客户端图片自动优化配置：JPEG/PNG/BMP 自动转 WebP（最大宽 1920px，长截图最高 8192px 且总像素 ≤ 16MP，质量 0.85）；
     跳过 GIF 与动图 WebP 保动画；出于 XSS 安全策略禁止上传原始 SVG；本地优化暂存，发布时随文章原子提交（零孤立图）。 */
  var IMG_DIR = 'assets/img/post';
  var IMG_MAX_WIDTH = 1920;
  var IMG_MAX_HEIGHT = 8192;
  var IMG_MAX_PIXELS = 16000000;
  var IMG_QUALITY = 0.85;
  var IMG_MAX_BYTES = 12 * 1024 * 1024;
  var IMG_HINT_IDLE = '支持粘贴/拖拽图片 · 本地优化暂存，发布时原子提交';

  var $ = function (s) { return document.querySelector(s); };

  var state = {
    token: '',
    tokenSessionOnly: false,
    user: '',
    sha: null,              // 当前私有库 data/posts.json 的 blob sha
    cacheHit: false,
    posts: [],
    editing: null,
    original: null,
    isNew: true,
    newDraftSlot: '',       // 每篇新建文章独立草稿槽位（new-<ts>），互不覆盖
    openedDraftKey: '',
    prevAiSnapshot: '',     // AI 覆盖总结前的无损快照（一键恢复上一版）
    filterTag: '',
    statusFilter: 'all',    // all | public | hidden | original | draft | no-lede | no-ai
    sortBy: 'default',      // default | date | score | words
    q: '',
    previewId: '',
    listScroll: 0,
    site: null,
    siteSha: null,
    siteMeta: null,         // data/site.json 只读缓存（用于 feed.xml / feed.json 与 build-site.js 逐字节一致）
    postTpl: '',            // post.html 模板会话缓存（按远端 blob SHA 校验，避免每次保存重复下载）
    postTplSha: '',
    order: { ids: [], tags: [] },
    orderSha: null,
    tagOrder: [],
    batch: false,
    batchBaseline: null,
    batchBaselineTags: [],
    batchSnapshot: null,
    tagEdit: null,
    editMode: 'write',      // 用户的期望模式：write | split | preview
    deleteBusy: false,
    stagedImages: Object.create(null), // path -> { b64, blob, origBytes, outBytes, ext }
    uploadedPreviewUrls: Object.create(null)
  };

  /* ======================================================================
     小工具
     ====================================================================== */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeJsonForScript(obj) {
    return JSON.stringify(obj)
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  function formatBytes(n) {
    var v = Number(n || 0);
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(v < 10240 ? 1 : 0) + ' KB';
    return (v / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function safeRenderMath(el) {
    if (!el || !window.MD || typeof window.MD.renderMath !== 'function') {
      return Promise.resolve();
    }
    try {
      return Promise.resolve(window.MD.renderMath(el)).catch(function () {});
    } catch (e) {
      return Promise.resolve();
    }
  }

  var toastTimer = null;
  function toast(msg, isError) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('err', !!isError);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 3600);
  }

  var currentView = 'connect';

  function effectiveEditMode() {
    var m = state.editMode || 'write';
    if (m === 'split' && window.innerWidth < SPLIT_MIN_WIDTH) return 'write';
    return m;
  }

  function syncBodyWidthClasses() {
    var eff = effectiveEditMode();
    document.body.classList.toggle('ee-admin-wide', currentView === 'list');
    document.body.classList.toggle('ee-admin-write', currentView === 'edit' && eff === 'write');
    document.body.classList.toggle('ee-admin-split', currentView === 'edit' && eff === 'split');
  }

  function show(view, anchorId) {
    if (currentView === 'list' && view !== 'list') {
      state.listScroll = window.pageYOffset || 0;
    }
    ['connect', 'list', 'edit', 'site', 'tags', 'drafts'].forEach(function (v) {
      var sec = $('#view-' + v);
      if (!sec) return;
      var showIt = (v === view);
      sec.hidden = !showIt;
      if (showIt) {
        sec.classList.remove('ee-view-enter');
        void sec.offsetWidth;
        sec.classList.add('ee-view-enter');
      }
    });
    currentView = view;
    if (view !== 'edit') abortAiGenerate(true);
    syncBodyWidthClasses();

    if (view === 'edit') {
      requestAnimationFrame(moveEditModeThumb);
    }

    if (view !== 'list') { window.scrollTo(0, 0); return; }

    var y = state.listScroll || 0;
    requestAnimationFrame(function () {
      moveAdminThumb($('#ee-admin-view-switch'));
      var li = null;
      if (anchorId) {
        var rows = document.querySelectorAll('#list li[data-id]');
        for (var k = 0; k < rows.length; k++) {
          if (rows[k].getAttribute('data-id') === anchorId) { li = rows[k]; break; }
        }
      }
      if (li && li.scrollIntoView) li.scrollIntoView({ block: 'center' });
      else window.scrollTo(0, y);
    });
  }

  function notifySiteSync() {
    try { sessionStorage.setItem('ee-sync', String(Date.now())); } catch (e) {}
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      try { navigator.serviceWorker.controller.postMessage({ type: 'EE_CLEAR_CACHE' }); } catch (e) {}
    }
  }

  function revokeUploadedPreviews() {
    var map = state.uploadedPreviewUrls;
    if (!map) return;
    Object.keys(map).forEach(function (k) {
      try { URL.revokeObjectURL(map[k]); } catch (e) {}
      delete map[k];
    });
  }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' +
           String(d.getMonth() + 1).padStart(2, '0') + '-' +
           String(d.getDate()).padStart(2, '0');
  }

  function fmtDate(iso) {
    var p = String(iso || '').split('-');
    return p.length < 3 ? (iso || '') : p[0] + '.' + p[1] + '.' + p[2];
  }

  function byDateDesc(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); }

  function b64encode(str) {
    var bytes = new TextEncoder().encode(str);
    var chunk = 0x8000, parts = [];
    for (var i = 0; i < bytes.length; i += chunk) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
    }
    return btoa(parts.join(''));
  }

  function b64decode(b64) {
    var bin = atob(String(b64 || '').replace(/[\r\n\s]/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function mapWithConcurrency(items, limit, worker) {
    if (!items.length) return Promise.resolve([]);
    var results = new Array(items.length);
    var nextIdx = 0;
    var active = Math.min(limit, items.length);
    var failed = false;

    return new Promise(function (resolve, reject) {
      var doneCount = 0;
      function launch() {
        if (failed) return;
        if (nextIdx >= items.length) {
          if (doneCount === items.length) resolve(results);
          return;
        }
        var idx = nextIdx++;
        Promise.resolve().then(function () {
          return worker(items[idx], idx);
        }).then(function (res) {
          if (failed) return;
          results[idx] = res;
          doneCount++;
          if (doneCount === items.length) resolve(results);
          else launch();
        }, function (err) {
          if (failed) return;
          failed = true;
          reject(err);
        });
      }
      for (var i = 0; i < active; i++) launch();
    });
  }

  /* ======================================================================
     GitHub API
     ====================================================================== */

  function ghError(status, data) {
    var msg = (data && data.message) || '';
    if (status === 401) return '令牌无效或已过期，请重新生成一个';
    if (status === 403) return '权限不足，或触发了 GitHub 限流：' + msg;
    if (status === 404) {
      return '找不到仓库或文件。请检查 write.config.js 里的 owner / repo / path，' +
             '以及令牌是否勾选了这个仓库、Contents 权限是否为 Read and write';
    }
    if (status === 409) return '文件在别处被改过了，请点「刷新」重新读取后再保存';
    if (status === 422) return '提交被拒绝：' + msg;
    return 'GitHub 返回 ' + status + (msg ? '：' + msg : '');
  }

  function gh(path, options, attempt) {
    options = options || {};
    var method = options.method || 'GET';
    var headers = {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    if (options.body) headers['Content-Type'] = 'application/json';

    return fetch(API + path, {
      method: method,
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store'
    }).then(function (res) {
      var expHdr = res.headers && res.headers.get && res.headers.get('github-authentication-token-expiration');
      if (expHdr) checkTokenExpiration(expHdr);
      var retryAfterRaw = res.headers && res.headers.get && res.headers.get('retry-after');
      var retryAfterSec = retryAfterRaw ? parseInt(retryAfterRaw, 10) : 0;
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!res.ok) {
          var err = new Error(ghError(res.status, data));
          err.status = res.status;
          err.ghMessage = (data && data.message) || '';
          if (retryAfterSec > 0 && isFinite(retryAfterSec)) err.retryAfter = retryAfterSec;
          throw err;
        }
        return data;
      });
    }).catch(function (err) {
      var tries = attempt || 0;
      var isRateLimit = !!err && (
        err.status === 429 ||
        (err.status === 403 && /rate limit|secondary|abuse/i.test(String(err.ghMessage || '')))
      );
      var isTransient = !err || !err.status || err.status >= 500;
      var safeMethod = method === 'GET' || options.retryable === true || isRateLimit;
      if ((isRateLimit || isTransient) && safeMethod && tries < (isRateLimit ? 3 : 2)) {
        var waitMs = isRateLimit
          ? Math.min(15000, Math.max(1000, (err.retryAfter ? err.retryAfter * 1000 : 1200 * Math.pow(2, tries))))
          : (450 * (tries + 1));
        return delay(waitMs).then(function () {
          return gh(path, options, tries + 1);
        });
      }
      throw err;
    });
  }

  function parseFileJson(text, name) {
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(name + ' 的内容不是有效的 JSON（读到 ' + text.length +
                      ' 个字符）。先确认文件没被改坏，再点「刷新」重试。');
    }
  }

  function vaultRepoName() {
    return (CFG.vaultRepo && String(CFG.vaultRepo).trim()) || CFG.repo;
  }

  function vaultBranch() {
    return (CFG.vaultBranch && String(CFG.vaultBranch).trim()) || CFG.branch || 'main';
  }

  function isDualRepo() {
    return Boolean(CFG.vaultRepo && String(CFG.vaultRepo).trim() && String(CFG.vaultRepo).trim() !== CFG.repo);
  }

  function repoBasePath(repoName) {
    return '/repos/' + encodeURIComponent(CFG.owner) + '/' + encodeURIComponent(repoName || CFG.repo);
  }

  function vaultBasePath() {
    return repoBasePath(vaultRepoName());
  }

  function contentsPathOf(p, repoName) {
    return repoBasePath(repoName) + '/contents/' +
           String(p || '').split('/').map(encodeURIComponent).join('/');
  }

  var RAW_TIMEOUT_MS = 150000;

  function ghRaw(path, ref, attempt) {
    var headers = { 'Accept': 'application/vnd.github.raw' };
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    var url = API + path;
    if (ref) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'ref=' + encodeURIComponent(ref);

    var ctrl = null, timer = null;
    try {
      ctrl = new AbortController();
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, RAW_TIMEOUT_MS);
    } catch (e) { ctrl = null; }
    function stopTimer() { if (timer) { clearTimeout(timer); timer = null; } }

    return fetch(url, {
      headers: headers,
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      return res.text().then(function (text) {
        if (res.ok) return text;
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        var err = new Error(ghError(res.status, data));
        err.status = res.status;
        throw err;
      });
    }).catch(function (err) {
      stopTimer();
      if (err && err.status && err.status < 500) throw err;
      if ((attempt || 0) >= 2) throw err;
      return delay(450).then(function () { return ghRaw(path, ref, (attempt || 0) + 1); });
    }).then(function (v) { stopTimer(); return v; },
            function (e) { stopTimer(); throw e; });
  }

  function ghTextFile(path, ref, repoName) {
    var branch = ref || CFG.branch || 'main';
    return gh(contentsPathOf(path, repoName) + '?ref=' + encodeURIComponent(branch))
      .then(function (data) {
        if (!data) throw new Error('文件读取失败：仓库没有返回内容');
        var inline = typeof data.content === 'string' && data.content.length > 0;
        if (inline && data.encoding !== 'none') {
          return { sha: data.sha, text: b64decode(data.content) };
        }
        return ghRaw(contentsPathOf(path, repoName), branch).then(function (text) {
          return { sha: data.sha, text: text };
        });
      });
  }

  /* ======================================================================
     本地缓存（IndexedDB，按 Git blob SHA 校验）
     ====================================================================== */
  var CACHE_DB = 'ee-write-cache';
  var CACHE_STORE = 'files';
  var CACHE_KEY_POSTS = 'posts';
  var cacheDB = null;
  var cacheBroken = false;

  function cacheOpen() {
    if (cacheDB) return Promise.resolve(cacheDB);
    if (cacheBroken) return Promise.reject(new Error('本地缓存不可用'));
    return new Promise(function (resolve, reject) {
      var idb = window.indexedDB;
      if (!idb) { cacheBroken = true; reject(new Error('浏览器不支持 IndexedDB')); return; }
      var req;
      try { req = idb.open(CACHE_DB, 1); }
      catch (e) { cacheBroken = true; reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(CACHE_STORE)) db.createObjectStore(CACHE_STORE);
      };
      req.onsuccess = function () { cacheDB = req.result; resolve(cacheDB); };
      req.onerror = function () {
        cacheBroken = true;
        reject(req.error || new Error('打不开本地缓存'));
      };
      req.onblocked = function () {
        cacheBroken = true;
        reject(new Error('本地缓存被别的窗口占着'));
      };
    });
  }

  function cacheGet(key) {
    var timeout = new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 5000); });
    return Promise.race([cacheGetRaw(key), timeout]);
  }

  function cacheGetRaw(key) {
    return cacheOpen().then(function (db) {
      return new Promise(function (resolve) {
        var rq;
        try {
          rq = db.transaction(CACHE_STORE, 'readonly').objectStore(CACHE_STORE).get(key);
        } catch (e) { resolve(null); return; }
        rq.onsuccess = function () { resolve(rq.result || null); };
        rq.onerror = function () { resolve(null); };
      });
    }).catch(function () { return null; });
  }

  function cacheSet(key, val) {
    return cacheOpen().then(function (db) {
      return new Promise(function (resolve) {
        var rq;
        try {
          rq = db.transaction(CACHE_STORE, 'readwrite').objectStore(CACHE_STORE).put(val, key);
        } catch (e) { resolve(false); return; }
        rq.onsuccess = function () { resolve(true); };
        rq.onerror = function () { resolve(false); };
      });
    }).catch(function () { return false; });
  }

  function cacheDel(key) {
    return cacheOpen().then(function (db) {
      return new Promise(function (resolve) {
        var rq;
        try {
          rq = db.transaction(CACHE_STORE, 'readwrite').objectStore(CACHE_STORE).delete(key);
        } catch (e) { resolve(false); return; }
        rq.onsuccess = function () { resolve(true); };
        rq.onerror = function () { resolve(false); };
      });
    }).catch(function () { return false; });
  }

  function ghContentsMeta(path, ref, repoName) {
    var branch = ref || CFG.branch || 'main';
    return gh(contentsPathOf(path, repoName) + '?ref=' + encodeURIComponent(branch))
      .then(function (data) {
        if (!data) throw new Error('文件读取失败：仓库没有返回内容');
        return data;
      });
  }

  /* ======================================================================
     Git Blob SHA-1 计算（用于本地缓存校验与未变更文件去重）
     ====================================================================== */
  function gitBlobSha(u8) {
    var head = new TextEncoder().encode('blob ' + u8.length + '\u0000');
    var buf = new Uint8Array(head.length + u8.length);
    buf.set(head, 0);
    buf.set(u8, head.length);
    return crypto.subtle.digest('SHA-1', buf).then(function (h) {
      var b = new Uint8Array(h), s = '';
      for (var i = 0; i < b.length; i++) s += ('0' + b[i].toString(16)).slice(-2);
      return s;
    });
  }

  function gitBlobShaText(text) {
    if (!window.crypto || !window.crypto.subtle || typeof TextEncoder !== 'function') {
      return Promise.resolve('');
    }
    return gitBlobSha(new TextEncoder().encode(String(text || ''))).catch(function () { return ''; });
  }

  function sitePath() { return CFG.sitePath || 'data/site.json'; }
  function orderPath() { return CFG.orderPath || 'data/order.json'; }

  /* ======================================================================
     显示顺序（文章 + 标签）
     ====================================================================== */

  function parseOrder(text) {
    var empty = { ids: [], tags: [] };
    try {
      var obj = JSON.parse(text);
      if (!window.EE_ORDER) return empty;
      return { ids: window.EE_ORDER.idsOf(obj), tags: window.EE_ORDER.tagsOf(obj) };
    } catch (e) {
      return empty;
    }
  }

  function applyOrder(list) {
    var ord = window.EE_ORDER;
    if (!ord) return list.slice().sort(byDateDesc);
    return ord.apply(list, (state.order && state.order.ids) || []);
  }

  function currentIds() {
    if (window.EE_ORDER) return window.EE_ORDER.idsFrom(state.posts);
    return state.posts.map(function (p) { return p.id; });
  }

  function tagOrderList() {
    var st = tagStats(state.posts);
    if (window.EE_ORDER) return window.EE_ORDER.sortTags(st.list, state.tagOrder || []);
    return st.list;
  }

  function tagOrderDirty() {
    return (state.tagOrder || []).join('\u0000') !==
           (state.batchBaselineTags || []).join('\u0000');
  }

  function batchDirty() {
    var c = batchChanges();
    return c.order || c.tagOrder || c.tags.length > 0 || c.hidden.length > 0;
  }

  function loadPosts(opts) {
    var pubRef = CFG.branch || 'main';
    var vRepo = vaultRepoName();
    var vRef = vaultBranch();
    var force = !!(opts && opts.force);
    var onProgress = (opts && opts.onProgress) || null;
    if (onProgress) onProgress('check');

    return Promise.all([
      ghContentsMeta(CFG.path || 'data/posts.json', vRef, vRepo),
      ghTextFile(orderPath(), pubRef, CFG.repo).catch(function (e) {
        if (e.status === 404) return null;
        throw e;
      }),
      force ? Promise.resolve(null) : cacheGet(CACHE_KEY_POSTS)
    ]).then(function (both) {
      var meta = both[0], odata = both[1], cached = both[2];
      state.orderSha = odata ? odata.sha : null;
      state.order = odata ? parseOrder(odata.text) : { ids: [], tags: [] };

      var inline = typeof meta.content === 'string' && meta.content.length > 0 &&
                   meta.encoding !== 'none';
      if (inline) {
        state.cacheHit = false;
        return { sha: meta.sha, text: b64decode(meta.content) };
      }

      var hit = !!cached && !!cached.text && !!meta.sha && cached.sha === meta.sha;
      if (hit) {
        state.cacheHit = true;
        return { sha: meta.sha, text: cached.text };
      }

      state.cacheHit = false;
      if (onProgress) onProgress('fallback');
      return ghRaw(contentsPathOf(CFG.path || 'data/posts.json', vRepo), vRef)
        .then(function (text) {
          cacheSet(CACHE_KEY_POSTS, { sha: meta.sha, text: text, ts: Date.now() });
          return { sha: meta.sha, text: text };
        });
    }).then(function (data) {
      if (onProgress) onProgress('parse');
      state.sha = data.sha;
      var list;
      try {
        list = parseFileJson(data.text, 'posts.json');
      } catch (e) {
        cacheDel(CACHE_KEY_POSTS);
        throw e;
      }
      if (!Array.isArray(list)) throw new Error('posts.json 格式不对：顶层应该是数组');

      state.tagOrder = state.order.tags.slice();
      state.posts = applyOrder(list);
    }).catch(function (err) {
      if (err.status === 404) {
        state.sha = null;
        state.posts = [];
        return;
      }
      throw err;
    });
  }

  /* ======================================================================
     令牌过期提醒
     ====================================================================== */
  var tokenExpChecked = false;
  function checkTokenExpiration(hdr) {
    if (tokenExpChecked || !hdr) return;
    tokenExpChecked = true;
    var iso = String(hdr).replace(' UTC', 'Z').replace(' ', 'T');
    var expMs = Date.parse(iso);
    if (!expMs || isNaN(expMs)) return;
    var days = Math.ceil((expMs - Date.now()) / (24 * 3600 * 1000));
    var banner = $('#token-exp-banner');
    if (!banner) return;
    if (days <= 14) {
      var dStr = new Date(expMs).toISOString().slice(0, 10);
      banner.textContent = days <= 0
        ? '当前 GitHub 访问令牌已过期（' + dStr + '），请尽快到 GitHub 重新生成并替换。'
        : '提醒：当前 GitHub 访问令牌将于 ' + dStr + ' 过期（还剩 ' + days + ' 天），建议提前续期。';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }

  /* ======================================================================
     产物生成与原子发布管道（与 .tools/build-site.js 100% schema 对齐）
     ====================================================================== */

  function jsonText(obj) {
    return JSON.stringify(obj, null, 2) + '\n';
  }

  function indexRowOf(p) {
    var row = {};
    Object.keys(p).forEach(function (k) {
      if (k === 'content' || k === 'ai' || k === 'hidden') return;
      row[k] = p[k];
    });
    row.excerpt = p.lede || MD.excerpt(p.content || '', EXCERPT_LIMIT);
    row.words = MD.charCount(p.content || '');
    return row;
  }

  function postBodyOf(p) {
    var body = { id: String(p.id), content: String(p.content || '') };
    if (p.ai) body.ai = String(p.ai);
    if (p.aiOff === true) body.aiOff = true;
    return body;
  }

  /* 剥离 Markdown 标记生成纯文本，优先复用 MD.plainText()，与 .tools/build-site.js 100% 逐字节一致 */
  function stripMarkdownForSearch(md) {
    if (window.MD && typeof MD.plainText === 'function') {
      return MD.plainText(md || '');
    }
    return String(md || '')
      .replace(/\r\n?/g, '\n')
      .replace(/^```[^\n]*$/gm, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, ' $1 ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s*>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gim, '')
      .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
      .replace(/^\s*[-*_]{3,}\s*$/gm, ' ')
      .replace(/\[\^[^\]]+\]:?/g, ' ')
      .replace(/\$\$([\s\S]*?)\$\$/g, ' $1 ')
      .replace(/\$([^$\n]+)\$/g, '$1')
      .replace(/[|*_`~]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* data/search.json 单行 schema（仅公开文章，与 build-site.js 逐字节一致）：{ id, t, a, d, tags, s, e, x } */
  function searchRowOf(p) {
    return {
      id: String(p.id),
      t: String(p.title || ''),
      a: String(p.author || ''),
      d: String(p.date || ''),
      tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
      s: typeof p.score === 'number' ? p.score : null,
      e: String(p.lede || MD.excerpt(p.content || '', EXCERPT_LIMIT)),
      x: stripMarkdownForSearch(p.content || '')
    };
  }

  function stripInvalidXmlChars(s) {
    return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  }

  function escXml(s) {
    return stripInvalidXmlChars(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function xmlCdata(s) {
    return '<![CDATA[' + stripInvalidXmlChars(s).replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]>';
  }

  function fmtDateLong(iso) {
    var parts = String(iso || '').split('-');
    if (parts.length < 3) return String(iso || '');
    return parts[0] + ' 年 ' + Number(parts[1]) + ' 月 ' + Number(parts[2]) + ' 日';
  }

  function absolutizeSiteUrl(url, base) {
    var u = String(url || '').trim();
    if (!u) return '';
    if (/^https?:\/\//i.test(u)) return u;
    if (u.indexOf('//') === 0) return 'https:' + u;
    if (u.charAt(0) === '/') return base + u;
    return base + '/' + u.replace(/^\.\//, '');
  }

  function absolutizeRelativeAssetsInHtml(html, base) {
    return String(html || '').replace(
      /(\b(?:src|href)=")(?!https?:\/\/|\/\/|#|mailto:|data:)([^"]+)(")/gi,
      function (_, a, rel, b) {
        return a + base + '/' + rel.replace(/^\.?\//, '') + b;
      }
    );
  }

  function coverOfPost(post, base) {
    var defImg = base + '/assets/img/og-image.jpeg';
    var m = /!\[[^\]]*\]\(([^)\s]+)/.exec(String(post.content || ''));
    if (m && m[1]) {
      var safe = window.MD && typeof MD.safeUrl === 'function'
        ? MD.safeUrl(m[1], { allowMailto: false })
        : m[1];
      if (safe) {
        var abs = absolutizeSiteUrl(safe, base);
        if (abs) return { url: abs, isDefault: false };
      }
    }
    return { url: defImg, isDefault: true };
  }

  function buildSitemapXml(pubPosts) {
    var base = (CFG.siteUrl || 'https://evereternity123.github.io').replace(/\/+$/, '');
    var urls = [
      '  <url><loc>' + base + '/</loc></url>',
      '  <url><loc>' + base + '/archive.html</loc></url>',
      '  <url><loc>' + base + '/about.html</loc></url>'
    ];
    pubPosts.forEach(function (p) {
      var loc = base + '/p/' + encodeURIComponent(p.id) + '.html';
      var mod = p.date && /^\d{4}-\d{2}-\d{2}$/.test(p.date) ? '<lastmod>' + p.date + '</lastmod>' : '';
      urls.push('  <url><loc>' + escXml(loc) + '</loc>' + mod + '</url>');
    });
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
           '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
           urls.join('\n') + '\n</urlset>\n';
  }

  function buildFeedXml(pubPosts, siteData) {
    var base = (CFG.siteUrl || 'https://evereternity123.github.io').replace(/\/+$/, '');
    var sd = siteData || state.site || state.siteMeta || null;
    var siteDesc = (sd && sd.hero && sd.hero.tagline)
      ? String(sd.hero.tagline)
      : 'Ever Eternity 的个人博客';
    var latest = pubPosts.slice(0, 20);
    var lastBuildDate = latest.length && /^\d{4}-\d{2}-\d{2}$/.test(String(latest[0].date || ''))
      ? new Date(latest[0].date + 'T00:00:00Z').toUTCString()
      : new Date().toUTCString();

    var items = latest.map(function (p) {
      var link = base + '/p/' + encodeURIComponent(p.id) + '.html';
      var desc = p.lede || MD.excerpt(p.content || '', 160);
      var rendered = absolutizeRelativeAssetsInHtml(MD.render(p.content || ''), base);
      var pubDate = (p.date && /^\d{4}-\d{2}-\d{2}$/.test(p.date))
        ? new Date(p.date + 'T00:00:00Z').toUTCString()
        : new Date().toUTCString();
      var cats = (Array.isArray(p.tags) ? p.tags : []).map(function (t) {
        return '      <category>' + escXml(t) + '</category>';
      }).join('\n');
      return [
        '    <item>',
        '      <title>' + escXml(p.title || '文章') + '</title>',
        '      <link>' + escXml(link) + '</link>',
        '      <guid isPermaLink="true">' + escXml(link) + '</guid>',
        '      <pubDate>' + escXml(pubDate) + '</pubDate>',
        cats || null,
        '      <description>' + escXml(desc) + '</description>',
        '      <content:encoded>' + xmlCdata(rendered) + '</content:encoded>',
        '    </item>'
      ].filter(Boolean).join('\n');
    }).join('\n');

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">',
      '  <channel>',
      '    <title>Ever Eternity</title>',
      '    <link>' + base + '/</link>',
      '    <atom:link href="' + base + '/feed.xml" rel="self" type="application/rss+xml"/>',
      '    <description>' + escXml(siteDesc) + '</description>',
      '    <language>zh-CN</language>',
      '    <lastBuildDate>' + escXml(lastBuildDate) + '</lastBuildDate>',
      items,
      '  </channel>',
      '</rss>',
      ''
    ].join('\n');
  }

  function buildFeedJson(pubPosts, siteData) {
    var base = (CFG.siteUrl || 'https://evereternity123.github.io').replace(/\/+$/, '');
    var sd = siteData || state.site || state.siteMeta || null;
    var siteDesc = (sd && sd.hero && sd.hero.tagline)
      ? String(sd.hero.tagline)
      : 'Ever Eternity 的个人博客';
    var latest = pubPosts.slice(0, 20);
    var feed = {
      version: 'https://jsonfeed.org/version/1.1',
      title: 'Ever Eternity',
      home_page_url: base + '/',
      feed_url: base + '/feed.json',
      description: siteDesc,
      icon: base + '/assets/img/icon-512.png',
      favicon: base + '/assets/img/favicon-32.png',
      language: 'zh-CN',
      authors: [{ name: defaultAuthor(), url: base + '/about.html' }],
      items: latest.map(function (p) {
        var url = base + '/p/' + encodeURIComponent(p.id) + '.html';
        var summary = String(p.lede || MD.excerpt(p.content || '', 160));
        var rendered = absolutizeRelativeAssetsInHtml(MD.render(p.content || ''), base);
        var item = {
          id: url,
          url: url,
          title: String(p.title || '文章'),
          summary: summary,
          content_html: rendered,
          authors: [{ name: p.author ? String(p.author) : defaultAuthor() }]
        };
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(p.date || ''))) {
          item.date_published = p.date + 'T00:00:00+08:00';
        }
        if (Array.isArray(p.tags) && p.tags.length) {
          item.tags = p.tags.map(String);
        }
        var cover = coverOfPost(p, base);
        if (!cover.isDefault) item.image = cover.url;
        return item;
      })
    };
    return JSON.stringify(feed, null, 2) + '\n';
  }

  function buildSanitizedOrder(orderData, pubPosts) {
    var pubIds = Object.create(null);
    var pubTags = Object.create(null);
    pubPosts.forEach(function (p) {
      pubIds[String(p.id)] = true;
      if (Array.isArray(p.tags)) {
        p.tags.forEach(function (t) { pubTags[String(t)] = true; });
      }
    });
    var seenIds = Object.create(null);
    var ids = [];
    if (orderData && Array.isArray(orderData.ids)) {
      orderData.ids.forEach(function (id) {
        var s = String(id);
        if (pubIds[s] && !seenIds[s]) {
          seenIds[s] = true;
          ids.push(s);
        }
      });
    }
    var seenTags = Object.create(null);
    var tags = [];
    if (orderData && Array.isArray(orderData.tags)) {
      orderData.tags.forEach(function (t) {
        var s = String(t);
        if (pubTags[s] && !seenTags[s]) {
          seenTags[s] = true;
          tags.push(s);
        }
      });
    }
    return { ids: ids, tags: tags };
  }

  /* 以下 3 个 HTML 注入工具函数与 .tools/build-site.js 完全一致（且统一用回调避免 $$ / $& 被误解析） */
  function setOpeningTagAttr(openTag, name, value) {
    var attrRe = new RegExp('\\s' + name + '(?:="[^"]*"|=\'[^\']*\'|=[^\\s>]+)?(?=\\s|>)', 'i');
    if (value === null || value === false) {
      return openTag.replace(attrRe, '');
    }
    var snippet = value === true ? (' ' + name) : (' ' + name + '="' + esc(value) + '"');
    if (attrRe.test(openTag)) {
      return openTag.replace(attrRe, function () { return snippet; });
    }
    return openTag.replace(/>$/, function () { return snippet + '>'; });
  }

  function updateOpeningTagById(html, tagName, id, mutator) {
    var re = new RegExp('<' + tagName + '\\b[^>]*\\bid="' + id + '"[^>]*>', 'i');
    return html.replace(re, function (openTag) { return mutator(openTag); });
  }

  function setElementContentById(html, tagName, id, innerHtml, tagMutator) {
    var re = new RegExp('(<' + tagName + '\\b[^>]*\\bid="' + id + '"[^>]*>)([\\s\\S]*?)(<\\/' + tagName + '>)', 'i');
    return html.replace(re, function (_, openTag, _oldInner, closeTag) {
      var nextOpen = tagMutator ? tagMutator(openTag) : openTag;
      return nextOpen + innerHtml + closeTag;
    });
  }

  /* 用 post.html 模板生成单篇完整预渲染静态页 p/<id>.html（与 .tools/build-site.js 100% 逐字节对齐） */
  function renderStaticPostHtml(tpl, post, opts) {
    var base = (CFG.siteUrl || 'https://evereternity123.github.io').replace(/\/+$/, '');
    var siteName = 'Ever Eternity';
    var pid = String(post.id);
    var title = String(post.title || '').trim() || '文章';
    var lede = String(post.lede || '').trim();
    var desc = lede || MD.excerpt(post.content || '', EXCERPT_LIMIT) || (siteName + ' 的博客文章。');
    var dateStr = String(post.date || '');
    var author = post.author ? String(post.author) : defaultAuthor();
    var seoTitle = (opts && opts.dupTitle && author && author !== siteName)
      ? (title + '（' + author + '）')
      : title;
    var isOriginal = !post.author || post.author === defaultAuthor();
    var tags = Array.isArray(post.tags) ? post.tags.map(String) : [];
    var words = MD.charCount(post.content || '');
    var url = base + '/p/' + encodeURIComponent(pid) + '.html';
    var cover = coverOfPost(post, base);
    var hasIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
    var datePublished = hasIsoDate ? (dateStr + 'T00:00:00+08:00') : undefined;

    var breadcrumbLd = {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: '首页', item: base + '/' },
        { '@type': 'ListItem', position: 2, name: '全部文章', item: base + '/archive.html' },
        { '@type': 'ListItem', position: 3, name: title, item: url }
      ]
    };
    var blogPostingLd = {
      '@type': 'BlogPosting',
      headline: title,
      description: desc,
      author: { '@type': 'Person', name: author },
      publisher: { '@type': 'Person', name: siteName, url: base + '/' },
      mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      url: url,
      image: cover.url,
      wordCount: words,
      inLanguage: 'zh-CN'
    };
    if (datePublished) blogPostingLd.datePublished = datePublished;
    if (tags.length) blogPostingLd.keywords = tags;
    var jsonLd = {
      '@context': 'https://schema.org',
      '@graph': [blogPostingLd, breadcrumbLd]
    };

    var seoLines = [
      '<!-- EE:SEO:START -->',
      '<title>' + esc(seoTitle) + ' · ' + esc(siteName) + '</title>',
      '<meta name="description" content="' + esc(desc) + '">',
      '<link rel="canonical" href="' + esc(url) + '">',
      '<meta property="og:type" content="article">',
      '<meta property="og:site_name" content="' + esc(siteName) + '">',
      '<meta property="og:locale" content="zh_CN">',
      '<meta property="og:title" content="' + esc(seoTitle) + '">',
      '<meta property="og:description" content="' + esc(desc) + '">',
      '<meta property="og:image" content="' + esc(cover.url) + '">'
    ];
    if (cover.isDefault) {
      seoLines.push('<meta property="og:image:width" content="1200">');
      seoLines.push('<meta property="og:image:height" content="630">');
    }
    seoLines.push('<meta property="og:url" content="' + esc(url) + '">');
    if (datePublished) {
      seoLines.push('<meta property="article:published_time" content="' + esc(datePublished) + '">');
    }
    seoLines.push('<meta property="article:author" content="' + esc(author) + '">');
    tags.forEach(function (t) {
      seoLines.push('<meta property="article:tag" content="' + esc(t) + '">');
    });
    seoLines.push('<meta name="twitter:card" content="summary_large_image">');
    seoLines.push('<meta name="twitter:title" content="' + esc(seoTitle) + '">');
    seoLines.push('<meta name="twitter:description" content="' + esc(desc) + '">');
    seoLines.push('<meta name="twitter:image" content="' + esc(cover.url) + '">');
    seoLines.push('<script type="application/ld+json">' + safeJsonForScript(jsonLd) + '</script>');
    seoLines.push('<!-- EE:SEO:END -->');
    var seoBlock = seoLines.join('\n');

    var bodyHtml = MD.render(post.content || '');
    var readingLabel = typeof MD.readingLabel === 'function'
      ? MD.readingLabel(post.content || '')
      : ('约 ' + words + ' 字 · 约 ' + MD.readingTime(post.content || '') + ' 分钟读完');
    var hasAi = Boolean(post.ai && String(post.ai).trim()) && post.aiOff !== true;
    var aiHtml = hasAi ? MD.render(String(post.ai)) : '';
    var safeSource = post.source && /^https?:\/\//i.test(String(post.source).trim())
      ? (typeof MD.safeUrl === 'function' ? MD.safeUrl(post.source, { allowMailto: false }) : String(post.source).trim())
      : '';
    var sourceGone = post.sourceGone === true;
    var selfRelUrl = 'p/' + encodeURIComponent(pid) + '.html';

    var out = tpl;
    out = out.replace('<!-- EE:BASE -->', function () { return '<base href="../">'; });
    out = out.replace(/<!-- EE:SEO:START -->[\s\S]*?<!-- EE:SEO:END -->/, function () { return seoBlock; });
    out = out.replace('<!-- EE:POST_ID -->', function () {
      return '<meta name="ee-post-id" content="' + esc(pid) + '">\n<meta name="ee-prerendered" content="1">';
    });
    out = out.replace('href="#post-main"', function () {
      return 'href="' + selfRelUrl + '#post-main"';
    });

    out = setElementContentById(out, 'h1', 'post-title', esc(title));
    out = setElementContentById(out, 'p', 'post-lede', esc(lede), function (open) {
      return setOpeningTagAttr(open, 'hidden', lede ? false : true);
    });
    out = setElementContentById(out, 'time', 'post-date', esc(fmtDateLong(dateStr)), function (open) {
      return dateStr ? setOpeningTagAttr(open, 'datetime', dateStr) : open;
    });
    out = setElementContentById(out, 'span', 'post-author', esc(author));
    out = updateOpeningTagById(out, 'span', 'post-original', function (open) {
      return setOpeningTagAttr(open, 'hidden', isOriginal ? false : true);
    });
    out = setElementContentById(out, 'span', 'post-time', esc(readingLabel), function (open) {
      return setOpeningTagAttr(open, 'title', '字数＝去掉代码块和空白后的正文字数；阅读时长按每分钟 350 字估算');
    });

    var tagsHtml = tags.map(function (t) {
      return '<a class="tag" data-tag="' + esc(t) + '" href="archive.html?tag=' + encodeURIComponent(t) + '">' + esc(t) + '</a>';
    }).join('');
    out = updateOpeningTagById(out, 'span', 'post-meta-tags-wrap', function (open) {
      return setOpeningTagAttr(open, 'hidden', tagsHtml ? false : true);
    });
    out = setElementContentById(out, 'span', 'post-meta-tags', tagsHtml);

    var scoreHtml = typeof post.score === 'number'
      ? '<span class="badge-score" title="值得阅读程度（满分 100）">评分 ' + post.score + '</span>'
      : '';
    out = updateOpeningTagById(out, 'span', 'post-meta-score-wrap', function (open) {
      return setOpeningTagAttr(open, 'hidden', scoreHtml ? false : true);
    });
    out = setElementContentById(out, 'span', 'post-meta-score', scoreHtml);

    out = updateOpeningTagById(out, 'div', 'ai-intro', function (open) {
      return setOpeningTagAttr(open, 'hidden', false);
    });
    out = updateOpeningTagById(out, 'button', 'ai-toggle', function (open) {
      return setOpeningTagAttr(open, 'hidden', hasAi ? false : true);
    });
    if (safeSource) {
      out = updateOpeningTagById(out, 'a', 'post-source', function (open) {
        var next = setOpeningTagAttr(open, 'href', safeSource);
        next = setOpeningTagAttr(next, 'class', sourceGone ? 'ai-source is-gone' : 'ai-source');
        if (sourceGone) next = setOpeningTagAttr(next, 'title', '该原文已被原作者或平台删除，点击仍可尝试访问原地址');
        return setOpeningTagAttr(next, 'hidden', false);
      });
      if (sourceGone) {
        out = out.replace(/(<a\b[^>]*\bid="post-source"[^>]*>[\s\S]*?<span>)([^<]*)(<\/span>)/i, '$1查看原文（已失效）$3');
      }
    } else if (sourceGone) {
      out = updateOpeningTagById(out, 'a', 'post-source', function (open) {
        var next = setOpeningTagAttr(open, 'href', null);
        next = setOpeningTagAttr(next, 'class', 'ai-source is-gone is-gone-nolink');
        next = setOpeningTagAttr(next, 'aria-disabled', 'true');
        next = setOpeningTagAttr(next, 'title', '原出处已删且未留存链接');
        return setOpeningTagAttr(next, 'hidden', false);
      });
      out = out.replace(/(<a\b[^>]*\bid="post-source"[^>]*>[\s\S]*?<span>)([^<]*)(<\/span>)/i, '$1原文已失效$3');
    } else {
      out = updateOpeningTagById(out, 'a', 'post-source', function (open) {
        return setOpeningTagAttr(open, 'hidden', true);
      });
    }
    var rewriteFragmentLinks = function (h) {
      return h.replace(/href="#([^"]+)"/g, 'href="' + selfRelUrl + '#$1"');
    };
    out = setElementContentById(out, 'div', 'ai-intro-inner', rewriteFragmentLinks(aiHtml));

    out = setElementContentById(out, 'article', 'post-body', rewriteFragmentLinks(bodyHtml), function (open) {
      return setOpeningTagAttr(open, 'data-prerendered', pid);
    });

    return out;
  }

  /* 拿远端树路径 -> blob sha 映射（用于并发冲突预检、安全删除、SHA 去重跳过未变更文件） */
  function fetchRemoteTreeMap(treeSha, repoName) {
    return gh(repoBasePath(repoName) + '/git/trees/' + encodeURIComponent(treeSha) + '?recursive=1')
      .then(function (data) {
        if (data && data.truncated) {
          throw new Error('仓库文件树被 GitHub 截断，已中止写入以防误删。请改用本地脚本提交');
        }
        var map = Object.create(null);
        var list = (data && data.tree) || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i].type === 'blob') map[list[i].path] = list[i].sha;
        }
        return map;
      });
  }

  /* 将 UTF-8 文本树条按批叠加写入 /git/trees（每批 <= 80 项且 <= 3 MB），彻底避免全站重建触发 260 次 /git/blobs 限流 */
  function createTreeStacked(repoBase, baseTreeSha, entries, onProgress) {
    var MAX_ITEMS = 80;
    var MAX_BYTES = 3 * 1024 * 1024;
    var batches = [];
    var cur = [], curBytes = 0;
    entries.forEach(function (ent) {
      var sz = ent.content ? (ent.content.length * 2 + 256) : 256;
      if (cur.length && (cur.length >= MAX_ITEMS || curBytes + sz > MAX_BYTES)) {
        batches.push(cur);
        cur = [];
        curBytes = 0;
      }
      cur.push(ent);
      curBytes += sz;
    });
    if (cur.length) batches.push(cur);

    var p = Promise.resolve(baseTreeSha);
    batches.forEach(function (batch, idx) {
      p = p.then(function (prevTree) {
        if (onProgress) {
          var pct = 0.25 + ((idx + 1) / Math.max(1, batches.length)) * 0.65;
          onProgress('正在打包提交批次 ' + (idx + 1) + ' / ' + batches.length + '…', pct);
        }
        return gh(repoBase + '/git/trees', {
          method: 'POST',
          retryable: true,
          body: { base_tree: prevTree, tree: batch }
        }).then(function (res) { return res.sha; });
      });
    });
    return p;
  }

  /* 收集文章正文/AI总结实际引用到的本地暂存图片（过滤未引用孤立图） */
  function referencedStagedImages(postsList) {
    var staged = state.stagedImages || {};
    var keys = Object.keys(staged);
    if (!keys.length) return [];
    var joined = (postsList || []).map(function (p) {
      return String((p && p.content) || '') + '\n' + String((p && p.ai) || '');
    }).join('\n');
    return keys.filter(function (path) {
      return staged[path] && joined.indexOf(path) !== -1;
    }).map(function (path) {
      return { path: path, b64: staged[path].b64 };
    });
  }

  /* 私有原文库（blog-vault）独立原子提交：专门保存 data/posts.json（+ 可选 data/order.json / data/site.json），
     严格执行远端 posts.json SHA 并发预检，绝不与公开站混淆。 */
  function commitVaultFiles(message, files, opts) {
    opts = opts || {};
    var vRepo = vaultRepoName();
    var vBranch = vaultBranch();
    var repoBase = repoBasePath(vRepo);
    var postsPath = CFG.path || 'data/posts.json';
    var expectedPostsSha = opts.expectedPostsSha;
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    var LARGE_BLOB_THRESHOLD = 128 * 1024;
    var newPostsSha = '';

    return gh(repoBase + '/commits/' + encodeURIComponent(vBranch)).then(function (headCommit) {
      var parentSha = headCommit && headCommit.sha ? headCommit.sha : '';
      var baseTreeSha = headCommit && headCommit.commit && headCommit.commit.tree ? headCommit.commit.tree.sha : '';
      if (!parentSha || !baseTreeSha) throw new Error('无法获取私有原文库最新提交，请刷新后重试');
      return fetchRemoteTreeMap(baseTreeSha, vRepo).then(function (remoteTree) {
        if (expectedPostsSha && remoteTree && remoteTree[postsPath] &&
            remoteTree[postsPath] !== expectedPostsSha) {
          var preConflict = new Error('私有库 posts.json 已被其他设备或脚本更新，已阻止覆盖！请先点「刷新」合并后再保存');
          preConflict.status = 409;
          throw preConflict;
        }
        return Promise.all(files.map(function (f) {
          return gitBlobShaText(f.text).then(function (localSha) {
            if (f.isPosts && localSha) newPostsSha = localSha;
            if (localSha && remoteTree && remoteTree[f.path] === localSha) return null;
            return f;
          });
        })).then(function (arr) {
          var changed = arr.filter(Boolean);
          if (!changed.length) return { unchanged: true, newPostsSha: newPostsSha };
          var large = changed.filter(function (f) { return f.text && f.text.length >= LARGE_BLOB_THRESHOLD; });
          var small = changed.filter(function (f) { return !(f.text && f.text.length >= LARGE_BLOB_THRESHOLD); });
          var blobP = large.length
            ? mapWithConcurrency(large, 4, function (f) {
                return gh(repoBase + '/git/blobs', {
                  method: 'POST',
                  retryable: true,
                  body: { content: f.text, encoding: 'utf-8' }
                }).then(function (res) {
                  return { path: f.path, mode: '100644', type: 'blob', sha: res.sha };
                });
              })
            : Promise.resolve([]);
          return blobP.then(function (largeEntries) {
            var entries = largeEntries.concat(small.map(function (f) {
              return { path: f.path, mode: '100644', type: 'blob', content: f.text };
            }));
            function finishVault(curParent, curTree, retryLeft) {
              return createTreeStacked(repoBase, curTree, entries, null).then(function (newTreeSha) {
                return gh(repoBase + '/git/commits', {
                  method: 'POST',
                  body: { message: message, tree: newTreeSha, parents: [curParent] }
                });
              }).then(function (newCommit) {
                return gh(repoBase + '/git/refs/heads/' + encodeURIComponent(vBranch), {
                  method: 'PATCH',
                  body: { sha: newCommit.sha, force: false }
                }).then(function () {
                  return { unchanged: false, commit: { sha: newCommit.sha }, newPostsSha: newPostsSha };
                });
              }).catch(function (err) {
                var isConflict = err && (err.status === 409 || err.status === 422);
                if (!isConflict || retryLeft <= 0) throw err;
                return delay(450).then(function () {
                  return gh(repoBase + '/commits/' + encodeURIComponent(vBranch));
                }).then(function (lc) {
                  var np = lc && lc.sha;
                  var nt = lc && lc.commit && lc.commit.tree && lc.commit.tree.sha;
                  return fetchRemoteTreeMap(nt, vRepo).then(function (lm) {
                    if (expectedPostsSha && lm && lm[postsPath] && lm[postsPath] !== expectedPostsSha) {
                      var ce = new Error('私有库 posts.json 在别处被修改过，请点「刷新」合并后再保存');
                      ce.status = 409;
                      throw ce;
                    }
                    return finishVault(np, nt, retryLeft - 1);
                  });
                });
              });
            }
            if (onProgress) onProgress('写入私有原文库…', 0.14);
            return finishVault(parentSha, baseTreeSha, 2);
          });
        });
      });
    });
  }

  /* 双仓原子提交（Git Data API）：
     · 私有库（blog-vault）：独占保存完整 data/posts.json（含隐藏文章），隐藏文章单独编辑时仅写私有库、0 次公开提交！
     · 公开库（EverEternity123.github.io）：仅同步公开派生文件 data/index.json + data/search.json
       + data/c/<id>.json + p/<id>.html（同名自动附作者消歧）+ sitemap.xml + feed.xml + feed.json
       + 清洗后的 data/order.json + 正文引用的暂存图片 assets/img/post/*（绝不写入 data/posts.json！） */
  function commitAtomic(message, targetPosts, opts) {
    opts = opts || {};
    var dual = isDualRepo();
    var branch = CFG.branch || 'main';
    var repoBase = repoBasePath(CFG.repo);
    var postsPath = CFG.path || 'data/posts.json';
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    var expectedPostsSha = state.sha;
    var LARGE_BLOB_THRESHOLD = 128 * 1024;

    var sortedAll = state.posts.slice().sort(byDateDesc);
    var pubPosts = sortedAll.filter(function (p) { return !p.hidden; });

    var titleCounts = Object.create(null);
    pubPosts.forEach(function (p) {
      var t = String(p.title || '').trim() || '文章';
      titleCounts[t] = (titleCounts[t] || 0) + 1;
    });

    var postsJson = jsonText(sortedAll);
    var indexJson = jsonText(pubPosts.map(indexRowOf));
    var searchJson = JSON.stringify(pubPosts.map(searchRowOf)) + '\n';
    var sitemapXml = buildSitemapXml(pubPosts);

    var orderSource = opts.orderPayload || state.order || { ids: [], tags: [] };
    var sanitizedOrder = buildSanitizedOrder(orderSource, pubPosts);
    var orderNeedsWrite = Boolean(opts.orderPayload) ||
      JSON.stringify(sanitizedOrder) !== JSON.stringify(state.order || { ids: [], tags: [] });

    var stagedImgs = referencedStagedImages(sortedAll);

    // 双仓且纯隐藏文章编辑（原就是隐藏或新建隐藏，无 order 变更，无图片，非全站重建）：只写私有原文库，0 次公开提交！
    if (dual && opts.hiddenOnly && !opts.rebuildAll && !opts.skipPosts && !orderNeedsWrite && !stagedImgs.length) {
      if (onProgress) onProgress('仅写入私有原文库…', 0.25);
      return commitVaultFiles(message, [{ path: postsPath, text: postsJson, isPosts: true }], {
        expectedPostsSha: expectedPostsSha,
        onProgress: onProgress
      }).then(function (vres) {
        if (vres && vres.newPostsSha) {
          state.sha = vres.newPostsSha;
          cacheSet(CACHE_KEY_POSTS, { sha: state.sha, text: postsJson, ts: Date.now() });
        } else if (vres && !vres.unchanged) {
          state.sha = null;
          cacheDel(CACHE_KEY_POSTS);
        }
        state.posts = applyOrder(state.posts);
        if (onProgress) onProgress('已私密保存！', 1);
        return {
          unchanged: !!(vres && vres.unchanged),
          hiddenOnly: true,
          writtenCount: 1,
          deletedCount: 0,
          commit: vres && vres.commit
        };
      });
    }

    var filesToWrite = [];
    if (!dual && !opts.skipPosts) {
      filesToWrite.push({ path: postsPath, text: postsJson, isPosts: true });
    }
    filesToWrite.push({ path: 'data/index.json', text: indexJson });
    filesToWrite.push({ path: 'data/search.json', text: searchJson });
    filesToWrite.push({ path: 'sitemap.xml', text: sitemapXml });

    if (orderNeedsWrite) {
      filesToWrite.push({
        path: orderPath(),
        text: jsonText(sanitizedOrder),
        isOrder: true
      });
    }

    var postsNeedingStatic = [];
    var delPathsMap = Object.create(null);

    if (opts.rebuildAll) {
      pubPosts.forEach(function (p) {
        filesToWrite.push({ path: 'data/c/' + p.id + '.json', text: jsonText(postBodyOf(p)) });
        postsNeedingStatic.push(p);
      });
    } else if (targetPosts) {
      var list = Array.isArray(targetPosts)
        ? targetPosts
        : [{ post: targetPosts, deleted: !!opts.deleted }];
      list.forEach(function (item) {
        var p = item && item.post ? item.post : item;
        var del = !!(item && item.deleted);
        if (!p || !p.id) return;
        var cPath = 'data/c/' + p.id + '.json';
        var pPath = 'p/' + p.id + '.html';
        if (del || p.hidden) {
          delPathsMap[cPath] = true;
          delPathsMap[pPath] = true;
        } else {
          filesToWrite.push({ path: cPath, text: jsonText(postBodyOf(p)) });
          postsNeedingStatic.push(p);
        }
      });
    }

    // 双仓时若公开库意外残存 data/posts.json，随本次提交一并彻底清除
    if (dual) delPathsMap[postsPath] = true;

    if (onProgress) onProgress(dual ? '同步私有库并校验公开站…' : '校验远端版本…', 0.08);

    // 步骤 1：双仓模式下先安全写入私有原文库（含 SHA 并发防覆盖）
    var vaultDone = false;
    var vaultP = (dual && !opts.skipPosts)
      ? (function () {
          var vFiles = [{ path: postsPath, text: postsJson, isPosts: true }];
          if (orderNeedsWrite) vFiles.push({ path: orderPath(), text: jsonText(sanitizedOrder) });
          return commitVaultFiles(message, vFiles, {
            expectedPostsSha: expectedPostsSha,
            onProgress: onProgress
          }).then(function (vres) {
            vaultDone = true;
            if (vres && vres.newPostsSha) {
              state.sha = vres.newPostsSha;
              cacheSet(CACHE_KEY_POSTS, { sha: state.sha, text: postsJson, ts: Date.now() });
            } else if (vres && !vres.unchanged) {
              state.sha = null;
              cacheDel(CACHE_KEY_POSTS);
            }
            return vres;
          });
        })()
      : Promise.resolve(null);

    return vaultP.then(function () {
      var headCommitP = gh(repoBase + '/commits/' + encodeURIComponent(branch));
      var siteMetaP = (state.site || state.siteMeta)
        ? Promise.resolve(state.site || state.siteMeta)
        : ghRaw(contentsPathOf(sitePath(), CFG.repo), branch)
            .then(function (txt) {
              var obj = JSON.parse(txt);
              state.siteMeta = obj;
              return obj;
            })
            .catch(function () { return null; });

      var parentSha = '';
      var baseTreeSha = '';
      var remoteTree = null;
      var siteData = null;
      var newPostsSha = '';
      var newOrderSha = '';
      var treeEntries = null;

      return Promise.all([headCommitP, siteMetaP]).then(function (pair) {
        var headCommit = pair[0];
        siteData = pair[1];
        parentSha = headCommit && headCommit.sha ? headCommit.sha : '';
        baseTreeSha = headCommit && headCommit.commit && headCommit.commit.tree ? headCommit.commit.tree.sha : '';
        if (!parentSha || !baseTreeSha) {
          throw new Error('无法获取远端最新提交信息，请刷新后重试');
        }
        if (onProgress) onProgress('比对远端文件树…', 0.22);
        return fetchRemoteTreeMap(baseTreeSha, CFG.repo);
      }).then(function (treeMap) {
        remoteTree = treeMap;

        if (!dual && !opts.skipPosts && expectedPostsSha && remoteTree &&
            remoteTree[postsPath] && remoteTree[postsPath] !== expectedPostsSha) {
          var preConflict = new Error('远端 posts.json 已被其他设备或脚本更新，已阻止覆盖！请先点「刷新」合并最新内容后再保存');
          preConflict.status = 409;
          throw preConflict;
        }

        filesToWrite.push({ path: 'feed.xml', text: buildFeedXml(pubPosts, siteData) });
        filesToWrite.push({ path: 'feed.json', text: buildFeedJson(pubPosts, siteData) });

        var tplP = Promise.resolve('');
        if (postsNeedingStatic.length) {
          var remoteTplSha = remoteTree && remoteTree['post.html'];
          if (state.postTpl && state.postTplSha && remoteTplSha && state.postTplSha === remoteTplSha) {
            tplP = Promise.resolve(state.postTpl);
          } else {
            tplP = ghRaw(contentsPathOf('post.html', CFG.repo), branch).then(function (txt) {
              state.postTpl = txt;
              state.postTplSha = remoteTplSha || '';
              return txt;
            }).catch(function () { return ''; });
          }
        }

        return tplP.then(function (tpl) {
          if (postsNeedingStatic.length) {
            if (!tpl || tpl.indexOf('<!-- EE:POST_ID -->') < 0) {
              throw new Error('未能读取到有效的 post.html 模板，已中止本次提交（请检查网络后重试）');
            }
            postsNeedingStatic.forEach(function (p) {
              var tKey = String(p.title || '').trim() || '文章';
              filesToWrite.push({
                path: 'p/' + p.id + '.html',
                text: renderStaticPostHtml(tpl, p, { dupTitle: titleCounts[tKey] > 1 })
              });
            });
          }

          if (opts.rebuildAll && remoteTree) {
            var pubIdSet = Object.create(null);
            pubPosts.forEach(function (p) { pubIdSet[p.id] = true; });
            var allRefsText = opts.cleanOrphanImages
              ? sortedAll.map(function (p) { return (p.content || '') + '\n' + (p.ai || ''); }).join('\n')
              : '';
            Object.keys(remoteTree).forEach(function (path) {
              var mc = path.match(/^data\/c\/(.+)\.json$/);
              if (mc && !pubIdSet[mc[1]]) delPathsMap[path] = true;
              var mp = path.match(/^p\/(.+)\.html$/);
              if (mp && !pubIdSet[mp[1]]) delPathsMap[path] = true;
              if (opts.cleanOrphanImages && path.indexOf(IMG_DIR + '/') === 0) {
                if (allRefsText.indexOf(path) === -1) delPathsMap[path] = true;
              }
            });
          }

          var realDelPaths = Object.keys(delPathsMap).filter(function (dp) {
            return !remoteTree || Boolean(remoteTree[dp]);
          });

          return Promise.all(filesToWrite.map(function (f) {
            return gitBlobShaText(f.text).then(function (localSha) {
              if (f.isPosts && localSha) newPostsSha = localSha;
              if (f.isOrder && localSha) newOrderSha = localSha;
              if (localSha && remoteTree && remoteTree[f.path] === localSha) {
                return null;
              }
              return f;
            });
          })).then(function (arr) {
            var changedFiles = arr.filter(Boolean);
            if (!changedFiles.length && !realDelPaths.length && !stagedImgs.length) {
              return { unchanged: true };
            }

            var largeFiles = [];
            var smallFiles = [];
            changedFiles.forEach(function (f) {
              if (f.text && f.text.length >= LARGE_BLOB_THRESHOLD) largeFiles.push(f);
              else smallFiles.push(f);
            });

            var uploadJobs = largeFiles.map(function (f) {
              return { path: f.path, content: f.text, encoding: 'utf-8' };
            }).concat(stagedImgs.map(function (img) {
              return { path: img.path, content: img.b64, encoding: 'base64' };
            }));

            var blobUploadP = Promise.resolve([]);
            if (uploadJobs.length) {
              var doneBlobs = 0;
              if (onProgress) onProgress('并发上传数据与图片 (0/' + uploadJobs.length + ')…', 0.28);
              blobUploadP = mapWithConcurrency(uploadJobs, 4, function (job) {
                return gh(repoBase + '/git/blobs', {
                  method: 'POST',
                  retryable: true,
                  body: { content: job.content, encoding: job.encoding }
                }).then(function (res) {
                  doneBlobs++;
                  if (onProgress) {
                    var pct = 0.28 + (doneBlobs / uploadJobs.length) * 0.42;
                    onProgress('并发上传数据与图片 (' + doneBlobs + '/' + uploadJobs.length + ')…', pct);
                  }
                  return { path: job.path, mode: '100644', type: 'blob', sha: res.sha };
                });
              });
            }

            return blobUploadP.then(function (blobEntries) {
              treeEntries = blobEntries.concat(smallFiles.map(function (f) {
                return { path: f.path, mode: '100644', type: 'blob', content: f.text };
              }));
              realDelPaths.forEach(function (dp) {
                treeEntries.push({ path: dp, mode: '100644', type: 'blob', sha: null });
              });
              return {
                unchanged: false,
                writtenCount: changedFiles.length + stagedImgs.length,
                deletedCount: realDelPaths.length,
                imageCount: stagedImgs.length
              };
            });
          });
        });
      }).then(function (prep) {
        if (prep.unchanged) {
          state.posts = applyOrder(state.posts);
          return prep;
        }

        function finalizeCommit(curParentSha, curBaseTree, retryLeft) {
          return createTreeStacked(repoBase, curBaseTree, treeEntries, onProgress)
            .then(function (newTreeSha) {
              if (onProgress) onProgress('生成公开站原子提交…', 0.90);
              return gh(repoBase + '/git/commits', {
                method: 'POST',
                body: { message: message, tree: newTreeSha, parents: [curParentSha] }
              });
            }).then(function (newCommit) {
              if (onProgress) onProgress('同步公开站分支…', 0.96);
              return gh(repoBase + '/git/refs/heads/' + encodeURIComponent(branch), {
                method: 'PATCH',
                body: { sha: newCommit.sha, force: false }
              }).then(function () {
                if (onProgress) onProgress('发布完成！', 1);
                if (!dual && !opts.skipPosts) {
                  if (newPostsSha) {
                    state.sha = newPostsSha;
                    cacheSet(CACHE_KEY_POSTS, { sha: state.sha, text: postsJson, ts: Date.now() });
                  } else {
                    state.sha = null;
                    cacheDel(CACHE_KEY_POSTS);
                  }
                }
                if (orderNeedsWrite) {
                  state.order = sanitizedOrder;
                  if (newOrderSha) state.orderSha = newOrderSha;
                }
                stagedImgs.forEach(function (img) {
                  if (state.stagedImages) delete state.stagedImages[img.path];
                });
                updateStagedImagesHint();
                state.posts = applyOrder(state.posts);
                notifySiteSync();
                return {
                  unchanged: false,
                  writtenCount: prep.writtenCount,
                  deletedCount: prep.deletedCount,
                  imageCount: prep.imageCount || 0,
                  commit: { sha: newCommit.sha }
                };
              });
            }).catch(function (err) {
              var isConflict = err && (err.status === 409 || err.status === 422);
              if (!isConflict || retryLeft <= 0) throw err;
              return delay(450).then(function () {
                return gh(repoBase + '/commits/' + encodeURIComponent(branch));
              }).then(function (latestCommit) {
                var nextParent = latestCommit && latestCommit.sha;
                var nextTree = latestCommit && latestCommit.commit && latestCommit.commit.tree && latestCommit.commit.tree.sha;
                return fetchRemoteTreeMap(nextTree, CFG.repo).then(function (latestMap) {
                  if (!dual && !opts.skipPosts && expectedPostsSha && latestMap &&
                      latestMap[postsPath] && latestMap[postsPath] !== expectedPostsSha) {
                    var conflictErr = new Error('远端 posts.json 在别处被修改过了，请先点「刷新」合并最新内容后再保存');
                    conflictErr.status = 409;
                    throw conflictErr;
                  }
                  return finalizeCommit(nextParent, nextTree, retryLeft - 1);
                });
              });
            });
        }

        return finalizeCommit(parentSha, baseTreeSha, 2);
      }).catch(function (pubErr) {
        if (vaultDone) {
          pubErr.vaultSaved = true;
          pubErr.message = '私有原文库已安全保存，但公开站同步失败（' + pubErr.message + '）。点「一键重建全站静态页与索引」即可补齐公开页';
        }
        throw pubErr;
      });
    });
  }

  /* 只写 data/order.json（仅当只调整顺序、未改动任何文章内容/标签/隐藏状态时使用，严格排除隐藏文章） */
  function commitOrder(message, ids, tags) {
    var pubPosts = state.posts.filter(function (p) { return !p.hidden; });
    var payload = buildSanitizedOrder({ ids: ids, tags: tags || [] }, pubPosts);
    var orderText = jsonText(payload);
    var body = {
      message: message,
      content: b64encode(orderText),
      branch: CFG.branch || 'main'
    };
    if (state.orderSha) body.sha = state.orderSha;

    return gh(contentsPathOf(orderPath(), CFG.repo), { method: 'PUT', body: body })
      .then(function (data) {
        if (data && data.content && data.content.sha) state.orderSha = data.content.sha;
        state.order = payload;
        notifySiteSync();
        if (isDualRepo()) {
          return commitVaultFiles(message, [{ path: orderPath(), text: orderText }], {}).catch(function () {});
        }
      });
  }

  /* ======================================================================
     一键重建全站静态页与索引
     ====================================================================== */

  function setRebuildProgress(text, pct) {
    var box = $('#rebuild-prog');
    if (!box) return;
    box.hidden = false;
    var fill = $('#rebuild-prog-fill');
    var label = $('#rebuild-prog-text');
    var known = typeof pct === 'number' && pct >= 0;
    box.classList.toggle('is-indet', !known);
    if (known && fill) fill.style.width = Math.round(Math.min(1, pct) * 100) + '%';
    if (label) label.textContent = text || '';
  }

  function clearRebuildProgress() {
    var box = $('#rebuild-prog');
    if (!box) return;
    box.hidden = true;
    box.classList.remove('is-indet');
    var fill = $('#rebuild-prog-fill');
    if (fill) fill.style.width = '0';
  }

  function doRebuildSite() {
    if (!guardBatch()) return;
    var pubCount = state.posts.filter(function (p) { return !p.hidden; }).length;
    if (!confirm(
      '确定要一键重建全站静态页与索引吗？\n\n' +
      '将在一次原子提交中：\n' +
      '· 重新生成全部 ' + pubCount + ' 篇公开文章的 p/<id>.html 与 data/c/<id>.json\n' +
      '· 重建 data/index.json、data/search.json、feed.xml、feed.json、sitemap.xml\n' +
      '· 自动清理隐藏或已删除文章的残留文件（未变更文件会自动跳过）'
    )) return;
    var cleanOrphanImages = confirm('是否顺带清理 assets/img/post/ 中不再被任何文章（含隐藏文章）引用的孤立图片？\n（点「取消」仅重建页面与索引，不删任何图片）');

    var btn = $('#btn-rebuild');
    btn.disabled = true;
    btn.textContent = '重建中…';
    setRebuildProgress('准备重建全站静态页与索引…');

    commitAtomic('重建全站静态页与索引', null, {
      rebuildAll: true,
      skipPosts: true,
      cleanOrphanImages: cleanOrphanImages,
      onProgress: function (msg, pct) { setRebuildProgress(msg, pct); }
    }).then(function (res) {
      if (res && res.unchanged) {
        toast('全站静态页与索引已是最新，无需重复提交');
      } else {
        var sha = res && res.commit && res.commit.sha ? res.commit.sha.slice(0, 7) : '';
        var detail = '更新 ' + (res.writtenCount || 0) + ' 个文件' +
                     (res.deletedCount ? '，清理 ' + res.deletedCount + ' 个残留' : '');
        toast('全站重建完成' + (sha ? '（' + sha + '）' : '') + '：' + detail);
      }
    }).catch(function (err) {
      toast('全站重建失败：' + err.message, true);
    }).then(function () {
      clearRebuildProgress();
      btn.disabled = false;
      btn.textContent = '一键重建全站静态页与索引';
    });
  }

  /* ======================================================================
     连接 / 断开
     ====================================================================== */

  function renderRepoInfo() {
    var el = $('#repo-info');
    var configured = !!(CFG.owner && CFG.repo);

    if (!configured) {
      el.innerHTML = '<span class="repo-name"><span class="repo-bad">●</span><span>还没配置仓库</span></span>';
      $('#config-missing').hidden = false;
      $('#token-form').hidden = true;
      return;
    }
    var metaText = isDualRepo()
      ? ('公开站 ' + (CFG.branch || 'main') + ' · 私有原文库 ' + vaultRepoName() + '（物理隔离）')
      : ((CFG.branch || 'main') + ' · ' + (CFG.path || 'data/posts.json'));
    el.innerHTML =
      '<span class="repo-name"><span class="repo-ok">●</span><span>' + esc(CFG.owner + '/' + CFG.repo) + '</span></span>' +
      '<span class="repo-meta">' + esc(metaText) + '</span>';
    $('#config-missing').hidden = true;
    $('#token-form').hidden = false;
  }

  function getSavedToken() {
    var s = '';
    try { s = sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) {}
    if (s) {
      state.tokenSessionOnly = true;
      return s;
    }
    try { s = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) {}
    state.tokenSessionOnly = false;
    return s;
  }

  function setToken(t, sessionOnly) {
    state.token = t || '';
    if (typeof sessionOnly === 'boolean') state.tokenSessionOnly = sessionOnly;
    try {
      if (!t) {
        localStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(TOKEN_KEY);
      } else if (state.tokenSessionOnly) {
        sessionStorage.setItem(TOKEN_KEY, t);
        localStorage.removeItem(TOKEN_KEY);
      } else {
        localStorage.setItem(TOKEN_KEY, t);
        sessionStorage.removeItem(TOKEN_KEY);
      }
    } catch (e) {}
  }

  function renderConnect() {
    var authorEl = $('#f-author');
    if (authorEl) authorEl.placeholder = '留空 = ' + defaultAuthor();
  }

  function loginProgress(stage, pct) {
    var box = $('#login-prog');
    if (!box) return;
    box.hidden = false;
    var fill = $('#login-prog-fill');
    var text = $('#login-prog-text');
    var known = typeof pct === 'number' && pct >= 0;
    box.classList.toggle('is-indet', !known);
    if (known && fill) fill.style.width = Math.round(Math.min(1, pct) * 100) + '%';
    if (text) text.textContent = stage || '';
  }

  function loginProgressDone() {
    var box = $('#login-prog');
    if (!box) return;
    box.hidden = true;
    box.classList.remove('is-indet');
    var fill = $('#login-prog-fill');
    if (fill) fill.style.width = '0';
  }

  function onLoginProgress(p) {
    if (p === 'check') loginProgress('正在检查文章有没有更新…');
    else if (p === 'fallback') loginProgress('正在从 GitHub 取数据…（较慢）');
    else if (p === 'parse') loginProgress('正在整理文章列表…');
    else if (typeof p === 'number') {
      loginProgress('正在下载文章数据… ' + Math.round(Math.max(0, Math.min(1, p)) * 100) + '%', p);
    }
  }

  function warmCommitAssets() {
    if (!/^https?:$/.test(location.protocol)) return;
    if (!state.postTpl) {
      fetch('post.html').then(function (r) { return r.ok ? r.text() : ''; }).then(function (txt) {
        if (!txt || txt.indexOf('<!-- EE:POST_ID -->') < 0) return;
        return gitBlobShaText(txt).then(function (sha) {
          if (sha && !state.postTpl) {
            state.postTpl = txt;
            state.postTplSha = sha;
          }
        });
      }).catch(function () {});
    }
    if (!state.site && !state.siteMeta) {
      fetch(sitePath()).then(function (r) { return r.ok ? r.json() : null; }).then(function (obj) {
        if (obj && typeof obj === 'object' && !state.siteMeta) state.siteMeta = obj;
      }).catch(function () {});
    }
  }

  function connect(token, onProgress, sessionOnly) {
    state.token = token;
    if (typeof sessionOnly === 'boolean') state.tokenSessionOnly = sessionOnly;
    tokenExpChecked = false;
    var userP = gh('/user').then(function (me) { state.user = me.login; });
    var repoP = gh(repoBasePath(CFG.repo)).then(function (repo) {
      if (repo && repo.permissions && repo.permissions.push === false) {
        var pe = new Error('令牌缺少公开博客仓库 ' + CFG.repo + ' 的写入权限：请把 Contents 设为 Read and write');
        pe.missingPushPerm = true;
        throw pe;
      }
    });
    var vaultP = isDualRepo()
      ? gh(vaultBasePath()).then(function (vrepo) {
          if (vrepo && vrepo.permissions && vrepo.permissions.push === false) {
            var ve = new Error('令牌缺少私有原文库 ' + vaultRepoName() + ' 的写入权限：请勾选该仓库并把 Contents 设为 Read and write');
            ve.missingPushPerm = true;
            throw ve;
          }
          if (vrepo && vrepo.private === false) {
            toast('警告：私有原文库 ' + vaultRepoName() + ' 当前为公开状态，建议立刻改为 Private', true);
          }
        }).catch(function (err) {
          if (err && err.status === 404) {
            var ne = new Error('令牌无权访问私有原文库 ' + CFG.owner + '/' + vaultRepoName() + '：请在 GitHub 令牌设置中同时勾选 ' + vaultRepoName() + ' 并授予 Contents 读写权限');
            ne.missingPushPerm = true;
            throw ne;
          }
          throw err;
        })
      : Promise.resolve();
    var postsP = vaultP.then(function () { return loadPosts({ onProgress: onProgress }); });
    return Promise.all([userP, repoP, postsP]).then(function () {
      setToken(token, state.tokenSessionOnly);
      $('#f-token').value = '';
      renderList();
      show('list');
      warmCommitAssets();
      toast('已连接 ' + CFG.owner + '/' + CFG.repo +
            (isDualRepo() ? (' + 私有库 ' + vaultRepoName()) : '') +
            (state.tokenSessionOnly ? '（仅本次会话）' : '') +
            (state.cacheHit ? '（远端没变，用的是本机缓存）' : ''));
    });
  }

  function disconnect() {
    clearTimeout(draftTimer);
    clearTimeout(previewTimer);
    revokeUploadedPreviews();
    cacheDel(CACHE_KEY_POSTS);
    setToken('', false);
    tokenExpChecked = false;
    var expBanner = $('#token-exp-banner');
    if (expBanner) { expBanner.hidden = true; expBanner.textContent = ''; }
    state.user = '';
    state.sha = null;
    state.posts = [];
    state.editing = null;
    state.original = null;
    state.newDraftSlot = '';
    state.openedDraftKey = '';
    state.prevAiSnapshot = '';
    state.stagedImages = Object.create(null);
    state.filterTag = '';
    state.statusFilter = 'all';
    state.sortBy = 'default';
    state.q = '';
    state.previewId = '';
    state.site = null;
    state.siteSha = null;
    state.siteMeta = null;
    state.postTpl = '';
    state.postTplSha = '';
    state.order = { ids: [], tags: [] };
    state.orderSha = null;
    state.tagOrder = [];
    state.batch = false;
    state.batchBaseline = null;
    state.batchBaselineTags = [];
    state.batchSnapshot = null;
    state.tagEdit = null;
    $('#f-token').value = '';
    var sb = $('#admin-search');
    if (sb) { sb.value = ''; sb.__eeLastQ = null; }
    var sc = $('#btn-search-clear');
    if (sc) sc.hidden = true;
    renderConnect();
    show('connect');
  }

  /* ======================================================================
     文章列表（3/2/1 列 FLIP 布局 + 搜索 + 标签筛选 + 就地预览）
     ====================================================================== */

  function tagStats(posts) {
    var count = Object.create(null);
    var order = [];
    posts.forEach(function (p) {
      (p.tags || []).forEach(function (t) {
        var k = String(t).trim();
        if (!k) return;
        if (count[k] === undefined) { count[k] = 0; order.push(k); }
        count[k]++;
      });
    });
    return { list: order, count: count };
  }

  function matchQuery(p, q) {
    if (!q) return true;
    var terms = q.split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    var hay = [p.id || '', p.title || '', p.lede || '', (p.tags || []).join(' '),
               p.author || '', p.ai || '', p.content || '']
                .join(' ').toLowerCase();
    for (var i = 0; i < terms.length; i++) {
      if (hay.indexOf(terms[i]) === -1) return false;
    }
    return true;
  }

  function draftIdSet() {
    var set = Object.create(null);
    listDrafts().forEach(function (d) {
      if (d.post && d.post.id) set[d.post.id] = true;
    });
    return set;
  }

  function updateDraftBadge() {
    var badge = $('#draft-count-badge');
    if (!badge) return;
    var n = listDrafts().length;
    badge.textContent = String(n);
    badge.hidden = n === 0;
  }

  function visiblePosts() {
    var q = state.q;
    var st = state.batch ? 'all' : (state.statusFilter || 'all');
    var dSet = st === 'draft' ? draftIdSet() : null;
    var defAuth = defaultAuthor();
    var filtered = state.posts.filter(function (p) {
      if (state.filterTag && (p.tags || []).indexOf(state.filterTag) === -1) return false;
      if (st === 'public' && p.hidden === true) return false;
      if (st === 'hidden' && p.hidden !== true) return false;
      if (st === 'original' && p.author && p.author !== defAuth) return false;
      if (st === 'draft' && (!dSet || !dSet[p.id])) return false;
      if (st === 'no-lede' && String(p.lede || '').trim()) return false;
      if (st === 'no-ai' && String(p.ai || '').trim()) return false;
      return matchQuery(p, q);
    });
    var sort = state.batch ? 'default' : (state.sortBy || 'default');
    if (sort === 'date') {
      return filtered.slice().sort(byDateDesc);
    }
    if (sort === 'score') {
      return filtered.slice().sort(function (a, b) {
        var sa = typeof a.score === 'number' ? a.score : -1;
        var sb = typeof b.score === 'number' ? b.score : -1;
        return sb !== sa ? (sb - sa) : byDateDesc(a, b);
      });
    }
    if (sort === 'words') {
      return filtered.slice().sort(function (a, b) {
        var wa = MD.charCount(a.content || '');
        var wb = MD.charCount(b.content || '');
        return wb !== wa ? (wb - wa) : byDateDesc(a, b);
      });
    }
    return filtered;
  }

  function renderTagbar() {
    var bar = $('#admin-tagbar');
    if (!bar) return;

    var st = tagStats(state.posts);
    if (state.filterTag && st.list.indexOf(state.filterTag) === -1) state.filterTag = '';

    if (!st.list.length) { bar.innerHTML = ''; bar.hidden = true; return; }

    var html = '<button class="tag-btn' + (state.filterTag ? '' : ' on') +
               '" type="button" data-tag="">全部<span class="count">' + state.posts.length + '</span></button>';
    tagOrderList().forEach(function (t) {
      html += '<button class="tag-btn' + (state.filterTag === t ? ' on' : '') +
              '" type="button" data-tag="' + esc(t) + '">' + esc(t) +
              '<span class="count">' + st.count[t] + '</span></button>';
    });
    bar.innerHTML = html;
    bar.hidden = false;
  }

  function moveAdminThumb(sw) {
    if (!sw) return;
    var thumb = sw.querySelector('.vs-thumb');
    var active = sw.querySelector('button.on');
    if (!thumb || !active) return;
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.transform = 'translate3d(' + active.offsetLeft + 'px, 0, 0)';
  }

  function replayAdminAnim(el, cls) {
    if (!el) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  function setPopoverMenuOpen(menu, btn, open) {
    if (!menu) return;
    if (menu._closeTimer) {
      clearTimeout(menu._closeTimer);
      menu._closeTimer = null;
    }
    if (open) {
      menu.hidden = false;
      menu.classList.remove('is-closing');
      if (btn) btn.setAttribute('aria-expanded', 'true');
      void menu.offsetWidth;
      requestAnimationFrame(function () {
        if (!menu.hidden && !menu.classList.contains('is-closing')) menu.classList.add('is-open');
      });
    } else {
      if (btn) btn.setAttribute('aria-expanded', 'false');
      if (menu.hidden) return;
      menu.classList.remove('is-open');
      menu.classList.add('is-closing');
      menu._closeTimer = setTimeout(function () {
        menu._closeTimer = null;
        menu.hidden = true;
        menu.classList.remove('is-closing');
      }, 180);
    }
  }

  function applyAdminView(ul, mode, animate) {
    if (!ul) return;
    if (mode !== 'grid2' && mode !== 'list') mode = 'grid3';
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var first = null;
    if (animate && !reduced) {
      first = new Map();
      var items = ul.querySelectorAll('li[data-id]');
      for (var i = 0; i < Math.min(items.length, 40); i++) {
        var r = items[i].getBoundingClientRect();
        if (r.width && r.height && r.bottom > -120 && r.top < window.innerHeight + 240) {
          first.set(items[i], r);
        }
      }
    }
    ul.setAttribute('data-view', mode);
    if (first && first.size) {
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
      if (animItems.length) {
        clearTimeout(applyAdminView._ft);
        animItems.forEach(function (it) {
          it.el.style.transition = 'none';
          it.el.style.transformOrigin = 'top left';
          it.el.style.transform = 'translate3d(' + it.dx + 'px,' + it.dy + 'px,0) scale(' + it.sx + ',' + it.sy + ')';
        });
        void ul.offsetHeight;
        animItems.forEach(function (it) {
          it.el.style.transition = 'transform .44s cubic-bezier(.22, 1, .36, 1)';
          it.el.style.transform = 'translate3d(0,0,0) scale(1,1)';
        });
        applyAdminView._ft = setTimeout(function () {
          animItems.forEach(function (it) {
            it.el.style.transition = '';
            it.el.style.transform = '';
            it.el.style.transformOrigin = '';
          });
        }, 480);
      }
    }
    var sw = $('#ee-admin-view-switch');
    if (sw) {
      Array.prototype.forEach.call(sw.querySelectorAll('button[data-view]'), function (b) {
        var on = b.getAttribute('data-view') === mode;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      moveAdminThumb(sw);
    }
  }

  function mountAdminViewSwitch(ul, batch) {
    var sw = $('#ee-admin-view-switch');
    if (!sw && ul && ul.parentNode) {
      var bar = document.createElement('div');
      bar.className = 'admin-view-bar';
      sw = document.createElement('div');
      sw.id = 'ee-admin-view-switch';
      sw.className = 'view-switch';
      sw.setAttribute('role', 'group');
      sw.setAttribute('aria-label', '切换文章列表布局');
      sw.innerHTML =
        '<span class="vs-thumb" aria-hidden="true"></span>' +
        '<button type="button" data-view="grid3" title="三列网格">三列</button>' +
        '<button type="button" data-view="grid2" title="两列网格">两列</button>' +
        '<button type="button" data-view="list" title="单列列表">列表</button>';
      sw.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('button[data-view]') : null;
        if (!btn) return;
        var mode = btn.getAttribute('data-view');
        try { localStorage.setItem(ADMIN_VIEW_KEY, mode); } catch (err) {}
        applyAdminView($('#list'), mode, true);
      });
      bar.appendChild(sw);
      ul.parentNode.insertBefore(bar, ul);
      window.addEventListener('resize', function () { moveAdminThumb(sw); }, { passive: true });
    }
    if (sw && sw.parentNode) sw.parentNode.hidden = !!batch;
    if (batch) {
      ul.setAttribute('data-view', 'list');
    } else {
      var saved = window.innerWidth <= 520 ? 'grid2' : 'grid3';
      try { saved = localStorage.getItem(ADMIN_VIEW_KEY) || saved; } catch (e) {}
      applyAdminView(ul, saved, false);
    }
  }

  function togglePreviewSmooth(id) {
    var ul = $('#list');
    if (!ul) return;
    var prevId = state.previewId;
    state.previewId = (state.previewId === id) ? '' : id;
    var nextId = state.previewId;

    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var first = new Map();
    if (!reduced) {
      var rows = ul.querySelectorAll('li[data-id]');
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i].getBoundingClientRect();
        if (r.width && r.height && r.bottom > -160 && r.top < window.innerHeight + 280) {
          first.set(rows[i], r);
        }
      }
    }

    function runFlip() {
      if (reduced || !first.size) return;
      first.forEach(function (fr, el) {
        var lr = el.getBoundingClientRect();
        var dx = fr.left - lr.left;
        var dy = fr.top - lr.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        el.style.transition = 'none';
        el.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)';
        el.offsetHeight;
        el.style.transition = 'transform .42s cubic-bezier(.22, 1, .36, 1)';
        el.style.transform = 'translate3d(0,0,0)';
        setTimeout(function () {
          el.style.transition = '';
          el.style.transform = '';
        }, 450);
      });
    }

    function findRow(targetId) {
      var rows = ul.querySelectorAll('li[data-id]');
      for (var j = 0; j < rows.length; j++) {
        if (rows[j].getAttribute('data-id') === targetId) return rows[j];
      }
      return null;
    }

    if (prevId) {
      var oldLi = findRow(prevId);
      if (oldLi) {
        var oldBtn = oldLi.querySelector('button[data-act="preview"]');
        if (oldBtn) { oldBtn.classList.remove('on'); oldBtn.textContent = '预览'; }
        var oldPv = oldLi.querySelector('.row-preview');
        if (oldPv && !reduced && !nextId) {
          // 单独收起预览时平滑收缩高度与透明度，再移除节点并执行 FLIP 复位
          oldPv.classList.add('is-collapsing');
          oldPv.style.maxHeight = oldPv.offsetHeight + 'px';
          oldPv.style.opacity = '1';
          void oldPv.offsetHeight;
          oldPv.style.maxHeight = '0px';
          oldPv.style.opacity = '0';
          oldPv.style.marginTop = '0px';
          oldPv.style.paddingTop = '0px';
          oldPv.style.paddingBottom = '0px';
          setTimeout(function () {
            if (oldPv.parentNode) oldPv.remove();
            if (state.previewId !== prevId) oldLi.classList.remove('has-preview');
          }, 300);
          return;
        }
        oldLi.classList.remove('has-preview');
        if (oldPv) oldPv.remove();
      }
    }

    if (nextId) {
      var newLi = findRow(nextId);
      var post = null;
      for (var k = 0; k < state.posts.length; k++) {
        if (state.posts[k].id === nextId) { post = state.posts[k]; break; }
      }
      if (newLi && post) {
        var stalePv = newLi.querySelector('.row-preview');
        if (stalePv) stalePv.remove();
        newLi.classList.add('has-preview');
        var newBtn = newLi.querySelector('button[data-act="preview"]');
        if (newBtn) { newBtn.classList.add('on'); newBtn.textContent = '收起'; }
        var pv = document.createElement('div');
        pv.className = 'row-preview is-expanding';
        pv.innerHTML =
          '<div class="row-preview-inner post-body">' +
            (post.content ? MD.render(post.content)
                          : '<p class="row-preview-empty">（这篇还没有正文）</p>') +
          '</div>';
        newLi.appendChild(pv);
        safeRenderMath(pv);
        if (!reduced) {
          pv.style.maxHeight = '0px';
          pv.style.opacity = '0';
          pv.offsetHeight;
          var targetH = Math.min(pv.scrollHeight + 16, Math.round(window.innerHeight * 0.6));
          pv.style.maxHeight = targetH + 'px';
          pv.style.opacity = '1';
          setTimeout(function () {
            pv.classList.remove('is-expanding');
            pv.style.maxHeight = '';
            pv.style.opacity = '';
          }, 380);
        }
      }
    }

    runFlip();
  }

  function renderList() {
    var ul = $('#list');
    var batch = state.batch === true;

    if (batch) {
      state.filterTag = '';
      state.statusFilter = 'all';
      state.sortBy = 'default';
      state.q = '';
      var sb = $('#admin-search');
      if (sb) { sb.value = ''; sb.__eeLastQ = null; }
      var sc = $('#btn-search-clear');
      if (sc) sc.hidden = true;
    }
    updateDraftBadge();
    renderTagbar();
    var tagbarEl = $('#admin-tagbar');
    if (tagbarEl && batch) tagbarEl.hidden = true;

    var filterBar = $('#admin-list-filters');
    if (filterBar) {
      Array.prototype.forEach.call(filterBar.querySelectorAll('.filter-pill[data-status]'), function (b) {
        var on = b.getAttribute('data-status') === (state.statusFilter || 'all');
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      Array.prototype.forEach.call(filterBar.querySelectorAll('.sort-pill[data-sort]'), function (b) {
        var on = b.getAttribute('data-sort') === (state.sortBy || 'default');
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }

    var shown = visiblePosts();
    var narrowed = state.filterTag || state.q || (state.statusFilter && state.statusFilter !== 'all');
    $('#count-pill').textContent = narrowed
      ? shown.length + ' / ' + state.posts.length + ' 篇'
      : state.posts.length + ' 篇';

    var empty = $('#list-empty');
    empty.hidden = shown.length > 0;
    empty.textContent = batch
      ? '还没有文章，没什么可编辑的。'
      : (state.q
          ? '没有匹配「' + state.q + '」的文章。'
          : (state.statusFilter && state.statusFilter !== 'all'
              ? '当前筛选条件下没有文章。'
              : (state.filterTag
                  ? '没有「' + state.filterTag + '」标签的文章。'
                  : '还没有文章，点右上角开始写第一篇。')));

    $('#repo-strip').innerHTML =
      '<span class="repo-name"><span class="repo-ok">●</span><span>' +
      esc(CFG.owner + '/' + CFG.repo) +
      (isDualRepo() ? (' · 私有库 ' + esc(vaultRepoName())) : '') +
      '</span></span>' +
      '<span class="repo-meta">' + esc(CFG.branch || 'main') +
      (state.user ? ' · 已连接 ' + esc(state.user) : '') + '</span>';

    document.body.classList.toggle('ee-batch', batch);
    mountAdminViewSwitch(ul, batch);

    var batchBar = $('#batch-bar');
    if (batchBar) batchBar.hidden = !batch;
    var btnBatch = $('#btn-batch');
    if (btnBatch) {
      btnBatch.textContent = batch ? '退出批量编辑' : '批量编辑文章';
      btnBatch.classList.toggle('on', batch);
    }

    ul.innerHTML = shown.map(function (p, i) {
      var isHidden = p.hidden === true;
      var isOrig = !p.author || p.author === defaultAuthor();
      var author = !isOrig
        ? '<span class="pill pill-author">' + esc(p.author) + '</span>'
        : '<span class="pill pill-original">原创</span>';
      var hiddenPill = isHidden ? '<span class="pill pill-hidden">已隐藏</span>' : '';
      var scorePill = typeof p.score === 'number'
        ? '<span class="pill pill-score" title="值得阅读程度（满分 100）">评分 ' + p.score + '</span>'
        : '';
      var metaStart = '<div class="meta"><span>' + esc(fmtDate(p.date)) + '</span>' + hiddenPill;

      var inner;
      if (!batch) {
        var tags = (p.tags || []).map(function (t) {
          return '<span class="pill">' + esc(t) + '</span>';
        }).join(' ');
        var liveLink = isHidden ? '' :
          '<a class="btn btn-live-link" href="p/' + esc(encodeURIComponent(p.id)) + '.html"' +
            ' target="_blank" rel="noopener noreferrer" title="新窗口打开线上文章页" aria-label="打开线上文章页">↗</a>';
        inner =
          '<div class="info">' +
            '<div class="ttl">' + esc(p.title) + '</div>' +
            metaStart + author + tags + scorePill + '</div>' +
          '</div>' +
          '<div class="ops">' +
            liveLink +
            '<button class="btn' + (state.previewId === p.id ? ' on' : '') + '" type="button"' +
              ' data-act="preview" title="就地看一眼正文（再点一次收起）">' +
              (state.previewId === p.id ? '收起' : '预览') + '</button>' +
            '<button class="btn" type="button" data-act="edit">编辑</button>' +
            '<button class="btn btn-danger" type="button" data-act="del">删除</button>' +
          '</div>';
      } else {
        var chips = (p.tags || []).map(function (t) {
          return '<span class="tag-chip">' + esc(t) +
            '<button class="chip-x" type="button" data-act="rmtag" data-tag="' + esc(t) + '"' +
            ' title="删掉这个标签" aria-label="删掉标签 ' + esc(t) + '">×</button>' +
            '</span>';
        }).join('');
        inner =
          '<div class="info">' +
            '<div class="ttl-row">' +
              '<div class="ttl">' + esc(p.title) + '</div>' +
              '<button class="btn btn-toggle' + (isHidden ? ' on' : '') + '" type="button"' +
                ' data-act="toggle-hidden" title="切换这篇是公开还是隐藏">' +
                (isHidden ? '已隐藏' : '隐藏') + '</button>' +
            '</div>' +
            metaStart + author + scorePill +
              '<div class="ops">' +
                '<button class="btn btn-move" type="button" data-act="top"' +
                  (i === 0 ? ' disabled' : '') + ' title="移到最前">置顶</button>' +
                '<button class="btn btn-move" type="button" data-act="up"' +
                  (i === 0 ? ' disabled' : '') + ' title="上移一位">↑</button>' +
                '<button class="btn btn-move" type="button" data-act="down"' +
                  (i === shown.length - 1 ? ' disabled' : '') + ' title="下移一位">↓</button>' +
              '</div>' +
            '</div>' +
            '<div class="row-tags">' + chips +
              '<input class="row-tag-input" type="text" maxlength="' + MAX_TAG_LEN + '"' +
              ' placeholder="＋ 标签" aria-label="给这篇加标签">' +
            '</div>' +
          '</div>';
      }

      var previewBlock = (!batch && state.previewId === p.id)
        ? '<div class="row-preview">' +
            '<div class="row-preview-inner post-body">' +
              (p.content ? MD.render(p.content)
                         : '<p class="row-preview-empty">（这篇还没有正文）</p>') +
            '</div>' +
          '</div>'
        : '';

      var liCls = [];
      if (isHidden) liCls.push('is-hidden');
      if (previewBlock) liCls.push('has-preview');

      return '' +
        '<li data-id="' + esc(p.id) + '"' +
            (liCls.length ? ' class="' + liCls.join(' ') + '"' : '') + '>' +
          (batch
            ? '<span class="ord" title="按住拖动" aria-label="拖动排序">' + (i + 1) + '</span>'
            : '') +
          inner +
          previewBlock +
        '</li>';
    }).join('');

    if (!batch && state.previewId) {
      var openPv = ul.querySelector('.row-preview');
      if (openPv) safeRenderMath(openPv);
    }

    renderBatchSummary();
  }

  /* ======================================================================
     批量编辑：排序 + 改标签 + 隐藏（全部统一走一次原子提交）
     ====================================================================== */

  function batchChanges() {
    var snap = state.batchSnapshot;
    if (!snap) return { order: false, tagOrder: false, tags: [], hidden: [] };

    var before = {};
    snap.forEach(function (p) { before[p.id] = p; });
    var beforeOrder = snap.map(function (p) { return p.id; });

    var tags = [], hidden = [];
    state.posts.forEach(function (p) {
      var was = before[p.id];
      if (!was) return;
      if ((p.tags || []).join('\u0000') !== (was.tags || []).join('\u0000')) tags.push(p.id);
      if ((p.hidden === true) !== (was.hidden === true)) hidden.push(p.id);
    });

    return {
      order: currentIds().join('\u0000') !== beforeOrder.join('\u0000'),
      tagOrder: tagOrderDirty(),
      tags: tags,
      hidden: hidden
    };
  }

  function renderBatchSummary() {
    var box = $('#batch-summary');
    if (!box) return;
    if (state.batch !== true) { box.hidden = true; return; }

    var c = batchChanges();
    var parts = [];
    if (c.order) parts.push('顺序有调整');
    if (c.tagOrder) parts.push('标签顺序有调整');
    if (c.tags.length) parts.push(c.tags.length + ' 篇的标签改了');
    if (c.hidden.length) parts.push(c.hidden.length + ' 篇的公开状态改了');

    box.hidden = !parts.length;
    box.textContent = parts.length ? '待保存：' + parts.join(' · ') : '';
  }

  function enterBatch() {
    if (!state.posts.length) {
      toast('还没有文章，没什么可编辑的', true);
      return;
    }
    state.batch = true;
    state.filterTag = '';
    state.batchBaseline = currentIds();
    state.batchBaselineTags = (state.tagOrder || []).slice();
    state.batchSnapshot = JSON.parse(JSON.stringify(state.posts));
    renderList();
  }

  function cancelBatch() {
    var c = batchChanges();
    var n = (c.order ? 1 : 0) + (c.tagOrder ? 1 : 0) + c.tags.length + c.hidden.length;
    if (n && !window.confirm('有 ' + n + ' 处改动还没保存，确定放弃吗？')) return;
    state.batch = false;
    state.batchBaseline = null;
    state.tagOrder = (state.batchBaselineTags || []).slice();
    state.batchBaselineTags = [];
    state.posts = applyOrder(state.batchSnapshot || state.posts);
    state.batchSnapshot = null;
    renderList();
  }

  function toggleHidden(id) {
    var post = state.posts.filter(function (p) { return p.id === id; })[0];
    if (!post) return;
    if (post.hidden === true) delete post.hidden;
    else post.hidden = true;
    renderList();
  }

  function removeTag(id, tag) {
    var post = state.posts.filter(function (p) { return p.id === id; })[0];
    if (!post || !post.tags) return;
    var next = post.tags.filter(function (t) { return t !== tag; });
    if (next.length === post.tags.length) return;
    post.tags = next;
    renderList();
  }

  function addTag(id, raw) {
    var tag = String(raw || '').trim().replace(/^#/, '').replace(/[,，]/g, '');
    if (!tag) return false;
    if (tag.length > MAX_TAG_LEN) {
      toast('标签太长了（最多 ' + MAX_TAG_LEN + ' 个字）', true);
      return false;
    }

    var post = state.posts.filter(function (p) { return p.id === id; })[0];
    if (!post) return false;

    var tags = post.tags || [];
    if (tags.indexOf(tag) !== -1) { toast('这篇已经有「' + tag + '」了'); return false; }
    if (tags.length >= MAX_TAGS) { toast('一篇最多 ' + MAX_TAGS + ' 个标签', true); return false; }

    post.tags = tags.concat([tag]);
    renderList();
    return true;
  }

  function movePost(id, delta) {
    var i = -1;
    for (var k = 0; k < state.posts.length; k++) {
      if (state.posts[k].id === id) { i = k; break; }
    }
    if (i < 0) return;

    var j = delta === 'top' ? 0 : i + delta;
    if (j < 0 || j >= state.posts.length || j === i) return;

    var ul = $('#list');
    var li = ul.querySelector('li[data-id="' +
      (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');

    flipReorder(function () {
      var moved = state.posts.splice(i, 1)[0];
      state.posts.splice(j, 0, moved);

      var byId = {};
      [].slice.call(ul.querySelectorAll('li')).forEach(function (row) {
        byId[row.getAttribute('data-id')] = row;
      });
      state.posts.forEach(function (p) { if (byId[p.id]) ul.appendChild(byId[p.id]); });

      renumberRows();
    }, ul);

    refreshMoveButtons();
    settleRow(li);
    renderBatchSummary();

    if (li && li.scrollIntoView) {
      try { li.scrollIntoView({ block: 'nearest' }); } catch (e) {}
    }
  }

  /* ======================================================================
     拖拽排序（Pointer Events + FLIP，兼容鼠标与触屏）
     ====================================================================== */

  var dragState = null;
  var DRAG_MARGIN = 72;
  var DRAG_ZONES = [];

  function registerDragZone(zone) { DRAG_ZONES.push(zone); }

  function dragCleanup() {
    if (!dragState) return;
    if (dragState.timer) clearTimeout(dragState.timer);
    if (dragState.li) dragState.li.classList.remove('dragging');
    document.documentElement.classList.remove('ee-dragging');
    document.removeEventListener('pointermove', dragMove);
    document.removeEventListener('pointerup', dragEnd);
    document.removeEventListener('pointercancel', dragEnd);
    dragState = null;
  }

  function renumberRows(root) {
    var rows = (root || $('#list')).querySelectorAll('li .ord');
    for (var i = 0; i < rows.length; i++) rows[i].textContent = String(i + 1);
  }

  function refreshMoveButtons() {
    var rows = $('#list').querySelectorAll('li');
    for (var i = 0; i < rows.length; i++) {
      var up = rows[i].querySelector('button[data-act="up"]');
      var top = rows[i].querySelector('button[data-act="top"]');
      var down = rows[i].querySelector('button[data-act="down"]');
      var first = i === 0, last = i === rows.length - 1;
      if (up) up.disabled = first;
      if (top) top.disabled = first;
      if (down) down.disabled = last;
    }
  }

  function settleRow(li) {
    if (!li || !li.classList) return;
    li.classList.add('settled');
    setTimeout(function () { li.classList.remove('settled'); }, 460);
  }

  function flipReorder(mutate, container) {
    var root = container || $('#list');
    var lis = [].slice.call(root.querySelectorAll('li'));
    var tops = [];
    var i;
    for (i = 0; i < lis.length; i++) tops.push(lis[i].offsetTop);

    mutate();

    for (i = 0; i < lis.length; i++) {
      var li = lis[i];
      if (dragState && li === dragState.li) continue;
      var dy = tops[i] - li.offsetTop;
      if (!dy) continue;
      li.style.transition = 'none';
      li.style.transform = 'translateY(' + dy + 'px)';
      void li.offsetHeight;
      li.style.transition = 'transform .16s cubic-bezier(.2, .7, .3, 1)';
      li.style.transform = '';
      clearFlipLater(li);
    }
  }

  function clearFlipLater(li) {
    setTimeout(function () {
      li.style.transition = '';
      li.style.transform = '';
    }, 240);
  }

  function rowUnder(x, y) {
    if (!dragState) return null;
    var el = document.elementFromPoint(x, y);
    if (!el || !el.closest) return null;
    var li = el.closest(dragState.zone.root + ' li');
    if (!li || li === dragState.li) return null;
    return li;
  }

  function autoScroll(y) {
    var step = 0;
    if (y < DRAG_MARGIN) step = -(DRAG_MARGIN - y) / 3;
    else if (y > window.innerHeight - DRAG_MARGIN) {
      step = (y - (window.innerHeight - DRAG_MARGIN)) / 3;
    }
    if (step) window.scrollBy(0, step);
  }

  function dragMove(e) {
    if (!dragState) return;
    var x = e.clientX, y = e.clientY;

    if (!dragState.active) {
      if (Math.abs(y - dragState.y0) > 8 || Math.abs(x - dragState.x0) > 8) {
        dragCleanup();
      }
      return;
    }

    if (e.cancelable) e.preventDefault();
    dragState.y = y;
    autoScroll(y);

    var over = rowUnder(x, y);
    if (!over) return;
    var r = over.getBoundingClientRect();
    var after = y > r.top + r.height / 2;
    var ref = after ? over.nextSibling : over;
    if (ref === dragState.li || ref === dragState.li.nextSibling) return;
    flipReorder(function () {
      dragState.li.parentNode.insertBefore(dragState.li, ref);
    }, dragState.root);
    if (dragState.zone.renumber) renumberRows(dragState.root);
  }

  function dragEnd() {
    if (!dragState) return;
    var wasActive = dragState.active;
    var dragged = dragState.li;
    var zone = dragState.zone;
    var root = dragState.root;
    dragCleanup();
    if (!wasActive) return;

    var order = [];
    var rows = root.querySelectorAll('li');
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i].getAttribute(zone.key);
      if (v) order.push(v);
    }
    zone.commit(order);

    if (zone.renumber) refreshMoveButtons();
    settleRow(dragged);
  }

  function dragStart(zone, li, e) {
    var isTouch = e.pointerType === 'touch';
    if (isTouch && !(e.target.closest && e.target.closest(zone.handle))) return;
    if (e.target.closest && e.target.closest('button, input, textarea, select, a')) return;

    dragState = {
      zone: zone, root: $(zone.root), li: li,
      y0: e.clientY, x0: e.clientX, y: e.clientY,
      pid: e.pointerId, active: false, isTouch: isTouch, timer: null
    };

    if (isTouch) {
      dragState.timer = setTimeout(function () {
        if (dragState) dragActivate();
      }, 250);
    }

    document.addEventListener('pointermove', dragMove);
    document.addEventListener('pointerup', dragEnd);
    document.addEventListener('pointercancel', dragEnd);
  }

  function dragActivate() {
    if (!dragState || dragState.active) return;
    dragState.active = true;
    dragState.li.classList.add('dragging');
    document.documentElement.classList.add('ee-dragging');
    try {
      dragState.li.parentNode.setPointerCapture(dragState.pid);
    } catch (err) {}
  }

  function initDrag() {
    DRAG_ZONES.forEach(function (zone) {
      var root = $(zone.root);
      if (!root) return;
      root.addEventListener('pointerdown', function (e) {
        if (dragState || (zone.enabled && !zone.enabled())) return;
        if (e.button && e.button !== 0) return;
        var li = e.target.closest && e.target.closest(zone.root + ' li');
        if (!li) return;
        dragStart(zone, li, e);
        if (e.pointerType !== 'touch') dragActivate();
      });
    });
  }

  function commitPostOrder(ids) {
    var byId = {};
    state.posts.forEach(function (p) { byId[p.id] = p; });
    var next = [];
    ids.forEach(function (id) { if (byId[id]) next.push(byId[id]); });
    state.posts.forEach(function (p) {
      if (ids.indexOf(p.id) === -1) next.push(p);
    });
    state.posts = next;
    renderBatchSummary();
  }

  function commitTagOrder() {
    state.tagOrder = readTagEdit().map(function (r) { return r.from; });
    renderTagsSummary();
  }

  function registerDragZones() {
    registerDragZone({
      root: '#list',
      handle: '.ord',
      key: 'data-id',
      renumber: true,
      enabled: function () { return state.batch === true; },
      commit: commitPostOrder
    });
    registerDragZone({
      root: '#tag-edit-list',
      handle: '.tag-grip',
      key: 'data-from',
      renumber: false,
      commit: commitTagOrder
    });
  }

  /* 批量保存：若有标签/隐藏状态改动，走一次 commitAtomic() 同步更新全部公开索引、搜索、
     单篇 c/<id>.json 与 p/<id>.html、RSS/Sitemap 及 order.json；若只改了顺序，仅写 order.json */
  function saveBatch() {
    var c = batchChanges();
    if (!c.order && !c.tagOrder && !c.tags.length && !c.hidden.length) {
      toast('还没有任何改动');
      return;
    }

    var parts = [];
    if (c.order) parts.push('顺序');
    if (c.tagOrder) parts.push('标签顺序');
    if (c.tags.length) parts.push('标签');
    if (c.hidden.length) parts.push('公开状态');
    var message = '批量编辑：' + parts.join(' + ');

    var ids = currentIds();
    var tags = (state.tagOrder || []).slice();
    state.order = { ids: ids, tags: tags };

    var btn = $('#btn-batch-save');
    btn.disabled = true;
    btn.textContent = '提交中…';

    var work;
    if (c.tags.length || c.hidden.length) {
      var affectedMap = Object.create(null);
      c.tags.concat(c.hidden).forEach(function (id) { affectedMap[id] = true; });
      var affectedPosts = state.posts.filter(function (p) { return affectedMap[p.id]; })
        .map(function (p) { return { post: p, deleted: false }; });

      work = commitAtomic(message, affectedPosts, {
        orderPayload: (c.order || c.tagOrder) ? { ids: ids, tags: tags } : null
      });
    } else {
      work = commitOrder(message, ids, tags);
    }

    return work.then(function () {
      state.batch = false;
      state.batchBaseline = null;
      state.batchBaselineTags = [];
      state.batchSnapshot = null;
      renderList();
      toast('已原子保存 ' + parts.join(' + ') + '，全站索引与静态页已同步');
    }).catch(function (e) {
      // 保留内存中的批量改动，不强行 loadPosts 覆写，允许网络恢复后重试保存
      toast(e.message + (e && e.status === 409 ? '（请先点「刷新」同步远端最新数据）' : '（改动仍在页面上，可稍后重试）'), true);
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '保存全部改动';
    });
  }

  /* ======================================================================
     标签总览（拖动排序 + 全局改名 / 合并 / 移除）
     ====================================================================== */

  function openTagOverview() {
    state.batchBaselineTags = (state.tagOrder || []).slice();
    state.tagEdit = tagOrderList().map(function (t) {
      return { from: t, to: t };
    });
    renderTagEditList();
    show('tags');
  }

  function renderTagEditList() {
    var rows = state.tagEdit || [];
    var count = tagStats(state.posts).count;

    $('#tags-empty').hidden = rows.length > 0;
    $('#tag-edit-list').innerHTML = rows.map(function (r) {
      return '<li data-from="' + esc(r.from) + '">' +
        '<span class="tag-grip" title="按住拖动，调整首页标签栏里的先后"' +
          ' aria-label="拖动调整标签顺序">' +
          '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
          '<circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/>' +
          '<circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/>' +
          '<circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/>' +
          '</svg></span>' +
        '<span class="tag-from">' + esc(r.from) +
          '<span class="tag-count">' + (count[r.from] || 0) + ' 篇</span></span>' +
        '<input class="tag-to" type="text" maxlength="' + MAX_TAG_LEN + '"' +
          ' value="' + esc(r.to) + '" placeholder="留空 = 移除"' +
          ' aria-label="把标签 ' + esc(r.from) + ' 改成">' +
        '</li>';
    }).join('');

    renderUncat();
    renderTagsSummary();
  }

  function renderUncat() {
    var box = $('#tag-uncat');
    if (!box) return;
    var items = state.posts.filter(function (p) {
      return !(p.tags && p.tags.length);
    });
    $('#tag-uncat-count').textContent = items.length + ' 篇';
    var note = $('#tag-uncat-note');
    var list = $('#tag-uncat-list');
    if (!items.length) {
      note.textContent = '每篇文章都有标签。';
      list.hidden = true;
      list.innerHTML = '';
      return;
    }
    note.textContent = '这些文章还没有标签：';
    list.hidden = false;
    list.innerHTML = items.map(function (p) {
      return '<li><span class="tag-uncat-ttl">' +
        esc(p.title || '(无标题)') + '</span>' +
        '<span class="tag-count">' + esc(fmtDate(p.date)) + '</span></li>';
    }).join('');
  }

  function readTagEdit() {
    var items = $('#tag-edit-list').querySelectorAll('li');
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var input = items[i].querySelector('input.tag-to');
      out.push({
        from: items[i].getAttribute('data-from') || '',
        to: input ? input.value.trim().replace(/^#/, '').replace(/[,，]/g, '') : ''
      });
    }
    return out;
  }

  function tagsDirty() {
    return readTagEdit().some(function (r) { return r.to !== r.from; });
  }

  function renderTagsSummary() {
    var box = $('#tags-summary');
    if (!box) return;

    var changed = readTagEdit().filter(function (r) { return r.to !== r.from; });
    var parts = [];

    if (changed.length) {
      var names = changed.slice(0, 3).map(function (r) {
        return r.to ? ('「' + r.from + '」→「' + r.to + '」') : ('移除「' + r.from + '」');
      });
      if (changed.length > 3) names.push('等 ' + changed.length + ' 个');
      parts.push(names.join('，'));
    }
    if (tagOrderDirty()) parts.push('标签顺序调过了');

    if (!parts.length) { box.hidden = true; box.textContent = ''; return; }

    box.hidden = false;
    box.textContent = '待保存：' + parts.join('；') + '。点下方「保存并发布」立即原子提交。';
  }

  function applyTagRenames() {
    var rows = readTagEdit();
    var map = {};
    var changed = 0;
    var i;

    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (r.to.length > MAX_TAG_LEN) {
        toast('「' + r.to + '」太长了（最多 ' + MAX_TAG_LEN + ' 个字）', true);
        return null;
      }
      if (r.to === r.from) continue;
      map[r.from] = r.to;
      changed++;
    }

    if (!changed) return [];

    var touchedPosts = [];
    state.posts.forEach(function (p) {
      var tags = p.tags || [];
      var next = [], seen = Object.create(null);
      var touched = false;

      tags.forEach(function (t) {
        var mapped = Object.prototype.hasOwnProperty.call(map, t) ? map[t] : t;
        if (mapped !== t) touched = true;
        if (!mapped) return;
        if (seen[mapped]) return;
        seen[mapped] = true;
        next.push(mapped);
      });

      if (!touched) return;
      p.tags = next;
      touchedPosts.push({ post: p, deleted: false });
    });

    var seenOrder = Object.create(null);
    var nextOrder = [];
    (state.tagOrder || []).forEach(function (t) {
      var mapped = Object.prototype.hasOwnProperty.call(map, t) ? map[t] : t;
      if (!mapped) return;
      if (seenOrder[mapped]) return;
      seenOrder[mapped] = true;
      nextOrder.push(mapped);
    });
    state.tagOrder = nextOrder;

    return touchedPosts;
  }

  function saveTagOverview() {
    var orderDirty = tagOrderDirty();
    var touched = applyTagRenames();
    if (touched === null) return;

    // P0-3 修复：若从批量编辑入口进入标签总览，合并尚未提交的批量顺序/标签/隐藏状态改动
    var bc = state.batch === true ? batchChanges() : null;
    if (bc) {
      if (bc.order) orderDirty = true;
      var touchedMap = Object.create(null);
      touched.forEach(function (item) {
        if (item && item.post && item.post.id) touchedMap[item.post.id] = true;
      });
      bc.tags.concat(bc.hidden).forEach(function (id) {
        if (touchedMap[id]) return;
        var p = state.posts.filter(function (x) { return x.id === id; })[0];
        if (p) {
          touchedMap[id] = true;
          touched.push({ post: p, deleted: false });
        }
      });
    }

    if (!touched.length && !orderDirty) { toast('标签没有改动'); return; }

    var ids = currentIds();
    var tags = (state.tagOrder || []).slice();
    state.order = { ids: ids, tags: tags };

    var parts = [];
    if (touched.length) parts.push('标签' + (bc && bc.hidden.length ? '与公开状态' : ''));
    if (orderDirty) parts.push(bc && bc.order ? '文章与标签顺序' : '标签顺序');
    var message = '标签总览：' + parts.join(' + ');

    var btn = $('#btn-tags-save');
    btn.disabled = true;
    btn.textContent = '提交中…';

    var work = touched.length
      ? commitAtomic(message, touched, { orderPayload: { ids: ids, tags: tags } })
      : commitOrder(message, ids, tags);

    return work.then(function () {
      if (state.batch === true) {
        state.batch = false;
        state.batchBaseline = null;
        state.batchBaselineTags = [];
        state.batchSnapshot = null;
      }
      state.tagEdit = null;
      renderList();
      show('list');
      toast('已原子保存 ' + parts.join(' + ') + (touched.length ? '，索引与静态页已同步' : ''));
    }).catch(function (e) {
      // 保留页面改动，避免偶发网络波动清空已整理的标签
      toast(e.message + (e && e.status === 409 ? '（请先返回刷新）' : '（改动仍在页面上，可重试保存）'), true);
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '保存并发布';
    });
  }

  function backFromTags() {
    if ((tagsDirty() || tagOrderDirty()) &&
        !window.confirm('标签总览里有改动还没保存，确定放弃吗？')) return;
    state.tagOrder = (state.batchBaselineTags || []).slice();
    state.tagEdit = null;
    renderList();
    show('list');
  }

  function guardBatch() {
    if (state.batch !== true) return true;
    if (batchDirty() && !window.confirm('批量编辑有改动还没保存，确定离开并放弃这些改动吗？')) {
      return false;
    }
    state.batch = false;
    state.batchBaseline = null;
    state.tagOrder = (state.batchBaselineTags || []).slice();
    state.batchBaselineTags = [];
    state.posts = applyOrder(state.batchSnapshot || state.posts);
    state.batchSnapshot = null;
    renderList();
    return true;
  }

  function refresh() {
    if (!guardBatch()) return;
    var btn = $('#btn-refresh');
    btn.disabled = true;
    btn.textContent = '刷新中…';
    loadPosts({ force: true }).then(function () {
      renderList();
      toast('已从 GitHub 重新读取');
    }).catch(function (e) {
      toast(e.message, true);
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '刷新';
    });
  }

  /* ======================================================================
     草稿箱（多篇独立新草稿槽位 + 冲突转存 + 幽灵清理 + 勾选批量删除）
     ====================================================================== */

  function draftKey(id) { return DRAFT_PREFIX + (id || '__new__'); }

  function activeDraftKey() {
    if (state.openedDraftKey && (
      state.openedDraftKey.indexOf(DRAFT_PREFIX + 'del-') === 0 ||
      state.openedDraftKey.indexOf(DRAFT_PREFIX + 'new-') === 0 ||
      state.openedDraftKey.indexOf(DRAFT_PREFIX + 'conflict-') === 0
    )) {
      return state.openedDraftKey;
    }
    if (state.editing && state.editing.id) return draftKey(state.editing.id);
    if (!state.newDraftSlot) state.newDraftSlot = 'new-' + Date.now().toString(36);
    return DRAFT_PREFIX + state.newDraftSlot;
  }

  function archiveConflictingDraftIfNeeded() {
    var banner = $('#draft-banner');
    if (!banner || banner.hidden || !state.editing) return;
    var existingKey = state.editing.id ? draftKey(state.editing.id) : draftKey('');
    try {
      var raw = localStorage.getItem(existingKey);
      if (raw) {
        var cKey = DRAFT_PREFIX + 'conflict-' + (state.editing.id || 'new') + '-' + Date.now().toString(36);
        var parsed = JSON.parse(raw);
        if (parsed && parsed.post) {
          parsed.conflictBackup = true;
          localStorage.setItem(cKey, JSON.stringify(parsed));
        }
        localStorage.removeItem(existingKey);
      }
    } catch (e) {}
    banner.hidden = true;
    toast('已将旧草稿转存至草稿箱，当前编辑将继续自动保存');
  }

  function saveDraft() {
    if (!state.editing) return;
    var banner = $('#draft-banner');
    if (banner && !banner.hidden) return;
    var isDelBackup = !!(state.openedDraftKey && state.openedDraftKey.indexOf(DRAFT_PREFIX + 'del-') === 0);
    var targetKey = activeDraftKey();
    if (!isDirty() && !isDelBackup) {
      try { localStorage.removeItem(targetKey); } catch (e) {}
      return;
    }
    var hasAny = String(state.editing.title || '').trim() || String(state.editing.content || '').trim();
    if (!hasAny) {
      if (!isDelBackup) {
        try { localStorage.removeItem(targetKey); } catch (e) {}
      }
      return;
    }
    var payload = JSON.stringify({
      post: state.editing,
      at: Date.now(),
      deletedBackup: isDelBackup ? true : undefined
    });
    try {
      localStorage.setItem(targetKey, payload);
    } catch (e) {
      try {
        var olds = listDrafts().filter(function (d) { return !d.deletedBackup && d.key !== targetKey; });
        olds.slice(-3).forEach(function (d) { try { localStorage.removeItem(d.key); } catch (err) {} });
        localStorage.setItem(targetKey, payload);
      } catch (e2) {
        toast('浏览器本地存储已满，草稿未能自动保存，建议清理草稿箱', true);
      }
    }
  }

  function readDraft(id) {
    try {
      var raw = localStorage.getItem(draftKey(id));
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function clearDraft(id) {
    try { localStorage.removeItem(draftKey(id)); } catch (e) {}
  }

  function postsEqualForDraft(a, b) {
    if (!a || !b) return false;
    return (a.title || '') === (b.title || '') &&
           (a.content || '') === (b.content || '') &&
           (a.lede || '') === (b.lede || '') &&
           (a.ai || '') === (b.ai || '') &&
           Boolean(a.aiOff) === Boolean(b.aiOff) &&
           (a.date || '') === (b.date || '') &&
           (a.author || '') === (b.author || '') &&
           (a.source || '') === (b.source || '') &&
           Boolean(a.sourceGone) === Boolean(b.sourceGone) &&
           Boolean(a.hidden) === Boolean(b.hidden) &&
           (typeof a.score === 'number' ? a.score : null) === (typeof b.score === 'number' ? b.score : null) &&
           ((a.tags || []).join('\u0000') === (b.tags || []).join('\u0000'));
  }

  function listDrafts() {
    var out = [];
    var liveMap = {};
    (state.posts || []).forEach(function (p) { if (p && p.id) liveMap[p.id] = p; });
    try {
      var staleKeys = [];
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        if (!key || key.indexOf(DRAFT_PREFIX) !== 0) continue;
        var raw = localStorage.getItem(key);
        if (!raw) continue;
        var obj = null;
        try { obj = JSON.parse(raw); } catch (e) { obj = null; }
        if (!obj || !obj.post) { staleKeys.push(key); continue; }
        var p = obj.post;
        var emptyNew = !p.id && !String(p.title || '').trim() && !String(p.content || '').trim();
        if (emptyNew) { staleKeys.push(key); continue; }
        if (p.id && liveMap[p.id] && !obj.deletedBackup) {
          if (postsEqualForDraft(liveMap[p.id], p)) {
            staleKeys.push(key);
            continue;
          }
        }
        out.push({
          key: key,
          post: p,
          at: obj.at || 0,
          deletedBackup: !!obj.deletedBackup,
          conflictBackup: !!obj.conflictBackup
        });
      }
      staleKeys.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    } catch (e) {}
    out.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    return out;
  }

  function fmtWhen(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
           pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function syncDraftsBatchBar() {
    var ul = $('#draft-list');
    var delBtn = $('#btn-drafts-del-sel');
    var allChk = $('#draft-check-all');
    if (!ul || !delBtn || !allChk) return;
    var chks = ul.querySelectorAll('.draft-chk');
    var checked = ul.querySelectorAll('.draft-chk:checked');
    delBtn.disabled = checked.length === 0;
    delBtn.textContent = checked.length ? ('删除所选（' + checked.length + '）') : '删除所选';
    allChk.checked = chks.length > 0 && checked.length === chks.length;
    allChk.indeterminate = checked.length > 0 && checked.length < chks.length;
  }

  function renderDrafts() {
    var ul = $('#draft-list');
    if (!ul) return;
    var list = listDrafts();
    updateDraftBadge();
    $('#drafts-count').textContent = list.length ? (list.length + ' 份草稿') : '草稿箱';
    $('#drafts-empty').hidden = list.length > 0;
    var bar = $('#drafts-batch-bar');
    if (bar) bar.hidden = list.length === 0;
    ul.innerHTML = list.map(function (d) {
      var p = d.post || {};
      var isNew = !p.id;
      var title = String(p.title || '').trim() || '（还没写标题）';
      var kind = d.deletedBackup ? '已删除备份'
        : d.conflictBackup ? '旧草稿存档'
        : (isNew ? '新文章' : ('改自 ' + p.id));
      var meta = [
        kind,
        fmtWhen(d.at),
        MD.charCount(p.content || '') + ' 字'
      ].join(' · ');
      return '<li>' +
        '<input type="checkbox" class="draft-chk" data-draft="' + esc(d.key) + '" aria-label="勾选草稿">' +
        '<div class="info">' +
          '<div class="ttl">' + esc(title) + '</div>' +
          '<div class="meta"><span>' + esc(meta) + '</span></div>' +
        '</div>' +
        '<div class="ops">' +
          '<button class="btn btn-primary" type="button" data-act="open" data-draft="' + esc(d.key) + '">继续写</button>' +
          '<button class="btn btn-danger" type="button" data-act="del" data-draft="' + esc(d.key) + '">删除</button>' +
        '</div>' +
      '</li>';
    }).join('');
    syncDraftsBatchBar();
  }

  function openDrafts() {
    if (!guardBatch()) return;
    renderDrafts();
    show('drafts');
  }

  function openDraft(key) {
    var id = key.slice(DRAFT_PREFIX.length);
    var isSpecialNew = id === '__new__' || id.indexOf('new-') === 0 || id.indexOf('del-') === 0 || id.indexOf('conflict-') === 0;
    var realId = isSpecialNew ? '' : id;
    var draft = null;
    try {
      var raw = localStorage.getItem(key);
      draft = raw ? JSON.parse(raw) : null;
    } catch (e) { draft = null; }
    if (!draft || !draft.post) { toast('这份草稿已经没了', true); renderDrafts(); return; }
    var base = (!draft.deletedBackup && !draft.conflictBackup && realId)
      ? state.posts.filter(function (p) { return p.id === realId; })[0]
      : null;
    openEditor(base || null);
    state.openedDraftKey = key;
    state.editing = shallowCopy(draft.post);
    state.editing.tags = (draft.post.tags || []).slice();
    fillForm(state.editing);
    if (draft.deletedBackup) {
      state.original = readForm();
    }
    $('#draft-banner').hidden = true;
    scheduleLivePreview(true, 'all');
    toast('已打开草稿');
  }

  function deleteDraft(key) {
    if (!confirm('删掉这份草稿？删了就找不回来了。')) return;
    try { localStorage.removeItem(key); } catch (e) {}
    renderDrafts();
    toast('草稿已删除');
  }

  var draftTimer = null;
  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 700);
  }

  function isDirty() {
    if (!state.editing || !state.original) return false;
    return !postsEqualForDraft(state.editing, state.original);
  }

  /* ======================================================================
     编辑器（三模式分屏 + 实时预览 + 滚动同步 + 格式化工具栏）
     ====================================================================== */

  function defaultAuthor() {
    return CFG.defaultAuthor || 'Ever Eternity';
  }

  function updateCount() {
    var el = $('#f-count');
    var ta = $('#f-content');
    if (el && ta) el.textContent = MD.readingLabel(ta.value);
    var aiCount = $('#f-ai-count');
    var aiTa = $('#f-ai');
    if (aiCount && aiTa) aiCount.textContent = aiTa.value.length + ' / 3000';
  }

  function currentTags() {
    var seen = Object.create(null);
    var out = [];
    $('#f-tags').value.split(/[,，]/).forEach(function (raw) {
      var t = raw.trim().replace(/^#/, '');
      if (!t || seen[t]) return;
      seen[t] = true;
      out.push(t);
    });
    return out;
  }

  /* 实时解析并校验「总结与评价」中的四维分项与综合评分一致性 */
  function parseAiRubric(text) {
    var s = String(text || '');
    var dimMatch = s.match(/\|\s*(?:\*\*)?(\d{1,2})(?:\*\*)?\s*\/\s*25\s*\|\s*(?:\*\*)?(\d{1,2})(?:\*\*)?\s*\/\s*25\s*\|\s*(?:\*\*)?(\d{1,2})(?:\*\*)?\s*\/\s*25\s*\|\s*(?:\*\*)?(\d{1,2})(?:\*\*)?\s*\/\s*25\s*\|/);
    var headMatch = s.match(/###\s*综合评分\s*[:：]\s*(?:\*\*)?(\d{1,3})(?:\*\*)?\s*\/\s*100/);
    var dims = null, sum = null, dimInvalid = false;
    if (dimMatch) {
      dims = [1, 2, 3, 4].map(function (i) { return parseInt(dimMatch[i], 10); });
      dimInvalid = dims.some(function (n) { return n < 0 || n > 25; });
      if (!dimInvalid) sum = dims[0] + dims[1] + dims[2] + dims[3];
    }
    var headScore = headMatch ? parseInt(headMatch[1], 10) : null;
    if (headScore !== null && (headScore < 0 || headScore > 100)) headScore = null;
    return { dims: dims, sum: sum, dimInvalid: dimInvalid, headScore: headScore };
  }

  function updateAiRubricStatus() {
    var el = $('#ai-rubric-status');
    var ta = $('#f-ai');
    if (!el || !ta) return;
    el.classList.remove('is-ok', 'is-warn');
    var raw = ta.value.trim();
    if (!raw) {
      el.textContent = '支持 Markdown 与 LaTeX · 可留空';
      return;
    }
    var r = parseAiRubric(raw);
    var inputScore = scoreFromInput();
    if (r.dimInvalid) {
      el.classList.add('is-warn');
      el.textContent = '四维单项需在 0–25 之间';
      return;
    }
    if (r.sum !== null) {
      var mismatch = [];
      if (r.headScore !== null && r.headScore !== r.sum) mismatch.push('标题 ' + r.headScore);
      if (typeof inputScore === 'number' && inputScore !== r.sum) mismatch.push('评分框 ' + inputScore);
      if (mismatch.length) {
        el.classList.add('is-warn');
        el.textContent = '四维合计 ' + r.sum + '（与' + mismatch.join('、') + '不一致，点「同步评分」）';
      } else {
        el.classList.add('is-ok');
        el.textContent = '四维合计 ' + r.sum + ' / 100' + (typeof inputScore === 'number' ? ' · 已同步' : ' · 可点「同步评分」');
      }
      return;
    }
    if (r.headScore !== null) {
      if (typeof inputScore === 'number' && inputScore !== r.headScore) {
        el.classList.add('is-warn');
        el.textContent = '标题评分 ' + r.headScore + ' ≠ 评分框 ' + inputScore;
      } else {
        el.classList.add('is-ok');
        el.textContent = '综合评分 ' + r.headScore + ' / 100';
      }
      return;
    }
    el.textContent = '支持 Markdown 与 LaTeX · 可点「模板」统一四维评分';
  }

  function syncDiffButton() {
    var btn = $('#btn-diff');
    if (!btn) return;
    var hasStaged = state.stagedImages && Object.keys(state.stagedImages).length > 0;
    btn.hidden = state.isNew && !hasStaged;
  }

  function afterFieldEdit(part) {
    archiveConflictingDraftIfNeeded();
    state.editing = readForm();
    updateAiRubricStatus();
    syncDiffButton();
    scheduleDraft();
    scheduleLivePreview(false, part || 'all');
  }

  function renderTagPicks() {
    var box = $('#tag-picks');
    if (!box) return;

    var picked = currentTags();
    var known = tagOrderList();
    var extra = picked.filter(function (t) { return known.indexOf(t) === -1; });
    var all = known.concat(extra);
    var count = tagStats(state.posts).count;

    box.hidden = all.length === 0;
    box.innerHTML = all.map(function (t) {
      var on = picked.indexOf(t) !== -1;
      var n = count[t] || 0;
      return '<button type="button" class="tag-pick' + (on ? ' on' : '') + '"' +
        ' data-tag="' + esc(t) + '" aria-pressed="' + (on ? 'true' : 'false') + '"' +
        ' title="' + (n ? '已有 ' + n + ' 篇用这个标签' : '这是个新标签') + '">' +
        esc(t) + '</button>';
    }).join('');
  }

  function togglePickedTag(tag) {
    var picked = currentTags();
    var i = picked.indexOf(tag);
    if (i === -1) {
      if (picked.length >= MAX_TAGS) {
        toast('一篇最多 ' + MAX_TAGS + ' 个标签', true);
        return;
      }
      picked.push(tag);
    } else {
      picked.splice(i, 1);
    }
    $('#f-tags').value = picked.join(', ');
    afterFieldEdit();
    renderTagPicks();
  }

  function syncAiSwitch() {
    var on = $('#f-ai-on');
    var ta = $('#f-ai');
    var pane = $('#ai-pane');
    var badge = $('#ai-pane-off-badge');
    var disabled = !!(on && !on.checked);
    if (ta) ta.disabled = disabled;
    if (pane) pane.classList.toggle('is-disabled', disabled);
    if (badge) badge.hidden = !disabled;
  }

  function scoreFromInput() {
    var el = $('#f-score');
    if (!el) return undefined;
    var raw = String(el.value || '').trim();
    if (!raw) return undefined;
    if (!/^(?:100|[0-9]|[1-9][0-9])$/.test(raw)) return undefined;
    return parseInt(raw, 10);
  }

  function fillForm(p) {
    $('#f-title').value = p.title || '';
    $('#f-date').value = p.date || todayISO();
    $('#f-tags').value = (p.tags || []).join(', ');
    renderTagPicks();
    var ledeEl = $('#f-lede');
    if (ledeEl) ledeEl.value = p.lede || '';
    $('#f-source').value = p.source || '';
    $('#f-source-gone').checked = p.sourceGone === true;
    $('#f-ai').value = p.ai || '';
    $('#f-ai-on').checked = p.aiOff !== true;
    syncAiSwitch();
    $('#f-score').value = typeof p.score === 'number' ? String(p.score) : '';
    $('#f-content').value = p.content || '';
    sel.start = sel.end = 0;
    paintSelHint();
    $('#f-author').value = p.author || '';
    $('#f-hidden').checked = p.hidden === true;
    var aiBox = $('#preview-ai-box');
    var aiToggle = $('#preview-ai-toggle');
    if (aiBox) aiBox.classList.add('open');
    if (aiToggle) aiToggle.setAttribute('aria-expanded', 'true');
    updateCount();
    updateAiRubricStatus();
  }

  function readForm() {
    var ledeEl = $('#f-lede');
    var ledeVal = ledeEl ? ledeEl.value.trim() : (state.editing ? String(state.editing.lede || '').trim() : '');
    var out = {
      id: state.editing ? state.editing.id : '',
      title: $('#f-title').value.trim(),
      date: $('#f-date').value || todayISO(),
      tags: currentTags().slice(0, MAX_TAGS),
      lede: ledeVal,
      source: $('#f-source').value.trim(),
      sourceGone: $('#f-source-gone').checked ? true : null,
      content: $('#f-content').value,
      author: $('#f-author').value.trim(),
      hidden: $('#f-hidden').checked,
      ai: $('#f-ai').value.trim(),
      aiOff: ($('#f-ai').value.trim() && !$('#f-ai-on').checked) ? true : null,
      score: scoreFromInput()
    };
    if (state.editing) {
      Object.keys(state.editing).forEach(function (k) {
        if (!(k in out)) out[k] = state.editing[k];
      });
    }
    if (!out.lede) delete out.lede;
    if (!out.hidden) delete out.hidden;
    if (!out.author) delete out.author;
    if (!out.ai) delete out.ai;
    if (!out.source) delete out.source;
    if (out.score === undefined) delete out.score;
    if (out.sourceGone !== true) delete out.sourceGone;
    if (out.aiOff !== true) delete out.aiOff;
    return out;
  }

  var WIN_RESERVED_ID = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  function makeId(title, taken) {
    var base = String(title || '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!base) base = 'p-' + Date.now().toString(36);
    if (WIN_RESERVED_ID.test(base)) base = 'p-' + base;
    var id = base, n = 2;
    while (taken.has(id)) id = base + '-' + (n++);
    return id;
  }

  function shallowCopy(o) {
    var out = {};
    Object.keys(o || {}).forEach(function (k) { out[k] = o[k]; });
    return out;
  }

  /* ---------- 3 模式编辑视图（专注写作 / 分屏预览 / 全屏预览） ---------- */

  function moveEditModeThumb(instant) {
    var sw = $('#edit-mode-switch');
    if (!sw) return;
    var thumb = sw.querySelector('.ems-thumb');
    var active = sw.querySelector('button.on');
    if (!thumb || !active || active.offsetWidth === 0) return;
    if (instant) thumb.style.transition = 'none';
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.transform = 'translate3d(' + active.offsetLeft + 'px, 0, 0)';
    if (instant) {
      void thumb.offsetWidth;
      requestAnimationFrame(function () { thumb.style.transition = ''; });
    }
  }

  function applyEditMode(mode, persist) {
    if (mode !== 'write' && mode !== 'split' && mode !== 'preview') {
      mode = window.innerWidth >= SPLIT_MIN_WIDTH ? 'split' : 'write';
    }
    state.editMode = mode;
    if (persist) {
      try { localStorage.setItem(EDIT_MODE_KEY, mode); } catch (e) {}
    }

    var eff = effectiveEditMode();
    var ws = $('#editor-workspace');
    var aiPane = $('#ai-pane');
    var editorPane = $('#editor-pane');
    var previewPane = $('#preview-wrap');
    var prevAiHidden = aiPane ? aiPane.hidden : true;
    var prevEdHidden = editorPane ? editorPane.hidden : true;
    var prevPvHidden = previewPane ? previewPane.hidden : true;

    if (ws) ws.setAttribute('data-mode', eff);
    if (aiPane) aiPane.hidden = (eff === 'preview');
    if (editorPane) editorPane.hidden = (eff === 'preview');
    if (previewPane) previewPane.hidden = (eff === 'write');

    if (aiPane && prevAiHidden && !aiPane.hidden) replayAdminAnim(aiPane, 'ee-pane-enter');
    if (editorPane && prevEdHidden && !editorPane.hidden) replayAdminAnim(editorPane, 'ee-pane-enter');
    if (previewPane && prevPvHidden && !previewPane.hidden) replayAdminAnim(previewPane, 'ee-pane-enter');

    var sw = $('#edit-mode-switch');
    if (sw) {
      Array.prototype.forEach.call(sw.querySelectorAll('button[data-mode]'), function (b) {
        var on = b.getAttribute('data-mode') === eff;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      requestAnimationFrame(function () { moveEditModeThumb(!persist); });
    }

    var btnPrev = $('#btn-preview');
    if (btnPrev) {
      if (window.innerWidth < SPLIT_MIN_WIDTH) {
        btnPrev.textContent = eff === 'preview' ? '返回写作' : '预览';
      } else {
        btnPrev.textContent = eff === 'write'
          ? '分屏预览'
          : (eff === 'split' ? '全屏预览' : '返回编辑');
      }
    }

    syncBodyWidthClasses();

    if (eff === 'split' || eff === 'preview') {
      renderLivePreviewNow();
    }
  }

  function initEditModeSwitch() {
    var sw = $('#edit-mode-switch');
    if (sw) {
      sw.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('button[data-mode]') : null;
        if (!btn) return;
        applyEditMode(btn.getAttribute('data-mode'), true);
      });
    }
    window.addEventListener('resize', function () {
      if (currentView === 'edit') applyEditMode(state.editMode, false);
    }, { passive: true });
  }

  function initMetaToggle() {
    var btn = $('#btn-meta-toggle');
    var card = $('#editor-meta-card');
    if (!btn || !card) return;
    function setCollapsed(collapsed, save) {
      card.classList.toggle('is-collapsed', !!collapsed);
      btn.textContent = collapsed ? '展开元信息' : '收起元信息';
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      if (save) {
        try { localStorage.setItem(META_COLLAPSE_KEY, collapsed ? '1' : '0'); } catch (e) {}
      }
    }
    var saved = false;
    try { saved = localStorage.getItem(META_COLLAPSE_KEY) === '1'; } catch (e) {}
    setCollapsed(saved, false);
    btn.addEventListener('click', function () {
      setCollapsed(!card.classList.contains('is-collapsed'), true);
    });
  }

  /* ---------- 实时 Markdown + KaTeX 预览 ---------- */

  function renderPreviewHeader() {
    var head = $('#preview-header');
    if (!head) return;
    var title = ($('#f-title').value || '').trim();
    var lede = ($('#f-lede') ? $('#f-lede').value : '').trim();
    var date = $('#f-date').value || todayISO();
    var author = ($('#f-author').value || '').trim();
    var isOrig = !author || author === defaultAuthor();
    var tags = currentTags();
    var score = scoreFromInput();
    var source = ($('#f-source').value || '').trim();
    var sourceGone = $('#f-source-gone') && $('#f-source-gone').checked;
    var reading = MD.readingLabel($('#f-content').value || '');

    var authorPart = !isOrig
      ? '<span>' + esc(author) + '</span>'
      : '<span>' + esc(defaultAuthor()) + '</span><span class="pill pill-original">原创</span>';
    var tagPart = tags.map(function (t) {
      return '<span class="pill">' + esc(t) + '</span>';
    }).join('');
    var scorePart = typeof score === 'number'
      ? '<span class="pill pill-score">评分 ' + score + '</span>'
      : '';
    var srcPart = '';
    if (source && /^https?:\/\//i.test(source)) {
      srcPart = '<a class="preview-source' + (sourceGone ? ' is-gone' : '') +
        '" href="' + esc(source) + '" target="_blank" rel="noopener noreferrer">' +
        (sourceGone ? '查看原文（已失效）' : '查看原文 ↗') + '</a>';
    } else if (sourceGone) {
      srcPart = '<span class="preview-source is-gone">原文已失效</span>';
    }

    head.innerHTML =
      '<h1>' + esc(title || '（未命名文章）') + '</h1>' +
      (lede ? '<p class="preview-lede">' + esc(lede) + '</p>' : '') +
      '<div class="preview-article-meta">' +
        '<span>' + esc(fmtDate(date)) + '</span>' +
        '<span class="meta-dot" aria-hidden="true"></span>' +
        authorPart +
        '<span class="meta-dot" aria-hidden="true"></span>' +
        '<span>' + esc(reading) + '</span>' +
        tagPart + scorePart + srcPart +
      '</div>';
  }

  function renderPreviewAi() {
    var box = $('#preview-ai');
    if (!box) return;
    var el = $('#f-ai');
    var text = ((el && el.value) || '').trim();
    var inner = $('#preview-ai-inner');
    var off = $('#preview-ai-off');
    var btn = $('#preview-ai-toggle');
    var aiBox = $('#preview-ai-box');
    var on = $('#f-ai-on') ? $('#f-ai-on').checked : true;
    if (!text) {
      box.hidden = true;
      inner.innerHTML = '';
      off.hidden = true;
      if (aiBox) aiBox.hidden = false;
      return;
    }
    box.hidden = false;
    if (aiBox) aiBox.hidden = !on;
    off.hidden = on;
    inner.innerHTML = on ? MD.render(text) : '';
    if (on) safeRenderMath(inner);
    if (btn && aiBox) {
      btn.onclick = function () {
        var open = btn.getAttribute('aria-expanded') === 'true';
        btn.setAttribute('aria-expanded', open ? 'false' : 'true');
        aiBox.classList.toggle('open', !open);
      };
    }
  }

  /* 将本次会话刚上传的本地图片替换为 ObjectURL，不等 GitHub Pages CDN 部署即可实时看到预览 */
  function hydrateLocalUploadedImages(container) {
    if (!container || !state.uploadedPreviewUrls) return;
    var imgs = container.querySelectorAll('img[src]');
    for (var i = 0; i < imgs.length; i++) {
      var rawSrc = imgs[i].getAttribute('src');
      if (rawSrc && state.uploadedPreviewUrls[rawSrc]) {
        imgs[i].src = state.uploadedPreviewUrls[rawSrc];
      }
    }
  }

  var previewTimer = null;
  var pendingPreviewParts = { header: false, ai: false, body: false };

  function renderPreviewBody() {
    var body = $('#preview');
    if (!body) return;
    var raw = ($('#f-content') && $('#f-content').value) || '';
    if (raw.trim()) {
      body.innerHTML = MD.render(raw);
      hydrateLocalUploadedImages(body);
      safeRenderMath(body);
    } else {
      body.innerHTML = '<p class="preview-placeholder">开始写作，这里将实时呈现排版、代码高亮、提示块与 LaTeX 公式效果…</p>';
    }
  }

  function renderPreviewPart(part) {
    var wrap = $('#preview-wrap');
    if (!wrap || wrap.hidden) return;
    var p = part || 'all';
    if (p === 'all' || p === 'header') renderPreviewHeader();
    if (p === 'all' || p === 'ai') renderPreviewAi();
    if (p === 'all' || p === 'body') renderPreviewBody();
  }

  function renderLivePreviewNow() {
    renderPreviewPart('all');
  }

  function scheduleLivePreview(immediate, part) {
    var wrap = $('#preview-wrap');
    if (!wrap || wrap.hidden) return;
    var p = part || 'all';
    if (p === 'all') {
      pendingPreviewParts.header = pendingPreviewParts.ai = pendingPreviewParts.body = true;
    } else {
      pendingPreviewParts[p] = true;
    }
    clearTimeout(previewTimer);
    function flush() {
      var runHeader = pendingPreviewParts.header;
      var runAi = pendingPreviewParts.ai;
      var runBody = pendingPreviewParts.body;
      pendingPreviewParts.header = pendingPreviewParts.ai = pendingPreviewParts.body = false;
      if (runHeader) renderPreviewHeader();
      if (runAi) renderPreviewAi();
      if (runBody) renderPreviewBody();
    }
    if (immediate) flush();
    else previewTimer = setTimeout(flush, 150);
  }

  function togglePreview() {
    var eff = effectiveEditMode();
    if (window.innerWidth < SPLIT_MIN_WIDTH) {
      applyEditMode(eff === 'preview' ? 'write' : 'preview', false);
      if (effectiveEditMode() === 'preview') {
        var wrap = $('#preview-wrap');
        if (wrap) wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }
    // 桌面端循环：专注 → 分屏 → 全屏预览 → 分屏
    if (eff === 'write') applyEditMode('split', true);
    else if (eff === 'split') applyEditMode('preview', true);
    else applyEditMode('split', true);
  }

  /* ---------- 预览顶栏「回到编辑」快捷按钮 ---------- */
  function initScrollSync() {
    var btnTop = $('#btn-scroll-top-edit');
    if (!btnTop) return;
    btnTop.addEventListener('click', function () {
      var pane = $('#editor-pane');
      if (pane && pane.scrollIntoView) {
        pane.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      var ta = $('#f-content');
      if (ta) ta.focus({ preventScroll: true });
    });
  }

  /* ---------- 中英文排版助手（严格保护代码块内空行、含括号 URL 与 LaTeX 公式） ---------- */
  function formatMarkdownText(src) {
    var lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var fence = null;
    var inMathBlock = false;
    var consecutiveBlank = 0;

    function formatPlainChunk(s) {
      return s
        .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
        .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2');
    }

    function formatLine(line) {
      var trailBreak = /  $/.test(line);
      var core = line.replace(/[ \t]+$/, '');
      // 保护行内代码、含单层嵌套括号的 Markdown 链接/图片、裸 URL（支持 Wikipedia 括号）、行内/块级 LaTeX 公式
      var tokens = [];
      var masked = core.replace(
        /`+[^`]*`+|!?\[[^\]]*\]\((?:[^()\s]|\([^()\s]*\))+\)|\$\$[^$]+\$\$|\$[^$\n]+\$|https?:\/\/(?:[^\s()<>"']|\([^\s()<>"']*\))+/g,
        function (m) {
          var key = '\u0000EEFMT' + tokens.length + '\u0000';
          tokens.push(m);
          return key;
        }
      );
      masked = formatPlainChunk(masked);
      masked = masked.replace(/\u0000EEFMT(\d+)\u0000/g, function (_, idx) {
        return tokens[Number(idx)];
      });
      return masked + (trailBreak ? '  ' : '');
    }

    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      var fm = ln.match(/^\s*(`{3,}|~{3,})/);
      if (fm) {
        var ch = fm[1].charAt(0), len = fm[1].length;
        if (!fence) fence = { ch: ch, len: len };
        else if (fence.ch === ch && len >= fence.len && /^\s*[`~]+\s*$/.test(ln)) fence = null;
        consecutiveBlank = 0;
        out.push(ln);
        continue;
      }
      if (fence) { out.push(ln); continue; }
      if (/^\s*\$\$\s*$/.test(ln)) {
        inMathBlock = !inMathBlock;
        consecutiveBlank = 0;
        out.push(ln);
        continue;
      }
      if (inMathBlock) { out.push(ln); continue; }
      if (!ln.trim()) {
        consecutiveBlank++;
        if (consecutiveBlank <= 1) out.push('');
        continue;
      }
      consecutiveBlank = 0;
      out.push(formatLine(ln));
    }

    return out.join('\n');
  }

  /* ---------- 编辑器键盘手感（Tab 缩进 / Shift+Tab 反缩进 / Enter 列表与引用续行） ---------- */
  function bindEditorErgonomics(ta) {
    if (!ta) return;
    ta.addEventListener('keydown', function (e) {
      if (e.isComposing) return;
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        var start = ta.selectionStart == null ? 0 : ta.selectionStart;
        var end = ta.selectionEnd == null ? start : ta.selectionEnd;
        var val = ta.value;
        if (start === end && !e.shiftKey) {
          replaceRangeWithUndo(ta, start, end, '  ', start + 2, start + 2);
          return;
        }
        var lineStart = val.lastIndexOf('\n', start - 1) + 1;
        var lineEnd = val.indexOf('\n', end);
        if (lineEnd < 0) lineEnd = val.length;
        var block = val.slice(lineStart, lineEnd);
        var next = block.split('\n').map(function (l) {
          if (e.shiftKey) return l.replace(/^(?:  |\t)/, '');
          return '  ' + l;
        }).join('\n');
        replaceRangeWithUndo(ta, lineStart, lineEnd, next, lineStart, lineStart + next.length);
        return;
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        var pos = ta.selectionStart;
        if (pos == null || pos !== ta.selectionEnd) return;
        var v = ta.value;
        var ls = v.lastIndexOf('\n', pos - 1) + 1;
        var cur = v.slice(ls, pos);
        var mTask = cur.match(/^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/);
        var mUl = !mTask && cur.match(/^(\s*[-*+]\s+)(.*)$/);
        var mOl = !mTask && !mUl && cur.match(/^(\s*)(\d+)(\.\s+)(.*)$/);
        var mQuote = !mTask && !mUl && !mOl && cur.match(/^(\s*>\s?)(.*)$/);
        if (mTask) {
          e.preventDefault();
          if (!mTask[2].trim()) {
            replaceRangeWithUndo(ta, ls, pos, '', ls, ls);
          } else {
            var nextTask = '\n' + mTask[1].replace(/\[[xX]\]/, '[ ]');
            replaceRangeWithUndo(ta, pos, pos, nextTask, pos + nextTask.length, pos + nextTask.length);
          }
        } else if (mUl) {
          e.preventDefault();
          if (!mUl[2].trim()) replaceRangeWithUndo(ta, ls, pos, '', ls, ls);
          else {
            var nextUl = '\n' + mUl[1];
            replaceRangeWithUndo(ta, pos, pos, nextUl, pos + nextUl.length, pos + nextUl.length);
          }
        } else if (mOl) {
          e.preventDefault();
          if (!mOl[4].trim()) replaceRangeWithUndo(ta, ls, pos, '', ls, ls);
          else {
            var nextOl = '\n' + mOl[1] + (parseInt(mOl[2], 10) + 1) + mOl[3];
            replaceRangeWithUndo(ta, pos, pos, nextOl, pos + nextOl.length, pos + nextOl.length);
          }
        } else if (mQuote) {
          e.preventDefault();
          if (!mQuote[2].trim()) replaceRangeWithUndo(ta, ls, pos, '', ls, ls);
          else {
            var nextQ = '\n' + mQuote[1];
            replaceRangeWithUndo(ta, pos, pos, nextQ, pos + nextQ.length, pos + nextQ.length);
          }
        }
      }
    });
  }

  /* ---------- 编辑器内查找与替换（Ctrl/Cmd+Shift+F） ---------- */
  var resetFindBar = function () {};

  function initFindReplace() {
    var wrap = $('#find-bar-wrap');
    var bar = $('#find-bar');
    var toggleBtn = $('#btn-find-toggle');
    var findInput = $('#find-input');
    var repInput = $('#replace-input');
    var countEl = $('#find-count');
    var caseChk = $('#find-case');
    var ta = $('#f-content');
    if (!bar || !toggleBtn || !findInput || !ta) return;

    var matches = [];
    var curIdx = -1;
    var hasNavigated = false;
    var findCloseTimer = 0;

    function isFindOpen() {
      return wrap ? (!wrap.hidden && wrap.classList.contains('is-open')) : !bar.hidden;
    }

    function computeMatches() {
      matches = [];
      var needle = findInput.value;
      if (!needle) {
        curIdx = -1;
        hasNavigated = false;
        if (countEl) countEl.textContent = '0/0';
        return;
      }
      var hay = ta.value;
      var hCmp = caseChk && caseChk.checked ? hay : hay.toLowerCase();
      var nCmp = caseChk && caseChk.checked ? needle : needle.toLowerCase();
      var pos = 0;
      while (true) {
        var idx = hCmp.indexOf(nCmp, pos);
        if (idx < 0) break;
        matches.push([idx, idx + needle.length]);
        pos = idx + Math.max(1, needle.length);
        if (matches.length >= 2000) break;
      }
      if (!matches.length) {
        curIdx = -1;
        hasNavigated = false;
      } else if (curIdx < 0 || curIdx >= matches.length) {
        curIdx = 0;
      }
      if (countEl) countEl.textContent = matches.length ? ((curIdx + 1) + '/' + matches.length) : '0/0';
    }

    function jumpToMatch(idx, focusEditor) {
      if (!matches.length) return;
      curIdx = ((idx % matches.length) + matches.length) % matches.length;
      hasNavigated = true;
      if (countEl) countEl.textContent = (curIdx + 1) + '/' + matches.length;
      var range = matches[curIdx];
      if (focusEditor) ta.focus();
      ta.setSelectionRange(range[0], range[1]);
      var beforeLines = ta.value.slice(0, range[0]).split('\n').length;
      var totalLines = Math.max(1, ta.value.split('\n').length);
      ta.scrollTop = Math.max(0, Math.round((beforeLines / totalLines) * ta.scrollHeight - ta.clientHeight * 0.35));
    }

    function openFind() {
      clearTimeout(findCloseTimer);
      if (wrap) {
        wrap.hidden = false;
        void wrap.offsetWidth;
        requestAnimationFrame(function () { wrap.classList.add('is-open'); });
      } else {
        bar.hidden = false;
      }
      toggleBtn.setAttribute('aria-expanded', 'true');
      toggleBtn.classList.add('on');
      var selText = ta.value.slice(ta.selectionStart || 0, ta.selectionEnd || 0);
      if (selText && selText.length <= 80 && selText.indexOf('\n') < 0) {
        findInput.value = selText;
      }
      curIdx = 0;
      hasNavigated = false;
      computeMatches();
      findInput.focus();
      findInput.select();
    }

    function closeFind(silent) {
      toggleBtn.setAttribute('aria-expanded', 'false');
      toggleBtn.classList.remove('on');
      if (wrap) {
        wrap.classList.remove('is-open');
        clearTimeout(findCloseTimer);
        findCloseTimer = setTimeout(function () {
          if (!wrap.classList.contains('is-open')) wrap.hidden = true;
        }, silent ? 0 : 260);
      } else {
        bar.hidden = true;
      }
      if (!silent) ta.focus();
    }

    resetFindBar = function () {
      matches = [];
      curIdx = -1;
      hasNavigated = false;
      findInput.value = '';
      if (repInput) repInput.value = '';
      if (countEl) countEl.textContent = '0/0';
      closeFind(true);
    };

    toggleBtn.addEventListener('click', function () {
      if (!isFindOpen()) openFind(); else closeFind(false);
    });
    $('#btn-find-close').addEventListener('click', function () { closeFind(false); });
    findInput.addEventListener('input', function () {
      curIdx = 0;
      hasNavigated = false;
      computeMatches();
      if (matches.length) jumpToMatch(0, false);
    });
    ta.addEventListener('input', function () {
      if (isFindOpen()) computeMatches();
    });
    if (caseChk) caseChk.addEventListener('change', function () { curIdx = 0; hasNavigated = false; computeMatches(); });
    findInput.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeFind(false); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        computeMatches();
        if (!matches.length) return;
        var target = !hasNavigated ? 0 : (e.shiftKey ? curIdx - 1 : curIdx + 1);
        jumpToMatch(target, false);
      }
    });
    $('#btn-find-next').addEventListener('click', function () {
      computeMatches();
      if (!matches.length) return;
      jumpToMatch(hasNavigated ? curIdx + 1 : 0, true);
    });
    $('#btn-find-prev').addEventListener('click', function () {
      computeMatches();
      if (!matches.length) return;
      jumpToMatch(hasNavigated ? curIdx - 1 : matches.length - 1, true);
    });
    $('#btn-replace-one').addEventListener('click', function () {
      computeMatches();
      if (!matches.length || curIdx < 0) { toast('未找到匹配内容'); return; }
      var r = matches[curIdx];
      var rep = repInput ? repInput.value : '';
      var afterPos = r[0] + rep.length;
      replaceRangeWithUndo(ta, r[0], r[1], rep, r[0], afterPos);
      computeMatches();
      if (matches.length) {
        var nextIdx = 0;
        for (var i = 0; i < matches.length; i++) {
          if (matches[i][0] >= afterPos) { nextIdx = i; break; }
        }
        jumpToMatch(nextIdx, false);
      }
    });
    $('#btn-replace-all').addEventListener('click', function () {
      computeMatches();
      if (!matches.length) { toast('未找到匹配内容'); return; }
      var count = matches.length;
      var rep = repInput ? repInput.value : '';
      var out = [];
      var last = 0;
      for (var i = 0; i < matches.length; i++) {
        out.push(ta.value.slice(last, matches[i][0]));
        out.push(rep);
        last = matches[i][1];
      }
      out.push(ta.value.slice(last));
      replaceRangeWithUndo(ta, 0, ta.value.length, out.join(''), 0, 0);
      computeMatches();
      toast('已替换全部 ' + count + ' 处');
    });

    document.addEventListener('keydown', function (e) {
      if (currentView !== 'edit') return;
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && String(e.key || '').toLowerCase() === 'f') {
        e.preventDefault();
        openFind();
      }
    });
  }

  /* ---------- 正文标题大纲快速跳转 ---------- */
  function initOutlineMenu() {
    var btn = $('#btn-outline');
    var menu = $('#outline-menu');
    var ta = $('#f-content');
    if (!btn || !menu || !ta) return;

    function closeOutline() {
      setPopoverMenuOpen(menu, btn, false);
    }

    function extractHeadings(src) {
      var lines = String(src || '').split('\n');
      var res = [];
      var fence = null;
      var offset = 0;
      for (var i = 0; i < lines.length; i++) {
        var ln = lines[i];
        var fm = ln.match(/^\s*(`{3,}|~{3,})/);
        if (fm) {
          var ch = fm[1].charAt(0), len = fm[1].length;
          if (!fence) fence = { ch: ch, len: len };
          else if (fence.ch === ch && len >= fence.len && /^\s*[`~]+\s*$/.test(ln)) fence = null;
        } else if (!fence) {
          var hm = ln.match(/^(#{1,4})\s+(.+?)\s*#*$/);
          if (hm) {
            res.push({ level: hm[1].length, text: hm[2].trim(), offset: offset, len: ln.length, line: i });
          }
        }
        offset += ln.length + 1;
      }
      return res;
    }

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var willOpen = menu.hidden || menu.classList.contains('is-closing');
      if (!willOpen) { closeOutline(); return; }
      var heads = extractHeadings(ta.value);
      if (!heads.length) {
        menu.innerHTML = '<div class="outline-empty">正文里还没有 # 标题</div>';
      } else {
        menu.innerHTML = heads.map(function (h, i) {
          return '<button type="button" role="menuitem" class="outline-item lvl-' + h.level +
            '" data-off="' + h.offset + '" data-len="' + h.len + '" data-line="' + h.line + '">' +
            esc(h.text) + '</button>';
        }).join('');
      }
      setPopoverMenuOpen(menu, btn, true);
    });

    menu.addEventListener('click', function (e) {
      var item = e.target.closest ? e.target.closest('.outline-item') : null;
      if (!item) return;
      e.stopPropagation();
      var off = parseInt(item.getAttribute('data-off'), 10) || 0;
      var len = parseInt(item.getAttribute('data-len'), 10) || 0;
      var line = parseInt(item.getAttribute('data-line'), 10) || 0;
      closeOutline();
      if (effectiveEditMode() === 'preview') {
        applyEditMode(window.innerWidth >= SPLIT_MIN_WIDTH ? 'split' : 'write', false);
      }
      ta.focus();
      ta.setSelectionRange(off, off + len);
      var totalLines = Math.max(1, ta.value.split('\n').length);
      ta.scrollTop = Math.max(0, Math.round((line / totalLines) * ta.scrollHeight - 40));
    });

    document.addEventListener('click', function (e) {
      if (!menu.hidden && (!e.target.closest || !e.target.closest('.outline-picker'))) {
        closeOutline();
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); closeOutline(); btn.focus(); }
    });
  }

  /* ---------- 轻量 JS 撤销/重做栈（兼容不依赖废弃 execCommand 的现代浏览器） ---------- */
  var undoStacks = new WeakMap();

  function getUndoStack(ta) {
    var st = undoStacks.get(ta);
    if (!st) {
      st = { undo: [], redo: [], timer: 0 };
      undoStacks.set(ta, st);
    }
    return st;
  }

  function resetUndoStack(ta) {
    if (!ta) return;
    var st = getUndoStack(ta);
    clearTimeout(st.timer);
    st.undo = [{ value: ta.value, start: ta.selectionStart || 0, end: ta.selectionEnd || 0 }];
    st.redo = [];
  }

  function pushUndoSnapshot(ta) {
    if (!ta) return;
    var st = getUndoStack(ta);
    var cur = { value: ta.value, start: ta.selectionStart || 0, end: ta.selectionEnd || 0 };
    var top = st.undo[st.undo.length - 1];
    if (top && top.value === cur.value) {
      top.start = cur.start;
      top.end = cur.end;
      return;
    }
    st.undo.push(cur);
    if (st.undo.length > 80) st.undo.shift();
    st.redo = [];
  }

  function bindUndoTracker(ta) {
    if (!ta || ta.__eeUndoBound) return;
    ta.__eeUndoBound = true;
    resetUndoStack(ta);
    ta.addEventListener('input', function () {
      var st = getUndoStack(ta);
      clearTimeout(st.timer);
      st.timer = setTimeout(function () { pushUndoSnapshot(ta); }, 320);
    });
  }

  function runUndo(ta) {
    if (!ta) return false;
    pushUndoSnapshot(ta);
    var st = getUndoStack(ta);
    if (st.undo.length <= 1) return false;
    var cur = st.undo.pop();
    st.redo.push(cur);
    var prev = st.undo[st.undo.length - 1];
    ta.focus();
    ta.value = prev.value;
    ta.setSelectionRange(prev.start, prev.end);
    return true;
  }

  function runRedo(ta) {
    if (!ta) return false;
    var st = getUndoStack(ta);
    if (!st.redo.length) return false;
    var next = st.redo.pop();
    st.undo.push(next);
    ta.focus();
    ta.value = next.value;
    ta.setSelectionRange(next.start, next.end);
    return true;
  }

  /* ---------- Markdown 格式化工具栏与快捷键 ---------- */
  function replaceRangeWithUndo(ta, start, end, text, nextSelStart, nextSelEnd) {
    pushUndoSnapshot(ta);
    ta.focus();
    ta.selectionStart = start;
    ta.selectionEnd = end;
    var ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch (e) { ok = false; }
    if (!ok) {
      ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    }
    var s0 = nextSelStart != null ? nextSelStart : (start + text.length);
    var s1 = nextSelEnd != null ? nextSelEnd : s0;
    ta.selectionStart = s0;
    ta.selectionEnd = s1;
    pushUndoSnapshot(ta);
    var part = ta.id === 'f-ai' ? 'ai' : 'body';
    afterTextEdit(part);
    scheduleLivePreview(true, part);
  }

  function wrapInline(ta, before, after, placeholder) {
    var start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
    var end = ta.selectionEnd == null ? start : ta.selectionEnd;
    var selected = ta.value.slice(start, end);

    // 防止单字符 * 误拆 ** 粗体，或单字符 $ 误拆 $$ 块级公式
    var sameMarker = before.length === 1 && before === after;
    var outerLeft = start - before.length > 0 ? ta.value.charAt(start - before.length - 1) : '';
    var outerRight = ta.value.charAt(end + after.length);
    var isDoubleBoundary = sameMarker && (outerLeft === before || outerRight === after);

    if (selected && !isDoubleBoundary &&
        ta.value.slice(Math.max(0, start - before.length), start) === before &&
        ta.value.slice(end, end + after.length) === after) {
      replaceRangeWithUndo(
        ta,
        start - before.length,
        end + after.length,
        selected,
        start - before.length,
        start - before.length + selected.length
      );
      return;
    }

    var body = selected || placeholder;
    var inserted = before + body + after;
    replaceRangeWithUndo(
      ta,
      start,
      end,
      inserted,
      start + before.length,
      start + before.length + body.length
    );
  }

  function prefixLines(ta, prefix, placeholder) {
    var start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
    var end = ta.selectionEnd == null ? start : ta.selectionEnd;
    var val = ta.value;
    var lineStart = val.lastIndexOf('\n', start - 1) + 1;
    var lineEnd = val.indexOf('\n', end);
    if (lineEnd < 0) lineEnd = val.length;
    var block = val.slice(lineStart, lineEnd);

    if (!block.trim()) {
      var text = prefix + placeholder;
      replaceRangeWithUndo(
        ta,
        lineStart,
        lineEnd,
        text,
        lineStart + prefix.length,
        lineStart + text.length
      );
      return;
    }

    var lines = block.split('\n');
    var allPrefixed = lines.every(function (l) { return l.indexOf(prefix) === 0; });
    var next = lines.map(function (l) {
      if (allPrefixed) return l.slice(prefix.length);
      return prefix + l.replace(/^#{1,6}\s+/, '');
    }).join('\n');
    replaceRangeWithUndo(ta, lineStart, lineEnd, next, lineStart, lineStart + next.length);
  }

  function insertBlockSnippet(ta, snippet, selectFrom, selectLen) {
    var start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
    var end = ta.selectionEnd == null ? start : ta.selectionEnd;
    var before = ta.value.slice(0, start);
    var after = ta.value.slice(end);
    var head = (before && !/\n\n$/.test(before)) ? (/\n$/.test(before) ? '\n' : '\n\n') : '';
    var tail = (after && !/^\n\n/.test(after)) ? (/^\n/.test(after) ? '\n' : '\n\n') : '';
    var full = head + snippet + tail;
    var s0 = start + head.length + (selectFrom || 0);
    var s1 = s0 + (selectLen || 0);
    replaceRangeWithUndo(ta, start, end, full, s0, s1);
  }

  function applyFormat(kind, extra) {
    var ta = $('#f-content');
    if (!ta) return;
    if (effectiveEditMode() === 'preview') {
      applyEditMode(window.innerWidth >= SPLIT_MIN_WIDTH ? 'split' : 'write', false);
    }

    var start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
    var end = ta.selectionEnd == null ? start : ta.selectionEnd;
    var selected = ta.value.slice(start, end);

    if (kind === 'h2') return prefixLines(ta, '## ', '二级标题');
    if (kind === 'h3') return prefixLines(ta, '### ', '三级标题');
    if (kind === 'bold') return wrapInline(ta, '**', '**', '粗体文字');
    if (kind === 'italic') return wrapInline(ta, '*', '*', '斜体文字');
    if (kind === 'strike') return wrapInline(ta, '~~', '~~', '删除线文字');
    if (kind === 'quote') return prefixLines(ta, '> ', '引用内容');
    if (kind === 'math-inline') return wrapInline(ta, '$', '$', 'E = mc^2');

    if (kind === 'callout') {
      var type = extra || 'NOTE';
      var bodyText = selected
        ? selected.split('\n').map(function (l) { return '> ' + l; }).join('\n')
        : '> 在这里写提示内容';
      var snip = '> [!' + type + ']\n' + bodyText;
      var selOff = ('> [!' + type + ']\n> ').length;
      return insertBlockSnippet(ta, snip, selOff, selected ? 0 : '在这里写提示内容'.length);
    }

    if (kind === 'code') {
      var codeBody = selected || '// 在这里输入代码';
      var codeSnip = '```js\n' + codeBody + '\n```';
      return insertBlockSnippet(ta, codeSnip, 6, codeBody.length);
    }

    if (kind === 'math-block') {
      var formula = selected || '\\int_0^1 x^2\\,dx = \\frac{1}{3}';
      var mathSnip = '$$\n' + formula + '\n$$';
      return insertBlockSnippet(ta, mathSnip, 3, formula.length);
    }

    if (kind === 'table') {
      var tbl = '| 列一 | 列二 | 列三 |\n| :--- | :---: | ---: |\n| 内容 | 内容 | 内容 |';
      return insertBlockSnippet(ta, tbl, 2, 2);
    }

    if (kind === 'format-md') {
      var orig = ta.value;
      var formatted = formatMarkdownText(orig);
      if (formatted === orig) { toast('排版已经很整洁，无需调整'); return; }
      var pos = Math.min(ta.selectionStart || 0, formatted.length);
      replaceRangeWithUndo(ta, 0, orig.length, formatted, pos, pos);
      toast('已完成中英文空格与空行排版（可 Ctrl+Z 撤销）');
      return;
    }

    if (kind === 'link') {
      if (selected && /^https?:\/\/\S+$/i.test(selected.trim())) {
        var urlText = selected.trim();
        var linkStr = '[链接文字](' + urlText + ')';
        return replaceRangeWithUndo(ta, start, end, linkStr, start + 1, start + 5);
      }
      var label = selected || '链接文字';
      var out = '[' + label + '](https://)';
      var urlStart = start + label.length + 3;
      return replaceRangeWithUndo(ta, start, end, out, urlStart, urlStart + 'https://'.length);
    }
  }

  function initFormatToolbar() {
    var tb = $('#md-toolbar');
    var calloutBtn = $('#btn-callout');
    var calloutMenu = $('#callout-menu');
    if (!tb) return;

    function closeCalloutMenu() {
      setPopoverMenuOpen(calloutMenu, calloutBtn, false);
    }

    tb.addEventListener('click', function (e) {
      var co = e.target.closest ? e.target.closest('button[data-callout]') : null;
      if (co) {
        e.stopPropagation();
        closeCalloutMenu();
        applyFormat('callout', co.getAttribute('data-callout'));
        return;
      }
      var btn = e.target.closest ? e.target.closest('button[data-fmt]') : null;
      if (!btn) return;
      var fmt = btn.getAttribute('data-fmt');
      if (fmt === 'callout-menu') {
        e.stopPropagation();
        if (calloutMenu) {
          var willOpen = calloutMenu.hidden || calloutMenu.classList.contains('is-closing');
          setPopoverMenuOpen(calloutMenu, calloutBtn, willOpen);
        }
        return;
      }
      closeCalloutMenu();
      applyFormat(fmt);
    });

    document.addEventListener('click', function (e) {
      if (calloutMenu && !calloutMenu.hidden &&
          (!e.target.closest || !e.target.closest('.callout-picker'))) {
        closeCalloutMenu();
      }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && calloutMenu && !calloutMenu.hidden) {
        e.preventDefault();
        closeCalloutMenu();
        if (calloutBtn) calloutBtn.focus();
      }
    });

    // 编辑器内快捷键：Ctrl/Cmd + B / I / K / Shift+X
    var ta = $('#f-content');
    if (ta) {
      ta.addEventListener('keydown', function (e) {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        var k = String(e.key || '').toLowerCase();
        if (k === 'b') { e.preventDefault(); applyFormat('bold'); }
        else if (k === 'i') { e.preventDefault(); applyFormat('italic'); }
        else if (k === 'k') { e.preventDefault(); applyFormat('link'); }
        else if (k === 'x' && e.shiftKey) { e.preventDefault(); applyFormat('strike'); }
      });
    }
  }

  function cleanSourceUrl(raw) {
    var s = String(raw || '').trim();
    if (!s || !/^https?:\/\//i.test(s)) return s;
    try {
      var u = new URL(s);
      var dropKeys = [];
      u.searchParams.forEach(function (_, k) {
        if (/^(?:share_code|utm_[a-z0-9_]+|fbclid|gclid|spm|vd_source)$/i.test(k)) {
          dropKeys.push(k);
        }
      });
      dropKeys.forEach(function (k) { u.searchParams.delete(k); });
      return u.toString();
    } catch (e) {
      return s;
    }
  }

  function syncAiRestoreBtn() {
    var btn = $('#btn-ai-restore-prev');
    if (btn) btn.hidden = !state.prevAiSnapshot;
  }

  function openEditor(post) {
    abortAiGenerate(true);
    resetFindBar();
    state.isNew = !post;
    state.newDraftSlot = post ? '' : ('new-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5));
    state.openedDraftKey = '';
    state.prevAiSnapshot = '';
    syncAiRestoreBtn();
    var ideasBox = $('#ai-title-ideas');
    if (ideasBox) { ideasBox.hidden = true; ideasBox.innerHTML = ''; }

    if (post) {
      state.editing = shallowCopy(post);
      state.editing.tags = (post.tags || []).slice();
      state.editing.lede = post.lede || '';
      state.editing.ai = post.ai || '';
      state.editing.content = post.content || '';
    } else {
      state.editing = {
        id: '', title: '', date: todayISO(), tags: [], lede: '', ai: '',
        aiOff: false, content: '', author: '', hidden: false
      };
    }
    state.original = JSON.parse(JSON.stringify(state.editing));

    $('#edit-mode').textContent = state.isNew ? '新文章' : ('编辑 · ' + state.editing.id);
    fillForm(state.editing);
    resetUndoStack($('#f-content'));
    resetUndoStack($('#f-ai'));
    state.original = readForm();
    state.editing = shallowCopy(state.original);
    state.editing.tags = (state.original.tags || []).slice();
    syncDiffButton();
    updateStagedImagesHint();

    var draft = state.editing.id ? readDraft(state.editing.id) : null;
    var banner = $('#draft-banner');
    if (draft && draft.post && !postsEqualForDraft(draft.post, state.original)) {
      $('#draft-text').textContent =
        '有一份未保存的草稿（' + fmtWhen(draft.at) + '），要恢复吗？';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }

    var preferredMode = window.innerWidth >= SPLIT_MIN_WIDTH ? 'split' : 'write';
    try {
      var savedMode = localStorage.getItem(EDIT_MODE_KEY);
      if (savedMode === 'write' || savedMode === 'split' || savedMode === 'preview') {
        preferredMode = savedMode;
      }
    } catch (e) {}

    show('edit');
    applyEditMode(preferredMode, false);
  }

  function backToList() {
    if (isDirty() && !confirm('有改动还没保存，确定要离开吗？\n（改动会留成草稿，下次可以恢复）')) {
      return;
    }
    saveDraft();
    clearTimeout(draftTimer);
    renderList();
    show('list', state.editing && state.editing.id);
  }

  function doSave() {
    var srcEl = $('#f-source');
    if (srcEl && srcEl.value.trim()) {
      var cleanedSrc = cleanSourceUrl(srcEl.value);
      if (cleanedSrc !== srcEl.value.trim()) srcEl.value = cleanedSrc;
    }
    var post = readForm();

    if (!post.title) { toast('标题还没写', true); $('#f-title').focus(); return; }
    if (post.title.length > 120) { toast('标题太长了', true); return; }
    if (!post.content.trim()) { toast('正文还是空的', true); $('#f-content').focus(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(post.date)) { toast('日期格式不对', true); return; }
    if (post.author && post.author.length > 60) {
      toast('作者名太长了', true); $('#f-author').focus(); return;
    }
    if (post.source && !/^https?:\/\/\S+$/i.test(post.source)) {
      toast('原文链接需以 http:// 或 https:// 开头且不含空格', true);
      $('#f-source').focus();
      return;
    }
    var tooLongTag = (post.tags || []).filter(function (t) { return t.length > MAX_TAG_LEN; })[0];
    if (tooLongTag) {
      toast('标签「' + tooLongTag + '」超过 ' + MAX_TAG_LEN + ' 字限制', true);
      $('#f-tags').focus();
      return;
    }
    var scRaw = String($('#f-score').value || '').trim();
    if (scRaw && !/^(?:100|[0-9]|[1-9][0-9])$/.test(scRaw)) {
      toast('值得阅读程度要填 0–100 的整数', true); $('#f-score').focus(); return;
    }

    var prevPosts = state.posts.slice();
    var list = state.posts.slice();
    var idx = post.id ? list.findIndex(function (p) { return p.id === post.id; }) : -1;
    var created = idx < 0;
    var wasHidden = created ? true : (list[idx] && list[idx].hidden === true);
    var hiddenOnly = Boolean(post.hidden === true && wasHidden);

    if (created) {
      var taken = new Set();
      list.forEach(function (p) { taken.add(p.id); });
      post.id = makeId(post.title, taken);
      list.push(post);
    } else {
      list[idx] = post;
    }
    state.posts = list.sort(byDateDesc);

    var btn = $('#btn-save');
    btn.disabled = true;
    btn.textContent = '准备数据…';

    var curDraftSlotKey = activeDraftKey();
    delay(0).then(function () {
      return commitAtomic((created ? '新文章：' : '更新：') + post.title, post, {
        hiddenOnly: hiddenOnly,
        onProgress: function (msg) {
          if (btn && btn.disabled && msg) btn.textContent = msg;
        }
      });
    })
      .then(function (data) {
        clearDraft(post.id);
        try { localStorage.removeItem(curDraftSlotKey); } catch (e) {}
        if (state.openedDraftKey) {
          try { localStorage.removeItem(state.openedDraftKey); } catch (e) {}
          state.openedDraftKey = '';
        }
        state.newDraftSlot = '';
        state.prevAiSnapshot = '';
        syncAiRestoreBtn();
        state.original = JSON.parse(JSON.stringify(post));
        state.editing = post;
        renderList();
        show('list', post.id);
        var sha = data && data.commit && data.commit.sha ? data.commit.sha.slice(0, 7) : '';
        var imgNote = (data && data.imageCount) ? ('（含 ' + data.imageCount + ' 张配图）') : '';
        if (data && data.hiddenOnly) {
          toast('已私密保存至私有库' + (sha ? '（' + sha + '）' : '') + '，未触动公开站点');
        } else {
          toast('已原子发布' + (sha ? '（' + sha + '）' : '') + imgNote +
                (post.hidden ? '（已隐藏，公开索引与静态页已清理）'
                             : '，静态页 / 搜索索引 / RSS / JSON Feed / Sitemap 已同步'));
        }
      })
      .catch(function (err) {
        if (!err || !err.vaultSaved) {
          state.posts = prevPosts;
        }
        toast(err.message, true);
      })
      .then(function () {
        btn.disabled = false;
        btn.textContent = '保存并发布';
      });
  }

  function doDelete(id, title) {
    if (state.deleteBusy) { toast('正在处理上一条删除，请稍候…'); return; }
    if (!confirm('确定删掉《' + title + '》吗？\n删除前会在本地草稿箱留一份备份，防止手滑误删。')) return;

    state.deleteBusy = true;
    var removed = state.posts.filter(function (p) { return p.id === id; })[0];
    var backupKey = '';
    var backupSaved = false;
    if (removed) {
      backupKey = DRAFT_PREFIX + 'del-' + id + '-' + Date.now();
      try {
        var bak = shallowCopy(removed);
        bak.id = '';
        localStorage.setItem(backupKey,
          JSON.stringify({ post: bak, at: Date.now(), deletedBackup: true }));
        backupSaved = true;
      } catch (e) { backupSaved = false; }
    }
    var prevPosts = state.posts.slice();
    state.posts = state.posts.filter(function (p) { return p.id !== id; });

    var orderHasId = state.order && Array.isArray(state.order.ids) && state.order.ids.indexOf(id) >= 0;
    var nextOrder = orderHasId
      ? { ids: state.order.ids.filter(function (x) { return x !== id; }), tags: (state.order.tags || []).slice() }
      : null;

    commitAtomic('删除：' + title, removed || { id: id, title: title }, { deleted: true, orderPayload: nextOrder })
      .then(function () {
        clearDraft(id);
        renderList();
        toast(backupSaved
          ? '已删除并清理线上静态页与索引（草稿箱已留本地备份）'
          : '已删除并清理线上静态页与索引（本地存储已满，未能保存删除备份）');
      })
      .catch(function (err) {
        state.posts = prevPosts;
        if (backupSaved && backupKey) {
          try { localStorage.removeItem(backupKey); } catch (e) {}
        }
        renderList();
        toast(err.message, true);
      })
      .then(function () {
        state.deleteBusy = false;
      });
  }

  /* ======================================================================
     客户端自动图片优化与上传（粘贴 / 拖拽 / 选择文件）
     - JPEG / PNG / BMP 等自动通过 Canvas 压缩并转 WebP（最大宽 1920px，质量 0.85）
     - 自动跳过 GIF（保动画）与 SVG（保矢量）
     - 若未缩放且 WebP 体积不小于原图，则自动保留原图
     - 上传完成后提示压缩前后体积与节省比例
     ====================================================================== */

  function extFromFile(file) {
    var mime = String((file && file.type) || '').toLowerCase();
    var name = String((file && file.name) || '').toLowerCase();
    if (mime.indexOf('gif') >= 0 || /\.gif$/.test(name)) return 'gif';
    if (mime.indexOf('svg') >= 0 || /\.svg$/.test(name)) return 'svg';
    if (mime.indexOf('webp') >= 0 || /\.webp$/.test(name)) return 'webp';
    if (mime.indexOf('png') >= 0 || /\.png$/.test(name)) return 'png';
    if (mime.indexOf('bmp') >= 0 || /\.bmp$/.test(name)) return 'bmp';
    if (mime.indexOf('jpeg') >= 0 || mime.indexOf('jpg') >= 0 || /\.jpe?g$/.test(name)) return 'jpg';
    return 'png';
  }

  /* 检查 WebP 是否为动图（RIFF / WEBP / VP8X + ANIM 标志位 0x02），动图直接保留原文件不经 Canvas 拍平 */
  function isAnimatedWebp(file) {
    if (!file || typeof file.slice !== 'function') return Promise.resolve(false);
    return new Promise(function (resolve) {
      var slice = file.slice(0, 64);
      if (typeof slice.arrayBuffer === 'function') {
        slice.arrayBuffer().then(function (buf) {
          var b = new Uint8Array(buf);
          if (b.length >= 21 &&
              b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
              b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 &&
              b[12] === 0x56 && b[13] === 0x50 && b[14] === 0x38 && b[15] === 0x58) {
            resolve((b[20] & 0x02) !== 0);
            return;
          }
          resolve(false);
        }).catch(function () { resolve(false); });
      } else {
        resolve(false);
      }
    });
  }

  function optimizeImage(file) {
    var origBytes = file.size || 0;
    var origExt = extFromFile(file);

    // P0-2 安全加固：禁止上传原始 SVG（SVG 可内嵌可执行脚本造成同源存储型 XSS）
    if (origExt === 'svg') {
      return Promise.reject(new Error('出于安全限制，不支持上传 SVG 矢量图（请转为 PNG/WebP 后上传）'));
    }

    // 跳过 GIF，保持动图原格式
    if (origExt === 'gif') {
      return Promise.resolve({
        blob: file,
        ext: origExt,
        origBytes: origBytes,
        outBytes: origBytes,
        optimized: false
      });
    }

    var animCheck = origExt === 'webp' ? isAnimatedWebp(file) : Promise.resolve(false);
    return animCheck.then(function (isAnim) {
      if (isAnim) {
        return {
          blob: file,
          ext: origExt,
          origBytes: origBytes,
          outBytes: origBytes,
          optimized: false
        };
      }
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(file);
        var img = new Image();

        img.onload = function () {
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          URL.revokeObjectURL(url);
          if (!w || !h) { reject(new Error('读不出这张图的尺寸')); return; }

          var scaleW = w > IMG_MAX_WIDTH ? (IMG_MAX_WIDTH / w) : 1;
          var scaleH = h > IMG_MAX_HEIGHT ? (IMG_MAX_HEIGHT / h) : 1;
          var scaleP = (w * h > IMG_MAX_PIXELS) ? Math.sqrt(IMG_MAX_PIXELS / (w * h)) : 1;
          var scale = Math.min(scaleW, scaleH, scaleP);
          var tw = Math.max(1, Math.round(w * scale));
          var th = Math.max(1, Math.round(h * scale));

          var canvas = document.createElement('canvas');
          canvas.width = tw;
          canvas.height = th;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, tw, th);

          canvas.toBlob(function (blob) {
            if (!blob) {
              resolve({
                blob: file, ext: origExt, w: w, h: h,
                origBytes: origBytes, outBytes: origBytes, optimized: false
              });
              return;
            }
            var actual = String(blob.type || '').toLowerCase();
            var outExt = actual.indexOf('webp') >= 0 ? 'webp'
                       : actual.indexOf('png') >= 0 ? 'png' : 'jpg';

            var notSmaller = origBytes > 0 && blob.size >= origBytes;
            if ((scale === 1 && notSmaller) || (outExt !== 'webp' && notSmaller && origExt !== 'bmp')) {
              resolve({
                blob: file,
                ext: origExt,
                w: w,
                h: h,
                origBytes: origBytes,
                outBytes: origBytes,
                optimized: false
              });
              return;
            }

            resolve({
              blob: blob,
              ext: outExt,
              w: tw,
              h: th,
              origBytes: origBytes,
              outBytes: blob.size,
              optimized: true
            });
          }, 'image/webp', IMG_QUALITY);
        };

        img.onerror = function () {
          URL.revokeObjectURL(url);
          reject(new Error('浏览器无法解码这张图片（如 HEIC），请先转成 JPG/PNG 再传'));
        };

        img.src = url;
      });
    });
  }

  function blobToB64(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () {
        var s = String(fr.result || '');
        var comma = s.indexOf(',');
        if (comma < 0) { reject(new Error('读文件失败')); return; }
        resolve(s.slice(comma + 1));
      };
      fr.onerror = function () { reject(new Error('读文件失败')); };
      fr.readAsDataURL(blob);
    });
  }

  function imageName(ext) {
    var d = new Date();
    var day = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') +
              String(d.getDate()).padStart(2, '0');
    return 'img-' + day + '-' + Date.now().toString(36) +
           Math.random().toString(36).slice(2, 5) + '.' + ext;
  }

  function updateStagedImagesHint() {
    var hint = $('#image-hint');
    if (!hint) return;
    var n = state.stagedImages ? Object.keys(state.stagedImages).length : 0;
    hint.textContent = n > 0
      ? ('已暂存 ' + n + ' 张优化图片，点「保存并发布」时随文章原子提交（未引用自动跳过）')
      : IMG_HINT_IDLE;
  }

  /* 随文本地暂存图片（零提前 commit / 零孤立图）：优化为 WebP 后缓存在 state.stagedImages，发布时随正文一并原子提交 */
  function stageImage(file) {
    return optimizeImage(file).then(function (out) {
      return blobToB64(out.blob).then(function (b64) {
        var path = IMG_DIR + '/' + imageName(out.ext);
        state.stagedImages[path] = {
          b64: b64,
          blob: out.blob,
          ext: out.ext,
          origBytes: out.origBytes,
          outBytes: out.outBytes
        };
        try {
          state.uploadedPreviewUrls[path] = URL.createObjectURL(out.blob);
        } catch (e) {}
        return {
          path: path,
          w: out.w,
          h: out.h,
          origBytes: out.origBytes,
          outBytes: out.outBytes,
          optimized: out.optimized
        };
      });
    });
  }

  function insertAtCursor(ta, text) {
    var start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
    var end = ta.selectionEnd == null ? start : ta.selectionEnd;
    var before = ta.value.slice(0, start);
    var after = ta.value.slice(end);
    var head = (before && !/\n\n$/.test(before)) ? (/\n$/.test(before) ? '\n' : '\n\n') : '';
    var tail = (after && !/^\n\n/.test(after)) ? (/^\n/.test(after) ? '\n' : '\n\n') : '';
    var chunk = head + text + tail;
    replaceRangeWithUndo(ta, start, end, chunk, start + chunk.length, start + chunk.length);
  }

  function insertImages(files) {
    var list = [].slice.call(files || []);
    if (!list.length) return;

    var tooBig = list.filter(function (f) { return f.size > IMG_MAX_BYTES; });
    if (tooBig.length) {
      toast(tooBig.length + ' 张图超过 ' +
            Math.round(IMG_MAX_BYTES / 1024 / 1024) + 'MB，先压一下再传', true);
      list = list.filter(function (f) { return f.size <= IMG_MAX_BYTES; });
      if (!list.length) return;
    }

    var ta = $('#f-content');
    var btn = $('#btn-image');
    var hint = $('#image-hint');
    var done = 0, failed = 0, totalOrig = 0, totalOut = 0, anyOpt = false;

    if (btn) btn.disabled = true;

    function step(i) {
      if (i >= list.length) {
        if (btn) btn.disabled = false;
        updateStagedImagesHint();
        syncDiffButton();
        if (done > 0) {
          var sizeNote = '';
          if (anyOpt && totalOrig > totalOut && totalOrig > 0) {
            var savedPct = Math.round(((totalOrig - totalOut) / totalOrig) * 100);
            sizeNote = '（WebP 优化：' + formatBytes(totalOrig) + ' → ' +
                       formatBytes(totalOut) + '，节省 ' + savedPct + '%，发布时随文提交）';
          } else if (totalOut > 0) {
            sizeNote = '（保留原图 ' + formatBytes(totalOut) + '，发布时随文提交）';
          }
          toast(
            (failed ? ('已暂存 ' + done + ' 张，' + failed + ' 张失败') : ('已插入并暂存 ' + done + ' 张图片')) + sizeNote,
            failed > 0
          );
        } else if (failed > 0) {
          toast('图片处理失败（共 ' + failed + ' 张）', true);
        }
        state.editing = readForm();
        scheduleDraft();
        updateCount();
        scheduleLivePreview(true, 'body');
        return;
      }
      if (hint) hint.textContent = '正在本地优化暂存 ' + (i + 1) + ' / ' + list.length + '…';
      stageImage(list[i]).then(function (info) {
        insertAtCursor(ta, '![](' + info.path + ')');
        done++;
        totalOrig += info.origBytes || 0;
        totalOut += info.outBytes || 0;
        if (info.optimized) anyOpt = true;
      }).catch(function (err) {
        failed++;
        toast(err.message, true);
      }).then(function () { step(i + 1); });
    }

    step(0);
  }

  function initImageDrop() {
    var pane = $('#editor-pane');
    if (!pane) return;
    var depth = 0;

    function hasFiles(dt) {
      if (!dt) return false;
      if (dt.types && Array.prototype.indexOf.call(dt.types, 'Files') >= 0) return true;
      return !!(dt.files && dt.files.length);
    }

    pane.addEventListener('dragenter', function (e) {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      depth++;
      pane.classList.add('is-drop-over');
    });
    pane.addEventListener('dragover', function (e) {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    pane.addEventListener('dragleave', function (e) {
      if (!hasFiles(e.dataTransfer)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) pane.classList.remove('is-drop-over');
    });
    pane.addEventListener('drop', function (e) {
      depth = 0;
      pane.classList.remove('is-drop-over');
      var files = (e.dataTransfer && e.dataTransfer.files) || [];
      var imgs = [];
      for (var i = 0; i < files.length; i++) {
        if (/^image\/(?!svg)/i.test(files[i].type) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(files[i].name || '')) {
          imgs.push(files[i]);
        } else if (/svg/i.test(files[i].type || '') || /\.svg$/i.test(files[i].name || '')) {
          toast('出于安全限制，不支持拖拽上传 SVG 矢量图（请转为 PNG/WebP）', true);
        }
      }
      if (!imgs.length) return;
      e.preventDefault();
      insertImages(imgs);
    });
  }

  /* ======================================================================
     正文选区快捷编辑工具（剪切 / 复制 / 粘贴 / 删除 / 撤销 / 重做）
     ====================================================================== */

  var sel = { start: 0, end: 0 };

  function paintSelHint() {
    var el = $('#sel-hint');
    if (!el) return;
    var n = Math.max(0, sel.end - sel.start);
    el.textContent = n ? ('已选中 ' + n + ' 字') : '未选中文字';
    el.classList.toggle('on', n > 0);
  }

  function rememberSel() {
    var ta = $('#f-content');
    if (!ta || document.activeElement !== ta) return;
    sel.start = ta.selectionStart == null ? 0 : ta.selectionStart;
    sel.end = ta.selectionEnd == null ? sel.start : ta.selectionEnd;
    paintSelHint();
  }

  function restoreSel() {
    var ta = $('#f-content');
    ta.focus();
    ta.selectionStart = sel.start;
    ta.selectionEnd = sel.end;
    return ta;
  }

  function afterTextEdit(part) {
    afterFieldEdit(part || 'body');
    updateCount();
    rememberSel();
    paintSelHint();
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var tmp = document.createElement('textarea');
      tmp.value = text;
      tmp.setAttribute('readonly', '');
      tmp.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(tmp);
      tmp.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(tmp);
      ok ? resolve() : reject(new Error('复制失败'));
    });
  }

  function initTextTools() {
    var ta = $('#f-content');
    if (!ta || !$('#btn-cut')) return;

    ['select', 'keyup', 'mouseup', 'touchend', 'input', 'focus']
      .forEach(function (ev) { ta.addEventListener(ev, rememberSel); });
    document.addEventListener('selectionchange', rememberSel);

    function needSelection() {
      if (sel.end > sel.start) return true;
      toast('先选中要处理的文字', true);
      return false;
    }

    $('#btn-cut').addEventListener('click', function () {
      if (!needSelection()) return;
      var text = ta.value.slice(sel.start, sel.end);
      copyText(text).catch(function () {})
        .then(function () {
          replaceRangeWithUndo(ta, sel.start, sel.end, '', sel.start, sel.start);
          toast('已剪切 ' + text.length + ' 字');
        });
    });

    $('#btn-copy').addEventListener('click', function () {
      if (!needSelection()) return;
      var text = ta.value.slice(sel.start, sel.end);
      copyText(text).then(function () {
        toast('已复制 ' + text.length + ' 字');
      }).catch(function () {
        toast('复制失败，长按输入框用系统菜单试试', true);
      });
    });

    $('#btn-paste').addEventListener('click', function () {
      if (!navigator.clipboard || !navigator.clipboard.readText) {
        toast('这个浏览器不让读剪贴板，长按输入框用系统菜单粘贴', true);
        return;
      }
      navigator.clipboard.readText().then(function (text) {
        if (!text) { toast('剪贴板是空的'); return; }
        replaceRangeWithUndo(ta, sel.start, sel.end, text, sel.start + text.length, sel.start + text.length);
        toast('已粘贴 ' + text.length + ' 字');
      }).catch(function () {
        toast('读不到剪贴板，长按输入框用系统菜单粘贴', true);
      });
    });

    $('#btn-del').addEventListener('click', function () {
      if (!needSelection()) return;
      var n = sel.end - sel.start;
      replaceRangeWithUndo(ta, sel.start, sel.end, '', sel.start, sel.start);
      toast('已删除 ' + n + ' 字');
    });

    $('#btn-undo').addEventListener('click', function () {
      if (!runUndo(ta)) {
        restoreSel();
        try { document.execCommand('undo'); } catch (e) {}
      }
      afterTextEdit('body');
    });

    $('#btn-redo').addEventListener('click', function () {
      if (!runRedo(ta)) {
        restoreSel();
        try { document.execCommand('redo'); } catch (e) {}
      }
      afterTextEdit('body');
    });
  }

  function doExport() {
    var btn = $('#btn-export');
    if (btn) { btn.disabled = true; btn.textContent = '打包中…'; }
    var siteP = (state.site || state.siteMeta)
      ? Promise.resolve(state.site || state.siteMeta)
      : ghTextFile(sitePath(), CFG.branch || 'main', CFG.repo)
          .then(function (d) {
            var obj = parseFileJson(d.text, 'site.json');
            state.siteMeta = obj;
            return obj;
          })
          .catch(function () { return null; });
    siteP.then(function (siteObj) {
      var bundle = {
        version: 2,
        exportedAt: new Date().toISOString(),
        posts: state.posts,
        site: siteObj,
        order: state.order || { ids: [], tags: [] },
        drafts: listDrafts()
      };
      var blob = new Blob([jsonText(bundle)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'blog-backup-' + todayISO() + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      toast('已导出全站备份（' + state.posts.length + ' 篇文章 + 排序 + 站点信息 + 本地草稿）');
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = '导出全站备份'; }
    });
  }

  function sanitizeImportedPost(raw) {
    var clean = {
      id: String(raw.id).trim(),
      title: String(raw.title || '').trim(),
      date: String(raw.date || '').trim(),
      tags: raw.tags.map(function (t) { return String(t).trim(); }),
      content: String(raw.content || '')
    };
    if (typeof raw.lede === 'string' && raw.lede.trim()) clean.lede = raw.lede.trim();
    if (typeof raw.author === 'string' && raw.author.trim()) clean.author = raw.author.trim();
    if (typeof raw.source === 'string' && raw.source.trim()) clean.source = cleanSourceUrl(raw.source);
    if (raw.sourceGone === true) clean.sourceGone = true;
    if (raw.hidden === true) clean.hidden = true;
    if (typeof raw.ai === 'string' && raw.ai.trim()) clean.ai = raw.ai;
    if (raw.aiOff === true) clean.aiOff = true;
    if (typeof raw.score === 'number') clean.score = raw.score;
    return clean;
  }

  function doImportBackup(file) {
    if (!file) return;
    if (!guardBatch()) return;
    var fr = new FileReader();
    fr.onload = function () {
      var parsed = null;
      try { parsed = JSON.parse(String(fr.result || '')); }
      catch (e) { toast('备份文件不是合法的 JSON：' + e.message, true); return; }

      var incomingRaw = Array.isArray(parsed)
        ? parsed
        : (parsed && Array.isArray(parsed.posts) ? parsed.posts : null);
      if (!incomingRaw || !incomingRaw.length) {
        toast('未在备份文件中找到有效的文章数组', true);
        return;
      }

      var validErr = '';
      var seen = Object.create(null);
      for (var i = 0; i < incomingRaw.length; i++) {
        var p = incomingRaw[i];
        var pid = p && String(p.id || '').trim();
        if (!pid || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(pid) || WIN_RESERVED_ID.test(pid)) {
          validErr = '第 ' + (i + 1) + ' 篇 ID 非法或为系统保留字'; break;
        }
        if (seen[pid]) { validErr = '重复的文章 ID：' + pid; break; }
        seen[pid] = true;
        if (!String(p.title || '').trim()) { validErr = pid + ' 标题为空'; break; }
        if (typeof p.content !== 'string' || !p.content.trim()) { validErr = pid + ' 正文缺失或非字符串'; break; }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.date || ''))) { validErr = pid + ' 日期格式非法'; break; }
        if (!Array.isArray(p.tags)) { validErr = pid + ' tags 不是数组'; break; }
        var tagSeen = Object.create(null);
        for (var ti = 0; ti < p.tags.length; ti++) {
          var tStr = typeof p.tags[ti] === 'string' ? p.tags[ti].trim() : '';
          if (!tStr || tStr.length > MAX_TAG_LEN || tagSeen[tStr]) {
            validErr = pid + ' 含有非法或重复标签'; break;
          }
          tagSeen[tStr] = true;
        }
        if (validErr) break;
        if (p.score !== undefined && (typeof p.score !== 'number' || !Number.isInteger(p.score) || p.score < 0 || p.score > 100)) {
          validErr = pid + ' score 必须为 0–100 整数'; break;
        }
        if (p.source && (typeof p.source !== 'string' || !/^https?:\/\/\S+$/i.test(p.source.trim()))) {
          validErr = pid + ' 原文链接非法'; break;
        }
      }
      if (validErr) { toast('备份校验未通过：' + validErr, true); return; }

      var incoming = incomingRaw.map(sanitizeImportedPost);
      var hasOrder = !!(parsed && !Array.isArray(parsed) && parsed.order && typeof parsed.order === 'object');
      var hasDrafts = !!(parsed && !Array.isArray(parsed) && Array.isArray(parsed.drafts) && parsed.drafts.length);
      var hasSite = !!(parsed && !Array.isArray(parsed) && parsed.site && typeof parsed.site === 'object' && !Array.isArray(parsed.site));

      var liveMap = Object.create(null);
      state.posts.forEach(function (p) { liveMap[p.id] = p; });
      var added = 0, updated = 0, same = 0;
      incoming.forEach(function (p) {
        if (!liveMap[p.id]) added++;
        else if (postsEqualForDraft(liveMap[p.id], p)) same++;
        else updated++;
      });

      if (!added && !updated && !hasOrder && !hasDrafts) {
        toast('备份中的 ' + incoming.length + ' 篇文章与线上完全一致，无需导入');
        return;
      }

      if (!confirm(
        '备份校验通过（共 ' + incoming.length + ' 篇）：\n' +
        '· 新增：' + added + ' 篇\n' +
        '· 更新：' + updated + ' 篇\n' +
        '· 未变化：' + same + ' 篇\n' +
        (hasOrder ? '· 包含文章与标签排序（将一并恢复并清洗）\n' : '') +
        (hasDrafts ? '· 包含 ' + parsed.drafts.length + ' 份本地草稿（将导入本机草稿箱）\n' : '') +
        '· 线上已有但不在备份中的文章将被保留\n\n' +
        '确定合并并原子发布到仓库吗？'
      )) return;

      var prevPosts = state.posts.slice();
      var mergedMap = Object.create(null);
      state.posts.forEach(function (p) { mergedMap[p.id] = p; });
      incoming.forEach(function (p) { mergedMap[p.id] = p; });
      state.posts = Object.keys(mergedMap).map(function (k) { return mergedMap[k]; }).sort(byDateDesc);

      var nextOrderPayload = hasOrder
        ? {
            ids: Array.isArray(parsed.order.ids) ? parsed.order.ids.map(String) : [],
            tags: Array.isArray(parsed.order.tags) ? parsed.order.tags.map(String) : []
          }
        : null;

      if (hasDrafts) {
        parsed.drafts.forEach(function (d) {
          if (d && typeof d.key === 'string' && d.key.indexOf(DRAFT_PREFIX) === 0 && d.post && typeof d.post === 'object') {
            try {
              if (!localStorage.getItem(d.key)) {
                localStorage.setItem(d.key, JSON.stringify({
                  post: d.post, at: d.at || Date.now(), deletedBackup: !!d.deletedBackup
                }));
              }
            } catch (e) {}
          }
        });
      }

      var btn = $('#btn-import');
      if (btn) { btn.disabled = true; btn.textContent = '导入中…'; }
      setRebuildProgress('正在合并备份并重建索引…');

      commitAtomic('导入备份：新增 ' + added + ' 篇，更新 ' + updated + ' 篇', null, {
        rebuildAll: true,
        orderPayload: nextOrderPayload,
        onProgress: function (msg, pct) { setRebuildProgress(msg, pct); }
      }).then(function (res) {
        if (hasSite) state.siteMeta = parsed.site;
        renderList();
        var sha = res && res.commit && res.commit.sha ? res.commit.sha.slice(0, 7) : '';
        toast('备份导入成功' + (sha ? '（' + sha + '）' : '') + '：新增 ' + added + ' 篇，更新 ' + updated + ' 篇' +
              (hasDrafts ? '，已导入草稿' : ''));
      }).catch(function (err) {
        if (!err || !err.vaultSaved) state.posts = prevPosts;
        renderList();
        toast('导入失败：' + err.message, true);
      }).then(function () {
        clearRebuildProgress();
        if (btn) { btn.disabled = false; btn.textContent = '导入备份'; }
      });
    };
    fr.onerror = function () { toast('读取备份文件失败', true); };
    fr.readAsText(file, 'utf-8');
  }

  /* ======================================================================
     站点信息（data/site.json）
     ====================================================================== */

  var DEFAULT_SITE = {
    hero: { title: '', tagline: '', chips: [] },
    about: { sub: '', now: { title: '', items: [] }, body: '' },
    footer: { note: '' }
  };

  function loadSite() {
    return ghTextFile(sitePath(), CFG.branch || 'main').then(function (data) {
      state.siteSha = data.sha;
      var obj = parseFileJson(data.text, 'site.json');
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw new Error('site.json 格式不对：顶层应该是一个对象');
      }
      state.site = obj;
      return true;
    }).catch(function (err) {
      if (err.status === 404) {
        state.siteSha = null;
        state.site = JSON.parse(JSON.stringify(DEFAULT_SITE));
        return false;
      }
      throw err;
    });
  }

  function nowToLines(now) {
    return ((now && now.items) || []).map(function (it) {
      return (it.label || '') + ' | ' + (it.text || '');
    }).join('\n');
  }

  function linesToNow(text) {
    return String(text || '').split('\n').map(function (ln) {
      var i = ln.indexOf('|');
      var label = (i < 0 ? ln : ln.slice(0, i)).trim();
      var val = (i < 0 ? '' : ln.slice(i + 1)).trim();
      return { label: label, text: val };
    }).filter(function (it) {
      return it.label || it.text;
    }).slice(0, 12);
  }

  function fillSiteForm() {
    var s = state.site || DEFAULT_SITE;
    var hero = s.hero || {}, about = s.about || {}, now = about.now || {};
    var footer = s.footer || {};

    $('#s-hero-title').value = hero.title || '';
    $('#s-hero-tagline').value = hero.tagline || '';
    $('#s-hero-chips').value = (hero.chips || []).join(', ');
    $('#s-about-sub').value = about.sub || '';
    $('#s-now-title').value = now.title || '';
    $('#s-now-items').value = nowToLines(now);
    $('#s-about-body').value = about.body || '';
    $('#s-footer-note').value = footer.note || '';

    $('#site-preview-wrap').hidden = true;
    $('#btn-site-preview').textContent = '预览关于页';
  }

  function readSiteForm() {
    return {
      hero: {
        title: $('#s-hero-title').value.trim(),
        tagline: $('#s-hero-tagline').value.trim(),
        chips: $('#s-hero-chips').value.split(/[,，]/)
                 .map(function (t) { return t.trim(); })
                 .filter(Boolean).slice(0, 6)
      },
      about: {
        sub: $('#s-about-sub').value.trim(),
        now: {
          title: $('#s-now-title').value.trim(),
          items: linesToNow($('#s-now-items').value)
        },
        body: $('#s-about-body').value
      },
      footer: {
        note: $('#s-footer-note').value.trim()
      }
    };
  }

  function isSiteDirty() {
    if (!state.site) return false;
    return JSON.stringify(readSiteForm()) !== JSON.stringify(state.site);
  }

  function openSite() {
    if (!guardBatch()) return;
    var btn = $('#btn-site');
    btn.disabled = true;
    loadSite().then(function (exists) {
      fillSiteForm();
      state.site = readSiteForm();
      $('#site-missing').hidden = (exists !== false);
      show('site');
    }).catch(function (err) {
      toast(err.message, true);
    }).then(function () {
      btn.disabled = false;
    });
  }

  function backFromSite() {
    if (isSiteDirty() && !confirm('站点信息有改动还没保存，确定要离开吗？')) return;
    state.site = null;
    renderList();
    show('list');
  }

  function saveSite() {
    var site = readSiteForm();
    var btn = $('#btn-site-save');
    btn.disabled = true;
    btn.textContent = '提交中…';

    var branch = CFG.branch || 'main';
    var repoBase = repoBasePath();
    var sPath = sitePath();
    var expectedSiteSha = state.siteSha;
    var siteJson = jsonText(site);
    var pubPosts = state.posts.slice().sort(byDateDesc).filter(function (p) { return !p.hidden; });
    var feedXml = buildFeedXml(pubPosts, site);
    var feedJson = buildFeedJson(pubPosts, site);

    var entries = [
      { path: sPath, mode: '100644', type: 'blob', content: siteJson },
      { path: 'feed.xml', mode: '100644', type: 'blob', content: feedXml },
      { path: 'feed.json', mode: '100644', type: 'blob', content: feedJson }
    ];

    var parentSha = '';
    var newSiteSha = '';

    Promise.all([
      gh(repoBase + '/git/ref/heads/' + encodeURIComponent(branch)),
      gitBlobShaText(siteJson)
    ]).then(function (pair) {
      parentSha = pair[0].object.sha;
      newSiteSha = pair[1] || '';
      return gh(repoBase + '/git/commits/' + parentSha);
    }).then(function (parentCommit) {
      return fetchRemoteTreeMap(parentCommit.tree.sha).then(function (treeMap) {
        if (expectedSiteSha && treeMap && treeMap[sPath] && treeMap[sPath] !== expectedSiteSha) {
          var err = new Error('远端 site.json 在别处被修改过，请重新打开「站点信息」合并后再保存');
          err.status = 409;
          throw err;
        }
        return createTreeStacked(repoBase, parentCommit.tree.sha, entries, null);
      });
    }).then(function (newTreeSha) {
      return gh(repoBase + '/git/commits', {
        method: 'POST',
        body: { message: '更新站点信息并同步订阅源', tree: newTreeSha, parents: [parentSha] }
      });
    }).then(function (newCommit) {
      return gh(repoBase + '/git/refs/heads/' + encodeURIComponent(branch), {
        method: 'PATCH',
        body: { sha: newCommit.sha, force: false }
      }).then(function () {
        if (newSiteSha) state.siteSha = newSiteSha;
        state.site = site;
        state.siteMeta = site;
        $('#site-missing').hidden = true;
        notifySiteSync();
        if (isDualRepo()) {
          commitVaultFiles('同步站点信息备份', [{ path: sPath, text: siteJson }], {}).catch(function () {});
        }
        var sha = newCommit && newCommit.sha ? newCommit.sha.slice(0, 7) : '';
        toast('已原子提交站点信息与 RSS / JSON Feed' + (sha ? '（' + sha + '）' : '') + '，约 1 分钟后更新');
      });
    }).catch(function (err) {
      return loadSite().catch(function () {}).then(function () {
        toast(err.message, true);
      });
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '保存并发布';
    });
  }

  function toggleSitePreview() {
    var wrap = $('#site-preview-wrap');
    if (!wrap.hidden) {
      wrap.hidden = true;
      $('#btn-site-preview').textContent = '预览关于页';
      return;
    }
    var about = readSiteForm().about;
    var pv = $('#site-preview');
    pv.innerHTML =
      '<p class="sub">' + esc(about.sub) + '</p>' +
      SITE.aboutBodyHTML(about.body, about.now);
    safeRenderMath(pv);
    wrap.hidden = false;
    $('#btn-site-preview').textContent = '收起预览';
    wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ======================================================================
     页头「同步最新」按钮
     ====================================================================== */
  function initSync() {
    var btn = $('.sync-btn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var dirty = (!$('#view-edit').hidden && isDirty()) ||
                  (!$('#view-site').hidden && isSiteDirty()) ||
                  (!$('#view-tags').hidden && (tagsDirty() || tagOrderDirty())) ||
                  (state.batch && batchDirty());
      if (dirty && !window.confirm('当前页面有尚未保存的改动，强行刷新会丢失未发布修改，确定继续吗？')) {
        return;
      }
      try { sessionStorage.setItem('ee-sync', String(Date.now())); } catch (e) {}
      btn.classList.add('is-busy');
      btn.disabled = true;
      var go = function () { location.replace(syncVariantUrl()); };
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        try { navigator.serviceWorker.controller.postMessage({ type: 'EE_CLEAR_CACHE' }); } catch (e) {}
        setTimeout(go, 120);
      } else {
        go();
      }
    });
  }

  function syncVariantUrl() {
    if (!/^https?:$/.test(location.protocol)) return location.href;
    var slashes = new Array(2 + (Date.now() % 200) + 1).join('/');
    var path = location.pathname.replace(/^\/+/, '');
    return location.origin + '/' + slashes + path + location.search + location.hash;
  }

  /* ======================================================================
     事件绑定
     ====================================================================== */

  function bind() {
    /* ---------- 连接 ---------- */
    $('#btn-connect').addEventListener('click', function () {
      var btn = this;
      var typed = $('#f-token').value.trim();
      var token = typed || getSavedToken();
      if (!token) { toast('先贴上令牌', true); $('#f-token').focus(); return; }
      var sessChk = $('#f-token-session');
      var sessionOnly = typed ? !!(sessChk && sessChk.checked) : state.tokenSessionOnly;

      btn.disabled = true;
      btn.textContent = '连接中…';
      loginProgress('正在验证令牌…');
      connect(token, onLoginProgress, sessionOnly).catch(function (err) {
        state.token = '';
        toast(err.message, true);
      }).then(function () {
        loginProgressDone();
        btn.disabled = false;
        btn.textContent = '连接仓库';
      });
    });

    $('#f-token').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('#btn-connect').click(); }
    });

    $('#btn-new').addEventListener('click', function () {
      if (!guardBatch()) return;
      openEditor(null);
    });
    $('#btn-back').addEventListener('click', backToList);
    $('#btn-save').addEventListener('click', doSave);
    $('#btn-preview').addEventListener('click', togglePreview);

    /* ---------- 编辑器工作室模块 ---------- */
    initEditModeSwitch();
    initMetaToggle();
    initFormatToolbar();
    initScrollSync();
    initImageDrop();
    initTextTools();
    initFindReplace();
    initOutlineMenu();
    bindEditorErgonomics($('#f-content'));
    bindEditorErgonomics($('#f-ai'));
    bindUndoTracker($('#f-content'));
    bindUndoTracker($('#f-ai'));
    initDiffModal();
    initAiMetaExtract();
    initAiBatchModal();

    var btnAiCollapse = $('#btn-ai-collapse');
    var aiPaneEl = $('#ai-pane');
    if (btnAiCollapse && aiPaneEl) {
      btnAiCollapse.addEventListener('click', function () {
        var collapsed = aiPaneEl.classList.toggle('is-mobile-collapsed');
        btnAiCollapse.textContent = collapsed ? '展开' : '收起';
        btnAiCollapse.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      });
    }

    /* ---------- 插入图片（选择 / 剪贴板粘贴，仅绑定一次！） ---------- */
    $('#btn-image').addEventListener('click', function () { $('#f-image').click(); });
    $('#f-image').addEventListener('change', function () {
      insertImages(this.files);
      this.value = '';
    });
    $('#f-content').addEventListener('paste', function (e) {
      var items = (e.clipboardData && e.clipboardData.items) || [];
      var files = [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file' && /^image\//i.test(items[i].type)) {
          var f = items[i].getAsFile();
          if (f) files.push(f);
        }
      }
      if (!files.length) return;
      e.preventDefault();
      insertImages(files);
    });

    $('#btn-refresh').addEventListener('click', refresh);
    var btnRebuild = $('#btn-rebuild');
    if (btnRebuild) btnRebuild.addEventListener('click', doRebuildSite);
    $('#btn-export').addEventListener('click', doExport);
    var btnImport = $('#btn-import');
    var fImport = $('#f-import-json');
    if (btnImport && fImport) {
      btnImport.addEventListener('click', function () { fImport.click(); });
      fImport.addEventListener('change', function () {
        if (this.files && this.files[0]) doImportBackup(this.files[0]);
        this.value = '';
      });
    }

    var filterBar = $('#admin-list-filters');
    if (filterBar) {
      filterBar.addEventListener('click', function (e) {
        var stBtn = e.target.closest ? e.target.closest('.filter-pill[data-status]') : null;
        if (stBtn) {
          var nextSt = stBtn.getAttribute('data-status') || 'all';
          if (nextSt === state.statusFilter) return;
          state.statusFilter = nextSt;
          renderList();
          replayAdminAnim($('#list'), 'ee-list-fade');
          return;
        }
        var soBtn = e.target.closest ? e.target.closest('.sort-pill[data-sort]') : null;
        if (soBtn) {
          var nextSort = soBtn.getAttribute('data-sort') || 'default';
          if (nextSort === state.sortBy) return;
          state.sortBy = nextSort;
          renderList();
          replayAdminAnim($('#list'), 'ee-list-fade');
        }
      });
    }

    /* ---------- 站点信息 ---------- */
    $('#btn-site').addEventListener('click', openSite);
    $('#btn-site-back').addEventListener('click', backFromSite);
    $('#btn-site-save').addEventListener('click', saveSite);
    $('#btn-site-preview').addEventListener('click', toggleSitePreview);

    $('#btn-disconnect').addEventListener('click', function () {
      if (!guardBatch()) return;
      if (!confirm('断开写作台？\n\n会清掉这台设备上记住的令牌，下次要重新贴一次。\n（文章不受影响）')) return;
      disconnect();
      toast('已断开');
    });

    /* ---------- 文章列表交互 ---------- */
    $('#list').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn || btn.disabled) return;
      var id = btn.closest('li').getAttribute('data-id');
      var act = btn.getAttribute('data-act');

      if (act === 'toggle-hidden') return toggleHidden(id);
      if (act === 'rmtag') return removeTag(id, btn.getAttribute('data-tag'));
      if (act === 'up') return movePost(id, -1);
      if (act === 'down') return movePost(id, 1);
      if (act === 'top') return movePost(id, 'top');
      if (act === 'preview') { togglePreviewSmooth(id); return; }

      var post = state.posts.filter(function (p) { return p.id === id; })[0];
      if (!post) return;
      if (act === 'edit') openEditor(post);
      else doDelete(id, post.title);
    });

    $('#list').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var input = e.target.closest && e.target.closest('input.row-tag-input');
      if (!input) return;
      e.preventDefault();
      var id = input.closest('li').getAttribute('data-id');
      if (!addTag(id, input.value)) return;
      var again = $('#list li[data-id="' +
        (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"] input.row-tag-input');
      if (again) again.focus();
    });

    $('#btn-batch').addEventListener('click', function () {
      if (state.batch) cancelBatch();
      else enterBatch();
    });
    $('#btn-batch-save').addEventListener('click', saveBatch);
    $('#btn-batch-cancel').addEventListener('click', cancelBatch);

    registerDragZones();
    initDrag();

    /* ---------- 标签总览 ---------- */
    $('#btn-tags').addEventListener('click', openTagOverview);
    $('#btn-batch-tags').addEventListener('click', openTagOverview);
    $('#btn-tags-save').addEventListener('click', saveTagOverview);
    $('#btn-tags-cancel').addEventListener('click', backFromTags);
    $('#btn-tags-back').addEventListener('click', backFromTags);
    $('#tag-edit-list').addEventListener('input', renderTagsSummary);
    $('#tag-edit-list').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveTagOverview(); }
    });

    /* ---------- 草稿箱 ---------- */
    $('#btn-drafts').addEventListener('click', openDrafts);
    $('#btn-drafts-back').addEventListener('click', function () {
      renderList();
      show('list');
    });
    $('#draft-list').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-draft]');
      if (!btn) return;
      if (btn.getAttribute('data-act') === 'open') {
        return openDraft(btn.getAttribute('data-draft'));
      }
      return deleteDraft(btn.getAttribute('data-draft'));
    });
    $('#draft-list').addEventListener('change', function (e) {
      if (e.target && e.target.classList && e.target.classList.contains('draft-chk')) {
        syncDraftsBatchBar();
      }
    });
    var chkAll = $('#draft-check-all');
    if (chkAll) {
      chkAll.addEventListener('change', function () {
        Array.prototype.forEach.call(document.querySelectorAll('#draft-list .draft-chk'), function (c) {
          c.checked = chkAll.checked;
        });
        syncDraftsBatchBar();
      });
    }
    var btnDelSel = $('#btn-drafts-del-sel');
    if (btnDelSel) {
      btnDelSel.addEventListener('click', function () {
        var chks = document.querySelectorAll('#draft-list .draft-chk:checked');
        if (!chks.length) return;
        if (!confirm('确定删除勾选的 ' + chks.length + ' 份草稿？删了就找不回来了。')) return;
        Array.prototype.forEach.call(chks, function (c) {
          try { localStorage.removeItem(c.getAttribute('data-draft')); } catch (err) {}
        });
        renderDrafts();
        toast('已删除 ' + chks.length + ' 份草稿');
      });
    }
    var btnClearAll = $('#btn-drafts-clear');
    if (btnClearAll) {
      btnClearAll.addEventListener('click', function () {
        var list = listDrafts();
        if (!list.length) return;
        if (!confirm('确定清空全部 ' + list.length + ' 份草稿？删了就找不回来了。')) return;
        list.forEach(function (d) { try { localStorage.removeItem(d.key); } catch (err) {} });
        renderDrafts();
        toast('草稿箱已清空');
      });
    }

    /* ---------- 全局快捷键保存（Ctrl+S / Cmd+S） ---------- */
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 's') {
        if (currentView === 'edit') {
          e.preventDefault();
          var saveBtn = $('#btn-save');
          if (saveBtn && !saveBtn.disabled) doSave();
        } else if (currentView === 'site') {
          e.preventDefault();
          var sBtn = $('#btn-site-save');
          if (sBtn && !sBtn.disabled) saveSite();
        }
      }
    });

    /* ---------- 列表搜索（兼容中文输入法 composition） ---------- */
    var searchBox = $('#admin-search');
    function runAdminSearch() {
      var q = searchBox.value.trim().toLowerCase();
      if (q === searchBox.__eeLastQ) return;
      searchBox.__eeLastQ = q;
      state.q = q;
      var clr = $('#btn-search-clear');
      if (clr) clr.hidden = !searchBox.value;
      renderList();
      replayAdminAnim($('#list'), 'ee-list-fade');
    }
    if (searchBox) {
      var searchComposing = false;
      searchBox.addEventListener('compositionstart', function () { searchComposing = true; });
      searchBox.addEventListener('compositionend', function () {
        searchComposing = false;
        runAdminSearch();
      });
      searchBox.addEventListener('input', function (e) {
        if (searchComposing || e.isComposing) return;
        runAdminSearch();
      });
    }
    var searchClear = $('#btn-search-clear');
    if (searchClear) {
      searchClear.addEventListener('click', function () {
        if (searchBox) { searchBox.value = ''; searchBox.focus(); }
        searchBox.__eeLastQ = null;
        runAdminSearch();
      });
    }

    var tagbar = $('#admin-tagbar');
    if (tagbar) {
      tagbar.addEventListener('click', function (e) {
        var btn = e.target.closest('.tag-btn');
        if (!btn) return;
        state.filterTag = btn.getAttribute('data-tag') || '';
        renderList();
        replayAdminAnim($('#list'), 'ee-list-fade');
      });
    }

    $('#btn-draft-restore').addEventListener('click', function () {
      var draft = readDraft(state.editing.id);
      if (!draft || !draft.post) return;
      state.editing = shallowCopy(draft.post);
      state.editing.tags = (draft.post.tags || []).slice();
      fillForm(state.editing);
      $('#draft-banner').hidden = true;
      scheduleLivePreview(true);
      toast('草稿已恢复');
    });

    $('#btn-draft-discard').addEventListener('click', function () {
      clearDraft(state.editing.id);
      $('#draft-banner').hidden = true;
      toast('草稿已丢弃');
    });

    /* ---------- 表单字段监听（按区域解耦增量预览，避免流式改摘要时重算整篇正文 KaTeX） ---------- */
    [
      ['#f-title', 'header'], ['#f-date', 'header'], ['#f-tags', 'header'],
      ['#f-lede', 'header'], ['#f-source', 'header'], ['#f-source-gone', 'header'],
      ['#f-score', 'header'], ['#f-author', 'header'], ['#f-hidden', 'header'],
      ['#f-ai', 'ai'], ['#f-ai-on', 'ai'], ['#f-content', 'body']
    ].forEach(function (pair) {
      var el = $(pair[0]);
      var part = pair[1];
      if (!el) return;
      var onEdit = function () {
        afterFieldEdit(part);
        updateCount();
      };
      el.addEventListener('input', onEdit);
      el.addEventListener('change', onEdit);
    });

    var aiOnEl = $('#f-ai-on');
    if (aiOnEl) {
      aiOnEl.addEventListener('change', function () {
        syncAiSwitch();
        scheduleLivePreview(true);
      });
    }

    var AI_TEMPLATE_SKELETON = [
      '> **一句话定位**：用一句话精准概括文章主题、立场或核心价值。',
      '',
      '### 核心提要',
      '',
      '- **要点一**：提炼核心论点、框架或事实支撑。',
      '- **要点二**：提炼关键案例、推导或转折。',
      '- **要点三**：提炼结论或行动启示。',
      '',
      '### 深度评价',
      '',
      '- **亮点**：具体指出文章最有说服力或最见洞察的 2–3 处。',
      '- **局限**：客观指出论证盲区、单一视角、证据缺口或适用边界。',
      '- **适读人群**：一句话说明最适合哪类读者阅读。',
      '',
      '### 综合评分：85 / 100',
      '',
      '| 思想洞察 | 论证密度 | 表达结构 | 留存价值 |',
      '| :---: | :---: | :---: | :---: |',
      '| 22 / 25 | 21 / 25 | 21 / 25 | 21 / 25 |',
      '',
      '**评分依据**：一句话说明核心加分项与主要扣分点。'
    ].join('\n');

    var btnAiTpl = $('#btn-ai-template');
    if (btnAiTpl) {
      btnAiTpl.addEventListener('click', function () {
        var ta = $('#f-ai');
        if (!ta) return;
        if (ta.disabled) {
          var onEl = $('#f-ai-on');
          if (onEl) { onEl.checked = true; syncAiSwitch(); }
        }
        if (ta.value.trim() && !window.confirm('当前已有总结内容，确定替换为统一模板吗？')) return;
        ta.value = AI_TEMPLATE_SKELETON;
        afterFieldEdit();
        updateCount();
        scheduleLivePreview(true);
        ta.focus();
        toast('已插入统一总结模板');
      });
    }

    var btnAiSync = $('#btn-ai-sync-score');
    if (btnAiSync) {
      btnAiSync.addEventListener('click', function () {
        var ta = $('#f-ai');
        var scEl = $('#f-score');
        if (!ta || !scEl) return;
        var text = ta.value || '';
        var r = parseAiRubric(text);
        if (r.dimInvalid) {
          toast('四维分项存在超过 25 分的异常值，请检查后重试', true);
          return;
        }
        var total = r.sum !== null ? r.sum : r.headScore;
        if (total === null) {
          toast('未识别到四维分数或「综合评分：XX / 100」行', true);
          return;
        }
        var headRe = /###\s*综合评分\s*[:：]\s*(?:\*\*)?\d{1,3}(?:\*\*)?\s*\/\s*100/;
        if (r.sum !== null && headRe.test(text)) {
          var nextText = text.replace(headRe, '### 综合评分：' + total + ' / 100');
          if (nextText !== text) {
            replaceRangeWithUndo(ta, 0, text.length, nextText, ta.selectionStart || 0, ta.selectionEnd || 0);
          }
        }
        scEl.value = String(total);
        afterFieldEdit();
        updateCount();
        scheduleLivePreview(true);
        toast('已同步综合评分：' + total + ' 分');
      });
    }

    initAiSummarize();

    $('#f-tags').addEventListener('input', renderTagPicks);
    $('#tag-picks').addEventListener('click', function (e) {
      var btn = e.target.closest('.tag-pick');
      if (btn) togglePickedTag(btn.getAttribute('data-tag') || '');
    });

    window.addEventListener('beforeunload', function (e) {
      var dirty = (!$('#view-edit').hidden && isDirty()) ||
                  (!$('#view-site').hidden && isSiteDirty()) ||
                  (!$('#view-tags').hidden && (tagsDirty() || tagOrderDirty())) ||
                  (state.batch && batchDirty());
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) saveDraft();
    });
  }

  /* ======================================================================
     AI 一键总结（直连魔搭社区 ModelScope API-Inference，密钥仅存本地）
     ====================================================================== */

  var AI_DEFAULT_SYSTEM_PROMPT = [
    '你是个人博客 Ever Eternity 的特约书评编辑，负责为文章撰写结构统一、客观犀利的「总结与评价」。',
    '',
    '请严格按照以下 Markdown 模板直接输出正文（严禁包裹在 ```markdown 代码块中，严禁输出任何开场白、说明或结语；总字数控制在 550–1000 字，绝不超过 2500 字）：',
    '',
    '> **一句话定位**：用一句话精准概括文章体裁、核心议题与立场或价值。',
    '',
    '### 核心提要',
    '',
    '- **小标题一**：结合原文具体论点、案例、数据或推导提炼要点（按文章结构输出 3–5 条，短文 3 条、长文 4–5 条）。',
    '- **小标题二**：……',
    '- **小标题三**：……',
    '',
    '### 深度评价',
    '',
    '- **亮点**：具体指出文章最有说服力、最见洞察或表达出彩的 2–3 处，落到原文细节（用紧凑叙述句，不要再嵌套编号子列表）。',
    '- **局限**：客观冷静指出论证盲区、单一视角、证据缺口、还原论跳跃或适用边界，不盲目吹捧，也不为批而批。',
    '- **适读人群**：一句话说明最适合哪类读者阅读及阅读定位。',
    '',
    '### 综合评分：XX / 100',
    '',
    '| 思想洞察 | 论证密度 | 表达结构 | 留存价值 |',
    '| :---: | :---: | :---: | :---: |',
    '| a / 25 | b / 25 | c / 25 | d / 25 |',
    '',
    '**评分依据**：一句话说明核心加分项、主要扣分点与最终落点。',
    '',
    '评分与行文准则：',
    '1. 数学强约束：a、b、c、d 必须为 0–25 的整数，综合评分 XX 必须严格等于 a + b + c + d。',
    '2. 全站评分标尺（严防分数通胀）：90–95 为现象级佳作或跨周期经典（极少数）；83–89 为优质推荐；75–82 为良作（有切中痛点的视角或亮点，但在实证深度、篇幅冗余或论证跳跃上存在短板，常规中位约 80–82）；65–74 为参考级或短平快随感段子；65 以下为明显注水或逻辑硬伤。',
    '3. 四维含义：思想洞察（视角原创度与问题穿透力）、论证密度（证据/案例/推导的扎实程度与信息密度）、表达结构（叙事节奏、结构张力与文字克制度）、留存价值（跨时间重读价值与可迁移框架）。',
    '4. 时效语境：以文章给出的写作日期所处语境为准，不要仅因自身知识截止时间把文中提及的新模型、新研究或近期事件误判为「虚构」。',
    '5. 文风要求：冷静、克制、具体、有锋芒，忠实于原文，不编造原文未提及的事实或数字；禁用「赋能、抓手、闭环、干货满满、深入浅出、振聋发聩、令人深思、极具启发」等空洞套话与 AI 腔；若原文涉及数学公式，可保留规范的 LaTeX 写法。'
  ].join('\n');

  var AI_PRESET_ESSAY_PROMPT = [
    '你是个人博客 Ever Eternity 的特约文字编辑，负责为个人随笔、生活札记或散文撰写温润克制、贴合语境的「总结与评价」。',
    '',
    '请严格按照以下 Markdown 模板直接输出正文（严禁包裹在 ```markdown 代码块中，严禁开场白或结语；总字数 450–900 字）：',
    '',
    '> **一句话定位**：用一句话温和精准地概括这篇随笔的情绪底色、观察切口或生活片段。',
    '',
    '### 核心提要',
    '',
    '- **片段/观察一**：提炼作者最真实的体验、细节或转折（输出 3–4 条）。',
    '- **片段/观察二**：……',
    '- **片段/观察三**：……',
    '',
    '### 深度评价',
    '',
    '- **亮点**：指出文字质感、诚实度、细节捕捉或情绪留白最动人的 2–3 处，落到原文语境。',
    '- **局限**：温和指出篇幅节奏、留白或视角上可进一步打磨之处，不用论文式苛责强加于私人随笔。',
    '- **适读人群**：一句话说明适合什么心境或读者阅读。',
    '',
    '### 综合评分：XX / 100',
    '',
    '| 思想洞察 | 论证密度 | 表达结构 | 留存价值 |',
    '| :---: | :---: | :---: | :---: |',
    '| a / 25 | b / 25 | c / 25 | d / 25 |',
    '',
    '**评分依据**：一句话说明核心加分项与落点（随笔维度中「论证密度」对应细节与真情实感密度）。',
    '',
    '要求：a/b/c/d 为 0–25 整数且 XX = a+b+c+d；自然真挚，禁用套话与 AI 腔，忠实于原文。'
  ].join('\n');

  var AI_PRESET_TECH_PROMPT = [
    '你是个人博客 Ever Eternity 的技术与数理审稿编辑，负责为技术文章、论文解读或数理推导撰写结构清晰、严谨硬核的「总结与评价」。',
    '',
    '请严格按照以下 Markdown 模板直接输出正文（严禁包裹在 ```markdown 代码块中，严禁开场白或结语；总字数 550–1050 字）：',
    '',
    '> **一句话定位**：用一句话精准概括问题定义、核心方法/定理与结论边界。',
    '',
    '### 核心提要',
    '',
    '- **问题与前提**：提炼核心问题设定、假设条件或输入边界（共输出 3–5 条）。',
    '- **核心推导/架构**：提炼关键机制、算法步骤或数学推导主线（涉及公式保留规范 LaTeX）。',
    '- **结论与验证**：提炼实验/证据结果或工程落地结论。',
    '',
    '### 深度评价',
    '',
    '- **亮点**：具体指出推导严谨性、架构取舍、直觉解释或工程洞察最出色的 2–3 处。',
    '- **局限**：指出隐含假设、边界条件、复杂度/可扩展性缺口或缺少消融/反例之处。',
    '- **适读人群**：一句话说明需要的前置背景与适合哪类读者。',
    '',
    '### 综合评分：XX / 100',
    '',
    '| 思想洞察 | 论证密度 | 表达结构 | 留存价值 |',
    '| :---: | :---: | :---: | :---: |',
    '| a / 25 | b / 25 | c / 25 | d / 25 |',
    '',
    '**评分依据**：一句话说明核心技术含金量与主要扣分项。',
    '',
    '要求：a/b/c/d 为 0–25 整数且 XX = a+b+c+d；以写作日期为语境基准，严谨克制，禁用空洞套话。'
  ].join('\n');

  var AI_PROMPT_PRESETS = {
    standard: AI_DEFAULT_SYSTEM_PROMPT,
    essay: AI_PRESET_ESSAY_PROMPT,
    tech: AI_PRESET_TECH_PROMPT
  };

  var aiStreamCtrl = null;
  var aiModalRunAfterSave = false;
  var aiModalCloseTimer = null;

  function safeSlice(str, maxLen) {
    var s = String(str || '');
    if (s.length <= maxLen) return s;
    var cut = s.slice(0, maxLen);
    var last = cut.charCodeAt(cut.length - 1);
    if (last >= 0xD800 && last <= 0xDBFF) cut = cut.slice(0, -1);
    return cut;
  }

  function safeTailSlice(str, maxLen) {
    var s = String(str || '');
    if (s.length <= maxLen) return s;
    var cut = s.slice(s.length - maxLen);
    var first = cut.charCodeAt(0);
    if (first >= 0xDC00 && first <= 0xDFFF) cut = cut.slice(1);
    return cut;
  }

  function trapModalFocus(modalEl, e) {
    if (!modalEl || modalEl.hidden || e.key !== 'Tab') return;
    var focusables = Array.prototype.slice.call(
      modalEl.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')
    ).filter(function (el) { return !el.hidden && el.offsetParent !== null; });
    if (!focusables.length) return;
    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    if (e.shiftKey && (document.activeElement === first || !modalEl.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function getAiToken() {
    var s = '';
    try { s = sessionStorage.getItem(AI_TOKEN_KEY) || ''; } catch (e) {}
    if (s) return s.trim();
    try { s = localStorage.getItem(AI_TOKEN_KEY) || ''; } catch (e) {}
    return String(s || '').trim();
  }

  function isAiTokenSessionOnly() {
    try { return !!(sessionStorage.getItem(AI_TOKEN_KEY) || ''); } catch (e) { return false; }
  }

  function setAiToken(token, sessionOnly) {
    var t = String(token || '').trim();
    try {
      if (!t) {
        localStorage.removeItem(AI_TOKEN_KEY);
        sessionStorage.removeItem(AI_TOKEN_KEY);
      } else if (sessionOnly) {
        sessionStorage.setItem(AI_TOKEN_KEY, t);
        localStorage.removeItem(AI_TOKEN_KEY);
      } else {
        localStorage.setItem(AI_TOKEN_KEY, t);
        sessionStorage.removeItem(AI_TOKEN_KEY);
      }
    } catch (e) {}
    updateAiConfigIndicator();
  }

  function loadAiConfig() {
    var def = {
      model: AI_DEFAULT_MODEL,
      preset: 'standard',
      autoScore: true,
      autoLede: false,
      prompt: ''
    };
    try {
      var raw = localStorage.getItem(AI_CFG_KEY);
      if (!raw) return def;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return def;
      var preset = (parsed.preset === 'essay' || parsed.preset === 'tech') ? parsed.preset : 'standard';
      return {
        model: (typeof parsed.model === 'string' && parsed.model.trim()) ? parsed.model.trim() : AI_DEFAULT_MODEL,
        preset: preset,
        autoScore: parsed.autoScore !== false,
        autoLede: parsed.autoLede === true,
        prompt: typeof parsed.prompt === 'string' ? parsed.prompt : ''
      };
    } catch (e) {
      return def;
    }
  }

  function saveAiConfig(cfg) {
    try {
      localStorage.setItem(AI_CFG_KEY, JSON.stringify({
        model: (cfg.model || AI_DEFAULT_MODEL).trim(),
        preset: (cfg.preset === 'essay' || cfg.preset === 'tech') ? cfg.preset : 'standard',
        autoScore: cfg.autoScore !== false,
        autoLede: cfg.autoLede === true,
        prompt: String(cfg.prompt || '')
      }));
    } catch (e) {}
    updateAiConfigIndicator();
  }

  function activeSystemPrompt(cfg) {
    var c = cfg || loadAiConfig();
    if (c.prompt && c.prompt.trim()) return c.prompt.trim();
    return AI_PROMPT_PRESETS[c.preset] || AI_DEFAULT_SYSTEM_PROMPT;
  }

  function updateAiConfigIndicator() {
    var dot = $('#ai-cfg-dot');
    var btn = $('#btn-ai-config');
    var hasKey = !!getAiToken();
    var cfg = loadAiConfig();
    if (dot) {
      dot.classList.toggle('is-ready', hasKey);
      dot.classList.toggle('is-unset', !hasKey);
    }
    if (btn) {
      btn.title = hasKey
        ? ('魔搭 API 已就绪 · 当前模型：' + cfg.model + '（点击修改设置）')
        : '尚未配置魔搭社区 Access Token（点击设置）';
    }
  }

  function explainAiError(status, rawText) {
    var msg = '';
    try {
      var parsed = JSON.parse(rawText);
      msg = (parsed && parsed.error && parsed.error.message) || parsed.message || '';
    } catch (e) {
      msg = String(rawText || '').slice(0, 140);
    }
    if (status === 401) return '魔搭 Access Token 无效或已过期，请点「设置」检查密钥';
    if (status === 403) return '当前账号无权访问该模型，请确认已完成魔搭实名认证或切换模型';
    if (status === 409 || /Magicubes|PROVIDER_API_KEY_NOT_CONFIGURED/i.test(msg)) {
      return '该模型需要付费额度或魔力币，请在「设置」切换免费模型（如 Qwen/Qwen4-35B-A3B）';
    }
    if (status === 400 && /no provider supported/i.test(msg)) {
      return '当前模型暂无可用推理节点，请在「设置」切换其他模型（如 Qwen/Qwen4-35B-A3B）';
    }
    if (status === 429 || /Throttling|Too many requests|访问量过大/i.test(msg)) {
      return '当前模型触发限流，请稍等几秒重试或在「设置」切换备选模型';
    }
    if (status >= 500) return '魔搭推理服务暂时波动（HTTP ' + status + '），请稍后重试';
    return '魔搭 API 返回 ' + status + (msg ? '：' + msg : '');
  }

  function cleanAiMarkdown(raw, isFinal) {
    var s = String(raw || '').replace(/\r\n?/g, '\n');
    s = s.replace(/<think>[\s\S]*?<\/think>\s*/gi, '');
    var openThink = s.search(/<think>/i);
    if (openThink !== -1) s = s.slice(0, openThink);
    s = s.replace(/^\s*```(?:markdown|md)?\s*\n/i, '');
    if (isFinal) {
      s = s.replace(/\n\s*```\s*$/, '').trim();
    } else {
      s = s.replace(/^\s+/, '');
    }
    // 若超出 3000 字上限，优先保留「### 综合评分」及四维表格完整，只裁剪中段避免截断评分表
    if (s.length > 3000) {
      var scoreIdx = s.search(/\n###\s*综合评分/);
      if (scoreIdx > 300 && s.length - scoreIdx < 1200) {
        var tail = s.slice(scoreIdx);
        var budget = Math.max(200, 3000 - tail.length - 4);
        s = safeSlice(s, budget).trimEnd() + '…\n' + tail;
      } else {
        s = safeSlice(s, 3000);
      }
    }
    return s;
  }

  function extractOneLiner(md) {
    var m = String(md || '').match(/>\s*\*\*一句话定位\*\*\s*[:：]\s*(.+)/);
    if (!m || !m[1]) return '';
    return safeSlice(
      m[1]
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .trim(),
      220
    );
  }

  function buildAiUserMessageForPost(meta) {
    var title = String((meta && meta.title) || '').trim() || '（未命名文章）';
    var author = String((meta && meta.author) || '').trim();
    var date = String((meta && meta.date) || '').trim() || todayISO();
    var tags = Array.isArray(meta && meta.tags) ? meta.tags : [];
    var source = String((meta && meta.source) || '').trim();
    var rawBody = String((meta && meta.content) || '').trim();
    var body = rawBody;
    if (body.length > 24000) {
      body = safeSlice(body, 18000) + '\n\n[…中间略去 ' + (body.length - 23500) + ' 字以适配上下文窗口…]\n\n' + safeTailSlice(body, 5500);
    }
    var lines = [
      '请根据以下文章撰写全站统一格式的「总结与评价」：',
      '标题：' + title,
      '作者：' + (author ? author : (defaultAuthor() + '（站主原创）')),
      '写作日期：' + date
    ];
    if (tags.length) lines.push('标签：' + tags.join('、'));
    if (source) lines.push('来源性质：转载 / 收藏整理');
    lines.push('', '正文：', body);
    return lines.join('\n');
  }

  function buildAiUserMessage() {
    return buildAiUserMessageForPost({
      title: $('#f-title') && $('#f-title').value,
      author: $('#f-author') && $('#f-author').value,
      date: $('#f-date') && $('#f-date').value,
      tags: currentTags(),
      source: $('#f-source') && $('#f-source').value,
      content: $('#f-content') && $('#f-content').value
    });
  }

  function setAiGeneratingUi(busy, statusText) {
    var pane = $('#ai-pane');
    var btn = $('#btn-ai-generate');
    var lbl = $('#btn-ai-generate-label');
    var tplBtn = $('#btn-ai-template');
    var statusEl = $('#ai-rubric-status');
    if (pane) pane.classList.toggle('is-generating', !!busy);
    if (btn) {
      btn.classList.toggle('is-busy', !!busy);
      btn.setAttribute('aria-busy', busy ? 'true' : 'false');
      btn.title = busy ? '点击停止当前 AI 生成' : '调用魔搭社区 API 流式生成全站统一总结与四维评分';
    }
    if (lbl) lbl.textContent = busy ? '停止生成' : '一键总结';
    if (tplBtn) tplBtn.disabled = !!busy;
    if (statusEl && statusText) {
      statusEl.classList.remove('is-ok', 'is-warn');
      statusEl.textContent = statusText;
    }
  }

  function abortAiGenerate(silent) {
    if (!aiStreamCtrl) return;
    var ctrl = aiStreamCtrl;
    aiStreamCtrl = null;
    try { ctrl.abort(); } catch (e) {}
    setAiGeneratingUi(false);
    updateAiRubricStatus();
    if (!silent) toast('已停止生成');
  }

  function shouldFailoverAiError(err) {
    if (!err) return false;
    if (err.isTimeout) return true;
    if (err.status === 429 || err.status === 409 || (err.status >= 500 && err.status < 600)) return true;
    if (err.status === 400 && /暂无可用推理节点|no provider/i.test(String(err.message || ''))) return true;
    return false;
  }

  function modelCandidateChain(primaryModel) {
    var out = [];
    if (primaryModel) out.push(primaryModel);
    AI_PRESET_MODELS.forEach(function (m) {
      if (out.indexOf(m) === -1 && out.length < 3) out.push(m);
    });
    return out;
  }

  function requestModelScopeStream(token, payload, signal, allowRetryWithoutThinking, timeoutMs) {
    var innerCtrl = new AbortController();
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      try { innerCtrl.abort(); } catch (e) {}
    }, timeoutMs || 22000);
    function onOuterAbort() { try { innerCtrl.abort(); } catch (e) {} }
    if (signal) {
      if (signal.aborted) { clearTimeout(timer); return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); }
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    function cleanup() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
    return fetch(AI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: innerCtrl.signal
    }).then(function (res) {
      cleanup();
      if (res.ok) return res;
      return res.text().then(function (txt) {
        if (allowRetryWithoutThinking && res.status === 400 &&
            /enable_thinking|extra_body|unknown|unrecognized/i.test(txt)) {
          var retryBody = shallowCopy(payload);
          delete retryBody.enable_thinking;
          return requestModelScopeStream(token, retryBody, signal, false, timeoutMs);
        }
        var err = new Error(explainAiError(res.status, txt));
        err.status = res.status;
        throw err;
      });
    }, function (err) {
      cleanup();
      if (timedOut && !(signal && signal.aborted)) {
        var te = new Error('模型首字响应超时（22s），将尝试切换备选模型');
        te.isTimeout = true;
        throw te;
      }
      throw err;
    });
  }

  function requestModelScopeWithFailover(token, basePayload, signal, onStatus) {
    var chain = modelCandidateChain(basePayload.model);
    function tryIdx(idx) {
      var m = chain[idx];
      var body = shallowCopy(basePayload);
      body.model = m;
      if (onStatus) onStatus(idx === 0 ? ('正在连接魔搭 API（' + m + '）…') : ('主模型繁忙，自动切换至 ' + m + '…'), m);
      return requestModelScopeStream(token, body, signal, true, 22000).then(function (res) {
        return { res: res, model: m };
      }).catch(function (err) {
        if (signal && signal.aborted) throw err;
        if (shouldFailoverAiError(err) && idx + 1 < chain.length) {
          return tryIdx(idx + 1);
        }
        throw err;
      });
    }
    return tryIdx(0);
  }

  function runAiSummarize() {
    if (aiStreamCtrl) {
      abortAiGenerate(false);
      return;
    }
    var contentTa = $('#f-content');
    var aiTa = $('#f-ai');
    if (!contentTa || !aiTa) return;

    var bodyText = contentTa.value.trim();
    if (bodyText.replace(/\s+/g, '').length < 20) {
      toast('请先在正文区写一点内容（至少 20 字），再点「一键总结」', true);
      contentTa.focus();
      return;
    }

    var token = getAiToken();
    if (!token) {
      openAiConfigModal(true);
      return;
    }

    if (aiTa.disabled) {
      var onEl = $('#f-ai-on');
      if (onEl) { onEl.checked = true; syncAiSwitch(); }
    }
    var aiPane = $('#ai-pane');
    if (aiPane && aiPane.classList.contains('is-mobile-collapsed')) {
      aiPane.classList.remove('is-mobile-collapsed');
      var colBtn = $('#btn-ai-collapse');
      if (colBtn) {
        colBtn.setAttribute('aria-expanded', 'true');
        colBtn.textContent = '收起';
      }
    }

    var prevAiText = aiTa.value;
    // 无损快照：直接保存旧版供一键「恢复上一版」，无需反复弹窗确认
    if (prevAiText.trim()) {
      state.prevAiSnapshot = prevAiText;
      syncAiRestoreBtn();
    }

    var cfg = loadAiConfig();
    var sysPrompt = activeSystemPrompt(cfg);
    var modelId = cfg.model || AI_DEFAULT_MODEL;
    var usedModel = modelId;

    var ctrl = new AbortController();
    aiStreamCtrl = ctrl;
    var t0 = Date.now();
    var rawAccum = '';
    var gotAnyToken = false;
    var lastPreviewAt = 0;

    setAiGeneratingUi(true, '正在连接魔搭 API（' + modelId + '）…');

    var payload = {
      model: modelId,
      stream: true,
      temperature: 0.4,
      max_tokens: 1800,
      enable_thinking: false,
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: buildAiUserMessage() }
      ]
    };

    function applyStreamText(text, isFinal) {
      var stickBottom = (aiTa.scrollHeight - aiTa.scrollTop - aiTa.clientHeight) < 56;
      aiTa.value = text;
      if (stickBottom && !isFinal) {
        aiTa.scrollTop = aiTa.scrollHeight;
      }
      var countEl = $('#f-ai-count');
      if (countEl) countEl.textContent = text.length + ' / 3000';
      var now = Date.now();
      if (isFinal || now - lastPreviewAt > 280) {
        lastPreviewAt = now;
        scheduleLivePreview(false, 'ai');
      }
    }

    function finishWithText(finalRaw) {
      var cleaned = cleanAiMarkdown(finalRaw, true);
      if (!cleaned) {
        aiTa.value = prevAiText;
        updateCount();
        updateAiRubricStatus();
        toast('模型返回了空内容，已保留原有文本，请重试或更换模型', true);
        return;
      }

      var r = parseAiRubric(cleaned);
      var headRe = /###\s*综合评分\s*[:：]\s*(?:\*\*)?\d{1,3}(?:\*\*)?\s*\/\s*100/;
      if (r.sum !== null && headRe.test(cleaned)) {
        cleaned = cleaned.replace(headRe, '### 综合评分：' + r.sum + ' / 100');
      }

      aiTa.value = prevAiText;
      var scrollTopKeep = aiTa.scrollTop;
      replaceRangeWithUndo(aiTa, 0, prevAiText.length, cleaned, 0, 0);
      aiTa.scrollTop = Math.min(scrollTopKeep, aiTa.scrollHeight);

      var syncedScore = null;
      var totalScore = r.sum !== null ? r.sum : r.headScore;
      if (cfg.autoScore && totalScore !== null && !r.dimInvalid) {
        var scEl = $('#f-score');
        if (scEl) {
          scEl.value = String(totalScore);
          syncedScore = totalScore;
        }
      }

      var filledLede = false;
      if (cfg.autoLede) {
        var ledeEl = $('#f-lede');
        if (ledeEl && !ledeEl.value.trim()) {
          var oneLiner = extractOneLiner(cleaned);
          if (oneLiner) {
            ledeEl.value = oneLiner;
            filledLede = true;
          }
        }
      }

      afterFieldEdit(syncedScore !== null || filledLede ? 'all' : 'ai');
      updateCount();
      scheduleLivePreview(true, syncedScore !== null || filledLede ? 'all' : 'ai');

      var sec = ((Date.now() - t0) / 1000).toFixed(1);
      var msg = 'AI 总结已生成（' + sec + 's' + (usedModel !== modelId ? (' · 已自动切至 ' + usedModel) : '') + '）';
      if (syncedScore !== null) msg += ' · 综合评分 ' + syncedScore + ' 分已同步';
      if (filledLede) msg += ' · 已填入导语';
      toast(msg);
    }

    requestModelScopeWithFailover(token, payload, ctrl.signal, function (stMsg, activeM) {
      usedModel = activeM;
      setAiGeneratingUi(true, stMsg);
    }).then(function (pack) {
      var res = pack.res;
      var ctype = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
      if (ctype.indexOf('application/json') !== -1 || !res.body || typeof res.body.getReader !== 'function') {
        return res.json().then(function (data) {
          var msg = data && data.choices && data.choices[0] && data.choices[0].message;
          rawAccum = (msg && msg.content) || '';
        });
      }

      var reader = res.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var buf = '';
      var stallTimer = null;

      function armStall() {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(function () {
          try { reader.cancel(); } catch (e) {}
          try { ctrl.abort(); } catch (e) {}
        }, 25000);
      }

      function handleLine(line) {
        var s = line.trim();
        if (!s || s.charAt(0) === ':' || s.indexOf('data:') !== 0) return;
        var dataStr = s.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') return;
        var obj = null;
        try { obj = JSON.parse(dataStr); } catch (e) { return; }
        if (obj && obj.error) {
          throw new Error(explainAiError(400, JSON.stringify(obj)));
        }
        var ch = obj && obj.choices && obj.choices[0];
        var delta = ch && (ch.delta || ch.message);
        if (!delta) return;
        if (delta.reasoning_content && !gotAnyToken) {
          setAiGeneratingUi(true, '模型思考中…');
        }
        if (typeof delta.content === 'string' && delta.content.length > 0) {
          rawAccum += delta.content;
          var visible = cleanAiMarkdown(rawAccum, false);
          if (visible) {
            if (!gotAnyToken) {
              gotAnyToken = true;
              setAiGeneratingUi(true, '正在流式生成总结与评分…');
            }
            applyStreamText(visible, false);
          } else if (/<think>/i.test(rawAccum)) {
            setAiGeneratingUi(true, '模型思考中…');
          }
        }
      }

      function pump() {
        armStall();
        return reader.read().then(function (r) {
          clearTimeout(stallTimer);
          if (r.done) {
            buf += decoder.decode();
            if (buf) buf.split(/\r?\n/).forEach(handleLine);
            return;
          }
          buf += decoder.decode(r.value, { stream: true });
          var lines = buf.split(/\r?\n/);
          buf = lines.pop() || '';
          for (var i = 0; i < lines.length; i++) handleLine(lines[i]);
          return pump();
        }, function (err) {
          clearTimeout(stallTimer);
          throw err;
        });
      }
      return pump();
    }).then(function () {
      if (aiStreamCtrl !== ctrl) return;
      aiStreamCtrl = null;
      setAiGeneratingUi(false);
      finishWithText(rawAccum);
    }).catch(function (err) {
      var wasCurrent = (aiStreamCtrl === ctrl);
      if (wasCurrent) aiStreamCtrl = null;
      setAiGeneratingUi(false);
      if (err && err.name === 'AbortError') {
        var partialClean = cleanAiMarkdown(rawAccum, true);
        if (partialClean) {
          aiTa.value = partialClean;
          afterFieldEdit('ai');
          updateCount();
          scheduleLivePreview(true, 'ai');
        } else {
          aiTa.value = prevAiText;
          updateCount();
          updateAiRubricStatus();
        }
        return;
      }
      if (!gotAnyToken) {
        aiTa.value = prevAiText;
        updateCount();
      }
      updateAiRubricStatus();
      var errMsg = (err && err.message) ? err.message : '网络请求失败，请稍后重试';
      toast('AI 总结失败：' + errMsg, true);
    });
  }

  function setAiCfgStatus(msg, kind) {
    var el = $('#ai-cfg-status');
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
      el.classList.remove('is-ok', 'is-err');
      return;
    }
    el.hidden = false;
    el.textContent = msg;
    el.classList.toggle('is-ok', kind === 'ok');
    el.classList.toggle('is-err', kind === 'err');
  }

  function syncAiCustomModelRow() {
    var sel = $('#ai-cfg-model');
    var wrap = $('#ai-custom-model-wrap');
    if (!sel || !wrap) return;
    var isCustom = sel.value === '__custom__';
    if (isCustom) {
      wrap.hidden = false;
      void wrap.offsetWidth;
      requestAnimationFrame(function () {
        if (sel.value === '__custom__') wrap.classList.add('is-open');
      });
    } else {
      wrap.classList.remove('is-open');
      setTimeout(function () {
        if (sel.value !== '__custom__') wrap.hidden = true;
      }, 240);
    }
  }

  function currentModalModelId() {
    var sel = $('#ai-cfg-model');
    var customEl = $('#ai-cfg-custom-model');
    if (!sel) return AI_DEFAULT_MODEL;
    if (sel.value === '__custom__') {
      return (customEl && customEl.value || '').trim();
    }
    return sel.value || AI_DEFAULT_MODEL;
  }

  function openAiConfigModal(runAfterSave) {
    var modal = $('#ai-config-modal');
    if (!modal) return;
    aiModalRunAfterSave = !!runAfterSave;
    if (aiModalCloseTimer) {
      clearTimeout(aiModalCloseTimer);
      aiModalCloseTimer = null;
    }

    var cfg = loadAiConfig();
    var token = getAiToken();
    var keyEl = $('#ai-cfg-key');
    var sessEl = $('#ai-cfg-session');
    var modelEl = $('#ai-cfg-model');
    var customEl = $('#ai-cfg-custom-model');
    var autoScoreEl = $('#ai-cfg-auto-score');
    var autoLedeEl = $('#ai-cfg-auto-lede');
    var promptEl = $('#ai-cfg-prompt');
    var saveBtn = $('#btn-ai-save');
    var eyeBtn = $('#btn-ai-key-eye');

    if (keyEl) { keyEl.value = token; keyEl.type = 'password'; }
    if (eyeBtn) { eyeBtn.textContent = '显示'; eyeBtn.setAttribute('aria-pressed', 'false'); }
    if (sessEl) sessEl.checked = isAiTokenSessionOnly();
    if (autoScoreEl) autoScoreEl.checked = cfg.autoScore !== false;
    if (autoLedeEl) autoLedeEl.checked = cfg.autoLede === true;
    if (promptEl) promptEl.value = (cfg.prompt && cfg.prompt.trim()) ? cfg.prompt : AI_DEFAULT_SYSTEM_PROMPT;

    if (modelEl) {
      var isPreset = AI_PRESET_MODELS.indexOf(cfg.model) !== -1;
      modelEl.value = isPreset ? cfg.model : '__custom__';
      if (customEl) customEl.value = isPreset ? '' : cfg.model;
      syncAiCustomModelRow();
    }

    if (saveBtn) {
      saveBtn.textContent = aiModalRunAfterSave ? '保存并开始总结' : '保存设置';
    }
    setAiCfgStatus(
      aiModalRunAfterSave && !token ? '首次使用请先粘贴你的魔搭社区 Access Token（ms-…），保存后将自动开始总结。' : '',
      ''
    );

    modal.hidden = false;
    modal.classList.remove('is-closing');
    void modal.offsetWidth;
    requestAnimationFrame(function () {
      if (!modal.hidden && !modal.classList.contains('is-closing')) {
        modal.classList.add('is-open');
      }
    });
    setTimeout(function () {
      if (keyEl && !token) keyEl.focus();
      else if (modelEl) modelEl.focus();
    }, 60);
  }

  function closeAiConfigModal(restoreFocus) {
    var modal = $('#ai-config-modal');
    if (!modal || modal.hidden) return;
    if (aiModalCloseTimer) clearTimeout(aiModalCloseTimer);
    modal.classList.remove('is-open');
    modal.classList.add('is-closing');
    aiModalCloseTimer = setTimeout(function () {
      aiModalCloseTimer = null;
      modal.hidden = true;
      modal.classList.remove('is-closing');
      if (restoreFocus) {
        var cfgBtn = $('#btn-ai-config');
        if (cfgBtn) cfgBtn.focus();
      }
    }, 220);
  }

  function initAiSummarize() {
    updateAiConfigIndicator();

    var btnGen = $('#btn-ai-generate');
    if (btnGen) btnGen.addEventListener('click', runAiSummarize);

    var presetSel = $('#ai-preset-sel');
    if (presetSel) {
      presetSel.value = loadAiConfig().preset || 'standard';
      presetSel.addEventListener('change', function () {
        var c = loadAiConfig();
        c.preset = presetSel.value;
        saveAiConfig(c);
        toast('已切换 AI 文体预设：' + presetSel.options[presetSel.selectedIndex].text);
      });
    }

    var btnRestorePrev = $('#btn-ai-restore-prev');
    if (btnRestorePrev) {
      btnRestorePrev.addEventListener('click', function () {
        var aiTa = $('#f-ai');
        if (!aiTa || !state.prevAiSnapshot) return;
        var cur = aiTa.value;
        var snap = state.prevAiSnapshot;
        state.prevAiSnapshot = cur;
        replaceRangeWithUndo(aiTa, 0, cur.length, snap, 0, 0);
        syncAiRestoreBtn();
        toast('已恢复上一版总结（再点可切回）');
      });
    }

    var btnCfg = $('#btn-ai-config');
    if (btnCfg) btnCfg.addEventListener('click', function () { openAiConfigModal(false); });

    var modal = $('#ai-config-modal');
    if (!modal) return;

    var closeModal = function () { closeAiConfigModal(true); };
    var btnClose = $('#btn-ai-modal-close');
    var btnCancel = $('#btn-ai-cancel');
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (btnCancel) btnCancel.addEventListener('click', closeModal);

    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeModal();
    });
    document.addEventListener('keydown', function (e) {
      if (modal.hidden) return;
      if (e.key === 'Tab') { trapModalFocus(modal, e); return; }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    });

    var selModel = $('#ai-cfg-model');
    if (selModel) selModel.addEventListener('change', syncAiCustomModelRow);

    var eyeBtn = $('#btn-ai-key-eye');
    if (eyeBtn) {
      eyeBtn.addEventListener('click', function () {
        var keyEl = $('#ai-cfg-key');
        if (!keyEl) return;
        var show = keyEl.type === 'password';
        keyEl.type = show ? 'text' : 'password';
        eyeBtn.textContent = show ? '隐藏' : '显示';
        eyeBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
      });
    }

    var btnResetPrompt = $('#btn-ai-prompt-reset');
    if (btnResetPrompt) {
      btnResetPrompt.addEventListener('click', function () {
        var promptEl = $('#ai-cfg-prompt');
        if (promptEl) promptEl.value = AI_DEFAULT_SYSTEM_PROMPT;
        setAiCfgStatus('已恢复默认全站统一四维评分提示词', 'ok');
      });
    }

    var btnFetchModels = $('#btn-ai-fetch-models');
    if (btnFetchModels) {
      btnFetchModels.addEventListener('click', function () {
        var keyEl = $('#ai-cfg-key');
        var token = ((keyEl && keyEl.value) || getAiToken()).trim();
        if (!token) {
          setAiCfgStatus('请先填写魔搭 Access Token，再拉取账号可用模型列表', 'err');
          if (keyEl) keyEl.focus();
          return;
        }
        btnFetchModels.disabled = true;
        btnFetchModels.textContent = '拉取中…';
        setAiCfgStatus('正在拉取魔搭社区可用模型列表…', '');
        fetch(AI_MODELS_ENDPOINT, {
          headers: { 'Authorization': 'Bearer ' + token }
        }).then(function (res) {
          if (!res.ok) return res.text().then(function (t) { throw new Error(explainAiError(res.status, t)); });
          return res.json();
        }).then(function (data) {
          var list = (data && Array.isArray(data.data) ? data.data : [])
            .map(function (x) { return x && x.id; })
            .filter(function (id) { return id && !/Image-Edit|GUI-Owl|Phone-9B|AntAngelMed/i.test(id); })
            .sort();
          var dl = $('#ai-models-datalist');
          if (dl) {
            dl.innerHTML = list.map(function (id) {
              return '<option value="' + esc(id) + '"></option>';
            }).join('');
          }
          setAiCfgStatus('已拉取 ' + list.length + ' 个文本模型，点击上方输入框即可自动补全选择。', 'ok');
        }).catch(function (err) {
          setAiCfgStatus('拉取失败：' + (err && err.message || '网络错误'), 'err');
        }).then(function () {
          btnFetchModels.disabled = false;
          btnFetchModels.textContent = '拉取列表';
        });
      });
    }

    var btnTest = $('#btn-ai-test');
    if (btnTest) {
      btnTest.addEventListener('click', function () {
        var keyEl = $('#ai-cfg-key');
        var token = ((keyEl && keyEl.value) || '').trim();
        var modelId = currentModalModelId();
        if (!token) {
          setAiCfgStatus('请先粘贴魔搭 Access Token（ms-…）', 'err');
          if (keyEl) keyEl.focus();
          return;
        }
        if (!modelId) {
          setAiCfgStatus('请先选择或填写模型 ID', 'err');
          return;
        }
        btnTest.disabled = true;
        btnTest.textContent = '测试中…';
        setAiCfgStatus('正在测试连接 ' + modelId + '…', '');
        var t0 = Date.now();
        var testBody = {
          model: modelId,
          stream: false,
          max_tokens: 16,
          enable_thinking: false,
          messages: [{ role: 'user', content: '回复：好' }]
        };
        requestModelScopeStream(token, testBody, undefined, true).then(function (res) {
          return res.json();
        }).then(function () {
          var ms = Date.now() - t0;
          setAiCfgStatus('✓ 连接成功 · ' + modelId + ' · 响应 ' + ms + 'ms', 'ok');
        }).catch(function (err) {
          setAiCfgStatus('✗ ' + (err && err.message || '连接失败'), 'err');
        }).then(function () {
          btnTest.disabled = false;
          btnTest.textContent = '测试连接';
        });
      });
    }

    var btnClearKey = $('#btn-ai-clear-key');
    if (btnClearKey) {
      btnClearKey.addEventListener('click', function () {
        setAiToken('', false);
        var keyEl = $('#ai-cfg-key');
        if (keyEl) keyEl.value = '';
        setAiCfgStatus('已清除本设备保存的魔搭密钥', 'ok');
        toast('已清除魔搭 API 密钥');
      });
    }

    var btnSave = $('#btn-ai-save');
    if (btnSave) {
      btnSave.addEventListener('click', function () {
        var keyEl = $('#ai-cfg-key');
        var sessEl = $('#ai-cfg-session');
        var autoScoreEl = $('#ai-cfg-auto-score');
        var autoLedeEl = $('#ai-cfg-auto-lede');
        var promptEl = $('#ai-cfg-prompt');
        var token = (keyEl && keyEl.value || '').trim();
        var modelId = currentModalModelId();
        if (!modelId) {
          setAiCfgStatus('请先填写自定义模型 ID，或切换为预设模型', 'err');
          var customEl = $('#ai-cfg-custom-model');
          if (customEl) customEl.focus();
          return;
        }
        var rawPrompt = (promptEl && promptEl.value || '').trim();
        var curCfg = loadAiConfig();
        var presetDefault = AI_PROMPT_PRESETS[curCfg.preset] || AI_DEFAULT_SYSTEM_PROMPT;
        var customPrompt = (rawPrompt && rawPrompt !== AI_DEFAULT_SYSTEM_PROMPT.trim() && rawPrompt !== presetDefault.trim())
          ? rawPrompt : '';

        setAiToken(token, !!(sessEl && sessEl.checked));
        saveAiConfig({
          model: modelId,
          preset: curCfg.preset || 'standard',
          autoScore: !(autoScoreEl && !autoScoreEl.checked),
          autoLede: !!(autoLedeEl && autoLedeEl.checked),
          prompt: customPrompt
        });

        var shouldRun = aiModalRunAfterSave && !!token;
        aiModalRunAfterSave = false;
        closeAiConfigModal(!shouldRun);
        toast('AI 设置已保存' + (token ? '（密钥仅存本机浏览器）' : ''));
        if (shouldRun) {
          setTimeout(runAiSummarize, 200);
        }
      });
    }
  }

  /* ======================================================================
     AI 副驾驶：元信息一键提炼导语、既有标签匹配 & 3 个候选标题
     ====================================================================== */

  function parseJsonLoose(raw) {
    var s = String(raw || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^\s*```(?:json)?\s*/i, '')
      .replace(/\s*```\s*$/, '')
      .trim();
    var m = s.match(/\{[\s\S]*\}/);
    return JSON.parse(m ? m[0] : s);
  }

  function initAiMetaExtract() {
    var btn = $('#btn-ai-meta');
    var lbl = $('#btn-ai-meta-label');
    var ideasBox = $('#ai-title-ideas');
    if (!btn) return;
    var busy = false;

    btn.addEventListener('click', function () {
      if (busy) return;
      var bodyText = ($('#f-content') && $('#f-content').value || '').trim();
      if (bodyText.replace(/\s+/g, '').length < 20) {
        toast('请先在正文区输入至少 20 字内容，再提炼导语与标签', true);
        return;
      }
      var token = getAiToken();
      if (!token) { openAiConfigModal(false); return; }

      var existingTags = tagOrderList();
      var titleVal = ($('#f-title') && $('#f-title').value || '').trim();
      var snippet = safeSlice(bodyText, 8000);
      var cfg = loadAiConfig();

      busy = true;
      btn.disabled = true;
      btn.classList.add('is-busy');
      if (lbl) lbl.textContent = '提炼中…';

      var prompt = [
        '你是中文个人博客编辑。请阅读文章并返回严格合法的 JSON（不要输出任何解释或 Markdown 围栏）：',
        '{',
        '  "lede": "45-95字精炼导语，客观具体，禁用空洞套话",',
        '  "tags": ["优先从已有标签池挑选1-3个最贴切的标签；仅在全都不合适时才建议1个新标签"],',
        '  "titles": ["3个更吸引人且克制的中文候选标题"]',
        '}',
        '',
        '已有标签池：' + (existingTags.length ? existingTags.join('、') : '随笔、科技、金融、书籍总结、社会、教育、文学'),
        titleVal ? ('当前标题：' + titleVal) : '当前标题：（未填）',
        '',
        '正文片段：',
        snippet
      ].join('\n');

      requestModelScopeWithFailover(token, {
        model: cfg.model || AI_DEFAULT_MODEL,
        stream: false,
        temperature: 0.35,
        max_tokens: 450,
        enable_thinking: false,
        messages: [{ role: 'user', content: prompt }]
      }, undefined, null).then(function (pack) {
        return pack.res.json();
      }).then(function (data) {
        var content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        var parsed = parseJsonLoose(content);
        var updated = [];

        if (parsed && typeof parsed.lede === 'string' && parsed.lede.trim()) {
          var ledeEl = $('#f-lede');
          if (ledeEl) {
            ledeEl.value = safeSlice(parsed.lede.trim(), 220);
            updated.push('导语');
          }
        }
        if (parsed && Array.isArray(parsed.tags) && parsed.tags.length) {
          var cur = currentTags();
          var seen = Object.create(null);
          cur.forEach(function (t) { seen[t] = true; });
          parsed.tags.forEach(function (rawT) {
            var t = String(rawT || '').trim().replace(/^#/, '').replace(/[,，]/g, '');
            if (t && t.length <= MAX_TAG_LEN && !seen[t] && cur.length < MAX_TAGS) {
              seen[t] = true;
              cur.push(t);
            }
          });
          $('#f-tags').value = cur.join(', ');
          renderTagPicks();
          updated.push('标签');
        }
        if (ideasBox && parsed && Array.isArray(parsed.titles)) {
          var ideas = parsed.titles.map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 3);
          if (ideas.length) {
            ideasBox.innerHTML =
              '<div class="ai-title-ideas-head"><span>AI 候选标题（点击直接填入）</span>' +
              '<button type="button" class="btn-mini" data-dismiss-ideas>收起</button></div>' +
              '<div class="ai-title-ideas-list">' +
                ideas.map(function (t) {
                  return '<button type="button" class="ai-title-idea-btn" data-idea="' + esc(t) + '">' + esc(t) + '</button>';
                }).join('') +
              '</div>';
            ideasBox.hidden = false;
            updated.push(ideas.length + ' 个候选标题');
          }
        }
        afterFieldEdit('header');
        toast(updated.length ? ('已提炼：' + updated.join('、')) : '未解析出有效元信息，请重试');
      }).catch(function (err) {
        toast('AI 提炼失败：' + ((err && err.message) || '返回格式异常'), true);
      }).then(function () {
        busy = false;
        btn.disabled = false;
        btn.classList.remove('is-busy');
        if (lbl) lbl.textContent = 'AI 提炼导语与标签';
      });
    });

    if (ideasBox) {
      ideasBox.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('[data-dismiss-ideas]')) {
          ideasBox.hidden = true;
          return;
        }
        var b = e.target.closest ? e.target.closest('[data-idea]') : null;
        if (!b) return;
        var t = b.getAttribute('data-idea') || '';
        if (t && $('#f-title')) {
          $('#f-title').value = t;
          afterFieldEdit('header');
          toast('已采用候选标题');
        }
      });
    }
  }

  /* ======================================================================
     发布前改动 Diff 预览弹窗
     ====================================================================== */

  function computeLineDiff(oldText, newText) {
    var a = String(oldText || '').replace(/\r\n?/g, '\n').split('\n');
    var b = String(newText || '').replace(/\r\n?/g, '\n').split('\n');
    // 剥离共同前缀与共同后缀，控制大文章 LCS 内存与计算在毫秒级
    var pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    var suf = 0;
    while (suf < a.length - pre && suf < b.length - pre &&
           a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

    var aMid = a.slice(pre, a.length - suf);
    var bMid = b.slice(pre, b.length - suf);
    var ops = [];

    if (!aMid.length && !bMid.length) return { ops: [], add: 0, del: 0 };

    if (aMid.length * bMid.length <= 160000) {
      var m = aMid.length, n = bMid.length;
      var dp = new Array(m + 1);
      var i, j;
      for (i = 0; i <= m; i++) dp[i] = new Uint16Array(n + 1);
      for (i = m - 1; i >= 0; i--) {
        for (j = n - 1; j >= 0; j--) {
          dp[i][j] = aMid[i] === bMid[j]
            ? dp[i + 1][j + 1] + 1
            : (dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1]);
        }
      }
      i = 0; j = 0;
      while (i < m && j < n) {
        if (aMid[i] === bMid[j]) { ops.push({ t: 'ctx', s: aMid[i] }); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ t: 'del', s: aMid[i] }); i++; }
        else { ops.push({ t: 'add', s: bMid[j] }); j++; }
      }
      while (i < m) ops.push({ t: 'del', s: aMid[i++] });
      while (j < n) ops.push({ t: 'add', s: bMid[j++] });
    } else {
      aMid.forEach(function (s) { ops.push({ t: 'del', s: s }); });
      bMid.forEach(function (s) { ops.push({ t: 'add', s: s }); });
    }

    var add = 0, del = 0;
    ops.forEach(function (o) { if (o.t === 'add') add++; else if (o.t === 'del') del++; });

    // 附带前后 2 行上下文，折叠过长的相同段
    var out = [];
    if (pre > 2) out.push({ t: 'sep', s: '… 省略前 ' + (pre - 2) + ' 行未改动内容 …' });
    for (var pi = Math.max(0, pre - 2); pi < pre; pi++) out.push({ t: 'ctx', s: a[pi] });
    var ctxRun = 0;
    ops.forEach(function (o) {
      if (o.t === 'ctx') {
        ctxRun++;
        if (ctxRun <= 2) out.push(o);
        else if (ctxRun === 3) out.push({ t: 'sep', s: '…' });
      } else {
        ctxRun = 0;
        out.push(o);
      }
    });
    for (var si = 0; si < Math.min(2, suf); si++) out.push({ t: 'ctx', s: a[a.length - suf + si] });
    if (suf > 2) out.push({ t: 'sep', s: '… 省略后 ' + (suf - 2) + ' 行未改动内容 …' });

    return { ops: out.slice(0, 260), truncated: out.length > 260, add: add, del: del };
  }

  function renderDiffBlock(title, oldStr, newStr) {
    var d = computeLineDiff(oldStr, newStr);
    if (!d.add && !d.del) return '';
    return '<div class="diff-section">' +
      '<div class="diff-sec-head"><span>' + esc(title) + '</span><span>+' + d.add + ' / -' + d.del + ' 行</span></div>' +
      '<pre class="diff-code">' +
        d.ops.map(function (o) {
          var pfx = o.t === 'add' ? '+ ' : (o.t === 'del' ? '- ' : (o.t === 'ctx' ? '  ' : ''));
          return '<span class="diff-ln is-' + o.t + '">' + esc(pfx + o.s) + '</span>';
        }).join('') +
        (d.truncated ? '<span class="diff-ln is-sep">… 改动行数较多，仅展示前 260 行 …</span>' : '') +
      '</pre>' +
    '</div>';
  }

  function initDiffModal() {
    var btn = $('#btn-diff');
    var modal = $('#diff-modal');
    var body = $('#diff-modal-body');
    var stat = $('#diff-foot-stat');
    if (!btn || !modal || !body) return;
    var closeTimer = null;

    function openDiff() {
      var orig = state.original || {};
      var cur = readForm();
      var metaRows = [];
      var fields = [
        ['标题', orig.title || '', cur.title || ''],
        ['日期', orig.date || '', cur.date || ''],
        ['作者', orig.author || defaultAuthor(), cur.author || defaultAuthor()],
        ['标签', (orig.tags || []).join(', '), (cur.tags || []).join(', ')],
        ['评分', typeof orig.score === 'number' ? String(orig.score) : '无', typeof cur.score === 'number' ? String(cur.score) : '无'],
        ['导语', orig.lede || '（空）', cur.lede || '（空）'],
        ['原文链接', orig.source || '（空）', cleanSourceUrl(cur.source || '') || '（空）'],
        ['公开状态', orig.hidden ? '隐藏' : '公开', cur.hidden ? '隐藏' : '公开'],
        ['AI 摘要显示', orig.aiOff ? '关闭' : '开启', cur.aiOff ? '关闭' : '开启']
      ];
      fields.forEach(function (f) {
        if (f[1] !== f[2]) {
          metaRows.push('<li><span class="diff-meta-k">' + esc(f[0]) + '</span>' +
            '<span class="diff-old">' + esc(f[1]) + '</span><span>→</span>' +
            '<span class="diff-new">' + esc(f[2]) + '</span></li>');
        }
      });

      var stagedRefs = referencedStagedImages([cur]);
      var html = '';
      if (metaRows.length) {
        html += '<div class="diff-section"><div class="diff-sec-head"><span>元信息改动</span><span>' + metaRows.length + ' 项</span></div>' +
                '<ul class="diff-meta-list">' + metaRows.join('') + '</ul></div>';
      }
      if (stagedRefs.length) {
        var totalB = stagedRefs.reduce(function (s, it) {
          return s + ((state.stagedImages[it.path] && state.stagedImages[it.path].outBytes) || 0);
        }, 0);
        html += '<div class="diff-section"><div class="diff-sec-head"><span>待原子提交的本地暂存图片</span><span>' +
                stagedRefs.length + ' 张 · ' + formatBytes(totalB) + '</span></div>' +
                '<ul class="diff-meta-list">' +
                stagedRefs.map(function (it) { return '<li><code>' + esc(it.path) + '</code></li>'; }).join('') +
                '</ul></div>';
      }
      html += renderDiffBlock('总结与评价改动', orig.ai || '', cur.ai || '');
      html += renderDiffBlock('正文改动', orig.content || '', cur.content || '');

      if (!html) {
        html = '<div class="empty-note">当前编辑内容与已保存版本完全一致，尚无改动。</div>';
      }
      body.innerHTML = html;
      if (stat) {
        stat.textContent = cur.hidden && orig.hidden && isDualRepo()
          ? '隐藏文章：仅提交至私有原文库（不触发公开站构建）'
          : (isDualRepo() ? '双仓同步：私有库 + 公开站静态产物' : '原子提交至 GitHub');
      }

      clearTimeout(closeTimer);
      modal.hidden = false;
      modal.classList.remove('is-closing');
      void modal.offsetWidth;
      requestAnimationFrame(function () { modal.classList.add('is-open'); });
      setTimeout(function () {
        var pubBtn = $('#btn-diff-publish');
        if (pubBtn) pubBtn.focus();
      }, 50);
    }

    function closeDiff(restoreFocus) {
      if (modal.hidden) return;
      modal.classList.remove('is-open');
      modal.classList.add('is-closing');
      closeTimer = setTimeout(function () {
        modal.hidden = true;
        modal.classList.remove('is-closing');
        if (restoreFocus && btn && !btn.hidden) btn.focus();
      }, 200);
    }

    btn.addEventListener('click', openDiff);
    $('#btn-diff-close').addEventListener('click', function () { closeDiff(true); });
    $('#btn-diff-back').addEventListener('click', function () { closeDiff(true); });
    $('#btn-diff-publish').addEventListener('click', function () {
      closeDiff(false);
      doSave();
    });
    modal.addEventListener('click', function (e) { if (e.target === modal) closeDiff(true); });
    document.addEventListener('keydown', function (e) {
      if (modal.hidden) return;
      if (e.key === 'Tab') { trapModalFocus(modal, e); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeDiff(true); }
    });
  }

  /* ======================================================================
     批量补全导语 / AI 总结队列弹窗（离线秒提 + 魔搭 AI 逐篇 + 单次原子提交）
     ====================================================================== */

  function initAiBatchModal() {
    var openBtn = $('#btn-ai-batch');
    var modal = $('#ai-batch-modal');
    if (!openBtn || !modal) return;

    var listEl = $('#aib-list');
    var emptyEl = $('#aib-empty');
    var sumEl = $('#aib-summary');
    var chkAll = $('#aib-check-all');
    var chkHidden = $('#aib-include-hidden');
    var progBox = $('#aib-prog');
    var progFill = $('#aib-prog-fill');
    var progText = $('#aib-prog-text');
    var btnStart = $('#btn-aib-start');
    var btnCancel = $('#btn-aib-cancel');
    var btnClose = $('#btn-aib-close');
    var btnPause = $('#btn-aib-pause');
    var btnSkip = $('#btn-aib-skip');
    var btnStop = $('#btn-aib-stop');

    var running = false;
    var paused = false;
    var stopRequested = false;
    var skipCurrent = false;
    var curCtrl = null;
    var closeTimer = null;

    function currentMode() {
      var checked = modal.querySelector('input[name="aib-mode"]:checked');
      return (checked && checked.value) || 'extract-lede';
    }

    function candidatesForMode(mode) {
      var incHidden = !!(chkHidden && chkHidden.checked);
      return state.posts.filter(function (p) {
        if (!incHidden && p.hidden === true) return false;
        if (mode === 'extract-lede') {
          return !String(p.lede || '').trim() && !!extractOneLiner(p.ai || '');
        }
        if (mode === 'ai-summary') {
          return !String(p.ai || '').trim();
        }
        if (mode === 'ai-lede') {
          return !String(p.lede || '').trim();
        }
        return false;
      });
    }

    function updateSummaryCount() {
      var chks = listEl.querySelectorAll('.aib-chk');
      var sel = listEl.querySelectorAll('.aib-chk:checked');
      sumEl.textContent = sel.length + ' / ' + chks.length + ' 篇待处理';
      if (chkAll) {
        chkAll.checked = chks.length > 0 && sel.length === chks.length;
        chkAll.indeterminate = sel.length > 0 && sel.length < chks.length;
      }
      if (!running) btnStart.disabled = sel.length === 0;
    }

    function renderCandidates() {
      var mode = currentMode();
      var cands = candidatesForMode(mode);
      emptyEl.hidden = cands.length > 0;
      listEl.hidden = cands.length === 0;
      listEl.innerHTML = cands.map(function (p) {
        return '<li data-aib-id="' + esc(p.id) + '">' +
          '<input type="checkbox" class="draft-chk aib-chk" value="' + esc(p.id) + '" checked>' +
          '<span class="aib-ttl" title="' + esc(p.title) + '">' + esc(p.title) + '</span>' +
          '<span class="aib-status">待处理</span>' +
        '</li>';
      }).join('');
      btnStart.textContent = mode === 'extract-lede' ? '离线提取并原子提交' : '开始 AI 批量补全';
      updateSummaryCount();
    }

    function setRowStatus(id, text, cls) {
      var li = listEl.querySelector('li[data-aib-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
      if (!li) return;
      var st = li.querySelector('.aib-status');
      if (!st) return;
      st.textContent = text;
      st.className = 'aib-status' + (cls ? (' ' + cls) : '');
      if (cls === 'is-run' && li.scrollIntoView) {
        try { li.scrollIntoView({ block: 'nearest' }); } catch (e) {}
      }
    }

    function setQueueUi(active) {
      running = active;
      btnStart.hidden = active;
      btnCancel.disabled = active;
      btnClose.disabled = active;
      btnPause.hidden = !active;
      btnSkip.hidden = !active;
      btnStop.hidden = !active;
      Array.prototype.forEach.call(modal.querySelectorAll('input[name="aib-mode"], #aib-include-hidden, #aib-check-all, .aib-chk'), function (el) {
        el.disabled = active;
      });
    }

    function openBatch() {
      if (!guardBatch()) return;
      progBox.hidden = true;
      setQueueUi(false);
      renderCandidates();
      clearTimeout(closeTimer);
      modal.hidden = false;
      modal.classList.remove('is-closing');
      void modal.offsetWidth;
      requestAnimationFrame(function () { modal.classList.add('is-open'); });
    }

    function closeBatch() {
      if (running) return;
      modal.classList.remove('is-open');
      modal.classList.add('is-closing');
      closeTimer = setTimeout(function () {
        modal.hidden = true;
        modal.classList.remove('is-closing');
        openBtn.focus();
      }, 200);
    }

    function waitWhilePaused() {
      if (!paused || stopRequested) return Promise.resolve();
      return delay(250).then(waitWhilePaused);
    }

    function runBatchQueue() {
      var mode = currentMode();
      var selectedIds = Array.prototype.slice.call(listEl.querySelectorAll('.aib-chk:checked'))
        .map(function (c) { return c.value; });
      if (!selectedIds.length) return;

      var byId = Object.create(null);
      state.posts.forEach(function (p) { byId[p.id] = p; });
      var targets = selectedIds.map(function (id) { return byId[id]; }).filter(Boolean);

      if (mode !== 'extract-lede') {
        var token = getAiToken();
        if (!token) {
          closeBatch();
          openAiConfigModal(false);
          toast('请先配置魔搭 Access Token 后再执行 AI 批量补全', true);
          return;
        }
      }

      var prevPostsSnapshot = JSON.parse(JSON.stringify(state.posts));
      var modified = [];
      var failedCount = 0;

      if (mode === 'extract-lede') {
        targets.forEach(function (p) {
          var one = extractOneLiner(p.ai || '');
          if (one) {
            p.lede = one;
            modified.push({ post: p, deleted: false });
            setRowStatus(p.id, '已提取', 'is-done');
          }
        });
        if (!modified.length) { toast('没有可提取的一句话定位'); return; }
        setQueueUi(true);
        btnPause.hidden = btnSkip.hidden = btnStop.hidden = true;
        progBox.hidden = false;
        progBox.classList.remove('is-indet');
        progFill.style.width = '50%';
        progText.textContent = '正在单次原子提交 ' + modified.length + ' 篇导语…';

        commitAtomic('批量提取导语（' + modified.length + ' 篇）', modified, {
          onProgress: function (msg, pct) {
            progText.textContent = msg;
            if (typeof pct === 'number') progFill.style.width = Math.round(pct * 100) + '%';
          }
        }).then(function () {
          setQueueUi(false);
          renderList();
          closeBatch();
          toast('已单次原子提交 ' + modified.length + ' 篇离线提取的导语');
        }).catch(function (err) {
          if (!err || !err.vaultSaved) state.posts = prevPostsSnapshot;
          setQueueUi(false);
          progBox.hidden = true;
          toast('提交失败：' + err.message, true);
        });
        return;
      }

      // AI 顺序队列模式（支持暂停 / 跳过 / 中止并提交已完成）
      var cfg = loadAiConfig();
      var token = getAiToken();
      var sysPrompt = activeSystemPrompt(cfg);
      paused = false;
      stopRequested = false;
      skipCurrent = false;
      setQueueUi(true);
      btnPause.textContent = '暂停';
      progBox.hidden = false;
      progBox.classList.remove('is-indet');

      function processAt(idx) {
        if (stopRequested || idx >= targets.length) {
          if (!modified.length) {
            setQueueUi(false);
            progBox.hidden = true;
            toast(failedCount ? ('队列结束，' + failedCount + ' 篇失败，未产生提交') : '未产生改动');
            return Promise.resolve();
          }
          btnPause.hidden = btnSkip.hidden = btnStop.hidden = true;
          progText.textContent = '正在单次原子提交已完成的 ' + modified.length + ' 篇…';
          progFill.style.width = '90%';
          return commitAtomic(
            'AI 批量补全' + (mode === 'ai-summary' ? '总结' : '导语') + '（' + modified.length + ' 篇）',
            modified,
            {
              onProgress: function (msg, pct) {
                progText.textContent = msg;
                if (typeof pct === 'number') progFill.style.width = Math.round(pct * 100) + '%';
              }
            }
          ).then(function () {
            setQueueUi(false);
            renderList();
            closeBatch();
            toast('AI 批量补全完成：成功提交 ' + modified.length + ' 篇' + (failedCount ? ('，失败/跳过 ' + failedCount + ' 篇') : ''));
          }).catch(function (err) {
            if (!err || !err.vaultSaved) state.posts = prevPostsSnapshot;
            setQueueUi(false);
            progBox.hidden = true;
            toast('批量提交失败：' + err.message, true);
          });
        }

        return waitWhilePaused().then(function () {
          if (stopRequested) return processAt(targets.length);
          var p = targets[idx];
          skipCurrent = false;
          curCtrl = new AbortController();
          progFill.style.width = Math.round((idx / targets.length) * 85) + '%';
          progText.textContent = '正在处理（' + (idx + 1) + '/' + targets.length + '）：' + p.title;
          setRowStatus(p.id, '生成中…', 'is-run');

          var reqPayload = mode === 'ai-summary'
            ? {
                model: cfg.model || AI_DEFAULT_MODEL,
                stream: false,
                temperature: 0.4,
                max_tokens: 1800,
                enable_thinking: false,
                messages: [
                  { role: 'system', content: sysPrompt },
                  { role: 'user', content: buildAiUserMessageForPost(p) }
                ]
              }
            : {
                model: cfg.model || AI_DEFAULT_MODEL,
                stream: false,
                temperature: 0.35,
                max_tokens: 200,
                enable_thinking: false,
                messages: [{
                  role: 'user',
                  content: '请为以下中文博客文章撰写一句 45–95 字的精炼导语（直接输出导语纯文本，不要引号、标题或多余解释，禁用套话）：\n标题：' +
                    (p.title || '') + '\n正文：\n' + safeSlice(p.content || '', 6000)
                }]
              };

          return requestModelScopeWithFailover(token, reqPayload, curCtrl.signal, null)
            .then(function (pack) { return pack.res.json(); })
            .then(function (data) {
              var txt = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
              if (mode === 'ai-summary') {
                var cleaned = cleanAiMarkdown(txt || '', true);
                if (!cleaned) throw new Error('返回空内容');
                var r = parseAiRubric(cleaned);
                var headRe = /###\s*综合评分\s*[:：]\s*(?:\*\*)?\d{1,3}(?:\*\*)?\s*\/\s*100/;
                if (r.sum !== null && headRe.test(cleaned)) {
                  cleaned = cleaned.replace(headRe, '### 综合评分：' + r.sum + ' / 100');
                }
                p.ai = cleaned;
                var totalScore = r.sum !== null ? r.sum : r.headScore;
                if (cfg.autoScore && totalScore !== null && !r.dimInvalid && typeof p.score !== 'number') {
                  p.score = totalScore;
                }
                if (!String(p.lede || '').trim()) {
                  var one = extractOneLiner(cleaned);
                  if (one) p.lede = one;
                }
                modified.push({ post: p, deleted: false });
                setRowStatus(p.id, '已完成' + (totalScore !== null ? (' · ' + totalScore + '分') : ''), 'is-done');
              } else {
                var ledeTxt = cleanAiMarkdown(txt || '', true).replace(/^["'「『]|["'」』]$/g, '').replace(/\s+/g, ' ').trim();
                if (!ledeTxt) throw new Error('返回空导语');
                p.lede = safeSlice(ledeTxt, 220);
                modified.push({ post: p, deleted: false });
                setRowStatus(p.id, '已提炼', 'is-done');
              }
            })
            .catch(function (err) {
              failedCount++;
              if (skipCurrent) setRowStatus(p.id, '已跳过', '');
              else if (stopRequested) setRowStatus(p.id, '已中止', '');
              else setRowStatus(p.id, '失败：' + safeSlice((err && err.message) || '错误', 18), 'is-err');
            })
            .then(function () {
              curCtrl = null;
              return delay(stopRequested ? 0 : 1200).then(function () {
                return processAt(idx + 1);
              });
            });
        });
      }

      processAt(0);
    }

    openBtn.addEventListener('click', openBatch);
    btnClose.addEventListener('click', closeBatch);
    btnCancel.addEventListener('click', closeBatch);
    btnStart.addEventListener('click', runBatchQueue);
    btnPause.addEventListener('click', function () {
      paused = !paused;
      btnPause.textContent = paused ? '继续' : '暂停';
      if (paused) progText.textContent = '队列已暂停，点「继续」恢复…';
    });
    btnSkip.addEventListener('click', function () {
      skipCurrent = true;
      if (curCtrl) try { curCtrl.abort(); } catch (e) {}
    });
    btnStop.addEventListener('click', function () {
      stopRequested = true;
      paused = false;
      if (curCtrl) try { curCtrl.abort(); } catch (e) {}
    });
    Array.prototype.forEach.call(modal.querySelectorAll('input[name="aib-mode"]'), function (r) {
      r.addEventListener('change', renderCandidates);
    });
    if (chkHidden) chkHidden.addEventListener('change', renderCandidates);
    if (chkAll) {
      chkAll.addEventListener('change', function () {
        Array.prototype.forEach.call(listEl.querySelectorAll('.aib-chk'), function (c) {
          c.checked = chkAll.checked;
        });
        updateSummaryCount();
      });
    }
    listEl.addEventListener('change', function (e) {
      if (e.target && e.target.classList && e.target.classList.contains('aib-chk')) updateSummaryCount();
    });
    modal.addEventListener('click', function (e) { if (e.target === modal && !running) closeBatch(); });
    document.addEventListener('keydown', function (e) {
      if (modal.hidden) return;
      if (e.key === 'Tab') { trapModalFocus(modal, e); return; }
      if (e.key === 'Escape' && !running) { e.preventDefault(); closeBatch(); }
    });
  }

  /* ======================================================================
     启动
     ====================================================================== */

  document.addEventListener('DOMContentLoaded', function () {
    initSync();
    bind();
    renderRepoInfo();
    renderConnect();

    if (!CFG.owner || !CFG.repo) { show('connect'); return; }

    if (location.protocol === 'file:') {
      var hint = document.createElement('p');
      hint.className = 'lead';
      hint.style.cssText = 'margin:16px 0 0;font-size:13.5px';
      hint.innerHTML = '你正在本地打开这个页面，功能完全可用。' +
        '如果浏览器拦了跨域请求，可以改用 <code>node .tools/preview.js</code> 起本地服务。';
      $('#view-connect .admin-card').appendChild(hint);
    }

    show('connect');

    var saved = getSavedToken();
    if (!saved) return;

    var btn = $('#btn-connect');
    btn.disabled = true;
    btn.textContent = '正在自动登录…';
    loginProgress('正在验证令牌…');

    connect(saved, onLoginProgress, state.tokenSessionOnly).catch(function (err) {
      loginProgressDone();
      var authFail = !!err && (err.status === 401 || err.missingPushPerm === true);
      if (authFail) setToken('', false);
      show('connect');
      toast((authFail ? '令牌失效或权限不足' : '这次没连上') + '：' + err.message +
            (authFail ? '，请重新贴一次令牌'
                      : '。令牌还留着，点「连接仓库」再试一次就行（不用重贴）'), true);
    }).then(function () {
      loginProgressDone();
      btn.disabled = false;
      btn.textContent = '连接仓库';
    });
  });

})();
