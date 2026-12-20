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

  /* 2026-11-30 主人反馈：手机上看长图，一行 25 字太密、看着费劲，改成约 20 字。
     ⚠️ 只动字号/行距/间距，W、PAD、配色一律不动 —— PC / 手机导出的格式仍统一。
     CW = 750 - 56*2 = 638；638 / 31 ≈ 20.6，中文正文约 20 字一行。
     下面所有块级元素（标题/表格/代码/页脚）字号和留白同步放大约 1.24 倍，
     免得正文变大、其它部分还停在原来的小号。 */
  var FS = 31;              // 正文字号（约 20 字/行）
  var LH = 62;              // 正文行高（约 2 倍字号）

  var SERIF = '"Iowan Old Style","Palatino Linotype",Palatino,Georgia,' +
              '"Songti SC","Noto Serif SC","SimSun",serif';
  var SANS  = '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",' +
              '"Microsoft YaHei",sans-serif';
  var MONO  = '"SF Mono",Consolas,"Cascadia Code",Menlo,monospace';

  /* 两套色板都写死在代码里 —— 2026-12-02 主人要在浮层里切白天/黑夜。
     ⚠️ 仍然不读 CSS 变量、不看页面主题：主题只由浮层按钮决定，
     同一模式下 PC 和手机导出的图必须一模一样（老约束不变）。 */
  var THEMES = {
    light: {
      bg:     '#faf7f2',
      elev:   '#ffffff',
      soft:   '#f3ede3',
      codeBg: '#f6f2ea',
      text:   '#2b2723',
      text2:  '#5f574e',
      text3:  '#8f8579',
      border: '#e9e1d5',
      accent: '#b45309'
    },
    dark: {
      bg:     '#1d1b19',
      elev:   '#26231f',
      soft:   '#2e2a25',
      codeBg: '#292622',
      text:   '#f2ede4',
      text2:  '#ccc3b6',
      text3:  '#9a9083',
      border: '#4a443c',
      accent: '#e8a75c'
    }
  };

  /* 4 套主题色板（暖纸 / 极光 / 青岚 / 暮霞）× 白天/黑夜 */
  var PALETTES = {
    warm: {
      label: '暖纸',
      light: Object.assign({}, THEMES.light, { glow1: 'rgba(245,190,128,0.28)', glow2: 'rgba(176,218,188,0.22)' }),
      dark:  Object.assign({}, THEMES.dark,  { glow1: 'rgba(217,136,62,0.16)',  glow2: 'rgba(72,132,118,0.12)' })
    },
    aurora: {
      label: '极光',
      light: { bg:'#f2f5ff', elev:'#ffffff', soft:'#e6ecfc', codeBg:'#ebf0fd', text:'#1d2438', text2:'#515d7a', text3:'#808dab', border:'#d4ddf5', accent:'#4f46e5', glow1:'rgba(99,102,241,0.22)', glow2:'rgba(56,189,248,0.20)' },
      dark:  { bg:'#0e1322', elev:'#151c30', soft:'#1b243d', codeBg:'#161f36', text:'#e8eefb', text2:'#a3b2cc', text3:'#7182a1', border:'#273556', accent:'#818cf8', glow1:'rgba(99,102,241,0.22)', glow2:'rgba(56,189,248,0.16)' }
    },
    mist: {
      label: '青岚',
      light: { bg:'#f2f7f7', elev:'#ffffff', soft:'#e5efef', codeBg:'#eaf2f2', text:'#1c2b2d', text2:'#4b6164', text3:'#7b9396', border:'#d4e3e3', accent:'#1d6f7a', glow1:'rgba(130,200,210,0.26)', glow2:'rgba(170,215,198,0.22)' },
      dark:  { bg:'#11181a', elev:'#182225', soft:'#1e2a2e', codeBg:'#1a2529', text:'#e2ebec', text2:'#a3b5b8', text3:'#758a8e', border:'#28373d', accent:'#67c2cd', glow1:'rgba(62,162,178,0.18)', glow2:'rgba(72,150,128,0.14)' }
    },
    dusk: {
      label: '暮霞',
      light: { bg:'#faf4f5', elev:'#fffdfd', soft:'#f2e6e8', codeBg:'#f5ecee', text:'#2d2225', text2:'#665459', text3:'#968288', border:'#e7d6d9', accent:'#a84b5c', glow1:'rgba(242,182,194,0.28)', glow2:'rgba(246,212,176,0.22)' },
      dark:  { bg:'#171215', elev:'#211a1e', soft:'#292025', codeBg:'#241b20', text:'#efe4e7', text2:'#bda9b0', text3:'#917c83', border:'#3a2b32', accent:'#ea8ea0', glow1:'rgba(218,108,132,0.18)', glow2:'rgba(216,152,92,0.14)' }
    }
  };
  var PAL_KEYS = ['warm', 'aurora', 'mist', 'dusk'];

  /* ---------- 零依赖迷你 QR 码编码器（Byte 模式，EC Level L，支持任意文章短链） ---------- */
  var QR = (function () {
    var EXP = new Uint8Array(512), LOG = new Uint8Array(256);
    for (var i = 0, v = 1; i < 255; i++) {
      EXP[i] = EXP[i + 255] = v;
      LOG[v] = i;
      v = (v << 1) ^ (v & 128 ? 0x11d : 0);
    }
    function gfMul(a, b) { return (a && b) ? EXP[LOG[a] + LOG[b]] : 0; }
    function rsGen(deg) {
      var poly = [1];
      for (var i = 0; i < deg; i++) {
        var next = new Array(poly.length + 1).fill(0);
        for (var j = 0; j < poly.length; j++) {
          next[j] ^= poly[j];
          next[j + 1] ^= gfMul(poly[j], EXP[i]);
        }
        poly = next;
      }
      return poly;
    }
    function rsEncode(data, ecLen) {
      var gen = rsGen(ecLen);
      var res = new Uint8Array(ecLen);
      for (var i = 0; i < data.length; i++) {
        var factor = data[i] ^ res[0];
        for (var j = 0; j < ecLen - 1; j++) res[j] = res[j + 1];
        res[ecLen - 1] = 0;
        if (factor) {
          for (var k = 0; k < ecLen; k++) res[k] ^= gfMul(gen[k + 1], factor);
        }
      }
      return res;
    }
    // Version 2..7 EC-L 单块/双块参数：[ver, size, dataCodewords, ecPerBlock, blocks, alignPos]
    var VERS = [
      [2, 25, 34, 10, 1, [6, 18]],
      [3, 29, 55, 15, 1, [6, 22]],
      [4, 33, 80, 20, 1, [6, 26]],
      [5, 37, 108, 26, 1, [6, 30]],
      [6, 41, 136, 18, 2, [6, 34]],
      [7, 45, 156, 20, 2, [6, 22, 38]]
    ];
    function encode(text) {
      var bytes = [];
      var s = unescape(encodeURIComponent(String(text || '')));
      for (var i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
      var cfg = null;
      for (var vi = 0; vi < VERS.length; vi++) {
        if (bytes.length + 2 <= VERS[vi][2]) { cfg = VERS[vi]; break; }
      }
      if (!cfg) return null;
      var ver = cfg[0], N = cfg[1], dcw = cfg[2], ecpb = cfg[3], nb = cfg[4], aligns = cfg[5];

      var bits = [];
      function pushBits(val, len) {
        for (var b = len - 1; b >= 0; b--) bits.push((val >> b) & 1);
      }
      pushBits(4, 4);               // Byte mode
      pushBits(bytes.length, 8);    // Length (v1-9 = 8 bits)
      for (var bi = 0; bi < bytes.length; bi++) pushBits(bytes[bi], 8);
      pushBits(0, Math.min(4, dcw * 8 - bits.length));
      while (bits.length % 8) bits.push(0);
      var pad = [0xec, 0x11], pi = 0;
      while (bits.length < dcw * 8) { pushBits(pad[pi++ & 1], 8); }

      var cw = new Uint8Array(dcw);
      for (var c = 0; c < dcw; c++) {
        var val = 0;
        for (var b = 0; b < 8; b++) val = (val << 1) | bits[c * 8 + b];
        cw[c] = val;
      }

      var bSize = Math.floor(dcw / nb);
      var dBlocks = [], eBlocks = [];
      for (var bk = 0; bk < nb; bk++) {
        var slice = cw.slice(bk * bSize, (bk + 1) * bSize);
        dBlocks.push(slice);
        eBlocks.push(rsEncode(slice, ecpb));
      }
      var finalBits = [];
      for (var x = 0; x < bSize; x++) {
        for (var bk2 = 0; bk2 < nb; bk2++) {
          var v2 = dBlocks[bk2][x];
          for (var b2 = 7; b2 >= 0; b2--) finalBits.push((v2 >> b2) & 1);
        }
      }
      for (var x2 = 0; x2 < ecpb; x2++) {
        for (var bk3 = 0; bk3 < nb; bk3++) {
          var v3 = eBlocks[bk3][x2];
          for (var b3 = 7; b3 >= 0; b3--) finalBits.push((v3 >> b3) & 1);
        }
      }

      var grid = Array.from({ length: N }, function () { return new Int8Array(N).fill(-1); });
      var func = Array.from({ length: N }, function () { return new Uint8Array(N); });
      function setF(r, c2, v4) {
        if (r >= 0 && r < N && c2 >= 0 && c2 < N) { grid[r][c2] = v4 ? 1 : 0; func[r][c2] = 1; }
      }
      function finder(r0, c0) {
        for (var dr = -1; dr <= 7; dr++) {
          for (var dc = -1; dc <= 7; dc++) {
            var inB = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            var on = inB && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
            setF(r0 + dr, c0 + dc, on ? 1 : 0);
          }
        }
      }
      finder(0, 0); finder(0, N - 7); finder(N - 7, 0);
      for (var t = 8; t < N - 8; t++) { setF(6, t, t % 2 === 0); setF(t, 6, t % 2 === 0); }
      for (var ai = 0; ai < aligns.length; ai++) {
        for (var aj = 0; aj < aligns.length; aj++) {
          var ar = aligns[ai], ac = aligns[aj];
          if (func[ar][ac]) continue;
          for (var dr2 = -2; dr2 <= 2; dr2++) {
            for (var dc2 = -2; dc2 <= 2; dc2++) {
              setF(ar + dr2, ac + dc2, Math.max(Math.abs(dr2), Math.abs(dc2)) !== 1);
            }
          }
        }
      }
      // Format info reserved (mask 0, EC L => 0x77c4)
      var FMT = 0x77c4;
      for (var fi = 0; fi < 6; fi++) { setF(8, fi, (FMT >> (14 - fi)) & 1); setF(N - 1 - fi, 8, (FMT >> (14 - fi)) & 1); }
      setF(8, 7, (FMT >> 8) & 1); setF(8, 8, (FMT >> 7) & 1); setF(7, 8, (FMT >> 6) & 1);
      for (var fi2 = 9; fi2 < 15; fi2++) setF(14 - fi2, 8, (FMT >> (14 - fi2)) & 1);
      setF(N - 7, 8, (FMT >> 8) & 1);
      for (var fi3 = 0; fi3 < 8; fi3++) setF(8, N - 8 + fi3, (FMT >> (7 - fi3)) & 1);
      setF(N - 8, 8, 1); // dark module
      // Version 7 version info
      if (ver === 7) {
        var VINF = 0x07c94;
        for (var vi2 = 0; vi2 < 18; vi2++) {
          var bit = (VINF >> vi2) & 1;
          setF(Math.floor(vi2 / 3), N - 11 + (vi2 % 3), bit);
          setF(N - 11 + (vi2 % 3), Math.floor(vi2 / 3), bit);
        }
      }

      // Place data with mask 0: (r + c) % 2 === 0
      var bitPos = 0, up = true;
      for (var col = N - 1; col >= 1; col -= 2) {
        if (col === 6) col--;
        for (var step = 0; step < N; step++) {
          var row = up ? (N - 1 - step) : step;
          for (var dx = 0; dx < 2; dx++) {
            var cc = col - dx;
            if (!func[row][cc]) {
              var bit2 = bitPos < finalBits.length ? finalBits[bitPos++] : 0;
              grid[row][cc] = ((row + cc) % 2 === 0) ? (bit2 ^ 1) : bit2;
            }
          }
        }
        up = !up;
      }
      return grid;
    }
    return { encode: encode };
  })();

  var C = THEMES.light;     // 当前色板，make() 时按 opts.theme 选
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
    // 顶部杂志感氛围柔光（仅铺在顶栏，不影响正文阅读对比度）
    if (C.glow1) {
      var g1 = ctx.createRadialGradient(W * 0.14, 0, 10, W * 0.14, 0, 380);
      g1.addColorStop(0, C.glow1);
      g1.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, W, 400);
    }
    if (C.glow2) {
      var g2 = ctx.createRadialGradient(W * 0.88, 30, 10, W * 0.88, 30, 340);
      g2.addColorStop(0, C.glow2);
      g2.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, W, 380);
    }
    ctx.textBaseline = 'top';
    y = PAD + 10;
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

  /* ---------- 专业中文/混排折行与禁则处理 ----------
     1. 英文单词、数字、小数、百分比、连字符词（如 2026、GPT-6.3、OpenAI、12.5%）
        整体作为一个不可拆分的排版单元（仅当单个超长词/URL 超过整行宽时才被迫折断）。
     2. 完整中英文行首禁则（NO_START）与行尾禁则（NO_END），标点绝不落在行首，
        左引号/左括号绝不孤零零挂在行尾。
     3. 按 Unicode 码点（Array.from）切分，Emoji 代理对绝不劈成乱码。
     4. 两端对齐按「排版单元」匀间距，绝不把 2026 拉成「2 0 2 6」或把 OpenAI 拉散。 */
  var NO_START = '，。？！；：、）》」』】〉〕〗”’—…～·%,.!?:;)]}°℃‰';
  var NO_END   = '（《「『【〈〔〖“‘([{￥$';
  var WORD_RE  = /[A-Za-z0-9]+(?:[._'’\/-][A-Za-z0-9]+)*%?/;

  function tokenizeText(str) {
    var out = [];
    var s = String(str || '');
    var i = 0;
    while (i < s.length) {
      var ch = s.charAt(i);
      if (ch === '\n') { out.push('\n'); i++; continue; }
      if (ch === ' ' || ch === '\t') { out.push(' '); i++; continue; }
      if (/[A-Za-z0-9]/.test(ch)) {
        var m = WORD_RE.exec(s.slice(i));
        if (m && m.index === 0) {
          out.push(m[0]);
          i += m[0].length;
          continue;
        }
      }
      // 完整读取一个 Unicode 码点（保护 Emoji 代理对）
      var cp = s.codePointAt(i);
      var unit = String.fromCodePoint(cp);
      out.push(unit);
      i += unit.length;
    }
    return out;
  }

  function layout(runs, maxW) {
    var lines = [[]];   // 每行是 [{ text, r, w }] 排版单元数组
    var width = 0;

    function measureUnit(txt, r) {
      ctx.font = runFont(r);
      return ctx.measureText(txt).width;
    }

    function pushUnit(txt, r, w) {
      lines[lines.length - 1].push({ text: txt, r: r, w: w });
      width += w;
    }

    function breakLine(carry) {
      // 若上一行结尾挂着行尾禁则字符（左引号/左括号），一并带到下一行
      var prev = lines[lines.length - 1];
      while (prev.length > 1) {
        var tail = prev[prev.length - 1];
        if (tail.text.length === 1 && NO_END.indexOf(tail.text) >= 0) {
          carry.unshift(prev.pop());
        } else {
          break;
        }
      }
      // 去掉行尾多余空格
      while (prev.length && prev[prev.length - 1].text === ' ') prev.pop();
      lines.push([]);
      width = 0;
      for (var k = 0; k < carry.length; k++) {
        pushUnit(carry[k].text, carry[k].r, carry[k].w);
      }
    }

    runs.forEach(function (r) {
      var tokens = tokenizeText(r.text);
      for (var ti = 0; ti < tokens.length; ti++) {
        var tok = tokens[ti];
        if (tok === '\n') {
          lines[lines.length - 1].hard = true;
          lines.push([]);
          width = 0;
          continue;
        }
        // 新行开头忽略孤立空格
        if (tok === ' ' && width === 0) continue;

        var tw = measureUnit(tok, r);

        // 超长英文词/URL 单个宽度超过整行时，才按字符安全折断
        if (tw > maxW && tok.length > 1) {
          var subChars = Array.from(tok);
          for (var si = 0; si < subChars.length; si++) {
            var sc = subChars[si];
            var sw = measureUnit(sc, r);
            if (width + sw > maxW && width > 0) breakLine([]);
            pushUnit(sc, r, sw);
          }
          continue;
        }

        if (width + tw > maxW && width > 0 && lines[lines.length - 1].length) {
          var prevLine = lines[lines.length - 1];
          var isNoStart = tok.length === 1 && NO_START.indexOf(tok) >= 0;
          if (isNoStart && prevLine.length > 1) {
            // 把上一行最后一个非禁则单元带到新行，让「字/词 + 标点」作伴
            var carry = [];
            while (prevLine.length > 1) {
              var popped = prevLine.pop();
              carry.unshift(popped);
              if (!(popped.text.length === 1 && NO_START.indexOf(popped.text) >= 0)) break;
            }
            breakLine(carry);
          } else {
            breakLine([]);
          }
          if (tok === ' ') continue;
        }

        pushUnit(tok, r, tw);
      }
    });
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

    var availW = o.maxW || CW;
    lines.forEach(function (line, li) {
      need(lh);
      var cx = baseX;
      var top = y + Math.max(0, (lh - size) / 2);

      var usedW = 0;
      for (var ui = 0; ui < line.length; ui++) usedW += line[ui].w;

      // 两端对齐按排版单元匀开（英文词/数字作为整体不拉散）
      var gap = 0;
      if (o.justify && li < lines.length - 1 && !line.hard &&
          line.length > 1 && usedW >= availW * 0.6 &&
          usedW < availW - 1) {
        gap = (availW - usedW) / (line.length - 1);
      }
      line.forEach(function (u) {
        ctx.font = runFont(u.r);
        if (u.r.s.code) {
          ctx.fillStyle = C.codeBg;
          ctx.fillRect(cx - 2, top - 2, u.w + 4, size + 6);
          ctx.fillStyle = C.accent;
        } else if (u.r.s.link) {
          ctx.fillStyle = C.accent;
        } else {
          ctx.fillStyle = u.r.s.color || C.text;
        }
        ctx.fillText(u.text, cx, top);
        cx += u.w + gap;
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
      need(LH);
      var before = y;
      ctx.font = font(500, FS, SANS);
      ctx.fillStyle = C.accent;
      ctx.fillText(marker, PAD, before + Math.max(0, (LH - FS) / 2));
      drawRich(items[i], { x: PAD + 42, maxW: CW - 42, size: FS, lh: LH,
                           justify: true });
      space(8);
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
    var rowH = 64;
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
        ctx.font = font(cell.head ? 700 : 500, 24, SERIF);
        ctx.fillStyle = cell.head ? C.text : C.text2;
        var txt = cell.text;
        while (ctx.measureText(txt).width > colW - 20 && txt.length > 1) {
          txt = txt.slice(0, -1);
        }
        if (txt !== cell.text) txt = txt.slice(0, -1) + '…';
        ctx.fillText(txt, PAD + ci * colW + 12, ry + (rowH - 24) / 2);
      });
      y += rowH;
      if (ri > 0) {
        ctx.strokeStyle = C.border;
        ctx.beginPath();
        ctx.moveTo(PAD, y); ctx.lineTo(PAD + CW, y); ctx.stroke();
      }
    });
    space(18);
  }

  function drawCode(el) {
    // ⚠️ 只读 <code> 内部文本，避免把右上角「复制」按钮的文字画进长图！
    var codeEl = el.querySelector && el.querySelector('code');
    var rawText = (codeEl ? codeEl.textContent : el.textContent).replace(/\n$/, '');
    var rawLines = rawText.split('\n');
    var size = 22, lh = 36, pad = 20;
    var maxW = CW - pad * 2;
    ctx.font = font(500, size, MONO);
    var lines = [];
    rawLines.forEach(function (ln) {
      if (!ln) { lines.push(''); return; }
      var cur = '', chars = Array.from(ln);
      for (var i = 0; i < chars.length; i++) {
        if (ctx.measureText(cur + chars[i]).width > maxW && cur) {
          lines.push(cur);
          cur = chars[i];
        } else {
          cur += chars[i];
        }
      }
      if (cur) lines.push(cur);
    });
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
    space(22);
  }

  function drawImage(el) {
    var src = el.getAttribute('src') || '';
    var im = imgMap[src];
    var maxW = CW;
    var drawW = maxW, h = 200;
    if (im && im.complete && im.naturalWidth && im.naturalHeight) {
      h = Math.round(im.naturalHeight * maxW / im.naturalWidth);
      if (h > 620) {
        h = 620;
        drawW = Math.max(120, Math.round(im.naturalWidth * h / im.naturalHeight));
      }
    }
    var drawX = PAD + Math.round((maxW - drawW) / 2);
    need(h + 28);
    ctx.fillStyle = C.soft;
    ctx.fillRect(drawX, y, drawW, h);
    if (im && im.complete && im.naturalWidth) {
      try {
        ctx.drawImage(im, drawX, y, drawW, h);
      } catch (e) {
        /* 图片跨域把 canvas 弄脏也别让整张图失败，留个占位就行 */
      }
    } else {
      ctx.font = font(500, 22, SANS);
      ctx.fillStyle = C.text3;
      ctx.textAlign = 'center';
      ctx.fillText('（图片见原文）', PAD + maxW / 2, y + h / 2 - 11);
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
        if (t) {
          drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: t }] },
                   { justify: true });
        }
        continue;
      }
      if (n.nodeType !== 1) continue;
      var tag = n.tagName;
      if (tag === 'P') {
        drawRich(n, { justify: true });
        space(20);
      } else if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4') {
        var sizes = { H1: 47, H2: 40, H3: 35, H4: 31 };
        var s = sizes[tag];
        drawRich(n, { size: s, lh: Math.round(s * 1.6), weight: 600 });
        space(15);
      } else if (tag === 'BLOCKQUOTE') {
        ctx.fillStyle = C.soft;
        var qh = 0;
        /* 先量高度：借一个离屏 canvas 太麻烦，直接缩进画，背景后置填充 */
        var qStart = y;
        ctx.font = font(500, FS, SERIF);
        drawRich(n, { x: PAD + 27, maxW: CW - 36, color: C.text2, justify: true });
        qh = y - qStart;
        if (qh > 0) {
          ctx.fillStyle = C.accent;
          ctx.fillRect(PAD, qStart, 4, Math.min(qh, MAX_H - qStart));
        }
        space(22);
      } else if (tag === 'UL' || tag === 'OL') {
        drawList(n, tag === 'OL');
        space(18);
      } else if (tag === 'TABLE') {
        drawTable(n);
      } else if (tag === 'PRE') {
        drawCode(n);
      } else if (tag === 'IMG') {
        drawImage(n);
      } else if (tag === 'HR') {
        need(42);
        ctx.fillStyle = C.border;
        ctx.fillRect(PAD, y + 20, CW, 2);
        y += 42;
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

    /* ⚠️ 配色只从上面两套**写死的色板**里选，不读 CSS 变量、不看页面主题：
       主人 2026-11-30 要 PC / 手机导出统一，2026-12-02 又要能切白天/黑夜。
       两条并存的办法是「主题由浮层按钮显式传进来」——同一主题下两台设备
       出来的图还是一模一样，页面本身是亮是暗都不影响。 */
    C = THEMES[String(opt.theme) === 'dark' ? 'dark' : 'light'];
    var palId = opt.palette || (document.documentElement.getAttribute('data-palette') || 'warm');
    if (PALETTES[palId]) {
      C = PALETTES[palId][String(opt.theme) === 'dark' ? 'dark' : 'light'];
    }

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

      // 杂志感顶部小抬头
      ctx.fillStyle = C.accent;
      ctx.font = font(600, 18, SANS);
      ctx.fillText('EVER ETERNITY', PAD, y - 14);
      y += 24;

      var title = String(opt.title || '');
      drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: title }] },
               { size: 50, lh: 72, weight: 600 });
      var sub = String(opt.subtitle || '');
      if (sub) {
        drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: sub }] },
                 { size: 24, lh: 40, weight: 400, color: C.text2, family: SANS });
      }
      need(34);
      ctx.fillStyle = C.accent;
      ctx.fillRect(PAD, y, 80, 4);
      y += 34;

      drawBlocks(root);

      /* 不写死落款：由 app.js longImageFooter() 按当前站点信息传进来。
         没传就不画这一行，也绝不在模块里塞旧文案（2026-12-02 主人要求）。 */
      var footer = String(opt.footer || '');
      var showQr = opt.qr !== false;
      var qrGrid = showQr ? QR.encode(opt.url || location.href) : null;
      space(36);
      if (qrGrid) {
        need(128);
        var qn = qrGrid.length;
        var cell = Math.floor(104 / qn);
        var qPx = cell * qn;
        var qBox = qPx + 14;
        var qx = W - PAD - qBox;
        var qy = y;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(qx, qy, qBox, qBox);
        ctx.strokeStyle = C.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(qx, qy, qBox, qBox);
        ctx.fillStyle = '#18181b';
        for (var qrR = 0; qrR < qn; qrR++) {
          for (var qrC = 0; qrC < qn; qrC++) {
            if (qrGrid[qrR][qrC]) ctx.fillRect(qx + 7 + qrC * cell, qy + 7 + qrR * cell, cell, cell);
          }
        }
        var oldY = y;
        if (footer) {
          ctx.fillStyle = C.text2;
          ctx.font = font(500, 22, SANS);
          ctx.fillText(footer, PAD, qy + 22);
        }
        ctx.fillStyle = C.text3;
        ctx.font = font(400, 19, SANS);
        ctx.fillText('长按或扫码阅读原文', PAD, qy + 58);
        y = Math.max(oldY + qBox + 12, y);
      } else if (footer) {
        drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: footer }] },
                 { size: 21, lh: 35, weight: 400, color: C.text3, family: SANS });
      }
      pageH.push(Math.min(y + PAD, MAX_H));

      /* 裁掉每张末尾的空白；加上精致杂志内框线 + 多张右下角页码（01 / 03） */
      var totalP = pages.length;
      return pages.map(function (src, i) {
        var hOut = pageH[i] + (totalP > 1 ? 34 : 10);
        var out = document.createElement('canvas');
        out.width = W;
        out.height = hOut;
        var octx = out.getContext('2d');
        octx.fillStyle = C.bg;
        octx.fillRect(0, 0, W, hOut);
        octx.drawImage(src, 0, 0, W, pageH[i], 0, 0, W, pageH[i]);
        // 极细圆角杂志画框
        octx.save();
        octx.strokeStyle = C.border;
        octx.lineWidth = 1.5;
        var r = 18, m = 20, rw = W - m * 2, rh = hOut - m * 2;
        octx.beginPath();
        octx.moveTo(m + r, m);
        octx.lineTo(m + rw - r, m);
        octx.quadraticCurveTo(m + rw, m, m + rw, m + r);
        octx.lineTo(m + rw, m + rh - r);
        octx.quadraticCurveTo(m + rw, m + rh, m + rw - r, m + rh);
        octx.lineTo(m + r, m + rh);
        octx.quadraticCurveTo(m, m + rh, m, m + rh - r);
        octx.lineTo(m, m + r);
        octx.quadraticCurveTo(m, m, m + r, m);
        octx.closePath();
        octx.stroke();
        octx.restore();
        if (totalP > 1) {
          octx.fillStyle = C.text3;
          octx.font = font(500, 19, MONO);
          octx.textAlign = 'right';
          octx.textBaseline = 'bottom';
          var pNum = String(i + 1).padStart(2, '0');
          var pTot = String(totalP).padStart(2, '0');
          octx.fillText(pNum + ' / ' + pTot, W - PAD, hOut - 30);
        }
        return out;
      });
    });
  }

  /* ---------- 极简 ZIP 打包（store，不压缩） ----------
     2026-12-02 主人：分成好几张时不要「下载第 1 张 / 第 2 张」，一个按钮
     打包下载。项目零依赖，不引 jszip；PNG 本身已经压缩过，用 store 模式
     就够，还能省掉整个 deflate 实现。
     结构：每个文件一条 local file header + 原始字节，最后 central directory
     + EOCD。⚠️ CRC32 必须算对，否则解压软件报「文件已损坏」；
     文件名带中文，所以 general purpose flag 要置 0x0800（UTF-8）。 */
  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) {
          c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        CRC_TABLE[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      crc = (CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8)) >>> 0;
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function utf8Bytes(str) {
    /* TextEncoder 全站已经在用（现代浏览器 + file:// 都支持） */
    return new TextEncoder().encode(str);
  }

  function makeZip(files) {
    var now = new Date();
    var dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) |
                   (now.getSeconds() >> 1)) & 0xFFFF;
    var dosDate = (((now.getFullYear() - 1980) << 9) |
                   ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;

    var parts = [], central = [], offset = 0;
    files.forEach(function (f) {
      var nameB = utf8Bytes(f.name);
      var data = f.data;
      var crc = crc32(data);

      var lh = new Uint8Array(30 + nameB.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);   // local file header 签名
      lv.setUint16(4, 20, true);           // version needed
      lv.setUint16(6, 0x0800, true);       // UTF-8 文件名
      lv.setUint16(8, 0, true);            // 0 = store
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true); // compressed size
      lv.setUint32(22, data.length, true); // uncompressed size
      lv.setUint16(26, nameB.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameB, 30);
      parts.push(lh, data);

      var ch = new Uint8Array(46 + nameB.length);
      var cv2 = new DataView(ch.buffer);
      cv2.setUint32(0, 0x02014b50, true);  // central directory 签名
      cv2.setUint16(4, 20, true);
      cv2.setUint16(6, 20, true);
      cv2.setUint16(8, 0x0800, true);
      cv2.setUint16(10, 0, true);
      cv2.setUint16(12, dosTime, true);
      cv2.setUint16(14, dosDate, true);
      cv2.setUint32(16, crc, true);
      cv2.setUint32(20, data.length, true);
      cv2.setUint32(24, data.length, true);
      cv2.setUint16(28, nameB.length, true);
      cv2.setUint32(42, offset, true);     // 本条 local header 的偏移
      ch.set(nameB, 46);
      central.push(ch);

      offset += lh.length + data.length;
    });

    var cdSize = central.reduce(function (s, c) { return s + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);     // EOCD 签名
    ev.setUint16(8, files.length, true);   // 本盘条目数
    ev.setUint16(10, files.length, true);  // 总条目数
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);        // central directory 起始偏移

    return new Blob(parts.concat(central, [eocd]), { type: 'application/zip' });
  }

  /* ---------- 结果浮层：手机长按保存，电脑上右键 / 点下载 ---------- */
  function safeName(s) {
    return String(s || '文章').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60);
  }

  function show(canvases, title, onClose, makeOpts) {
    var old = document.getElementById('li-overlay');
    if (old && old.parentNode) old.parentNode.removeChild(old);

    var theme = (makeOpts && String(makeOpts.theme) === 'dark') ? 'dark' : 'light';
    var palette = (makeOpts && makeOpts.palette && PALETTES[makeOpts.palette])
      ? makeOpts.palette
      : (document.documentElement.getAttribute('data-palette') || 'warm');
    if (!PALETTES[palette]) palette = 'warm';
    var withQr = !(makeOpts && makeOpts.qr === false);
    var activePage = 0;
    var showAllMode = false;
    var blobs = [], dataUrls = [];
    var canCopyImg = !!(navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined');

    var overlay = document.createElement('div');
    overlay.className = 'li-overlay';
    overlay.id = 'li-overlay';
    overlay.innerHTML =
      '<div class="li-panel" role="dialog" aria-modal="true" aria-label="长图工坊">' +
      '  <div class="li-head">' +
      '    <div class="li-title-wrap">' +
      '      <strong>长图工坊</strong>' +
      '      <span class="li-count-pill li-count"></span>' +
      '    </div>' +
      '    <button class="li-close-x" type="button" data-act="close" aria-label="关闭">×</button>' +
      '  </div>' +
      '  <div class="li-studio-bar">' +
      '    <div class="li-palbar" id="li-palbar">' +
             PAL_KEYS.map(function (k) {
               return '<button type="button" class="li-pal-chip' + (k === palette ? ' on' : '') +
                      '" data-pal="' + k + '"><i class="li-dot li-dot-' + k + '"></i>' + PALETTES[k].label + '</button>';
             }).join('') +
      '    </div>' +
      '    <div class="li-toggles">' +
      '      <div class="li-seg" id="li-theme-seg" role="group" aria-label="明暗模式">' +
      '        <span class="li-seg-thumb" aria-hidden="true"></span>' +
      '        <button type="button" data-theme="light">☀️ 白天</button>' +
      '        <button type="button" data-theme="dark">🌙 黑夜</button>' +
      '      </div>' +
      '      <button class="li-btn" type="button" data-act="qr"></button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="li-pager" id="li-pager" hidden>' +
      '    <button type="button" class="li-pg-nav" data-pg="prev" aria-label="上一张">‹</button>' +
      '    <div class="li-pg-tabs" id="li-pg-tabs"></div>' +
      '    <button type="button" class="li-pg-nav" data-pg="next" aria-label="下一张">›</button>' +
      '    <button type="button" class="li-pg-all" id="li-pg-all">全部</button>' +
      '  </div>' +
      '  <div class="li-msg" hidden></div>' +
      '  <div class="li-stage" id="li-stage">' +
      '    <div class="li-busy-badge" id="li-busy" hidden>正在重绘…</div>' +
      '    <div class="li-imgs"></div>' +
      '  </div>' +
      '  <div class="li-foot">' +
      '    <div class="li-foot-hint">手机可长按图片保存或转发</div>' +
      '    <div class="li-acts">' +
      '      <button class="li-btn" type="button" data-act="copy" hidden>复制当前张</button>' +
      '      <button class="li-btn" type="button" data-act="dl-one" hidden>下载当前张</button>' +
      '      <button class="li-btn li-btn-primary" type="button" data-act="dl" hidden></button>' +
      '      <button class="li-btn" type="button" data-act="share" hidden>系统分享</button>' +
      '    </div>' +
      '  </div>' +
      '</div>';
    document.body.appendChild(overlay);
    requestAnimationFrame(function () { overlay.classList.add('is-open'); });

    var stage = overlay.querySelector('#li-stage');
    var busyBadge = overlay.querySelector('#li-busy');
    var box = overlay.querySelector('.li-imgs');
    var pager = overlay.querySelector('#li-pager');
    var pgTabs = overlay.querySelector('#li-pg-tabs');
    var pgAllBtn = overlay.querySelector('#li-pg-all');
    var themeSeg = overlay.querySelector('#li-theme-seg');
    var qrBtn = overlay.querySelector('[data-act="qr"]');
    var dlBtn = overlay.querySelector('[data-act="dl"]');
    var dlOneBtn = overlay.querySelector('[data-act="dl-one"]');
    var copyBtn = overlay.querySelector('[data-act="copy"]');
    var shareBtn = overlay.querySelector('[data-act="share"]');
    var palBar = overlay.querySelector('#li-palbar');
    var msg = overlay.querySelector('.li-msg');

    function showMsg(text) {
      msg.textContent = text;
      msg.hidden = false;
      clearTimeout(showMsg._t);
      showMsg._t = setTimeout(function () { msg.hidden = true; }, 3200);
    }

    function copyBlob(blob, btnEl) {
      if (!blob || !canCopyImg) {
        showMsg('当前浏览器不支持直接复制图片，请点下载或长按保存。');
        return;
      }
      navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(function () {
        if (btnEl) {
          var prev = btnEl.textContent;
          btnEl.textContent = '已复制 ✓';
          setTimeout(function () { btnEl.textContent = prev; }, 1600);
        }
        showMsg('图片已复制到剪贴板，可直接 Ctrl+V 粘贴发送。');
      }).catch(function () {
        showMsg('复制失败，请点下载或长按保存。');
      });
    }

    function close() {
      overlay.classList.remove('is-open');
      overlay.classList.add('is-closing');
      document.removeEventListener('keydown', onKey);
      setTimeout(function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (onClose) onClose();
      }, 220);
    }
    function onKey(e) {
      if (e.key === 'Escape') close();
      else if (!showAllMode && blobs.length > 1) {
        if (e.key === 'ArrowLeft') switchPage(activePage - 1);
        else if (e.key === 'ArrowRight') switchPage(activePage + 1);
      }
    }

    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    overlay.querySelector('[data-act="close"]').addEventListener('click', close);
    document.addEventListener('keydown', onKey);

    function syncSegThumb() {
      var thumb = themeSeg && themeSeg.querySelector('.li-seg-thumb');
      var active = themeSeg && themeSeg.querySelector('button.on');
      if (!thumb || !active) return;
      thumb.style.width = active.offsetWidth + 'px';
      thumb.style.transform = 'translate3d(' + active.offsetLeft + 'px, 0, 0)';
    }

    function syncControls() {
      if (themeSeg) {
        Array.prototype.forEach.call(themeSeg.querySelectorAll('button[data-theme]'), function (b) {
          b.classList.toggle('on', b.getAttribute('data-theme') === theme);
        });
        syncSegThumb();
        requestAnimationFrame(syncSegThumb);
      }
      qrBtn.textContent = withQr ? '二维码 · 开' : '二维码 · 关';
      qrBtn.classList.toggle('on', withQr);
      if (palBar) {
        Array.prototype.forEach.call(palBar.querySelectorAll('.li-pal-chip'), function (b) {
          b.classList.toggle('on', b.getAttribute('data-pal') === palette);
        });
      }
    }

    function triggerDownload(blob, name) {
      var u = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = u;
      a.download = name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      if (a.parentNode) a.parentNode.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(u); }, 30000);
    }

    function downloadAll() {
      var list = blobs.filter(Boolean);
      if (!list.length) return;
      var name = safeName(title);
      if (list.length === 1) {
        triggerDownload(list[0], name + '-长图.png');
        return;
      }
      var label = dlBtn.textContent;
      dlBtn.disabled = true;
      dlBtn.textContent = '打包中…';
      Promise.all(list.map(function (b) { return b.arrayBuffer(); }))
        .then(function (bufs) {
          var files = bufs.map(function (b, i) {
            return { name: name + '-长图-' + (i + 1) + '.png', data: new Uint8Array(b) };
          });
          triggerDownload(makeZip(files), name + '-长图.zip');
        })
        .catch(function () {
          showMsg('打包失败，可以点「下载当前张」逐张保存。');
        })
        .then(function () {
          dlBtn.disabled = false;
          dlBtn.textContent = label;
        });
    }

    function paintVisibleView(animate) {
      var total = dataUrls.length;
      if (!total) return;
      if (activePage >= total) activePage = total - 1;
      if (activePage < 0) activePage = 0;

      // 更新顶部翻页栏
      if (total > 1) {
        pager.hidden = false;
        pgTabs.innerHTML = dataUrls.map(function (_, idx) {
          var on = !showAllMode && idx === activePage;
          return '<button type="button" class="li-pg-tab' + (on ? ' on' : '') +
                 '" data-idx="' + idx + '">第 ' + (idx + 1) + ' 张</button>';
        }).join('');
        pgAllBtn.classList.toggle('on', showAllMode);
        pager.querySelector('[data-pg="prev"]').disabled = showAllMode || activePage === 0;
        pager.querySelector('[data-pg="next"]').disabled = showAllMode || activePage === total - 1;
      } else {
        pager.hidden = true;
      }

      // 更新底部操作按钮
      var n = blobs.filter(Boolean).length;
      if (n > 1) {
        dlOneBtn.hidden = showAllMode;
        dlOneBtn.textContent = '下载第 ' + (activePage + 1) + ' 张';
        dlOneBtn.onclick = function () {
          if (blobs[activePage]) triggerDownload(blobs[activePage], safeName(title) + '-长图-' + (activePage + 1) + '.png');
        };
        dlBtn.textContent = '打包全部（' + n + ' 张）';
        dlBtn.hidden = false;
        dlBtn.onclick = downloadAll;
        if (canCopyImg) {
          copyBtn.hidden = showAllMode;
          copyBtn.textContent = '复制第 ' + (activePage + 1) + ' 张';
          copyBtn.onclick = function () { copyBlob(blobs[activePage], copyBtn); };
        }
      } else if (n === 1) {
        dlOneBtn.hidden = true;
        dlBtn.textContent = '下载长图';
        dlBtn.hidden = false;
        dlBtn.onclick = downloadAll;
        if (canCopyImg) {
          copyBtn.hidden = false;
          copyBtn.textContent = '复制图片';
          copyBtn.onclick = function () { copyBlob(blobs[0], copyBtn); };
        }
      }

      // 渲染预览区（单页视图丝滑切换 / 全部平铺）
      box.innerHTML = '';
      var indices = showAllMode ? dataUrls.map(function (_, i) { return i; }) : [activePage];
      indices.forEach(function (i) {
        var item = document.createElement('div');
        item.className = 'li-item' + (animate ? ' li-swap-in' : '');
        if (showAllMode && total > 1) {
          var bar = document.createElement('div');
          bar.className = 'li-item-bar';
          bar.innerHTML = '<span>第 ' + (i + 1) + ' / ' + total + ' 张</span>';
          item.appendChild(bar);
        }
        var img = document.createElement('img');
        img.src = dataUrls[i];
        img.alt = '长图第 ' + (i + 1) + ' 张';
        item.appendChild(img);
        box.appendChild(item);
      });
      stage.scrollTop = 0;
    }

    function switchPage(idx) {
      if (idx < 0 || idx >= dataUrls.length) return;
      showAllMode = false;
      activePage = idx;
      paintVisibleView(true);
    }

    pager.addEventListener('click', function (e) {
      var tab = e.target.closest ? e.target.closest('.li-pg-tab') : null;
      if (tab) { switchPage(Number(tab.getAttribute('data-idx'))); return; }
      var nav = e.target.closest ? e.target.closest('.li-pg-nav') : null;
      if (nav) {
        var dir = nav.getAttribute('data-pg');
        switchPage(activePage + (dir === 'prev' ? -1 : 1));
        return;
      }
      if (e.target === pgAllBtn) {
        showAllMode = !showAllMode;
        paintVisibleView(true);
      }
    });

    function render(list, animateSwap) {
      blobs = new Array(list.length);
      dataUrls = new Array(list.length);
      overlay.querySelector('.li-count').textContent = '共 ' + list.length + ' 张';
      var jobs = list.map(function (cv, i) {
        return new Promise(function (resolve) {
          dataUrls[i] = cv.toDataURL('image/png');
          cv.toBlob(function (blob) {
            if (blob) blobs[i] = blob;
            resolve();
          }, 'image/png');
        });
      });

      return Promise.all(jobs).then(function () {
        paintVisibleView(animateSwap);
        var n = blobs.filter(Boolean).length;
        shareBtn.hidden = true;
        if (!navigator.share || !navigator.canShare || !n) return;
        var files = blobs.filter(Boolean).map(function (b, i) {
          return new File([b], safeName(title) + '-长图-' + (i + 1) + '.png', { type: 'image/png' });
        });
        if (!navigator.canShare({ files: files })) return;
        shareBtn.hidden = false;
        shareBtn.onclick = function () {
          navigator.share({ files: files, title: title }).catch(function (e) {
            showMsg('系统分享未完成（' + (e && e.name ? e.name : '不支持') + '），可长按图片保存。');
          });
        };
      });
    }

    function remake(nextTheme, nextPal, nextQr) {
      if (!makeOpts || !makeOpts.body) return;
      stage.classList.add('is-busy');
      busyBadge.hidden = false;
      var opts = {};
      for (var k in makeOpts) opts[k] = makeOpts[k];
      opts.theme = nextTheme;
      opts.palette = nextPal;
      opts.qr = nextQr;
      make(opts).then(function (list) {
        theme = nextTheme;
        palette = nextPal;
        withQr = nextQr;
        syncControls();
        return render(list, true);
      }).catch(function (err) {
        showMsg('重绘失败：' + (err && err.message ? err.message : '未知错误'));
      }).then(function () {
        stage.classList.remove('is-busy');
        busyBadge.hidden = true;
      });
    }

    if (themeSeg) {
      themeSeg.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('button[data-theme]') : null;
        if (!b) return;
        var next = b.getAttribute('data-theme');
        if (next && next !== theme) remake(next, palette, withQr);
      });
    }
    qrBtn.addEventListener('click', function () {
      remake(theme, palette, !withQr);
    });
    if (palBar) {
      palBar.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('.li-pal-chip') : null;
        if (!b) return;
        var p = b.getAttribute('data-pal');
        if (p && p !== palette) remake(theme, p, withQr);
      });
    }

    if (!makeOpts || !makeOpts.body) {
      if (themeSeg) themeSeg.hidden = true;
      qrBtn.hidden = true;
      if (palBar) palBar.hidden = true;
    }
    syncControls();
    render(canvases, false);
  }

  window.LongImage = { make: make, show: show, MAX_H: MAX_H };
})();
