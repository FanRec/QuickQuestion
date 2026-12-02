import MarkdownIt from "markdown-it";
import { katex } from "@mdit/plugin-katex";
import hljs from "highlight.js/lib/common";
import { BASE_CARD_CSS, type CardTheme } from "./card-css";
import { KATEX_CSS_INLINE } from "./inline-assets";

function escapeText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const md = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(katex, { output: "html" });

type CardEnv = { sectionNo: number };

md.renderer.rules.heading_open = (tokens, idx, _options, env) => {
  const tag = tokens[idx].tag;
  if (tag === "h2") {
    const state = env as CardEnv;
    state.sectionNo += 1;
    return `<div class="qq-section"><span class="qq-section-no">${state.sectionNo}</span><span class="qq-section-title">`;
  }
  // 回答里的 # 与问题主标题同级语义，用独立类避免混淆；h3~h6 统一为小节。
  if (tag === "h1") return '<div class="qq-heading1">';
  if (tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6") return '<div class="qq-subhead">';
  return "";
};

md.renderer.rules.heading_close = (tokens, idx) => {
  const tag = tokens[idx].tag;
  if (tag === "h2") return '</span><span class="qq-section-rule"></span></div>';
  if (tag === "h1" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6") return "</div>";
  return "";
};

/** 代码块统一渲染：行号与代码同处一行，语言缺失时自动推断。 */
function renderCodeBlock(code: string, lang: string): string {
  const source = code.replace(/\n$/, "");
  let language = lang && hljs.getLanguage(lang) ? lang : "";
  if (!language && source.trim()) {
    try {
      language = hljs.highlightAuto(source).language || "";
    } catch {
      language = "";
    }
  }
  // 逐行高亮，避免按字符串切行把 hljs 的 <span> 标签切断。
  const rows = source
    .split("\n")
    .map((line, i) => {
      let html: string;
      try {
        html = language
          ? hljs.highlight(line, { language, ignoreIllegals: true }).value
          : escapeText(line);
      } catch {
        html = escapeText(line);
      }
      return `<div class="qq-code-line"><span class="qq-code-no">${i + 1}</span><span class="qq-code-text">${html || "&nbsp;"}</span></div>`;
    })
    .join("");
  return `<div class="qq-code">${rows}</div>`;
}

md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  const lang = token.info.trim().split(/\s+/)[0] ?? "";
  return renderCodeBlock(token.content, lang);
};

const CODE_LINE_RE =
  /(?:[;{}]|=>|\b(?:public|private|protected|static|return|import|package|def|class|function|const|let|var|if|for|while|try|catch|new|void|int|String|Object)\b)|^\s*(?:\/\/|\/\*|\*|@|#)/i;

function looksLikeCodeLine(line: string): boolean {
  const s = line.trim();
  return !!s && CODE_LINE_RE.test(s);
}

/** 围栏代码，或多数行带代码特征的多行文本，都按代码问题处理。 */
function isCodeQuestion(text: string): boolean {
  if (/```/.test(text)) return true;
  const lines = text.split("\n").filter((line) => line.trim());
  if (lines.length < 3) return false;
  return lines.filter(looksLikeCodeLine).length / lines.length >= 0.6;
}

function renderQuestionBody(text: string): string {
  const out: string[] = [];
  let prose: string[] = [];
  let code: string[] = [];
  let lang = "";
  let inFence = false;
  const flushProse = () => {
    if (!prose.length) return;
    // 问题区里的 # 不当作卡片章节徽标，去掉标题标记后按普通段落渲染。
    const safe = prose.join("\n").replace(/^(#{1,6})\s+/gm, "");
    if (safe.trim()) out.push(`<div class="qq-question-prose">${md.render(safe, { sectionNo: 0 })}</div>`);
    prose = [];
  };
  const flushCode = () => {
    if (!code.length) return;
    out.push(renderCodeBlock(code.join("\n"), lang));
    code = [];
    lang = "";
  };
  for (const line of text.split("\n")) {
    const fence = /^\s*```\s*(\S*).*$/.exec(line);
    if (fence) {
      if (inFence) {
        flushCode();
        inFence = false;
      } else {
        flushProse();
        inFence = true;
        lang = fence[1] ?? "";
      }
      continue;
    }
    if (inFence) code.push(line);
    else prose.push(line);
  }
  if (inFence) flushCode();
  flushProse();
  return `<div class="qq-question">${out.join("")}</div>`;
}

interface QuestionParts {
  title: string;
  bodyHtml: string;
}

function renderQuestion(question: string): QuestionParts {
  const text = question.trim();
  if (!text) return { title: "[图片]", bodyHtml: "" };
  // 标题只取首行前 40 字；全文仍作为小字正文保留，避免长问题变成巨型标题。
  const headline =
    text.split("\n").find((line) => line.trim())?.trim().slice(0, 40) || "问题";
  if (!isCodeQuestion(text)) {
    return { title: headline, bodyHtml: renderQuestionBody(text) };
  }

  const lines = text.split("\n");
  const firstFence = lines.findIndex((line) => /^\s*```/.test(line));
  const headEnd = firstFence === -1 ? lines.length : firstFence;
  let headIdx = 0;
  while (headIdx < headEnd && !lines[headIdx].trim()) headIdx++;
  const head = lines[headIdx]?.trim() ?? "";

  let title = "问题中的代码";
  let body = text;
  if (head && head.length <= 40 && !looksLikeCodeLine(head)) {
    title = head;
    body = [...lines.slice(0, headIdx), ...lines.slice(headIdx + 1)].join("\n");
  }
  if (firstFence === -1) body = `\`\`\`\n${body}\n\`\`\``;
  return { title, bodyHtml: renderQuestionBody(body) };
}

md.renderer.rules.blockquote_open = () => '<blockquote class="qq-quote">';
md.renderer.rules.blockquote_close = () => "</blockquote>";

export interface RenderedImage {
  bytes: Uint8Array;
  width: number;
  height: number;
}

/**
 * 把问答渲染成贴片 PNG。字体、吉祥物、装饰与预设资源都已内联，
 * 整张 SVG 自包含，drawn canvas 不会被跨域资源污染，toBlob 可用。
 * presetCss 是 loadPresetCss 返回的完整样式片段（基线之后追加）。
 */
export async function markdownToPng(
  question: string,
  answer: string,
  theme: CardTheme,
  presetCss: string,
): Promise<RenderedImage> {
  const env: CardEnv = { sectionNo: 0 };
  const answerHtml = md.render(answer, env);
  const questionParts = renderQuestion(question);
  const bodyHtml =
    `<div class="qq-frame" data-qq-theme="${theme}"><div class="qq-card">` +
    `<div class="qq-content"><h1 class="qq-title">${escapeText(questionParts.title)}</h1>` +
    `${questionParts.bodyHtml}${answerHtml}</div>` +
    '<div class="qq-decor-top"></div><div class="qq-decor-bottom"></div><div class="qq-mascot"></div>' +
    "</div></div>";

  const css = BASE_CARD_CSS + "\n" + presetCss + "\n" + KATEX_CSS_INLINE;
  // 样式必须放进 shadow root 隔离：<style> 挂在 document.body 下会全局生效，
  // 卡片的 * / body / .katex-display 规则会污染主窗口（点击瞬间闪一下）。
  // 用户预设是外部文本，闭合标签要转义，否则会从 <style> 里逃出去。
  const holder = document.createElement("div");
  holder.innerHTML = `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>${bodyHtml}`;
  const offscreen = document.createElement("div");
  offscreen.style.cssText =
    "position:fixed;left:-20000px;top:0;width:800px;visibility:hidden;pointer-events:none";
  offscreen.attachShadow({ mode: "open" }).appendChild(holder);
  document.body.appendChild(offscreen);

  try {
    await document.fonts.ready;
    const frame = holder.querySelector(".qq-frame") as HTMLElement | null;
    if (!frame) throw new Error("贴片结构生成失败");
    const width = Math.ceil(frame.getBoundingClientRect().width);
    const height = Math.ceil(frame.getBoundingClientRect().height);
    if (height > 8000) throw new Error("内容过长，请在主窗口阅读");

    const xhtml = new XMLSerializer().serializeToString(holder);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
      `viewBox="0 0 ${width} ${height}"><foreignObject width="100%" height="100%">${xhtml}</foreignObject></svg>`;
    // 必须用 data URL：blob URL 加载的 SVG-as-image 会污染 canvas，toBlob 抛 SecurityError。
    const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);

    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("贴片渲染失败"));
      img.src = url;
    });

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布");
    ctx.drawImage(img, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG 编码失败"))), "image/png");
    });
    return { bytes: new Uint8Array(await png.arrayBuffer()), width, height };
  } finally {
    offscreen.remove();
  }
}
