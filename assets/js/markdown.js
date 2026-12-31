/* ==========================================================================
   markdown.js — 零依赖双端 Markdown 渲染引擎（浏览器 window.MD + Node module.exports）
   支持：标题 / 粗体 / 斜体 / 删除线 / 行内代码 / 语法高亮代码块 / 链接 / 图片
        引用 / GitHub Callouts / 有序无序嵌套列表 / 任务列表 / 分隔线 / 表格
        脚注 / LaTeX 数学公式（自托管按需懒加载 KaTeX）/ 裸网址自动链接 / 转义字符
   用法：MD.render('## 标题\n正文')  →  HTML 字符串
        MD.renderMath(rootEl)       →  Promise（无公式零网络请求，有公式懒加载 KaTeX）
   ========================================================================== */
(function (factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined' && window) {
    window.MD = api;
  } else if (typeof self !== 'undefined' && self) {
    self.MD = api;
  }
})(function () {
  'use strict';

  /* 在浏览器脚本加载阶段捕获自身 URL，用于准确解析 /p/ 子目录或 <base> 下的 KaTeX 路径 */
  var SELF_SCRIPT_SRC = '';
  if (typeof document !== 'undefined' && document && document.currentScript && document.currentScript.src) {
    SELF_SCRIPT_SRC = String(document.currentScript.src);
  }

  /* ---------- HTML 转义 ---------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* ---------- 安全 URL 校验（抗混淆白名单） ----------
     拦截 javascript: / vbscript: / data: / blob: / file: / 协议相对 // / 反斜杠 /\ /
     控制字符 / HTML 实体编码（&#58; / &#x3a; / &colon; / 缺分号变体 / 双重编码）绕过。
     放行 http:// / https:// / 可选 mailto: / 站内相对路径 / #锚点 / ?查询串。 */
  function decodeEntitiesForProbe(s) {
    var prev, cur = s, guard = 0;
    while (guard++ < 8) {
      prev = cur;
      cur = cur
        .replace(/&#x0*([0-9a-f]+);?/gi, function (_, hex) {
          var cp = parseInt(hex, 16);
          return (cp > 0 && cp <= 0x10ffff) ? String.fromCodePoint(cp) : '';
        })
        .replace(/&#0*([0-9]+);?/g, function (_, dec) {
          var cp = parseInt(dec, 10);
          return (cp > 0 && cp <= 0x10ffff) ? String.fromCodePoint(cp) : '';
        })
        .replace(/&colon;?/gi, ':')
        .replace(/&tab;?/gi, '\t')
        .replace(/&newline;?/gi, '\n')
        .replace(/&amp;?/gi, '&');
      if (cur === prev) break;
    }
    return cur;
  }

  function safeUrl(raw, opts) {
    var allowMailto = !(opts && opts.allowMailto === false);
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';

    // 原始字符串内不允许夹杂 ASCII 控制字符（防止 java\nscript: / java\tscript: 等绕过）
    if (/[\u0000-\u001f\u007f]/.test(s)) return '';

    // 实体解码后剥离空白、控制字符、零宽字符再做协议探测
    var decoded = decodeEntitiesForProbe(s)
      .replace(/[\u0000-\u0020\u007f\u00a0\u200b-\u200f\u2028-\u202f\ufeff]+/g, '');
    if (!decoded) return '';

    var pctDecoded = decoded;
    try { pctDecoded = decodeURIComponent(decoded); } catch (e) { /* keep decoded */ }
    var probe = pctDecoded.replace(/[\u0000-\u0020\u007f]+/g, '');

    // 拒绝协议相对路径 //evil.com 以及浏览器会归一为协议相对的 /\evil.com、\\evil.com
    if (/^[/\\]{2}/.test(decoded) || /^[/\\]{2}/.test(probe) || /^\\/.test(decoded) || /^\\/.test(probe)) {
      return '';
    }

    // 显式站内锚点 / 查询串（要求原始字符串本身即以 # 或 ? 开头，拒绝 &#35; / &#63; 实体伪装）
    if (decoded.charAt(0) === '#' || decoded.charAt(0) === '?') {
      return s.charAt(0) === decoded.charAt(0) ? s : '';
    }

    // 显式根相对路径 (/path) 或点相对路径 (./path, ../path)
    if (/^\/(?!\/|\\)/.test(decoded) || /^\.\.?\//.test(decoded)) return s;

    // 检查首个路径分隔符之前是否存在协议冒号
    var headDec = decoded.split(/[/?#]/)[0];
    var headPct = probe.split(/[/?#]/)[0];
    if (headDec.indexOf(':') >= 0 || headPct.indexOf(':') >= 0) {
      var m = decoded.match(/^([a-z][a-z0-9+.-]*):/i);
      if (!m) return '';
      var proto = m[1].toLowerCase();
      if (proto === 'http' || proto === 'https') {
        return /^https?:\/\//i.test(decoded) ? s : '';
      }
      if (allowMailto && proto === 'mailto') {
        return /^mailto:[^\s]+$/i.test(decoded) ? s : '';
      }
      return '';
    }

    // 无协议普通相对路径（如 assets/img/post/foo.webp）
    return s;
  }

  /* ---------- 零依赖轻量语法高亮器 ----------
     单遍扫描源码，逐片段经 esc() 后包一层 <span class="tok-*">。
     不变量：输出 HTML 的纯文本内容（textContent）与原始源码 100% 逐字符一致，
     确保一键复制拿到原样代码，且绝对不存在 XSS 或二次替换污染。 */
  function makeSet(words) {
    var map = Object.create(null);
    var arr = words.split(' ');
    for (var i = 0; i < arr.length; i++) {
      if (arr[i]) map[arr[i]] = true;
    }
    return map;
  }

  var LANG_ALIAS = Object.assign(Object.create(null), {
    js: 'js', javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
    ts: 'ts', typescript: 'ts', tsx: 'ts',
    py: 'py', python: 'py',
    html: 'html', htm: 'html', xml: 'xml', svg: 'xml',
    css: 'css', scss: 'css', less: 'css',
    json: 'json', jsonc: 'json',
    bash: 'bash', sh: 'bash', shell: 'bash', zsh: 'bash', ps1: 'bash', powershell: 'bash',
    sql: 'sql',
    c: 'c', h: 'c',
    cpp: 'cpp', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
    go: 'go', golang: 'go',
    rust: 'rust', rs: 'rust',
    md: 'md', markdown: 'md',
    tex: 'tex', latex: 'tex'
  });

  var CLIKE_CFG = Object.assign(Object.create(null), {
    js: {
      line: '//', block: true, backtick: true, single: true, decorator: true,
      kw: makeSet('async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield')
    },
    ts: {
      line: '//', block: true, backtick: true, single: true, decorator: true,
      kw: makeSet('abstract any as async await boolean break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let module namespace never new null number object of override private protected public readonly require return set static string super switch symbol this throw true try type typeof undefined unique unknown var void while with yield')
    },
    py: {
      line: '#', block: false, triple: true, single: true, decorator: true,
      kw: makeSet('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case')
    },
    bash: {
      line: '#', block: false, backtick: true, single: true, shellVar: true,
      kw: makeSet('if then else elif fi for while until do done case esac in function select time local export readonly declare unset return exit break continue shift trap eval exec source true false echo printf cd ls cp mv rm mkdir grep sed awk curl wget git npm node python pip sudo chmod chown')
    },
    sql: {
      line: '--', block: true, single: true, ci: true,
      kw: makeSet('select from where join inner left right full outer cross on as and or not in is null like ilike between exists case when then else end group by order asc desc having limit offset union all distinct insert into values update set delete create alter drop table index view trigger primary foreign key references default unique check constraint begin commit rollback transaction with recursive union')
    },
    c: {
      line: '//', block: true, single: true, preproc: true,
      kw: makeSet('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Bool _Complex _Imaginary NULL true false')
    },
    cpp: {
      line: '//', block: true, single: true, preproc: true,
      kw: makeSet('alignas alignof auto bool break case catch char char8_t char16_t char32_t class concept const consteval constexpr constinit continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while override final std')
    },
    go: {
      line: '//', block: true, backtick: true, single: true,
      kw: makeSet('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 string bool byte rune error any')
    },
    rust: {
      line: '//', block: true, single: false, rustChar: true, rustAttr: true,
      kw: makeSet('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Some None Ok Err')
    }
  });

  function tok(cls, raw) {
    return '<span class="tok-' + cls + '">' + esc(raw) + '</span>';
  }

  function highlightMarkup(code) {
    var out = '';
    var i = 0, n = code.length;
    while (i < n) {
      if (code.slice(i, i + 4) === '<!--') {
        var endC = code.indexOf('-->', i + 4);
        var cEnd = endC < 0 ? n : endC + 3;
        out += tok('com', code.slice(i, cEnd));
        i = cEnd;
        continue;
      }
      if (code.charAt(i) === '<') {
        var dm = code.slice(i).match(/^<!DOCTYPE\b[^>]*>/i);
        if (dm) {
          out += tok('kw', dm[0]);
          i += dm[0].length;
          continue;
        }
        var tm = code.slice(i).match(/^<(\/?)([A-Za-z][\w:-]*)/);
        if (tm) {
          out += tok('op', '<' + tm[1]) + tok('tag', tm[2]);
          i += tm[0].length;
          // 扫描标签内属性直到 '>'
          while (i < n) {
            var ch = code.charAt(i);
            if (ch === '>') {
              out += tok('op', '>');
              i++;
              break;
            }
            if (ch === '/' && code.charAt(i + 1) === '>') {
              out += tok('op', '/>');
              i += 2;
              break;
            }
            if (/\s/.test(ch)) {
              var ws = i;
              while (i < n && /\s/.test(code.charAt(i))) i++;
              out += esc(code.slice(ws, i));
              continue;
            }
            if (ch === '=') {
              out += tok('op', '=');
              i++;
              continue;
            }
            if (ch === '"' || ch === "'") {
              var q = ch, sq = i;
              i++;
              while (i < n && code.charAt(i) !== q) i++;
              if (i < n) i++;
              out += tok('str', code.slice(sq, i));
              continue;
            }
            var am = code.slice(i).match(/^[A-Za-z_:@][\w:.-]*/);
            if (am) {
              out += tok('attr', am[0]);
              i += am[0].length;
              continue;
            }
            out += esc(ch);
            i++;
          }
          continue;
        }
      }
      var nextLt = code.indexOf('<', i + 1);
      var chunkEnd = nextLt < 0 ? n : nextLt;
      out += esc(code.slice(i, chunkEnd));
      i = chunkEnd;
    }
    return out;
  }

  function highlightCSS(code) {
    var out = '';
    var i = 0, n = code.length;
    var depth = 0;
    while (i < n) {
      var ch = code.charAt(i);
      // 块注释
      if (ch === '/' && code.charAt(i + 1) === '*') {
        var ce = code.indexOf('*/', i + 2);
        var end = ce < 0 ? n : ce + 2;
        out += tok('com', code.slice(i, end));
        i = end;
        continue;
      }
      // SCSS/Less 行注释
      if (ch === '/' && code.charAt(i + 1) === '/') {
        var nl = code.indexOf('\n', i + 2);
        var eol = nl < 0 ? n : nl;
        out += tok('com', code.slice(i, eol));
        i = eol;
        continue;
      }
      // 字符串
      if (ch === '"' || ch === "'") {
        var q = ch, s0 = i;
        i++;
        while (i < n && code.charAt(i) !== q) {
          if (code.charAt(i) === '\\' && i + 1 < n) i++;
          i++;
        }
        if (i < n) i++;
        out += tok('str', code.slice(s0, i));
        continue;
      }
      // @rule
      if (ch === '@') {
        var atM = code.slice(i).match(/^@[A-Za-z_-][\w-]*/);
        if (atM) {
          out += tok('kw', atM[0]);
          i += atM[0].length;
          continue;
        }
      }
      // !important
      if (ch === '!') {
        var impM = code.slice(i).match(/^!important\b/i);
        if (impM) {
          out += tok('kw', impM[0]);
          i += impM[0].length;
          continue;
        }
      }
      // Hex 颜色（仅在规则块内作为数字/颜色，在块外是 #id 选择器）
      if (ch === '#') {
        if (depth > 0) {
          var hexM = code.slice(i).match(/^#[0-9a-fA-F]{3,8}\b/);
          if (hexM) {
            out += tok('num', hexM[0]);
            i += hexM[0].length;
            continue;
          }
        } else {
          var idM = code.slice(i).match(/^#[A-Za-z_-][\w-]*/);
          if (idM) {
            out += tok('tag', idM[0]);
            i += idM[0].length;
            continue;
          }
        }
      }
      // 块外类选择器
      if (ch === '.' && depth === 0) {
        var clsM = code.slice(i).match(/^\.[A-Za-z_-][\w-]*/);
        if (clsM) {
          out += tok('tag', clsM[0]);
          i += clsM[0].length;
          continue;
        }
      }
      // CSS 自定义属性 --foo
      if (ch === '-' && code.charAt(i + 1) === '-') {
        var varM = code.slice(i).match(/^--[A-Za-z0-9_-]+/);
        if (varM) {
          out += tok('attr', varM[0]);
          i += varM[0].length;
          continue;
        }
      }
      // 数值 + 单位
      if (/\d/.test(ch) || (ch === '.' && /\d/.test(code.charAt(i + 1)))) {
        var numM = code.slice(i).match(/^(?:\d+(?:\.\d+)?|\.\d+)(?:%|px|em|rem|vh|vw|vmin|vmax|ch|ex|s|ms|deg|rad|turn|fr)?\b/i);
        if (numM) {
          out += tok('num', numM[0]);
          i += numM[0].length;
          continue;
        }
      }
      // 标识符：函数 / 属性名 / 标签选择器
      if (/[A-Za-z_-]/.test(ch)) {
        var idf = code.slice(i).match(/^[A-Za-z_-][\w-]*/);
        if (idf) {
          var word = idf[0];
          var after = code.slice(i + word.length);
          if (after.charAt(0) === '(') {
            out += tok('fn', word);
          } else if (depth > 0 && /^\s*:(?!:)/.test(after)) {
            out += tok('attr', word);
          } else if (depth === 0) {
            out += tok('tag', word);
          } else {
            out += esc(word);
          }
          i += word.length;
          continue;
        }
      }
      if (ch === '{') { depth++; out += tok('op', ch); i++; continue; }
      if (ch === '}') { if (depth > 0) depth--; out += tok('op', ch); i++; continue; }
      if (':;,>+~'.indexOf(ch) >= 0) { out += tok('op', ch); i++; continue; }
      out += esc(ch);
      i++;
    }
    return out;
  }

  function highlightJSON(code) {
    var out = '';
    var i = 0, n = code.length;
    while (i < n) {
      var ch = code.charAt(i);
      if (ch === '/' && code.charAt(i + 1) === '/') {
        var nl = code.indexOf('\n', i + 2);
        var eol = nl < 0 ? n : nl;
        out += tok('com', code.slice(i, eol));
        i = eol;
        continue;
      }
      if (ch === '/' && code.charAt(i + 1) === '*') {
        var ce = code.indexOf('*/', i + 2);
        var end = ce < 0 ? n : ce + 2;
        out += tok('com', code.slice(i, end));
        i = end;
        continue;
      }
      if (ch === '"') {
        var s0 = i;
        i++;
        while (i < n && code.charAt(i) !== '"') {
          if (code.charAt(i) === '\\' && i + 1 < n) i++;
          i++;
        }
        if (i < n) i++;
        var raw = code.slice(s0, i);
        var rest = code.slice(i);
        var isKey = /^\s*:/.test(rest);
        out += tok(isKey ? 'attr' : 'str', raw);
        continue;
      }
      var numM = code.slice(i).match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (numM) {
        out += tok('num', numM[0]);
        i += numM[0].length;
        continue;
      }
      var kwM = code.slice(i).match(/^(?:true|false|null)\b/);
      if (kwM) {
        out += tok('kw', kwM[0]);
        i += kwM[0].length;
        continue;
      }
      if ('{}[]:,'.indexOf(ch) >= 0) {
        out += tok('op', ch);
        i++;
        continue;
      }
      out += esc(ch);
      i++;
    }
    return out;
  }

  function highlightTeX(code) {
    var out = '';
    var i = 0, n = code.length;
    while (i < n) {
      var ch = code.charAt(i);
      if (ch === '%') {
        var nl = code.indexOf('\n', i);
        var eol = nl < 0 ? n : nl;
        out += tok('com', code.slice(i, eol));
        i = eol;
        continue;
      }
      if (ch === '\\') {
        var cm = code.slice(i).match(/^\\(?:[A-Za-z]+|[\s\S])/);
        if (cm) {
          out += tok('kw', cm[0]);
          i += cm[0].length;
          continue;
        }
      }
      if (ch === '$') {
        var d = code.charAt(i + 1) === '$' ? '$$' : '$';
        out += tok('str', d);
        i += d.length;
        continue;
      }
      if (/\d/.test(ch)) {
        var nm = code.slice(i).match(/^\d+(?:\.\d+)?/);
        out += tok('num', nm[0]);
        i += nm[0].length;
        continue;
      }
      if ('{}[]^_&'.indexOf(ch) >= 0) {
        out += tok('op', ch);
        i++;
        continue;
      }
      out += esc(ch);
      i++;
    }
    return out;
  }

  function highlightMarkdown(code) {
    var lines = code.split('\n');
    return lines.map(function (ln) {
      if (/^\s*#{1,6}\s/.test(ln)) return tok('kw', ln);
      if (/^\s*>/.test(ln)) return tok('com', ln);
      if (/^\s*(`{3,}|~{3,})/.test(ln)) return tok('tag', ln);
      var out = '', i = 0, n = ln.length;
      while (i < n) {
        var ch = ln.charAt(i);
        if (ch === '`') {
          var end = ln.indexOf('`', i + 1);
          if (end > i) {
            out += tok('str', ln.slice(i, end + 1));
            i = end + 1;
            continue;
          }
        }
        if (ch === '*' && ln.charAt(i + 1) === '*') {
          var bend = ln.indexOf('**', i + 2);
          if (bend > i + 1) {
            out += tok('kw', ln.slice(i, bend + 2));
            i = bend + 2;
            continue;
          }
        }
        var lm = ln.slice(i).match(/^!?\[[^\]]*\]\([^)]*\)/);
        if (lm) {
          out += tok('attr', lm[0]);
          i += lm[0].length;
          continue;
        }
        out += esc(ch);
        i++;
      }
      return out;
    }).join('\n');
  }

  function highlightCLike(code, cfg) {
    var out = '';
    var i = 0, n = code.length;
    var plainBuf = '';

    function flushPlain() {
      if (plainBuf) {
        out += esc(plainBuf);
        plainBuf = '';
      }
    }

    while (i < n) {
      var ch = code.charAt(i);
      var ch2 = code.slice(i, i + 2);

      // 行注释
      if (cfg.line && code.slice(i, i + cfg.line.length) === cfg.line) {
        flushPlain();
        var nl = code.indexOf('\n', i + cfg.line.length);
        var eol = nl < 0 ? n : nl;
        out += tok('com', code.slice(i, eol));
        i = eol;
        continue;
      }
      // 块注释 /* ... */
      if (cfg.block && ch2 === '/*') {
        flushPlain();
        var ce = code.indexOf('*/', i + 2);
        var cEnd = ce < 0 ? n : ce + 2;
        out += tok('com', code.slice(i, cEnd));
        i = cEnd;
        continue;
      }
      // C/C++ 预处理指令 (#include, #define...)
      if (cfg.preproc && ch === '#' && (i === 0 || /(?:^|\n)[ \t]*$/.test(code.slice(Math.max(0, i - 24), i)))) {
        flushPlain();
        var pm = code.slice(i).match(/^#[ \t]*[A-Za-z_]\w*/);
        if (pm) {
          out += tok('attr', pm[0]);
          i += pm[0].length;
          continue;
        }
      }
      // Rust 属性 #[...] / #![...]
      if (cfg.rustAttr && ch === '#' && (code.charAt(i + 1) === '[' || code.slice(i, i + 2) === '#!')) {
        var rm = code.slice(i).match(/^#!?\[[^\]]*\]/);
        if (rm) {
          flushPlain();
          out += tok('attr', rm[0]);
          i += rm[0].length;
          continue;
        }
      }
      // 装饰器 @decorator
      if (cfg.decorator && ch === '@') {
        var dm = code.slice(i).match(/^@[A-Za-z_][\w.]*/);
        if (dm) {
          flushPlain();
          out += tok('attr', dm[0]);
          i += dm[0].length;
          continue;
        }
      }
      // Shell 变量 $VAR / ${VAR}
      if (cfg.shellVar && ch === '$') {
        var vm = code.slice(i).match(/^\$(?:\{[^}\n]+\}|[A-Za-z_]\w*|[0-9@#?*!$-])/);
        if (vm) {
          flushPlain();
          out += tok('attr', vm[0]);
          i += vm[0].length;
          continue;
        }
      }
      // Python 三引号字符串
      if (cfg.triple && (code.slice(i, i + 3) === '"""' || code.slice(i, i + 3) === "'''")) {
        flushPlain();
        var tq = code.slice(i, i + 3);
        var tEnd = i + 3;
        while (tEnd < n && code.slice(tEnd, tEnd + 3) !== tq) {
          if (code.charAt(tEnd) === '\\' && tEnd + 1 < n) tEnd++;
          tEnd++;
        }
        tEnd = tEnd < n ? tEnd + 3 : n;
        out += tok('str', code.slice(i, tEnd));
        i = tEnd;
        continue;
      }
      // 字符串 ("...", '...', `...`)
      if (ch === '"' || (cfg.single && ch === "'") || (cfg.backtick && ch === '`')) {
        flushPlain();
        var q = ch, s0 = i;
        i++;
        while (i < n && code.charAt(i) !== q) {
          if (code.charAt(i) === '\\' && i + 1 < n) i++;
          else if (q !== '`' && code.charAt(i) === '\n') break;
          i++;
        }
        if (i < n && code.charAt(i) === q) i++;
        out += tok('str', code.slice(s0, i));
        continue;
      }
      // Rust 字符字面量 ('a', '\n') vs 生命周期 ('a)
      if (cfg.rustChar && ch === "'") {
        var rc = code.slice(i).match(/^'(?:\\.|[^'\\\n])'/);
        if (rc) {
          flushPlain();
          out += tok('str', rc[0]);
          i += rc[0].length;
          continue;
        }
        var lt = code.slice(i).match(/^'[A-Za-z_]\w*/);
        if (lt) {
          flushPlain();
          out += tok('attr', lt[0]);
          i += lt[0].length;
          continue;
        }
      }
      // 数字字面量
      if (/\d/.test(ch)) {
        var numM = code.slice(i).match(/^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?[\d_]+)?)(?:[uif](?:8|16|32|64|128|size)|[nLuUfF])?/);
        if (numM) {
          flushPlain();
          out += tok('num', numM[0]);
          i += numM[0].length;
          continue;
        }
      }
      // 标识符：关键字 / 函数调用 / 普通词
      if (/[A-Za-z_$]/.test(ch)) {
        var idM = code.slice(i).match(/^[A-Za-z_$][\w$]*/);
        var w = idM[0];
        var key = cfg.ci ? w.toLowerCase() : w;
        var nextChar = code.slice(i + w.length).replace(/^[ \t]*/, '').charAt(0);
        if (cfg.kw[key]) {
          flushPlain();
          out += tok('kw', w);
        } else if (nextChar === '(' || (cfg.rustAttr && nextChar === '!')) {
          flushPlain();
          out += tok('fn', w);
        } else {
          plainBuf += w;
        }
        i += w.length;
        continue;
      }
      // 运算符
      if ('=+-*/%<>!&|^~?:'.indexOf(ch) >= 0) {
        var opM = code.slice(i).match(/^(?:===|!==|>>>|<<=|>>=|=>|->|::|&&|\|\||\?\?|\*\*|<=|>=|==|!=|\+=|-=|\*=|\/=|%=|[=+-/*%<>!&|^~?:])/);
        if (opM) {
          flushPlain();
          out += tok('op', opM[0]);
          i += opM[0].length;
          continue;
        }
      }

      plainBuf += ch;
      i++;
    }
    flushPlain();
    return out;
  }

  function highlightCode(code, lang) {
    var raw = String(code == null ? '' : code);
    var norm = LANG_ALIAS[String(lang || '').trim().toLowerCase()] || '';
    if (!norm) return esc(raw);
    if (norm === 'html' || norm === 'xml') return highlightMarkup(raw);
    if (norm === 'css') return highlightCSS(raw);
    if (norm === 'json') return highlightJSON(raw);
    if (norm === 'tex') return highlightTeX(raw);
    if (norm === 'md') return highlightMarkdown(raw);
    if (CLIKE_CFG[norm]) return highlightCLike(raw, CLIKE_CFG[norm]);
    return esc(raw);
  }

  /* ---------- GitHub Callouts 定义 ---------- */
  var CALLOUT_LABELS = {
    note: '注记',
    tip: '提示',
    important: '重要',
    warning: '注意',
    caution: '警示'
  };

  var CALLOUT_ICONS = {
    note: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    tip: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/></svg>',
    important: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
    warning: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    caution: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>'
  };

  /* ---------- 行内 LaTeX 数学扫描（支持 $...$、\(...\) 及行内 \[...\]，抗货币误伤） ----------
     规则：
     1. 必须先于转义、粗斜体与 HTML 转义执行，保护公式内的 _、*、\、<、>、&、'。
     2. 开 $ 前不能是 [A-Za-z0-9@#%$`\]，后不能是空白 / $ / % / 换行。
     3. 闭 $ 前不能是空白 / $ / \，后不能是数字 [0-9] / $ / # / % / @。
     4. 不跨行（单行内闭合，绝不跨越空行；多行公式用 $$...$$ 或 \[...\]）。
     5. 跳过裸 http(s):// URL，防止 URL 中的 $ 或 \(...\) 被误切为公式。
     确保 "$100"、"$5 and $10"、"$5-$10"、"价格 $5 到 $10"、
     "$23,500（加 $7,500）"、"@#$%^&*#$%^^" 零误报。 */
  function extractInlineMath(s, hold) {
    if (s.indexOf('$') < 0 && s.indexOf('\\(') < 0 && s.indexOf('\\[') < 0) return s;
    var out = '';
    var i = 0, n = s.length;
    while (i < n) {
      // 跳过裸 http(s):// URL，防止 URL 查询参数中的 $ 或 \(...\) 被误切为行内公式
      if ((s.charAt(i) === 'h' || s.charAt(i) === 'H') && /^https?:\/\//i.test(s.slice(i, i + 8))) {
        var uEnd = i;
        while (uEnd < n && !/[\s<>"'\u0000\u3000-\u303f\uff00-\uffef]/.test(s.charAt(uEnd))) uEnd++;
        out += s.slice(i, uEnd);
        i = uEnd;
        continue;
      }
      // 保护转义反斜杠 \\ 与 \$，避免 \\( 或 \\[ 误触发公式
      if (s.charAt(i) === '\\' && (s.charAt(i + 1) === '\\' || s.charAt(i + 1) === '$')) {
        out += s.slice(i, i + 2);
        i += 2;
        continue;
      }
      // 行内标准 LaTeX：\( ... \) 与行内 \[ ... \]
      if (s.charAt(i) === '\\' && (s.charAt(i + 1) === '(' || s.charAt(i + 1) === '[')) {
        var closeCh = s.charAt(i + 1) === '(' ? ')' : ']';
        var openDel = '\\' + s.charAt(i + 1);
        var closeDel = '\\' + closeCh;
        var k = i + 2;
        var foundDel = -1;
        while (k < n) {
          var ck = s.charAt(k);
          if (ck === '\u0000' || (closeCh === ')' && ck === '\n')) break;
          if (ck === '\\' && k + 1 < n) {
            if (s.charAt(k + 1) === closeCh) {
              foundDel = k;
              break;
            }
            k += 2;
            continue;
          }
          k++;
        }
        if (foundDel > i + 2) {
          var delTex = s.slice(i + 2, foundDel).trim();
          if (delTex) {
            var escDelTex = esc(delTex);
            out += hold(
              '<span class="md-math md-math-inline" data-math="' + escDelTex + '">$' + escDelTex + '$</span>',
              openDel + delTex + closeDel
            );
            i = foundDel + 2;
            continue;
          }
        }
        out += openDel;
        i += 2;
        continue;
      }
      if (s.charAt(i) !== '$') {
        out += s.charAt(i);
        i++;
        continue;
      }
      // 跳过连续 $$
      if (s.charAt(i + 1) === '$') {
        out += '$$';
        i += 2;
        continue;
      }
      var prev = i > 0 ? s.charAt(i - 1) : '';
      var next = s.charAt(i + 1);
      if (!next || /\s/.test(next) || next === '$' || next === '%' || next === '\u0000' ||
          (prev && /[A-Za-z0-9@#%$`\\]/.test(prev))) {
        out += '$';
        i++;
        continue;
      }
      // 向右寻找同行内的合法闭合 $
      var j = i + 1;
      var found = -1;
      while (j < n) {
        var c = s.charAt(j);
        if (c === '\n' || c === '\u0000') break;
        if (c === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (c === '$') {
          var beforeClose = s.charAt(j - 1);
          var afterClose = s.charAt(j + 1);
          if (j > i + 1 && !/\s/.test(beforeClose) && beforeClose !== '$' &&
              !(afterClose && /[0-9$#%@]/.test(afterClose))) {
            found = j;
            break;
          }
          // 此 $ 不能闭合（例如后面紧跟数字，如 "$5 and $10" 中的第二处 $），继续或终止
          if (afterClose && /[0-9]/.test(afterClose)) break;
        }
        j++;
      }
      if (found > i + 1) {
        var tex = s.slice(i + 1, found);
        var escTex = esc(tex);
        out += hold(
          '<span class="md-math md-math-inline" data-math="' + escTex + '">$' + escTex + '$</span>',
          '$' + tex + '$'
        );
        i = found + 1;
      } else {
        out += '$';
        i++;
      }
    }
    return out;
  }

  /* ---------- 支持平衡括号的 Markdown 链接/图片扫描 ---------- */
  function parseLinksAndImages(s, hold, isImage, formatLabel, resolveRaw) {
    var out = '';
    var i = 0, n = s.length;
    while (i < n) {
      if (isImage) {
        if (s.charAt(i) !== '!' || s.charAt(i + 1) !== '[') {
          out += s.charAt(i);
          i++;
          continue;
        }
      } else {
        if (s.charAt(i) !== '[') {
          out += s.charAt(i);
          i++;
          continue;
        }
        // 不误吃脚注 [^id]
        if (s.charAt(i + 1) === '^') {
          out += s.charAt(i);
          i++;
          continue;
        }
      }

      var bracketStart = isImage ? i + 1 : i;
      var k = bracketStart + 1;
      var bDepth = 1;
      while (k < n && bDepth > 0) {
        var ch = s.charAt(k);
        if (ch === '\n') break;
        if (ch === '\\' && k + 1 < n) { k += 2; continue; }
        if (ch === '[') bDepth++;
        else if (ch === ']') bDepth--;
        k++;
      }
      if (bDepth !== 0 || s.charAt(k) !== '(') {
        out += s.charAt(i);
        i++;
        continue;
      }
      var label = s.slice(bracketStart + 1, k - 1);
      // 扫描 URL（支持嵌套平衡圆括号，如 Wikipedia 链接）
      var uStart = k + 1;
      var u = uStart;
      var pDepth = 1;
      while (u < n && pDepth > 0) {
        var uc = s.charAt(u);
        if (uc === '\n') break;
        if (uc === '\\' && u + 1 < n) { u += 2; continue; }
        if (uc === '(') pDepth++;
        else if (uc === ')') pDepth--;
        u++;
      }
      if (pDepth !== 0) {
        out += s.charAt(i);
        i++;
        continue;
      }
      var rawDest = s.slice(uStart, u - 1).trim();
      // 支持可选 title: (url "title")
      var urlPart = rawDest;
      var titlePart = '';
      var tm = rawDest.match(/^(\S+)\s+(?:"([^"]*)"|'([^']*)')$/);
      if (tm) {
        urlPart = tm[1];
        titlePart = tm[2] != null ? tm[2] : (tm[3] || '');
      }
      // 剥离 <url> 尖括号写法
      if (urlPart.charAt(0) === '<' && urlPart.charAt(urlPart.length - 1) === '>') {
        urlPart = urlPart.slice(1, -1);
      }
      // 还原链接目标、alt、title 中可能出现的占位符（如转义字符 \_/\( 或行内公式/代码），
      // 防止 safeUrl 误拒合法转义 URL，并彻底阻断 HTML 属性内占位符展开导致的属性逃逸
      var plainUrl = resolveRaw ? resolveRaw(urlPart) : urlPart;
      var plainTitle = titlePart ? (resolveRaw ? resolveRaw(titlePart) : titlePart) : '';
      // 图片/链接 URL 中不允许含未转义空白
      if (!plainUrl || /\s/.test(plainUrl)) {
        out += s.charAt(i);
        i++;
        continue;
      }

      if (isImage) {
        var plainAlt = resolveRaw ? resolveRaw(label) : label;
        var safeSrc = safeUrl(plainUrl, { allowMailto: false });
        if (!safeSrc) {
          out += hold(esc(plainAlt), plainAlt);
        } else {
          out += hold(
            '<img class="md-img" src="' + esc(safeSrc) + '" alt="' + esc(plainAlt) + '"' +
            (plainTitle ? ' title="' + esc(plainTitle) + '"' : '') +
            ' loading="lazy">',
            plainAlt
          );
        }
      } else {
        var safeHref = safeUrl(plainUrl, { allowMailto: true });
        var labelHtml = formatLabel ? formatLabel(label) : esc(label);
        var plainLabel = resolveRaw ? resolveRaw(label) : label;
        if (!safeHref) {
          out += hold(labelHtml, plainLabel);
        } else {
          var isExternal = /^https?:\/\//i.test(safeHref);
          out += hold(
            '<a href="' + esc(safeHref) + '"' +
            (plainTitle ? ' title="' + esc(plainTitle) + '"' : '') +
            (isExternal ? ' target="_blank" rel="noopener noreferrer"' : '') +
            '>' + labelHtml + '</a>',
            plainLabel
          );
        }
      }
      i = u;
    }
    return out;
  }

  /* ---------- 裸网址自动变链接（运行于 esc() 之前，避免吞掉 &gt; / &quot;） ----------
     严格限定 TLD 右边界与排除 CJK 汉字，防止 write.config.js / math.cos 被误切，
     支持双段国别域（如 rvd.gov.hk / bbc.co.uk），且不把紧跟其后的中文正文吞进 URL。 */
  var BARE_URL_RE = /(https?:\/\/|www\.)[^\s<>"'\u0000\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]+|(?:[0-9a-z][0-9a-z-]*\.)+(?:com|cn|net|org|io|dev|me|app|ai|co|cc|tv|info|top|xyz|edu|gov|club|site|blog|wiki|art)(?:\.[a-z]{2})?(?=$|[\s/?#<>"'.,;:!?)\]}，。；：！？、）】》」』\u3400-\u4dbf\u4e00-\u9fff])(?:\/[^\s<>"'\u0000\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]*)?/gi;

  function trimBalancedUrl(raw) {
    var url = raw;
    // 先剥离末尾英文与中文标点（不提前剥 ASCII ')' 和 ']'，交给下面的平衡括号逻辑处理）
    url = url.replace(/[.,;:!?'"）】》」』，。；：！？、]+$/, '');
    // 平衡括号：如果末尾有 ')' 且右括号多于左括号，逐个剥回正文
    while (url.charAt(url.length - 1) === ')') {
      var opens = (url.match(/\(/g) || []).length;
      var closes = (url.match(/\)/g) || []).length;
      if (closes > opens) {
        url = url.slice(0, -1).replace(/[.,;:!?'"）】》」』，。；：！？、]+$/, '');
      } else {
        break;
      }
    }
    while (url.charAt(url.length - 1) === ']') {
      var bo = (url.match(/\[/g) || []).length;
      var bc = (url.match(/\]/g) || []).length;
      if (bc > bo) url = url.slice(0, -1).replace(/[.,;:!?'"）】》」』，。；：！？、]+$/, '');
      else break;
    }
    return url;
  }

  function autoLinkBareUrls(s, hold) {
    return s.replace(BARE_URL_RE, function (whole, protoPrefix, offset, full) {
      // 裸域名（无 http/www 前缀）不能紧跟在 @、/、.、_ 或字母数字之后，避免误伤邮箱 user@example.com
      if (!protoPrefix && offset > 0) {
        var prev = full.charAt(offset - 1);
        if (/[@/._A-Za-z0-9]/.test(prev)) return whole;
      }
      // 忽略明显被省略号截断的残缺展示路径（如 foo.com/bar...）
      if (/\.\.\.$/.test(whole)) return whole;
      var url = trimBalancedUrl(whole);
      if (!url) return whole;
      var tail = whole.slice(url.length);
      var href = /^https?:\/\//i.test(url) ? url : 'https://' + url;
      var safe = safeUrl(href, { allowMailto: false });
      if (!safe) return whole;
      return hold(
        '<a href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer">' +
        esc(url) + '</a>',
        url
      ) + tail;
    });
  }

  /* ---------- 行内元素解析（接收原始未转义文本） ---------- */
  function formatSimpleEmphasis(escaped) {
    var s = escaped;
    // 删除线 ~~text~~
    s = s.replace(/~~(\S(?:[^\n]*?\S)?)~~/g, function (m, inner) {
      if (inner.indexOf('~~') >= 0) return m;
      return '<del>' + inner + '</del>';
    });
    // 粗体 **text**（允许内部嵌套斜体，如 **对照（*原文*）读**）
    s = s.replace(/\*\*([^\n]*?)\*\*/g, function (m, inner) {
      return inner ? '<strong>' + inner + '</strong>' : m;
    });
    // 斜体 *text*（避免误伤 **）
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    return s;
  }

  function inline(rawText, ctx) {
    var store = [];
    function hold(html, raw) {
      store.push({ html: html, raw: raw != null ? String(raw) : '' });
      return '\u0000H' + (store.length - 1) + '\u0000';
    }
    function resolveRaw(str) {
      var res = String(str == null ? '' : str);
      var g = 0;
      while (res.indexOf('\u0000') >= 0 && g++ < 8) {
        res = res.replace(/\u0000H(\d+)\u0000/g, function (_, idx) {
          var item = store[Number(idx)];
          return item ? item.raw : '';
        });
      }
      return res;
    }

    // 清除输入中可能存在的 NUL 字节，确保占位符绝不被伪造
    var s = String(rawText == null ? '' : rawText).replace(/\u0000/g, '');

    // 1. 行内代码（支持单反引号 `code` 与多反引号 ``code with ` tick``）
    s = s.replace(/(`+)([^\n]*?)\1/g, function (m, ticks, code) {
      if (!code) return m;
      var c = code;
      if (c.length >= 2 && c.charAt(0) === ' ' && c.charAt(c.length - 1) === ' ' && /\S/.test(c)) {
        c = c.slice(1, -1);
      }
      return hold('<code>' + esc(c) + '</code>', c);
    });

    // 2. 行内 LaTeX 公式 $...$（先于转义与粗斜体，保护公式内的 _、*、\、<、>）
    s = extractInlineMath(s, hold);

    // 3. 反斜杠转义 ASCII 标点（如 \*、\_、\~、\$、\[、\\ 等）
    s = s.replace(/\\([\\`*_{}\[\]()#+\-.!|~$^<>])/g, function (_, ch) {
      return hold(esc(ch), ch);
    });

    // 4. 图片 ![alt](src)
    s = parseLinksAndImages(s, hold, true, null, resolveRaw);

    // 5. 链接 [text](url)（支持链接文字里嵌套粗体/斜体/删除线/图片/行内代码）
    s = parseLinksAndImages(s, hold, false, function (label) {
      return formatSimpleEmphasis(esc(label));
    }, resolveRaw);

    // 6. 脚注引用 [^id]（仅当文中有对应定义时生效）
    if (ctx && ctx.fnDefs) {
      s = s.replace(/\[\^([^\s\]]+)\]/g, function (m, id) {
        if (!Object.prototype.hasOwnProperty.call(ctx.fnDefs, id)) return m;
        var num = ctx.fnNums[id];
        if (!num) {
          ctx.fnOrder.push(id);
          num = ctx.fnOrder.length;
          ctx.fnNums[id] = num;
          ctx.fnRefs[id] = [];
        }
        var refIdx = ctx.fnRefs[id].length + 1;
        var refId = 'fnref-' + num + (refIdx > 1 ? '-' + refIdx : '');
        ctx.fnRefs[id].push(refId);
        return hold(
          '<sup class="md-fn-ref" id="' + refId + '">' +
          '<a href="#fn-' + num + '" data-fn="' + num + '" aria-label="脚注 ' + num + '">[' + num + ']</a></sup>',
          '[' + num + ']'
        );
      });
    }

    // 7. 裸网址自动变链接（在 esc() 之前执行，避免误吞 &gt; / &quot;）
    s = autoLinkBareUrls(s, hold);

    // 8. 其余文本统一 HTML 转义（占位符不含敏感字符，原样保留）
    s = esc(s);

    // 9. 删除线 / 粗体 / 斜体
    s = formatSimpleEmphasis(s);

    // 10. 还原占位符（循环还原以支持链接内嵌代码/图片占位符）
    var guard = 0;
    while (s.indexOf('\u0000') >= 0 && guard++ < 8) {
      s = s.replace(/\u0000H(\d+)\u0000/g, function (_, idx) {
        var item = store[Number(idx)];
        return item ? item.html : '';
      });
    }

    return s;
  }

  /* ---------- 表格工具（正确处理单元格内的 `a | b`、$a | b$、货币 $5 | $10 与 \| 转义） ---------- */
  function splitCells(line) {
    var s = String(line).trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    // 仅剥离末尾未转义的管道符
    if (s.length > 0 && s.charAt(s.length - 1) === '|') {
      var bs = 0;
      for (var b = s.length - 2; b >= 0 && s.charAt(b) === '\\'; b--) bs++;
      if (bs % 2 === 0) s = s.slice(0, -1);
    }
    var cells = [];
    var cur = '';
    var inCode = 0;   // 当前行内代码反引号长度，0 表示不在代码内
    var mathEnd = -1; // 当前合法行内公式的闭合 $ 索引，-1 表示不在公式内
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\\' && inCode === 0 && i + 1 < s.length) {
        var next = s.charAt(i + 1);
        if (next === '|' && mathEnd < 0) {
          cur += '|';
          i++;
          continue;
        }
        // 表格单元格内的 \( ... \) 或 \[ ... \] 公式：保护内部的绝对值/条件概率管道符 |
        if (mathEnd < 0 && (next === '(' || next === '[')) {
          var tClose = next === '(' ? ')' : ']';
          var tj = i + 2;
          while (tj < s.length) {
            if (s.charAt(tj) === '\\' && tj + 1 < s.length) {
              if (s.charAt(tj + 1) === tClose) { mathEnd = tj + 1; break; }
              tj += 2;
              continue;
            }
            tj++;
          }
        }
        cur += ch + next;
        i++;
        if (mathEnd >= 0 && i >= mathEnd) mathEnd = -1;
        continue;
      }
      if (ch === '`') {
        var ticks = 1;
        while (i + ticks < s.length && s.charAt(i + ticks) === '`') ticks++;
        if (inCode === 0) inCode = ticks;
        else if (inCode === ticks) inCode = 0;
        cur += s.slice(i, i + ticks);
        i += ticks - 1;
        continue;
      }
      if (ch === '$' && inCode === 0) {
        if (mathEnd >= 0) {
          if (i === mathEnd) mathEnd = -1;
          cur += ch;
          continue;
        }
        // 与 extractInlineMath 一致的开闭边界判定，防止 | $5 | $10 | 吞并列分隔符
        var prevC = i > 0 ? s.charAt(i - 1) : '';
        var nextC = s.charAt(i + 1);
        if (nextC && !/\s/.test(nextC) && nextC !== '$' && nextC !== '%' &&
            !(prevC && /[A-Za-z0-9@#%$`\\]/.test(prevC))) {
          var j = i + 1;
          while (j < s.length) {
            var cj = s.charAt(j);
            if (cj === '\\' && j + 1 < s.length) { j += 2; continue; }
            if (cj === '$') {
              var beforeJ = s.charAt(j - 1);
              var afterJ = s.charAt(j + 1);
              if (j > i + 1 && !/\s/.test(beforeJ) && beforeJ !== '$' &&
                  !(afterJ && /[0-9$#%@]/.test(afterJ))) {
                mathEnd = j;
                break;
              }
              if (afterJ && /[0-9]/.test(afterJ)) break;
            }
            j++;
          }
        }
        cur += ch;
        continue;
      }
      if (ch === '|' && inCode === 0 && mathEnd < 0) {
        cells.push(cur.trim());
        cur = '';
        continue;
      }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  }

  function isSepRow(line) {
    if (String(line).indexOf('|') < 0) return false;
    var cells = splitCells(line);
    return cells.length > 0 &&
           cells.every(function (c) { return /^:?-{3,}:?$/.test(c); });
  }

  function alignOf(spec, def) {
    var left = spec.charAt(0) === ':';
    var right = spec.charAt(spec.length - 1) === ':';
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return def || '';
  }

  /* ---------- 块级辅助工具 ---------- */
  function isBlank(l) { return /^\s*$/.test(l); }

  function indentOf(line) {
    var col = 0;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === ' ') col++;
      else if (ch === '\t') col += 4 - (col % 4);
      else break;
    }
    return col;
  }

  function stripIndent(line, cols) {
    var col = 0, i = 0;
    while (i < line.length && col < cols) {
      var ch = line.charAt(i);
      if (ch === ' ') { col++; i++; }
      else if (ch === '\t') { col += 4 - (col % 4); i++; }
      else break;
    }
    return line.slice(i);
  }

  function isFenceStart(line) {
    return line.match(/^([ \t]*)(`{3,}|~{3,})(.*)$/);
  }

  function isHrLine(line) {
    return /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line);
  }

  function isListLine(line) {
    if (isHrLine(line)) return false;
    return /^[ \t]*(?:[-*+]|\d+\.)[ \t]+/.test(line);
  }

  /* 检查第 k 行是否是合法的块级公式 $$...$$ 或 \[...\]（单行或后续有闭合定界符） */
  function matchBlockMath(lines, k) {
    var line = lines[k];
    var isBracket = /^\s*\\\[/.test(line);
    if (!isBracket && !/^\s*\$\$/.test(line)) return null;

    if (isBracket) {
      // 单行 \[expr\]
      var singleB = line.match(/^\s*\\\[(.+?)\\\]\s*$/);
      if (singleB && singleB[1].trim() && singleB[1].indexOf('\\]') < 0) {
        return { tex: singleB[1].trim(), end: k };
      }
      // 多行 \[\n...\n\]
      var firstB = line.replace(/^\s*\\\[/, '');
      var bufB = [];
      if (firstB.trim()) bufB.push(firstB.trim());
      for (var jb = k + 1; jb < lines.length; jb++) {
        var closeB = lines[jb].match(/^(.*?)\\\]\s*$/);
        if (closeB) {
          if (closeB[1].trim()) bufB.push(closeB[1].replace(/\s+$/, ''));
          var texB = bufB.join('\n').trim();
          if (!texB) return null;
          return { tex: texB, end: jb };
        }
        bufB.push(lines[jb]);
      }
      return null;
    }

    // 单行 $$expr$$
    var single = line.match(/^\s*\$\$(.+?)\$\$\s*$/);
    if (single && single[1].trim() && single[1].indexOf('$$') < 0) {
      return { tex: single[1].trim(), end: k };
    }
    // 多行 $$\n...\n$$
    var firstRest = line.replace(/^\s*\$\$/, '');
    var buf = [];
    if (firstRest.trim()) buf.push(firstRest.trim());
    for (var j = k + 1; j < lines.length; j++) {
      var closeM = lines[j].match(/^(.*?)\$\$\s*$/);
      if (closeM) {
        if (closeM[1].trim()) buf.push(closeM[1].replace(/\s+$/, ''));
        var tex = buf.join('\n').trim();
        if (!tex) return null;
        return { tex: tex, end: j };
      }
      buf.push(lines[j]);
    }
    return null;
  }

  /* 顶层预扫描：剥离脚注定义 [^id]: content（跳过代码块与块级公式） */
  function extractFootnoteDefs(lines) {
    var defs = Object.create(null);
    var kept = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];

      // 跳过围栏代码块
      var fm = isFenceStart(line);
      if (fm) {
        kept.push(line);
        var fenceChar = fm[2].charAt(0);
        var fenceLen = fm[2].length;
        var closeRe = new RegExp('^[ \\t]*' + fenceChar + '{' + fenceLen + ',}\\s*$');
        i++;
        while (i < lines.length) {
          kept.push(lines[i]);
          if (closeRe.test(lines[i])) { i++; break; }
          i++;
        }
        continue;
      }

      // 跳过块级公式
      var mm = matchBlockMath(lines, i);
      if (mm) {
        for (var mIdx = i; mIdx <= mm.end; mIdx++) kept.push(lines[mIdx]);
        i = mm.end + 1;
        continue;
      }

      // 匹配脚注定义 [^id]: ...
      var fnM = line.match(/^\[\^([^\s\]]+)\]:[ \t]*(.*)$/);
      if (fnM) {
        var id = fnM[1];
        var buf = [];
        if (fnM[2]) buf.push(fnM[2]);
        i++;
        while (i < lines.length) {
          if (isBlank(lines[i])) {
            var j = i;
            while (j < lines.length && isBlank(lines[j])) j++;
            if (j < lines.length && /^(?:  |\t)/.test(lines[j])) {
              buf.push('');
              i = j;
              continue;
            }
            break;
          }
          if (/^(?:  |\t)/.test(lines[i])) {
            buf.push(lines[i].replace(/^(?: {2,4}|\t)/, ''));
            i++;
            continue;
          }
          break;
        }
        defs[id] = buf.join('\n').trim();
        continue;
      }

      kept.push(line);
      i++;
    }
    return { lines: kept, defs: defs };
  }

  /* ---------- 块级递归渲染 ---------- */
  function renderBlocks(lines, ctx) {
    var out = [];
    var i = 0;

    function isTableStart(k) {
      return k + 1 < lines.length &&
             !isBlank(lines[k]) &&
             lines[k].indexOf('|') >= 0 &&
             isSepRow(lines[k + 1]) &&
             splitCells(lines[k]).length === splitCells(lines[k + 1]).length;
    }

    function isBlockStart(k) {
      var l = lines[k];
      return isBlank(l) ||
             !!isFenceStart(l) ||
             !!matchBlockMath(lines, k) ||
             /^(#{1,6})\s+/.test(l) ||
             /^\s*>/.test(l) ||
             isHrLine(l) ||
             isListLine(l);
    }

    while (i < lines.length) {
      var line = lines[i];

      if (isBlank(line)) { i++; continue; }

      /* ---- 围栏代码块（支持 ``` / ~~~ 及语言高亮） ---- */
      var fm = isFenceStart(line);
      if (fm) {
        var fIndent = indentOf(fm[1]);
        var fChar = fm[2].charAt(0);
        var fLen = fm[2].length;
        var closeRe = new RegExp('^[ \\t]*' + fChar + '{' + fLen + ',}\\s*$');
        var rawInfo = (fm[3] || '').trim();
        var lang = rawInfo ? rawInfo.split(/\s+/)[0] : '';
        var codeBuf = [];
        i++;
        while (i < lines.length && !closeRe.test(lines[i])) {
          codeBuf.push(fIndent > 0 ? stripIndent(lines[i], fIndent) : lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        var rawCode = codeBuf.join('\n');
        var safeLangCls = lang.toLowerCase().replace(/[^a-z0-9_+-]/g, '');
        out.push(
          '<pre class="md-pre"' + (lang ? ' data-lang="' + esc(lang) + '"' : '') + '>' +
          '<code' + (safeLangCls ? ' class="language-' + esc(safeLangCls) + '"' : '') + '>' +
          highlightCode(rawCode, lang) + '</code></pre>'
        );
        continue;
      }

      /* ---- 块级 LaTeX 公式 $$...$$ ---- */
      var mm = matchBlockMath(lines, i);
      if (mm) {
        var escTex = esc(mm.tex);
        out.push(
          '<div class="md-math md-math-block" data-math="' + escTex + '">$$' +
          escTex + '$$</div>'
        );
        i = mm.end + 1;
        continue;
      }

      /* ---- 分隔线 ---- */
      if (isHrLine(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      /* ---- 标题 ---- */
      var h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) {
        var lv = h[1].length;
        var hText = h[2].trim().replace(/\s+#+\s*$/, '');
        out.push('<h' + lv + '>' + inline(hText, ctx) + '</h' + lv + '>');
        i++;
        continue;
      }

      /* ---- 引用 & GitHub Callouts / Admonitions ---- */
      if (/^\s*>/.test(line)) {
        var bq = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          bq.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        var callM = bq.length ? bq[0].match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+(.*))?$/i) : null;
        if (callM) {
          var cType = callM[1].toLowerCase();
          var customLbl = (callM[2] || '').trim();
          var lblHtml = customLbl ? inline(customLbl, ctx) : CALLOUT_LABELS[cType];
          var bodyLines = bq.slice(1);
          var hasBody = bodyLines.some(function (l) { return !isBlank(l); });
          var bodyHtml = hasBody ? renderBlocks(bodyLines, ctx) : '';
          out.push(
            '<div class="md-callout md-callout-' + cType + '" data-callout="' + cType + '" role="note">' +
            '<div class="md-callout-title">' +
            '<span class="md-callout-icon" aria-hidden="true">' + CALLOUT_ICONS[cType] + '</span>' +
            '<span class="md-callout-label">' + lblHtml + '</span>' +
            '</div>' +
            (bodyHtml ? '<div class="md-callout-body">' + bodyHtml + '</div>' : '') +
            '</div>'
          );
        } else {
          var innerBq = renderBlocks(bq, ctx);
          out.push('<blockquote>' + (innerBq || '<p></p>') + '</blockquote>');
        }
        continue;
      }

      /* ---- 列表（有序 / 无序 / 松列表 / 续行 / 嵌套列表 / 任务列表） ---- */
      var ulMatch = !isHrLine(line) && line.match(/^([ \t]*)[-*+][ \t]+(.*)$/);
      var olMatch = line.match(/^([ \t]*)(\d+)\.[ \t]+(.*)$/);
      if (ulMatch || olMatch) {
        var ordered = !!olMatch;
        var baseIndent = indentOf(ordered ? olMatch[1] : ulMatch[1]);
        var items = [];
        var cur = null;
        var startNum = null;
        var hasTask = false;

        var flushItem = function () {
          if (cur !== null) {
            items.push(cur);
            cur = null;
          }
        };

        while (i < lines.length) {
          var raw = lines[i];

          // 空行：向前看，判定松列表 / 嵌套块空行 / 列表结束
          if (isBlank(raw)) {
            var j = i;
            while (j < lines.length && isBlank(lines[j])) j++;
            if (j >= lines.length) break;
            var nx = lines[j];
            var nxIndent = indentOf(nx);
            var nxSibling = ordered
              ? (nxIndent <= baseIndent + 1 && /^[ \t]*\d+\.[ \t]+/.test(nx))
              : (nxIndent <= baseIndent + 1 && !isHrLine(nx) && /^[ \t]*[-*+][ \t]+/.test(nx));
            if (nxSibling) {
              i = j;
              continue;
            }
            if (cur !== null && nxIndent > baseIndent) {
              if (cur.subLines.length > 0 || isListLine(nx) || !!isFenceStart(nx) || /^\s*(?:>|\$\$|\\\[|#{1,6}\s)/.test(nx)) {
                cur.subLines.push('');
                i = j;
                continue;
              }
              if (!isBlockStart(j)) {
                i = j;
                continue;
              }
            }
            break;
          }

          var rawIndent = indentOf(raw);

          // 同级列表项
          if (rawIndent <= baseIndent + 1) {
            var m = ordered
              ? raw.match(/^[ \t]*(\d+)\.[ \t]+(.*)$/)
              : (!isHrLine(raw) ? raw.match(/^[ \t]*[-*+][ \t]+(.*)$/) : null);
            if (m) {
              flushItem();
              if (ordered && startNum === null) startNum = parseInt(m[1], 10);
              var rest = ordered ? m[2] : m[1];
              var taskState = null;
              if (!ordered) {
                var tm = rest.match(/^\[([ xX])\](?:[ \t]+(.*)|$)/);
                if (tm) {
                  taskState = tm[1].toLowerCase() === 'x' ? 'done' : 'todo';
                  rest = tm[2] || '';
                  hasTask = true;
                }
              }
              cur = { textLines: [rest], subLines: [], task: taskState };
              i++;
              continue;
            }
            break;
          }

          // 更深缩进：嵌套列表 / 嵌套块 / 缩进续行
          if (cur !== null && rawIndent > baseIndent) {
            if (cur.subLines.length > 0 || isListLine(raw) || !!isFenceStart(raw) || /^\s*(?:>|\$\$|\\\[|#{1,6}\s)/.test(raw)) {
              cur.subLines.push(raw);
              i++;
              continue;
            }
            if (!isBlockStart(i)) {
              cur.textLines.push(raw.trim());
              i++;
              continue;
            }
          }
          break;
        }
        flushItem();

        var tag = ordered ? 'ol' : 'ul';
        var attrs = '';
        if (ordered && startNum !== null && startNum !== 1) attrs += ' start="' + startNum + '"';
        if (!ordered && hasTask) attrs += ' class="md-task-list"';

        var listHtml = items.map(function (it) {
          var subHtml = '';
          if (it.subLines.length) {
            var minInd = Infinity;
            for (var sIdx = 0; sIdx < it.subLines.length; sIdx++) {
              if (!isBlank(it.subLines[sIdx])) {
                var ind = indentOf(it.subLines[sIdx]);
                if (ind < minInd) minInd = ind;
              }
            }
            if (!isFinite(minInd)) minInd = 0;
            var dedented = it.subLines.map(function (sl) {
              return isBlank(sl) ? '' : stripIndent(sl, minInd);
            });
            subHtml = renderBlocks(dedented, ctx);
          }
          var txtHtml = inline(it.textLines.join('\n'), ctx).replace(/\n/g, '<br>');
          if (it.task !== null) {
            var done = it.task === 'done';
            return '<li class="md-task' + (done ? ' is-done' : '') + '">' +
              '<input class="md-task-box" type="checkbox"' + (done ? ' checked' : '') +
              ' disabled aria-label="' + (done ? '已完成' : '未完成') + '">' +
              '<span class="md-task-text">' + txtHtml + '</span>' +
              subHtml + '</li>';
          }
          return '<li>' + txtHtml + subHtml + '</li>';
        }).join('');

        out.push('<' + tag + attrs + '>' + listHtml + '</' + tag + '>');
        continue;
      }

      /* ---- 表格 ---- */
      if (isTableStart(i)) {
        var head = splitCells(lines[i]);
        var specs = splitCells(lines[i + 1]);
        var aligns = specs.map(function (s) { return alignOf(s, ''); });
        i += 2;
        var rows = [];
        while (i < lines.length && !isBlank(lines[i]) &&
               lines[i].indexOf('|') >= 0 && !isSepRow(lines[i])) {
          rows.push(splitCells(lines[i]));
          i++;
        }
        var cellHTML = function (txt, cellTag, al) {
          return '<' + cellTag + (al ? ' style="text-align:' + al + '"' : '') + '>' +
                 inline(txt, ctx) + '</' + cellTag + '>';
        };
        var thead = '<thead><tr>' + head.map(function (c, k) {
          return cellHTML(c, 'th', aligns[k]);
        }).join('') + '</tr></thead>';
        var tbody = '<tbody>' + rows.map(function (r) {
          return '<tr>' + head.map(function (_, k) {
            return cellHTML(r[k] == null ? '' : r[k], 'td', aligns[k]);
          }).join('') + '</tr>';
        }).join('') + '</tbody>';
        out.push('<div class="md-table-wrap"><table class="md-table">' +
                 thead + tbody + '</table></div>');
        continue;
      }

      /* ---- 段落 ---- */
      var para = [];
      while (i < lines.length && !isBlockStart(i) && !isTableStart(i)) {
        para.push(lines[i]);
        i++;
      }
      if (para.length) {
        out.push('<p>' + inline(para.join('\n'), ctx).replace(/\n/g, '<br>') + '</p>');
      } else {
        // 防御性推进，杜绝任何边界输入死循环
        out.push('<p>' + inline(lines[i], ctx) + '</p>');
        i++;
      }
    }

    return out.join('\n');
  }

  /* ---------- 主渲染入口 ---------- */
  function render(src) {
    var text = String(src == null ? '' : src).replace(/\r\n?/g, '\n').trim();
    if (!text) return '';

    var rawLines = text.split('\n');
    var extracted = extractFootnoteDefs(rawLines);
    var ctx = {
      fnDefs: extracted.defs,
      fnOrder: [],
      fnNums: Object.create(null),
      fnRefs: Object.create(null)
    };

    var bodyHtml = renderBlocks(extracted.lines, ctx);

    // 追加脚注区（仅当正文实际引用了脚注）
    if (ctx.fnOrder.length > 0) {
      var fnItems = ctx.fnOrder.map(function (id, idx) {
        var num = idx + 1;
        var defRaw = ctx.fnDefs[id] || '';
        var body = inline(defRaw, null).replace(/\n/g, '<br>');
        var refs = ctx.fnRefs[id] || ['fnref-' + num];
        var backs = refs.map(function (refId, rIdx) {
          var sup = rIdx > 0 ? '<sup>' + (rIdx + 1) + '</sup>' : '';
          return '<a class="md-fn-back" href="#' + refId + '" aria-label="返回正文">↩' + sup + '</a>';
        }).join(' ');
        return '<li class="md-footnote" id="fn-' + num + '">' +
          '<span class="md-footnote-body">' + body + '</span> ' + backs + '</li>';
      }).join('');
      bodyHtml += (bodyHtml ? '\n' : '') +
        '<section class="md-footnotes" aria-label="脚注">' +
        '<ol class="md-footnote-list">' + fnItems + '</ol></section>';
    }

    return bodyHtml;
  }

  /* ---------- 自托管 KaTeX 按需懒加载渲染 ----------
     - 若容器内无 .md-math 元素：直接返回 Promise，发起 0 次网络请求！
     - 若检测到 .md-math：自动探测根路径（兼容 /p/ 子目录、<base>、file://），
       单例懒加载 assets/vendor/katex/katex.min.css + katex.min.js 并逐个渲染。 */
  var katexLoadPromise = null;

  function resolveKatexBase(opts) {
    if (opts && opts.katexBase) {
      return String(opts.katexBase).replace(/\/?$/, '/');
    }
    if (SELF_SCRIPT_SRC) {
      var m = SELF_SCRIPT_SRC.match(/^(.*\/)?assets\/js\/markdown\.js(?:[?#].*)?$/i);
      if (m) return (m[1] || '') + 'assets/vendor/katex/';
    }
    if (typeof document !== 'undefined' && document) {
      if (document.querySelector('base[href]')) return 'assets/vendor/katex/';
    }
    if (typeof location !== 'undefined' && location && /(?:^|\/)p\//.test(location.pathname || '')) {
      return '../assets/vendor/katex/';
    }
    return 'assets/vendor/katex/';
  }

  function ensureKatex(base) {
    if (typeof window !== 'undefined' && window.katex && typeof window.katex.render === 'function') {
      ensureKatexCss(base);
      return Promise.resolve(window.katex);
    }
    if (katexLoadPromise) return katexLoadPromise;

    ensureKatexCss(base);

    katexLoadPromise = new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[data-ee-katex="js"]');
      if (existing) {
        if (window.katex && typeof window.katex.render === 'function') {
          resolve(window.katex);
          return;
        }
        existing.addEventListener('load', function () {
          if (window.katex) resolve(window.katex);
          else { katexLoadPromise = null; reject(new Error('KaTeX loaded without global')); }
        }, { once: true });
        existing.addEventListener('error', function () {
          katexLoadPromise = null;
          reject(new Error('KaTeX script failed to load'));
        }, { once: true });
        return;
      }
      var s = document.createElement('script');
      s.src = base + 'katex.min.js';
      s.async = true;
      s.setAttribute('data-ee-katex', 'js');
      s.onload = function () {
        if (window.katex && typeof window.katex.render === 'function') {
          resolve(window.katex);
        } else {
          if (s.parentNode) s.parentNode.removeChild(s);
          katexLoadPromise = null;
          reject(new Error('KaTeX unavailable after load'));
        }
      };
      s.onerror = function () {
        if (s.parentNode) s.parentNode.removeChild(s);
        katexLoadPromise = null;
        reject(new Error('Failed to load ' + s.src));
      };
      (document.head || document.documentElement).appendChild(s);
    });
    return katexLoadPromise;
  }

  function ensureKatexCss(base) {
    if (typeof document === 'undefined' || !document) return;
    if (document.querySelector('link[data-ee-katex="css"], link[href*="katex.min.css"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = base + 'katex.min.css';
    link.setAttribute('data-ee-katex', 'css');
    (document.head || document.documentElement).appendChild(link);
  }

  function renderMath(rootEl, opts) {
    if (typeof document === 'undefined' || !document) {
      return Promise.resolve({ rendered: 0, loaded: false });
    }
    var root = rootEl || document;
    var all = root.querySelectorAll ? root.querySelectorAll('.md-math') : [];
    var pending = [];
    for (var i = 0; i < all.length; i++) {
      if (all[i].getAttribute('data-math-rendered') !== '1') {
        pending.push(all[i]);
      }
    }
    // 无数学公式：零网络请求，直接返回！
    if (pending.length === 0) {
      return Promise.resolve({ rendered: 0, loaded: false });
    }

    var base = resolveKatexBase(opts);
    return ensureKatex(base).then(function (katex) {
      var count = 0;
      for (var k = 0; k < pending.length; k++) {
        var el = pending[k];
        if (!el || el.getAttribute('data-math-rendered') === '1') continue;
        var tex = el.getAttribute('data-math');
        if (tex == null) {
          tex = String(el.textContent || '').replace(/^\$\$|\$\$$/g, '').replace(/^\$|\$$/g, '');
        }
        var displayMode = el.classList && el.classList.contains('md-math-block');
        try {
          katex.render(tex, el, {
            displayMode: !!displayMode,
            throwOnError: false,
            strict: 'ignore',
            trust: false
          });
          el.setAttribute('data-math-rendered', '1');
          count++;
        } catch (e) {
          // 出错时保留原始公式文本兜底，不阻断页面
        }
      }
      return { rendered: count, loaded: true };
    }).catch(function () {
      return { rendered: 0, loaded: false };
    });
  }

  /* ---------- 纯文本提取与中文友好摘要 ----------
     剥离代码块、数学定界符、Callout 标签、脚注定义与引用、表格分隔行、
     任务框与 Markdown 标记，供摘要卡片与站内全文索引（data/search.json）共用。 */
  function plainText(src) {
    return String(src == null ? '' : src)
      .replace(/\r\n?/g, '\n')
      // 围栏代码块
      .replace(/(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*\1[ \t]*(?=\n|$)/g, ' ')
      .replace(/```[\s\S]*?```/g, ' ')
      // 脚注定义整块剥离
      .replace(/^\[\^[^\s\]]+\]:[^\n]*(?:\n(?:  |\t)[^\n]*)*/gm, ' ')
      // 块级与行内数学定界符（保留可读公式主体，去掉 $$ / $ / \[...\] / \(...\)）
      .replace(/\$\$([\s\S]*?)\$\$/g, ' $1 ')
      .replace(/\\\[([\s\S]*?)\\\]/g, ' $1 ')
      .replace(/\\\(([^\n]*?)\\\)/g, '$1')
      .replace(/(^|[^\\A-Za-z0-9@#%$`])\$([^\s$%\n](?:[^\n$]*?[^\s$\\])?)\$(?![0-9$#%@])/g, '$1$2')
      // Callout 标签行 > [!NOTE]
      .replace(/^\s*>\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*/gim, '')
      // 图片 & 链接 & 脚注引用
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\[\^[^\s\]]+\]/g, '')
      // 表格分隔行 & 管道符
      .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/gm, ' ')
      // 任务列表复选框、标题、引用、列表前缀、分隔线
      .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
      .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
      .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, ' ')
      // 反斜杠转义还原
      .replace(/\\([\\`*_{}\[\]()#+\-.!|~$^<>])/g, '$1')
      // 行内格式符号
      .replace(/[*_`~|]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function excerpt(src, limit) {
    limit = limit || 88;
    var plain = plainText(src);
    if (plain.length <= limit) return plain;
    return plain.slice(0, limit) + '……';
  }

  /* 正文字数：去掉代码块、去掉所有空白之后的长度。
     ⚠️ 阅读时长就是拿它除以 350 算的 —— 两处必须走同一个函数，
        否则「1 千字」和「约 4 分钟」会互相打架。 */
  function charCount(src) {
    return String(src || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/~~~[\s\S]*?~~~/g, ' ')
      .replace(/\s+/g, '').length;
  }

  /* 中文阅读时长估算（约 350 字/分钟） */
  function readingTime(src) {
    return readingTimeFromChars(charCount(src));
  }

  /* 字数已经算好时用这个（列表页拿的是 data/index.json，里面只有预计算好的 words） */
  function readingTimeFromChars(n) {
    return Math.max(1, Math.round(Number(n || 0) / 350));
  }

  /* 文章页和写作台编辑页共用的那一句：「1234 字 · 约 4 分钟读完」。 */
  function readingLabel(src) {
    return charCount(src) + ' 字 · 约 ' + readingTime(src) + ' 分钟读完';
  }

  return {
    render: render,
    renderMath: renderMath,
    excerpt: excerpt,
    plainText: plainText,
    readingTime: readingTime,
    readingTimeFromChars: readingTimeFromChars,
    charCount: charCount,
    readingLabel: readingLabel,
    escape: esc,
    safeUrl: safeUrl,
    highlight: highlightCode
  };
});
