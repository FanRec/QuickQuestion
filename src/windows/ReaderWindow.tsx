import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { copyAsImage, copyAsRichText } from "../lib/copy";
import { copyCodeFromEvent } from "../lib/code-block";
import { clampMenuToViewport } from "../lib/menu";
import { createReadingMarkdown } from "../lib/markdown";
import { markdownLinkHref } from "../lib/markdown-links";
import { errText, getExchange, getSettings } from "../lib/api";
import { loadPresetThemeCss } from "../lib/card-presets";
import { CLASSIC_THEME_CSS } from "../lib/card-tokens";
import { onSettingsChanged } from "../lib/events";
import { useThemeName } from "../lib/theme";
import type { Exchange } from "../lib/types";
import { questionLabel } from "../lib/types";
import "./ReaderWindow.css";
import "../styles/markdown.css";
import "../styles/menu.css";

// 与主窗口同一套阅读基线：代码块头栏、语法高亮、宽表滚动。
const md = createReadingMarkdown();

// @tauri-apps/api 只给了 ResizeDirection 的声明、没有导出它，所以这里复制一份形状。
type ResizeDir =
  | "East"
  | "North"
  | "NorthEast"
  | "NorthWest"
  | "South"
  | "SouthEast"
  | "SouthWest"
  | "West";

const RESIZE: [string, ResizeDir][] = [
  ["n", "North"],
  ["s", "South"],
  ["e", "East"],
  ["w", "West"],
  ["ne", "NorthEast"],
  ["nw", "NorthWest"],
  ["se", "SouthEast"],
  ["sw", "SouthWest"],
];

/** 关闭钮的「靠近」半径：以按钮中心为圆心，进来渐显、出去隐藏。 */
const CLOSE_NEAR = 96;

/** 按下即选字的元素：正文里真正承载文字的那些。其余位置（边框、装饰、问题行、
 *  块与块之间的空白）按下就是拖窗。`.katex` 是公式，选中它是常见需求；
 *  链接不列在这里——它由上一条 `button, a` 守卫挡住（要保 click）。 */
const TEXT = [
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "td",
  "th",
  "pre",
  "code",
  "strong",
  "em",
  ".katex",
]
  .map((s) => `.markdown ${s}`)
  .join(",");

/**
 * 单条问答的阅读框。一条问答一张窗口，最多 4 张，由 lib/reader 创建。
 *
 * 界面只有卡片本身：没有顶栏、底栏、问题栏和常驻按钮。
 * 拖动走「正文文字以外的一切」，缩放走四条边与四个角，
 * 关闭钮鼠标靠近才出现，动作收在右键菜单。
 */
