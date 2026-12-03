#!/usr/bin/env node
// 外观回归测试：字号档位与文字对比度。
//
// 为什么需要它：这两项都是「肉眼看不出错、但一旦错就是全应用级」的属性。
// 字号档位靠 CSS 自定义属性链（--fs-boost → --fs-read-* → calc）传导，
// 任何一环写错（拼错变量名、漏了 calc、覆盖规则优先级不对）都不会报错，
// 只会静默地不生效。对比度同理，改一个色值影响 35 处调用点。
//
// 做法与 test-extract.mjs 一致：用系统 Edge 无头跑真实 Chromium 的样式引擎，
// 由页面自己读 getComputedStyle 后回传 JSON，Node 侧只做断言。
// 期望值写死在本文件里，不从 CSS 反推——否则 CSS 改错了测试会跟着一起错。
//
// 用法：node scripts/test-appearance.mjs
// 环境变量：EDGE_PATH 指定浏览器可执行文件

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

const ROOT = resolve(import.meta.dirname, "..");
const WORK = join(tmpdir(), "qq-appearance-test");

/** 档位 → (期望字号, 期望 boost)。DOM 属性缺失即标准档。 */
const STATES = [
  { name: "normal", attr: null, sizes: { question: 22, body: 15, h2: 18, code: 13, table: 14 } },
  { name: "large", attr: "large", sizes: { question: 24, body: 17, h2: 20, code: 15, table: 16 } },
  { name: "xlarge", attr: "xlarge", sizes: { question: 26, body: 19, h2: 22, code: 17, table: 18 } },
];

/** 选择器 → [标准, 大, 特大] 三档期望字号，单位 px。 */
const EXPECTED = {
  ".turn-question": [22, 24, 26],
  ".turn-answer": [15, 17, 19],
  ".markdown h2": [18, 20, 22],
  ".markdown code": [13, 15, 17],
  ".markdown table": [14, 16, 18],
  ".markdown .code-lang": [11, 13, 15],
  ".markdown .code-copy": [12, 14, 16],
  ".detail-notice": [13, 15, 17],
  ".detail-notice.is-ok": [12, 14, 16],
  ".detail-notice-action": [12, 14, 16],
  ".detail-copy": [12, 14, 16],
  ".detail-empty": [14, 16, 18],
  ".turn-context": [11.5, 13.5, 15.5],
  ".detail-context": [11.5, 13.5, 15.5],
  ".stream-status": [12.5, 14.5, 16.5],
  ".main-input": [14, 16, 18],
};

/** 文字令牌 × 承载它们的表面令牌，两者交叉全部要过 WCAG AA 正文阈值。 */
const TEXT_TOKENS = ["--text-primary", "--text-secondary", "--text-tertiary"];
const SURFACE_TOKENS = ["--surface", "--surface-raised", "--surface-sunken", "--history-bg"];
const MIN_CONTRAST = 4.5;

function findBrowser() {
  const candidates = [
    process.env.EDGE_PATH,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  ].filter(Boolean);
  for (const p of candidates) if (existsSync(p)) return p;
  throw new Error("找不到 Edge/Chrome，可用 EDGE_PATH 指定");
}

/** 去掉 @import：样式是内联注入的，import 路径无意义。 */
function readCss(rel) {
  return readFileSync(join(ROOT, rel), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("@import"))
    .join("\n");
}

const FIXTURE = `
<div class="detail-body">
  <div class="turn-context">上下文摘要</div>
  <div class="turn-question">这是什么问题？</div>
  <div class="turn-answer markdown">
    <p>正文段落</p>
    <h2>小节标题</h2>
    <p>行内 <code>code</code> 与表格：</p>
    <div class="table-wrap"><table><thead><tr><th>列</th></tr></thead><tbody><tr><td>值</td></tr></tbody></table></div>
    <div class="code-block">
      <span class="code-lang">rust</span>
      <button class="code-copy">复制</button>
      <pre><code>fn main() {}</code></pre>
    </div>
  </div>
  <div class="detail-empty">还没有记录</div>
  <div class="detail-notice">通知文本<button class="detail-notice-action">重试</button></div>
  <div class="detail-notice is-ok">成功提示</div>
  <div class="stream-status">正在生成…</div>
  <div class="detail-context">上轮上下文</div>
  <button class="detail-copy">复制</button>
  <textarea class="main-input"></textarea>
</div>
`;

