# QuickQuestion 架构设计

桌面悬浮球 AI 问答工具：通过 CDP 驱动用户自己的 Edge/Chrome 网页版 DeepSeek，
把提问和复制答案的步骤压到最短。所有数据只保存在本机。

## 1. 分层

```
┌─ 前端窗口层 (React + TS) ──────────────────────────────────────┐
│  panel    悬浮球：主球 + 小球，三态（球 / 内嵌输入条 / 历史）  │
│  composer Alt+Q 独立输入条：同一 Composer 组件的另一实例       │
│  main     主窗口：会话树 / 搜索 / 详情 + 设置 + 帮助           │
│  reader   放大阅读框：一条问答一窗，可拖动缩放，最多 4 张      │
└──────────────────────┬─────────────────────────────────────────┘
                       │ invoke / event（类型化边界）
┌──────────────────────▼─────────────────────────────────────────┐
│  Tauri IPC 命令层 (commands/)                                  │
│  send_message · cancel_message · is_sending                    │
│  list_exchanges · list_sessions · active_session               │
│  remember_session · switch_session · delete_session            │
│  delete_exchange · get_exchange · copy_markdown                │
│  save_temp_image                                               │
│  open_login_window · park_browser_window · browser_status      │
│  get_settings · update_settings · list_card_presets            │
│  check_update · skip_update                                    │
│  load_card_preset · open_card_presets_dir · set_panel_visible  │
└──────────────────────┬─────────────────────────────────────────┘
┌──────────────────────▼─────────────────────────────────────────┐
│  Rust 内核 (src-tauri/src/)                                    │
│  cdp/        CDP WebSocket 客户端、注入脚本、流式轮询          │
│  browser/    Edge 启动/复用、端口探测、生命周期                │
│  store/      SQLite 仓储（Session / Exchange 单一数据源）      │
│  config.rs   settings.json 读写                                │
│  update.rs   更新检查：只读版本标签，不下载                    │
│  card_presets.rs  用户贴图预设目录扫描与资源内联               │
│  tray.rs     托盘菜单与悬浮球可见性单点控制                    │
│  commands/   IPC 实现，唯一编排层                              │
│  model.rs    Session / Exchange / BrowserStatus 领域类型       │
└──────────────────────┬─────────────────────────────────────────┘
                       │ CDP WebSocket / 文件 IO
┌──────────────────────▼─────────────────────────────────────────┐
│  外部系统：Edge(DeepSeek 网页) · SQLite 文件 · 剪贴板          │
└────────────────────────────────────────────────────────────────┘
```

进程级不变量：**同时只允许一个实例**。`tauri-plugin-single-instance` 在 Builder 里最先注册，
它的初始化发生在 `Builder::build()` 内、早于应用 setup；后启动的进程在插件里就被
`process::exit`，窗口、数据库、配置一样都不碰。所以 `AppState::new()`（开库）必须写在
`.setup()` 里，不能提前到 `run()` 开头——顺序反了，第二个进程就会在退出前白开一次库。
已运行的实例收到唤起回调，走 `tray::set_panel_visible(app, true)` 把悬浮球还原到前台
（与托盘左键同一条路径）。两个实例会抢同一个 CDP 端口、同一个 SQLite 文件和同一个全局快捷键，
所以这不是可选项；dev 构建与安装版共用同一 identifier，二者互斥是预期行为（它们共用同一份数据）。

## 2. 领域模型

```rust
struct Session {
    id: String,              // uuid
    title: String,           // 首条问答前显示「新会话」，之后取问题前 28 字
    created_at: i64,         // unix ms
    updated_at: i64,
    deepseek_chat_id: String, // 对应网页会话 UUID；空表示未绑定
}

struct Exchange {
    id: String,              // uuid，与前端流式事件 key 一致
    session_id: String,
    created_at: i64,
    question_text: String,
    answer_text: String,
    image_names: Vec<String>, // 随问落盘的粘贴图片文件名
}
```

复制格式：`## {短标题}\n{完整问题}\n{answer_text}`。短标题取问题首个非空行前 40 字；
问题本身很短（标题即全文）时不重复正文；图片按顺序以 `[图片1]`、`[图片2]` 追加到标题末尾。
实现见 `store/mod.rs::to_markdown`，短标题派生与贴图标题同源。

## 3. 数据流：发送一条消息