export function ReaderWindow() {
  const id = useMemo(
    () => new URLSearchParams(window.location.search).get("id") ?? "",
    [],
  );
  const [exchange, setExchange] = useState<Exchange | null>(null);
  const [error, setError] = useState("");
  // 卡片色板 = 贴图预设的变量层（--qq-*）。默认经典，设置里换了会重新拉。
  const [palette, setPalette] = useState(CLASSIC_THEME_CSS);
  const cardTheme = useThemeName();
  // 首帧渲染完成后才显示窗口并淡入；此前窗口是隐藏的。
  const [shown, setShown] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  // 关闭钮是否可见：由指针到按钮的距离决定，不是悬停在按钮上。
  const [closeNear, setCloseNear] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const closeNearRef = useRef(false);
  // 打开菜单那一刻的选区：点菜单会清掉 DOM 选区，不能等到点「复制」再读。
  const selectionRef = useRef("");
  const toastTimer = useRef<number | undefined>(undefined);

  const close = useCallback(() => {
    void getCurrentWindow().close();
  }, []);

  const showToast = useCallback((text: string) => {
    window.clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = window.setTimeout(() => setToast(null), 1600);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // 内容真相在库里：URL 只带 id，既不传正文，也不依赖跨窗口事件。
  useEffect(() => {
    if (!id) {
      setError("缺少问答标识");
      return;
    }
    let alive = true;
    void getExchange(id).then(
      (ex) => {
        if (!alive) return;
        if (ex) setExchange(ex);
        else setError("该问答已删除");
      },
      (e) => {
        if (!alive) return;
        setError(errText(e));
      },
    );
    return () => {
      alive = false;
    };
  }, [id]);

  const html = useMemo(
    () => (exchange ? md.render(exchange.answerText) : ""),
    [exchange],
  );
  // 标题只算一次：同一个字符串要既当正文又当 title 提示。
  const question = exchange ? questionLabel(exchange) : "";

  // 贴图样式：读设置里的 cardPreset，换成同一套 --qq-* 变量层。
  // 设置面板保存后会广播，已经开着的阅读框也就地跟着换。
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const settings = await getSettings();
        const css = await loadPresetThemeCss(settings.cardPreset);
        if (!controller.signal.aborted) setPalette(css || CLASSIC_THEME_CSS);
      } catch {
        // 预设被删或文件损坏（设置面板对此有同样的提示）：退回经典配色，
        // 至少不是一张没有颜色的卡。
        if (!controller.signal.aborted) setPalette(CLASSIC_THEME_CSS);
      }
    };
    void load();
    void onSettingsChanged(() => void load(), controller.signal);
    return () => controller.abort();
  }, []);

  // 变量层注入 <head>。用 textContent 而不是 innerHTML：用户预设里的
  // `</style>` 不会从标签里逃出去。
  useEffect(() => {
    const style = document.createElement("style");
    style.textContent = palette;
    document.head.appendChild(style);
    return () => style.remove();
  }, [palette]);

  // 首帧提交后再显示窗口：此时样式已加载、卡片已铺满，不会露出 WebView 白底。
  // 不能用 requestAnimationFrame：窗口尚未显示时浏览器会暂停渲染帧，回调可能永不触发。
  useEffect(() => {
    setShown(true);
    void (async () => {
      const win = getCurrentWindow();
      await win.show().catch(() => undefined);
      await win.setFocus().catch(() => undefined);
    })();
  }, []);

  // 已删除/加载失败：给两秒读完提示，然后自己收掉。
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(close, 2200);
    return () => window.clearTimeout(timer);
  }, [error, close]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (menu) setMenu(null);
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, menu]);

  // 拖动：除了「正文里能被选中的文字」，卡上任何地方按下都能拖。
  // 边框、装饰层、问题行、正文块之间的空白、内容不满一屏时的下方空白都是把手；
  // 文字上按下仍然是选字——阅读窗口里「在文字上拖 = 选中」是本能，不该为了拖窗
  // 先让用户按修饰键。想从正文拖就按住 Shift（Shift 在这里读作「我要拖窗」，
  // 不再扩展选区）。
  //
  // 为什么不用右键：Win32 的窗口移动环是左键驱动的，tao 走的正是
  // ReleaseCapture + PostMessage(WM_NCLBUTTONDOWN, HTCAPTION)，从右键发起会停在
  // 那里等左键松开——表现为窗口跟着鼠标直到你随便点一下左键。中键同理，已删。
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-no-drag]")) return;
    // 按在卡上任何地方都收起菜单：拖动抢走鼠标捕获后不会再有点击事件，
    // 原先挂在根节点的 onClick 收不到，只能在这里收。
    setMenu(null);
    // 按钮与链接必须让开：拖动是在 pointerdown 里立刻发起的，抢走鼠标捕获后
    // 后续的 click 就不会来了（代码块的「复制」首当其冲）。
    if (target.closest("button, a")) return;
    // 原生滚动条不是 DOM 子元素，按住滚动条时事件落在 .reader-scroll 自己身上。
    // 不排除这一条，掐住滚动条也会把窗口拖走。
    const scroll = target.closest(".reader-scroll");
    if (scroll) {
      const rect = scroll.getBoundingClientRect();
      if (e.clientX - rect.left >= scroll.clientWidth) return;
    }
    if (!e.shiftKey && target.closest(TEXT)) return;
    void getCurrentWindow().startDragging();
  };

  // 靠近才显关闭钮。只在跨过阈值时改状态：每次 pointermove 都 setState 会让
  // 整张卡（含渲染好的 Markdown）跟着重渲染。
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const btn = closeRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const near = dx * dx + dy * dy < CLOSE_NEAR * CLOSE_NEAR;
    if (near === closeNearRef.current) return;
    closeNearRef.current = near;
    setCloseNear(near);
  };

  const onPointerLeave = () => {
    if (!closeNearRef.current) return;
    closeNearRef.current = false;
    setCloseNear(false);
  };

  const openMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if ((e.target as HTMLElement).closest(".ctx-menu")) return;
    // 点菜单会清掉 DOM 选区，先把选中内容取出来。
    selectionRef.current = window.getSelection()?.toString() ?? "";
    setMenu({ x: e.clientX, y: e.clientY });
  };

  const copy = async () => {
    setMenu(null);
    const selected = selectionRef.current;
    try {
      if (selected.trim()) {
        await writeText(selected);
        showToast("已复制选中");
        return;
      }
      if (!exchange) return;
      await copyAsRichText(exchange.id);
      showToast("已复制全文");
    } catch (e) {
      showToast(`复制失败：${errText(e)}`);
    }
  };

  // 贴图：把这条问答渲染成 PNG 放进剪贴板。名字不叫 paste——本文件里
  // 「粘贴」是另一件事（lib/paste 处理输入框里的图片）。
  const copyImage = async () => {
    setMenu(null);
    if (!exchange) return;
    try {
      const image = await copyAsImage(exchange.id);
      showToast(`已贴图 ${image.width}×${image.height}`);
    } catch (e) {
      showToast(`贴图失败：${errText(e)}`);
    }
  };

  const onBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const href = markdownLinkHref(e);
    if (href !== null) {
      void openUrl(href).catch(() => undefined);
      return;
    }
    copyCodeFromEvent(e);
  };

  return (
    <div className="reader-root">
      <div
        className={`reader-card qq-frame${shown ? " is-ready" : ""}`}
        data-qq-theme={cardTheme}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onContextMenu={openMenu}
      >
        {/* 类名与贴图共用：.qq-frame / .qq-card / .qq-title / .qq-decor-*，
            预设里针对这些类的规则在这里同样生效。 */}
        <div className="reader-sheet qq-card">
          <div className="qq-decor-top" />
          <div className="qq-decor-bottom" />
          <div className="reader-scroll qq-scroll">
            {question && (
              <div className="reader-question qq-title" title={question}>
                {question}
              </div>
            )}
            {error ? (
              <div className="reader-empty">{error}</div>
            ) : (
              <div
                className="markdown"
                onClick={onBodyClick}
                dangerouslySetInnerHTML={{ __html: html }}
              />
            )}
          </div>
        </div>

        <button
          ref={closeRef}
          type="button"
          className={`reader-close${closeNear ? " is-near" : ""}`}
          data-no-drag
          title="关闭（Esc）"
          aria-label="关闭"
          onClick={close}
        >
          {/* 两笔故意不等斜率（0.71 与 -1.16）、不等长，整笔再歪 5° 放着：
              交叉点不在正中，像随手划的叉。 */}
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
            <path
              d="M4.8 6.6l14.4 10.2M18.8 4.8L6.2 19.4"
              stroke="currentColor"
              strokeWidth="3.4"
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </button>

        {toast && <div className="reader-toast">{toast}</div>}

        {RESIZE.map(([cls, dir]) => (
          <div
            key={cls}
            className={`reader-rz reader-rz--${cls}`}
            data-no-drag
            onPointerDown={(e) => {
              e.stopPropagation();
              if (e.button !== 0) return;
              void getCurrentWindow().startResizeDragging(dir);
            }}
          />
        ))}

        {menu && (
          <div
            className="ctx-menu"
            ref={clampMenuToViewport}
            style={{ left: menu.x, top: menu.y }}
            data-no-drag
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button type="button" className="ctx-item" onClick={() => void copy()}>
              {selectionRef.current ? "复制选中" : "复制全文"}
            </button>
            <button type="button" className="ctx-item" onClick={() => void copyImage()}>
              贴图
            </button>
            <div className="ctx-divider" />
            <button type="button" className="ctx-item" onClick={close}>
              关闭
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
