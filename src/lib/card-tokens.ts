/**
 * 贴图卡片的**变量层**：色板、圆角、装饰图，全部落在 --qq-* 上。
 *
 * 为什么单独一层：卡片在 SVG foreignObject 里渲染，拿不到应用里的 :root 变量，
 * 所以这里必须输出字面值；而吉祥物与字体是 494KB 的内联资产（inline-assets），
 * 只有真正导出贴图时才需要。把变量层拆出来，阅读框就能用同一套色板而不必
 * 把内联资产拖进每个阅读框窗口。
 *
 * 使用方：card-css.ts（贴图导出，拼上骨架与吉祥物）、卡片的预设 CSS、阅读框。
 * 改动这里的色值等于同时改贴图与阅读框——这正是「共用一套主题」的落点。
 */

export type CardTheme = "light" | "dark";

export type CardTokens = {
  frame: string;
  card: string;
  border: string;
  shadow: string;
  title: string;
  body: string;
  muted: string;
  accent: string;
  badge: string;
  rule: string;
  codeBg: string;
  codeText: string;
  gutter: string;
  decor: string;
  tableLine: string;
};

const LIGHT: CardTokens = {
  frame: "linear-gradient(135deg,#ece5ff 0%,#f7f4ff 42%,#e7dcff 100%)",
  card: "linear-gradient(165deg,#ffffff 0%,#fdfbff 52%,#f9f6ff 100%)",
  border: "rgba(124,92,232,.15)",
  shadow: "0 18px 46px rgba(92,64,170,.17)",
  title: "#43356f",
  body: "#494062",
  muted: "#8d859c",
  accent: "#7c5ce8",
  badge: "linear-gradient(135deg,#9d80f2,#7c5ce8)",
  rule: "linear-gradient(90deg,#b9a2f0 0%,rgba(185,162,240,0) 100%)",
  codeBg: "#f4f1ff",
  codeText: "#4a3b78",
  gutter: "#b8afc9",
  decor: "#d8ccf5",
  tableLine: "rgba(124,92,232,.16)",
};

const DARK: CardTokens = {
  frame: "linear-gradient(135deg,#2b2442 0%,#1e1b2c 46%,#2e2649 100%)",
  card: "linear-gradient(165deg,#22202e 0%,#1c1a26 58%,#242134 100%)",
  border: "rgba(167,139,250,.2)",
  shadow: "0 18px 46px rgba(0,0,0,.45)",
  title: "#eae3ff",
  body: "#d7d1e5",
  muted: "#9d96af",
  accent: "#a78bfa",
  badge: "linear-gradient(135deg,#a78bfa,#8b6fe8)",
  rule: "linear-gradient(90deg,#8b6fe8 0%,rgba(139,111,232,0) 100%)",
  codeBg: "#2a2740",
  codeText: "#e2dcff",
  gutter: "#6f6884",
  decor: "#3d3357",
  tableLine: "rgba(167,139,250,.2)",
};

// 装饰保留原有造型；颜色占位符在生成基线时替换成主题字面色值。
// SVG presentation attribute 不支持 var()，所以不能把 var() 留在这里。
const TOP_DECOR = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 290 150" aria-hidden="true">
<g fill="none" stroke="var(--qq-decor)" stroke-width="2" stroke-linecap="round">
<path d="M6 144C70 130 122 106 178 42"/><path d="M38 146C116 138 190 110 284 44"/><path d="M118 132C176 124 226 104 272 70"/>
</g>
<g fill="var(--qq-decor)" opacity=".85">
<g transform="translate(178,42)"><ellipse cx="0" cy="-10" rx="5.5" ry="10"/><ellipse cx="0" cy="-10" rx="5.5" ry="10" transform="rotate(72)"/><ellipse cx="0" cy="-10" rx="5.5" ry="10" transform="rotate(144)"/><ellipse cx="0" cy="-10" rx="5.5" ry="10" transform="rotate(216)"/><ellipse cx="0" cy="-10" rx="5.5" ry="10" transform="rotate(288)"/></g>
<g transform="translate(244,72)" opacity=".8"><ellipse cx="0" cy="-8" rx="4.5" ry="8"/><ellipse cx="0" cy="-8" rx="4.5" ry="8" transform="rotate(72)"/><ellipse cx="0" cy="-8" rx="4.5" ry="8" transform="rotate(144)"/><ellipse cx="0" cy="-8" rx="4.5" ry="8" transform="rotate(216)"/><ellipse cx="0" cy="-8" rx="4.5" ry="8" transform="rotate(288)"/></g>
<g transform="translate(284,44)" opacity=".7"><ellipse cx="0" cy="-7" rx="4" ry="7"/><ellipse cx="0" cy="-7" rx="4" ry="7" transform="rotate(72)"/><ellipse cx="0" cy="-7" rx="4" ry="7" transform="rotate(144)"/><ellipse cx="0" cy="-7" rx="4" ry="7" transform="rotate(216)"/><ellipse cx="0" cy="-7" rx="4" ry="7" transform="rotate(288)"/></g>
</g></svg>`;

// 波浪必须铺满卡片全宽。原先固定 430px，右侧留下断层。
const BOTTOM_DECOR = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 130" preserveAspectRatio="none" aria-hidden="true">
<path d="M0 130V88C40 58 80 66 118 92C160 120 200 96 240 78C300 52 360 70 430 92C490 110 550 78 620 72C680 66 720 90 760 84V130Z" fill="var(--qq-decor)" opacity=".42"/>
<path d="M0 130V104C60 84 100 104 150 118C210 134 280 108 340 106C400 104 450 122 520 116C590 110 650 100 700 112C730 118 748 112 760 116V130Z" fill="var(--qq-decor)" opacity=".28"/>
<path d="M76 58l6 16 16 6-16 6-6 16-6-16-16-6 16-6z" fill="#fff" opacity=".9"/>
<path d="M470 96l4 10 10 4-10 4-4 10-4-10-10-4 10-4z" fill="#fff" opacity=".75"/>
</svg>`;

