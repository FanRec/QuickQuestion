/**
 * 渲染后的 markdown 区域点击处理：把链接从 WebView 里摘出来。
 *
 * 不拦截的话，点击回答里的 <a> 会把当前窗口导航到外部站点：应用 UI 直接消失，
 * 外部页面还带着 IPC 权限在这个 WebView 里运行。
 *
 * 返回 href 由调用方决定怎么打开与如何提示失败（主窗口走 notice，气泡走轻提示）；
 * 返回 null 表示这次点击不是链接，调用方可以继续处理自己的逻辑（如代码复制）。
 */
export function markdownLinkHref(e: React.MouseEvent<HTMLElement>): string | null {
  const link = (e.target as HTMLElement).closest("a");
  if (!link) return null;
  e.preventDefault();
  return link.getAttribute("href") ?? "";
}
