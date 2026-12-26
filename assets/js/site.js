/* ==========================================================================
   site.js — 站点固定内容的渲染（首页介绍 / 关于页 / 页脚落款）
   --------------------------------------------------------------------------
   数据来自 data/site.json，写作台的「站点信息」那一屏改的就是它。
   前台（app.js）和写作台预览（admin.js）共用这里的实现，避免两份代码走样。

   设计要点：
     1. 字段为空就不动页面，静态兜底内容保留，不会开天窗。
     2. 仅当内容与现有 DOM 不同时才写入，减少无谓重绘与布局抖动。
     3. 关于页正文里单独一行写 {{此刻}}，卡片就渲染在那个位置；
        没写就放在正文最后。若包含公式则懒加载 KaTeX。
   ========================================================================== */
(function (global) {
  'use strict';

  var SITE_URL = 'data/site.json';
  var SYNC_KEY = 'ee-sync';
  var SYNC_TTL = 11 * 60 * 1000;      // CDN max-age 为 600s，留 1 分钟余量

  function syncFresh() {
    try {
      var v = Number(global.sessionStorage.getItem(SYNC_KEY) || 0);
      if (!v) return false;
      if (Date.now() - v > SYNC_TTL) {
        global.sessionStorage.removeItem(SYNC_KEY);
        return false;
      }
      return true;
    } catch (e) { return false; }
  }

  /* 平时原样返回（命中 CDN 缓存，快）；新鲜窗口内换成路径变体（回源，拿最新）。 */
  function busted(url) {
    if (!syncFresh()) return url;
    var m = url.lastIndexOf('/');
    if (m < 0) return url;
    var n = 3 + (Date.now() % 200);
    return url.slice(0, m) + new Array(n + 1).join('/') + url.slice(m + 1);
  }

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

  function resolveSiteUrl() {
    if (!document.querySelector('base') && location.pathname.indexOf('/p/') >= 0) {
      return '../' + SITE_URL;
    }
    return SITE_URL;
  }

  function load() {
    return fetch(busted(resolveSiteUrl())).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  /* 「此刻」卡片：标题 + 若干「名称 / 内容」 */
  function nowCardHTML(now) {
    if (!now || !now.title) return '';
    var items = (now.items || []).filter(function (it) {
      return it && (it.label || it.text);
    }).map(function (it) {
      return '<dt>' + esc(it.label || '') + '</dt>' +
             '<dd>' + esc(it.text || '') + '</dd>';
    }).join('');
    if (!items) return '';
    return '<div class="now-card">' +
             '<div class="now-title"><span class="pulse"></span>' +
               esc(now.title) + '</div>' +
             '<dl>' + items + '</dl>' +
           '</div>';
  }

  function aboutBodyHTML(body, now) {
    var html = (global.MD && typeof global.MD.render === 'function')
      ? global.MD.render(body)
      : '<p>' + esc(body || '').replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>') + '</p>';
    var card = nowCardHTML(now);
    if (!card) return html;
    var marker = /<p>\s*\{\{\s*此刻\s*\}\}\s*<\/p>/;
    return marker.test(html) ? html.replace(marker, function () { return card; }) : html + '\n' + card;
  }

  function setTextIfChanged(el, text) {
    if (!el || !text) return;
    if (el.textContent !== text) el.textContent = text;
  }

  /* 把 site.json 的内容填进页面。任何一段为空就跳过那一段。 */
  function apply(site) {
    if (!site || typeof site !== 'object') return;

    global.SITE.data = site;

    var $ = function (s) { return document.querySelector(s); };

    var hero = site.hero || {};
    setTextIfChanged($('#hero-title'), hero.title);
    setTextIfChanged($('#hero-tagline'), hero.tagline);

    var chipsEl = $('#hero-chips');
    if (chipsEl && Array.isArray(hero.chips) && hero.chips.length) {
      var chipsHtml = hero.chips.map(function (c) {
        return '<span class="chip">' + esc(c) + '</span>';
      }).join('') + '<a class="chip" href="about.html">关于我 →</a>';
      if (chipsEl.innerHTML !== chipsHtml) chipsEl.innerHTML = chipsHtml;
    }

    var about = site.about || {};
    setTextIfChanged($('#about-sub'), about.sub);
    var bodyEl = $('#about-body');
    if (bodyEl && about.body) {
      var nextHtml = aboutBodyHTML(about.body, about.now);
      if (bodyEl.innerHTML !== nextHtml) bodyEl.innerHTML = nextHtml;
      if (global.MD && typeof global.MD.renderMath === 'function') {
        try { global.MD.renderMath(bodyEl); } catch (e) { /* ignore */ }
      }
    }

    var noteEl = $('#footer-note');
    if (noteEl && site.footer && site.footer.note) {
      var footerText = '© ' + new Date().getFullYear() +
                       ' Ever Eternity · ' + site.footer.note;
      setTextIfChanged(noteEl, footerText);
    }

    try {
      global.dispatchEvent(new CustomEvent('ee:site-ready', { detail: site }));
    } catch (e) { /* ignore */ }
  }

  /* 摘掉 <head> 里内联脚本打上的遮罩（.ee-site-pending），成功失败都要摘。 */
  function reveal() {
    try {
      document.documentElement.classList.remove('ee-site-pending');
    } catch (e) { /* ignore */ }
  }

  global.SITE = {
    load: load,
    apply: apply,
    reveal: reveal,
    aboutBodyHTML: aboutBodyHTML,
    data: null
  };
})(window);
