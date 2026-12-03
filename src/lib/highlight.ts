import hljs from "highlight.js/lib/common";

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// 自动推断语言要遍历全部语法规则，长代码块上会明显阻塞渲染。
// 超过这个规模就只按声明的语言高亮，不猜。
const AUTO_LANG_MAX_CHARS = 20000;
const AUTO_LANG_MAX_LINES = 500;

/**
 * markdown-it 的 highlight 回调。
 * 语言未声明时尝试推断；任何异常都退回转义后的原文，绝不把渲染整个搞崩。
 */
export function highlightToHtml(code: string, lang: string): string {
  const source = code.replace(/\n$/, "");
  let language = lang && hljs.getLanguage(lang) ? lang : "";
  if (
    !language &&
    source.length <= AUTO_LANG_MAX_CHARS &&
    source.split("\n").length <= AUTO_LANG_MAX_LINES &&
    source.trim()
  ) {
    try {
      language = hljs.highlightAuto(source).language ?? "";
    } catch {
      language = "";
    }
  }
  if (!language) return escapeHtml(source);
  try {
    return hljs.highlight(source, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(source);
  }
}
