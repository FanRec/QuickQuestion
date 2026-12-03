# 更新检查（只提醒、不安装）实施方案

> 状态：P1 已实现（2026-12-03）· 目标版本 v0.1.4 · 影响面：新增 1 个模块、2 个命令、1 处设置页 UI

## 1. 目标与非目标

**目标**：任意已安装版本启动后能知道"官方是否有更新"，并能一键落到 Releases 最新页。

**非目标**（明确不做，避免范围蔓延）：

- 不做应用内下载安装包、不做静默替换、不做增量补丁；
- 不引入 `tauri-plugin-updater`，不生成/保管签名密钥，不改 `createUpdaterArtifacts`；
- 不做后台定时轮询、不做弹窗、不抢焦点、不做托盘气泡通知；
- 不做灰度、渠道（beta）、回滚版本比较。

**为什么不做自动安装**：Tauri 的更新链路要求 minisign 密钥对（官方文档原文：签名 "cannot be disabled"），
且 macOS 侧替换 `.app` 与"未签名分发"冲突——更新后应用可能无法启动，而用户没有自救路径。
当前三平台安装包均未签名，自动安装这一档在 macOS 上不是"有风险"，是"不成立"。

## 2. 机制

```
启动/打开设置
   │
   ├─ GET https://github.com/FanRec/QuickQuestion/releases/latest   （不跟随重定向）
   │     └─ 302 → Location: .../releases/tag/v0.1.4
   │
   ├─ 解析 tag → 校验 vX.Y.Z → 与 env!("CARGO_PKG_VERSION") 比三段数字
   │
   └─ 有新版本 → 设置页一行「v0.1.3 · 有新版本 v0.1.4 ›」
                 └─ 点击 openUrl(".../releases/latest") → 浏览器落到最新页
```

选 `github.com/.../releases/latest` 而不是 `api.github.com`：后者未认证限 60 次/小时按 IP 计，
前者没有配额；同时草稿不进 `latest`、标了 prerelease 的也不进，正好匹配现有"建草稿→人工 Publish"流程。

**跳固定地址而不是拼接 tag**：跳转目标永远是 `/releases/latest`，由 GitHub 决定最终落点。
即使响应被篡改，最坏结果也只是"误报有新版本"，不会变成任意 URL 注入 opener。

## 3. 契约（这套方案的长期资产）

| 契约 | 违反的后果 | 约束在哪 |
|---|---|---|
| tag 必须是 `vX.Y.Z` 三段数字 | 老客户端把新版本当非法 tag，静默不提示 | 已烧进每个已发布客户端 |
| 仓库地址不变（`FanRec/QuickQuestion`） | 老客户端查不到更新 | 已烧进每个已发布客户端 |
| GitHub 的 `releases/latest` 重定向语义 | 同上 | 未文档化，但稳定十余年 |

要改其中任何一条，必须先发一版同时支持新旧两种规则的客户端，再切换。

## 4. 改动清单

| 文件 | 改动 | 规模 |
|---|---|---|
| `src-tauri/src/update.rs` | 新增：版本解析、tag 校验、比较、一次 HTTP | ~85 行（含单测） |
| `src-tauri/src/config.rs` | 加 `skipped_version: String` + setter | ~12 行 |
| `src-tauri/src/commands/mod.rs` | `UpdateCheck` 枚举 + `check_update`、`skip_update` | ~45 行 |
| `src-tauri/src/lib.rs` | 注册 2 个命令 | 2 行 |
| `src-tauri/tests/update_live.rs` | 外部契约的手动验证（`#[ignore]`） | ~25 行 |
| `src/lib/api.ts` | `UpdateCheck` 类型 + 2 个函数 | ~12 行 |
| `src/components/AboutSection.tsx` | 新增：「关于」分组，状态收在组件内 | ~130 行 |
| `src/windows/SettingsPanel.tsx` | 加导航项 + 挂载 `<AboutSection />` | ~10 行 |
| `src/windows/SettingsPanel.css` | `.settings-version-*` / `.settings-textbtn` / `--accent` 按钮 | ~60 行 |
| `README.md` | 功能一条 + 隐私口径改写 | 1 段 |
| `docs/ARCHITECTURE.md` | 图示补 `update.rs` 与两个命令 | 2 行 |

