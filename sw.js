/* ==========================================================================
   sw.js — 公开阅读页离线与极速秒开缓存（PWA Service Worker）
   --------------------------------------------------------------------------
   缓存策略：
     1. 预渲染静态文章页（/p/*.html）与允许列表内的公开数据（index/search/site/order/c/*.json）：
        Stale-While-Revalidate + 404 自动清理（配合悬停/触控预加载实现点进文章零等待秒开，
        后台静默更新缓存；若文章已被隐藏或删除返回 404/410，立即清除旧缓存防回显）。
     2. 根页面（index.html / archive.html / post.html / about.html）与 Feed：
        Network-First（带快速缓存兜底：命中缓存时若网络超过 300ms 立即先展示缓存并后台更新；
        404 自动清除旧缓存，5xx 或断网回退缓存且支持忽略查询参数匹配同壳页面）。
     3. 静态资源（CSS / JS / 图片 / 自托管 KaTeX 字体）：
        Stale-While-Revalidate（秒开 + event.waitUntil 保证后台更新完成）。
     4. 严格绕过：跨源请求（GitHub API 等）、写作台（write.html / admin.*）、
        重复斜杠强刷变体路径（「同步最新」）、以及未列入公开白名单的数据文件。
     5. 支持 postMessage({ type: 'EE_CLEAR_CACHE' })：仅清理本站点 ee-* 缓存。
   ========================================================================== */
var CACHE_VERSION = 'ee-957eba15'; /* EE:SW_VERSION */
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

function isStaticPostPath(pathname) {
  return /^\/p\/[^/]+\.html$/i.test(pathname);
}

function isHtmlRequest(request, pathname) {
  if (request.mode === 'navigate') return true;
  if (pathname === '/' || /\/$/.test(pathname)) return true;
  return /\.html$/i.test(pathname);
}

function isFeedPath(pathname) {
  return pathname === '/feed.xml' || pathname === '/feed.json';
}

function isStaticAssetPath(pathname) {
  return pathname.indexOf('/assets/') === 0 ||
         pathname === '/write.config.js' ||
         pathname === '/manifest.webmanifest';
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

function matchWithFallback(request, fallbackUrl, ignoreSearchFallback) {
  return caches.match(request).then(function (cached) {
    if (cached) return cached;
    if (ignoreSearchFallback) {
      return caches.match(request, { ignoreSearch: true }).then(function (shell) {
        if (shell) return shell;
        return fallbackUrl ? caches.match(fallbackUrl) : null;
      });
    }
    return fallbackUrl ? caches.match(fallbackUrl) : null;
  });
}

function networkFirst(event, request, cacheName, fallbackUrl, ignoreSearchFallback, fastCacheMs) {
  var netPromise = fetch(request).then(function (response) {
    if (!response) return response;

    // 404/410 说明该文章或数据已被删除或隐藏，主动清掉旧缓存，防止离线回显
    if (response.status === 404 || response.status === 410) {
      var delPromise = caches.open(cacheName).then(function (cache) {
        return cache.delete(request);
      }).catch(function () {});
      if (event && event.waitUntil) event.waitUntil(delPromise);
      return response;
    }

    // 5xx 服务端异常时优先回退到缓存
    if (response.status >= 500) {
      return matchWithFallback(request, fallbackUrl, ignoreSearchFallback).then(function (cached) {
        return cached || response;
      });
    }

    if (response.ok && response.type === 'basic') {
      var copy = response.clone();
      var putPromise = caches.open(cacheName).then(function (cache) {
        return cache.put(request, copy);
      }).catch(function () {});
      if (event && event.waitUntil) event.waitUntil(putPromise);
    }
    return response;
  }).catch(function () {
    return matchWithFallback(request, fallbackUrl, ignoreSearchFallback).then(function (cached) {
      if (cached) return cached;
      return new Response('当前处于离线状态，该页面尚未缓存。', {
        status: 503,
        statusText: 'Service Unavailable',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    });
  });

  if (!fastCacheMs) return netPromise;

  // 若本地已有缓存且 GitHub Pages 回源超过阈值（如 300ms），立刻先用缓存渲染，同时后台继续刷新
  return caches.match(request).then(function (cached) {
    if (!cached) return netPromise;
    if (event && event.waitUntil) event.waitUntil(netPromise.catch(function () {}));
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) { settled = true; resolve(cached); }
      }, fastCacheMs);
      netPromise.then(function (res) {
        clearTimeout(timer);
        if (!settled) { settled = true; resolve(res); }
      }, function () {
        clearTimeout(timer);
        if (!settled) { settled = true; resolve(cached); }
      });
    });
  });
}

