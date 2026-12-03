import type { MouseEvent as ReactMouseEvent } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

/**
 * 代码块复制按钮的点击委托。主窗口与阅读框共用。
 *
 * 按钮是 markdown 渲染进 HTML 的真实 <button>，代码正文不塞进属性——
 * 那份副本会随内容变大，而点击时从 <code> 取一次是常数成本。
 *
 * 返回是否命中按钮，调用方据此决定要不要继续处理同一次点击。
 */
export function copyCodeFromEvent(e: ReactMouseEvent<HTMLElement>): boolean {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-code-copy]");
  if (!btn) return false;
  const code = btn.closest(".code-block")?.querySelector("code")?.textContent ?? "";
  void writeText(code).then(
    () => {
      btn.textContent = "已复制";
      btn.classList.add("is-copied");
      window.setTimeout(() => {
        btn.textContent = "复制";
        btn.classList.remove("is-copied");
      }, 1500);
    },
    () => {
      btn.textContent = "复制失败";
      btn.classList.add("is-error");
      window.setTimeout(() => {
        btn.textContent = "复制";
        btn.classList.remove("is-error");
      }, 3000);
    },
  );
  return true;
}