依赖不新增：`reqwest` 已在 Cargo.toml，`tauri-plugin-opener` 已注册。

## 5. 核心实现

### 5.1 纯函数（可单测，不碰网络）

```rust
const RELEASES_LATEST: &str = "https://github.com/FanRec/QuickQuestion/releases/latest";

/// "v0.1.3" / "0.1.3" → (0,1,3)；两段、四段、带 rc/pre、非数字一律 None。
pub fn parse_version(raw: &str) -> Option<(u64, u64, u64)> {
    let s = raw.trim().trim_start_matches(['v', 'V']);
    let parts: Vec<&str> = s.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    Some((
        parts[0].parse().ok()?,
        parts[1].parse().ok()?,
        parts[2].parse().ok()?,
    ))
}

/// 从 302 的 Location 取 tag。tag 是不可信输入：只接受纯版本号，
/// 带 query/fragment/路径分隔符的一律丢弃，避免后续拼 URL 时被注入。
pub fn tag_from_location(location: &str) -> Option<String> {
    let tag = location.split("/releases/tag/").nth(1)?;
    if tag.contains('?') || tag.contains('#') || tag.contains('/') {
        return None;
    }
    parse_version(tag).map(|_| tag.to_string())
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(l), Some(c)) => l > c, // 必须按数字比，"0.1.10" < "0.1.9" 的字符串陷阱
        _ => false,
    }
}
```

### 5.2 网络（唯一 I/O）

```rust
pub async fn fetch_latest_tag() -> Result<Option<String>, AppError> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none()) // 不跟随，自己读 Location
        .timeout(Duration::from_secs(6))
        .user_agent(concat!("QuickQuestion/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::msg(format!("检查更新失败：{e}")))?;
    let resp = client.get(RELEASES_LATEST).send().await
        .map_err(|e| AppError::msg(format!("检查更新失败：{e}")))?;
    if !resp.status().is_redirection() {
        return Ok(None); // 404 = 还没有已发布版本，按"无更新"处理
    }
    Ok(resp
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .and_then(tag_from_location))
}
```

### 5.3 命令

```rust
/// 枚举而不是 Option<Info>：None 无法区分"已是最新"与"用户跳过了这一版"，
/// 把前者说成后者就是撒谎。url 由后端给出固定地址，前端不拼接 tag。
#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum UpdateCheck {
    Latest,
    Available { version: String, url: String },
    Skipped { version: String },
}

#[tauri::command]
pub async fn check_update(state: State<'_, Arc<AppState>>) -> Result<UpdateCheck, AppError> {
    let current = env!("CARGO_PKG_VERSION");
    let latest = update::fetch_latest_tag().await?
        .ok_or_else(|| AppError::msg("检查更新失败：无法获取最新版本"))?;

    // 先判"是否更新"，再判"是否被跳过"：跳过后又手动装上该版本时，
    // 最新版就是自己，应显示"已是最新"而不是"已跳过"。
    if !update::is_newer(&latest, current) {
        return Ok(UpdateCheck::Latest);
    }
    if latest == state.config.load().skipped_version {
        return Ok(UpdateCheck::Skipped { version: latest });
    }
    Ok(UpdateCheck::Available {
        version: latest,
        url: update::RELEASES_LATEST.to_string(),
    })
}

/// 跳过某个版本：单独入口，不进 update_settings 白名单，
/// 避免前端设置快照覆盖后端字段（与 last_session_id 同一纪律）。
#[tauri::command]
pub fn skip_update(state: State<'_, Arc<AppState>>, tag: String) -> Result<(), AppError> {
    let tag = tag.trim();
    if !tag.is_empty() && update::parse_version(tag).is_none() {
        return Err(AppError::msg("版本号格式无效"));
    }
    state.config.set_skipped_version(tag)
}
```

返回 `Err` 表示这次没查成，**"响应不符合约定"也算失败**，不能吞成 `Latest`——
前端只有拿到 `Err` 才会说"检查失败"，否则会把"不知道"说成"已是最新"。

### 5.4 前端

- 版本号取 `getVersion()`（`@tauri-apps/api/app`），不硬编码。
- 设置页新增「关于」分组，放在导航最后：
  - 常态：`v0.1.3 · 已是最新`
  - 有新版：`v0.1.3 · 有新版本 v0.1.4` + 「去下载」+「跳过此版本」
  - 失败：`v0.1.3 · 检查失败，请稍后重试`（仅手动点过检查时显示）
