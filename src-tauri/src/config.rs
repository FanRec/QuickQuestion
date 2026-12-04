use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::error::AppError;

/// 应用设置。端口/静默窗口存 Rust 侧 JSON；主题是纯前端表现，存 localStorage。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// 缺字段时取默认值：旧版本 settings.json 只有部分字段，
    /// 若任一必填字段缺失会导致整份反序列化失败、全量重置。
    #[serde(default = "default_port")]
    pub browser_port: u16,
    #[serde(default = "default_quiet_ms")]
    pub quiet_ms: u64,
    /// 会话首条问答前注入的长期设定；为空则不注入。
    #[serde(default)]
    pub system_prompt: String,
    /// 上次退出前选中的本地会话，启动时恢复。
    #[serde(default)]
    pub last_session_id: String,
    /// 全局唤起快捷键，格式如 "Alt+Q"；留空则不注册。
    #[serde(default)]
    pub hotkey: String,
    /// 回复气泡自动消失秒数；0 表示永不消失。
    #[serde(default = "default_bubble_hide")]
    pub bubble_hide_secs: u64,
    /// 独立输入条整体自动收起秒数；0 表示永不收起。
    #[serde(default)]
    pub popup_hide_secs: u64,
    /// 贴图样式预设 id；只存标识，不存 CSS 内容。
    #[serde(default = "default_card_preset")]
    pub card_preset: String,
    /// 用户点过「跳过此版本」的 tag。单一写入口是 `set_skipped_version`，
    /// 不在 update_settings 白名单里：前端设置快照不得覆盖它。
    #[serde(default)]
    pub skipped_version: String,
}

fn default_card_preset() -> String {
    "classic".to_string()
}

fn default_bubble_hide() -> u64 {
    5
}

fn default_port() -> u16 {
    9222
}

fn default_quiet_ms() -> u64 {
    900
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            browser_port: 9222,
            quiet_ms: 900,
            system_prompt: String::new(),
            last_session_id: String::new(),
            hotkey: "Alt+Q".to_string(),
            bubble_hide_secs: 5,
            popup_hide_secs: 0,
            card_preset: default_card_preset(),
            skipped_version: String::new(),
        }
    }
}

#[derive(Clone)]
pub struct ConfigService {
    path: std::path::PathBuf,
    /// 把 read-modify-write 收进同一把锁：发送落库、用户切会话、保存设置
    /// 可能并发发生，裸 load→改→save 会让后写覆盖前写。
    write_lock: Arc<Mutex<()>>,
}

impl ConfigService {
    pub fn new() -> Self {
        let dir = dirs::data_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("QuickQuestion");
        Self {
            path: dir.join("settings.json"),
            write_lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn load(&self) -> Settings {
        self.load_inner()
    }

    fn load_inner(&self) -> Settings {
        std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
            .map(normalize)
            .unwrap_or_default()
    }

    /// 只更新启动恢复点，不动其他字段。last_session_id 的单一写入口。
    pub fn set_last_session(&self, id: &str) -> Result<(), AppError> {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut settings = self.load_inner();
        settings.last_session_id = id.to_string();
        self.save_inner(&settings)
    }

    /// CAS 回滚恢复点：仅当当前值仍等于 expected（本轮写入的值、期间未被用户改动）
    /// 时才写回 target。避免回复失败时把用户期间主动切换的会话覆盖成旧快照。
    /// 返回是否实际写入。
    pub fn restore_last_session_if(&self, expected: &str, target: &str) -> Result<bool, AppError> {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut settings = self.load_inner();
        if settings.last_session_id != expected {
            return Ok(false);
        }
        settings.last_session_id = target.to_string();
        self.save_inner(&settings)?;
        Ok(true)
    }

    /// 记住用户跳过的版本。传空串即清除跳过状态（下次仍会提示该版本）。
    pub fn set_skipped_version(&self, tag: &str) -> Result<(), AppError> {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut settings = self.load_inner();
        // 存进去的值要与 check_update 的比较对象逐字相等，否则带空白的 tag
        // 会让"跳过"失效（比较永远不等）而用户看不到任何报错。
        settings.skipped_version = tag.trim().to_string();
        self.save_inner(&settings)
    }

    pub fn save(&self, settings: &Settings) -> Result<(), AppError> {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.save_inner(settings)
    }

    /// 在写锁内完成 read-modify-write：供多字段合并使用。
    /// 调用点只负责挑选字段（白名单），原子性由这里保证——否则
    /// 调用点裸 load→改→save 会与 set_last_session / set_skipped_version
    /// 并发，旧快照把刚写入的后端专属字段冲掉。
    pub fn update<F>(&self, change: F) -> Result<(), AppError>
    where
        F: FnOnce(&mut Settings),
    {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut settings = self.load_inner();
        change(&mut settings);
        self.save_inner(&settings)
    }

    /// 不加锁的实际写盘；只供已持有 write_lock 的方法调用，避免嵌套死锁。
    fn save_inner(&self, settings: &Settings) -> Result<(), AppError> {
        let settings = normalize(settings.clone());
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::msg(format!("无法创建配置目录：{e}")))?;
        }
        let json = serde_json::to_string_pretty(&settings)
            .map_err(|e| AppError::msg(format!("配置编码失败：{e}")))?;
        // 先写临时文件再改名：直接写目标文件会先截断，进程在中途退出（强杀/断电）
        // 就留下空文件，下次 load() 反序列化失败退回 Default，连用户填的长期设定一起丢。
        // 同目录改名在 Windows 与 Unix 上都是原子替换。
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, json)
            .map_err(|e| AppError::msg(format!("保存设置失败：{e}")))?;
        std::fs::rename(&tmp, &self.path)
            .map_err(|e| AppError::msg(format!("保存设置失败：{e}")))?;
        Ok(())
    }
}