```
前端输入框回车
  → invoke("send_message", {text, files, deepThink, webSearch,
                             sessionId, newSession})
  → commands::send_message:
      1. try_begin_send 抢占发送权（一个问答周期内拒绝第二次提交）
      2. ensure_cdp：浏览器没起就起（离屏窗口 + 专用 profile），
         CDP 连接死了就重连；随后 reset_cancel，使准备期内的打断都能生效
      3. 会话决策（补绑先于创建，整个流程只会创建一个会话）：
         - 先尝试为未绑定的历史会话补绑 chat_id（机制见下文「按需补绑」）
         - newSession=true 或补绑后仍无绑定 → 本地新建会话
         - 有绑定 → 仅当网页不在目标 chat 时才导航，已在则跳过重载
      4. cdp::send：
         a. apply_modes 同步「深度思考/智能搜索」开关（导航后 DOM 重建，必须后置）
         b. subscribe 安装 mpsc 订阅者再发送，防事件丢失
         c. 上传图片（DOM.setFileInputFiles）、写入输入框
         d. 快照现有 .ds-message（位置标记 + 文本 + 最后一条答案），记下发出文本作为身份锚点，再派发 Enter
      5. spawn_reply_poller 每 80ms 读一次新回复：
         - 认锚点：发送后才能出现的用户消息里，文本含发出内容的那条；取其后第一个助手节点
         - 锚点未出现（或助手节点还没渲染）就继续等，不拿"最后一条未打标"顶替——
           那会先把上一条答案推给前端（闪旧答案）
         - 增量 → emit("qq://stream", {type:"delta", exchangeId, text})
         - 完成 = 生成停止且文本静默 quiet_ms；按钮状态卡住时由独立静默兜底
         - 完成 → 落库 → emit done；失败 → emit error（kind=loginRequired 等）
      6. 前端按 exchangeId 认领本窗口/本实例的事件，全局广播互不串扰
```

前端拿到的 delta 是**全量替换**而非拼接：丢一次增量下一条自动补齐，简单可靠。

**回复的序列化**：读取脚本在 `src-tauri/src/cdp/read_reply.js`（`include_str!` 引入，便于格式化
与回归）。它按 DOM 结构递归生成 Markdown，只读 `textContent`：不依赖 `innerText` 的布局语义
（节点脱离文档后 `innerText` 会退化为 `textContent`，段落与换行边界全部丢失，且入库后无法还原），
也不修改页面上的任何节点。回归跑 `node scripts/test-extract.mjs`，用系统 Edge 无头执行完整的
「定位本轮回复 → 序列化」链路，fixture 与期望输出在 `scripts/fixtures/`。

**chat_id 的按需补绑**：新建会话首条回复的 chat_id 来自 done 时刻的网页 URL（最多等 5s）。
SPA 导航晚于回复完成而拿不到时，照常落库并交付答案（不阻塞用户、不丢回复），会话保持未绑定。
下次用户在同一会话发送时，`send_inner` 在持有发送权、网页 URL 已由上次交互切稳的前提下补绑：
只写入仍未绑定的会话，且跳过已被其他本地会话占用的 chat_id，避免串会话；仍拿不到则按原语义另起会话。
没有后台定时写入，因此不存在补绑与新一轮发送的竞争。

### 3.1 会话指针与「接续」语义

三个指针职责固定，不再互相顶替（历史上"人在 B、内容是 A"就出在职责混淆）：

| 指针 | 含义 | 谁写 |
|---|---|---|
| `currentId` | 主窗口这条输入条的发送目标（用户意图焦点） | 左栏单击、搜索定位、发送成功、切换成功 |
| `selectedId` | 右栏展示哪一条问答 | 由 `currentId` 派生该会话最后一条 |
| `activeId` | 网页当前所在会话，只读投影 | `active_session` 命令、`qq://active` 事件 |

- **接续行 = 本输入条的发送目标**：主窗口按 `currentId` + 是否已绑定 `deepseek_chat_id` 派生（与后端 `send_inner` 的判断同源，未绑定时显示「未接续 · 发送将开启新会话」）；悬浮球/独立输入条没有会话列表，按 `activeId` 派生，因为那就是它的发送目标。
- **左栏单击只移动浏览焦点，不导航网页**：翻看历史不该每次整页重载。
- **右键「切换到该会话」是显式命令**：`switch_session` 真正导航网页并广播 `qq://active`，让网页位置、接续行与悬浮球发送目标一起收敛。回复进行中拒绝切换（导航会重建 DOM，正在轮询的回复会丢）。
- 未绑定网页会话的会话（历史迁移遗留）无法接续，后端发送时另建会话。

