/* ==========================================================================
   sw.js — 公开阅读页离线缓存（PWA Service Worker）
   --------------------------------------------------------------------------
   缓存策略：
     1. 公开 HTML 与允许列表内的公开数据（index/search/site/order/c/*.json）：
        Network-First（在线始终优先拿最新，断网时回退缓存）。
     2. 静态资源（CSS / JS / 图片 / 自托管 KaTeX 字体）：
        Stale-While-Revalidate（秒开 + 后台静默更新）。
     3. 严格绕过：跨源请求（如 GitHub API）、写作台（write.html / admin.*）、
        重复斜杠强刷变体路径、以及未列入公开白名单的数据文件。
     4. 支持 postMessage({ type: 'EE_CLEAR_CACHE' })：配合页头「同步最新」按钮
        彻底清空 SW 缓存后再硬刷。
   ========================================================================== */
var CACHE_VERSION = 'ee-54c21323'; /* EE:SW_VERSION */
var CACHE_PAGES = 'ee-pages-' + CACHE_VERSION;
var CACHE_ASSETS = 'ee-assets-' + CACHE_VERSION;
var CACHE_PREFIX = 'ee-';

var CORE_PRECACHE = [
  './',
  './index.html',
  './archive.html',
  './post.html',
  './about.html',
  './manifest.webmanifest'
];

/* 显式公开数据白名单：未列出的 /data/* 路径一律直连网络、绝不进入缓存 */
function isPublicDataPath(pathname) {
  return pathname === '/data/index.json' ||
         pathname === '/data/search.json' ||
         pathname === '/data/site.json' ||
         pathname === '/data/order.json' ||
         /^\/data\/c\/[^/]+\.json$/.test(pathname);
}

function isAdminOrBypassPath(pathname) {
  return pathname === '/write.html' ||
         pathname === '/sw.js' ||
         pathname === '/assets/js/admin.js' ||
         pathname === '/assets/css/admin.css';
}

function isHtmlRequest(request, pathname) {
  if (request.mode === 'navigate') return true;
  if (pathname === '/' || /\/$/.test(pathname)) return true;
  return /\.html$/i.test(pathname);
}

function isStaticAssetPath(pathname) {
  return pathname.indexOf('/assets/') === 0 ||
         pathname === '/write.config.js' ||
         pathname === '/manifest.webmanifest' ||
         pathname === '/feed.xml';
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_PAGES).then(function (cache) {
      return Promise.all(CORE_PRECACHE.map(function (url) {
        return cache.add(url).catch(function () { /* 单项失败不阻塞安装 */ });
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key.indexOf(CACHE_PREFIX) === 0 && key !== CACHE_PAGES && key !== CACHE_ASSETS) {
          return caches.delete(key);
        }
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function networkFirst(request, cacheName, fallbackUrl) {
  return fetch(request).then(function (response) {
    if (response && response.ok && response.type === 'basic') {
      var copy = response.clone();
      caches.open(cacheName).then(function (cache) {
        cache.put(request, copy).catch(function () {});
      });
    }
    return response;
  }).catch(function () {
    return caches.match(request).then(function (cached) {
      if (cached) return cached;
      if (fallbackUrl) return caches.match(fallbackUrl);
      return new Response('当前处于离线状态，该页面尚未缓存。', {
        status: 503,
        statusText: 'Service Unavailable',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    });
  });
}

function staleWhileRevalidate(request, cacheName) {
  return caches.open(cacheName).then(function (cache) {
    return cache.match(request).then(function (cached) {
      var networkPromise = fetch(request).then(function (response) {
        if (response && response.ok && response.type === 'basic') {
          cache.put(request, response.clone()).catch(function () {});
        }
        return response;
      }).catch(function () {
        return cached || new Response('', { status: 503, statusText: 'Offline' });
      });
      return cached || networkPromise;
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (!req || req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  // 跨源请求（含 GitHub API / 外部图床 / 评论 iframe）一律直连不拦截
  if (url.origin !== self.location.origin) return;

  // 带连续斜杠的「同步最新」回源变体路径一律直连，避免被缓存拦截
  var cleanPath = url.pathname.replace(/\/{2,}/g, '/');
  if (cleanPath !== url.pathname) return;

  // 写作台与脚本本身绝不缓存
  if (isAdminOrBypassPath(cleanPath)) return;

  // 数据目录：仅公开白名单走 Network-First，其余直接绕过
  if (cleanPath.indexOf('/data/') === 0) {
    if (!isPublicDataPath(cleanPath)) return;
    event.respondWith(networkFirst(req, CACHE_PAGES, null));
    return;
  }

  // 公开 HTML 页面：Network-First（断网回退缓存或首页）
  if (isHtmlRequest(req, cleanPath)) {
    event.respondWith(networkFirst(req, CACHE_PAGES, './index.html'));
    return;
  }

  // 静态资源（含 assets/vendor/katex/）：Stale-While-Revalidate
  if (isStaticAssetPath(cleanPath)) {
    event.respondWith(staleWhileRevalidate(req, CACHE_ASSETS));
  }
});

self.addEventListener('message', function (event) {
  var data = event && event.data;
  if (!data || data.type !== 'EE_CLEAR_CACHE') return;
  var replyPort = event.ports && event.ports[0];
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) { return caches.delete(k); }));
    }).then(function () {
      if (replyPort) replyPort.postMessage({ ok: true });
      else if (event.source && event.source.postMessage) {
        event.source.postMessage({ type: 'EE_CACHE_CLEARED', ok: true });
      }
    }).catch(function () {
      if (replyPort) replyPort.postMessage({ ok: false });
    })
  );
});
