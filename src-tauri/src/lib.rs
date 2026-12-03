pub mod browser;
pub mod cdp;
pub mod card_presets;
mod commands;
mod config;
mod error;
pub mod model;
mod store;
mod tray;
pub mod update;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{Emitter, Manager};
use tokio::sync::Mutex;

use browser::BrowserManager;
use card_presets::CardPresets;
use cdp::CdpClient;
use config::ConfigService;
use error::AppError;
use store::SqliteStore;

/// 应用共享状态：浏览器进程管理、复用的 CDP 连接、问答仓储、配置。
pub struct AppState {
    pub browser: BrowserManager,
    pub cdp: Mutex<Option<Arc<CdpClient>>>,
    pub store: SqliteStore,
    pub config: ConfigService,
    pub card_presets: CardPresets,
    /// 全局发送互斥：一个问答周期（发送到 done/error）内拒绝第二次提交。
    pub sending: AtomicBool,
}

impl AppState {
    /// 抢到发送权返回 true；已被占用返回 false。
    pub fn try_begin_send(&self) -> bool {
        self.sending
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    pub fn end_send(&self) {
        self.sending.store(false, Ordering::SeqCst);
    }
}

/// 发送权守卫：持有即代表发送中，Drop 时自动释放。
/// 成功路径把它 move 进事件消费任务，失败路径随函数返回自然 drop，
/// 任何提前 return / panic 都不会让应用永久锁死在"正在回复中"。
pub struct SendGuard {
    state: Arc<AppState>,
    active: bool,
}

impl SendGuard {
    pub fn new(state: Arc<AppState>) -> Self {
        Self {
            state,
            active: true,
        }
    }

    /// 显式释放（幂等）；通常在事件任务的终态调用，之后 guard 随任务结束 drop。
    pub fn release(&mut self) {
        if self.active {
            self.state.end_send();
            self.active = false;
        }
    }
}

impl Drop for SendGuard {
    fn drop(&mut self) {
        self.release();
    }
}

impl AppState {
    pub fn new() -> Result<Self, AppError> {
        let config = ConfigService::new();
        // 端口在启动时读取；运行中修改需重启应用生效。
        let port = config.load().browser_port;
        Ok(Self {
            browser: BrowserManager::new(port),
            cdp: Mutex::new(None),
            store: SqliteStore::init()?,
            config,
            card_presets: CardPresets::new(),
            sending: AtomicBool::new(false),
        })
    }

    /// 确保浏览器与 CDP 连接就绪，返回可复用的客户端引用。
    pub async fn ensure_cdp(&self) -> Result<Arc<CdpClient>, AppError> {
        let mut guard = self.cdp.lock().await;
        let dead = guard.as_ref().is_some_and(|c| !c.is_alive());
        if guard.is_none() || dead {
            self.browser.ensure_ready().await?;
            *guard = Some(Arc::new(CdpClient::connect(self.browser.port()).await?));
        }
        Ok(guard.as_ref().unwrap().clone())
    }

    /// 登录/状态检查专用：不等待输入框，也不把轻量连接写回缓存，
    /// 避免未就绪的连接被发送路径复用。浏览器启动串行化由 BrowserManager 自己负责，
    /// 这里不持有 cdp 锁，防止状态检测阻塞正在发送的路径。
    pub async fn ensure_cdp_for_login(&self) -> Result<Arc<CdpClient>, AppError> {
        if let Some(client) = self.cdp.lock().await.as_ref() {
            if client.is_alive() {
                return Ok(client.clone());
            }
        }
        self.browser.ensure_ready().await?;
        Ok(Arc::new(
            CdpClient::connect_light(self.browser.port()).await?,
        ))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
    let mut builder = tauri::Builder::default()
        // 单实例必须最先注册：插件在 `Builder::build()` 里初始化，早于下面应用自己的 setup。
        // 后启动的进程在这里被拦下并 `process::exit`，连窗口、数据库都不会碰。
        // 两个实例会抢同一个 CDP 端口、同一个 SQLite 文件、同一个全局快捷键，所以这不是可选项。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // 已运行的实例收到唤起：把悬浮球拉到前台（隐藏或最小化都能还原）。
            tray::set_panel_visible(app, true);
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(target_os = "linux")]
    {
        builder = builder
            .manage(commands::ResizeWaiters::default())
            .on_window_event(|window, event| {
                if let tauri::WindowEvent::Resized(size) = event {
                    if let Some(waiters) = window.try_state::<commands::ResizeWaiters>() {
                        waiters.notify(window.label(), *size);
                    }
                }
            });
    }