## 4. 模块边界与依赖方向

- `commands/` 依赖 `cdp/`、`browser/`、`store/`、`config/`、`model/`
- `cdp/` 依赖 `model/`；**不依赖** `store/`（CDP 只负责网页交互）
- `browser/`、`store/`、`config/` 依赖 `model/` 或 `error/`
- 依赖单向，无环。`commands/` 是唯一编排层。

## 5. 窗口通信

- 窗口间不直接通信，统一经 Rust 中转：前端 A `invoke` → Rust `emit` → 前端 B `listen`。
- 事件命名 `qq://` 前缀：`stream`（start/delta/done/error；start 在轮询启动前携带本轮 exchangeId，让前端早于 IPC 返回认领本轮）、`active`（网页当前会话；
  发送成功后与手动切换后都会广播）、`refresh`（数据已变，请重载）、`select`（定位某条问答）、
  `hotkey-input`、`settings-changed`、`panel-visibility`（悬浮球显示状态）。
- 后端事件是全局广播：每个实例用 `pendingExchangeIdRef` 只认自己发起的那一轮。
- 悬浮球可见性由后端 `set_panel_visible` 单点收口：托盘菜单、托盘左键、球右键菜单、Alt+F4
  都走它，实际窗口状态与托盘文案一起更新，再广播给前端收起临时 UI。

### 5.1 阅读框窗口（运行期创建）

`panel` / `composer` / `main` 由 `tauri.conf.json` 静态声明；阅读框是唯一按需创建的窗口，
因此它不能靠配置文件约束行为，规则全在 `src/lib/reader.ts`：

- label 为 `reader-<exchangeId>`，一条问答一张，天然去重；关闭即销毁，不常驻。
- 上限 4 张（`READER_MAX`）。超限不排队、不替换，由调用方提示用户先关一张。
- **隐藏创建 → 物理像素定位 → 窗口首帧后自行 `show`**。顺序不能颠倒：构造选项的
  `x/y/width/height` 是逻辑像素，定位统一走 `set_window_bounds`（物理像素，与面板/输入条
  同一条路径）；早于页面加载 `show` 会露出 WebView 白底，所以显示由 `ReaderWindow` 自己触发。
- **锚点是按钮右下角，不是左上角**：调用方传触发按钮的 `right/bottom`，阅读框的右下角就落在
  这一点上，入场动画的 `transform-origin` 也是右下角——视觉上从按钮里长出来。同锚点再开一张
  时依次向左上错开 24px；越界时锚点让位，夹回工作区。
- 零铬交互：**拖动 = 正文文字以外的一切**（边框、装饰层、问题行、正文块之间的空白），
  缩放 = 四条边各 10px + 四个角各 20px 的带。判据是一次命中测试而不是位移阈值：
  按下点在 `.markdown` 的文本元素（p/li/h1–h6/blockquote/td/th/pre/code/a/strong/em/katex）里
  就是选字，否则就是拖窗——「在文字上拖 = 选中」是阅读器的本能，不该让用户先按修饰键；
  想从正文拖就按住 Shift。原生滚动条不是 DOM 子元素，按住时事件落在 `.reader-scroll` 自己身上，
  所以按 `clientX - rect.left >= clientWidth` 排除滚动条槽。
  右键与中键都不用来拖：Win32 的移动环是左键驱动的（tao 发的是
  `ReleaseCapture` + `WM_NCLBUTTONDOWN/HTCAPTION`），换个键发起会卡在等左键松开。
  卡面不设 `cursor`——`grab` 会让整个拖动过程挂着 Chromium 自绘的手形指针，
  而系统拖动本该是普通箭头，两个指针来回切才是难看的来源；缩放带用系统的缩放指针。
  关闭钮从 96px 外渐显（`pointer-events` 同步开关），常驻会挡住右上角的拖动手势。
- 内容真相仍只在库里：URL 只带 id，窗口启动后 `get_exchange` 取正文，不传正文、不依赖
  跨窗口事件。
- 权限靠 capability 的窗口 glob `reader-*` 授予，新增运行期窗口时必须同步那一条。

## 6. 设计令牌（src/styles/tokens.css）

唯一视觉事实源，组件只消费 CSS 变量，换肤不改组件：
品牌紫主色 + 语义色（success/danger）、中性色阶、表面色阶、R8/R12/R16 圆角、
S1–S3 阴影、160ms `cubic-bezier(.2,.8,.2,1)` 动效、明暗双主题（`:root[data-theme]`）。

