import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

export type ThemeMode = "system" | "light" | "dark";

const KEY = "qq-theme";

export function isThemeMode(value: string): value is ThemeMode {
  return value === "system" || value === "light" || value === "dark";
}

export function loadTheme(): ThemeMode {
  const value = localStorage.getItem(KEY) ?? "";
  return isThemeMode(value) ? value : "system";
}

export function applyTheme(mode: ThemeMode) {
  localStorage.setItem(KEY, mode);
  paint(mode);
}

/**
 * 主题的唯一提交入口：设置面板与托盘子菜单都走这里。
 * 顺序不能反——先落 localStorage 再回报后端，否则托盘勾选态可能领先于真实主题。
 */
export function commitTheme(mode: ThemeMode) {
  applyTheme(mode);
  syncThemeChecks(mode);
}

/** 把已生效的主题回报给后端，仅用于同步托盘勾选态（纯展示，不参与判定）。 */
export function syncThemeChecks(mode: ThemeMode = loadTheme()) {
  // 失败无副作用：上色与持久化都已完成，最多托盘勾选滞后到下次启动。
  void invoke("sync_theme", { mode }).catch(() => undefined);
}

function paint(mode: ThemeMode) {
  const root = document.documentElement;
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const dark = mode === "dark" || (mode === "system" && systemDark);
  root.setAttribute("data-theme", dark ? "dark" : "light");
}

/// 跨窗口同步：localStorage 变化与系统主题变化都重新绘制。
export function watchTheme() {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) paint(loadTheme());
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (loadTheme() === "system") paint("system");
  });
}

/**
 * 当前生效的明暗。卡片变量层（card-tokens）按 `.qq-frame[data-qq-theme]` 取值，
 * 而 data-theme 只写在 :root 上，所以消费方要把同一个事实投影到自己的属性上。
 * 跟着属性走而不是只读一次：阅读框开着的时候换主题，卡面要立刻跟上。
 */
export function useThemeName(): "light" | "dark" {
  const read = (): "light" | "dark" =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const [name, setName] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setName(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return name;
}
