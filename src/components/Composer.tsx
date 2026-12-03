import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { copyAsImage, copyAsRichText } from "../lib/copy";
import { createMarkdown, withTableWrapper } from "../lib/markdown";
import { markdownLinkHref } from "../lib/markdown-links";
import {
  activeSession,
  cancelMessage,
  errKind,
  errText,
  getSettings,
  sendMessage,
} from "../lib/api";
import {
  emitRefresh,
  emitSelect,
  onActive,
  onHotkeyInput,
  onSettingsChanged,
  onStream,
} from "../lib/events";
import { hasImageFiles, savePastedImages } from "../lib/paste";
import { openReader, READER_MAX } from "../lib/reader";
import { showWindow } from "../lib/windows";
import mascotFace from "../assets/mascot-face.png";
import "./Composer.css";

// 与主窗口共用同一套渲染基线（含高亮与表格包裹），只有尺寸相关的样式不同。
const md = createMarkdown({ highlight: true });
withTableWrapper(md);

/** 内容高度变化时上报，宿主窗口据此调整自身尺寸。 */
export type ComposerProps = {
  /** inline：内嵌在球窗口里；window：独占一个可拖动窗口。 */
  variant: "inline" | "window";
  onContentHeight: (height: number) => void;
  /** 窗口版收起用；inline 版由球控制形态，不传。 */
  onClose?: () => void;
  /** 回复状态上报：inline 版宿主据此决定收起是否要让位；不传则不上报。 */
  onBusyChange?: (busy: boolean) => void;
};

/**
 * 输入条 + 回复气泡。悬浮球内嵌一份、Alt+Q 独立窗口再跑一份，
 * 两份实例状态互不相干，但外观与行为完全一致。
 */