Markdown 渲染的五个出口（主窗口、阅读框、气泡、剪贴板、贴图）共用 `src/lib/markdown.ts`
的 `createMarkdown({ katexOutput, highlight })` 基线：解析选项与安全设置只有一处定义，
差异由参数显式登记。其中主窗口与阅读框是同一种「给人读」的形态，再往上收一层
`createReadingMarkdown()`——代码块头栏（语言名 + 复制按钮）与宽表滚动容器只定义一次，
事件委托靠 `data-code-copy` 命中，两处 DOM 必须逐字一致，因此不留给调用方拼装。

排版 CSS 分两类：阅读面（`styles/markdown.css` 的 `.markdown`，字号/行高/46em 行宽）
只有一套，主窗口详情与阅读框共用；气泡与导出卡片的字号间距没有共同值，各自维护，
不合并——合并只能靠变量层层覆盖，反而更难读。

阅读框**完全复用**贴图卡片的样式，复用发生在三个层面，没有一层是抄的：

1. **同一个字符串**。色板与装饰图都来自 `card-tokens.ts` 的 `CLASSIC_THEME_CSS`/`PLAIN_THEME_CSS`，
   导出卡片与阅读框 import 的是同一个常量（`src` 里 `#ece5ff` 这类字面值只出现在这个文件）。
2. **同一套类名**。`.reader-card` 同时是 `.qq-frame`，`.reader-sheet` 同时是 `.qq-card`，
   问题行同时是 `.qq-title`，装饰层就是 `.qq-decor-top`/`.qq-decor-bottom`。于是预设里
   针对这些类的规则对阅读框同样生效——plain 的「藏装饰、去标题竖条」不需要在阅读框这边再写一遍。
3. **同一个明暗轴**。卡根按当前主题写 `data-qq-theme`，因为变量是按
   `.qq-frame[data-qq-theme="dark"]` 取值的；`useThemeName()` 观察 `:root[data-theme]` 投影过去。

语义令牌（`--text-primary`/`--accent`/`--surface-sunken`/`--separator`/`--separator-strong`）就地
投影到 `--qq-body`/`--qq-accent`/`--qq-code-bg`/`--qq-table-line`/`--qq-border`，`.markdown` 的
代码块、表格、分隔线、引用因此自动跟上，样式表里不用为阅读框写分支。换「贴图样式」或用明暗
主题时，已开着的阅读框就地换装：`onSettingsChanged` 重载 `loadPresetThemeCss` 换掉注入的
`<style>`，`useThemeName()` 改 `data-qq-theme`。

**不共享的只有三件，都是表面性质决定的**：

- **尺度**。卡片是 800px 海报（正文 20px、圆角 42/30、内边距 20/46/48），窗口默认 560 宽且要
  跟着「正文字号」走。所有长度乘同一个 `--rd-scale: .62`（带宽 `--qq-frame-pad`、圆角
  `--qq-frame-radius`/`--qq-card-radius`、内边距 `--qq-card-pad-*` 都从 token 折），比例只此一处；
  预设把圆角改成 8px（plain），阅读框自然跟着变成 4.96px。
- **内容盒**。卡片底部留 150px 给吉祥物，窗口里内容要滚到底，所以阅读面省掉吉祥物，
  底部内边距不折。正文色取 `--qq-body` 而不是 muted：卡片 muted 的 `#8d859c` 在 13px 下只有
  3.1:1，次级色留在应用里已过 AA 的值。
- **Markdown 起点**。阅读面用 `createReadingMarkdown()`（代码块带语言头栏与复制按钮），
  贴图用海报版（代码块是行号）；问题行在窗口里单行截断（海报上可以折三行）。
  这是「读」与「贴」两种用途的差异，不是配色差异。

共享靠类名，就必须挡住海报尺度的那一半：预设可以写 `.qq-title{font-size:40px}`（文档允许
预设写普通规则），这种规则不能把窗口里的问题行撑成海报标题。所以几何与字号用两级特异性
钉住（`.reader-root .reader-card`、`.reader-card .reader-question`、`.reader-card .reader-sheet`
的 `padding:0`），颜色与 `display` 仍留在单类，预设该改的照样改。`scripts/test-reader-theme.mjs`
把这条守住了：注入 plain 变量层后断言圆角变 4.96px、竖条与装饰变 `display:none`、
再注入 `.qq-title{font-size:40px}` 断言字号仍是 13px。改坏任一处测试立刻变红（已验证过）。
换预设的实时性走两条：设置页「保存」与「刷新」都广播 `qq://settings-changed`，前者改 id、
后者让已开的阅读框重读同一份文件。

