import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { checkUpdate, skipUpdate, type UpdateCheck } from "../lib/api";

/**
 * 「关于」分组：版本号 + 更新检查。
 *
 * 更新状态收在本组件内。它是唯一消费者：摊回设置页只会让页面多背三个 state
 * 和四个回调，而页面真正关心的只有"把这一节放进去"。样式留在 SettingsPanel.css，
 * 因为 `.settings-*` 是页面级的视觉语言，不属于某一个分组。
 *
 * 状态用可辨识联合而不是几个布尔值：从类型上排除"正在检查且已有新版"这类组合。
 * `idle` 是自动检查失败后的静默态——不展示错误，也不谎称已是最新。
 */
type State =
  | UpdateCheck
  | { kind: "checking" }
  | { kind: "idle" }
  | { kind: "failed"; message: string };

export function AboutSection() {
  const [version, setVersion] = useState("");
  // 初态是 idle 而不是 checking：进页面就显示"检查中…"会在断网时挂六秒，
  // 而用户并没有要求过这次检查。只有他亲手点的那次才需要进度反馈。
  const [state, setState] = useState<State>({ kind: "idle" });

  // manual 区分"用户点的"与"进页面自动查的"：只有前者该看到进度与失败。
  // 自动查失败保持静默——断网不是用户造成的错，没必要给他看红字。
  const runCheck = async (manual: boolean) => {
    if (manual) {
      setState({ kind: "checking" });
    }
    try {
      setState(await checkUpdate());
    } catch {
      // 两条路径的失败不是同一件事：检查失败要能重试，自动检查失败则不打扰。
      setState(
        manual ? { kind: "failed", message: "检查失败，请稍后重试" } : { kind: "idle" },
      );
    }
  };

  // 版本号取安装包真实版本：写死会在发版后与界面分叉。
  useEffect(() => {
    void getVersion()
      .then(setVersion)
      .catch(() => undefined);
    void runCheck(false);
  }, []);

  const skipVersion = async (target: string) => {
    try {
      await skipUpdate(target);
      setState({ kind: "skipped", version: target });
    } catch {
      // 这里失败的是本机写配置，不是网络；文案不能借用"检查失败"。
      setState({ kind: "failed", message: "保存跳过状态失败" });
    }
  };

  const unskip = async () => {
    try {
      await skipUpdate("");
    } catch {
      setState({ kind: "failed", message: "保存跳过状态失败" });
      return;
    }
    await runCheck(true);
  };

  const openReleases = (url: string) => {
    void openUrl(url).catch(() => undefined);
  };

  const stateText = (() => {
    switch (state.kind) {
      case "checking":
        return "检查中…";
      case "latest":
        return "已是最新";
      case "available":
        return `有新版本 ${state.version}`;
      case "skipped":
        return `已跳过 ${state.version}`;
      case "failed":
        return state.message;
      default:
        return "";
    }
  })();
  const stateClass =
    state.kind === "available" ? " is-available" : state.kind === "failed" ? " is-error" : "";

  return (
    <section className="settings-group" id="set-about">
      <h3 className="settings-label">关于</h3>
      <div className="settings-version-row">
        <div className="settings-version">
          <span className="settings-version-name">QuickQuestion</span>
          <span className="settings-version-num">{version ? `v${version}` : "—"}</span>
        </div>
        <div className="settings-version-actions">
          <span className={`settings-version-state${stateClass}`} aria-live="polite">
            {stateText}
          </span>
          {state.kind === "available" ? (
            <button
              type="button"
              className="settings-button settings-button--accent"
              onClick={() => openReleases(state.url)}
            >
              去下载
            </button>
          ) : (
            <button
              type="button"
              className="settings-button"
              disabled={state.kind === "checking"}
              onClick={() => void runCheck(true)}
            >
              检查更新
            </button>
          )}
        </div>
      </div>
      <div className="settings-version-extra">
        <span className="settings-hint">检查更新只读取 GitHub 上的版本号，不上传任何数据。</span>
        {state.kind === "available" && (
          <button
            type="button"
            className="settings-textbtn"
            onClick={() => void skipVersion(state.version)}
          >
            跳过此版本
          </button>
        )}
        {state.kind === "skipped" && (
          <button type="button" className="settings-textbtn" onClick={() => void unskip()}>
            不再跳过
          </button>
        )}
      </div>
    </section>
  );
}