export function Composer({ variant, onContentHeight, onClose, onBusyChange }: ComposerProps) {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<string | undefined>(undefined);
  const [streaming, setStreaming] = useState(false);
  const [images, setImages] = useState<string[]>([]);
  const [deepThink, setDeepThink] = useState(false);
  const [webSearch, setWebSearch] = useState(false);
  const [newSession, setNewSession] = useState(false);
  const [activeId, setActiveId] = useState("");
  const [activeTitle, setActiveTitle] = useState("");
  const [exchangeId, setExchangeId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pasted, setPasted] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [pasteFailed, setPasteFailed] = useState(false);
  // 阅读框被拒（超过上限/创建失败）时的临时说明；不写 error，否则会顶掉当前回答。
  const [readerHint, setReaderHint] = useState<string | null>(null);
  // 防止连点两次放大：两条并发创建会撞同一个窗口 label。
  const [readerOpening, setReaderOpening] = useState(false);
  // 独立窗口整体自动收起秒数；0 表示永不。仅 window 变体生效。
  const [popupHideSecs, setPopupHideSecs] = useState(0);
  // 每次 Alt+Q 唤起 +1，用于重置独立窗口的空闲计时。
  const [wakeTick, setWakeTick] = useState(0);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  // 内容根节点：用它实测高度上报给宿主窗口。
  const bodyRef = useRef<HTMLDivElement>(null);
  // 放大时用气泡的实际矩形作锚点，阅读框从它左上角长出来。
  const bubbleRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const hintTimer = useRef<number | undefined>(undefined);
  // hideSecs 用 ref 读取：stream effect 不依赖它，否则设置变更会触发 cleanup
  // 清掉已排定的隐藏计时器，导致当前回答永不自动消失。
  const hideSecsRef = useRef(5);
  const streamingRef = useRef(false);
  // 后端事件是全局广播；只接收本实例这一轮的事件，避免旧轮结果串进来。
  const pendingExchangeIdRef = useRef<string | null>(null);
  const dragRef = useRef({ x: 0, y: 0, moved: false });

  const bubbleShown = streaming || answer !== null || error !== null;
  // 只在回复结束后解析一次：流式期间每来一段 delta 都重排 Markdown 与公式既慢又抖，
  // 而那时用户看的是「在不在动」。streaming 进依赖，结束后恰好重算一次。
  const answerHtml = useMemo(
    () => (answer && !streaming ? md.render(answer) : ""),
    [answer, streaming],
  );
  // 只认结构化错误码：后端登录类错误统一带 loginRequired，不再靠文案猜。
  const needLogin = errorKind === "loginRequired";
  // 发出请求但还没收到任何流式文本：显示骨架屏，比空白气泡友好。
  const pending = streaming && !answer;

  const refreshActive = () => {
    void activeSession()
      .then((s) => {
        setActiveId(s?.id ?? "");
        setActiveTitle(s?.title ?? "");
      })
      .catch(() => undefined);
  };

  // 配置随时可能变（设置页保存、或窗口重开），所以做成可重读的。
  const loadSettings = () => {
    void getSettings()
      .then((s) => {
        hideSecsRef.current = s.bubbleHideSecs;
        setPopupHideSecs(s.popupHideSecs);
      })
      .catch(() => undefined);
  };

  useEffect(() => {
    inputRef.current?.focus();
    refreshActive();
    loadSettings();
    const ac = new AbortController();
    // 设置变化两套实例都要跟随：球里的输入条开着时，用户在设置页改了自动消失秒数，
    // 不该等到收起重开才生效。
    onSettingsChanged(loadSettings, ac.signal);
    // 只有独立窗口版响应唤起（inline 版由球的形态控制显隐）。
    if (variant === "window") {
      onHotkeyInput(() => {
        setWakeTick((n) => n + 1);
        // 每次唤起都重读，防止用户改完设置后窗口没重新挂载。
        loadSettings();
        // 活跃会话可能已被别处改掉（网页里直接换了会话、或主窗口右键切换），
        // 唤起时重拉一次，避免接续显示停留在过期会话。
        refreshActive();
      }, ac.signal);
    }
    return () => ac.abort();
  }, [variant]);

  // 内容高度用实测而非公式：公式一旦和真实渲染差几像素，窗口就会裁掉内容。
  // Alt+Q 唤起时宿主会把窗口重置为占位高度，而 body 自身尺寸不变时
  // ResizeObserver 不会触发，所以唤醒和内容变化时都要主动补报一次。
  const reportHeight = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    onContentHeight(Math.ceil(el.getBoundingClientRect().height));
  }, [onContentHeight]);

  // 回复状态上报给宿主：inline 版收起会卸载本组件、把流式气泡一起带走，
  // 宿主需要知道何时该拒绝收起。
  useEffect(() => {
    onBusyChange?.(streaming);
  }, [onBusyChange, streaming]);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    reportHeight();
    const ro = new ResizeObserver(reportHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [reportHeight]);

  useEffect(() => {
    reportHeight();
  }, [reportHeight, wakeTick, bubbleShown, answer, error, streaming, images.length, activeTitle, newSession]);

  useEffect(() => {
    const ac = new AbortController();
    onStream((payload) => {
      // 后端在启动轮询前广播本轮 id。IPC 返回可能更慢，先认领 id，
      // 否则早到的 delta 会被 pendingExchangeIdRef=null 吞掉，气泡永久停在思考中。
      if (payload.type === "start") {
        if (streamingRef.current && !pendingExchangeIdRef.current) {
          pendingExchangeIdRef.current = payload.exchangeId;
        }
        return;
      }
      // 只处理本实例发起的问答，避免两个实例互相污染。
      if (!streamingRef.current) return;
      // 后端是全局广播：只认本轮 exchangeId，旧轮残留事件直接丢。
      const mine = pendingExchangeIdRef.current;
      if (!mine || payload.exchangeId !== mine) return;
      if (payload.type === "delta") {
        setAnswer(payload.text);
      } else if (payload.type === "done") {
        streamingRef.current = false;
        onBusyChange?.(false);
        setExchangeId(payload.exchangeId);
        setAnswer(payload.text);
        setStreaming(false);
        void emitRefresh();
        window.clearTimeout(hideTimer.current);
        const secs = hideSecsRef.current;
        if (secs > 0) {
          hideTimer.current = window.setTimeout(() => setAnswer(null), secs * 1000);
        }
      } else {
        streamingRef.current = false;
        onBusyChange?.(false);
        setError(payload.message);
        setErrorKind(payload.kind);
        setStreaming(false);
      }
    }, ac.signal);

    onActive((payload) => {
      // payload 的 sessionId/title 是后端落库后发出的权威值，直接采用。
      // 不再回拉 active_session：那时网页 URL 可能还没切稳，空结果会把
      // sessionId 覆盖成空串，导致接续行消失、下次发送误判为新会话。
      setActiveId(payload.sessionId);
      setActiveTitle(payload.title);
    }, ac.signal);

    return () => {
      ac.abort();
      window.clearTimeout(hideTimer.current);
      window.clearTimeout(hintTimer.current);
    };
  }, []);

  // 独立窗口空闲自动收起：不打扰正在输入或正在看回复的人。
  // 条件全部不满足才开始计时，任一状态变化就取消计时。
  useEffect(() => {
    if (variant !== "window" || popupHideSecs <= 0) return;
    const busy = text.trim().length > 0 || images.length > 0 || streaming || bubbleShown;
    if (busy) return;
    const timer = window.setTimeout(() => onClose?.(), popupHideSecs * 1000);
    return () => window.clearTimeout(timer);
  }, [variant, popupHideSecs, wakeTick, text, images.length, streaming, bubbleShown, onClose]);

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    // 只认粘贴进来的图片；无图片走浏览器默认粘贴。
    // preventDefault 必须在同步阶段调用，事件派发不会等 async handler。
    if (!hasImageFiles(e.clipboardData)) return;
    e.preventDefault();
    void savePastedImages(e.clipboardData).then(({ paths, errors }) => {
      setImages((prev) => [...prev, ...paths]);
      if (errors.length > 0) setError(errors.join("\n"));
    });
  };

  const submit = async () => {
    if (streamingRef.current) return;
    const value = text.trim();
    if (!value && images.length === 0) return;
    // 上一轮回答的自动隐藏计时器必须清掉：否则在 hideSecs 内连发时，
    // 旧计时器到点会把本轮新回答也 setAnswer(null) 清空。
    window.clearTimeout(hideTimer.current);
    hideTimer.current = undefined;
    setAnswer("");
    setError(null);
    setErrorKind(undefined);
    setExchangeId(null);
    streamingRef.current = true;
    // 宿主（球窗口）要在 IPC 往返之前就知道忙，否则 Alt+Q 抢焦点时
    // 会先收起输入条、再让 isSending 返回 true，把正在进行的回复一起卸载。
    onBusyChange?.(true);
    setStreaming(true);
    pendingExchangeIdRef.current = null;
    setText("");
    if (inputRef.current) {
      inputRef.current.style.height = "24px";
    }
    const sentImages = images;
    setImages([]);
    try {
      const result = await sendMessage({
        text: value,
        files: sentImages,
        deepThink,
        webSearch,
        sessionId: activeId,
        newSession,
      });
      pendingExchangeIdRef.current = result.exchangeId;
      setNewSession(false);
    } catch (e) {
      streamingRef.current = false;
      onBusyChange?.(false);
      // 失败要把文字和图片还回输入条：它们只在这一处持有，清掉就等于让用户重打重贴。
      // 撑高要等回填渲染提交后再按 scrollHeight 重算（发送时已重置为 24px）。
      setText(value);
      setImages(sentImages);
      window.requestAnimationFrame(() => {
        if (inputRef.current) autoGrow(inputRef.current);
      });
      setError(errText(e));
      setErrorKind(errKind(e));
      setStreaming(false);
    }
  };

  // 打断：丢弃本轮接收。必须清 answer，否则 bubbleShown 因 answer !== null 恒真，
  // 气泡残留且 hideTimer 只在 done 分支排定，独立窗口还会因此判为 busy 永不收起。
  const cancel = () => {
    void cancelMessage();
    streamingRef.current = false;
    onBusyChange?.(false);
    setStreaming(false);
    setAnswer(null);
    setExchangeId(null);
    window.clearTimeout(hideTimer.current);
  };

  // 高度变化由 ResizeObserver 自动上报，这里只管把 textarea 撑开。
  const autoGrow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  };

  const copyAnswer = async () => {
    if (!exchangeId) return;
    try {
      await copyAsRichText(exchangeId);
      setCopyFailed(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // 同贴图：不写 setError，避免把当前回答替换成错误态、隐藏操作按钮。
      setCopyFailed(true);
      window.setTimeout(() => setCopyFailed(false), 2500);
    }
  };

  const pasteImage = async () => {
    if (!exchangeId) return;
    try {
      await copyAsImage(exchangeId);
      setPasteFailed(false);
      setPasted(true);
      window.setTimeout(() => setPasted(false), 1500);
    } catch {
      // 不写 setError：那会把当前回答替换成错误态、隐藏操作按钮，
      // 用户连重试都做不到。只在按钮上短暂提示。
      setPasteFailed(true);
      window.setTimeout(() => setPasteFailed(false), 2500);
    }
  };

  const openInMain = () => {
    if (!exchangeId) return;
    void emitSelect(exchangeId);
    void showWindow("main");
    if (variant === "window") onClose?.();
  };

  const flashReaderHint = (text: string) => {
    window.clearTimeout(hintTimer.current);
    setReaderHint(text);
    hintTimer.current = window.setTimeout(() => setReaderHint(null), 2500);
  };

  // 放大：内容搬进独立阅读框，气泡随之收起；输入框与草稿不动。
  const openReaderHere = async () => {
    if (!exchangeId || !bubbleRef.current || readerOpening) return;
    const rect = bubbleRef.current.getBoundingClientRect();
    setReaderOpening(true);
    try {
      const result = await openReader(exchangeId, { left: rect.left, top: rect.top });
      if (!result.ok) {
        flashReaderHint(
          result.reason === "limit"
            ? `最多同时打开 ${READER_MAX} 个阅读框，先关掉一张`
            : (result.message ?? "打开阅读框失败"),
        );
        return;
      }
      // 气泡的使命结束：隐藏计时器必须一起清掉，否则它到点会去清空下一轮回答。
      window.clearTimeout(hideTimer.current);
      setAnswer(null);
      setExchangeId(null);
      setCopied(false);
      setPasted(false);
    } catch (e) {
      flashReaderHint(`打开阅读框失败：${errText(e)}`);
    } finally {
      setReaderOpening(false);
    }
  };

  // 拖动：位移 >3px 才判定，避免点按钮时误拖。
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    dragRef.current = { x: e.screenX, y: e.screenY, moved: false };
  };

  const onPointerMove = async (e: React.PointerEvent) => {
    if (e.buttons !== 1 || dragRef.current.moved) return;
    const moved =
      Math.abs(e.screenX - dragRef.current.x) + Math.abs(e.screenY - dragRef.current.y) > 3;
    if (!moved) return;
    dragRef.current.moved = true;
    await getCurrentWindow().startDragging();
  };

  return (
    <div className="composer-body" ref={bodyRef}>
      {bubbleShown && (
        <div
          ref={bubbleRef}
          className={`composer-bubble${error ? " composer-bubble--error" : ""}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
        >
          {pending ? (
            <div className="composer-skeleton" aria-busy="true">
              <div className="composer-skeleton-head">
                <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
                  <path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor" />
                </svg>
                <span>思考中…</span>
                <span className="composer-dots">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
              <div className="composer-skeleton-lines">
                <i style={{ width: "88%" }} />
                <i style={{ width: "70%" }} />
                <i style={{ width: "46%" }} />
              </div>
              <img className="composer-skeleton-mascot" src={mascotFace} alt="" draggable={false} />
            </div>
          ) : (
            <>
              {streaming && !error && (
                <div className="composer-bubble-status">
                  <span className="composer-dots">
                    <i />
                    <i />
                    <i />
                  </span>
                  正在回答…
                </div>
              )}
              {error || streaming ? (
                // 流式期间保持纯文本：每 80ms 全量重渲染 Markdown 与公式会持续抖动，
                // 而且此时用户看的是「有没有在动」，不是排版。结束后再渲染一次。
                <div className="composer-bubble-text">{error ?? answer}</div>
              ) : (
                <div
                  className="composer-bubble-text composer-bubble-md"
                  onClick={(e) => {
                    const href = markdownLinkHref(e);
                    // 打开失败不接管气泡正文：那会把当前回答替换成错误提示，
                    // 用户连复制和打开都做不了。这里只让这次点击无声失败。
                    if (href) void openUrl(href).catch(() => undefined);
                  }}
                  dangerouslySetInnerHTML={{ __html: answerHtml }}
                />
              )}
            </>
          )}
          <button
            type="button"
            className="composer-bubble-close"
            title="关闭"
            onClick={() => {
              window.clearTimeout(hideTimer.current);
              setAnswer(null);
              setError(null);
              setErrorKind(undefined);
            }}
          >
            <svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" fill="none" />
            </svg>
          </button>
          {needLogin && (
            <button
              type="button"
              className="composer-login-btn"
              onClick={async () => {
                try {
                  await invoke("open_login_window");
                  setError("已打开浏览器窗口，请在 DeepSeek 页面完成登录后再发送。");
                  setErrorKind(undefined);
                } catch (e) {
                  setError(`打开登录窗口失败：${errText(e)}`);
                }
              }}
            >
              去登录
            </button>
          )}
          {!error && exchangeId && (
            <div className="composer-bubble-actions">
              <div className="composer-bubble-btns">
                <button
                  type="button"
                  className="composer-bubble-btn"
                  title="放大阅读（独立窗口，可拖动缩放）"
                  aria-label="放大阅读"
                  onClick={() => void openReaderHere()}
                >
                  <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                    <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={`composer-bubble-btn${copyFailed ? " composer-bubble-btn--error" : ""}`}
                  title={copyFailed ? "复制失败，可重试" : copied ? "已复制" : "复制富文本"}
                  aria-label="复制富文本"
                  onClick={() => void copyAnswer()}
                >
                  {copied ? (
                    <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                      <path d="M5 13l4 4L19 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                      <rect x="8" y="8" width="12" height="12" rx="2" stroke="currentColor" strokeWidth="1.8" fill="none" />
                      <path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" fill="none" />
                    </svg>
                  )}
                </button>
                <button
                  type="button"
                  className={`composer-bubble-btn${pasteFailed ? " composer-bubble-btn--error" : ""}`}
                  title={pasteFailed ? "贴图失败，可重试" : pasted ? "已贴图" : "渲染成图片，供 Snipaste 贴图"}
                  aria-label="复制为图片"
                  onClick={() => void pasteImage()}
                >
                  {pasted ? (
                    <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                      <path d="M5 13l4 4L19 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                      <rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.8" fill="none" />
                      <circle cx="8.5" cy="10" r="1.5" fill="currentColor" />
                      <path d="M4 17l5-5 4 4 3-3 4 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                    </svg>
                  )}
                </button>
                <button
                  type="button"
                  className="composer-bubble-btn"
                  title="在主窗口中查看"
                  aria-label="在主窗口中查看"
                  onClick={openInMain}
                >
                  <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                    <path d="M14 5h5v5M19 5l-8 8M10 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                  </svg>
                </button>
              </div>
              {!!answer && answer.length <= 140 && (
                <img className="composer-bubble-mascot" src={mascotFace} alt="" draggable={false} />
              )}
            </div>
          )}
          {readerHint && <div className="composer-bubble-hint">{readerHint}</div>}
        </div>
      )}

      {images.length > 0 && (
        <div className="composer-image-row">
          {images.map((path) => (
            <div className="composer-image-tag" key={path}>
              <img src={convertFileSrc(path)} alt="" draggable={false} />
              <button
                type="button"
                className="composer-image-del"
                title="移除这张"
                onClick={() => setImages((prev) => prev.filter((p) => p !== path))}
              >
                <svg viewBox="0 0 24 24" width="8" height="8" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" fill="none" />
                </svg>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 流式期间接续行必然是旧值：新会话的标题要到 done 的 qq://active 才到。
          与主窗口一致，回复期间不显示，避免出现"正在回复却写着上一轮会话"。 */}
      {!streaming && activeTitle && !newSession && (
        <div className="composer-context">
          <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
            <path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor" />
          </svg>
          接续：{activeTitle}
        </div>
      )}
      {!streaming && newSession && (
        <div className="composer-context">
          <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
            <path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor" />
          </svg>
          本次将开启新会话
        </div>
      )}
      {!streaming && !activeTitle && !newSession && (
        <div className="composer-context composer-context--muted">
          <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
            <path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor" />
          </svg>
          未接续 · 发送将开启新会话
        </div>
      )}

      <div
        className="composer-input-wrap"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
      >
        <textarea
          ref={inputRef}
          className="composer-input"
          rows={1}
          placeholder="问点什么…"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            autoGrow(e.target);
          }}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            // 输入法组合期间的 Enter 是"选字"，不是"提交"。
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
            if (e.key === "Escape") {
              if (streaming) {
                cancel();
              } else {
                onClose?.();
              }
            }
          }}
        />
        {streaming && (
          <button
            type="button"
            className="composer-stop-btn"
            title="打断回复"
            onClick={cancel}
          >
            <svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true">
              <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
            </svg>
          </button>
        )}
        <button
          type="button"
          className={`composer-mode-btn${newSession ? " composer-mode-btn--on" : ""}`}
          title={newSession ? "新会话：开（发送后自动关闭）" : "新会话：关（接续当前会话）"}
          onClick={() => setNewSession((v) => !v)}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
            <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none" />
          </svg>
        </button>
        <button
          type="button"
          className={`composer-mode-btn${deepThink ? " composer-mode-btn--on" : ""}`}
          title={deepThink ? "深度思考：开" : "深度思考：关"}
          onClick={() => setDeepThink((v) => !v)}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
            <path d="M9.5 18h5M10.5 21h3M12 3a6 6 0 00-3.4 10.9c.3.2.4.5.4.9v.2h6v-.2c0-.4.1-.7.4-.9A6 6 0 0012 3z" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
          </svg>
        </button>
        <button
          type="button"
          className={`composer-mode-btn${webSearch ? " composer-mode-btn--on" : ""}`}
          title={webSearch ? "联网搜索：开" : "联网搜索：关"}
          onClick={() => setWebSearch((v) => !v)}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.6" fill="none" />
            <path d="M3.5 12h17M12 3.5c2.3 2.3 3.6 5.3 3.6 8.5s-1.3 6.2-3.6 8.5c-2.3-2.3-3.6-5.3-3.6-8.5S9.7 5.8 12 3.5z" stroke="currentColor" strokeWidth="1.3" fill="none" />
          </svg>
        </button>
      </div>
    </div>
  );
}