### 6.1 贴图样式预设

贴图是导出函数 `PNG = Render(content, theme, presetCss)`。骨架（DOM、markdown、高亮、公式、尺寸）由 `card-css.ts` 固定，预设只通过 `--qq-*` 变量覆盖外观；主题是正交轴，渲染时在 `.qq-frame` 上写 `data-qq-theme`，一份预设可带两套颜色。

预设来源两条，返回同一种 CSS 片段：内置的 `classic`/`plain` 在前端常量里（只有 id/label 的轻量元数据在 `card-preset-meta.ts`，重样式模块按需 import，避免内联资产进入主 bundle）；用户预设放在 `%LOCALAPPDATA%/QuickQuestion/card-presets/<id>/`，由 `card_presets.rs` 读取 `tokens.css` 并把约定资源文件转成 data URI 后返回。设置只存预设 id，不存 CSS——用户改文件后刷新即可生效，不产生第二份真相。预览卡片与真实贴图调用同一个 `markdownToPng`，所见即所得；预设加载失败显式报错，不静默回退。完整契约见 [CARD_PRESETS.md](CARD_PRESETS.md)。

## 7. 运行期外观偏好

主题（明/暗/跟随系统）与阅读区字号档位都不是配置项，而是 localStorage 里的两份独立状态
（`qq-theme`、`qq-text-size`），由 `lib/theme.ts` 与 `lib/text-size.ts` 各自 load/apply/watch。
放进 `config.json` 会引入一次异步读取，首帧必然先闪错误配色；localStorage 是同步的，
`main.tsx` 在 render 之前就能把 DOM 属性写完。四个窗口同源共享，跨窗口同步靠 `storage` 事件。

| 偏好 | DOM 投影 | 消费范围 |
|---|---|---|
| `ThemeMode` | `:root[data-theme]` | 全部窗口，切换 25 个颜色令牌 + 7 个代码高亮令牌 |
| `TextSize` | `:root[data-text-size]` | 主窗口阅读区与阅读框；改一个 `--fs-boost`（0/2/4px），9 个 `--fs-read-*` 令牌由 `calc()` 派生 |

字号刻意不用 `setZoom`、也不做根字号 + rem 全量改造：前者连 padding 与圆角一起放大，
后者会把侧栏的像素布局一起带偏。悬浮球（132×56）与输入条（320×60）是定尺寸窗口，
放大字号必然溢出，因此**不消费** `--fs-read-*`——这条边界写在 `tokens.css` 的注释里。

托盘「主题」子菜单是唯一需要后端参与的入口，但仍遵守单一写入方：
后端只 `emit("qq://theme-set")` 广播意图，前端 `commitTheme()` 负责上色、持久化，
再经 `sync_theme` 回报勾选态。后端因此不缓存主题，勾选态纯粹是镜像。

回归见 `scripts/test-appearance.mjs`：用无头 Edge 读 `getComputedStyle`，
断言 18 个选择器 × 3 档的字号，以及文字令牌在四种表面上均满足 WCAG AA 4.5:1。
这两类错误都不会在运行时暴露（变量名写错只会静默失效），必须由测试兜住。

## 8. 失败路径

| 情形 | 检测 | 行为 |
|---|---|---|
| 未登录 | LOGIN_STATE_JS：URL / 可见登录 UI / 输入框缺失，返回结构化原因 | 错误事件 `kind=loginRequired`，前端弹「去登录」按钮（不靠文案猜） |
| 会话中途过期 | 轮询中回复框消失且登录态为未登录 | 同上，立即中断本轮 |
| 验证码 | 页面文本含验证关键词 / captcha 节点 | 错误提示人工完成验证 |
| 网页改版 | 输入框/回复容器探测失败 | 带诊断信息的错误事件，不静默 |
| 断连 | WebSocket 关闭（alive=false） | 下次 ensure_cdp 自动重连；轮询中则报「连接已断开」 |
| 用户取消 | cancel_message 置取消标志 | 轮询任务停止本机接收（网页端无法强制停止生成），本机气泡清空、不落库；已发出的消息仍在网页端 |
| 超时 | 180s 未完成 | 「等待回复超时」错误事件 |
