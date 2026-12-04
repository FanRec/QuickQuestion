import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { AboutSection } from "../components/AboutSection";
import {
  browserStatus,
  errText,
  getSettings,
  parkBrowserWindow,
  updateSettings,
  type Settings,
} from "../lib/api";
import { commitTheme, isThemeMode, loadTheme, type ThemeMode } from "../lib/theme";
import { applyTextSize, loadTextSize, type TextSize } from "../lib/text-size";
import { emitSettingsChanged, onThemeSet } from "../lib/events";
import { listPresets, loadPresetCss, openPresetsDir, type PresetInfo } from "../lib/card-presets";
import "./SettingsPanel.css";

type SectionId =
  | "login"
  | "prompt"
  | "appearance"
  | "card"
  | "hotkey"
  | "autohide"
  | "advanced"
  | "about";

const NAV: { id: SectionId; label: string }[] = [
  { id: "login", label: "登录状态" },
  { id: "prompt", label: "系统提示" },
  { id: "appearance", label: "外观" },
  { id: "card", label: "贴图样式" },
  { id: "hotkey", label: "唤起快捷键" },
  { id: "autohide", label: "自动消失" },
  { id: "advanced", label: "高级设置" },
  { id: "about", label: "关于" },
];

// 预览用固定短样例：保证渲染快，也保证不会撞上 8000px 高度上限。
const PREVIEW_QUESTION = "示例问题";
const PREVIEW_ANSWER = "这是一段用于预览的示例回答。\n\n## 小节\n\n- 要点一\n- 要点二";
const PRESET_DIR_HINT = "%LOCALAPPDATA%\\QuickQuestion\\card-presets\\";

type LoginStatus = Awaited<ReturnType<typeof browserStatus>>;
type LoginInfo = { text: string; kind: "ok" | "error" | "info" };

const LOGIN_REASONS: Record<string, string> = {
  url: "当前是登录页",
  ui: "页面显示登录入口",
  emptyInput: "页面未显示输入框",
};

/** 结构化状态 → 可展示文案。内部原因码只在这里翻译，不泄漏到界面。 */
function formatLoginStatus(status: LoginStatus): LoginInfo {
  if (status.captcha) {
    return { text: "检测到人机验证，请在浏览器中完成后重试", kind: "error" };
  }
  if (status.needsLogin) {
    const reason = LOGIN_REASONS[status.loginReason] ?? "状态未知";
    return { text: `未登录（${reason}），请点「打开登录窗口」完成登录`, kind: "error" };
  }
  if (!status.inputReady) {
    return { text: "页面尚未就绪，请稍后重新检测", kind: "info" };
  }
  return { text: "已登录，可以提问", kind: "ok" };
}

