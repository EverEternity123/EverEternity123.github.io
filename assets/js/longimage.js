/* Ever Eternity · 保存长图
   ---------------------------------------------------------------------------
   2026-11-30 主人要求：文章末尾「分享本文」旁边加「保存长图」。
   纯前端、零依赖 —— 不引 html2canvas，保持站点「双击 write.html 也能用」。

   ⚠️ 为什么不用 SVG foreignObject 截图：iOS Safari / 微信内置浏览器会把
      foreignObject 画出来的 canvas 判成 tainted，toBlob 直接抛 SecurityError。
      主人主要就是在手机上看，所以老老实实用 Canvas 自己排版。

   做法：读 #post-body 已经渲染好的 DOM，按块（标题 / 段落 / 列表 /
   表格 / 引用 / 代码 / 图片 / 分隔线）画进 canvas，再导出 PNG。
   文章很长时自动分成几张（每张 MAX_H 高），免得手机上 canvas 超限白屏。

   全局只暴露 window.LongImage.make(opts)，其它一律关在闭包里。 */
(function () {
  'use strict';

  var W = 750;              // 输出宽度，2x 手机屏
  var PAD = 56;             // 左右留白
  var CW = W - PAD * 2;     // 正文可用宽
  var MAX_H = 7200;         // 单张上限（750×7200 ≈ 5.4M 像素，iOS 安全）
  var FS = 25;              // 正文字号
  var LH = 50;              // 正文行高

  var SERIF = '"Iowan Old Style","Palatino Linotype",Palatino,Georgia,' +
              '"Songti SC","Noto Serif SC","SimSun",serif';
  var SANS  = '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",' +
              '"Microsoft YaHei",sans-serif';
  var MONO  = '"SF Mono",Consolas,"Cascadia Code",Menlo,monospace';

  var C = {};               // 配色，make() 时从 CSS 变量读
  var pages = [], pageH = [], cv = null, ctx = null, y = 0;
  var imgMap = {};
  var opt = null;

  function font(weight, size, family) {
    return weight + ' ' + size + 'px ' + (family || SERIF);
  }

  /* ---------- 翻页 ---------- */
  function newPage() {
    if (cv) pageH.push(Math.min(y, MAX_H));
    cv = document.createElement('canvas');
    cv.width = W;
    cv.height = MAX_H;
    ctx = cv.getContext('2d');
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, MAX_H);
    ctx.textBaseline = 'top';
    y = PAD;
    pages.push(cv);
  }

  function need(h) {
    if (y + h > MAX_H - PAD) newPage();
  }

  function space(h) { need(h); y += h; }

  /* ---------- 画一行纯文字 ---------- */
  function plain(text, o) {
    o = o || {};
    var size = o.size || FS;
    var lh = o.lh || LH;
    need(lh);
    ctx.font = o.font || font(o.weight || 500, size, o.family);
    ctx.fillStyle = o.color || C.text;
    ctx.fillText(String(text), o.x || PAD, y + Math.max(0, (lh - size) / 2));
    y += lh;
  }

  /* ---------- 富文本：把 DOM 子节点拆成带样式的片段 ---------- */
  function runsOf(node, style, out) {
    if (!node) return;
    if (node.nodeType === 3) {
      var t = node.nodeValue;
      if (t) out.push({ text: t, s: style });
      return;
    }
    if (node.nodeType !== 1) return;
    var s = style;
    var tag = node.tagName;
    if (tag === 'STRONG' || tag === 'B') s = Object.assign({}, style, { weight: 700 });
    else if (tag === 'EM' || tag === 'I') s = Object.assign({}, style, { italic: true });
    else if (tag === 'CODE') s = Object.assign({}, style, { code: true });
    else if (tag === 'A') s = Object.assign({}, style, { link: true });
    else if (tag === 'BR') { out.push({ text: '\n', s: style }); return; }

    for (var i = 0; i < node.childNodes.length; i++) runsOf(node.childNodes[i], s, out);
  }

  function runFont(r) {
    var weight = r.s.weight || 500;
    var size = r.s.size || FS;
    var family = r.s.code ? MONO : (r.s.family || SERIF);
    return (r.s.italic ? 'italic ' : '') + font(weight, size, family);
  }

  /* 按可用宽度折行。逐字符量宽（中文按字、英文也逐字，长英文单词可能被拆，
     但本站正文以中文为主，这样最稳，不会出现整行溢出）。连续同一样式合并
     成一段，避免每个字都发一次 fillText。 */
  function layout(runs, maxW) {
    var lines = [[]];
    var width = 0;
    runs.forEach(function (r) {
      ctx.font = runFont(r);
      var text = String(r.text);
      for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (ch === '\n') { lines.push([]); width = 0; continue; }
        var cw = ctx.measureText(ch).width;
        if (width + cw > maxW && width > 0 && lines[lines.length - 1].length) {
          lines.push([]);
          width = 0;
        }
        var line = lines[lines.length - 1];
        var last = line[line.length - 1];
        if (last && last.r === r) last.text += ch;
        else line.push({ text: ch, r: r });
        width += cw;
      }
    });

    /* 中文标点避头：问号/句号/逗号之类落到行首会孤零零挂一行（比如标题
       「…是什么意思？」只剩一个「？」在第二行）。把上一行最后一个字一起
       挪下来，让「思？」作伴。上一行只剩一个字时不挪，免得反而空出一行。 */
    var NO_START = '，。？！；：、）》」』】〉·…%,.!?:;)';
    for (var li = 1; li < lines.length; li++) {
      var firstSeg = lines[li][0];
      if (!firstSeg) continue;
      /* ⚠️ 连续同样式文字会被上面合并成一整个 segment，所以要看首字符，
         不能直接判断 segment 长度是不是 1。 */
      if (NO_START.indexOf(firstSeg.text.charAt(0)) < 0) continue;
      var prev = lines[li - 1];
      var prevLen = 0;
      for (var pi = 0; pi < prev.length; pi++) prevLen += prev[pi].text.length;
      if (prevLen < 2) continue;
      var lastSeg = prev[prev.length - 1];
      var lastCh = lastSeg.text.slice(-1);
      if (lastSeg.text.length === 1) prev.pop();
      else lastSeg.text = lastSeg.text.slice(0, -1);
      lines[li].unshift({ text: lastCh, r: lastSeg.r });
    }
    return lines;
  }

  function drawRich(node, o) {
    o = o || {};
    var runs = [];
    runsOf(node, {
      size: o.size || FS,
      lh: o.lh || LH,
      weight: o.weight || 500,
      color: o.color,
      x: o.x,
      family: o.family
    }, runs);
    if (!runs.length) return;

    ctx.font = font(o.weight || 500, o.size || FS, o.family);
    var lines = layout(runs, o.maxW || CW);
    var size = o.size || FS;
    var lh = o.lh || LH;
    var baseX = o.x || PAD;

    lines.forEach(function (line) {
      need(lh);
      var cx = baseX;
      var top = y + Math.max(0, (lh - size) / 2);
      line.forEach(function (seg) {
        ctx.font = runFont(seg.r);
        var text = seg.text;
        if (seg.r.s.code) {
          var cw = ctx.measureText(text).width;
          ctx.fillStyle = C.codeBg;
          ctx.fillRect(cx - 2, top - 2, cw + 4, size + 6);
          ctx.fillStyle = C.accent;
        } else if (seg.r.s.link) {
          ctx.fillStyle = C.accent;
        } else {
          ctx.fillStyle = seg.r.s.color || C.text;
        }
        ctx.fillText(text, cx, top);
        cx += ctx.measureText(text).width;
      });
      y += lh;
    });
  }

  /* ---------- 各种块 ---------- */
  function drawList(el, ordered) {
    var items = el.children;
    var n = 1;
    for (var i = 0; i < items.length; i++) {
      if (items[i].tagName !== 'LI') continue;
      var marker = ordered ? (n++) + '.' : '•';
      var before = y;
      drawRich(items[i], { x: PAD + 34, maxW: CW - 34, size: FS, lh: LH });
      /* 列表符号画在这一项第一行的位置；中途翻页就画在上一页，没关系 */
      ctx.font = font(500, FS, SANS);
      ctx.fillStyle = C.accent;
      ctx.fillText(marker, PAD, before + Math.max(0, (LH - FS) / 2));
      space(6);
    }
  }

  function drawTable(el) {
    var rows = [];
    var trs = el.querySelectorAll('tr');
    for (var i = 0; i < trs.length; i++) {
      var cells = trs[i].children;
      var row = [];
      for (var j = 0; j < cells.length; j++) {
        row.push({ text: cells[j].textContent.trim(), head: cells[j].tagName === 'TH' });
      }
      rows.push(row);
    }
    if (!rows.length) return;
    var cols = Math.max.apply(null, rows.map(function (r) { return r.length; }));
    var colW = CW / cols;
    var rowH = 52;
    var top = y;

    need(rows.length * rowH + 10);
    ctx.fillStyle = C.elev;
    ctx.fillRect(PAD, y, CW, rows.length * rowH);
    ctx.strokeStyle = C.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD, y, CW, rows.length * rowH);

    rows.forEach(function (row, ri) {
      var ry = y;
      if (ri === 0) {
        ctx.fillStyle = C.soft;
        ctx.fillRect(PAD, ry, CW, rowH);
      }
      row.forEach(function (cell, ci) {
        ctx.font = font(cell.head ? 700 : 500, 19, SERIF);
        ctx.fillStyle = cell.head ? C.text : C.text2;
        var txt = cell.text;
        while (ctx.measureText(txt).width > colW - 16 && txt.length > 1) {
          txt = txt.slice(0, -1);
        }
        if (txt !== cell.text) txt = txt.slice(0, -1) + '…';
        ctx.fillText(txt, PAD + ci * colW + 10, ry + (rowH - 19) / 2);
      });
      y += rowH;
      if (ri > 0) {
        ctx.strokeStyle = C.border;
        ctx.beginPath();
        ctx.moveTo(PAD, y); ctx.lineTo(PAD + CW, y); ctx.stroke();
      }
    });
    space(14);
  }

  function drawCode(el) {
    var text = el.textContent.replace(/\n$/, '');
    var lines = text.split('\n');
    var size = 18, lh = 30, pad = 16;
    var h = lines.length * lh + pad * 2;
    need(h);
    var top = y;
    ctx.fillStyle = C.codeBg;
    ctx.fillRect(PAD, top, CW, h);
    ctx.strokeStyle = C.border;
    ctx.strokeRect(PAD, top, CW, h);
    lines.forEach(function (ln, i) {
      ctx.font = font(500, size, MONO);
      ctx.fillStyle = C.text;
      ctx.fillText(ln, PAD + pad, top + pad + i * lh);
    });
    y += h;
    space(18);
  }

  function drawImage(el) {
    var src = el.getAttribute('src') || '';
    var im = imgMap[src];
    var maxW = CW;
    var h = 200;
    if (im && im.complete && im.naturalWidth) {
      h = Math.min(620, Math.round(im.naturalHeight * maxW / im.naturalWidth));
    }
    need(h + 28);
    ctx.fillStyle = C.soft;
    ctx.fillRect(PAD, y, maxW, h);
    if (im && im.complete && im.naturalWidth) {
      try {
        ctx.drawImage(im, PAD, y, maxW, h);
      } catch (e) {
        /* 图片跨域把 canvas 弄脏也别让整张图失败，留个占位就行 */
      }
    } else {
      ctx.font = font(500, 18, SANS);
      ctx.fillStyle = C.text3;
      ctx.textAlign = 'center';
      ctx.fillText('（图片见原文）', PAD + maxW / 2, y + h / 2 - 9);
      ctx.textAlign = 'left';
    }
    y += h + 28;
  }

  function drawBlocks(node) {
    var kids = node.childNodes;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (n.nodeType === 3) {
        var t = n.nodeValue.trim();
        if (t) { drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: t }] }); }
        continue;
      }
      if (n.nodeType !== 1) continue;
      var tag = n.tagName;
      if (tag === 'P') {
        drawRich(n);
        space(16);
      } else if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4') {
        var sizes = { H1: 38, H2: 32, H3: 28, H4: 25 };
        var s = sizes[tag];
        drawRich(n, { size: s, lh: Math.round(s * 1.6), weight: 600 });
        space(12);
      } else if (tag === 'BLOCKQUOTE') {
        ctx.fillStyle = C.soft;
        var qh = 0;
        /* 先量高度：借一个离屏 canvas 太麻烦，直接缩进画，背景后置填充 */
        var qStart = y;
        ctx.font = font(500, FS, SERIF);
        drawRich(n, { x: PAD + 22, maxW: CW - 30, color: C.text2 });
        qh = y - qStart;
        if (qh > 0) {
          ctx.fillStyle = C.accent;
          ctx.fillRect(PAD, qStart, 3, Math.min(qh, MAX_H - qStart));
        }
        space(18);
      } else if (tag === 'UL' || tag === 'OL') {
        drawList(n, tag === 'OL');
        space(14);
      } else if (tag === 'TABLE') {
        drawTable(n);
      } else if (tag === 'PRE') {
        drawCode(n);
      } else if (tag === 'IMG') {
        drawImage(n);
      } else if (tag === 'HR') {
        need(34);
        ctx.fillStyle = C.border;
        ctx.fillRect(PAD, y + 16, CW, 2);
        y += 34;
      } else if (tag === 'DIV' || tag === 'SECTION' || tag === 'SPAN') {
        drawBlocks(n);
      }
    }
  }

  /* ---------- 入口 ---------- */
  function make(o) {
    opt = o || {};
    var root = opt.body;
    if (!root) return Promise.reject(new Error('没有正文'));

    /* ⚠️ 配色写死，不读 CSS 变量：主人 2026-11-30 要求 PC / 手机导出的长图
       格式统一。主题是浏览偏好，不该影响分享出去的图 —— 电脑上是暗色、
       手机上是亮色就出两张不一样的长图，这不行。统一用纸质亮色，手机上看
       最清楚。宽高 / 字号 / 行距本来就写死，这里把最后一块变量也钉住。 */
    C = {
      bg:     '#faf7f2',
      elev:   '#ffffff',
      soft:   '#f3ede3',
      codeBg: '#f6f2ea',
      text:   '#2b2723',
      text2:  '#5f574e',
      text3:  '#8f8579',
      border: '#e9e1d5',
      accent: '#b45309'
    };

    var imgs = root.querySelectorAll('img');
    imgMap = {};
    var loads = [];
    for (var i = 0; i < imgs.length; i++) {
      (function (el) {
        var src = el.getAttribute('src') || '';
        if (!src || imgMap[src]) return;
        var im = new Image();
        /* 跨域图不拿：一旦画进去 canvas 就 tainted，最后 toBlob 会整批失败。
           加载失败就走「（图片见原文）」占位，宁可少一张图也别全军覆没。 */
        im.crossOrigin = 'anonymous';
        imgMap[src] = im;
        loads.push(new Promise(function (res) {
          im.onload = res;
          im.onerror = res;
          im.src = src;
        }));
      })(imgs[i]);
    }

    return Promise.all(loads).then(function () {
      /* ⚠️ 三个都要重置：newPage() 靠 cv 判断「上一页要不要记高度」。
         只清 pages/pageH/y 而留着上次的 cv，第二次生成时就会把 0 记成
         上一页高度，导出来的图 height=0（按钮第二次点会拿到空图）。 */
      pages = [];
      pageH = [];
      cv = null;
      ctx = null;
      y = 0;
      newPage();

      var title = String(opt.title || '');
      drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: title }] },
               { size: 40, lh: 58, weight: 600 });
      var sub = String(opt.subtitle || '');
      if (sub) {
        drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: sub }] },
                 { size: 19, lh: 32, weight: 400, color: C.text2, family: SANS });
      }
      need(28);
      ctx.fillStyle = C.accent;
      ctx.fillRect(PAD, y, 64, 3);
      y += 28;

      drawBlocks(root);

      var footer = String(opt.footer || 'Ever Eternity · 慢慢写，慢慢活');
      space(26);
      drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: footer }] },
               { size: 17, lh: 28, weight: 400, color: C.text3, family: SANS });
      pageH.push(Math.min(y + PAD, MAX_H));

      /* 裁掉每张末尾的空白 */
      return pages.map(function (src, i) {
        var out = document.createElement('canvas');
        out.width = W;
        out.height = pageH[i];
        out.getContext('2d').drawImage(src, 0, 0, W, pageH[i], 0, 0, W, pageH[i]);
        return out;
      });
    });
  }

  /* ---------- 结果浮层：手机上长按保存，电脑上右键 / 点下载 ---------- */
  function safeName(s) {
    return String(s || '文章').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60);
  }

  function show(canvases, title, onClose) {
    var old = document.getElementById('li-overlay');
    if (old && old.parentNode) old.parentNode.removeChild(old);

    var overlay = document.createElement('div');
    overlay.className = 'li-overlay';
    overlay.id = 'li-overlay';
    overlay.innerHTML =
      '<div class="li-panel" role="dialog" aria-modal="true" aria-label="保存长图">' +
      '  <div class="li-head">' +
      '    <strong>长图已生成 · <span class="li-count"></span></strong>' +
      '    <div class="li-acts">' +
      '      <button class="li-btn" type="button" data-act="share" hidden>系统分享</button>' +
      '      <button class="li-btn" type="button" data-act="close">关闭</button>' +
      '    </div>' +
      '  </div>' +
      '  <p class="li-hint">手机上长按图片存相册；长按没反应的话，用下面的' +
      '     「新窗口打开」再长按。电脑上右键另存为。文章太长会分成几张，请逐张保存。</p>' +
      '  <div class="li-msg" hidden></div>' +
      '  <div class="li-imgs"></div>' +
      '</div>';
    document.body.appendChild(overlay);

    var urls = [], blobs = [];
    var box = overlay.querySelector('.li-imgs');
    overlay.querySelector('.li-count').textContent = '共 ' + canvases.length + ' 张';

    function close() {
      urls.forEach(function (u) { URL.revokeObjectURL(u); });
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      document.removeEventListener('keydown', onKey);
      if (onClose) onClose();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }

    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    overlay.querySelector('[data-act="close"]').addEventListener('click', close);
    document.addEventListener('keydown', onKey);

    var jobs = canvases.map(function (cv, i) {
      return new Promise(function (resolve) {
        cv.toBlob(function (blob) {
          if (!blob) return resolve();
          blobs.push(blob);
          var url = URL.createObjectURL(blob);
          urls.push(url);
          var item = document.createElement('div');
          item.className = 'li-item';
          var img = document.createElement('img');
          /* ⚠️ 2026-11-30 主人实测：手机长按 blob: 图片只弹「开始保存」然后
             没下文；系统分享也没反应。改成 data: URL —— 它在手机浏览器眼里
             就是一张普通图片，长按菜单正常。下载链接仍用 blob:（省内存）。 */
          img.src = cv.toDataURL('image/png');
          img.alt = '长图第 ' + (i + 1) + ' 张';
          var a = document.createElement('a');
          a.className = 'li-dl';
          a.href = url;
          a.download = safeName(title) + '-长图-' + (i + 1) + '.png';
          a.textContent = '下载第 ' + (i + 1) + ' 张';
          var open = document.createElement('a');
          open.className = 'li-dl li-open';
          open.href = img.src;
          open.target = '_blank';
          open.rel = 'noopener';
          open.textContent = '新窗口打开第 ' + (i + 1) + ' 张';
          item.appendChild(img);
          item.appendChild(a);
          item.appendChild(open);
          box.appendChild(item);
          resolve();
        }, 'image/png');
      });
    });

    Promise.all(jobs).then(function () {
      var shareBtn = overlay.querySelector('[data-act="share"]');
      if (!navigator.share || !navigator.canShare || !blobs.length) return;
      var files = blobs.map(function (b, i) {
        return new File([b], safeName(title) + '-长图-' + (i + 1) + '.png',
                        { type: 'image/png' });
      });
      if (!navigator.canShare({ files: files })) return;
      shareBtn.hidden = false;
      shareBtn.addEventListener('click', function () {
        navigator.share({ files: files, title: title }).catch(function (e) {
          /* 别静默吞 —— 点了没反应比报错更让人以为功能坏了。给一句人话，
             并把「新窗口打开」这条兜底路指出来。 */
          var msg = overlay.querySelector('.li-msg');
          if (!msg) return;
          msg.textContent = '系统分享没成功（' +
            (e && e.name ? e.name : '浏览器不支持') + '），请长按图片，' +
            '或点「新窗口打开」后再存。';
          msg.hidden = false;
        });
      });
    });
  }

  window.LongImage = { make: make, show: show, MAX_H: MAX_H };
})();