- 打开设置页时自动查一次；「检查更新」按钮强制再查。
- 跳转用 `openUrl`（与 `MainWindow.tsx` 现有外链同一路径）。
- 状态用可辨识联合（`checking/idle/latest/available/skipped/failed`），不用多个布尔值，
  从类型上排除"正在检查且已有新版"这类矛盾组合。
- 整节收进 `src/components/AboutSection.tsx`，状态、请求、动作都在组件内闭环：
  它是唯一消费者，摊回设置页只会让页面多背几个 state 和回调。
  样式仍留在 `SettingsPanel.css`——`.settings-*` 是页面级视觉语言，不属于单个分组。
- 「去下载」用强调色普通按钮而非填充主按钮：页脚的「保存」已是本页唯一主按钮，
  同一屏两个填充按钮会互相争夺注意力。

## 6. 测试与验收

**先写测试再写实现**，三条纯函数是这套方案唯一会静默失效的地方：

| 用例 | 断言 |
|---|---|
| `parse_version` | `v0.1.3`/`0.1.3` → 三元组；`0.1.3-rc1`、`1.2`、`1.2.3.4`、`1..3`、`1.2.x` → `None` |
| `tag_from_location` | 正常 Location 取到；带 `?`/`#`/额外 `/` → `None`；不含 `/releases/tag/` → `None` |
| `is_newer` | `0.1.10 > 0.1.9`（字符串比较会错的用例）、`0.2.0 > 0.1.99`、相等为 false |

**真实请求单独验一次，不写进 CI**：外部契约不能靠 mock 证明（mock 只能验证"我以为的形状"）。
文档记录预期输出，发版前用 `curl -sI` 手工核一次 302 的 Location。

**门禁**（与 CI 一致）：`cargo clippy --all-targets` → `cargo test` → `npm run build`。

**手动验收 3 个场景**：

1. 联网、已最新 → 设置页显示「已是最新」；
2. 临时把 `Cargo.toml` 版本改成 `0.1.2` 重新 build → 显示「有新版本 v0.1.4」，点「去下载」落到 Release 页，改回版本号；
3. 断网点「检查更新」→ 显示错误文案、不崩、不误报最新；自动检查路径下失败无任何提示。

## 7. 交付顺序

| 步骤 | 内容 | 完成判据 |
|---|---|---|
| P1-1 | `update.rs` + 单测（不接线） | `cargo test` 绿，行为零变化 |
| P1-2 | `config.rs` 字段 + `check_update`/`skip_update` + 注册 | `cargo clippy` 绿 |
| P1-3 | 设置页「关于」分组 | `npm run build` 绿 + 场景 1/3 通过 |
| P1-4 | README 隐私一节 | 文案与实现一致 |
| P2（可选） | 启动后延迟 45s 后台查一次 + 托盘菜单动态项「新版本 vX.Y.Z」 | 场景 2 通过；改动局限在 `lib.rs` + `tray.rs` |

P1 单独可发布：用户打开设置就知道有没有新版。P2 解决"不打开设置就不知道"，代价是要存
`TrayIcon` 句柄并重建菜单，所以排在后面，不阻塞主链路。

## 8. 风险

| 风险 | 影响 | 处置 |
|---|---|---|
| GitHub 不可达（国内网络） | 检查失败 | 静默降级为"没有提示"，不误跳、不报错；文档如实说明 |
| tag 命名规则变更 | 老客户端停止提示 | 列入发布检查项：发版只允许 `vX.Y.Z` |
| 无 manifest 签名 | 理论上可被篡改版本号 | 跳固定 URL，最坏只影响"是否提示"；不下发任何可执行内容 |
| 企业代理/系统代理未被 reqwest 使用 | 内网始终"无更新" | 先不做代理读取，等真实反馈再决定（不预先为推测的失败写代码） |

## 9. 已落地的决定

1. 「关于」是导航最后独立一项，不并入「高级设置」——折叠的 `<details>` 里等于藏起来。
2. P2（启动后台查 + 托盘菜单项）本期未做。它解决的是"不打开设置就不知道"，
   需要给 `TrayIconBuilder` 显式 id 并保存句柄、在发现更新时重建菜单，
   与 P1 无耦合，可作为下一批独立推进。
