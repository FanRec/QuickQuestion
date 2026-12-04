import MarkdownIt from "markdown-it";
import { katex } from "@mdit/plugin-katex";
import { highlightToHtml } from "./highlight";

/**
 * Markdown 渲染基线。
 *
 * 五个出口（主窗口、阅读框、气泡、剪贴板、贴图）都从这里建实例，各自只通过参数声明差异，
 * 不再分别 `new MarkdownIt({...})`。基线里有三条安全/语义选项
 * （html 转义、linkify、breaks）和两条容易漏的开关（katex 变体、代码高亮），
 * 手抄到第五遍必然漏掉其中一条，而漏掉的后果只在特定出口才暴露。
 */
export type MarkdownOptions = {
  /**
   * "html"：只生成 KaTeX 可视层，不产出 MathML。
   * 给剪贴板/贴图这类外部消费者用——它们会把靠 clip 隐藏的 MathML 层当正文显示，
   * 表现为公式出现两遍。浏览器内渲染保持默认双层（无障碍与选中复制依赖 MathML）。
   */
  katexOutput?: "html";
  /**
   * 代码块语法高亮。主窗口与气泡开启；
   * 剪贴板保持浅色纯代码（粘贴到外部工具更干净），贴图用自带的逐行高亮。
   */
  highlight?: boolean;
};

export function createMarkdown(opts: MarkdownOptions = {}) {
  const md = new MarkdownIt({
    // 回答里的原始 HTML 一律转义：内容来自外部网页，不能信任。
    html: false,
    linkify: true,
    // 网页里的 <br> 已由抽取层转成单个换行，这里必须换成 <br>，否则软换行会被折成空格。
    breaks: true,
    ...(opts.highlight ? { highlight: highlightToHtml } : {}),
  });
  return opts.katexOutput === "html" ? md.use(katex, { output: "html" }) : md.use(katex);
}

/**
 * 让表格横向滚动：markdown-it 输出的是裸 <table>，宽表在窄栏里不会自己收缩，
 * 而是把整个容器顶出横向滚动条。包一层容器后只让表格自己滚。
 * 包裹用的是 div，不影响表格语义，也不进入复制的纯文本。
 */
export function withTableWrapper(md: ReturnType<typeof createMarkdown>): void {
  const open = md.renderer.rules.table_open;
  const close = md.renderer.rules.table_close;
  md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
    `<div class="table-wrap">${
      open ? open(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
    }`;
  md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
    `${
      close ? close(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)
    }</div>`;
}

/**
 * 阅读面渲染基线：主窗口详情与阅读框共用。
 *
 * 与 createMarkdown 的差别只有「给人读」这一层：代码块加头栏与复制按钮、
 * 宽表包横向滚动。剪贴板与贴图出口另有自己的结构改写，不并进来。
 *
 * 抽出来的时机是第二个消费者出现（阅读框），不是提前设计：
 * 头栏的 DOM、按钮 class 与 `data-code-copy` 必须两处逐字一致，
 * 否则事件委托只在一处生效，而那种缺陷不会在类型检查里暴露。
 */
export function createReadingMarkdown() {
  const md = createMarkdown({ highlight: true });
  withTableWrapper(md);
  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const lang = tokens[idx].info.trim().split(/\s+/)[0] ?? "";
    const head =
      `<div class="code-block-head">` +
      `<span class="code-lang">${lang ? md.utils.escapeHtml(lang) : ""}</span>` +
      `<button type="button" class="code-copy" data-code-copy aria-label="复制代码" title="复制代码">复制</button>` +
      `</div>`;
    return `<div class="code-block">${head}${defaultFence(tokens, idx, options, env, self)}</div>`;
  };
  return md;
}
