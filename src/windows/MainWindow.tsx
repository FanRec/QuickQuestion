import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "katex/dist/katex.min.css";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { copyAsImage, copyAsRichText } from "../lib/copy";
import { highlightToHtml } from "../lib/highlight";
import { createMarkdown } from "../lib/markdown";
import { markdownLinkHref } from "../lib/markdown-links";
import {
  activeSession,
  cancelMessage,
  deleteExchange,
  deleteSession,
  errKind,
  errText,
  getExchange,
  listExchanges,
  listSessions,
  rememberSession,
  sendMessage,
  switchSession,
} from "../lib/api";
import { onActive, onRefresh, onSelect, onStream } from "../lib/events";
import { hasImageFiles, savePastedImages } from "../lib/paste";
import type { Exchange, Session } from "../lib/types";
import { formatTime, questionLabel } from "../lib/types";
import { HelpPanel } from "./HelpPanel";
import { SettingsPanel } from "./SettingsPanel";
import mascot from "../assets/mascot.png";
import logo from "../assets/logo.png";
import "./MainWindow.css";

const md = createMarkdown();
// 代码高亮与贴图保持同一套（highlight.js），否则同一回答在两处观感不一致。
md.set({ highlight: highlightToHtml });
// 代码块自带头栏：语言名 + 复制按钮。按钮内容由事件委托读取 <code>，
// 不把代码副本塞进 HTML 属性；这里只负责结构。
const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const lang = tokens[idx].info.trim().split(/\s+/)[0] ?? "";
  const head =
    `<div class="code-block-head">` +
    `<span class="code-lang">${lang ? md.utils.escapeHtml(lang) : ""}</span>` +
    `<button type="button" class="code-copy" data-code-copy aria-label="复制代码" title="复制代码">复制</button>` +
    `</div>`;
  return `<div class="code-block">${head}${defaultFence(tokens, idx, options, env, self)}</div>`;
};
// 宽表在详情栏里会溢出：包一层容器做横向滚动，而不是让整个详情区横向滚动。
const defaultTableOpen = md.renderer.rules.table_open;
const defaultTableClose = md.renderer.rules.table_close;
md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
  `<div class="table-wrap">${
    defaultTableOpen
      ? defaultTableOpen(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options)
  }`;
md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
  `${
    defaultTableClose
      ? defaultTableClose(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options)
  }</div>`;
type Panel = "list" | "settings" | "help";
type Menu =
  | { x: number; y: number; kind: "session"; sessionId: string }
  | { x: number; y: number; kind: "exchange"; exchangeId: string };

