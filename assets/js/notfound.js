/* ==========================================================================
   notfound.js — 404 页面路由兜底与交互（零内联脚本）
   ========================================================================== */
(function () {
  'use strict';

  // 1. 立即拦截静态文章兜底路径（兼容重复前导斜杠变体路径）
  var normPath = (location.pathname || '/').replace(/^\/+/, '/');
  var m = /^\/p\/([^/]+)\.html$/.exec(normPath);
  if (m) {
    try {
      location.replace('/post.html?p=' + encodeURIComponent(decodeURIComponent(m[1])));
      return;
    } catch (e) { /* ignore malformed path */ }
  }

  // 2. 绑定页头「同步最新」与「随便逛一篇」按钮
  document.addEventListener('DOMContentLoaded', function () {
    var syncBtn = document.querySelector('.sync-btn');
    if (syncBtn) {
      syncBtn.addEventListener('click', function () {
        syncBtn.classList.add('is-busy');
        syncBtn.disabled = true;
        try { sessionStorage.setItem('ee-sync', String(Date.now())); } catch (e) { /* ignore */ }

        var go = function () {
          if (/^https?:$/.test(location.protocol)) {
            var slashes = new Array(2 + (Date.now() % 200) + 1).join('/');
            var clean = (location.pathname || '/').replace(/^\/+/, '');
            location.replace(location.origin + '/' + slashes + clean + location.search + location.hash);
          } else {
            location.reload();
          }
        };

        var clearTasks = [];
        try {
          if ('caches' in window) {
            clearTasks.push(
              caches.keys().then(function (keys) {
                return Promise.all(keys.map(function (k) {
                  return k.indexOf('ee-') === 0 ? caches.delete(k) : null;
                }));
              }).catch(function () {})
            );
          }
          if (navigator.serviceWorker && navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({ type: 'EE_CLEAR_CACHE' });
          }
        } catch (e) { /* ignore */ }

        Promise.all(clearTasks).then(go, go);
      });
    }

    var rb = document.getElementById('nf-random');
    if (rb) {
      rb.addEventListener('click', function () {
        if (window.EE_AMBIENCE && window.EE_AMBIENCE.goRandomPost) {
          window.EE_AMBIENCE.goRandomPost();
        } else if (typeof window.EE_NAVIGATE === 'function') {
          window.EE_NAVIGATE('/index.html');
        } else {
          location.href = '/index.html';
        }
      });
    }
  });
})();
