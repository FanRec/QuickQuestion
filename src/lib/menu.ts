/**
 * 右键菜单贴边夹取。
 *
 * 菜单宽高随内容变化（有无「复制选中」、文字长短），写死尺寸的夹取必然随改动漂移：
 * 主窗口此前完全不夹，列表末尾的菜单会被窗口裁掉；悬浮球与阅读框则各自抄了一份
 * 估算宽高。这里在挂载后量一次真实尺寸，超出的部分用 translate 平移回来。
 *
 * translate 不参与布局，不会改变菜单尺寸，因此不必二次测量；只在挂载时算一次，
 * 菜单内容在同一次打开期间是固定的。
 *
 * 用法：`<div className="ctx-menu" ref={clampMenuToViewport} style={{ left, top }} />`。
 */
const EDGE = 6;

export function clampMenuToViewport(el: HTMLDivElement | null): void {
  if (!el || el.style.transform) return;
  const rect = el.getBoundingClientRect();
  // 右侧/下方越界就左移/上移；左侧/上方越界（原点贴边）就右移/下移。
  const dx = Math.max(0, rect.right - window.innerWidth + EDGE);
  const dy = Math.max(0, rect.bottom - window.innerHeight + EDGE);
  const ox = Math.max(0, EDGE - rect.left);
  const oy = Math.max(0, EDGE - rect.top);
  const tx = ox - dx;
  const ty = oy - dy;
  if (tx !== 0 || ty !== 0) el.style.transform = `translate(${tx}px, ${ty}px)`;
}