/* 预渲染文章页与公开数据专用 SWR：命中缓存直接秒开，后台绕开 HTTP 磁盘旧缓存静默刷新；若远端返回 404/410 立即清缓存 */
function staleWhileRevalidateWithEvict(event, request, cacheName, fallbackUrl) {
  return caches.open(cacheName).then(function (cache) {
    return cache.match(request).then(function (cached) {
      var netReq = cached ? new Request(request, { cache: 'no-cache' }) : request;
      var networkPromise = fetch(netReq).then(function (response) {
        if (!response) return response;
        if (response.status === 404 || response.status === 410) {
          var delP = cache.delete(request).catch(function () {});
          if (event && event.waitUntil) event.waitUntil(delP);
          return response;
        }
        if (response.status >= 500) {
          return cached || response;
        }
        if (response.ok && response.type === 'basic') {
          var prevEtag = cached && cached.headers && cached.headers.get('etag');
          var nextEtag = response.headers && response.headers.get('etag');
          var prevLen = cached && cached.headers && cached.headers.get('content-length');
          var nextLen = response.headers && response.headers.get('content-length');
          var changed = Boolean(cached && ((prevEtag && nextEtag && prevEtag !== nextEtag) || (prevLen && nextLen && prevLen !== nextLen)));
          var putP = cache.put(request, response.clone()).then(function () {
            if (!changed) return;
            var u;
            try { u = new URL(request.url); } catch (e) { return; }
            if (u.pathname === '/data/index.json' && self.clients && self.clients.matchAll) {
              return self.clients.matchAll({ type: 'window' }).then(function (list) {
                list.forEach(function (client) {
                  try { client.postMessage({ type: 'EE_DATA_UPDATED', path: u.pathname }); } catch (e) {}
                });
              });
            }
          }).catch(function () {});
          if (event && event.waitUntil) event.waitUntil(putP);
        }
        return response;
      }).catch(function () {
        if (cached) return cached;
        return matchWithFallback(request, fallbackUrl, true).then(function (fb) {
          if (fb) return fb;
          return new Response('当前处于离线状态，该页面尚未缓存。', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        });
      });

      if (cached) {
        if (event && event.waitUntil) event.waitUntil(networkPromise.catch(function () {}));
        return cached;
      }
      return networkPromise;
    });
  });
}

function staleWhileRevalidate(event, request, cacheName) {
  return caches.open(cacheName).then(function (cache) {
    return cache.match(request).then(function (cached) {
      var networkPromise = fetch(request).then(function (response) {
        if (response && response.ok && response.type === 'basic') {
          return cache.put(request, response.clone()).then(function () {
            return response;
          }).catch(function () { return response; });
        }
        return response;
      }).catch(function () {
        return cached || new Response('', { status: 503, statusText: 'Offline' });
      });
      if (cached) {
        if (event && event.waitUntil) event.waitUntil(networkPromise.catch(function () {}));
        return cached;
      }
      return networkPromise;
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

  // 数据目录：仅公开白名单走 SWR（秒开 + 后台更新 + 404 自动清理），其余直接绕过
  if (cleanPath.indexOf('/data/') === 0) {
    if (!isPublicDataPath(cleanPath)) return;
    event.respondWith(staleWhileRevalidateWithEvict(event, req, CACHE_PAGES, null));
    return;
  }

  // Feed 走 Network-First
  if (isFeedPath(cleanPath)) {
    event.respondWith(networkFirst(event, req, CACHE_PAGES, null, false, 0));
    return;
  }

  // 预渲染文章页 /p/*.html：SWR + 404 清理（配合意图预加载点开即秒显）
  if (isStaticPostPath(cleanPath)) {
    event.respondWith(staleWhileRevalidateWithEvict(event, req, CACHE_PAGES, './index.html'));
    return;
  }

  // 公开根 HTML 页面：带 300ms 快速缓存兜底的 Network-First（断网优先同壳回退）
  if (isHtmlRequest(req, cleanPath)) {
    event.respondWith(networkFirst(event, req, CACHE_PAGES, './index.html', true, 300));
    return;
  }

  // 静态资源（含 assets/vendor/katex/）：Stale-While-Revalidate
  if (isStaticAssetPath(cleanPath)) {
    event.respondWith(staleWhileRevalidate(event, req, CACHE_ASSETS));
  }
});

self.addEventListener('message', function (event) {
  var data = event && event.data;
  if (!data || data.type !== 'EE_CLEAR_CACHE') return;
  var replyPort = event.ports && event.ports[0];
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k.indexOf(CACHE_PREFIX) === 0 ? caches.delete(k) : null;
      }));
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
