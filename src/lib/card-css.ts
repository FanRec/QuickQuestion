/**
 * 贴片渲染的固定骨架与样式基线。
 *
 * 骨架（DOM 结构、markdown 语义、高亮、公式、尺寸）由应用拥有；
 * 颜色、背景与装饰由预设 CSS 通过 --qq-* 变量覆盖（变量层见 card-tokens.ts）。
 * SVG foreignObject 是独立文档，拿不到应用里的 :root 变量，
 * 所以拼出来的是完整字面值。
 */
import { BUILTIN_PRESET_META } from "./card-preset-meta";
import { CLASSIC_THEME_CSS, PLAIN_THEME_CSS } from "./card-tokens";
import { MASCOT_DATA_URI } from "./inline-assets";

export interface CardPreset {
  id: string;
  label: string;
  /** 内置预设为空串表示完全使用基线；本地预设由后端返回拼好的 CSS。 */
  css: string;
}

/** 所有预设共享的固定样式骨架。变量取值由 CLASSIC_THEME_CSS 提供基线。 */
export const BASE_CARD_CSS = `${CLASSIC_THEME_CSS}
.qq-frame{--qq-mascot-image:url("${MASCOT_DATA_URI}")}
*{box-sizing:border-box}
body{margin:0}
.qq-frame{
  width:800px;padding:var(--qq-frame-pad);border-radius:var(--qq-frame-radius);
  background:var(--qq-frame-bg);
  font-family:"PingFang SC","Microsoft YaHei","Segoe UI",sans-serif;
  color:var(--qq-body);
}
.qq-card{
  position:relative;overflow:hidden;width:100%;border-radius:var(--qq-card-radius);
  padding:var(--qq-card-pad-top) var(--qq-card-pad-x) var(--qq-card-pad-bottom);
  background:var(--qq-card-bg);
  border:1px solid var(--qq-border);box-shadow:var(--qq-shadow);
}
.qq-content{position:relative;z-index:1;font-size:20px;line-height:1.75}
.qq-title{
  position:relative;margin:0 0 16px;padding-left:22px;
  font-size:40px;line-height:1.34;font-weight:700;color:var(--qq-title);
  letter-spacing:.4px;white-space:pre-wrap;word-break:break-word;
}
.qq-title::before{
  content:"";position:absolute;left:0;top:8px;bottom:8px;width:9px;
  border-radius:5px;background:var(--qq-badge);
}
.qq-content>.qq-title+p,.qq-content>.qq-question+p{margin-top:2px;color:var(--qq-muted);font-size:21px}
.qq-content p{margin:10px 0}
.qq-question{margin:12px 0 4px;font-size:20px;color:var(--qq-muted);--qq-code-size:16px}
.qq-question-prose p{margin:6px 0}
.qq-content strong{color:var(--qq-title);font-weight:700}
.qq-content :not(pre)>code{
  padding:2px 6px;border-radius:5px;background:var(--qq-code-bg);
  color:var(--qq-code-text);font:17px/1.5 Consolas,"SF Mono",monospace;
}
.qq-content a{color:var(--qq-accent);text-decoration:none}
.qq-content ul,.qq-content ol{padding-left:30px;margin:12px 0}
.qq-content li{margin:4px 0}
.qq-content hr{border:none;border-top:2px solid var(--qq-border);margin:26px 0}
.qq-content table{border-collapse:collapse;width:100%;margin:16px 0;font-size:18px}
.qq-content th,.qq-content td{border:1px solid var(--qq-table-line);padding:8px 12px;text-align:left}
.qq-content th{background:var(--qq-code-bg);color:var(--qq-title);font-weight:700}
.qq-section{display:flex;align-items:center;gap:16px;margin:34px 0 16px}
.qq-section-no{
  flex:none;width:42px;height:42px;border-radius:11px;background:var(--qq-badge);
  color:#fff;font-size:23px;font-weight:700;
  display:flex;align-items:center;justify-content:center;
}
.qq-section-title{flex:none;font-size:25px;font-weight:700;color:var(--qq-title)}
.qq-section-rule{flex:1;height:2px;background:var(--qq-rule)}
.qq-heading1{
  margin:30px 0 14px;font-size:28px;font-weight:700;color:var(--qq-title);line-height:1.5;
}
.qq-subhead{
  margin:26px 0 10px;padding-left:17px;border-left:6px solid var(--qq-accent);
  font-size:22px;font-weight:700;color:var(--qq-title);line-height:1.5;
}
.qq-quote{
  margin:14px 0;padding:3px 0 3px 18px;border-left:6px solid var(--qq-accent);
  font-size:21px;font-weight:600;color:var(--qq-body);
}
.qq-quote p{margin:0}
.qq-code{
  margin:20px 0 26px;padding:20px 26px;
  border-radius:18px;background:var(--qq-code-bg);
}
.qq-code-line{display:flex;align-items:flex-start;font:var(--qq-code-size,18px)/1.7 Consolas,"SF Mono",monospace}
.qq-code-no{
  flex:none;width:36px;margin-right:18px;text-align:right;
  color:var(--qq-gutter);user-select:none;
}
.qq-code-text{
  flex:1;min-width:0;white-space:pre-wrap;word-break:break-word;color:var(--qq-code-text);
}
.katex-display{margin:18px 0;padding:16px 24px;border-radius:20px;background:var(--qq-code-bg);overflow:visible;font-size:1.24em}
.hljs-keyword,.hljs-selector-tag,.hljs-literal,.hljs-operator{color:var(--qq-accent);font-weight:600}
.hljs-string,.hljs-attr,.hljs-regexp,.hljs-addition{color:#16a34a}
.hljs-number,.hljs-symbol,.hljs-bullet{color:#ea8b0b}
.hljs-title,.hljs-title\\.function_,.hljs-built_in,.hljs-function{color:#3b82f6}
.hljs-comment,.hljs-quote,.hljs-deletion{color:var(--qq-gutter);font-style:italic}
.hljs-variable,.hljs-template-variable,.hljs-params{color:#db2777}
.hljs-type,.hljs-class .hljs-title,.hljs-tag{color:#0ea5e9}
.qq-decor-top{
  position:absolute;right:8px;top:26px;width:290px;height:150px;
  background-image:var(--qq-decor-top-image);
  background-repeat:no-repeat;background-size:contain;pointer-events:none;
}
.qq-decor-bottom{
  position:absolute;left:0;bottom:0;width:100%;height:130px;
  background-image:var(--qq-decor-bottom-image);
  background-repeat:no-repeat;background-size:100% 100%;pointer-events:none;
}
.qq-mascot{
  position:absolute;right:8px;bottom:-8px;width:270px;
  /* mascot-face 是 420×249：宽度 270 时高度约 160。
     原先写死 height:270 会让 contain 在正方形框里垂直居中，吉祥物整体上移。 */
  aspect-ratio:420 / 249;
  background-image:var(--qq-mascot-image);
  background-repeat:no-repeat;background-size:contain;pointer-events:none;
}
`;

const BUILTIN_PRESETS: CardPreset[] = BUILTIN_PRESET_META.map((meta) => ({
  ...meta,
  css: meta.id === "plain" ? PLAIN_THEME_CSS : "",
}));

export function getBuiltinPreset(id: string): CardPreset | undefined {
  return BUILTIN_PRESETS.find((preset) => preset.id === id);
}
