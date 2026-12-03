import { invoke } from "@tauri-apps/api/core";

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
