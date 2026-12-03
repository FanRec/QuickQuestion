import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { copyAsImage, copyAsRichText } from "../lib/copy";
import { copyCodeFromEvent } from "../lib/code-block";
import { clampMenuToViewport } from "../lib/menu";
import { createReadingMarkdown } from "../lib/markdown";
import { markdownLinkHref } from "../lib/markdown-links";
import { errText, getExchange } from "../lib/api";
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

/** 右侧留给滚动条的条带宽度：落在里面不触发窗口拖动。 */
const RIGHT_STRIP = 20;

/**
 * 单条问答的阅读框。一条问答一张窗口，最多 4 张，由 lib/reader 创建。
 *
 * 界面只有卡片本身：没有顶栏、底栏、问题栏和常驻按钮。
 * 拖动走内边距环，缩放走外缘 8px，关闭钮 hover 才出现，动作收在右键菜单。
 */
export function ReaderWindow() {
  const id = useMemo(
    () => new URLSearchParams(window.location.search).get("id") ?? "",
    [],
  );
  const [exchange, setExchange] = useState<Exchange | null>(null);
  const [error, setError] = useState("");
  // 首帧渲染完成后才显示窗口并淡入；此前窗口是隐藏的。
  const [shown, setShown] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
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

  // 拖动：只有内边距环算把手，正文区一律留给选字与滚动。
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 1) {
      e.preventDefault();
      void getCurrentWindow().startDragging();
      return;
    }
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("[data-no-drag]") || target.closest(".reader-scroll")) return;
    // 右侧滚动条条带内不起拖，避免按滚动条把整窗搬走。
    if (e.clientX >= window.innerWidth - RIGHT_STRIP) return;
    void getCurrentWindow().startDragging();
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

  const paste = async () => {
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
    <div className="reader-root" onClick={() => menu && setMenu(null)}>
      <div
        className={`reader-card${shown ? " is-ready" : ""}`}
        onPointerDown={onPointerDown}
        onContextMenu={openMenu}
      >
        <div className="reader-scroll">
          {exchange && (
            <div className="reader-question" title={questionLabel(exchange)}>
              {questionLabel(exchange)}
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

        <button
          type="button"
          className="reader-close"
          data-no-drag
          title="关闭（Esc）"
          aria-label="关闭"
          onClick={close}
        >
          <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
            <path
              d="M6 6l12 12M18 6L6 18"
              stroke="currentColor"
              strokeWidth="2.2"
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
            <button type="button" className="ctx-item" onClick={() => void paste()}>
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