export function MainWindow() {
  const [panel, setPanel] = useState<Panel>("list");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  // 唯一问答真相源：所有视图（侧边栏问题列表、搜索、右侧详情）都从它派生。
  const [allExchanges, setAllExchanges] = useState<Exchange[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<Menu | null>(null);
  // kind 决定配色：成功用低强调的绿色，失败才用危险红。
  const [notice, setNotice] = useState<{
    text: string;
    kind: "ok" | "error";
    code?: string;
  } | null>(null);

  const [draft, setDraft] = useState("");
  // 粘贴进来的图片路径；发送时交给后端上传，发送失败会回滚。
  const [images, setImages] = useState<string[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [streamQuestion, setStreamQuestion] = useState("");
  const [streamAnswer, setStreamAnswer] = useState("");
  const [deepThink, setDeepThink] = useState(false);
  const [webSearch, setWebSearch] = useState(false);
  const [newSession, setNewSession] = useState(false);

  const streamingRef = useRef(false);
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 后端 stream 是全局广播：只接受本窗口这一轮的 exchangeId。
  const pendingExchangeIdRef = useRef<string | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const list = await listSessions();
      setSessions(list);
      return list;
    } catch {
      setSessions([]);
      return [];
    }
  }, []);

  const loadAll = useCallback(async (): Promise<Exchange[]> => {
    try {
      const list = await listExchanges();
      setAllExchanges(list);
      return list;
    } catch {
      setAllExchanges([]);
      return [];
    }
  }, []);

  // 单一来源派生：每个会话的问题、搜索结果、当前选中的那条。
  const bySession = useMemo(() => {
    const map = new Map<string, Exchange[]>();
    for (const ex of allExchanges) {
      const list = map.get(ex.sessionId) ?? [];
      list.push(ex);
      map.set(ex.sessionId, list);
    }
    for (const list of map.values()) list.sort((a, b) => a.createdAt - b.createdAt);
    return map;
  }, [allExchanges]);

  const searchHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return allExchanges
      .filter(
        (e) =>
          e.questionText.toLowerCase().includes(q) ||
          e.answerText.toLowerCase().includes(q),
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 40);
  }, [allExchanges, query]);

  const selected = useMemo(
    () => allExchanges.find((e) => e.id === selectedId) ?? null,
    [allExchanges, selectedId],
  );

  // 接续行描述的是"这条输入条下一次发送会接到哪里"，因此由 currentId 与绑定状态决定，
  // 不能用 activeId（网页当前位置）：单击左栏只改焦点不导航，两者会短暂分离。
  // 与后端 send_inner 的决策一致——未绑定网页会话的会话发送时会另起新会话。
  const resumeSession = useMemo(() => {
    if (newSession || !currentId) return null;
    const s = sessions.find((x) => x.id === currentId);
    return s && s.deepseekChatId ? s : null;
  }, [newSession, currentId, sessions]);

  // 点标题栏 X 时只隐藏、不销毁窗口。
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const win = getCurrentWindow();
    void win.onCloseRequested((event) => {
      event.preventDefault();
      void win.hide();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // 首次进入：恢复上次选中的会话，选中该会话最新一条。
  useEffect(() => {
    void (async () => {
      const [sessions, all] = await Promise.all([loadSessions(), loadAll()]);
      const settings = await invoke<{ lastSessionId: string }>("get_settings")
        .catch(() => ({ lastSessionId: "" }));
      const chosen = sessions.find((s) => s.id === settings.lastSessionId) ?? sessions[0];
      if (chosen) {
        setCurrentId(chosen.id);
        setExpanded(new Set([chosen.id]));
      }
      const mine = all.filter((e) => e.sessionId === chosen?.id);
      // 启动时选"该会话最新一条"：listExchanges 是倒序、bySession 是正序，
      // 两种顺序都只在本模块内部约定，取下标容易取反。这里直接按 createdAt 求最大。
      const latest = mine.reduce<Exchange | null>(
        (best, e) => (!best || e.createdAt > best.createdAt ? e : best),
        null,
      );
      if (latest) setSelectedId(latest.id);
      const active = await activeSession().catch(() => null);
      if (active) setActiveId(active.id);
    })();
  }, [loadSessions, loadAll]);

  useEffect(() => {
    if (currentId) void rememberSession(currentId).catch(() => undefined);
  }, [currentId]);

  useEffect(() => {
    const ac = new AbortController();
    void Promise.all([
      onSelect((id) => {
        // 从悬浮面板「打开」过来：定位到该问答所属会话与那条问答。
        setPanel("list");
        void getExchange(id).then((hit) => {
          if (hit) {
            setCurrentId(hit.sessionId);
            setSelectedId(hit.id);
            setExpanded(new Set([hit.sessionId]));
            void loadSessions();
          }
        });
      }, ac.signal),
      onRefresh(() => {
        void loadSessions();
        void loadAll();
      }, ac.signal),
      onActive((payload) => {
        setActiveId(payload.sessionId);
        void loadSessions();
      }, ac.signal),
      onStream((payload) => {
        // 见 Composer：start 先于轮询发出，IPC 返回可能更慢，先认领 id。
        if (payload.type === "start") {
          if (streamingRef.current && !pendingExchangeIdRef.current) {
            pendingExchangeIdRef.current = payload.exchangeId;
          }
          return;
        }
        if (!streamingRef.current) return;
        const mine = pendingExchangeIdRef.current;
        if (!mine || payload.exchangeId !== mine) return;
        if (payload.type === "delta") {
          setStreamAnswer(payload.text);
        } else if (payload.type === "done") {
          // 同步切出流态：streamingRef 与 UI state 必须同帧翻转，否则窗口期内
          // 用户已能发新一轮，而本轮的异步回调会把新一轮的 UI 状态覆盖掉。
          streamingRef.current = false;
          setStreaming(false);
          setStreamQuestion("");
          setStreamAnswer("");
          // 只把依赖新数据的选中定位放进异步；加代次校验：若期间已开新一轮
          // （send 会把 pendingExchangeIdRef 置 null），放弃本轮旧回调。
          void loadAll().then(() => {
            if (streamingRef.current || pendingExchangeIdRef.current !== payload.exchangeId) return;
            setSelectedId(payload.exchangeId);
          });
          void loadSessions();
        } else {
          streamingRef.current = false;
          setStreaming(false);
          setNotice({ text: payload.message, kind: "error", code: payload.kind });
        }
      }, ac.signal),
    ]);
    return () => ac.abort();
  }, [loadAll, loadSessions]);

  // 选中项变化时滚动到顶部（单条展示，无需跟随流式滚动）。
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = 0;
  }, [selectedId]);

  const selectExchange = (sessionId: string, exchangeId: string) => {
    setCurrentId(sessionId);
    setSelectedId(exchangeId);
    // 从搜索结果定位时，目标会话可能是折叠的；展开它，否则清空搜索后左栏看不到选中项。
    setExpanded((prev) => new Set(prev).add(sessionId));
    setPanel("list");
    setNotice(null);
  };

  // 切会话必须同时定 currentId（左栏高亮/发送归属）与 selectedId（右侧详情）。
  // 只设前者会让右栏继续显示上一个会话的问答，出现"人在 B、内容是 A"。
  // 空会话没有问答，selectedId 置空，右栏走 detail-empty。
  const focusSession = (sessionId: string) => {
    const mine = bySession.get(sessionId) ?? [];
    setCurrentId(sessionId);
    setSelectedId(mine.length ? mine[mine.length - 1].id : null);
    setNotice(null);
  };

  // 菜单里的「切换到该会话」：让网页真的切过去，成功后才移动本地焦点。
  // 失败（未绑定网页会话/回复中/导航超时）保持原状，避免"高亮在 B、网页还在 A"。
  const switchToSession = async (sessionId: string) => {
    setMenu(null);
    setNotice({ text: "正在切换会话…", kind: "ok" });
    try {
      const s = await switchSession(sessionId);
      focusSession(s.id);
      setActiveId(s.id);
      flashNotice(`已切换到：${s.title || "未命名会话"}`, "ok");
    } catch (e) {
      flashNotice(`切换失败：${errText(e)}`, "error");
    }
  };

  const toggleExpanded = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const removeSession = async (id: string) => {
    setMenu(null);
    try {
      await deleteSession(id);
      await Promise.all([loadSessions(), loadAll()]);
      if (currentId === id) {
        setCurrentId(null);
        setSelectedId(null);
      }
    } catch (e) {
      setNotice({ text: `删除会话失败：${errText(e)}`, kind: "error" });
    }
  };

  const removeExchange = async (id: string) => {
    setMenu(null);
    try {
      await deleteExchange(id);
      if (selectedId === id) setSelectedId(null);
      await loadAll();
    } catch (e) {
      setNotice({ text: `删除失败：${errText(e)}`, kind: "error" });
    }
  };

  // 单一 notice 配单一 timer：连续复制/贴图时旧的清零不能提前抹掉新提示。
  const flashNotice = (text: string, kind: "ok" | "error") => {
    window.clearTimeout(noticeTimerRef.current);
    setNotice({ text, kind });
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), kind === "ok" ? 1500 : 4000);
  };

  const copyExchange = async (id: string) => {
    setMenu(null);
    try {
      await copyAsRichText(id);
      flashNotice("已复制", "ok");
    } catch (e) {
      flashNotice(`复制失败：${errText(e)}`, "error");
    }
  };

  const pasteImage = async (id: string) => {
    setMenu(null);
    try {
      const image = await copyAsImage(id);
      flashNotice(`已生成图片 ${image.width}×${image.height}`, "ok");
    } catch (e) {
      flashNotice(`贴图失败：${errText(e)}`, "error");
    }
  };

  // 代码块复制：按钮是渲染进 innerHTML 的真实 button，这里做事件委托。
  const copyCode = (e: React.MouseEvent<HTMLDivElement>) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-code-copy]");
    if (!btn) return;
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
  };

  // markdown 区点击：链接一律开系统浏览器——网页内的 <a> 若不拦截，
  // 会把本窗口导航到外部站点，应用 UI 直接丢失，外部页面还带着 IPC 权限运行。
  const onMarkdownClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const href = markdownLinkHref(e);
    if (href !== null) {
      void openUrl(href).catch((err) =>
        setNotice({ text: `打开链接失败：${errText(err)}`, kind: "error" }),
      );
      return;
    }
    copyCode(e);
  };

  // 与悬浮输入条一致：只认粘贴进来的图片，文字粘贴走浏览器默认行为。
  // preventDefault 必须在同步阶段调用，事件派发不会等 async handler。
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!hasImageFiles(e.clipboardData)) return;
    e.preventDefault();
    void savePastedImages(e.clipboardData).then(({ paths, errors }) => {
      setImages((prev) => [...prev, ...paths]);
      // 走 flashNotice 而不是自己排 timer：单一 notice 只该有一个计时器，
      // 否则这里到点会把之后出现的提示一起抹掉。
      if (errors.length > 0) flashNotice(errors.join("\n"), "error");
    });
  };

  const send = async () => {
    if (streamingRef.current) return;
    const value = draft.trim();
    const sentImages = images;
    if (!value && sentImages.length === 0) return;

    setDraft("");
    setImages([]);
    setNotice(null);
    setStreamQuestion(value || (sentImages.length ? "[图片]" : ""));
    setStreamAnswer("");
    if (composerRef.current) composerRef.current.style.height = "auto";
    streamingRef.current = true;
    pendingExchangeIdRef.current = null;
    setStreaming(true);
    try {
      const result = await sendMessage({
        text: value,
        files: sentImages,
        deepThink,
        webSearch,
        sessionId: currentId ?? "",
        newSession,
      });
      pendingExchangeIdRef.current = result.exchangeId;
      setNewSession(false);
      setCurrentId(result.sessionId);
      setExpanded((prev) => new Set(prev).add(result.sessionId));
      void loadSessions();
    } catch (e) {
      streamingRef.current = false;
      setStreaming(false);
      // 发送失败要把用户输入还回去：问题和图片都只在这一处持有，
      // 清空后让用户重打一遍没有道理（图片已经回填，文字同理）。
      setDraft(value);
      setImages(sentImages);
      // 回填是异步渲染，撑高必须等这一帧提交后按真实 scrollHeight 重算，
      // 否则长问题会缩成一行（发送时已把 height 重置为 auto）。
      window.requestAnimationFrame(() => {
        if (composerRef.current) autoGrow(composerRef.current);
      });
      setNotice({ text: errText(e), kind: "error", code: errKind(e) });
    }
  };

  const autoGrow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  return (
    <div
      className="main-root"
      onClick={() => menu && setMenu(null)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="menu-bar" data-tauri-drag-region>
        <div className="menu-brand" data-tauri-drag-region>
          <img className="menu-logo" src={logo} alt="" draggable={false} />
          <span>QuickQuestion</span>
        </div>
        <div className="menu-right">
          <div className="menu-items">
            <button
              type="button"
              className={`menu-item ${panel === "list" ? "is-active" : ""}`}
              onClick={() => setPanel("list")}
            >
              会话
            </button>
            <button
              type="button"
              className={`menu-item ${panel === "settings" ? "is-active" : ""}`}
              onClick={() => setPanel(panel === "settings" ? "list" : "settings")}
            >
              设置
            </button>
            <button
              type="button"
              className={`menu-item ${panel === "help" ? "is-active" : ""}`}
              onClick={() => setPanel(panel === "help" ? "list" : "help")}
            >
              帮助
            </button>
          </div>
          <div className="win-controls">
            <button
              type="button"
              className="win-btn"
              title="最小化"
              onClick={() => void getCurrentWindow().minimize()}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                <path d="M5 12h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
              </svg>
            </button>
            <button
              type="button"
              className="win-btn"
              title="最大化 / 还原"
              onClick={() => void getCurrentWindow().toggleMaximize()}
            >
              <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                <rect x="5" y="5" width="14" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.6" fill="none" />
              </svg>
            </button>
            <button
              type="button"
              className="win-btn win-btn--close"
              title="隐藏到托盘"
              onClick={() => void getCurrentWindow().hide()}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <div className="main-body">
        {panel === "settings" ? (
          <SettingsPanel />
        ) : panel === "help" ? (
          <HelpPanel />
        ) : (
          <>
            <aside className="main-sidebar">
              <div className="sidebar-head">
                <span className="sidebar-title">会话</span>
                {activeId && <span className="sidebar-active-tag">当前网页</span>}
              </div>
              <div className="sidebar-search">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索问题或回答…"
                />
              </div>
              <div className="sidebar-list">
                {query.trim() ? (
                  searchHits.length === 0 ? (
                    <div className="sidebar-empty">没有匹配的问题</div>
                  ) : (
                    searchHits.map((hit) => (
                      <button
                        type="button"
                        key={hit.id}
                        className={`sidebar-hit${hit.id === selectedId ? " is-selected" : ""}`}
                        onClick={() => selectExchange(hit.sessionId, hit.id)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setMenu({ x: e.clientX, y: e.clientY, kind: "exchange", exchangeId: hit.id });
                        }}
                      >
                        <span className="sidebar-hit-q">{questionLabel(hit)}</span>
                        <span className="sidebar-hit-meta">
                          {sessions.find((s) => s.id === hit.sessionId)?.title ?? "会话"} · {formatTime(hit.createdAt)}
                        </span>
                      </button>
                    ))
                  )
                ) : (
                  <>
                    {sessions.length === 0 && <div className="sidebar-empty">还没有会话</div>}
                    {sessions.map((s) => {
                      const open = expanded.has(s.id);
                      const questions = bySession.get(s.id) ?? [];
                      return (
                        <div key={s.id} className={`sidebar-group${s.id === currentId ? " is-selected" : ""}`}>
                          <div
                            className="sidebar-group-head"
                            onClick={() => {
                              toggleExpanded(s.id);
                              focusSession(s.id);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setMenu({ x: e.clientX, y: e.clientY, kind: "session", sessionId: s.id });
                            }}
                          >
                            <span className="sidebar-caret">{open ? "▾" : "▸"}</span>
                            <span className={`sidebar-dot${s.deepseekChatId ? " is-bound" : ""}`} />
                            <span className="sidebar-group-title">{s.title || "未命名会话"}</span>
                            {s.id === activeId && <span className="sidebar-active-dot" title="网页当前所在会话" />}
                            <span className="sidebar-item-time">{formatTime(s.updatedAt)}</span>
                          </div>
                          {open && (
                            <div className="sidebar-questions">
                              {questions.map((ex) => (
                                <button
                                  type="button"
                                  key={ex.id}
                                  className={`sidebar-question${ex.id === selectedId ? " is-selected" : ""}`}
                                  onClick={() => selectExchange(s.id, ex.id)}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setMenu({ x: e.clientX, y: e.clientY, kind: "exchange", exchangeId: ex.id });
                                  }}
                                  title={questionLabel(ex)}
                                >
                                  {questionLabel(ex)}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
              <div className="sidebar-footer">
                <img className="sidebar-mascot" src={mascot} alt="" draggable={false} />
              </div>
            </aside>

            <main className="main-detail">
              {selected && !streaming && (
                <div className="detail-actions">
                  <button
                    type="button"
                    className="detail-copy"
                    title="复制这条问答（富文本）"
                    onClick={() => void copyExchange(selected.id)}
                  >
                    复制
                  </button>
                  <button
                    type="button"
                    className="detail-copy"
                    title="渲染成图片，供 Snipaste 贴图"
                    onClick={() => void pasteImage(selected.id)}
                  >
                    贴图
                  </button>
                </div>
              )}
              <div className="detail-scroll" ref={scrollRef}>
                {streaming && (
                  <div>
                    <div className="turn-question">{streamQuestion}</div>
                    <div className="turn-answer detail-streaming">
                      {streamAnswer ? (
                        <>
                          <span className="stream-status">正在回答…</span>
                          {streamAnswer}
                        </>
                      ) : (
                        "思考中…"
                      )}
                    </div>
                  </div>
                )}

                {!streaming && selected && (
                  <div>
                    <div className="turn-context">
                      {sessions.find((s) => s.id === selected.sessionId)?.title ?? "会话"}
                      {selected.sessionId === activeId && <span className="turn-context-active"> · 网页当前在此</span>}
                    </div>
                    <div className="turn-question">{questionLabel(selected)}</div>
                    <div
                      className="turn-answer markdown"
                      onClick={onMarkdownClick}
                      dangerouslySetInnerHTML={{ __html: md.render(selected.answerText) }}
                    />
                  </div>
                )}

                {!streaming && !selected && (
                  <div className="detail-empty">从左侧选一条问题查看，或在下方提问</div>
                )}

                {notice && (
                  <div className={`detail-notice ${notice.kind === "ok" ? "is-ok" : "is-error"}`}>
                    <span>{notice.text}</span>
                    {notice.code === "loginRequired" && (
                      <button
                        type="button"
                        className="detail-notice-action"
                        onClick={() => {
                          void invoke("open_login_window").then(
                            () => setNotice(null),
                            (e) => setNotice({ text: `打开登录窗口失败：${errText(e)}`, kind: "error" }),
                          );
                        }}
                      >
                        去登录
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* 流式期间不显示接续行：本轮新会话的 chat_id 要到 done 才绑定，
                  此刻按绑定状态判定必然显示"未接续"，而实际上发送权已被本轮占住。 */}
              {!streaming &&
                (newSession ? (
                  <div className="detail-context is-new">本次将开启新会话</div>
                ) : resumeSession ? (
                  <div className="detail-context">接续：{resumeSession.title || "未命名会话"}</div>
                ) : (
                  <div className="detail-context">未接续 · 发送将开启新会话</div>
                ))}
              <div className="detail-compose">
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
                <div className="detail-composer">
                  <textarea
                  ref={composerRef}
                  className="main-input"
                  rows={1}
                  placeholder="提问…（Shift+Enter 换行）"
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    autoGrow(e.target);
                  }}
                  onPaste={handlePaste}
                  onKeyDown={(e) => {
                    // 输入法组合期间的 Enter 是"选字"，不是"提交"。
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                />
                <button
                  type="button"
                  className={`main-mode-btn${newSession ? " is-on" : ""}`}
                  title={newSession ? "新会话：开（发送后自动关闭）" : "新会话：关（接续当前会话）"}
                  onClick={() => setNewSession((v) => !v)}
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={`main-mode-btn${deepThink ? " is-on" : ""}`}
                  title={deepThink ? "深度思考：开" : "深度思考：关"}
                  onClick={() => setDeepThink((v) => !v)}
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                    <path d="M9.5 18h5M10.5 21h3M12 3a6 6 0 00-3.4 10.9c.3.2.4.5.4.9v.2h6v-.2c0-.4.1-.7.4-.9A6 6 0 0012 3z" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={`main-mode-btn${webSearch ? " is-on" : ""}`}
                  title={webSearch ? "联网搜索：开" : "联网搜索：关"}
                  onClick={() => setWebSearch((v) => !v)}
                >
                  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                    <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.6" fill="none" />
                    <path d="M3.5 12h17M12 3.5c2.3 2.3 3.6 5.3 3.6 8.5s-1.3 6.2-3.6 8.5c-2.3-2.3-3.6-5.3-3.6-8.5S9.7 5.8 12 3.5z" stroke="currentColor" strokeWidth="1.3" fill="none" />
                  </svg>
                </button>
                {streaming ? (
                  <button
                    type="button"
                    className="main-stop"
                    title="打断回复"
                    onClick={() => {
                      void cancelMessage();
                      streamingRef.current = false;
                      setStreaming(false);
                    }}
                  >
                    <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
                      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
                    </svg>
                  </button>
                ) : (
                  <button type="button" className="main-send" title="发送" onClick={() => void send()}>
                    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                      <path d="M4 12l16-8-6 16-2.5-6.5L4 12z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" fill="none" />
                    </svg>
                  </button>
                )}
                </div>
              </div>
            </main>
          </>
        )}
      </div>

      {menu && (
        <div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          {menu.kind === "session" ? (
            <>
              <button
                type="button"
                className="ctx-item"
                onClick={() => void switchToSession(menu.sessionId)}
              >
                切换到该会话
              </button>
              <div className="ctx-divider" />
              <button
                type="button"
                className="ctx-item ctx-item--danger"
                onClick={() => void removeSession(menu.sessionId)}
              >
                删除整个会话
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="ctx-item"
                onClick={() => {
                  const hit = allExchanges.find((e) => e.id === menu.exchangeId);
                  if (hit) selectExchange(hit.sessionId, hit.id);
                  setMenu(null);
                }}
              >
                查看这条
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => void copyExchange(menu.exchangeId)}
              >
                复制这条
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => void pasteImage(menu.exchangeId)}
              >
                复制为图片
              </button>
              <div className="ctx-divider" />
              <button
                type="button"
                className="ctx-item ctx-item--danger"
                onClick={() => void removeExchange(menu.exchangeId)}
              >
                删除这条
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
