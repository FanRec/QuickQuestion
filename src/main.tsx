import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/global.css";
import { PanelWindow } from "./windows/PanelWindow";
import { ComposerWindow } from "./windows/ComposerWindow";
import { MainWindow } from "./windows/MainWindow";
import { ReaderWindow } from "./windows/ReaderWindow";
import {
  applyTheme,
  commitTheme,
  isThemeMode,
  loadTheme,
  syncThemeChecks,
  watchTheme,
} from "./lib/theme";
import { applyTextSize, loadTextSize, watchTextSize } from "./lib/text-size";
import { onThemeSet } from "./lib/events";

const windowId = new URLSearchParams(window.location.search).get("window");
applyTheme(loadTheme());
watchTheme();
// 字号被主窗口与阅读框的阅读区消费；定尺寸的球/输入条执行这段是空操作。
// 不做窗口分支：各窗口行为一致，少一条会随窗口增减而失效的条件。
applyTextSize(loadTextSize());
watchTextSize();

// 启动时把已持久化的主题回报给后端，校正托盘勾选态（托盘初始只能猜「跟随系统」）。
syncThemeChecks();

// 托盘「主题」子菜单：广播到所有窗口，谁在屏幕上谁立即上色。
// 三个窗口都会 commit 一次（写入同一个值、回报同一个勾选态），
// 幂等且代价是三条几百字节的 IPC；换成「只主窗口响应」反而要依赖隐藏窗口
// 不被节流，且会引入一个随窗口增减而失效的分支。
void onThemeSet((mode) => {
  if (isThemeMode(mode)) commitTheme(mode);
});

function App() {
  switch (windowId) {
    case "main":
      return <MainWindow />;
    case "composer":
      return <ComposerWindow />;
    case "reader":
      return <ReaderWindow />;
    case "panel":
    default:
      return <PanelWindow />;
  }
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
