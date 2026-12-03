import { getAllWebviewWindows, WebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  currentMonitor,
  getCurrentWindow,
  primaryMonitor,
} from "@tauri-apps/api/window";
import { setWindowBounds } from "./api";

/**
 * 阅读框：一条问答一张独立窗口，最多同时 4 张。
 *
 * 为什么是窗口而不是气泡变大：气泡活在 panel（320 宽、右下角锚定、尺寸由球驱动）
 * 或 Alt+Q 的临时输入条里，原地放大必然牵动球的位置，且收起时会被窗口裁掉。
 *
 * 几何一律在物理像素里算，复用 set_window_bounds（已按平台处理先移后缩），
 * 不赌 JS 构造参数的逻辑/物理语义。窗口隐藏创建、定位完成后，由阅读框在首帧
 * 渲染后自行显示——早于页面加载执行 show 会露出 WebView 的白色底。
 */

export const READER_MAX = 4;

const LABEL_PREFIX = "reader-";
const WIDTH = 560;
const HEIGHT = 640;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;
const EDGE_GAP = 8;
const CASCADE = 24;
const CREATE_TIMEOUT = 4000;

export type ReaderAnchor = { left: number; top: number };

export type OpenReaderResult =
  | { ok: true }
  | { ok: false; reason: "limit" | "failed"; message?: string };

/** 同一锚点连续打开会完全重叠：按当前张数错开，用户拖过之后不再自动排。 */
function cascadeOffset(count: number): number {
  return CASCADE * (count % READER_MAX);
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

async function readerCount(): Promise<number> {
  try {
    const all = await getAllWebviewWindows();
    return all.filter((w) => w.label.startsWith(LABEL_PREFIX)).length;
  } catch {
    // 拿不到列表不该阻断打开：退化成不计数，真正的问题会在创建窗口时暴露。
    return 0;
  }
}

/** 等窗口真正建立；超时或 error 事件都算失败，避免调用方永远悬挂。 */
function waitCreated(win: WebviewWindow): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: number | undefined;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(ok);
    };
    timer = window.setTimeout(() => done(false), CREATE_TIMEOUT);
    void win.once("tauri://created", () => done(true));
    void win.once("tauri://error", () => done(false));
  });
}

type Bounds = { x: number; y: number; width: number; height: number };

/**
 * 以气泡左上角为锚点，把阅读框摆到工作区内。
 * 锚点来自当前窗口的物理位置 + 元素相对窗口的 CSS 像素，统一乘缩放系数。
 */
async function computeBounds(anchor: ReaderAnchor, count: number): Promise<Bounds> {
  const win = getCurrentWindow();
  const [scale, origin, monitor] = await Promise.all([
    win.scaleFactor(),
    win.outerPosition(),
    currentMonitor().catch(() => null),
  ]);
  // 窗口还没上屏时 currentMonitor 可能为 null，退回主屏而不是抛错。
  const area = (monitor ?? (await primaryMonitor().catch(() => null)))?.workArea;

  const gap = Math.round(EDGE_GAP * scale);
  // 拿不到工作区时给一个保守的 1280×800，只为不阻断打开。
  const work = area
    ? { x: area.position.x, y: area.position.y, w: area.size.width, h: area.size.height }
    : { x: 0, y: 0, w: Math.round(1280 * scale), h: Math.round(800 * scale) };

  const maxW = Math.max(1, work.w - gap * 2);
  const maxH = Math.max(1, work.h - gap * 2);
  const width = Math.max(
    Math.round(MIN_WIDTH * scale),
    Math.min(Math.round(WIDTH * scale), maxW),
  );
  // 默认占工作区七成高，但不低于最小高度、也不超出工作区。
  const height = Math.max(
    Math.round(MIN_HEIGHT * scale),
    Math.min(Math.round(HEIGHT * scale), Math.round(work.h * 0.7), maxH),
  );

  const offset = Math.round(cascadeOffset(count) * scale);
  const anchorX = origin.x + Math.round(anchor.left * scale) + offset;
  const anchorY = origin.y + Math.round(anchor.top * scale) + offset;
  const x = clamp(anchorX, work.x + gap, work.x + work.w - width - gap);
  const y = clamp(anchorY, work.y + gap, work.y + work.h - height - gap);

  return { x: Math.round(x), y: Math.round(y), width, height };
}

/**
 * 打开一条问答的阅读框。同一条已在屏上则置顶，不再开第二张。
 * `anchor` 传元素相对当前窗口的矩形（getBoundingClientRect 的前两项）。
 */
export async function openReader(
  id: string,
  anchor: ReaderAnchor,
): Promise<OpenReaderResult> {
  const label = `${LABEL_PREFIX}${id}`;

  const existing = await WebviewWindow.getByLabel(label).catch(() => null);
  if (existing) {
    try {
      await existing.show();
      await existing.setFocus().catch(() => undefined);
      return { ok: true };
    } catch {
      // 用户刚关掉、窗口正在销毁：落到下面的新建流程，而不是静默当成成功。
    }
  }

  const count = await readerCount();
  if (count >= READER_MAX) return { ok: false, reason: "limit" };

  let bounds: Bounds;
  try {
    bounds = await computeBounds(anchor, count);
  } catch (e) {
    return {
      ok: false,
      reason: "failed",
      message: e instanceof Error ? e.message : String(e),
    };
  }

  const win = new WebviewWindow(label, {
    url: `index.html?window=reader&id=${encodeURIComponent(id)}`,
    title: "QuickQuestion",
    // 刻意不传 x/y：构造选项是逻辑像素，而定位统一走 setWindowBounds 的物理像素
    // 路径（和面板/输入条一致）。先隐藏创建，等窗口建好、摆好位再显示，
    // 否则会在 (0,0) 闪一帧。
    visible: false,
    focus: false,
    resizable: true,
    decorations: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    // Windows 上 shadow:true 会给无边框窗加一条 1px 白边，与浅色卡片冲突；
    // 边界由卡片自身的 1px 描边负责。
    shadow: false,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
  });

  if (!(await waitCreated(win))) {
    await win.close().catch(() => undefined);
    return { ok: false, reason: "failed", message: "阅读框创建超时" };
  }

  try {
    await setWindowBounds({
      label,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });
  } catch (e) {
    await win.close().catch(() => undefined);
    return {
      ok: false,
      reason: "failed",
      message: e instanceof Error ? e.message : String(e),
    };
  }

  // 卡片初始 opacity:0。窗口在这里只负责摆位，显示由阅读框自己在
  // 首次渲染后触发——早于页面加载执行 show 会露出 WebView 的白色底。
  return { ok: true };
}
