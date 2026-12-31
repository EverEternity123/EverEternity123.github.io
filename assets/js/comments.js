/* ==========================================================================
   comments.js — 可插拔文章评论系统 + 编辑联系卡片
   --------------------------------------------------------------------------
   · 默认关闭（write.config.js 中 comments.enabled === false）：
     零第三方网络请求，在 #post-comments 内渲染克制的「写信或交流」联系卡片
     （自动读取 GitHub 主页与邮箱，支持一键复制邮箱）。
   · 开启时（enabled === true）：
     滚动接近视口时通过 IntersectionObserver 懒加载 Giscus 或 Waline，
     并监听 window 的 ee:theme-change 事件实时同步明暗主题。
   ========================================================================== */
(function (global) {
  'use strict';

  var activeObserver = null;
  var activeThemeHandler = null;
  var activeSiteHandler = null;
  var walineInstance = null;

  function esc(s) {
    if (global.MD && typeof global.MD.escape === 'function') {
      return global.MD.escape(s);
    }
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg, isErr) {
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
    el.classList.toggle('err', !!isErr);
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { el.classList.remove('show'); }, 2200);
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

  function getConfig() {
    var bc = global.BLOG_CONFIG || {};
    var c = bc.comments || {};
    return {
      owner: String(bc.owner || 'EverEternity123').trim(),
      enabled: c.enabled === true,
      provider: String(c.provider || 'giscus').toLowerCase(),
      contactEmail: String(c.contactEmail || '').trim(),
      giscus: c.giscus || {},
      waline: c.waline || {}
    };
  }

  function extractEmail(cfg) {
    if (cfg.contactEmail) return cfg.contactEmail;
    var site = global.SITE && global.SITE.data;
    if (site) {
      if (site.contact && site.contact.email) return String(site.contact.email).trim();
      var body = (site.about && site.about.body) || '';
      var m = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.exec(body);
      if (m) return m[0];
    }
    return '';
  }

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function cleanup() {
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }
    if (activeThemeHandler) {
      global.removeEventListener('ee:theme-change', activeThemeHandler);
      activeThemeHandler = null;
    }
    if (activeSiteHandler) {
      global.removeEventListener('ee:site-ready', activeSiteHandler);
      activeSiteHandler = null;
    }
    if (walineInstance && typeof walineInstance.destroy === 'function') {
      try { walineInstance.destroy(); } catch (e) { /* ignore */ }
    }
    walineInstance = null;
  }

  function ensureContainer() {
    var el = document.getElementById('post-comments');
    if (el) return el;
    var main = document.getElementById('post-main');
    if (!main) return null;
    el = document.createElement('section');
    el.id = 'post-comments';
    el.className = 'post-comments';
    el.setAttribute('aria-label', '交流与评论');
    var nav = document.getElementById('post-nav');
    if (nav && nav.parentNode === main) main.insertBefore(el, nav);
    else main.appendChild(el);
    return el;
  }

  function renderContactCard(container, post, cfg) {
    var email = extractEmail(cfg);
    var title = (post && post.title) ? String(post.title).trim() : '';
    var subject = title ? '关于《' + title + '》' : '来自博客读者的来信';
    var ghUrl = 'https://github.com/' + encodeURIComponent(cfg.owner);

    var mailSvg =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>';
    var copySvg =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="9" y="9" width="11" height="11" rx="2"/>' +
      '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
    var ghSvg =
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49' +
      ' 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49' +
      '-.91-.64.07-.63.07-.63 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.36 1.12 2.94.86.09-.67' +
      '.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26' +
      '-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35' +
      ' 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.64 1.03 2.76' +
      ' 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.47-.01 2.81 0 .27.18' +
      '.59.69.49A10.03 10.03 0 0 0 22 12.26C22 6.58 17.52 2 12 2z"/></svg>';

    var actionsHtml = '';
    if (email) {
      actionsHtml +=
        '<a class="ee-contact-btn is-primary" href="mailto:' + esc(email) +
          '?subject=' + encodeURIComponent(subject) + '" rel="noopener noreferrer">' +
          mailSvg + '<span>写信交流</span></a>' +
        '<button type="button" class="ee-contact-btn ee-contact-copy" data-copy-email="' +
          esc(email) + '">' + copySvg + '<span>复制邮箱</span></button>';
    }
    actionsHtml +=
      '<a class="ee-contact-btn' + (email ? '' : ' is-primary') + '" href="' + esc(ghUrl) +
      '" target="_blank" rel="noopener noreferrer">' + ghSvg + '<span>GitHub · @' +
      esc(cfg.owner) + '</span></a>';

    var desc = title
      ? '本站默认不挂载第三方评论追踪脚本。如果你对《' + esc(title) + '》有想法、补充或指正，欢迎写信或来 GitHub 聊聊。'
      : '本站默认不挂载第三方评论追踪脚本。欢迎通过邮件来信，或在 GitHub 上打个招呼。';

    container.innerHTML =
      '<div class="ee-contact-card">' +
        '<div class="ee-contact-eyebrow">写信或交流</div>' +
        '<h2 class="ee-contact-title">读完有话想说？</h2>' +
        '<p class="ee-contact-desc">' + desc + '</p>' +
        '<div class="ee-contact-actions">' + actionsHtml + '</div>' +
      '</div>';
    container.hidden = false;

    var copyBtn = container.querySelector('.ee-contact-copy');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var addr = copyBtn.getAttribute('data-copy-email');
        if (!addr) return;
        copyText(addr).then(function () {
          showToast('已复制邮箱：' + addr);
        }).catch(function () {
          showToast('复制失败，请手动复制：' + addr, true);
        });
      });
    }
  }

  function isSafeScriptSrc(url) {
    if (!url || typeof url !== 'string') return false;
    var u = url.trim();
    return /^https:\/\//i.test(u) || /^\/(?!\/)/.test(u) || /^\.\.?\//.test(u);
  }

  function giscusThemeFor(g, mode) {
    if (mode === 'dark') return g.darkTheme || 'dark_dimmed';
    return g.lightTheme || 'light';
  }

  function mountGiscus(mountEl, cfg) {
    var g = cfg.giscus;
    if (!g.repo || !g.repoId || !g.categoryId) {
      mountEl.innerHTML =
        '<p class="ee-comments-error">Giscus 尚未配置完整（请在 write.config.js 填写 repo / repoId / categoryId）。</p>';
      return;
    }
    mountEl.innerHTML = '';
    var s = document.createElement('script');
    s.src = 'https://giscus.app/client.js';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.setAttribute('data-repo', g.repo);
    s.setAttribute('data-repo-id', g.repoId);
    if (g.category) s.setAttribute('data-category', g.category);
    s.setAttribute('data-category-id', g.categoryId);
    s.setAttribute('data-mapping', g.mapping || 'pathname');
    s.setAttribute('data-strict', String(g.strict != null ? g.strict : '0'));
    s.setAttribute('data-reactions-enabled', String(g.reactionsEnabled != null ? g.reactionsEnabled : '1'));
    s.setAttribute('data-emit-metadata', String(g.emitMetadata != null ? g.emitMetadata : '0'));
    s.setAttribute('data-input-position', g.inputPosition || 'top');
    s.setAttribute('data-theme', giscusThemeFor(g, currentTheme()));
    s.setAttribute('data-lang', g.lang || 'zh-CN');
    s.setAttribute('data-loading', 'lazy');
    s.onerror = function () {
      mountEl.innerHTML = '<p class="ee-comments-error">Giscus 评论脚本加载失败（请检查网络与 CSP 策略）。</p>';
    };
    mountEl.appendChild(s);

    var sendGiscusTheme = function (mode) {
      var iframe = mountEl.querySelector('iframe.giscus-frame');
      if (iframe && iframe.contentWindow) {
        iframe.contentWindow.postMessage(
          { giscus: { setConfig: { theme: giscusThemeFor(g, mode) } } },
          'https://giscus.app'
        );
      }
    };

    if (typeof MutationObserver !== 'undefined') {
      var mo = new MutationObserver(function () {
        var iframe = mountEl.querySelector('iframe.giscus-frame');
        if (iframe) {
          mo.disconnect();
          iframe.addEventListener('load', function () { sendGiscusTheme(currentTheme()); }, { once: true });
        }
      });
      mo.observe(mountEl, { childList: true, subtree: true });
    }

    activeThemeHandler = function (ev) {
      var mode = (ev && ev.detail && ev.detail.theme) || currentTheme();
      sendGiscusTheme(mode);
    };
    global.addEventListener('ee:theme-change', activeThemeHandler);
  }

  function mountWaline(mountEl, cfg) {
    var w = cfg.waline;
    var validServer = w.serverURL && /^https?:\/\//i.test(String(w.serverURL).trim());
    if (!validServer || !isSafeScriptSrc(w.scriptUrl)) {
      mountEl.innerHTML =
        '<p class="ee-comments-error">Waline 尚未配置完整（请在 write.config.js 填写合法的 serverURL 与 scriptUrl）。</p>';
      return;
    }
    mountEl.innerHTML = '';

    if (w.styleUrl && isSafeScriptSrc(w.styleUrl) && !document.querySelector('link[data-ee-waline-css]')) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = w.styleUrl;
      link.setAttribute('data-ee-waline-css', '1');
      document.head.appendChild(link);
    }

    function initWaline() {
      if (!global.Waline || typeof global.Waline.init !== 'function') {
        mountEl.innerHTML = '<p class="ee-comments-error">Waline 脚本未暴露 Waline.init。</p>';
        return;
      }
      walineInstance = global.Waline.init({
        el: mountEl,
        serverURL: w.serverURL,
        lang: w.lang || 'zh-CN',
        dark: w.dark || 'html[data-theme="dark"]'
      });
      activeThemeHandler = function () {
        if (walineInstance && typeof walineInstance.update === 'function') {
          try { walineInstance.update({}); } catch (e) { /* ignore */ }
        }
      };
      global.addEventListener('ee:theme-change', activeThemeHandler);
    }

    if (global.Waline && typeof global.Waline.init === 'function') {
      initWaline();
    } else {
      var s = document.createElement('script');
      s.src = w.scriptUrl;
      s.async = true;
      s.onload = initWaline;
      s.onerror = function () {
        mountEl.innerHTML = '<p class="ee-comments-error">评论脚本加载失败（请检查网络与 CSP 策略）。</p>';
      };
      document.head.appendChild(s);
    }
  }

  function mountProvider(container, cfg) {
    var label = cfg.provider === 'waline' ? 'Waline' : 'Giscus';
    container.innerHTML =
      '<div class="ee-comments-wrap">' +
        '<div class="ee-comments-head">' +
          '<h2 class="ee-comments-title">读者交流</h2>' +
          '<span class="ee-comments-provider">' + esc(label) + '</span>' +
        '</div>' +
        '<div class="ee-comments-mount">' +
          '<p class="ee-comments-placeholder">滚动到此处将按需加载评论区…</p>' +
        '</div>' +
      '</div>';
    container.hidden = false;

    var mountEl = container.querySelector('.ee-comments-mount');
    var loaded = false;
    function loadNow() {
      if (loaded) return;
      loaded = true;
      if (cfg.provider === 'waline') mountWaline(mountEl, cfg);
      else mountGiscus(mountEl, cfg);
    }

    if ('IntersectionObserver' in global) {
      activeObserver = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            if (activeObserver) { activeObserver.disconnect(); activeObserver = null; }
            loadNow();
            break;
          }
        }
      }, { rootMargin: '260px 0px' });
      activeObserver.observe(container);
    } else {
      loadNow();
    }
  }

  function mount(post) {
    cleanup();
    var container = ensureContainer();
    if (!container || !post) return;
    var cfg = getConfig();

    if (!cfg.enabled) {
      renderContactCard(container, post, cfg);
      // 若 site.json 尚未到达且未手动指定邮箱，待 site-ready 后无感补全邮箱按钮
      if (!extractEmail(cfg)) {
        activeSiteHandler = function () {
          if (extractEmail(cfg)) {
            renderContactCard(container, post, cfg);
            if (activeSiteHandler) {
              global.removeEventListener('ee:site-ready', activeSiteHandler);
              activeSiteHandler = null;
            }
          }
        };
        global.addEventListener('ee:site-ready', activeSiteHandler);
      }
      return;
    }

    mountProvider(container, cfg);
  }

  global.EE_COMMENTS = {
    mount: mount,
    unmount: cleanup
  };
})(window);
