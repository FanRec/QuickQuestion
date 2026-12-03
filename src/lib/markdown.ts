import MarkdownIt from "markdown-it";
import { katex } from "@mdit/plugin-katex";

/**
 * Markdown 渲染基线。
 *
 * 四个出口（主窗口、气泡、剪贴板、贴图）都从这里建实例，各自只通过参数声明差异，
 * 不再分别 `new MarkdownIt({...})`。原因是基线里有三条安全/语义选项
 * （html 转义、linkify、breaks）和一条容易漏的 katex 变体，手抄第四遍必然漏掉其中一条，
 * 而漏掉的后果只在特定出口才暴露。
 */
export type MarkdownOptions = {
  /**
   * "html"：只生成 KaTeX 可视层，不产出 MathML。
   * 给剪贴板/贴图这类外部消费者用——它们会把靠 clip 隐藏的 MathML 层当正文显示，
   * 表现为公式出现两遍。浏览器内渲染保持默认双层（无障碍与选中复制依赖 MathML）。
   */
  katexOutput?: "html";
};

export function createMarkdown(opts: MarkdownOptions = {}) {
  const md = new MarkdownIt({
    // 回答里的原始 HTML 一律转义：内容来自外部网页，不能信任。
    html: false,
    linkify: true,
    // 网页里的 <br> 已由抽取层转成单个换行，这里必须换成 <br>，否则软换行会被折成空格。
    breaks: true,
  });
  return opts.katexOutput === "html" ? md.use(katex, { output: "html" }) : md.use(katex);
}