const PAGE_SCRIPT = `
var EXPECTED_KEYS = ${JSON.stringify(Object.keys(EXPECTED))};
var TEXT_TOKENS = ${JSON.stringify(TEXT_TOKENS)};
var SURFACE_TOKENS = ${JSON.stringify(SURFACE_TOKENS)};
var STATES = ${JSON.stringify(STATES.map((s) => s.attr))};

function px(el) {
  return parseFloat(getComputedStyle(el).fontSize);
}

// WCAG 2.x 相对亮度与对比度
function lum(rgb) {
  var c = rgb.map(function (v) {
    var s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  var la = lum(a), lb = lum(b);
  var hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}
function hexToRgb(hex) {
  var h = hex.trim().replace("#", "");
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function tokenRgb(name) {
  var v = getComputedStyle(document.documentElement).getPropertyValue(name);
  if (!v || v.indexOf("#") !== 0) throw new Error("令牌不是十六进制色值：" + name + " = " + v);
  return hexToRgb(v);
}

var out = { sizes: {}, contrast: {} };

// 字号：三档依次切换属性，每档读一次 getComputedStyle 强制重算。
STATES.forEach(function (attr, i) {
  if (attr) document.documentElement.setAttribute("data-text-size", attr);
  else document.documentElement.removeAttribute("data-text-size");
  // 强制一次样式重算，确保读到的是新档位下的值
  void document.documentElement.offsetHeight;
  var row = {};
  EXPECTED_KEYS.forEach(function (sel) {
    var el = document.querySelector(sel);
    row[sel] = el ? px(el) : null;
  });
  out.sizes[i] = row;
});

// 对比度：两种主题各算一遍文字令牌 × 表面令牌
["light", "dark"].forEach(function (theme) {
  document.documentElement.setAttribute("data-theme", theme);
  void document.documentElement.offsetHeight;
  var row = {};
  TEXT_TOKENS.forEach(function (t) {
    SURFACE_TOKENS.forEach(function (s) {
      row[t + " on " + s] = contrast(tokenRgb(t), tokenRgb(s));
    });
  });
  out.contrast[theme] = row;
});

document.body.textContent =
  "OUT:" + btoa(unescape(encodeURIComponent(JSON.stringify(out))));
`;

if (!existsSync(WORK)) mkdirSync(WORK, { recursive: true });
const browser = findBrowser();

const page = [
  "<!DOCTYPE html><html><head><meta charset='utf-8'>",
  `<style>${readCss("src/styles/tokens.css")}</style>`,
  `<style>${readCss("src/styles/global.css")}</style>`,
  `<style>${readCss("src/windows/MainWindow.css")}</style>`,
  "</head><body>",
  FIXTURE,
  "<script>",
  PAGE_SCRIPT,
  "</script></body></html>",
].join("\n");

const pagePath = join(WORK, "appearance.html");
writeFileSync(pagePath, page, "utf8");

const res = spawnSync(
  browser,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${join(WORK, "profile")}`,
    "--virtual-time-budget=3000",
    "--dump-dom",
    pathToFileURL(pagePath).href,
  ],
  { encoding: "utf8", timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
);

const html = res.stdout || "";
const hit = html.match(/OUT:([A-Za-z0-9+/=]+)/);
if (!hit) {
  console.error("浏览器没有产出结果。");
  console.error("stdout 片段:", html.slice(0, 400));
  console.error("stderr:", (res.stderr || "").slice(0, 400));
  process.exit(1);
}
const payload = JSON.parse(Buffer.from(hit[1], "base64").toString("utf8"));

let failed = 0;
const failures = [];

// ── 字号断言 ──
for (const [sel, expected] of Object.entries(EXPECTED)) {
  STATES.forEach((state, i) => {
    const actual = payload.sizes[i]?.[sel];
    if (actual === null || actual === undefined) {
      failed++;
      failures.push(`字号 ${sel} @${state.name}：DOM 中找不到该选择器`);
      return;
    }
    if (Math.abs(actual - expected[i]) > 0.01) {
      failed++;
      failures.push(`字号 ${sel} @${state.name}：期望 ${expected[i]}px，实际 ${actual}px`);
    }
  });
}

// ── 对比度断言 ──
for (const [theme, row] of Object.entries(payload.contrast)) {
  for (const [pair, ratio] of Object.entries(row)) {
    if (ratio < MIN_CONTRAST) {
      failed++;
      failures.push(`对比度 ${theme} ${pair}：${ratio.toFixed(2)}:1 < ${MIN_CONTRAST}:1`);
    }
  }
}

const sizeChecks = Object.keys(EXPECTED).length * STATES.length;
const contrastChecks = Object.keys(payload.contrast.light).length +
  Object.keys(payload.contrast.dark).length;

if (failures.length > 0) {
  console.log(`FAIL\n${failures.map((f) => "  " + f).join("\n")}\n`);
} else {
  console.log("字号矩阵：");
  for (const [sel, expected] of Object.entries(EXPECTED)) {
    const actual = STATES.map((_, i) => payload.sizes[i][sel]);
    console.log(`  ${sel.padEnd(24)} ${actual.map((v) => `${v}px`).join(" → ")}`);
  }
  console.log("\n对比度（最低 3 项）：");
  const all = [];
  for (const [theme, row] of Object.entries(payload.contrast)) {
    for (const [pair, ratio] of Object.entries(row)) all.push([`${theme} ${pair}`, ratio]);
  }
  all.sort((a, b) => a[1] - b[1]);
  for (const [pair, ratio] of all.slice(0, 3)) {
    console.log(`  ${pair.padEnd(46)} ${ratio.toFixed(2)}:1`);
  }
}

console.log(
  `\n字号 ${sizeChecks - failures.filter((f) => f.startsWith("字号")).length}/${sizeChecks} 通过` +
    `，对比度 ${contrastChecks - failures.filter((f) => f.startsWith("对比度")).length}/${contrastChecks} 通过`,
);
process.exit(failed > 0 ? 1 : 0);
