import type { MouseEvent as ReactMouseEvent } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

// 复位定时器按按钮记账：1.5s 内连点两次时，第一次的 timer 不能把第二次的
// 「已复制」提前清掉。按钮被移除后条目随 GC 回收，无需显式清理。
const feedbackTimers = new WeakMap<HTMLButtonElement, number>();

function resetFeedbackLater(btn: HTMLButtonElement, delay: number) {
  const prev = feedbackTimers.get(btn);
  if (prev !== undefined) window.clearTimeout(prev);
  feedbackTimers.set(
    btn,
    window.setTimeout(() => {
      btn.textContent = "复制";
      btn.classList.remove("is-copied", "is-error");
      feedbackTimers.delete(btn);
    }, delay),
  );
}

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
      btn.classList.remove("is-error");
      btn.textContent = "已复制";
      btn.classList.add("is-copied");
      resetFeedbackLater(btn, 1500);
    },
    () => {
      btn.classList.remove("is-copied");
      btn.textContent = "复制失败";
      btn.classList.add("is-error");
      resetFeedbackLater(btn, 3000);
    },
  );
  return true;
}
