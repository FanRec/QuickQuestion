import { writeHtml, writeImage } from "@tauri-apps/plugin-clipboard-manager";
import type { CardTheme } from "./card-tokens";
import { copyMarkdown, getExchange, getSettings } from "./api";
import { loadPresetCss } from "./card-presets";
import { markdownToHtml } from "./clipboard";
import type { RenderedImage } from "./render-image";

/**
 * 把一条问答复制成富文本：HTML 供 Snipaste 等渲染成图，纯文本作为退化副本。
 * 四处入口（主窗口、悬浮球历史、气泡按钮、阅读框）共用这一条路径，避免各写一遍。
 */
export async function copyAsRichText(id: string): Promise<void> {
  const markdown = await copyMarkdown(id);
  await writeHtml(markdownToHtml(markdown), markdown);
}

/** 四处入口共用：取问答原文 → 按当前主题与所选预设渲染贴片 → 图片写入剪贴板。 */
export async function copyAsImage(id: string): Promise<RenderedImage> {
  const [exchange, settings] = await Promise.all([getExchange(id), getSettings()]);
  if (!exchange) throw new Error("未找到该问答。");
  const theme: CardTheme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  // 设置里只存预设 id，CSS 每次现取：用户改完本地预设无需重启，也不产生第二份真相。
  const presetCss = await loadPresetCss(settings.cardPreset);
  // 渲染模块含约 494KB 字体内联和语法高亮表，只在真正贴图时才加载。
  const { markdownToPng } = await import("./render-image");
  const image = await markdownToPng(exchange.questionText, exchange.answerText, theme, presetCss);
  await writeImage(image.bytes);
  return image;
}
