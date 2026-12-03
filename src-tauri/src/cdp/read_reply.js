// 读取 DeepSeek 网页上的本轮回复，并把回答区域序列化为 Markdown。
//
// 为什么不再用 innerText 拼接（旧实现，见 git 历史）：
// innerText 是「给人看的渲染文本」，它的分行语义来自布局。被读的节点是
// cloneNode 出来的、脱离文档的副本，此时 innerText 直接退化为 textContent
// （Chromium 实测：attached "甲\n乙\n\n丙" vs detached "甲乙丙"），
// 于是段落边界、<br> 换行、表格单元格分隔全部消失，且无法还原。
//
// 这里改为按 DOM 结构递归生成 markdown：不依赖布局（因此不必把副本挂进文档、
// 不会触发页面重排），也不修改页面上的任何节点。markdown 没有对应语法的标签
// （u / mark / sup / sub）统一降级为纯文本，不发明方言。
//
// 返回值：JSON 字符串 { found, text, generating }
(function () {
  // ── 一、页面状态探测 ─────────────────────────────────────────────
  function generatingNow() {
    var btn = document.querySelector('[role="button"].ds-button--circle.ds-button--primary');
    if (btn && !btn.classList.contains('ds-button--disabled')) return true;
    var leaves = document.querySelectorAll('span,div');
    for (var i = 0; i < leaves.length; i++) {
      var el = leaves[i];
      if (el.children.length) continue;
      var t = (el.textContent || '').trim();
      if (/^(正在思考|搜索中|正在搜索|正在生成|正在查找|正在浏览网页|Thinking|Searching)/.test(t)) return true;
    }
    return false;
  }

  function norm(s) { return (s || '').replace(/\s+/g, ' ').trim(); }

  // ── 二、DOM → Markdown ──────────────────────────────────────────

  // 块级元素：会独占一个段落块（块之间空一行）。
  var BLOCK_TAGS = /^(address|article|aside|blockquote|details|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|ul)$/;
  // 不产生任何文本的元素：UI 控件与媒体容器。
  var SKIP_TAGS = /^(script|style|noscript|template|svg|canvas|video|audio|iframe|input|button|select|textarea)$/;
  // 页面 UI 噪声：引用角标、代码块头栏、KaTeX 的隐藏副本。
  var DROP_SEL = '.ds-markdown-cite,[data-citation-group],.md-code-block-banner-wrap,.katex-html,.katex-mathml';

  // 行内空白归一：HTML 源码里的缩进/换行在 markdown 里都是一个空格。
  function collapse(s) {
    return String(s == null ? '' : s).replace(/[ \t\r\n\u00a0\u200b]+/g, ' ');
  }

  function texOf(el) {
    var a = el.querySelector('annotation[encoding="application/x-tex"]');
    return a ? a.textContent.trim() : '';
  }

  // 代码围栏必须比内容里最长的反引号串更长，否则代码里出现 ``` 会提前闭合。
  function fenceFor(body) {
    var best = 0, cur = 0;
    for (var i = 0; i < body.length; i++) {
      if (body[i] === '`') { cur++; if (cur > best) best = cur; } else cur = 0;
    }
    return new Array(Math.max(3, best + 1) + 1).join('`');
  }

  function spaces(n) { return new Array(n + 1).join(' '); }

  function matches(el, sel) { return !!(el.matches && el.matches(sel)); }

  function inlineChildren(node) {
    var s = '';
    for (var i = 0; i < node.childNodes.length; i++) s += inlineNode(node.childNodes[i]);
    return s;
  }

  function inlineNode(n) {
    if (n.nodeType === 3) return collapse(n.nodeValue);
    if (n.nodeType !== 1) return '';
    var el = n;
    var tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.test(tag)) return '';
    if (matches(el, DROP_SEL)) return '';
    if (matches(el, '.katex')) {
      var t = texOf(el);
      return t ? '$' + t + '$' : '';
    }
    if (tag === 'br') return '\n';
    if (tag === 'code') {
      // 行内代码不折叠空白，否则 `a  b` 会变成 `a b`。
      var raw = el.textContent || '';
      if (!raw) return '';
      return raw.indexOf('`') >= 0 ? '`` ' + raw + ' ``' : '`' + raw.replace(/\n/g, ' ') + '`';
    }
    var inner = inlineChildren(el);
    switch (tag) {
      case 'strong': case 'b':
        return inner.trim() ? '**' + inner.trim() + '**' : '';
      case 'em': case 'i':
        return inner.trim() ? '*' + inner.trim() + '*' : '';
      case 'del': case 's': case 'strike':
        return inner.trim() ? '~~' + inner.trim() + '~~' : '';
      case 'a': {
        var label = inner.trim();
        if (!label) return '';
        var href = el.getAttribute('href') || '';
        if (!href || /^(javascript:|blob:|data:|#)/i.test(href)) return label;
        return '[' + label + '](' + href + ')';
      }
      // 降级为纯文本 alt：写成 [alt] 会被 GFM 当成引用式链接语法。
      case 'img': {
        var alt = collapse(el.getAttribute('alt') || '').trim();
        var src = el.getAttribute('src') || '';
        if (/^https?:/i.test(src)) return '![' + alt + '](' + src + ')';
        return alt;
      }
      default:
        return inner;
    }
  }

  function cellsOf(tr) {
    var out = [];
    for (var i = 0; i < tr.children.length; i++) {
      var cell = tr.children[i];
      var tag = cell.tagName.toLowerCase();
      if (tag !== 'td' && tag !== 'th') continue;
      var text = inlineChildren(cell).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
      out.push(text);
      // colspan 降级：补空单元格维持列数，不合并内容（GFM 表格无合并语法）。
      var span = parseInt(cell.getAttribute('colspan') || '1', 10);
      for (var c = 1; c < span; c++) out.push('');
    }
    return out;
  }

  function alignOf(cell) {
    var a = (cell && cell.getAttribute('align')) || '';
    if (!a && cell && cell.style && cell.style.textAlign) a = cell.style.textAlign;
    a = a.toLowerCase();
    return a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---';
  }

  function tableMd(tbl) {
    var headRow = null, bodyRows = [], aligns = null;
    var thead = tbl.querySelector('thead');
    var tbody = tbl.querySelector('tbody') || tbl;
    if (thead) {
      var htr = thead.querySelector('tr');
      if (htr) {
        headRow = cellsOf(htr);
        aligns = [];
        for (var i = 0; i < htr.children.length; i++) aligns.push(alignOf(htr.children[i]));
      }
    }
    var trs = tbody.querySelectorAll('tr');
    for (var r = 0; r < trs.length; r++) {
      if (thead && thead.contains(trs[r])) continue;
      bodyRows.push(cellsOf(trs[r]));
    }
    if (!headRow && bodyRows.length) {
      headRow = bodyRows.shift();
      aligns = null;
    }
    if (!headRow) return '';
    var width = headRow.length;
    for (var b = 0; b < bodyRows.length; b++) if (bodyRows[b].length > width) width = bodyRows[b].length;
    function pad(row) {
      var out = row.slice();
      while (out.length < width) out.push('');
      return out;
    }
    var sep = [];
    for (var s = 0; s < width; s++) sep.push(aligns && aligns[s] ? aligns[s] : '---');
    var lines = ['| ' + pad(headRow).join(' | ') + ' |', '| ' + sep.join(' | ') + ' |'];
    for (var k = 0; k < bodyRows.length; k++) lines.push('| ' + pad(bodyRows[k]).join(' | ') + ' |');
    return lines.join('\n');
  }

  // base 是当前层的行首缩进。子列表的缩进必须等于父项 marker 的宽度
  // （"- " 为 2、"12. " 为 4），否则 CommonMark 会把子列表判成父列表的兄弟。
  function listMd(listEl, base) {
    base = base || '';
    var ordered = listEl.tagName.toLowerCase() === 'ol';
    var start = parseInt(listEl.getAttribute('start') || '1', 10);
    if (!isFinite(start)) start = 1;
    var lines = [];
    var n = 0;
    for (var i = 0; i < listEl.children.length; i++) {
      var li = listEl.children[i];
      if (li.tagName.toLowerCase() !== 'li') continue;
      var marker = ordered ? (start + n) + '. ' : '- ';
      n++;
      // 任务列表：<li><input type=checkbox checked> 文案</li> → "- [x] 文案"
      // 变量名避开外层的 box（消息定位用的那个），否则读代码时极易看串。
      var checkbox = li.querySelector('input[type="checkbox"]');
      if (checkbox) {
        marker = (ordered ? (start + n - 1) + '. ' : '- ') +
          (checkbox.checked || checkbox.hasAttribute('checked') ? '[x] ' : '[ ] ');
      }
      var head = '';
      var nested = [];
      for (var k = 0; k < li.childNodes.length; k++) {
        var c = li.childNodes[k];
        if (c.nodeType === 1) {
          var ct = c.tagName.toLowerCase();
          if (ct === 'ul' || ct === 'ol') { nested.push(c); continue; }
          // 除 p 以外的块级（pre/table/引用）不塞进行内，另起缩进块。
          if (BLOCK_TAGS.test(ct) && ct !== 'p' && ct !== 'li') { nested.push(c); continue; }
          // 段落：已有内容时断行，保留列表项内的多段结构。
          if (ct === 'p' && head) head += '\n';
        }
        head += c.nodeType === 1 ? inlineNode(c) : (c.nodeType === 3 ? collapse(c.nodeValue) : '');
      }
      // 去首尾空白（含 listMd 里为多段落补的换行），保留项内软换行。
      head = head.replace(/[ \t]+/g, ' ').trim();
      lines.push((base + marker + head).replace(/[ \t]+$/, ''));
      var childBase = base + spaces(marker.length);
      for (var j = 0; j < nested.length; j++) {
        var nb = nested[j];
        if (/^(ul|ol)$/i.test(nb.tagName)) {
          var sub = listMd(nb, childBase);
          if (sub) lines.push(sub);
        } else {
          var inner = [];
          blockNode(nb, inner);
          var chunk = inner.join('\n\n');
          if (chunk) chunk.split('\n').forEach(function (l) { lines.push(l ? childBase + l : ''); });
        }
      }
    }
    return lines.join('\n');
  }

  function blockNode(el, out) {
    if (matches(el, '.katex-display')) {
      var tex = texOf(el);
      if (tex) out.push('$$\n' + tex + '\n$$');
      return;
    }
    var tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.test(tag) || matches(el, DROP_SEL)) return;
    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        var text = inlineChildren(el).trim();
        if (text) out.push(new Array(parseInt(tag[1], 10) + 1).join('#') + ' ' + text);
        return;
      }
      case 'p': {
        var p = inlineChildren(el).trim();
        if (p) out.push(p);
        return;
      }
      case 'ul': case 'ol': {
        var list = listMd(el, '');
        if (list) out.push(list);
        return;
      }
      case 'blockquote': {
        var inner = [];
        childrenBlocks(el, inner);
        var body = inner.join('\n\n').trim();
        if (!body) return;
        out.push(body.split('\n').map(function (l) { return l ? '> ' + l : '>'; }).join('\n'));
        return;
      }
      case 'pre': {
        var code = el.querySelector('code') || el;
        var lang = '';
        var m = (code.className || '').match(/(?:language|lang)-([\w+#.-]+)/);
        if (m) lang = m[1];
        var src = (code.textContent || '').replace(/\n+$/, '');
        var fence = fenceFor(src);
        out.push(fence + lang + '\n' + src + '\n' + fence);
        return;
      }
      case 'table': {
        var tbl = tableMd(el);
        if (tbl) out.push(tbl);
        return;
      }
      case 'hr':
        out.push('---');
        return;
      case 'dl': {
        // 定义列表在 markdown 里没有标准写法，降级为「术语：定义」的段落。
        var lines = [];
        for (var i = 0; i < el.children.length; i++) {
          var c = el.children[i];
          var ct = c.tagName.toLowerCase();
          var txt = inlineChildren(c).replace(/\s+/g, ' ').trim();
          if (!txt) continue;
          if (ct === 'dt') lines.push('**' + txt + '**');
          else lines.push(txt);
        }
        if (lines.length) out.push(lines.join('\n'));
        return;
      }
      case 'summary': {
        var sum = inlineChildren(el).trim();
        if (sum) out.push('**' + sum + '**');
        return;
      }
      default:
        childrenBlocks(el, out);
    }
  }

  function childrenBlocks(node, out) {
    var buf = '';
    function flush() {
      var t = buf.replace(/^ +/, '').replace(/ +$/, '');
      if (t.trim()) out.push(t);
      buf = '';
    }
    for (var i = 0; i < node.childNodes.length; i++) {
      var n = node.childNodes[i];
      if (n.nodeType === 3) { buf += collapse(n.nodeValue); continue; }
      if (n.nodeType !== 1) continue;
      var el = n;
      var tag = el.tagName.toLowerCase();
      if (SKIP_TAGS.test(tag)) continue;
      var isBlock = BLOCK_TAGS.test(tag) || matches(el, '.katex-display');
      if (!isBlock) { buf += inlineNode(el); continue; }
      flush();
      blockNode(el, out);
    }
    flush();
  }

  function toMd(root) {
    var out = [];
    childrenBlocks(root, out);
    return out.join('\n\n').replace(/^\n+|\n+$/g, '');
  }

  // ── 三、定位本轮回复（与旧实现逐字等价，勿改动） ──────────────────
  var list = document.querySelectorAll('.ds-message');
  var generating = generatingNow();
  var miss = JSON.stringify({ found: false, text: '', generating: generating });

  var prevTexts = window.__qqPrevTexts || [];
  var prevAnswer = window.__qqPrevAnswer || '';
  var prevCount = window.__qqPrevCount || 0;
  var lastPrev = -1;
  for (var i = 0; i < list.length; i++) {
    if (list[i].hasAttribute('data-qq-prev')) lastPrev = i;
  }
  function isNew(idx) {
    if (lastPrev >= 0) return idx > lastPrev;
    // 属性标记全丢时优先用发送前的条数做位置判据：
    // 文本快照在「重复问同一个短问题」时会把新消息误判为旧消息。
    if (prevCount > 0 && list.length >= prevCount) return idx >= prevCount;
    return prevTexts.indexOf(norm(list[idx].innerText)) < 0;
  }

  var box = null;
  var sent = norm(window.__qqSentText);
  if (sent) {
    // 身份锚点 = 本轮刚发出的用户消息：位置在所有发送前节点之后，文本含发出内容。
    var probe = sent.length > 40 ? sent.slice(0, 40) : sent;
    var anchor = -1;
    for (var j = list.length - 1; j >= 0; j--) {
      if (list[j].querySelector('.ds-assistant-message-main-content')) continue;
      if (!isNew(j)) continue;
      if (norm(list[j].innerText).indexOf(probe) < 0) continue;
      anchor = j;
      break;
    }
    if (anchor >= 0) {
      var next = list[anchor].nextElementSibling;
      while (next && !next.querySelector('.ds-assistant-message-main-content')) next = next.nextElementSibling;
      // 用户消息已挂载、助手节点还没渲染：同样继续等，不要拿别的节点顶替。
      if (next) box = next;
    }
    // 文本锚点失配（页面折叠长问题 / 重挂载丢标记）时，按位置认新增助手消息。
    // 必须同时满足：发送后才出现、且不是上一轮答案——否则会闪旧答案。
    if (!box) {
      for (var k = list.length - 1; k >= 0; k--) {
        if (!list[k].querySelector('.ds-assistant-message-main-content')) continue;
        if (!isNew(k)) continue;
        if (prevAnswer && norm(list[k].innerText) === prevAnswer) continue;
        box = list[k];
        break;
      }
    }
    if (!box) return miss;
  } else {
    // 纯图片提问没有可锚定的文本，只能按位置认。
    for (var q = list.length - 1; q >= 0; q--) {
      if (!list[q].querySelector('.ds-assistant-message-main-content')) continue;
      if (!isNew(q)) continue;
      if (prevAnswer && norm(list[q].innerText) === prevAnswer) continue;
      box = list[q];
      break;
    }
  }
  if (!box) return miss;

  var content = box.querySelector('.ds-assistant-message-main-content');
  if (!content) return miss;
  return JSON.stringify({ found: true, text: toMd(content), generating: generating });
})()