function svgUrl(svg: string): string {
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}

function tokenBlock(selector: string, t: CardTokens, top: string, bottom: string): string {
  return `${selector}{
--qq-frame-bg:${t.frame};
--qq-card-bg:${t.card};
--qq-border:${t.border};
--qq-shadow:${t.shadow};
--qq-title:${t.title};
--qq-body:${t.body};
--qq-muted:${t.muted};
--qq-accent:${t.accent};
--qq-badge:${t.badge};
--qq-rule:${t.rule};
--qq-code-bg:${t.codeBg};
--qq-code-text:${t.codeText};
--qq-gutter:${t.gutter};
--qq-table-line:${t.tableLine};
--qq-frame-pad:20px;
--qq-frame-radius:42px;
--qq-card-radius:30px;
--qq-card-pad-top:46px;
--qq-card-pad-x:48px;
--qq-card-pad-bottom:150px;
--qq-decor-top-image:${top};
--qq-decor-bottom-image:${bottom};
}`;
}

const paint = (svg: string, color: string) => svg.replace(/var\(--qq-decor\)/g, color);

/** 「经典」：淡紫外框 + 近白内卡。贴图基线默认就是它，阅读框也直接消费这套变量。 */
export const CLASSIC_THEME_CSS =
  tokenBlock(
    ".qq-frame",
    LIGHT,
    svgUrl(paint(TOP_DECOR, LIGHT.decor)),
    svgUrl(paint(BOTTOM_DECOR, LIGHT.decor)),
  ) +
  "\n" +
  tokenBlock(
    '.qq-frame[data-qq-theme="dark"]',
    DARK,
    svgUrl(paint(TOP_DECOR, DARK.decor)),
    svgUrl(paint(BOTTOM_DECOR, DARK.decor)),
  );

/** 「朴素」：灰底白卡、直角、无装饰。 */
export const PLAIN_THEME_CSS = `
.qq-frame{
  --qq-frame-bg:#f4f4f5;--qq-card-bg:#ffffff;  --qq-frame-pad:16px;
  --qq-frame-radius:8px;--qq-card-radius:8px;--qq-border:#e4e4e7;
  --qq-card-pad-top:28px;--qq-card-pad-x:28px;--qq-card-pad-bottom:34px;
  --qq-shadow:none;--qq-title:#27272a;--qq-body:#3f3f46;--qq-muted:#71717a;
  --qq-accent:#52525b;--qq-badge:#a1a1aa;--qq-rule:#d4d4d8;
  --qq-code-bg:#f4f4f5;--qq-code-text:#3f3f46;--qq-gutter:#a1a1aa;
  --qq-table-line:#e4e4e7;
}
.qq-frame[data-qq-theme="dark"]{
  --qq-frame-bg:#18181b;--qq-card-bg:#1f1f23;--qq-border:#3f3f46;
  --qq-shadow:none;--qq-title:#f4f4f5;--qq-body:#e4e4e7;--qq-muted:#a1a1aa;
  --qq-accent:#d4d4d8;--qq-badge:#71717a;--qq-rule:#52525b;
  --qq-code-bg:#27272a;--qq-code-text:#e4e4e7;--qq-gutter:#71717a;
  --qq-table-line:#3f3f46;
}
.qq-decor-top,.qq-decor-bottom,.qq-mascot{display:none}
.qq-title::before{display:none}
.qq-title{padding-left:0}
.qq-code{border-radius:8px}
`;

/**
 * 内置预设的变量层，按 id 索引。贴图导出用 card-css 的完整版，
 * 阅读框只需要这一层（不含 494KB 内联资产）。
 * 新增内置预设时，先在 BUILTIN_PRESET_META 登记，再在这里补变量块。
 */
export const BUILTIN_THEME_CSS: Record<string, string> = {
  classic: CLASSIC_THEME_CSS,
  plain: PLAIN_THEME_CSS,
};