    builder
        .setup(|app| {
            // 状态必须在这里建，不能提前到 run() 开头：单实例检查发生在插件初始化时，
            // 而插件初始化早于本回调。提前建状态会让第二个进程在退出前白白打开一次
            // SQLite 并读一遍配置，并发建表还可能撞上 SQLITE_BUSY。
            app.manage(Arc::new(AppState::new().expect("初始化数据库失败")));

            // create=false 的固定小窗（panel / composer）延后到这里创建：
            // 在 Linux GTK3 下，resizable=false 且未设约束的窗口会被强制撑到最小 200×200，
            // 且 tao 会在首次 configure-event 把 resizable 覆写回 false；
            // 改以 resizable=true + min=max 锁定目标尺寸即可避开该下限，同时不影响 Windows/macOS。
            let deferred: Vec<_> = app
                .config()
                .app
                .windows
                .iter()
                .filter(|w| !w.create)
                .cloned()
                .collect();
            for conf in deferred {
                #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
                let mut conf = conf;
                #[cfg(target_os = "linux")]
                if !conf.resizable {
                    conf.resizable = true;
                    conf.min_width = Some(conf.width);
                    conf.min_height = Some(conf.height);
                    conf.max_width = Some(conf.width);
                    conf.max_height = Some(conf.height);
                }
                tauri::WebviewWindowBuilder::from_config(app.handle(), &conf)?.build()?;
            }
            tray::setup(app)?;
            // 全局唤起输入条：快捷键来自设置（默认 Alt+Q）。
            // 注册失败（被别的软件占用）不能让应用起不来，只记日志。
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::ShortcutState;

                let hotkey = app
                    .try_state::<Arc<AppState>>()
                    .map(|s| s.config.load().hotkey)
                    .unwrap_or_else(|| "Alt+Q".to_string());
                let normalized = hotkey.to_lowercase().replace(' ', "");
                if !normalized.is_empty() {
                    let builder = tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(|app, _shortcut, event| {
                            if event.state == ShortcutState::Pressed {
                                let _ = app.emit("qq://hotkey-input", ());
                            }
                        })
                        .with_shortcuts([normalized.as_str()]);
                    match builder {
                        Ok(b) => {
                            if let Err(e) = app.handle().plugin(b.build()) {
                                eprintln!("注册全局快捷键失败：{e}");
                            }
                        }
                        Err(e) => eprintln!("全局快捷键格式无效（{hotkey}）：{e}"),
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::set_panel_visible,
            commands::sync_theme,
            commands::set_window_bounds,
            commands::browser_status,
            commands::send_message,
            commands::cancel_message,
            commands::list_exchanges,
            commands::list_sessions,
            commands::active_session,
            commands::is_sending,
            commands::remember_session,
            commands::switch_session,
            commands::delete_session,
            commands::delete_exchange,
            commands::get_exchange,
            commands::copy_markdown,
            commands::save_temp_image,
            commands::open_login_window,
            commands::park_browser_window,
            commands::get_settings,
            commands::update_settings,
            commands::check_update,
            commands::skip_update,
            commands::list_card_presets,
            commands::load_card_preset,
            commands::open_card_presets_dir,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // 任何退出路径（窗口关闭、系统关机、托盘之外的方式）都统一回收浏览器。
            // 托盘那条路径仍会显式 shutdown，这里重复调用是幂等的（take 后为 None）。
            if matches!(event, tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }) {
                if let Some(state) = app_handle.try_state::<Arc<AppState>>() {
                    state.browser.shutdown();
                }
            }
        });
}
