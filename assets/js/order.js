/* ==========================================================================
   order.js — 文章顺序 + 标签顺序（前台和写作台共用这一份）
   --------------------------------------------------------------------------
   数据在 data/order.json，形如：
       { "ids": ["p-mu1abc", "p-mu2def", ...], "tags": ["随笔", "读书"] }

   两个字段互不相干，都可以缺：
     · ids  —— 文章的显示顺序
     · tags —— 标签的显示顺序（首页标签栏、归档标签云、写作台筛选栏）

   【文章】排序规则（两段拼起来）：
     1. 在 ids 里的文章按 ids 的顺序排 —— 这就是自定义顺序。
     2. 不在 ids 里的文章（＝新发的）按日期插进上面那一串里对应的位置，
        而不是一律顶到最前面。
        找不到比它更老的就放到最后，所以「order.json 本身就是日期倒序」时，
        整表结果和直接按日期排完全一致。

   【标签】排序规则同理：
     1. 在 tags 里的标签按 tags 的顺序排在前面
     2. 不在 tags 里的标签按调用方给的顺序排在后面
   ========================================================================== */
(function (global) {
  'use strict';

  function byDateDesc(a, b) {
    var da = String((a && a.date) || '');
    var db = String((b && b.date) || '');
    return db.localeCompare(da);
  }

  /* 从 order.json 的内容里安全地取出 id 数组 */
  function idsOf(order) {
    if (!order) return [];
    var raw = Array.isArray(order) ? order : order.ids;
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (x) { return typeof x === 'string' && x; });
  }

  /* 从 order.json 的内容里安全地取出标签顺序 */
  function tagsOf(order) {
    if (!order || Array.isArray(order)) return [];
    var raw = order.tags;
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (x) { return typeof x === 'string' && x; });
  }

  /* posts：原始数组；ids：order.json 里的 id 顺序。返回排好序的新数组（不改原数组） */
  function apply(posts, ids) {
    var list = Array.isArray(posts) ? posts.filter(Boolean) : [];
    var pos = Object.create(null);
    (ids || []).forEach(function (id, i) {
      if (typeof id === 'string' && id && pos[id] === undefined) {
        pos[id] = i;   // 重复 id 以第一次出现的为准
      }
    });

    var ranked = [];
    var fresh = [];
    list.forEach(function (p) {
      if (p.id != null && pos[p.id] !== undefined) ranked.push(p);
      else fresh.push(p);
    });

    ranked.sort(function (a, b) { return pos[a.id] - pos[b.id]; });
    fresh.sort(byDateDesc);

    // 没排过的按日期插进排过的那一串里：
    // 跳过所有「不比它老」的（含同一天，必须 >= 0，避免同一天新旧颠倒）
    var out = ranked;
    fresh.forEach(function (p) {
      var i = 0;
      while (i < out.length && byDateDesc(p, out[i]) >= 0) i++;
      out.splice(i, 0, p);
    });
    return out;
  }

  /* 按当前显示顺序生成要写进 order.json 的 id 列表 */
  function idsFrom(posts) {
    return (posts || [])
      .map(function (p) { return p && p.id; })
      .filter(function (x) { return typeof x === 'string' && x; });
  }

  /* list：按调用方口径排好的标签数组；orderTags：order.json 里的 tags。
     返回新数组（不改原数组）：排过的按 tags 的顺序在前，没排过的保持原相对先后在后。 */
  function sortTags(list, orderTags) {
    var pos = Object.create(null);
    (orderTags || []).forEach(function (t, i) {
      if (typeof t === 'string' && t && pos[t] === undefined) {
        pos[t] = i;
      }
    });

    var ranked = [];
    var fresh = [];
    (list || []).forEach(function (t) {
      if (typeof t !== 'string' || !t) return;
      if (pos[t] !== undefined) ranked.push(t);
      else fresh.push(t);
    });

    ranked.sort(function (a, b) { return pos[a] - pos[b]; });
    return ranked.concat(fresh);
  }

  global.EE_ORDER = {
    apply: apply,
    idsOf: idsOf,
    tagsOf: tagsOf,
    sortTags: sortTags,
    idsFrom: idsFrom,
    byDateDesc: byDateDesc
  };
})(window);