fn normalize(mut s: Settings) -> Settings {
    if s.browser_port == 0 {
        s.browser_port = 9222;
    }
    if !(200..=5000).contains(&s.quiet_ms) {
        s.quiet_ms = 900;
    }
    // 上限与设置页输入框的 max 对齐；非负已由 u64 的类型保证，无需再钳一次。
    s.bubble_hide_secs = s.bubble_hide_secs.min(600);
    s.popup_hide_secs = s.popup_hide_secs.min(600);
    if s.hotkey.trim().is_empty() {
        s.hotkey = "Alt+Q".to_string();
    }
    s.card_preset = s.card_preset.trim().to_string();
    if s.card_preset.is_empty() {
        s.card_preset = default_card_preset();
    }
    s.skipped_version = s.skipped_version.trim().to_string();
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 旧版本 settings.json 只有部分字段：缺 browser_port/quiet_ms 时
    /// 必须靠 serde(default) 反序列化成功，而不是整份回退到默认值。
    #[test]
    fn partial_settings_json_keeps_present_fields() {
        let json = r#"{"systemPrompt":"我的长期设定","lastSessionId":"sess-1"}"#;
        let s: Settings = serde_json::from_str(json).expect("缺字段应仍能反序列化");
        assert_eq!(s.system_prompt, "我的长期设定");
        assert_eq!(s.last_session_id, "sess-1");
        // 缺失字段取 default，而非把整份设置重置。
        assert_eq!(s.browser_port, 9222);
        assert_eq!(s.quiet_ms, 900);
        assert_eq!(s.card_preset, "classic");
        // 老配置没有跳过版本字段，必须默认空串而不是解析失败。
        assert_eq!(s.skipped_version, "");
    }

    #[test]
    fn normalize_clamps_values() {
        let s = Settings {
            browser_port: 0,
            quiet_ms: 999999,
            bubble_hide_secs: 9999,
            popup_hide_secs: 9999,
            hotkey: "  ".into(),
            card_preset: "  ".into(),
            ..Settings::default()
        };
        let n = normalize(s);
        assert_eq!(n.browser_port, 9222);
        assert_eq!(n.quiet_ms, 900);
        assert_eq!(n.bubble_hide_secs, 600);
        assert_eq!(n.popup_hide_secs, 600);
        assert_eq!(n.hotkey, "Alt+Q");
        assert_eq!(n.card_preset, "classic");
    }

    /// 保存走"临时文件 + 改名"：写完不能留下 .tmp，且内容可原样读回。
    #[test]
    fn save_roundtrips_and_leaves_no_temp_file() {
        let dir = std::env::temp_dir().join(format!("qq-config-test-{}", std::process::id()));
        let svc = ConfigService {
            path: dir.join("settings.json"),
            write_lock: Arc::new(Mutex::new(())),
        };
        let settings = Settings {
            system_prompt: "长期设定".into(),
            last_session_id: "sess-9".into(),
            ..Settings::default()
        };
        svc.save(&settings).expect("保存应成功");

        assert_eq!(svc.load().system_prompt, "长期设定");
        assert_eq!(svc.load().last_session_id, "sess-9");
        assert!(!dir.join("settings.json.tmp").exists(), "不应残留临时文件");

        std::fs::remove_dir_all(&dir).ok();
    }

    /// 恢复点回滚是 CAS：只有当前值仍是预期值才写回，
    /// 期间用户已切到别的会话时不能覆盖其选择。
    #[test]
    fn restore_last_session_only_when_value_matches() {
        let dir = std::env::temp_dir().join(format!("qq-config-cas-{}", std::process::id()));
        let svc = ConfigService {
            path: dir.join("settings.json"),
            write_lock: Arc::new(Mutex::new(())),
        };
        svc.save(&Settings {
            last_session_id: "sess-a".into(),
            ..Settings::default()
        })
        .expect("保存应成功");

        // 期望值不匹配：不写，保留用户当前的选择。
        assert!(!svc
            .restore_last_session_if("sess-b", "sess-old")
            .expect("回滚应正常返回"));
        assert_eq!(svc.load().last_session_id, "sess-a");

        // 匹配：写回 target。删除会话时 target 为空串，即清除恢复点。
        assert!(svc
            .restore_last_session_if("sess-a", "")
            .expect("回滚应成功"));
        assert_eq!(svc.load().last_session_id, "");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn skipped_version_persists_and_can_be_cleared() {
        let dir = std::env::temp_dir().join(format!("qq-config-skip-{}", std::process::id()));
        let svc = ConfigService {
            path: dir.join("settings.json"),
            write_lock: Arc::new(Mutex::new(())),
        };
        svc.save(&Settings::default()).expect("保存应成功");

        svc.set_skipped_version("v0.1.4").expect("写入应成功");
        assert_eq!(svc.load().skipped_version, "v0.1.4");

        // 同一把写锁下不能把其他字段写丢。
        svc.set_skipped_version("").expect("清除应成功");
        assert_eq!(svc.load().skipped_version, "");
        assert_eq!(svc.load().hotkey, "Alt+Q");

        std::fs::remove_dir_all(&dir).ok();
    }
}
