#!/usr/bin/env node
// 阅读框复用贴图样式的回归测试。
//
// 为什么需要它：阅读框与贴图的一致性全靠「共享」这一条约定——共享的是同一份
// --qq-* 变量层、同一套类名（.qq-frame/.qq-card/.qq-title/.qq-decor-*）、同一个明暗轴。
// 这些东西坏掉全都不报错：样式表照常加载，只是阅读框悄悄退回自己的配色，
// 换预设时纹丝不动。上一版就是这么错了一轮（只搬了变量、版式另写）。
//
// 测四件事：
//   1. classic 下阅读框的外框/内卡取到的是渐变（不是「没有背景」的兜底）；
//   2. 运行时注入 plain 的变量层（与阅读框换预设同一条路径），两处都变纯色，
//      并且 plain 里针对 .qq-title / .qq-decor-* 的规则自动作用到阅读框；
//   3. 明暗轴：卡根写 data-qq-theme="dark" 就取到暗色 token；
//   4. 海报尺度规则（.qq-title{font-size:40px}）不能把窗口里的问题行撑大。
//
// 期望值写死在本文件里，不从 CSS 反推——否则 CSS 改错了测试会跟着一起错。
//
// 用法：node scripts/test-reader-theme.mjs
// 环境变量：EDGE_PATH 指定浏览器可执行文件
// 需要 Node ≥ 22.18：直接 import 了 src/lib/card-tokens.ts，靠的是 Node 的类型剥离。

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { runPage, stripImports, workDir } from "./lib/headless.mjs";
import { CLASSIC_THEME_CSS, PLAIN_THEME_CSS } from "../src/lib/card-tokens.ts";

const ROOT = resolve(import.meta.dirname, "..");

const readCss = (rel) => stripImports(readFileSync(join(ROOT, rel), "utf8"));

/** 问题行字号：与「正文字号」标准档一致，两套预设下都必须不变。 */
const QUESTION_PX = 13;
/** 42 × 0.62 / 30 × 0.62 / 20 × 0.62 / 16 × 0.62 / 8 × 0.62 */
const CLASSIC_FRAME_RADIUS = 26.04;
const CLASSIC_FRAME_PAD = 12.4;
const PLAIN_FRAME_RADIUS = 4.96;
const PLAIN_FRAME_PAD = 9.92;

// 与 ReaderWindow.tsx 的 JSX 同构。类名漂移由下面的源码断言兜住。
const FIXTURE = `
<div class="reader-root"><div class="reader-card qq-frame" data-qq-theme="light">
  <div class="reader-sheet qq-card">
    <div class="qq-decor-top"></div><div class="qq-decor-bottom"></div>
    <div class="reader-scroll">
      <div class="reader-question qq-title">问题</div>
      <div class="markdown"><p>正文</p></div>
    </div>
  </div>
</div></div>
`;

const PAGE_SCRIPT = `
var PLAIN = ${JSON.stringify(PLAIN_THEME_CSS)};

var card = document.querySelector(".reader-card");
var sheet = document.querySelector(".reader-sheet");
var question = document.querySelector(".reader-question");
var decor = document.querySelector(".qq-decor-top");

function snap() {
  var cs = getComputedStyle(card);
  var qs = getComputedStyle(question);
  return {
    frameImage: cs.backgroundImage,
    frameColor: cs.backgroundColor,
    sheetImage: getComputedStyle(sheet).backgroundImage,
    sheetColor: getComputedStyle(sheet).backgroundColor,
    frameVar: cs.getPropertyValue("--qq-frame-bg").trim(),
    frameRadius: parseFloat(cs.borderTopLeftRadius),
    framePad: parseFloat(cs.paddingTop),
    questionPx: parseFloat(qs.fontSize),
    barDisplay: getComputedStyle(question, "::before").display,
    decorDisplay: getComputedStyle(decor).display,
  };
}

var out = {};

// 阅读框自己的样式表里没有任何字面色值，颜色只能来自注入的变量层。
out.classic = snap();

card.setAttribute("data-qq-theme", "dark");
out.classicDark = snap();
card.setAttribute("data-qq-theme", "light");

// 换预设 = 阅读框那支 useEffect 做的事：追加一个 <style>，旧的移除。
var style = document.createElement("style");
style.textContent = PLAIN;
document.head.appendChild(style);
out.plain = snap();

// 预设里写给 800px 海报的标题规则：允许改色，不许改窗口的字号。
var hostile = document.createElement("style");
hostile.textContent = ".qq-title{font-size:40px;color:#ff0000}";
document.head.appendChild(hostile);
out.hostile = snap();

document.body.textContent =
  "OUT:" + btoa(unescape(encodeURIComponent(JSON.stringify(out))));
`;

const page = [
  "<!DOCTYPE html><html data-theme='light'><head><meta charset='utf-8'>",
  `<style>${readCss("src/styles/tokens.css")}</style>`,
  `<style>${readCss("src/styles/global.css")}</style>`,
  `<style>${readCss("src/styles/markdown.css")}</style>`,
  `<style>${readCss("src/windows/ReaderWindow.css")}</style>`,
  `<style>${CLASSIC_THEME_CSS}</style>`,
  "</head><body>",
  FIXTURE,
  "<script>",
  PAGE_SCRIPT,
  "</script></body></html>",
].join("\n");

