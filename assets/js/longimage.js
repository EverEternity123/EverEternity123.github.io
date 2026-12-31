/* Ever Eternity · 保存长图（Long Image Studio）
   ---------------------------------------------------------------------------
   纯前端、零依赖 Canvas 杂志排版引擎 —— 不引 html2canvas，保持零构建与
   iOS Safari / 微信内置浏览器安全（规避 SVG foreignObject tainted canvas）。

   支持渲染全部 Markdown 扩展块：
   - 标题 (H1~H6) / 段落 / 粗体 / 斜体 / 删除线 (<del>) / 行内代码 / 链接
   - GitHub Callouts (.md-callout-note|tip|important|warning|caution)
   - 任务列表 (.md-task-list / .md-task) 与多级嵌套列表 / <ol start="N">
   - 语法高亮代码块 (.md-pre + .tok-*) 与跨页切片
   - LaTeX 数学公式 (.md-math-block / .md-math-inline) 优雅排版与兜底
   - 脚注引用 (.md-fn-ref) 与脚注区 (.md-footnotes)
   - 多行自动折行表格 + 跨页表头续印 / 图片 / 引用块跨页边线 / 二维码 / 4 套色板×明暗

   全局暴露 window.LongImage = { make, show, MAX_H }。 */
(function () {
  'use strict';

  var W = 750;              // 输出宽度，2x 手机屏
  var PAD = 56;             // 左右留白
  var CW = W - PAD * 2;     // 正文可用宽 (638px)
  var MAX_H = 7200;         // 单张上限（750×7200 ≈ 5.4M 像素，iOS 安全）

  var FS = 31;              // 正文字号（约 20 字/行）
  var LH = 62;              // 正文行高（约 2 倍字号）

  var SERIF = '"Iowan Old Style","Palatino Linotype",Palatino,Georgia,' +
              '"Songti SC","Noto Serif SC","SimSun",serif';
  var SANS  = '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",' +
              '"Microsoft YaHei",sans-serif';
  var MONO  = '"SF Mono",Consolas,"Cascadia Code",Menlo,monospace';

  /* 两套基础色板 + 4 套氛围主题色板（明/暗写死，确保 PC/手机导出 100% 一致） */
  var THEMES = {
    light: {
      bg:     '#faf7f2',
      elev:   '#ffffff',
      soft:   '#f3ede3',
      codeBg: '#f6f2ea',
      text:   '#2b2723',
      text2:  '#554d44',
      text3:  '#6b6156',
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
      text3:  '#a59b8e',
      border: '#4a443c',
      accent: '#e8a75c'
    }
  };

  var PALETTES = {
    warm: {
      label: '暖纸',
      light: Object.assign({}, THEMES.light, { glow1: 'rgba(245,190,128,0.28)', glow2: 'rgba(176,218,188,0.22)' }),
      dark:  Object.assign({}, THEMES.dark,  { glow1: 'rgba(217,136,62,0.16)',  glow2: 'rgba(72,132,118,0.12)' })
    },
    aurora: {
      label: '极光',
      light: { bg:'#f2f5ff', elev:'#ffffff', soft:'#e6ecfc', codeBg:'#ebf0fd', text:'#1d2438', text2:'#495573', text3:'#5c6887', border:'#d4ddf5', accent:'#4f46e5', glow1:'rgba(99,102,241,0.22)', glow2:'rgba(56,189,248,0.20)' },
      dark:  { bg:'#0e1322', elev:'#151c30', soft:'#1b243d', codeBg:'#161f36', text:'#e8eefb', text2:'#a3b2cc', text3:'#8a9bb8', border:'#273556', accent:'#818cf8', glow1:'rgba(99,102,241,0.22)', glow2:'rgba(56,189,248,0.16)' }
    },
    mist: {
      label: '青岚',
      light: { bg:'#f2f7f7', elev:'#ffffff', soft:'#e5efef', codeBg:'#eaf2f2', text:'#1c2b2d', text2:'#42585b', text3:'#556d70', border:'#d4e3e3', accent:'#1d6f7a', glow1:'rgba(130,200,210,0.26)', glow2:'rgba(170,215,198,0.22)' },
      dark:  { bg:'#11181a', elev:'#182225', soft:'#1e2a2e', codeBg:'#1a2529', text:'#e2ebec', text2:'#a3b5b8', text3:'#8ba3a7', border:'#28373d', accent:'#67c2cd', glow1:'rgba(62,162,178,0.18)', glow2:'rgba(72,150,128,0.14)' }
    },
    dusk: {
      label: '暮霞',
      light: { bg:'#faf4f5', elev:'#fffdfd', soft:'#f2e6e8', codeBg:'#f5ecee', text:'#2d2225', text2:'#5e4c51', text3:'#725d64', border:'#e7d6d9', accent:'#a84b5c', glow1:'rgba(242,182,194,0.28)', glow2:'rgba(246,212,176,0.22)' },
      dark:  { bg:'#171215', elev:'#211a1e', soft:'#292025', codeBg:'#241b20', text:'#efe4e7', text2:'#bda9b0', text3:'#a79098', border:'#3a2b32', accent:'#ea8ea0', glow1:'rgba(218,108,132,0.18)', glow2:'rgba(216,152,92,0.14)' }
    }
  };
  var PAL_KEYS = ['warm', 'aurora', 'mist', 'dusk'];

  /* Callout 语义色（明/暗两套） */
  var CALLOUT_STYLES = {
    light: {
      note:      { bar: '#2563eb', bg: 'rgba(37, 99, 235, 0.065)',  label: '注记' },
      tip:       { bar: '#059669', bg: 'rgba(5, 150, 105, 0.065)',  label: '提示' },
      important: { bar: '#7c3aed', bg: 'rgba(124, 58, 237, 0.065)', label: '重要' },
      warning:   { bar: '#d97706', bg: 'rgba(217, 119, 6, 0.075)',  label: '注意' },
      caution:   { bar: '#dc2626', bg: 'rgba(220, 38, 38, 0.065)',  label: '警示' }
    },
    dark: {
      note:      { bar: '#60a5fa', bg: 'rgba(96, 165, 250, 0.11)',  label: '注记' },
      tip:       { bar: '#34d399', bg: 'rgba(52, 211, 153, 0.10)',  label: '提示' },
      important: { bar: '#a78bfa', bg: 'rgba(167, 139, 250, 0.11)', label: '重要' },
      warning:   { bar: '#fbbf24', bg: 'rgba(251, 191, 36, 0.10)',  label: '注意' },
      caution:   { bar: '#f87171', bg: 'rgba(248, 113, 113, 0.11)', label: '警示' }
    }
  };

  /* 代码语法高亮色板（对应 markdown.js 的 .tok-* 类名） */
  var SYNTAX_COLORS = {
    light: {
      'tok-kw':   '#7c3aed',
      'tok-str':  '#047857',
      'tok-num':  '#c2410c',
      'tok-com':  '#8a8178',
      'tok-fn':   '#1d4ed8',
      'tok-op':   '#64748b',
      'tok-tag':  '#be123c',
      'tok-attr': '#0369a1'
    },
    dark: {
      'tok-kw':   '#c084fc',
      'tok-str':  '#6ee7b7',
      'tok-num':  '#fbbf24',
      'tok-com':  '#8b857e',
      'tok-fn':   '#60a5fa',
      'tok-op':   '#94a3b8',
      'tok-tag':  '#fb7185',
      'tok-attr': '#38bdf8'
    }
  };

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(String(str == null ? '' : str));
    }
    var s = encodeURIComponent(String(str == null ? '' : str));
    var arr = [];
    for (var i = 0; i < s.length; i++) {
      if (s.charAt(i) === '%') {
        arr.push(parseInt(s.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        arr.push(s.charCodeAt(i));
      }
    }
    return new Uint8Array(arr);
  }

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
    // Version 2..12 EC-L 参数（支持最长 367 UTF-8 字节 URL，覆盖含长中文 slug 的文章）
    // [ver, size, dataCodewords, ecPerBlock, g1Blocks, g1Size, g2Blocks, g2Size, alignPos]
    var VERS = [
      [2,  25, 34,  10, 1, 34,  0, 0,  [6, 18]],
      [3,  29, 55,  15, 1, 55,  0, 0,  [6, 22]],
      [4,  33, 80,  20, 1, 80,  0, 0,  [6, 26]],
      [5,  37, 108, 26, 1, 108, 0, 0,  [6, 30]],
      [6,  41, 136, 18, 2, 68,  0, 0,  [6, 34]],
      [7,  45, 156, 20, 2, 78,  0, 0,  [6, 22, 38]],
      [8,  49, 194, 24, 2, 97,  0, 0,  [6, 24, 42]],
      [9,  53, 232, 30, 2, 116, 0, 0,  [6, 26, 46]],
      [10, 57, 274, 18, 2, 68,  2, 69, [6, 28, 50]],
      [11, 61, 324, 20, 4, 81,  0, 0,  [6, 30, 54]],
      [12, 65, 370, 24, 2, 92,  2, 93, [6, 32, 58]]
    ];
    function versionInfoBits(ver) {
      var d = ver << 12;
      var rem = d;
      for (var b = 17; b >= 12; b--) {
        if ((rem >> b) & 1) rem ^= (0x1f25 << (b - 12));
      }
      return d | rem;
    }
    function encode(text) {
      var bytes = utf8Bytes(String(text || ''));
      var cfg = null;
      for (var vi = 0; vi < VERS.length; vi++) {
        var hdrBytes = VERS[vi][0] >= 10 ? 3 : 2;
        if (bytes.length + hdrBytes <= VERS[vi][2]) { cfg = VERS[vi]; break; }
      }
      if (!cfg) return null;
      var ver = cfg[0], N = cfg[1], dcw = cfg[2], ecpb = cfg[3];
      var g1b = cfg[4], g1s = cfg[5], g2b = cfg[6], g2s = cfg[7], aligns = cfg[8];

      var bits = [];
      function pushBits(val, len) {
        for (var b = len - 1; b >= 0; b--) bits.push((val >> b) & 1);
      }
      pushBits(4, 4);                           // Byte mode
      pushBits(bytes.length, ver >= 10 ? 16 : 8);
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

      var dBlocks = [], eBlocks = [], off = 0;
      for (var bk = 0; bk < g1b; bk++) {
        var sl1 = cw.slice(off, off + g1s); off += g1s;
        dBlocks.push(sl1); eBlocks.push(rsEncode(sl1, ecpb));
      }
      for (var bkG2 = 0; bkG2 < g2b; bkG2++) {
        var sl2 = cw.slice(off, off + g2s); off += g2s;
        dBlocks.push(sl2); eBlocks.push(rsEncode(sl2, ecpb));
      }
      var maxBlockLen = Math.max(g1s, g2s);
      var finalBits = [];
      for (var x = 0; x < maxBlockLen; x++) {
        for (var bk2 = 0; bk2 < dBlocks.length; bk2++) {
          if (x < dBlocks[bk2].length) {
            var v2 = dBlocks[bk2][x];
            for (var b2 = 7; b2 >= 0; b2--) finalBits.push((v2 >> b2) & 1);
          }
        }
      }
      for (var x2 = 0; x2 < ecpb; x2++) {
        for (var bk3 = 0; bk3 < eBlocks.length; bk3++) {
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
      var FMT = 0x77c4;
      for (var fi = 0; fi < 6; fi++) { setF(8, fi, (FMT >> (14 - fi)) & 1); setF(N - 1 - fi, 8, (FMT >> (14 - fi)) & 1); }
      setF(8, 7, (FMT >> 8) & 1); setF(8, 8, (FMT >> 7) & 1); setF(7, 8, (FMT >> 6) & 1);
      for (var fi2 = 9; fi2 < 15; fi2++) setF(14 - fi2, 8, (FMT >> (14 - fi2)) & 1);
      setF(N - 7, 8, (FMT >> 8) & 1);
      for (var fi3 = 0; fi3 < 8; fi3++) setF(8, N - 8 + fi3, (FMT >> (7 - fi3)) & 1);
      setF(N - 8, 8, 1);
      if (ver >= 7) {
        var VINF = versionInfoBits(ver);
        for (var vi2 = 0; vi2 < 18; vi2++) {
          var bit = (VINF >> vi2) & 1;
          setF(Math.floor(vi2 / 3), N - 11 + (vi2 % 3), bit);
          setF(N - 11 + (vi2 % 3), Math.floor(vi2 / 3), bit);
        }
      }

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

  /* ---------- LaTeX 公式转出版级 Unicode 数学排版（Canvas 零依赖渲染） ----------
     同时避免读取 KaTeX DOM 时因 .katex-mathml + .katex-html 导致的公式内容双倍重复！ */
  var TEX_SYMS = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ',
    sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ',
    chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ', wp: '℘',
    Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
    sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮',
    pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', ast: '∗', star: '⋆', circ: '∘', bullet: '•',
    le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
    approx: '≈', equiv: '≡', cong: '≅', sim: '∼', simeq: '≃', propto: '∝',
    ll: '≪', gg: '≫', prec: '≺', succ: '≻',
    to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
    Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⟺', implies: '⟹', mapsto: '↦',
    forall: '∀', exists: '∃', nexists: '∄', in: '∈', notin: '∉', ni: '∋',
    subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇',
    cup: '∪', cap: '∩', bigcup: '⋃', bigcap: '⋂', emptyset: '∅', varnothing: '∅',
    land: '∧', wedge: '∧', lor: '∨', vee: '∨', neg: '¬', lnot: '¬',
    oplus: '⊕', otimes: '⊗', perp: '⊥', parallel: '∥', angle: '∠', degree: '°',
    cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱',
    therefore: '∴', because: '∵', langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋',
    prime: '′', bmod: ' mod ', pmod: ' mod '
  };

  var SUP_MAP = {
    '0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹',
    '+':'⁺','-':'⁻','=':'⁼','(':'⁽',')':'⁾','n':'ⁿ','i':'ⁱ','x':'ˣ','y':'ʸ','k':'ᵏ','t':'ᵗ','T':'ᵀ','*':'*'
  };
  var SUB_MAP = {
    '0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉',
    '+':'₊','-':'₋','=':'₌','(':'₍',')':'₎','a':'ₐ','e':'ₑ','i':'ᵢ','j':'ⱼ','k':'ₖ','m':'ₘ','n':'ₙ','o':'ₒ','p':'ₚ','r':'ᵣ','s':'ₛ','t':'ₜ','u':'ᵤ','v':'ᵥ','x':'ₓ'
  };
  var BB_MAP = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', E: '𝔼', P: 'ℙ', F: '𝔽', H: 'ℍ', K: '𝕂' };

  function readBracedArg(str, idx) {
    while (idx < str.length && (str.charAt(idx) === ' ' || str.charAt(idx) === '\t')) idx++;
    if (idx >= str.length) return { text: '', next: idx };
    if (str.charAt(idx) !== '{') {
      // 支持 e^\pi / x_\alpha 等不带花括号的单命令上下标
      if (str.charAt(idx) === '\\') {
        var cm = str.slice(idx + 1).match(/^([A-Za-z]+|[^A-Za-z\s])/);
        if (cm) return { text: '\\' + cm[1], next: idx + 1 + cm[1].length };
      }
      return { text: str.charAt(idx), next: idx + 1 };
    }
    var depth = 1, start = idx + 1, i = start;
    while (i < str.length && depth > 0) {
      if (str.charAt(i) === '\\' && i + 1 < str.length) { i += 2; continue; }
      if (str.charAt(i) === '{') depth++;
      else if (str.charAt(i) === '}') depth--;
      i++;
    }
    return { text: str.slice(start, depth === 0 ? i - 1 : i), next: i };
  }

  function mapScript(str, map, prefix) {
    var clean = str.trim();
    if (!clean) return '';
    var mapped = '';
    for (var i = 0; i < clean.length; i++) {
      var ch = clean.charAt(i);
      if (map[ch]) mapped += map[ch];
      else return prefix + (clean.length > 1 ? '(' + clean + ')' : clean);
    }
    return mapped;
  }

  function prettyTex(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    // 清理常见排版环境外壳
    s = s.replace(/\\begin\{(?:aligned|align\*?|gather\*?|equation\*?|cases|matrix|pmatrix|bmatrix)\}/g, '')
         .replace(/\\end\{(?:aligned|align\*?|gather\*?|equation\*?|cases|matrix|pmatrix|bmatrix)\}/g, '')
         .replace(/\\\\/g, '\n')
         .replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle)\b/g, '')
         .replace(/\\[,;:!]/g, ' ')
         .replace(/\\q?quad\b/g, '  ')
         .replace(/&/g, ' ');

    function transform(input) {
      var out = '', i = 0, n = input.length;
      while (i < n) {
        var ch = input.charAt(i);
        if (ch === '\\') {
          var cm = input.slice(i + 1).match(/^([A-Za-z]+|[^A-Za-z\s])/);
          if (!cm) { i++; continue; }
          var cmd = cm[1];
          var after = i + 1 + cmd.length;
          if (cmd === 'binom' || cmd === 'dbinom' || cmd === 'tbinom') {
            var bn1 = readBracedArg(input, after);
            var bn2 = readBracedArg(input, bn1.next);
            out += 'C(' + transform(bn1.text).trim() + ', ' + transform(bn2.text).trim() + ')';
            i = bn2.next;
            continue;
          }
          if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
            var a1 = readBracedArg(input, after);
            var a2 = readBracedArg(input, a1.next);
            var num = transform(a1.text).trim();
            var den = transform(a2.text).trim();
            var nWrap = num.length > 2 && /[+\-\s]/.test(num) ? '(' + num + ')' : num;
            var dWrap = den.length > 2 && /[+\-\s]/.test(den) ? '(' + den + ')' : den;
            out += nWrap + '/' + dWrap;
            i = a2.next;
            continue;
          }
          if (cmd === 'sqrt') {
            var idxPos = after;
            var rootN = '';
            if (input.charAt(idxPos) === '[') {
              var rb = input.indexOf(']', idxPos + 1);
              if (rb > idxPos) {
                rootN = mapScript(transform(input.slice(idxPos + 1, rb)), SUP_MAP, '');
                idxPos = rb + 1;
              }
            }
            var sa = readBracedArg(input, idxPos);
            var inner = transform(sa.text).trim();
            out += rootN + '√' + (inner.length > 1 ? '(' + inner + ')' : inner);
            i = sa.next;
            continue;
          }
          if (cmd === 'mathbb') {
            var ba = readBracedArg(input, after);
            out += ba.text.split('').map(function (c) { return BB_MAP[c] || c; }).join('');
            i = ba.next;
            continue;
          }
          if (cmd === 'text' || cmd === 'mathrm' || cmd === 'mathbf' || cmd === 'mathit' || cmd === 'mathcal' || cmd === 'operatorname' || cmd === 'boldsymbol') {
            var ta = readBracedArg(input, after);
            out += transform(ta.text);
            i = ta.next;
            continue;
          }
          if (cmd === 'hat' || cmd === 'bar' || cmd === 'vec' || cmd === 'tilde' || cmd === 'overline') {
            var da = readBracedArg(input, after);
            var comb = cmd === 'hat' ? '\u0302' : cmd === 'bar' || cmd === 'overline' ? '\u0304' : cmd === 'vec' ? '\u20d7' : '\u0303';
            var dv = transform(da.text).trim();
            out += dv.length === 1 ? dv + comb : dv;
            i = da.next;
            continue;
          }
          if (TEX_SYMS[cmd]) {
            out += TEX_SYMS[cmd];
            i = after;
            continue;
          }
          if (cmd === '%' || cmd === '$' || cmd === '_' || cmd === '{' || cmd === '}' || cmd === '&' || cmd === '#') {
            out += cmd;
            i = after;
            continue;
          }
          // 常见函数名（sin/cos/log/lim/max/min/exp/det 等）直接输出
          out += cmd;
          i = after;
          continue;
        }
        if (ch === '^' || ch === '_') {
          var arg = readBracedArg(input, i + 1);
          var val = transform(arg.text);
          out += ch === '^' ? mapScript(val, SUP_MAP, '^') : mapScript(val, SUB_MAP, '_');
          i = arg.next;
          continue;
        }
        if (ch === '{' || ch === '}') {
          i++;
          continue;
        }
        out += ch;
        i++;
      }
      return out;
    }

    return transform(s)
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/ *\n */g, '\n')
      .trim();
  }

  function mathTextOf(el) {
    var raw = el && el.getAttribute ? el.getAttribute('data-math') : null;
    if (raw == null && el) {
      var ann = el.querySelector && el.querySelector('.katex-mathml annotation');
      if (ann) raw = ann.textContent;
      else raw = String(el.textContent || '').replace(/^\$\$|\$\$$/g, '').replace(/^\$|\$$/g, '');
    }
    return prettyTex(raw || '');
  }

  /* ---------- 专业中文/混排折行与禁则处理 ---------- */
  var NO_START = '，。？！；：、）》」』】〉〕〗”’〞〟—…～·％%,.!?:;)]}°℃‰';
  var NO_END   = '（《「『【〈〔〖“‘〝([{￥¥$£€';
  var WORD_RE  = /[A-Za-z0-9]+(?:[._'’\/-][A-Za-z0-9]+)*%?/;
  var ATTACH_RE = /[\u00b2\u00b3\u00b9\u2070-\u209f\u0300-\u036f\u20d0-\u20ff]/;

  function tokenizeText(str) {
    var out = [];
    var s = String(str || '');
    var i = 0;
    while (i < s.length) {
      var ch = s.charAt(i);
      if (ch === '\n') { out.push('\n'); i++; continue; }
      if (ch === ' ' || ch === '\t') { out.push(' '); i++; continue; }
      var unit = '';
      if (/[A-Za-z0-9]/.test(ch)) {
        var m = WORD_RE.exec(s.slice(i));
        if (m && m.index === 0) {
          unit = m[0];
          i += unit.length;
        }
      }
      if (!unit) {
        var cp = s.codePointAt(i);
        unit = String.fromCodePoint(cp);
        i += unit.length;
      }
      // 紧随其后的上标、下标与组合变音符（如 mc²、α₁、x̂）与前一个字绑定为同一不可拆单元
      while (i < s.length) {
        var ncp = s.codePointAt(i);
        var nch = String.fromCodePoint(ncp);
        if (ATTACH_RE.test(nch)) {
          unit += nch;
          i += nch.length;
        } else {
          break;
        }
      }
      out.push(unit);
    }
    return out;
  }

  function font(weight, size, family) {
    return weight + ' ' + size + 'px ' + (family || SERIF);
  }

  function runFont(r) {
    var weight = r.s.weight || 500;
    var size = r.s.sup ? Math.round((r.s.size || FS) * 0.64) : (r.s.size || FS);
    var family = r.s.code ? MONO : (r.s.family || SERIF);
    return (r.s.italic ? 'italic ' : '') + font(weight, size, family);
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function drawCalloutIcon(ctx, type, cx, cy, color) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (type === 'note') {
      ctx.beginPath();
      ctx.arc(cx, cy, 11, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy - 1); ctx.lineTo(cx, cy + 5.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy - 5.2, 1.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (type === 'tip') {
      ctx.beginPath();
      ctx.arc(cx, cy - 2, 7.5, Math.PI * 0.78, Math.PI * 2.22);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 4, cy + 7.5); ctx.lineTo(cx + 4, cy + 7.5);
      ctx.moveTo(cx - 2.5, cy + 11); ctx.lineTo(cx + 2.5, cy + 11);
      ctx.stroke();
    } else if (type === 'important') {
      roundRectPath(ctx, cx - 10, cy - 10, 20, 20, 5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy - 5.5); ctx.lineTo(cx, cy + 1.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy + 5.5, 1.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (type === 'warning') {
      ctx.beginPath();
      ctx.moveTo(cx, cy - 10.5);
      ctx.lineTo(cx + 11, cy + 9.5);
      ctx.lineTo(cx - 11, cy + 9.5);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy - 3.5); ctx.lineTo(cx, cy + 2.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy + 6.2, 1.4, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // caution: octagon + !
      var r = 11, k = 4.5;
      ctx.beginPath();
      ctx.moveTo(cx - k, cy - r); ctx.lineTo(cx + k, cy - r);
      ctx.lineTo(cx + r, cy - k); ctx.lineTo(cx + r, cy + k);
      ctx.lineTo(cx + k, cy + r); ctx.lineTo(cx - k, cy + r);
      ctx.lineTo(cx - r, cy + k); ctx.lineTo(cx - r, cy - k);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx, cy - 5.5); ctx.lineTo(cx, cy + 1.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy + 5.5, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /* ---------- 单次渲染器实例（彻底隔离并发 make() 状态，杜绝多页错乱） ---------- */
  function createRenderer(C, isDark, imgMap) {
    var pages = [], pageH = [], cv = null, ctx = null, y = 0;
    var decorStack = []; // 活跃的容器装饰（引用/Callout 背景与左侧边条，跨页自动续绘）
    var synColors = isDark ? SYNTAX_COLORS.dark : SYNTAX_COLORS.light;
    var calloutPalette = isDark ? CALLOUT_STYLES.dark : CALLOUT_STYLES.light;

    function newPage() {
      if (cv) pageH.push(Math.min(y, MAX_H));
      cv = document.createElement('canvas');
      cv.width = W;
      cv.height = MAX_H;
      ctx = cv.getContext('2d');
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, W, MAX_H);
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

    function paintDecorBand(topY, h) {
      if (!decorStack.length || h <= 0) return;
      for (var d = 0; d < decorStack.length; d++) {
        var dec = decorStack[d];
        if (dec.bg) {
          ctx.fillStyle = dec.bg;
          ctx.fillRect(dec.x, topY, dec.w, Math.ceil(h) + 1);
        }
        if (dec.barColor) {
          ctx.fillStyle = dec.barColor;
          ctx.fillRect(dec.x, topY, dec.barW || 4, Math.ceil(h) + 1);
        }
      }
    }

    function space(h) {
      need(h);
      paintDecorBand(y, h);
      y += h;
    }

    function runsOf(node, style, out) {
      if (!node) return;
      if (node.nodeType === 3) {
        var t = node.nodeValue;
        if (t) out.push({ text: t, s: style });
        return;
      }
      if (node.nodeType !== 1) return;
      var tag = node.tagName;
      // 跳过交互控件与静态图无需渲染的辅助按钮
      if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'SCRIPT' || tag === 'STYLE') return;
      if (node.classList && (node.classList.contains('code-copy-btn') || node.classList.contains('md-fn-back'))) return;

      // 行内公式：直接读取 data-math 并美化排版，避免 KaTeX 双层 DOM 导致公式文本重复
      if (node.classList && node.classList.contains('md-math')) {
        var mt = mathTextOf(node);
        if (mt) {
          out.push({ text: mt, s: Object.assign({}, style, { math: true, italic: true }) });
        }
        return;
      }

      var s = style;
      if (tag === 'STRONG' || tag === 'B') s = Object.assign({}, style, { weight: 700 });
      else if (tag === 'EM' || tag === 'I') s = Object.assign({}, style, { italic: true });
      else if (tag === 'DEL' || tag === 'S') s = Object.assign({}, style, { strike: true });
      else if (tag === 'CODE') s = Object.assign({}, style, { code: true });
      else if (tag === 'A') s = Object.assign({}, style, { link: true });
      else if (tag === 'SUP') s = Object.assign({}, style, { sup: true, link: node.classList && node.classList.contains('md-fn-ref') });
      else if (tag === 'BR') { out.push({ text: '\n', s: style }); return; }

      for (var i = 0; i < node.childNodes.length; i++) runsOf(node.childNodes[i], s, out);
    }

    function layout(runs, maxW) {
      var lines = [[]];
      var width = 0;

      function measureUnit(txt, r) {
        ctx.font = runFont(r);
        var w = ctx.measureText(txt).width;
        if (r.s.code || r.s.math) w += 2;
        return w;
      }

      function pushUnit(txt, r, w) {
        lines[lines.length - 1].push({ text: txt, r: r, w: w });
        width += w;
      }

      function breakLine(carry) {
        var prev = lines[lines.length - 1];
        while (prev.length > 1) {
          var tail = prev[prev.length - 1];
          if (tail.text.length === 1 && NO_END.indexOf(tail.text) >= 0) {
            carry.unshift(prev.pop());
          } else {
            break;
          }
        }
        while (prev.length && prev[prev.length - 1].text === ' ') prev.pop();
        lines.push([]);
        width = 0;
        for (var k = 0; k < carry.length; k++) {
          // 防御：若 carry 自身已超行宽，仍推入避免丢失文字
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
          if (tok === ' ' && width === 0) continue;

          var tw = measureUnit(tok, r);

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

      // 去掉末尾纯空行（仅在存在非空前导行时）
      while (lines.length > 1 && lines[lines.length - 1].length === 0) {
        lines.pop();
      }
      return lines;
    }

    function drawRichRuns(runs, o) {
      o = o || {};
      if (!runs.length) return;
      var size = o.size || FS;
      var lh = o.lh || LH;
      var baseX = o.x != null ? o.x : PAD;
      var availW = o.maxW || CW;

      ctx.font = font(o.weight || 500, size, o.family);
      var lines = layout(runs, availW);

      lines.forEach(function (line, li) {
        need(lh);
        paintDecorBand(y, lh);
        var cx = baseX;
        var top = y + Math.max(0, (lh - size) / 2);

        var usedW = 0;
        for (var ui = 0; ui < line.length; ui++) usedW += line[ui].w;

        var gap = 0;
        var stretchSlots = 0;
        if (o.justify && li < lines.length - 1 && !line.hard &&
            line.length > 1 && usedW >= availW * 0.6 &&
            usedW < availW - 1) {
          for (var gi = 0; gi < line.length - 1; gi++) {
            if (line[gi].text !== ' ' && line[gi + 1].text !== ' ') stretchSlots++;
          }
          if (stretchSlots > 0) gap = Math.min(8, (availW - usedW) / stretchSlots);
        }

        if (o.align === 'center' && usedW < availW) {
          cx = baseX + (availW - usedW) / 2;
        } else if (o.align === 'right' && usedW < availW) {
          cx = baseX + (availW - usedW);
        }

        function slotGap(idx) {
          if (!gap || idx >= line.length - 1) return 0;
          return (line[idx].text !== ' ' && line[idx + 1].text !== ' ') ? gap : 0;
        }

        // 先为连续的 code / math 片段统一铺整段圆角底色（避免逐词断块）
        var bxCursor = cx;
        for (var bgIdx = 0; bgIdx < line.length; ) {
          var bgU = line[bgIdx];
          if (bgU.r.s.code || bgU.r.s.math) {
            var kind = bgU.r.s.code ? 'code' : 'math';
            var segX = bxCursor;
            var segW = 0;
            var j = bgIdx;
            while (j < line.length && (kind === 'code' ? line[j].r.s.code : line[j].r.s.math)) {
              segW += line[j].w + (j > bgIdx ? slotGap(j - 1) : 0);
              j++;
            }
            ctx.fillStyle = kind === 'code' ? C.codeBg : C.soft;
            roundRectPath(ctx, segX - 3, top - 2, segW + 6, size + 6, 5);
            ctx.fill();
            bxCursor += segW + slotGap(j - 1);
            bgIdx = j;
          } else {
            bxCursor += bgU.w + slotGap(bgIdx);
            bgIdx++;
          }
        }

        line.forEach(function (u, uIdx) {
          ctx.font = runFont(u.r);
          var drawY = u.r.s.sup ? (top - Math.round(size * 0.08)) : top;
          if (u.r.s.code || u.r.s.link) {
            ctx.fillStyle = C.accent;
          } else if (u.r.s.math) {
            ctx.fillStyle = u.r.s.color || C.text;
          } else if (u.r.s.strike) {
            ctx.fillStyle = C.text3;
          } else {
            ctx.fillStyle = u.r.s.color || C.text;
          }
          ctx.fillText(u.text, cx + (u.r.s.code || u.r.s.math ? 1 : 0), drawY);

          if (u.r.s.strike) {
            ctx.save();
            ctx.strokeStyle = C.text3;
            ctx.lineWidth = Math.max(1.5, size * 0.065);
            var sy = top + size * 0.54;
            ctx.beginPath();
            ctx.moveTo(cx, sy);
            ctx.lineTo(cx + u.w, sy);
            ctx.stroke();
            ctx.restore();
          }
          cx += u.w + slotGap(uIdx);
        });
        y += lh;
      });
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
        family: o.family,
        strike: !!o.strike
      }, runs);
      drawRichRuns(runs, o);
    }

    /* 段落/行内混合渲染：正确提取并绘制 Markdown 渲染出的 <p><img></p> 及图文混排节点 */
    function unwrapSoloImg(node) {
      if (!node || node.nodeType !== 1) return null;
      if (node.tagName === 'IMG') return node;
      if (node.tagName === 'A' && node.childNodes.length === 1 &&
          node.firstChild.nodeType === 1 && node.firstChild.tagName === 'IMG') {
        return node.firstChild;
      }
      return null;
    }

    function drawRichOrImages(container, o) {
      o = o || {};
      var bx = o.x != null ? o.x : PAD;
      var mw = o.maxW || CW;
      var hasImg = container && container.querySelector && container.querySelector('img');
      if (!hasImg) {
        drawRich(container, o);
        return;
      }
      var baseStyle = {
        size: o.size || FS,
        lh: o.lh || LH,
        weight: o.weight || 500,
        color: o.color,
        x: bx,
        family: o.family,
        strike: !!o.strike
      };
      var bufRuns = [];
      function flushBuf() {
        var nonEmpty = bufRuns.some(function (r) { return r.text && r.text.replace(/\s+/g, '').length > 0; });
        if (nonEmpty) {
          drawRichRuns(bufRuns, o);
          space(10);
        }
        bufRuns = [];
      }
      function walk(node, st) {
        var solo = unwrapSoloImg(node);
        if (solo) {
          flushBuf();
          drawImage(solo, bx, mw);
          return;
        }
        if (node.nodeType === 1 && node.querySelector && node.querySelector('img')) {
          var nextSt = st;
          var t = node.tagName;
          if (t === 'STRONG' || t === 'B') nextSt = Object.assign({}, st, { weight: 700 });
          else if (t === 'EM' || t === 'I') nextSt = Object.assign({}, st, { italic: true });
          else if (t === 'DEL' || t === 'S') nextSt = Object.assign({}, st, { strike: true });
          else if (t === 'A') nextSt = Object.assign({}, st, { link: true });
          for (var i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i], nextSt);
          return;
        }
        runsOf(node, st, bufRuns);
      }
      for (var i = 0; i < container.childNodes.length; i++) {
        walk(container.childNodes[i], baseStyle);
      }
      flushBuf();
    }

    /* 收集 <li> 内直接文本/行内节点，与嵌套块级节点（嵌套列表、代码块等）分开渲染 */
    function splitListItemChildren(li) {
      var inlineNodes = [];
      var nestedBlocks = [];
      var BLOCK_TAGS = { UL: 1, OL: 1, PRE: 1, BLOCKQUOTE: 1, TABLE: 1, HR: 1, SECTION: 1 };
      for (var i = 0; i < li.childNodes.length; i++) {
        var ch = li.childNodes[i];
        if (ch.nodeType === 1) {
          var t = ch.tagName;
          if (t === 'INPUT' && ch.classList && ch.classList.contains('md-task-box')) continue;
          if (BLOCK_TAGS[t] || (t === 'DIV' && ch.classList && (ch.classList.contains('md-callout') || ch.classList.contains('md-math-block') || ch.classList.contains('md-table-wrap')))) {
            nestedBlocks.push(ch);
            continue;
          }
        }
        inlineNodes.push(ch);
      }
      return { inlineNodes: inlineNodes, nestedBlocks: nestedBlocks };
    }

    function drawTaskCheckbox(x, topY, checked) {
      var box = 24;
      var by = topY + Math.round((LH - box) / 2);
      ctx.save();
      roundRectPath(ctx, x, by, box, box, 6);
      if (checked) {
        ctx.fillStyle = C.accent;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(x + 5.5, by + 12.2);
        ctx.lineTo(x + 10.2, by + 17);
        ctx.lineTo(x + 18.5, by + 7.5);
        ctx.stroke();
      } else {
        ctx.fillStyle = C.elev;
        ctx.fill();
        ctx.strokeStyle = C.text3;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawList(el, ordered, baseX, maxW, depth) {
      depth = depth || 0;
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var items = el.children;
      var startVal = ordered ? parseInt(el.getAttribute('start'), 10) : 1;
      var n = (ordered && !isNaN(startVal)) ? startVal : 1;
      var maxOrdNum = ordered ? (n + items.length) : 0;
      var markerW = ordered ? (maxOrdNum >= 100 ? 66 : maxOrdNum >= 10 ? 54 : 46) : 38;
      var bullets = ['•', '◦', '▪'];

      for (var i = 0; i < items.length; i++) {
        var li = items[i];
        if (li.tagName !== 'LI') continue;
        var isTask = li.classList && li.classList.contains('md-task');
        var isDone = isTask && (li.classList.contains('is-done') || !!(li.querySelector && li.querySelector('input[type="checkbox"]:checked')));
        var parts = splitListItemChildren(li);

        need(LH);
        var before = y;
        var runs = [];
        var inlineImgs = [];
        for (var j = 0; j < parts.inlineNodes.length; j++) {
          var pn = parts.inlineNodes[j];
          var soloImg = unwrapSoloImg(pn);
          if (soloImg) { inlineImgs.push(soloImg); continue; }
          if (pn.nodeType === 1 && pn.querySelectorAll) {
            var subImgs = pn.querySelectorAll('img');
            for (var si = 0; si < subImgs.length; si++) inlineImgs.push(subImgs[si]);
          }
          runsOf(pn, {
            size: FS,
            lh: LH,
            weight: 500,
            color: isDone ? C.text3 : C.text,
            strike: isDone
          }, runs);
        }

        // 先画行背景装饰 + 列表标号/复选框
        if (runs.length) {
          // 借第一行 y 绘制标记（注意：drawRichRuns 会先 need(LH)，此处已保证 need(LH) 不会翻页）
          paintDecorBand(before, LH);
          if (isTask) {
            drawTaskCheckbox(bx + 2, before, isDone);
          } else {
            var marker = ordered ? (n++) + '.' : bullets[depth % bullets.length];
            ctx.font = font(500, FS, SANS);
            ctx.fillStyle = C.accent;
            ctx.fillText(marker, bx, before + Math.max(0, (LH - FS) / 2));
          }
          drawRichRuns(runs, { x: bx + markerW, maxW: mw - markerW, size: FS, lh: LH, justify: true });
        } else {
          paintDecorBand(before, LH);
          if (isTask) drawTaskCheckbox(bx + 2, before, isDone);
          else if (ordered) n++;
          y += LH;
        }
        for (var imgI = 0; imgI < inlineImgs.length; imgI++) {
          space(8);
          drawImage(inlineImgs[imgI], bx + markerW, Math.max(180, mw - markerW));
        }

        if (parts.nestedBlocks.length) {
          space(4);
          var subX = bx + 34;
          var subW = Math.max(200, mw - 34);
          for (var nb = 0; nb < parts.nestedBlocks.length; nb++) {
            var child = parts.nestedBlocks[nb];
            if (child.tagName === 'UL' || child.tagName === 'OL') {
              drawList(child, child.tagName === 'OL', subX, subW, depth + 1);
            } else {
              drawBlockNode(child, subX, subW);
            }
          }
        }
        space(8);
      }
    }

    function cellPlainText(cell) {
      var runs = [];
      runsOf(cell, { size: 23, lh: 34, weight: 500 }, runs);
      return runs.map(function (r) { return r.text; }).join('').replace(/\s+/g, ' ').trim();
    }

    function drawTable(el, baseX, maxW) {
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var rows = [];
      var trs = el.querySelectorAll('tr');
      for (var i = 0; i < trs.length; i++) {
        var cells = trs[i].children;
        var row = [];
        for (var j = 0; j < cells.length; j++) {
          var al = (cells[j].style && cells[j].style.textAlign) || 'left';
          row.push({ text: cellPlainText(cells[j]), head: cells[j].tagName === 'TH', align: al });
        }
        if (row.length) rows.push(row);
      }
      if (!rows.length) return;
      var cols = Math.max.apply(null, rows.map(function (r) { return r.length; }));
      var cellSize = 23, cellLh = 34, cellPadY = 14, cellPadX = 12;

      // 按列内容视觉长度动态分配列宽（窄列不浪费，宽列不挤爆）
      var colWeights = [];
      var weightSum = 0;
      for (var ci0 = 0; ci0 < cols; ci0++) {
        var maxLen = 4;
        for (var ri0 = 0; ri0 < rows.length; ri0++) {
          var ct = rows[ri0][ci0] ? rows[ri0][ci0].text : '';
          var est = ct.length + (ct.match(/[\u4e00-\u9fff]/g) || []).length * 0.6;
          if (est > maxLen) maxLen = est;
        }
        var wt = Math.min(36, Math.max(5, Math.sqrt(maxLen) * 3.2));
        colWeights.push(wt);
        weightSum += wt;
      }
      var colWidths = colWeights.map(function (wt) { return (wt / weightSum) * mw; });
      var colOffsets = [];
      var accX = 0;
      for (var ci1 = 0; ci1 < cols; ci1++) {
        colOffsets.push(accX);
        accX += colWidths[ci1];
      }

      function wrapCell(txt, isHead, colW) {
        ctx.font = font(isHead ? 700 : 500, cellSize, SERIF);
        var avail = Math.max(36, colW - cellPadX * 2);
        var tokens = tokenizeText(txt);
        var lines = [''];
        for (var t = 0; t < tokens.length; t++) {
          var tk = tokens[t];
          if (tk === '\n') { lines.push(''); continue; }
          var cur = lines[lines.length - 1];
          if (tk === ' ' && !cur) continue;
          if (ctx.measureText(cur + tk).width <= avail || !cur) {
            if (ctx.measureText(tk).width > avail && tk.length > 1) {
              var chs = Array.from(tk);
              for (var c = 0; c < chs.length; c++) {
                var cCur = lines[lines.length - 1];
                if (ctx.measureText(cCur + chs[c]).width > avail && cCur) lines.push(chs[c]);
                else lines[lines.length - 1] = cCur + chs[c];
              }
            } else {
              lines[lines.length - 1] = cur + tk;
            }
          } else {
            // 表格内也应用中文行首禁则
            if (tk.length === 1 && NO_START.indexOf(tk) >= 0 && cur.length > 1) {
              var prevCh = cur.slice(-1);
              lines[lines.length - 1] = cur.slice(0, -1);
              lines.push(prevCh + tk);
            } else {
              lines.push(tk === ' ' ? '' : tk);
            }
          }
        }
        return lines;
      }

      var measured = rows.map(function (row) {
        var cellLines = row.map(function (cell, ci) { return wrapCell(cell.text, cell.head, colWidths[ci] || (mw / cols)); });
        var maxLines = Math.max.apply(null, cellLines.map(function (ls) { return ls.length; }));
        return {
          row: row,
          cellLines: cellLines,
          h: maxLines * cellLh + cellPadY * 2,
          isHead: row.every(function (c) { return c.head; })
        };
      });

      var headItem = measured[0].isHead ? measured[0] : null;

      function paintRow(item, isTopOfSlice) {
        var ry = y;
        paintDecorBand(ry, item.h);
        ctx.fillStyle = item.isHead ? C.soft : C.elev;
        ctx.fillRect(bx, ry, mw, item.h);
        ctx.strokeStyle = C.border;
        ctx.lineWidth = 1;
        // 外框与列间细分割线
        ctx.beginPath();
        ctx.moveTo(bx, ry); ctx.lineTo(bx, ry + item.h);
        ctx.moveTo(bx + mw, ry); ctx.lineTo(bx + mw, ry + item.h);
        for (var vi = 1; vi < cols; vi++) {
          var vx = bx + colOffsets[vi];
          ctx.moveTo(vx, ry); ctx.lineTo(vx, ry + item.h);
        }
        if (isTopOfSlice) { ctx.moveTo(bx, ry); ctx.lineTo(bx + mw, ry); }
        ctx.moveTo(bx, ry + item.h); ctx.lineTo(bx + mw, ry + item.h);
        ctx.stroke();

        item.row.forEach(function (cell, ci) {
          ctx.font = font(cell.head ? 700 : 500, cellSize, SERIF);
          ctx.fillStyle = cell.head ? C.text : C.text2;
          var ls = item.cellLines[ci];
          var startY = ry + cellPadY;
          var cw = colWidths[ci] || (mw / cols);
          var ox = colOffsets[ci] || (ci * cw);
          for (var li = 0; li < ls.length; li++) {
            var ln = ls[li];
            var lw = ctx.measureText(ln).width;
            var cx = bx + ox + cellPadX;
            if (cell.align === 'center') cx = bx + ox + Math.max(cellPadX, (cw - lw) / 2);
            else if (cell.align === 'right') cx = bx + ox + cw - cellPadX - lw;
            ctx.fillText(ln, cx, startY + li * cellLh + Math.max(0, (cellLh - cellSize) / 2));
          }
        });
        y += item.h;
      }

      for (var ri = 0; ri < measured.length; ri++) {
        var item = measured[ri];
        var isFirst = ri === 0;
        var needH = item.h + (isFirst && measured.length > 1 ? measured[1].h : 0);
        if (y + (isFirst ? Math.min(needH, MAX_H - PAD * 2) : item.h) > MAX_H - PAD) {
          newPage();
          if (!isFirst && headItem) {
            paintRow(headItem, true);
            paintRow(item, false);
            continue;
          }
          paintRow(item, true);
        } else {
          paintRow(item, isFirst);
        }
      }
      space(18);
    }

    function collectCodeTokens(node, tokCls, out) {
      if (!node) return;
      if (node.nodeType === 3) {
        if (node.nodeValue) out.push({ text: node.nodeValue, cls: tokCls });
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.tagName === 'BUTTON' || (node.classList && node.classList.contains('code-copy-btn'))) return;
      var cls = tokCls;
      if (node.classList) {
        for (var k = 0; k < node.classList.length; k++) {
          if (node.classList[k].indexOf('tok-') === 0) { cls = node.classList[k]; break; }
        }
      }
      for (var i = 0; i < node.childNodes.length; i++) {
        collectCodeTokens(node.childNodes[i], cls, out);
      }
    }

    function drawCode(el, baseX, maxW) {
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var codeEl = (el.querySelector && el.querySelector('code')) || el;
      var lang = (el.getAttribute && el.getAttribute('data-lang')) || '';

      var rawRuns = [];
      collectCodeTokens(codeEl, '', rawRuns);
      // 去掉代码块末尾多余的单个换行
      if (rawRuns.length) {
        var last = rawRuns[rawRuns.length - 1];
        if (last.text.slice(-1) === '\n') last.text = last.text.slice(0, -1);
      }

      var size = 22, lh = 36, pad = 22;
      var topExtra = lang ? 22 : 0;
      var availW = Math.max(160, mw - pad * 2);

      // 按 \n 切逻辑行，再按宽度逐字安全折行，完整保留每个 token 的颜色
      var wrappedLines = [[]];
      var lineW = 0;
      ctx.font = font(500, size, MONO);

      for (var rIdx = 0; rIdx < rawRuns.length; rIdx++) {
        var run = rawRuns[rIdx];
        var segs = run.text.replace(/\t/g, '    ').split('\n');
        for (var si = 0; si < segs.length; si++) {
          if (si > 0) {
            wrappedLines.push([]);
            lineW = 0;
          }
          var seg = segs[si];
          if (!seg) continue;
          var chars = Array.from(seg);
          var chunk = '';
          var chunkW = 0;
          for (var ci = 0; ci < chars.length; ci++) {
            var ch = chars[ci];
            var cw = ctx.measureText(ch).width;
            if (lineW + chunkW + cw > availW && (lineW > 0 || chunk.length > 0)) {
              if (chunk) wrappedLines[wrappedLines.length - 1].push({ text: chunk, cls: run.cls, w: chunkW });
              wrappedLines.push([]);
              lineW = 0;
              chunk = ch;
              chunkW = cw;
            } else {
              chunk += ch;
              chunkW += cw;
            }
          }
          if (chunk) {
            wrappedLines[wrappedLines.length - 1].push({ text: chunk, cls: run.cls, w: chunkW });
            lineW += chunkW;
          }
        }
      }
      if (!wrappedLines.length) wrappedLines.push([]);

      // 分片绘制：完整放得下时整块画，超长代码块跨页切片不溢出
      var cursor = 0;
      while (cursor < wrappedLines.length) {
        var isHeadSlice = cursor === 0;
        var sliceTopPad = pad + (isHeadSlice ? topExtra : 0);
        var remLines = wrappedLines.length - cursor;
        var fullSliceH = remLines * lh + sliceTopPad + pad;
        var availH = MAX_H - PAD - y;

        // 若本页剩余不够画至少 3 行（或整块能放进新页但本页放不下），先换页
        if (fullSliceH > availH && fullSliceH <= MAX_H - PAD * 2 - 20) {
          newPage();
          availH = MAX_H - PAD - y;
        } else if (availH < sliceTopPad + pad + lh * Math.min(3, remLines)) {
          newPage();
          availH = MAX_H - PAD - y;
        }

        var maxFitLines = Math.max(1, Math.floor((availH - sliceTopPad - pad) / lh));
        var take = Math.min(remLines, maxFitLines);
        var sliceH = take * lh + sliceTopPad + pad;
        var top = y;

        paintDecorBand(top, sliceH);
        ctx.save();
        roundRectPath(ctx, bx, top, mw, sliceH, 10);
        ctx.fillStyle = C.codeBg;
        ctx.fill();
        ctx.strokeStyle = C.border;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();

        if (isHeadSlice && lang) {
          ctx.save();
          ctx.font = font(600, 16, MONO);
          ctx.fillStyle = C.text3;
          ctx.textAlign = 'right';
          ctx.fillText(lang.toUpperCase(), bx + mw - pad, top + 12);
          ctx.textAlign = 'left';
          ctx.restore();
        }

        for (var li = 0; li < take; li++) {
          var segsLine = wrappedLines[cursor + li];
          var cx = bx + pad;
          var ly = top + sliceTopPad + li * lh + Math.max(0, (lh - size) / 2);
          for (var s2 = 0; s2 < segsLine.length; s2++) {
            var part = segsLine[s2];
            var isCom = part.cls === 'tok-com';
            ctx.font = (isCom ? 'italic ' : '') + font(part.cls === 'tok-kw' ? 600 : 500, size, MONO);
            ctx.fillStyle = (part.cls && synColors[part.cls]) || C.text;
            ctx.fillText(part.text, cx, ly);
            cx += part.w;
          }
        }
        y += sliceH;
        cursor += take;
      }
      space(22);
    }

    function drawMathBlock(el, baseX, maxW) {
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var formula = mathTextOf(el);
      if (!formula) return;

      var size = 30, lh = 52, padY = 22, padX = 24;
      var runs = [{ text: formula, s: { size: size, lh: lh, weight: 500, italic: true, family: SERIF, color: C.text } }];
      ctx.font = 'italic ' + font(500, size, SERIF);
      var lines = layout(runs, Math.max(160, mw - padX * 2));
      var h = lines.length * lh + padY * 2;
      need(h);
      paintDecorBand(y, h);

      var top = y;
      ctx.save();
      roundRectPath(ctx, bx, top, mw, h, 10);
      ctx.fillStyle = C.elev;
      ctx.fill();
      ctx.strokeStyle = C.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      y += padY;
      drawRichRuns(runs, { x: bx + padX, maxW: mw - padX * 2, size: size, lh: lh, align: 'center', family: SERIF });
      y = Math.max(y + padY, top + h);
      space(20);
    }

    function drawCallout(el, baseX, maxW) {
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var type = (el.getAttribute('data-callout') || 'note').toLowerCase();
      var sty = calloutPalette[type] || calloutPalette.note;
      var lblEl = el.querySelector && el.querySelector('.md-callout-label');
      var labelText = (lblEl ? lblEl.textContent : sty.label).trim() || sty.label;
      var bodyEl = el.querySelector && el.querySelector('.md-callout-body');

      // 至少保证标题 + 1 行正文留在同页
      need(LH * 2 + 24);
      decorStack.push({ x: bx, w: mw, barColor: sty.bar, bg: sty.bg, barW: 5 });

      // 顶部内留白
      paintDecorBand(y, 14);
      y += 14;

      // 标题行（矢量图标 + 加粗标签）
      var titleH = 44;
      need(titleH);
      paintDecorBand(y, titleH);
      drawCalloutIcon(ctx, type, bx + 32, y + titleH / 2, sty.bar);
      ctx.font = font(700, 26, SANS);
      ctx.fillStyle = sty.bar;
      ctx.fillText(labelText, bx + 54, y + Math.max(0, (titleH - 26) / 2));
      y += titleH + 6;

      if (bodyEl) {
        drawBlocks(bodyEl, bx + 24, Math.max(200, mw - 42));
      }

      // 底部内留白
      paintDecorBand(y, 8);
      y += 8;
      decorStack.pop();
      space(22);
    }

    function drawFootnotes(el, baseX, maxW) {
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var items = el.querySelectorAll ? el.querySelectorAll('.md-footnote, li') : [];
      if (!items.length) return;

      space(12);
      need(48);
      ctx.fillStyle = C.border;
      ctx.fillRect(bx, y, mw, 1.5);
      y += 18;
      ctx.font = font(600, 21, SANS);
      ctx.fillStyle = C.text3;
      ctx.fillText('脚注', bx, y);
      y += 34;

      var fSize = 23, fLh = 38;
      for (var i = 0; i < items.length; i++) {
        var li = items[i];
        var body = (li.querySelector && li.querySelector('.md-footnote-body')) || li;
        need(fLh);
        var before = y;
        ctx.font = font(600, fSize, MONO);
        ctx.fillStyle = C.accent;
        ctx.fillText('[' + (i + 1) + ']', bx, before + Math.max(0, (fLh - fSize) / 2));
        drawRich(body, { x: bx + 48, maxW: mw - 48, size: fSize, lh: fLh, color: C.text2 });
        space(6);
      }
      space(12);
    }

    function drawImage(el, baseX, maxW) {
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var src = el.getAttribute('src') || '';
      var im = imgMap[src];
      var maxImgH = Math.min(MAX_H - PAD * 3, 2400);
      var drawW = mw, h = 200;
      if (im && im.complete && im.naturalWidth && im.naturalHeight) {
        h = Math.round(im.naturalHeight * mw / im.naturalWidth);
        if (h > maxImgH) {
          h = maxImgH;
          drawW = Math.max(120, Math.round(im.naturalWidth * h / im.naturalHeight));
        }
      }
      var drawX = bx + Math.round((mw - drawW) / 2);
      need(h + 28);
      paintDecorBand(y, h + 16);
      ctx.save();
      roundRectPath(ctx, drawX, y, drawW, h, 10);
      ctx.fillStyle = C.soft;
      ctx.fill();
      var drewOk = false;
      if (im && im.complete && im.naturalWidth) {
        try {
          ctx.save();
          roundRectPath(ctx, drawX, y, drawW, h, 10);
          ctx.clip();
          ctx.drawImage(im, drawX, y, drawW, h);
          ctx.restore();
          drewOk = true;
        } catch (e) {
          drewOk = false;
        }
      }
      if (!drewOk) {
        ctx.font = font(500, 22, SANS);
        ctx.fillStyle = C.text3;
        ctx.textAlign = 'center';
        ctx.fillText('（图片见原文）', bx + mw / 2, y + h / 2 - 11);
        ctx.textAlign = 'left';
      }
      ctx.strokeStyle = C.border;
      ctx.lineWidth = 1;
      roundRectPath(ctx, drawX, y, drawW, h, 10);
      ctx.stroke();
      ctx.restore();
      y += h + 28;
    }

    function drawBlockNode(n, baseX, maxW) {
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var tag = n.tagName;

      if (tag === 'P') {
        drawRichOrImages(n, { x: bx, maxW: mw, justify: true });
        space(20);
      } else if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6') {
        var sizes = { H1: 47, H2: 40, H3: 35, H4: 31, H5: 28, H6: 26 };
        var s = sizes[tag];
        var hLh = Math.round(s * 1.58);
        // 避免标题孤悬在页尾
        need(hLh + LH + 20);
        drawRich(n, { x: bx, maxW: mw, size: s, lh: hLh, weight: 600, color: tag === 'H5' || tag === 'H6' ? C.text2 : C.text });
        space(15);
      } else if (n.classList && n.classList.contains('md-callout')) {
        drawCallout(n, bx, mw);
      } else if (n.classList && n.classList.contains('md-math-block')) {
        drawMathBlock(n, bx, mw);
      } else if (n.classList && n.classList.contains('md-footnotes')) {
        drawFootnotes(n, bx, mw);
      } else if (tag === 'BLOCKQUOTE') {
        // 使用 decorStack 逐行绘制左侧边条与底色，彻底修复跨页引用丢边条 Bug
        decorStack.push({ x: bx, w: mw, barColor: C.accent, bg: null, barW: 4 });
        drawBlocks(n, bx + 26, Math.max(180, mw - 34));
        decorStack.pop();
        space(18);
      } else if (tag === 'UL' || tag === 'OL') {
        drawList(n, tag === 'OL', bx, mw, 0);
        space(16);
      } else if (tag === 'TABLE') {
        drawTable(n, bx, mw);
      } else if (tag === 'PRE') {
        drawCode(n, bx, mw);
      } else if (n.classList && (n.classList.contains('md-pre-bar') || n.classList.contains('ee-h-anchor'))) {
        return;
      } else if (tag === 'IMG') {
        drawImage(n, bx, mw);
      } else if (tag === 'HR') {
        need(42);
        paintDecorBand(y, 42);
        ctx.fillStyle = C.border;
        ctx.fillRect(bx, y + 20, mw, 2);
        y += 42;
      } else if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'SPAN') {
        drawBlocks(n, bx, mw);
      }
    }

    function drawBlocks(node, baseX, maxW) {
      var bx = baseX != null ? baseX : PAD;
      var mw = maxW != null ? maxW : CW;
      var kids = node.childNodes;
      for (var i = 0; i < kids.length; i++) {
        var n = kids[i];
        if (n.nodeType === 3) {
          var t = n.nodeValue.trim();
          if (t) {
            drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: t }] },
                     { x: bx, maxW: mw, justify: true });
          }
          continue;
        }
        if (n.nodeType !== 1) continue;
        drawBlockNode(n, bx, mw);
      }
    }

    return {
      renderDocument: function (opt) {
        newPage();

        // 杂志感顶部小抬头
        ctx.fillStyle = C.accent;
        ctx.font = font(600, 18, SANS);
        ctx.fillText('EVER ETERNITY', PAD, y - 14);
        y += 24;

        var title = String(opt.title || '');
        if (title) {
          drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: title }] },
                   { size: 50, lh: 72, weight: 600 });
        }
        var sub = String(opt.subtitle || '');
        if (sub) {
          drawRich({ nodeType: 1, childNodes: [{ nodeType: 3, nodeValue: sub }] },
                   { size: 24, lh: 40, weight: 400, color: C.text2, family: SANS });
        }
        need(34);
        ctx.fillStyle = C.accent;
        ctx.fillRect(PAD, y, 80, 4);
        y += 34;

        drawBlocks(opt.body, PAD, CW);

        var footer = String(opt.footer || '');
        var showQr = opt.qr !== false;
        var qrGrid = showQr ? QR.encode(opt.url || location.href) : null;
        space(36);
        if (qrGrid) {
          need(136);
          var qn = qrGrid.length;
          var cell = Math.max(2, Math.floor(104 / qn));
          var quiet = Math.max(10, cell * 4);
          var qPx = cell * qn;
          var qBox = qPx + quiet * 2;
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
              if (qrGrid[qrR][qrC]) ctx.fillRect(qx + quiet + qrC * cell, qy + quiet + qrR * cell, cell, cell);
            }
          }
          var oldY = y;
          var textMaxW = Math.max(160, qx - PAD - 20);
          if (footer) {
            ctx.fillStyle = C.text2;
            ctx.font = font(500, 22, SANS);
            var ft = footer;
            while (ctx.measureText(ft).width > textMaxW && ft.length > 1) ft = ft.slice(0, -1);
            if (ft !== footer) ft = ft.slice(0, -1) + '…';
            ctx.fillText(ft, PAD, qy + 22);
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

        /* 裁掉每张末尾空白 + 精致杂志内框线 + 多张右下角页码（01 / 03） */
        var totalP = pages.length;
        return pages.map(function (srcCanvas, idx) {
          var hOut = pageH[idx] + (totalP > 1 ? 34 : 10);
          var out = document.createElement('canvas');
          out.width = W;
          out.height = hOut;
          var octx = out.getContext('2d');
          octx.fillStyle = C.bg;
          octx.fillRect(0, 0, W, hOut);
          octx.drawImage(srcCanvas, 0, 0, W, pageH[idx], 0, 0, W, pageH[idx]);
          // 立即释放巨型工作画布显存（每张 750x7200 约 21MB）
          srcCanvas.width = 0;
          srcCanvas.height = 0;

          octx.save();
          octx.strokeStyle = C.border;
          octx.lineWidth = 1.5;
          roundRectPath(octx, 20, 20, W - 40, hOut - 40, 18);
          octx.stroke();
          octx.restore();

          if (totalP > 1) {
            octx.fillStyle = C.text3;
            octx.font = font(500, 19, MONO);
            octx.textAlign = 'right';
            octx.textBaseline = 'bottom';
            var pNum = String(idx + 1).padStart(2, '0');
            var pTot = String(totalP).padStart(2, '0');
            octx.fillText(pNum + ' / ' + pTot, W - PAD, hOut - 30);
          }
          return out;
        });
      }
    };
  }

  /* ---------- 入口 ---------- */
  function make(o) {
    var opt = o || {};
    var root = opt.body;
    if (!root) return Promise.reject(new Error('没有正文'));

    var isDark = String(opt.theme) === 'dark';
    var C = THEMES[isDark ? 'dark' : 'light'];
    var palId = opt.palette || (document.documentElement.getAttribute('data-palette') || 'warm');
    if (PALETTES[palId]) {
      C = PALETTES[palId][isDark ? 'dark' : 'light'];
    }

    var imgs = root.querySelectorAll('img');
    var imgMap = Object.create(null);
    var loads = [];
    for (var i = 0; i < imgs.length; i++) {
      (function (el) {
        var src = el.getAttribute('src') || '';
        if (!src || imgMap[src]) return;
        var im = new Image();
        im.crossOrigin = 'anonymous';
        imgMap[src] = im;
        loads.push(new Promise(function (res) {
          var done = false;
          var finish = function () { if (!done) { done = true; clearTimeout(t); res(); } };
          var t = setTimeout(finish, 8000);
          im.onload = finish;
          im.onerror = finish;
          im.src = src;
        }));
      })(imgs[i]);
    }

    return Promise.all(loads).then(function () {
      var renderer = createRenderer(C, isDark, imgMap);
      return renderer.renderDocument(opt);
    });
  }

  /* ---------- 极简 ZIP 打包（store，不压缩，UTF-8 文件名 + CRC32） ---------- */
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
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameB.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameB, 30);
      parts.push(lh, data);

      var ch = new Uint8Array(46 + nameB.length);
      var cv2 = new DataView(ch.buffer);
      cv2.setUint32(0, 0x02014b50, true);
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
      cv2.setUint32(42, offset, true);
      ch.set(nameB, 46);
      central.push(ch);

      offset += lh.length + data.length;
    });

    var cdSize = central.reduce(function (s, c) { return s + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    return new Blob(parts.concat(central, [eocd]), { type: 'application/zip' });
  }

  /* ---------- 结果浮层：手机长按保存，电脑上右键 / 复制 / 下载 ---------- */
  function safeName(s) {
    return String(s || '文章').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60);
  }

  var activeCleanup = null;

  function show(canvases, title, onClose, makeOpts) {
    if (activeCleanup) {
      activeCleanup(true);
      activeCleanup = null;
    }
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
    var blobs = [], dataUrls = [], objectUrls = [];
    var renderSeq = 0;
    var closed = false;
    var prevFocus = document.activeElement;
    var canCopyImg = !!(navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined');

    function revokeObjectUrls(urls) {
      for (var i = 0; i < urls.length; i++) {
        if (urls[i] && urls[i].indexOf('blob:') === 0) {
          try { URL.revokeObjectURL(urls[i]); } catch (e) {}
        }
      }
    }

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
                      '" data-pal="' + k + '" aria-pressed="' + (k === palette ? 'true' : 'false') +
                      '"><i class="li-dot li-dot-' + k + '"></i>' + PALETTES[k].label + '</button>';
             }).join('') +
      '    </div>' +
      '    <div class="li-toggles">' +
      '      <div class="li-seg" id="li-theme-seg" role="group" aria-label="明暗模式">' +
      '        <span class="li-seg-thumb" aria-hidden="true"></span>' +
      '        <button type="button" data-theme="light">白天</button>' +
      '        <button type="button" data-theme="dark">黑夜</button>' +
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
    document.body.classList.add('lb-open');
    void overlay.offsetWidth;
    requestAnimationFrame(function () {
      if (!closed) {
        overlay.classList.add('is-open');
        syncSegThumb();
        var closeBtn = overlay.querySelector('[data-act="close"]');
        if (closeBtn) closeBtn.focus();
      }
    });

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
      clearTimeout(showMsg._t);
      clearTimeout(showMsg._ht);
      msg.textContent = text;
      msg.hidden = false;
      msg.classList.remove('is-closing');
      void msg.offsetWidth;
      requestAnimationFrame(function () { msg.classList.add('is-open'); });
      showMsg._t = setTimeout(function () {
        msg.classList.remove('is-open');
        msg.classList.add('is-closing');
        showMsg._ht = setTimeout(function () {
          msg.hidden = true;
          msg.classList.remove('is-closing');
        }, 220);
      }, 3200);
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

    function syncSegThumb() {
      var thumb = themeSeg && themeSeg.querySelector('.li-seg-thumb');
      var active = themeSeg && themeSeg.querySelector('button.on');
      if (!thumb || !active) return;
      thumb.style.width = active.offsetWidth + 'px';
      thumb.style.transform = 'translate3d(' + active.offsetLeft + 'px, 0, 0)';
    }

    function onResize() {
      syncSegThumb();
    }

    function close(immediate) {
      if (closed) return;
      closed = true;
      renderSeq++;
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      if (activeCleanup === close) activeCleanup = null;
      if (!document.querySelector('.ee-cmdk-backdrop.is-open, .ee-kbd-backdrop.is-open, .ee-toc-sheet-backdrop.is-open, .img-lightbox.is-open, .ee-quote-modal')) {
        document.body.classList.remove('lb-open');
      }
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try { prevFocus.focus(); } catch (e) {}
      }
      prevFocus = null;
      var urlsToRevoke = objectUrls.slice();
      objectUrls = [];
      if (immediate) {
        revokeObjectUrls(urlsToRevoke);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        return;
      }
      overlay.classList.remove('is-open');
      overlay.classList.add('is-closing');
      setTimeout(function () {
        revokeObjectUrls(urlsToRevoke);
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (onClose) onClose();
      }, 220);
    }
    activeCleanup = close;

    function onKey(e) {
      if (e.defaultPrevented) return;
      if (document.querySelector('.ee-cmdk-backdrop.is-open, .ee-kbd-backdrop.is-open')) return;
      if (e.key === 'Tab') {
        var focusables = Array.prototype.slice.call(
          overlay.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter(function (el) { return !el.hidden && el.offsetParent !== null; });
        if (focusables.length) {
          var first = focusables[0], last = focusables[focusables.length - 1];
          if (e.shiftKey && (document.activeElement === first || !overlay.contains(document.activeElement))) {
            e.preventDefault(); last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault(); first.focus();
          }
        }
        return;
      }
      var tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close(false);
      } else if (!showAllMode && dataUrls.length > 1) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); switchPage(activePage - 1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); switchPage(activePage + 1); }
      }
    }

    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(false); });
    overlay.querySelector('[data-act="close"]').addEventListener('click', function () { close(false); });
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize, { passive: true });

    function syncControls() {
      if (themeSeg) {
        Array.prototype.forEach.call(themeSeg.querySelectorAll('button[data-theme]'), function (b) {
          var isOn = b.getAttribute('data-theme') === theme;
          b.classList.toggle('on', isOn);
          b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
        });
        syncSegThumb();
        requestAnimationFrame(syncSegThumb);
      }
      qrBtn.textContent = withQr ? '二维码 · 开' : '二维码 · 关';
      qrBtn.classList.toggle('on', withQr);
      qrBtn.setAttribute('aria-pressed', withQr ? 'true' : 'false');
      if (palBar) {
        Array.prototype.forEach.call(palBar.querySelectorAll('.li-pal-chip'), function (b) {
          var isOn = b.getAttribute('data-pal') === palette;
          b.classList.toggle('on', isOn);
          b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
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

      if (total > 1) {
        pager.hidden = false;
        pgTabs.innerHTML = dataUrls.map(function (_, idx) {
          var on = !showAllMode && idx === activePage;
          return '<button type="button" class="li-pg-tab' + (on ? ' on' : '') +
                 '" data-idx="' + idx + '" aria-pressed="' + (on ? 'true' : 'false') +
                 '">第 ' + (idx + 1) + ' 张</button>';
        }).join('');
        pgAllBtn.classList.toggle('on', showAllMode);
        pgAllBtn.setAttribute('aria-pressed', showAllMode ? 'true' : 'false');
        pager.querySelector('[data-pg="prev"]').disabled = showAllMode || activePage === 0;
        pager.querySelector('[data-pg="next"]').disabled = showAllMode || activePage === total - 1;
        // 移动端横向 tab 自动滚动到当前选中页
        var onTab = pgTabs.querySelector('.li-pg-tab.on');
        if (onTab && onTab.scrollIntoView) {
          try { onTab.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (e) {}
        }
      } else {
        pager.hidden = true;
      }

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

    function render(list, animateSwap, seq) {
      var localBlobs = new Array(list.length);
      var localUrls = new Array(list.length);
      var jobs = list.map(function (c, i) {
        return new Promise(function (resolve) {
          var finish = function (blob) {
            if (blob) {
              localBlobs[i] = blob;
              try { localUrls[i] = URL.createObjectURL(blob); } catch (e) { localUrls[i] = c.toDataURL('image/png'); }
            } else {
              try { localUrls[i] = c.toDataURL('image/png'); } catch (e) { localUrls[i] = ''; }
            }
            c.width = 0;
            c.height = 0;
            resolve();
          };
          if (c.toBlob) {
            c.toBlob(function (blob) { finish(blob); }, 'image/png');
          } else {
            finish(null);
          }
        });
      });

      return Promise.all(jobs).then(function () {
        if (closed || (seq != null && seq !== renderSeq)) {
          revokeObjectUrls(localUrls);
          return;
        }
        var oldUrls = objectUrls.slice();
        blobs = localBlobs;
        dataUrls = localUrls;
        objectUrls = localUrls.slice();
        setTimeout(function () { revokeObjectUrls(oldUrls); }, 600);
        overlay.querySelector('.li-count').textContent = '共 ' + list.length + ' 张';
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
            if (e && e.name === 'AbortError') return;
            showMsg('系统分享未完成（' + (e && e.name ? e.name : '不支持') + '），可长按图片保存。');
          });
        };
      });
    }

    function remake(nextTheme, nextPal, nextQr) {
      if (!makeOpts || !makeOpts.body || closed) return;
      var mySeq = ++renderSeq;
      theme = nextTheme;
      palette = nextPal;
      withQr = nextQr;
      syncControls();
      stage.classList.add('is-busy');
      busyBadge.hidden = false;
      void busyBadge.offsetWidth;
      requestAnimationFrame(function () { busyBadge.classList.add('is-open'); });

      var opts = {};
      for (var k in makeOpts) opts[k] = makeOpts[k];
      opts.theme = nextTheme;
      opts.palette = nextPal;
      opts.qr = nextQr;

      make(opts).then(function (list) {
        if (closed || mySeq !== renderSeq) return;
        return render(list, true, mySeq);
      }).catch(function (err) {
        if (closed || mySeq !== renderSeq) return;
        showMsg('重绘失败：' + (err && err.message ? err.message : '未知错误'));
      }).then(function () {
        if (mySeq === renderSeq) {
          stage.classList.remove('is-busy');
          busyBadge.classList.remove('is-open');
          setTimeout(function () {
            if (mySeq === renderSeq && !stage.classList.contains('is-busy')) busyBadge.hidden = true;
          }, 180);
        }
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
    render(canvases, false, renderSeq);
  }

  window.LongImage = { make: make, show: show, MAX_H: MAX_H };
})();
