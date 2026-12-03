// 无头 Chromium 跑页面的共用壳。
//
// 两个回归脚本（test-extract / test-appearance）都需要「把页面落盘 → 跑系统浏览器 →
// 从 DOM 里读回 base64 的 JSON」。之前各抄一份，浏览器查找顺序与启动参数会随之漂移，
// 加一处修复要记得改两遍。抽出来的只有这一段，各脚本自己的断言与 fixture 仍各自持有。
//
// 为什么用系统 Edge/Chrome 而不是 jsdom：被测代码运行在 WebView2 里，与 Chromium 同源；
// jsdom 不实现布局、innerText、也不实现级联后的 getComputedStyle，用它测等于测了另一套语义。

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** 页面结果标记：脚本把 base64(JSON) 写进 body.textContent，前缀必须是它。 */
const RESULT_PREFIX = "OUT:";

/** 每个脚本一个独立工作目录，避免多个测试并发时互相覆盖页面与浏览器 profile。 */
export function workDir(name) {
  return join(tmpdir(), name);
}

export function findBrowser() {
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

/**
 * 落盘并执行页面，返回页面写出的 JSON。
 * 页面约定：执行完把自己要交回的结果 btoa(JSON) 写进 `document.body.textContent`。
 */
export function runPage(pageHtml, { dir, name }) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const pagePath = join(dir, `${name}.html`);
  writeFileSync(pagePath, pageHtml, "utf8");

  const res = spawnSync(
    findBrowser(),
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${join(dir, "profile")}`,
      // 给页面内的同步脚本足够时间跑完、样式重算落地，再 dump DOM。
      "--virtual-time-budget=3000",
      "--dump-dom",
      pathToFileURL(pagePath).href,
    ],
    { encoding: "utf8", timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
  );

  const html = res.stdout || "";
  const hit = html.match(new RegExp(`${RESULT_PREFIX}([A-Za-z0-9+/=]+)`));
  if (!hit) {
    throw new Error(
      `浏览器没有产出结果。\nstdout 片段: ${html.slice(0, 300)}\nstderr: ${(res.stderr || "").slice(0, 300)}`,
    );
  }
  return JSON.parse(Buffer.from(hit[1], "base64").toString("utf8"));
}

/** 页面内联样式时要去掉 @import：样式是直接拼进 <style> 的，import 路径无意义。 */
export function stripImports(css) {
  return css
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("@import"))
    .join("\n");
}
