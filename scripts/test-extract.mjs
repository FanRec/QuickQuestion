#!/usr/bin/env node
// 抽取回归测试：把 read_reply.js 注入一个模拟 DeepSeek 消息列表的页面，
// 走完整的「定位本轮回复 → 序列化为 Markdown」路径，再与 golden .md 比对。
//
// 为什么用真实 Chromium（系统 Edge）而不是 jsdom：
// 这段代码运行在 WebView2 里，fingerprint 与 Chromium 同源；jsdom 不实现布局、
// 也不实现 innerText，用它测等于测了另一套语义。Edge 无头是零新增依赖的最优解。
//
// 用法：
//   node scripts/test-extract.mjs           跑全部 fixture
//   node scripts/test-extract.mjs --update  重新生成 golden（人工审阅后再提交）
//   node scripts/test-extract.mjs 02-list   只跑名字匹配的 fixture
//
// 环境变量：
//   EDGE_PATH  指定浏览器可执行文件（默认自动查找 Edge）

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

const ROOT = resolve(import.meta.dirname, "..");
// EXTRACT_SCRIPT 用于对照：拿另一份实现跑同一批 fixture，确认测试确实能分辨出差异。
const SCRIPT = process.env.EXTRACT_SCRIPT
  ? resolve(process.env.EXTRACT_SCRIPT)
  : join(ROOT, "src-tauri/src/cdp/read_reply.js");
const FIXTURES = join(ROOT, "scripts/fixtures");
const WORK = join(tmpdir(), "qq-extract-test");
const QUESTION = "请解释一下这个问题";

const argv = process.argv.slice(2);
const update = argv.includes("--update");
const only = argv.filter((a) => !a.startsWith("--"));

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

function runFixture(browser, name, fragment, source) {
  const page = [
    "<!DOCTYPE html><html><head><meta charset='utf-8'></head><body>",
    `<div class="ds-message" id="qq-user">${QUESTION}</div>`,
    `<div class="ds-message" id="qq-assistant">`,
    `<div class="ds-assistant-message-main-content">${fragment}</div>`,
    "</div>",
    "<script>",
    `window.__qqSentText = ${JSON.stringify(QUESTION)};`,
    "window.__qqPrevTexts = [];",
    "window.__qqPrevAnswer = '';",
    "window.__qqPrevCount = 0;",
    `var __out = eval(${JSON.stringify(source)});`,
    "document.body.textContent = 'OUT:' + btoa(unescape(encodeURIComponent(__out)));",
    "</script></body></html>",
  ].join("\n");

  const pagePath = join(WORK, `${name}.html`);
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
    throw new Error(
      `浏览器没有产出结果。\nstdout 片段: ${html.slice(0, 300)}\nstderr: ${(res.stderr || "").slice(0, 300)}`,
    );
  }
  const payload = JSON.parse(Buffer.from(hit[1], "base64").toString("utf8"));
  if (!payload.found) throw new Error("定位失败：脚本没找到本轮回复节点");
  // 空文本必须当失败：否则 golden 会是空文件，测试永远"通过"但实际什么都没抽到。
  if (!payload.text || !payload.text.trim()) throw new Error("抽取结果为空");
  return payload.text;
}

function diff(expected, actual) {
  const a = expected.split("\n");
  const b = actual.split("\n");
  const out = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    if (a[i] === b[i]) continue;
    out.push(`  第 ${i + 1} 行`);
    out.push(`    期望: ${a[i] === undefined ? "<无>" : JSON.stringify(a[i])}`);
    out.push(`    实际: ${b[i] === undefined ? "<无>" : JSON.stringify(b[i])}`);
    if (out.length > 24) break;
  }
  return out.join("\n");
}

if (!existsSync(WORK)) mkdirSync(WORK, { recursive: true });
const browser = findBrowser();
const source = readFileSync(SCRIPT, "utf8");
const files = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".html"))
  .filter((f) => only.length === 0 || only.some((o) => f.includes(o)))
  .sort();

if (files.length === 0) {
  console.error("没有匹配的 fixture");
  process.exit(1);
}

let failed = 0;
for (const file of files) {
  const name = file.replace(/\.html$/, "");
  const fragment = readFileSync(join(FIXTURES, file), "utf8");
  const goldenPath = join(FIXTURES, `${name}.md`);
  let actual;
  try {
    actual = runFixture(browser, name, fragment, source);
  } catch (e) {
    console.log(`FAIL ${name}\n  ${e.message}`);
    failed++;
    continue;
  }
  if (update || !existsSync(goldenPath)) {
    writeFileSync(goldenPath, actual + "\n", "utf8");
    console.log(`UPDATE ${name} (${actual.length} 字符)`);
    continue;
  }
  const expected = readFileSync(goldenPath, "utf8").replace(/\n$/, "");
  if (expected === actual) {
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}\n${diff(expected, actual)}`);
  }
}

console.log(`\n${files.length - failed}/${files.length} 通过`);
process.exit(failed > 0 ? 1 : 0);