export function SettingsPanel() {
  const [settings, setSettings] = useState<Settings>({
    browserPort: 9222,
    quietMs: 900,
    systemPrompt: "",
    hotkey: "Alt+Q",
    lastSessionId: "",
    bubbleHideSecs: 5,
    popupHideSecs: 0,
    cardPreset: "classic",
  });
  const [theme, setTheme] = useState<ThemeMode>(loadTheme());
  const [textSize, setTextSize] = useState<TextSize>(loadTextSize());
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loginInfo, setLoginInfo] = useState<LoginInfo>({ text: "未检测", kind: "info" });
  const [checking, setChecking] = useState(false);
  const [opening, setOpening] = useState(false);
  const [parkError, setParkError] = useState<string | null>(null);
  const [active, setActive] = useState<SectionId>("login");
  const [presets, setPresets] = useState<PresetInfo[]>([]);
  const [previewTheme, setPreviewTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [presetErrors, setPresetErrors] = useState<Record<string, string>>({});
  const [previewLoading, setPreviewLoading] = useState(false);
  const [presetDirError, setPresetDirError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getSettings()
      .then(setSettings)
      .catch(() => undefined);
    void refreshPresets();
  }, []);

  // 外观也可能从别处改掉（托盘「主题」子菜单、另一个窗口写 localStorage）。
  // 不跟着回读，设置页会继续显示旧的选中项，和眼前已经变了色的界面矛盾。
  // 托盘这一路直接用事件载荷，不去读 localStorage：主窗口的 commitTheme 与这里的
  // 监听是两条独立的 listen，读存储等于赌它们的回调先后顺序。
  useEffect(() => {
    const controller = new AbortController();
    void onThemeSet((mode) => {
      if (isThemeMode(mode)) setTheme(mode);
    }, controller.signal);
    // storage 事件本身就是「别处已写完」的通知，回读是安全的；值没变时 React 不会重渲染。
    const onStorage = () => {
      setTheme(loadTheme());
      setTextSize(loadTextSize());
    };
    window.addEventListener("storage", onStorage);
    return () => {
      controller.abort();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const change = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
  };

  const refreshPresets = async () => {
    try {
      setPresets(await listPresets());
      setPresetErrors({});
    } catch (e) {
      setPresetErrors({ __list__: errText(e) });
    }
  };

  // 「刷新」除了重列目录，还要让已经开着的窗口重读同一份文件：预设是磁盘上的
  // tokens.css，改完不广播的话，贴图预览会变、已打开的阅读框仍停在旧样式。
  // 挂载时的 refreshPresets 不带这一步——那时没有谁需要重读。
  const rescanPresets = async () => {
    await refreshPresets();
    await emitSettingsChanged();
  };

  // 每张卡片都用真正的导出渲染器出图：所见即所得，同时验证预设能否加载。
  // 串行渲染避免多个离屏节点互相干扰；cleanup 回收 blob URL，防止跨窗口泄漏。
  useEffect(() => {
    if (presets.length === 0) return;
    let cancelled = false;
    const created: string[] = [];
    setPreviewLoading(true);
    void (async () => {
      const urls: Record<string, string> = {};
      const errors: Record<string, string> = {};
      const { markdownToPng } = await import("../lib/render-image");
      for (const preset of presets) {
        if (cancelled) break;
        try {
          const css = await loadPresetCss(preset.id);
          const image = await markdownToPng(PREVIEW_QUESTION, PREVIEW_ANSWER, previewTheme, css);
          // cleanup 可能就发生在上面两次 await 期间。此时若已取消，绝不能
          // 再创建 blob：cleanup 已遍历过 created，这里新建的 url 永不 revoke。
          if (cancelled) break;
          const url = URL.createObjectURL(new Blob([image.bytes], { type: "image/png" }));
          created.push(url);
          urls[preset.id] = url;
        } catch (e) {
          errors[preset.id] = errText(e);
        }
      }
      if (!cancelled) {
        setPreviews(urls);
        setPresetErrors(errors);
      }
    })().finally(() => {
      if (!cancelled) setPreviewLoading(false);
    });
    return () => {
      cancelled = true;
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [presets, previewTheme]);

  const checkLogin = async (): Promise<boolean> => {
    setChecking(true);
    setParkError(null);
    try {
      const status = await browserStatus();
      const info = formatLoginStatus(status);
      const loggedIn = info.kind === "ok";
      setLoginInfo(info);
      if (loggedIn) {
        try {
          await parkBrowserWindow();
        } catch (e) {
          setParkError(`收起浏览器失败：${errText(e)}`);
        }
      }
      return loggedIn;
    } catch (e) {
      setLoginInfo({ text: `检测失败：${errText(e)}`, kind: "error" });
      return false;
    } finally {
      setChecking(false);
    }
  };

  const openLogin = async () => {
    setOpening(true);
    setParkError(null);
    try {
      await invoke("open_login_window");
      setLoginInfo({ text: "已打开 DeepSeek 登录页，完成登录后点「我已完成登录」。", kind: "info" });
    } catch (e) {
      setLoginInfo({ text: `打开登录窗口失败：${errText(e)}`, kind: "error" });
    } finally {
      setOpening(false);
    }
  };

  // 轻量连接不再为输入框空等，进入设置即可给出真实状态。
  useEffect(() => {
    void checkLogin();
  }, []);

  const save = async () => {
    try {
      await updateSettings(settings);
      setSaved(true);
      setSaveError(null);
      // 立刻让已打开的输入条换用新配置，避免"设了没反应"。
      await emitSettingsChanged();
      window.setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      // 原先这里只是把按钮恢复原状，用户看不出有任何异常——等于静默失败。
      setSaved(false);
      setSaveError(`保存失败：${errText(e)}`);
    }
  };

  const chooseTheme = (mode: ThemeMode) => {
    setTheme(mode);
    commitTheme(mode);
  };

  const chooseTextSize = (size: TextSize) => {
    setTextSize(size);
    applyTextSize(size);
  };

  // 左栏导航定位 + 滚动联动：右栏滚到哪一节，导航高亮跟到哪一节。
  const jumpTo = (id: SectionId) => {
    setActive(id);
    // 高级设置是折叠的 <details>：先展开再滚动，否则只滚到一行折叠标题。
    if (id === "advanced") {
      const details = scrollRef.current?.querySelector<HTMLDetailsElement>("#set-advanced");
      if (details) details.open = true;
    }
    scrollRef.current
      ?.querySelector(`#set-${id}`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const onScroll = () => {
    const root = scrollRef.current;
    if (!root) return;
    const top = root.getBoundingClientRect().top;
    let current: SectionId = NAV[0].id;
    for (const item of NAV) {
      const el = root.querySelector(`#set-${item.id}`);
      if (!el) continue;
      if (el.getBoundingClientRect().top - top <= 96) current = item.id;
    }
    setActive(current);
  };

  const selectedMissing =
    presets.length > 0 && !presets.some((preset) => preset.id === settings.cardPreset);

  return (
    <div className="settings-panel">
      <aside className="settings-nav">
        <div className="settings-nav-title">设置</div>
        {NAV.map((item) => (
          <button
            type="button"
            key={item.id}
            className={`settings-nav-item${active === item.id ? " is-active" : ""}`}
            onClick={() => jumpTo(item.id)}
          >
            {item.label}
          </button>
        ))}
      </aside>

      <div className="settings-main">
        <div className="settings-scroll qq-scroll" ref={scrollRef} onScroll={onScroll}>
          <section className="settings-group" id="set-login">
            <h3 className="settings-label">DeepSeek 登录状态</h3>
            <div className="login-check">
              <button
                type="button"
                className="settings-button"
                disabled={checking || opening}
                onClick={() => void checkLogin()}
              >
                {checking ? "检测中…" : "检测登录状态"}
              </button>
              <button
                type="button"
                className="settings-button"
                disabled={checking || opening}
                onClick={() => void openLogin()}
              >
                {opening ? "正在启动浏览器…" : "打开登录窗口"}
              </button>
              {loginInfo.kind !== "ok" && (
                <button
                  type="button"
                  className="settings-button settings-button--primary"
                  disabled={checking || opening}
                  onClick={() => void checkLogin()}
                >
                  我已完成登录
                </button>
              )}
              <span
                className={`settings-hint${loginInfo.kind === "error" ? " is-error" : ""}${loginInfo.kind === "ok" ? " is-ok" : ""}`}
              >
                {loginInfo.text}
              </span>
              {parkError && <span className="settings-hint is-error">{parkError}</span>}
            </div>
          </section>

          <section className="settings-group" id="set-prompt">
            <h3 className="settings-label">系统提示</h3>
            <p className="settings-desc">
              让 DeepSeek 按你的习惯回答。只在该会话第一条提问前注入一次，不会反复占用上下文。
            </p>
            <textarea
              className="settings-textarea"
              rows={5}
              placeholder="例如：你是一名严谨的数学老师，回答时给出推导步骤，不要跳步。"
              value={settings.systemPrompt}
              onChange={(e) => change("systemPrompt", e.target.value)}
            />
          </section>

          <section className="settings-group" id="set-appearance">
            <h3 className="settings-label">外观</h3>
            <div className="settings-field">
              <span className="settings-field-label">主题</span>
              <div className="theme-switch">
                {(["system", "light", "dark"] as ThemeMode[]).map((mode) => (
                  <button
                    type="button"
                    key={mode}
                    className={`theme-option ${theme === mode ? "is-active" : ""}`}
                    onClick={() => chooseTheme(mode)}
                  >
                    {mode === "system" ? "跟随系统" : mode === "light" ? "浅色" : "深色"}
                  </button>
                ))}
              </div>
            </div>
            <div className="settings-field">
              <span className="settings-field-label">正文字号</span>
              <div className="theme-switch">
                {(
                  [
                    ["normal", "标准"],
                    ["large", "大"],
                    ["xlarge", "特大"],
                  ] as [TextSize, string][]
                ).map(([size, label]) => (
                  <button
                    type="button"
                    key={size}
                    className={`theme-option ${textSize === size ? "is-active" : ""}`}
                    onClick={() => chooseTextSize(size)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <span className="settings-hint">
              只影响主窗口的回复正文与输入区。悬浮球与输入条是定尺寸窗口，不随此设置缩放。
            </span>
          </section>

          <section className="settings-group" id="set-card">
            <div className="preset-section-head">
              <h3 className="settings-label">贴图样式</h3>
              <div className="preset-toolbar">
                {(["light", "dark"] as const).map((mode) => (
                  <button
                    type="button"
                    key={mode}
                    className={`theme-option theme-option--small${previewTheme === mode ? " is-active" : ""}`}
                    onClick={() => setPreviewTheme(mode)}
                  >
                    {mode === "light" ? "浅色" : "深色"}
                  </button>
                ))}
                <button type="button" className="settings-button settings-button--small" onClick={() => void rescanPresets()}>
                  刷新
                </button>
              </div>
            </div>
            <p className="settings-desc">点击预览卡片选择样式，保存后生效。预览可单独切换明暗，默认取当前界面主题。</p>
            {presetErrors.__list__ && (
              <span className="settings-hint is-error">预设列表读取失败：{presetErrors.__list__}</span>
            )}
            <div className="preset-gallery" role="radiogroup" aria-label="贴图样式">
              {presets.map((preset) => {
                const error = presetErrors[preset.id];
                const selected = settings.cardPreset === preset.id;
                return (
                  <button
                    type="button"
                    key={preset.id}
                    role="radio"
                    aria-checked={selected}
                    disabled={!!error}
                    className={`preset-tile${selected ? " is-active" : ""}`}
                    title={error || preset.description || undefined}
                    onClick={() => change("cardPreset", preset.id)}
                  >
                    <span className="preset-tile-preview">
                      {previews[preset.id] ? (
                        <img src={previews[preset.id]} alt={`${preset.label} 预览`} />
                      ) : (
                        <span className={`preset-tile-msg${error ? " is-error" : ""}`}>
                          {error ? "加载失败" : previewLoading ? "渲染中…" : "无预览"}
                        </span>
                      )}
                    </span>
                    <span className="preset-tile-label">
                      <span>{preset.label}</span>
                      {selected && (
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M3 8l3.5 3.5L13 5" />
                        </svg>
                      )}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                className="preset-tile preset-tile--folder"
                aria-label="打开用户预设目录"
                onClick={() => {
                  void openPresetsDir()
                    .then(rescanPresets)
                    .catch((e) => setPresetDirError(`打开目录失败：${errText(e)}`));
                }}
              >
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 7h6l2 2h10v9H3z" />
                  <path d="M3 7V5h6l2 2" />
                </svg>
                <span>用户预设目录</span>
              </button>
            </div>
            {selectedMissing && (
              <span className="settings-hint is-error">当前选择的样式未找到，贴图会失败，请重新选择。</span>
            )}
            {presetDirError && <span className="settings-hint is-error">{presetDirError}</span>}
            <span className="settings-hint">目录：{PRESET_DIR_HINT} · 增删或改了预设文件后点「刷新」</span>
          </section>

          <section className="settings-group" id="set-hotkey">
            <h3 className="settings-label">唤起快捷键</h3>
            <input
              type="text"
              className="settings-input"
              value={settings.hotkey}
              placeholder="Alt+Q"
              onChange={(e) => change("hotkey", e.target.value)}
            />
            <span className="settings-hint">格式如 Alt+Q、Ctrl+Shift+Q；修改后需重启应用生效</span>
          </section>

          <section className="settings-group" id="set-autohide">
            <h3 className="settings-label">自动消失</h3>
            <label className="settings-field">
              <span className="settings-field-label">回复气泡</span>
              <input
                type="number"
                className="settings-input settings-input--num"
                value={settings.bubbleHideSecs}
                min={0}
                max={600}
                onChange={(e) => change("bubbleHideSecs", Number(e.target.value))}
              />
              <span className="settings-field-unit">秒</span>
            </label>
            <span className="settings-hint">0 表示永不消失，需手动点 × 关闭</span>

            <label className="settings-field">
              <span className="settings-field-label">独立输入条（Alt+Q）</span>
              <input
                type="number"
                className="settings-input settings-input--num"
                value={settings.popupHideSecs}
                min={0}
                max={600}
                onChange={(e) => change("popupHideSecs", Number(e.target.value))}
              />
              <span className="settings-field-unit">秒</span>
            </label>
            <span className="settings-hint">空闲多少秒后整体收起，0 表示永不</span>
          </section>

          <details className="settings-group settings-advanced" id="set-advanced">
            <summary className="settings-label">高级设置</summary>
            <label className="settings-field settings-field--block">
              <span className="settings-field-label">浏览器调试端口</span>
              <input
                type="number"
                className="settings-input"
                value={settings.browserPort}
                min={1024}
                max={65535}
                onChange={(e) => change("browserPort", Number(e.target.value))}
              />
              <span className="settings-hint">修改后需重启应用生效</span>
            </label>
            <label className="settings-field settings-field--block">
              <span className="settings-field-label">回复完成判定（毫秒）</span>
              <input
                type="number"
                className="settings-input"
                value={settings.quietMs}
                min={200}
                max={5000}
                step={100}
                onChange={(e) => change("quietMs", Number(e.target.value))}
              />
              <span className="settings-hint">误判回复未完成时可调大，默认 900</span>
            </label>
          </details>

          <AboutSection />
        </div>

        <div className="settings-footer">
          {saveError && <span className="settings-save-error">{saveError}</span>}
          <button type="button" className="settings-save" onClick={() => void save()}>
            {saved ? "已保存" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}
