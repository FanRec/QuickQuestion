# QuickQuestion

桌面悬浮球 AI 问答工具。常驻桌面 → 随手一问 → 答案流式气泡显示 → 一键复制富文本。
通过浏览器调试协议（CDP）驱动**你自己的** Edge/Chrome 网页版 DeepSeek，无需 API Key，
复用网页登录态。所有问答只保存在本机。

![icon](src/assets/logo.png)

## 功能

- **悬浮球**：拖到顺手的位置常驻。点大球展开输入条（答案在上方气泡流式显示），
  点小球展开「今天/昨天/更早」分组的历史列表，支持搜索、复制、删除。
  右键球可隐藏；状态栏图标右键菜单的「显示/隐藏悬浮球」随当前状态切换，左键图标可直接显示。
- **独立输入条**：任意界面按 `Alt+Q`（可改），在鼠标位置弹出同一条输入条，
  支持单独拖动；可在设置里开启空闲后自动收起。
- **主窗口**：会话树 + 搜索 + 完整问答详情；代码块带语言名与复制按钮；
  Markdown / KaTeX 公式完整渲染。
- **放大阅读**：气泡上的放大按钮把这条问答摊成独立阅读框——可拖动、可自由缩放、
  常驻最上层，同时最多 4 张，历史列表的「更多」里也能直接开。
  卡片用的就是贴图那套样式（同一份 `--qq-*`、同一组类名），换「贴图样式」这里的
  配色与装饰跟着换；开在按钮那一角，正文文字以外的地方都能按住拖动，文字上拖仍是选字。
  用来边看边抄，平替一部分贴图工具的场景。
- **会话接续**：本机会话与 DeepSeek 网页会话一一绑定，重启后仍可接着聊；
  「＋新会话」一键开新话题；右键会话选「切换到该会话」，网页也跟着切过去。
- **图片提问**：`Ctrl+V` 直接粘贴截图。
- **深度思考 / 联网搜索**：开关随提问自动同步到网页端。
- **复制与贴图**：「复制」把富文本放进剪贴板；「贴图」把问答渲染成 PNG（含代码高亮、公式），供 Snipaste 贴到屏幕阅读。内置「经典」「朴素」两款样式，也可在设置里选用自己放进本地目录的预设。
- **更新检查**：设置页「关于」显示当前版本，可查是否有新版并一键打开 Releases 页；
  也可「跳过此版本」，不再提示这一版。
- **隐私**：问答与设置全部落在 `%APPDATA%` / `%LOCALAPPDATA%` 本机目录，不上传任何数据。
  唯一的对外请求是设置页「关于」里检查更新时读取 GitHub Releases 的版本号（只读版本号，
  不下载安装包）；断网或访问不到时静默跳过，不影响任何功能。

## 界面预览

| 悬浮球问答 | 历史记录 |
| --- | --- |
| ![悬浮球问答](docs/images/orb-qa.png) | ![历史记录](docs/images/history.png) |

![主窗口](docs/images/main-window.png)

## 环境要求

- Windows 10/11；macOS（Apple Silicon / Intel）；或 Linux（glibc ≥ 2.35 且系统提供 webkit2gtk-4.1：Ubuntu 22.04+ / Debian 12+ / Fedora 40+）
- 已安装 Edge 或 Chrome（Windows / Linux；macOS 使用系统 WebView）
- 一个能登录 [chat.deepseek.com](https://chat.deepseek.com) 的账号

## 下载安装

到 [Releases](../../releases) 页下载对应平台安装包：Windows（`.msi` / `.exe`）、
macOS（`.dmg`，按芯片选择 Apple Silicon / Intel 版）、Linux（`.AppImage` / `.deb`）。

安装包未签名：Windows 的 SmartScreen 提示时点「更多信息 → 仍要运行」；
macOS 首次打开若被拦截，右键 App →「打开」，或执行
`xattr -cr "/Applications/QuickQuestion.app"`。
Linux 包的 glibc 与 webkit2gtk-4.1 要求见上方「环境要求」，不满足时启动即报缺库。

## 从源码构建

```bash
npm install
npm run tauri dev     # 开发调试（全局单实例：已运行安装版时 dev 会直接退出，先关掉它）
npm run tauri build   # 产出安装包（NSIS / MSI）

# 调整内置贴片资源后重生成内联模块（KaTeX 升级时也需要）：
npm run gen:inline-assets
# 调整 src-tauri/icons/icon.png 后重生成各尺寸应用图标：
npm run gen:icon
# npm run dev 后浏览器访问 /render-preview.html 可预览贴片效果（需经 Vite，裸打开无效）
```

## 使用

1. 首次发送时若提示未登录，点「去登录」；设置里也可用「打开登录窗口」。
   应用会把浏览器窗口移到屏幕中央并切到 DeepSeek 登录页；完成后点「我已完成登录」，
   状态会自动刷新并把浏览器收回后台。
2. 问答历史在悬浮球小球、主窗口左侧都能查；右键可切换会话、删除单条或整个会话。
   左栏单击只是翻看，不会动网页；要让网页也切过去，用右键菜单的「切换到该会话」。
3. 设置里可调：主题、正文字号（主窗口阅读区与放大阅读框，三档）、系统提示词（会话首条注入）、
   贴图样式、快捷键、气泡/输入条自动消失时间、调试端口与回复完成判定毫秒数。
   主题也可从托盘右键菜单切换。贴图样式点预览卡片即选中，保存后生效；点行尾文件夹图标
   打开用户预设目录。预设写法见 [docs/CARD_PRESETS.md](docs/CARD_PRESETS.md)。

## 工作原理

应用启动一个带 `--remote-debugging-port` 的专用浏览器实例（独立 profile，
不影响你日常用的浏览器），经 CDP 向 DeepSeek 页面注入探测与输入脚本，
轮询读取本轮新回复并推送到气泡。架构与数据流详见
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；历史重构方案与保留的未决项见
[docs/REFACTOR_PLAN.md](docs/REFACTOR_PLAN.md)。

## 声明

该方式通过自动化接口驱动网页版服务，可能不符合服务条款，高频使用有触发账号风控的风险，
请自行斟酌。本项目与 DeepSeek 无关，仅为个人效率工具。

## 许可

[MIT](LICENSE) © FanRec
