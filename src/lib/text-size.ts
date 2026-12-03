/**
 * 阅读区字号档位。与 theme.ts 同构：localStorage 是唯一事实源，DOM 属性只做投影。
 *
 * 为什么要单独一个模块而不是并进 theme.ts：两者状态互不相关（一个管色、一个管字），
 * 合并后模块名与实际职责就开始脱节。跨窗口同步走同一条 storage 事件通道。
 */
export type TextSize = "normal" | "large" | "xlarge";

const KEY = "qq-text-size";

export function loadTextSize(): TextSize {
  const value = localStorage.getItem(KEY);
  return value === "large" || value === "xlarge" ? value : "normal";
}

export function applyTextSize(size: TextSize) {
  localStorage.setItem(KEY, size);
  paint(size);
}

function paint(size: TextSize) {
  // 标准档不写属性：tokens.css 的默认值就是 --fs-boost: 0px，
  // 保持"没有属性 = 标准档"这条等价关系，避免两处各存一份默认值。
  const root = document.documentElement;
  if (size === "normal") root.removeAttribute("data-text-size");
  else root.setAttribute("data-text-size", size);
}

/// 跨窗口同步：设置面板改档位后，其他窗口经 storage 事件重绘（写入方自己不会收到该事件）。
export function watchTextSize() {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) paint(loadTextSize());
  });
}