const result = runPage(page, { dir: workDir("qq-reader-theme-test"), name: "reader-theme" });

const failures = [];
let checks = 0;
const check = (ok, message) => {
  checks++;
  if (!ok) failures.push(message);
};
const near = (a, b) => Math.abs(a - b) < 0.02;

// 1. classic：外框与内卡都拿到渐变，而不是「没有背景」的兜底。
check(
  result.classic.frameImage.startsWith("linear-gradient") &&
    result.classic.frameImage.includes("rgb(236, 229, 255)"),
  `classic 外框应取到淡紫渐变，实际 ${result.classic.frameImage}`,
);
check(
  result.classic.sheetImage.startsWith("linear-gradient") &&
    result.classic.sheetImage.includes("rgb(255, 255, 255)"),
  `classic 内卡应取到近白渐变，实际 ${result.classic.sheetImage}`,
);
check(
  near(result.classic.frameRadius, CLASSIC_FRAME_RADIUS),
  `classic 外框圆角应折成 ${CLASSIC_FRAME_RADIUS}px，实际 ${result.classic.frameRadius}`,
);
check(
  near(result.classic.framePad, CLASSIC_FRAME_PAD),
  `classic 外框带宽应折成 ${CLASSIC_FRAME_PAD}px，实际 ${result.classic.framePad}`,
);
check(
  result.classic.barDisplay !== "none" && result.classic.decorDisplay !== "none",
  `classic 应显示标题竖条与装饰层，实际竖条 ${result.classic.barDisplay}、装饰 ${result.classic.decorDisplay}`,
);

// 2. 明暗轴：同一个元素换 data-qq-theme，token 跟着换。
check(
  result.classicDark.frameVar.includes("rgb(43, 36, 66)") ||
    result.classicDark.frameVar.includes("#2b2442"),
  `暗色外框 token 应为 #2b2442，实际 ${result.classicDark.frameVar}`,
);

// 3. 换预设：与贴图同一份变量层，落成纯色底；plain 的类规则自动作用到阅读框。
check(
  result.plain.frameImage === "none" && result.plain.frameColor === "rgb(244, 244, 245)",
  `plain 外框应变成 #f4f4f5 纯色，实际 ${result.plain.frameImage} / ${result.plain.frameColor}`,
);
check(
  result.plain.sheetImage === "none" && result.plain.sheetColor === "rgb(255, 255, 255)",
  `plain 内卡应变成白色，实际 ${result.plain.sheetImage} / ${result.plain.sheetColor}`,
);
check(
  near(result.plain.frameRadius, PLAIN_FRAME_RADIUS),
  `plain 外框圆角应折成 ${PLAIN_FRAME_RADIUS}px，实际 ${result.plain.frameRadius}`,
);
check(
  near(result.plain.framePad, PLAIN_FRAME_PAD),
  `plain 外框带宽应折成 ${PLAIN_FRAME_PAD}px，实际 ${result.plain.framePad}`,
);
check(
  result.plain.barDisplay === "none",
  `plain 的 .qq-title::before{display:none} 应作用到阅读框，实际 ${result.plain.barDisplay}`,
);
check(
  result.plain.decorDisplay === "none",
  `plain 的 .qq-decor-*{display:none} 应作用到阅读框，实际 ${result.plain.decorDisplay}`,
);

// 4. 字号归阅读面：两套预设下都一样，海报字号规则也撑不大它。
for (const [name, snap] of [
  ["classic", result.classic],
  ["plain", result.plain],
  ["预设写 .qq-title{font-size:40px}", result.hostile],
]) {
  check(
    near(snap.questionPx, QUESTION_PX),
    `${name} 下问题行字号应保持 ${QUESTION_PX}px，实际 ${snap.questionPx}`,
  );
}

// 5. 源码级：JSX 必须真的挂着这些类名，否则上面的 fixture 测的只是自己。
const tsx = readFileSync(join(ROOT, "src/windows/ReaderWindow.tsx"), "utf8");
for (const cls of ["reader-card qq-frame", "reader-sheet qq-card", "reader-question qq-title", "qq-decor-top", "qq-decor-bottom"]) {
  check(tsx.includes(cls), `ReaderWindow.tsx 里找不到类名组合「${cls}」`);
}
check(
  /data-qq-theme=\{cardTheme\}/.test(tsx),
  "ReaderWindow.tsx 的卡根没有把 data-qq-theme 绑到当前主题",
);

if (failures.length > 0) {
  console.log(`FAIL\n${failures.map((f) => "  " + f).join("\n")}\n`);
  console.log(`阅读框复用 ${failures.length} 项未通过`);
} else {
  const row = (label, snap) =>
    `  ${label.padEnd(28)} 圆角 ${String(snap.frameRadius).padEnd(6)} 带宽 ${String(snap.framePad).padEnd(6)} 字号 ${snap.questionPx}`;
  console.log("贴图样式 → 阅读框：");
  console.log(row("classic / light", result.classic));
  console.log(row("classic / dark", result.classicDark));
  console.log(row("plain / light", result.plain));
  console.log(`  竖条 ${result.classic.barDisplay} → ${result.plain.barDisplay}，装饰 ${result.classic.decorDisplay} → ${result.plain.decorDisplay}`);
  console.log("\n阅读框复用 " + (checks - failures.length) + "/" + checks + " 通过");
}
process.exit(failures.length > 0 ? 1 : 0);
