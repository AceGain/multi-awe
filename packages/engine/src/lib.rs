mod appearance;
pub mod error;
pub mod helpers;
pub mod identity;
pub mod logging;
pub mod migration;
pub mod models;
pub mod platform;
pub mod profiles;
pub mod proxy;
pub mod runtime;
mod session_maintenance;
mod sources;
pub mod storage;
mod upgrade;
use error::{Error, Result};
use models::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
pub use storage::Storage;
use ts_rs::TS;

fn notice(message_key: &str, message: &str) -> Value {
    json!({ "message": message, "messageKey": message_key })
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "action")]
pub enum Request {
    #[serde(rename = "bootstrap")]
    Bootstrap,
    #[serde(rename = "discoverSources")]
    DiscoverSources,
    #[serde(rename = "reviewSources")]
    ReviewSources { selected: Vec<String> },
    #[serde(rename = "setSourceVisible")]
    SetSourceVisible {
        #[ts(type = "ProfileInput['app']")]
        app: String,
        visible: bool,
    },
    #[serde(rename = "setInstallationRoot")]
    SetInstallationRoot {
        #[ts(type = "ProfileInput['app']")]
        app: String,
        root: Option<String>,
    },
    #[serde(rename = "snapshot")]
    Snapshot,
    #[serde(rename = "getSessionMaintenance")]
    GetSessionMaintenance,
    #[serde(rename = "setMaintenanceEnabled")]
    SetMaintenanceEnabled { enabled: bool },
    #[serde(rename = "setMaintenanceAutoBackup")]
    SetMaintenanceAutoBackup { enabled: bool },
    #[serde(rename = "setSessionMaintenance", rename_all = "camelCase")]
    SetSessionMaintenance {
        plan_revision: u32,
        interval_days: u8,
        enabled_ids: Vec<String>,
    },
    #[serde(rename = "disableSessionMaintenance")]
    DisableSessionMaintenance { id: String },
    #[serde(rename = "runSessionMaintenance")]
    RunSessionMaintenance { id: String },
    #[serde(rename = "takeOverSessionMaintenance", rename_all = "camelCase")]
    TakeOverSessionMaintenance { id: String, attempt: String },
    #[serde(rename = "restoreMaintenanceBackup")]
    RestoreMaintenanceBackup { id: String, time: String },
    #[serde(rename = "retryIoSampling")]
    RetryIoSampling,
    #[serde(rename = "enableIoSampling")]
    EnableIoSampling,
    #[serde(rename = "logs")]
    Logs,
    #[serde(rename = "saveProfile")]
    SaveProfile {
        profile: ProfileInput,
        id: Option<String>,
    },
    #[serde(rename = "removeProfile")]
    RemoveProfile { id: String },
    #[serde(rename = "reorderProfiles")]
    ReorderProfiles { ids: Vec<String> },
    #[serde(rename = "saveSettings")]
    SaveSettings { settings: Settings },
    #[serde(rename = "resetSettings")]
    ResetSettings,
    #[serde(rename = "start")]
    Start { id: String },
    #[serde(rename = "focus")]
    Focus { id: String },
    #[serde(rename = "stop")]
    Stop { id: String },
    #[serde(rename = "forceStop")]
    ForceStop { id: String },
    #[serde(rename = "restart")]
    Restart { id: String },
    #[serde(rename = "applyAppearance")]
    ApplyAppearance { id: String },
    #[serde(rename = "checkProxy")]
    CheckProxy {
        proxy: ProxyConfig,
        #[ts(optional, type = "ProfileInput['app']")]
        app: Option<String>,
    },
    #[serde(rename = "shortcut")]
    Shortcut {
        id: String,
        name: String,
        #[serde(default)]
        replace: bool,
    },
    #[serde(rename = "openFolder")]
    OpenFolder { target: String, id: Option<String> },
    #[serde(rename = "chooseDirectory")]
    ChooseDirectory,
    #[serde(rename = "defaultExportPath")]
    DefaultExportPath { id: String },
    #[serde(rename = "chooseMigrationFile")]
    ChooseMigrationFile {
        save: bool,
        #[ts(optional)]
        id: Option<String>,
    },
    #[serde(rename = "exportInstance")]
    ExportInstance {
        id: String,
        path: String,
        #[ts(type = "string")]
        password: migration::Password,
        #[ts(type = "'login' | 'instance'")]
        scope: migration::ExportScope,
    },
    #[serde(rename = "importInstance")]
    ImportInstance {
        path: String,
        #[serde(flatten)]
        #[ts(flatten)]
        destination: migration::ImportDestination,
        #[ts(type = "string")]
        password: migration::Password,
        #[serde(default)]
        #[ts(type = "'package' | 'login'")]
        scope: migration::ImportScope,
    },
    #[serde(rename = "updateInstanceLogin")]
    UpdateInstanceLogin {
        id: String,
        path: String,
        #[ts(type = "string")]
        password: migration::Password,
    },
    #[serde(rename = "restore")]
    Restore,
}
type Listener = Arc<dyn Fn(Snapshot) + Send + Sync>;
type ErrorListener = Arc<dyn Fn(Error) + Send + Sync>;
pub struct Engine {
    pub storage: Storage,
    pub executable: PathBuf,
    gate: Mutex<()>,
    maintenance: session_maintenance::Controls,
    snapshot: Mutex<Option<Snapshot>>,
    listener: Mutex<Option<Listener>>,
    errors: Mutex<Option<ErrorListener>>,
    interval: AtomicU64,
    io: platform::windows::io::IoSampler,
    appearance: appearance::Supervisor,
    monitor: Mutex<
        Option<(
            std::thread::ThreadId,
            platform::windows::window::WindowIcons,
        )>,
    >,
}
impl Engine {
    pub fn refresh_desktop_shortcut_icons(&self) -> Result<()> {
        let _lock = self.storage.lock()?;
        let config = self.storage.read()?;
        platform::windows::shortcut::refresh_icons(
            &self.storage.data,
            &self.executable,
            &config.profiles,
            config.sources.as_ref(),
        )
    }

    pub fn new(data: PathBuf, executable: PathBuf) -> Result<Arc<Self>> {
        Ok(Arc::new(Self {
            storage: Storage::new(data)?,
            executable,
            gate: Mutex::new(()),
            maintenance: Default::default(),
            snapshot: Mutex::new(None),
            listener: Mutex::new(None),
            errors: Mutex::new(None),
            interval: AtomicU64::new(2000),
            io: platform::windows::io::IoSampler::default(),
            appearance: appearance::Supervisor::default(),
            monitor: Mutex::new(None),
        }))
    }
    pub fn listen(&self, listener: Listener) {
        *self.listener.lock().unwrap_or_else(|e| e.into_inner()) = Some(listener);
    }
    pub fn listen_errors(&self, listener: ErrorListener) {
        *self.errors.lock().unwrap_or_else(|e| e.into_inner()) = Some(listener);
    }
    pub fn set_visible(&self, visible: bool) {
        self.interval
            .store(if visible { 2000 } else { 10000 }, Ordering::Relaxed);
    }
    pub fn start_monitor(self: &Arc<Self>) {
        let mut monitor = self.monitor.lock().unwrap_or_else(|e| e.into_inner());
        if monitor.is_some() {
            return;
        }
        let weak = Arc::downgrade(self);
        let worker = std::thread::spawn(move || {
            let worker_id = std::thread::current().id();
            loop {
                let Some(engine) = weak.upgrade() else { break };
                let mut monitor = engine.monitor.lock().unwrap_or_else(|e| e.into_inner());
                let Some((owner, icons)) = monitor.as_mut() else {
                    break;
                };
                if *owner != worker_id {
                    break;
                }
                let delay = engine.interval.load(Ordering::Relaxed);
                let result = engine.refresh_monitor(icons);
                drop(monitor);
                if let Err(error) = result
                    && let Some(listener) = engine
                        .errors
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone()
                {
                    listener(error);
                }
                drop(engine);
                std::thread::sleep(Duration::from_millis(delay));
            }
        });
        *monitor = Some((worker.thread().id(), Default::default()));
    }

    fn refresh_monitor(&self, icons: &mut platform::windows::window::WindowIcons) -> Result<()> {
        let mut windows = Vec::new();
        self.refresh_with_window_icons(Some(&mut windows))?;
        // Window messages and potential timeouts must not hold the engine or
        // storage lock. Only the long-lived manager monitor owns these icons.
        let mut targets = Vec::new();
        let mut first_error = None;
        for window in windows {
            if !platform::windows::process::same_user(window.pid).unwrap_or(false) {
                continue;
            }
            match platform::windows::icon::ensure(&self.storage.data, &window.profile) {
                Ok(path) => {
                    icons.use_profile_group(
                        window.pid,
                        window.creation_ticks,
                        &window.profile,
                        &self.executable,
                    );
                    targets.push((window.pid, window.creation_ticks, path));
                }
                Err(error) => {
                    first_error.get_or_insert(error);
                }
            }
        }
        icons.reconcile(&targets)?;
        first_error.map_or(Ok(()), Err)
    }

    pub fn stop_monitor(&self) {
        // Wait for the current scan, restore the windows and stop I/O before
        // releasing ownership. A retired worker also checks its ID on waking.
        let mut monitor = self.monitor.lock().unwrap_or_else(|e| e.into_inner());
        monitor.take();
        self.stop_sampling();
    }

    pub fn refresh(&self) -> Result<Snapshot> {
        self.refresh_with_window_icons(None)
    }

    fn refresh_with_window_icons(
        &self,
        windows: Option<&mut Vec<runtime::ObservedMain>>,
    ) -> Result<Snapshot> {
        let _gate = self
            .gate
            .lock()
            .map_err(|_| Error::new("引擎状态不可用。"))?;
        let _lock = self.storage.lock()?;
        let config = self.storage.read()?;
        self.sample_with_window_icons(&config, windows)
    }
    fn sample(&self, config: &Config) -> Result<Snapshot> {
        self.sample_with_window_icons(config, None)
    }
    fn sample_with_window_icons(
        &self,
        config: &Config,
        windows: Option<&mut Vec<runtime::ObservedMain>>,
    ) -> Result<Snapshot> {
        let previous = self
            .snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let snapshot = runtime::sample(
            &self.storage,
            config,
            &self.executable,
            previous.as_ref(),
            &self.io,
            &self.appearance,
            windows,
        )?;
        *self.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = Some(snapshot.clone());
        if let Some(listener) = self
            .listener
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            listener(snapshot.clone());
        }
        Ok(snapshot)
    }
    pub fn cached(&self) -> Option<Snapshot> {
        self.snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    pub fn stop_sampling(&self) {
        self.io.stop();
    }
    pub fn execute(self: &Arc<Self>, request: Request) -> Result<Value> {
        self.execute_checked(request, None)
    }
    pub fn execute_checked(
        self: &Arc<Self>,
        request: Request,
        expected_revision: Option<u32>,
    ) -> Result<Value> {
        let result = self.execute_inner(&request, expected_revision);
        if !matches!(
            request,
            Request::Bootstrap
                | Request::DiscoverSources
                | Request::Logs
                | Request::Snapshot
                | Request::GetSessionMaintenance
                | Request::RunSessionMaintenance { .. }
                | Request::ChooseDirectory
                | Request::DefaultExportPath { .. }
                | Request::ChooseMigrationFile { .. }
                | Request::ReorderProfiles { .. }
                | Request::CheckProxy { .. }
        ) {
            let action = serde_json::to_value(&request).unwrap_or_default();
            let message = match &result {
                Ok(value)
                    if matches!(
                        request,
                        Request::EnableIoSampling | Request::RetryIoSampling
                    ) =>
                {
                    value["ioSampling"]["message"].as_str().unwrap_or_else(|| {
                        match value["ioSampling"]["state"].as_str() {
                            Some("ready") => "磁盘和网络采样已就绪。",
                            Some("starting") => "磁盘和网络采样正在建立基线。",
                            _ => "磁盘和网络采样未就绪。",
                        }
                    })
                }
                Ok(value) => value["message"].as_str().unwrap_or("操作已完成。"),
                Err(error) => &error.message,
            };
            let _ = logging::write(
                &self.storage.data,
                action["id"].as_str(),
                action["action"].as_str().unwrap_or("operation"),
                message,
            );
        }
        result
    }
    fn execute_inner(
        self: &Arc<Self>,
        request: &Request,
        expected_revision: Option<u32>,
    ) -> Result<Value> {
        if matches!(request, Request::ChooseDirectory) {
            return Ok(json!(platform::windows::shortcut::choose_directory()?));
        }
        if let Request::DefaultExportPath { id } = request {
            let config = self.storage.read()?;
            let profile = profiles::get(&config, id)?;
            return Ok(json!(platform::windows::shortcut::default_export_path(
                &profile.name
            )));
        }
        if let Request::ChooseMigrationFile { save, id } = request {
            let config = self.storage.read().ok();
            let locale = config
                .as_ref()
                .map(|c| c.settings.locale)
                .unwrap_or_default();
            let name = id.as_deref().and_then(|id| {
                profiles::get(config.as_ref()?, id)
                    .ok()
                    .map(|profile| profile.name.as_str())
            });
            return Ok(json!(platform::windows::shortcut::choose_migration_file(
                *save, locale, name
            )?));
        }
        if let Request::CheckProxy { proxy, app } = request {
            return proxy::check_for_app(proxy, app.as_deref().unwrap_or(CHATGPT));
        }
        if matches!(request, Request::Snapshot) {
            return Ok(json!(self.refresh()?));
        }
        if let Request::TakeOverSessionMaintenance { id, attempt } = request {
            self.maintenance.claim(id, Some(attempt))?;
            return Ok(json!({"accepted":true}));
        }
        if let Request::RunSessionMaintenance { id } = request {
            return Ok(json!(session_maintenance::run(
                self,
                id,
                MaintenanceTrigger::Manual
            )?));
        }
        if let Request::RestoreMaintenanceBackup { id, time } = request {
            migration::maintenance_backup::restore(self, id, time)?;
            return Ok(notice("migration.loginUpdated", "实例的登录状态已更新。"));
        }
        if let Request::UpdateInstanceLogin { id, path, password } = request {
            migration::update_login(self, id, Path::new(path), password)?;
            return Ok(notice("migration.loginUpdated", "实例的登录状态已更新。"));
        }
        // Schedule switches must remain responsive during backup and while
        // waiting for the desktop gate. Launch checks use the same storage lock.
        let _gate = if matches!(
            request,
            Request::GetSessionMaintenance
                | Request::SetSessionMaintenance { .. }
                | Request::DisableSessionMaintenance { .. }
                | Request::SetMaintenanceEnabled { .. }
                | Request::SetMaintenanceAutoBackup { .. }
        ) {
            None
        } else {
            Some(
                self.gate
                    .lock()
                    .map_err(|_| Error::new("引擎状态不可用。"))?,
            )
        };
        let _lock = self.storage.lock()?;
        if let Some(revision) = expected_revision
            && self.storage.read()?.revision != revision
        {
            let mut error = Error::new("配置已更改，请重新载入后再操作。");
            error.code = "CONFLICT".into();
            return Err(error);
        }
        let mut config = if matches!(request, Request::Restore) {
            let restored = self.storage.restore()?;
            if let Err(error) = platform::windows::shortcut::refresh_icons(
                &self.storage.data,
                &self.executable,
                &restored.profiles,
                restored.sources.as_ref(),
            ) {
                let _ = logging::write(&self.storage.data, None, "shortcutIcon", &error.message);
            }
            restored
        } else {
            self.storage.read()?
        };
        // A maintenance launch owns this instance until cleanup. Manual stop
        // remains available, and must never cause us to close a replacement.
        match request {
            Request::Restart { id }
            | Request::RemoveProfile { id }
            | Request::ExportInstance { id, .. } => {
                profiles::get(&config, id)?;
                session_maintenance::require_available(&self.storage, id)?;
            }
            _ => {}
        }
        let result = match request {
            Request::GetSessionMaintenance => {
                return Ok(json!(session_maintenance::load(&self.storage, &config)?));
            }
            Request::SetMaintenanceEnabled { enabled } => {
                return Ok(json!(session_maintenance::set_enabled(
                    &self.storage,
                    &config,
                    *enabled
                )?));
            }
            Request::SetMaintenanceAutoBackup { enabled } => {
                return Ok(json!(session_maintenance::set_auto_backup(
                    &self.storage,
                    &config,
                    *enabled
                )?));
            }
            Request::DisableSessionMaintenance { id } => {
                return Ok(json!(session_maintenance::disable(
                    &self.storage,
                    &config,
                    id
                )?));
            }
            Request::SetSessionMaintenance {
                plan_revision,
                interval_days,
                enabled_ids,
            } => {
                return Ok(json!(session_maintenance::configure(
                    &self.storage,
                    &config,
                    *interval_days,
                    enabled_ids,
                    *plan_revision
                )?));
            }
            Request::EnableIoSampling => {
                self.io.enable(&self.executable)?;
                Ok(json!(self.sample(&config)?))
            }
            Request::RetryIoSampling => {
                self.io.retry(&self.executable)?;
                Ok(json!(self.sample(&config)?))
            }
            Request::Bootstrap | Request::Restore => {
                let scan = sources::Scan::new(&config);
                return Ok(json!(self.bootstrap(config, scan)));
            }
            Request::DiscoverSources
            | Request::ReviewSources { .. }
            | Request::SetSourceVisible { .. }
            | Request::SetInstallationRoot { .. } => {
                let scan = self.update_sources(&mut config, request)?;
                return Ok(json!(self.bootstrap(config, scan)));
            }
            Request::Logs => Ok(json!(logging::read(&self.storage.data))),
            Request::SaveProfile { profile, id } => {
                profiles::save(self, &mut config, profile.clone(), id.as_deref())
            }
            Request::ExportInstance {
                id,
                path,
                password,
                scope,
            } => {
                let profile = profiles::get(&config, id)?;
                profiles::require_stopped_for_migration(
                    self,
                    &config,
                    id,
                    Error::new("请先停止实例，再导出迁移包。")
                        .with_message_key("migration.stopToExport"),
                )?;
                migration::export(
                    profile,
                    Path::new(path),
                    password,
                    *scope,
                    &config,
                    &self.storage.data,
                )
            }
            Request::ImportInstance {
                path,
                destination,
                password,
                scope,
            } => migration::import(
                self,
                &mut config,
                Path::new(path),
                destination,
                password,
                *scope,
            ),
            Request::SaveSettings { settings } => {
                storage::validate_settings(settings)?;
                config.settings = settings.clone();
                self.storage.save(&mut config)?;
                Ok(json!(config))
            }
            Request::ResetSettings => {
                config.settings = self.storage.default_settings();
                self.storage.save(&mut config)?;
                Ok(json!(config))
            }
            Request::RemoveProfile { id } => {
                let target = profiles::get(&config, id)?;
                if target.source == "default" {
                    let app = target.app.clone();
                    self.update_sources(
                        &mut config,
                        &Request::SetSourceVisible {
                            app,
                            visible: false,
                        },
                    )?;
                    return Ok(json!(config));
                }
                let snapshot = self.sample(&config)?;
                error::require(
                    snapshot
                        .profiles
                        .iter()
                        .find(|p| p.id == *id)
                        .is_some_and(|p| ["stopped", "error"].contains(&p.state.as_str())),
                    "请先停止实例，再移除管理记录。",
                )?;
                config.profiles.retain(|p| p.id != *id);
                self.storage.save(&mut config)?;
                Ok(json!(config))
            }
            Request::ReorderProfiles { ids } => {
                if !profiles::reorder(&mut config, ids)? {
                    return Ok(json!(config));
                }
                self.storage.save(&mut config)?;
                Ok(json!(config))
            }
            Request::Start { id } => profiles::start(self, &config, id),
            Request::Focus { id } => profiles::focus(self, &config, id),
            Request::Stop { id } => profiles::stop(self, &config, id, false),
            Request::ForceStop { id } => profiles::stop(self, &config, id, true),
            Request::Restart { id } => profiles::restart(self, &config, id),
            Request::ApplyAppearance { id } => profiles::appearance(self, &config, id),
            Request::Shortcut { id, name, replace } => {
                let profile = profiles::get(&config, id)?;
                let icon = platform::windows::shortcut::profile_icon(
                    &self.storage.data,
                    profile,
                    config.sources.as_ref(),
                )?;
                let target = platform::windows::shortcut::desktop()?.join(format!("{name}.lnk"));
                platform::windows::shortcut::create_for_profile(
                    &target,
                    &self.executable,
                    profile,
                    name,
                    &icon,
                    *replace,
                )?;
                Ok(json!({"message":"桌面快捷方式已创建。","path":target}))
            }
            Request::OpenFolder { target, id } => {
                let path = match target.as_str() {
                    "data" => self.storage.data.clone(),
                    "logs" => self.storage.data.join("logs"),
                    "profile" => {
                        let profile = profiles::get(&config, id.as_deref().unwrap_or_default())?;
                        if profile.source == "default" {
                            platform::windows::paths::source_profile_directory(
                                &profile.app,
                                config.sources.as_ref(),
                            )?
                        } else {
                            let root = PathBuf::from(&profile.root);
                            storage::check_app_root(&root, &profile.app, false)?;
                            root
                        }
                    }
                    _ => return Err(Error::new("目录类型无效。")),
                };
                if target != "profile" {
                    std::fs::create_dir_all(&path)?;
                }
                platform::windows::shortcut::open(&path)?;
                Ok(json!({"message":"已打开目录。"}))
            }
            _ => unreachable!(),
        };
        // A successful user action under the gate wins over a pending close.
        // Explicit takeover remains independent of this gate.
        if result.is_ok()
            && let Request::Focus { id } | Request::Start { id } = request
        {
            self.maintenance.claim(id, None)?;
        }
        if result.is_ok()
            && !matches!(
                request,
                Request::Bootstrap | Request::Logs | Request::OpenFolder { .. }
            )
            && let Err(error) = self.sample(&config)
            && let Some(listener) = self
                .errors
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        {
            listener(error);
        }
        result
    }
    fn bootstrap(&self, config: Config, mut scan: sources::Scan) -> Bootstrap {
        use platform::windows::paths::path_string;

        let mut candidates = Vec::new();
        if let Some(local) = std::env::var_os("LOCALAPPDATA")
            && let Ok(dir) = std::fs::read_dir(PathBuf::from(local).join("ChatGPT-Profiles"))
        {
            for item in dir.flatten() {
                let root = item.path();
                if root.join("codex-home").is_dir() && root.join("desktop-data").is_dir() {
                    candidates.push(Candidate {
                        app: CHATGPT.into(),
                        name: format!(
                            "ChatGPT {}",
                            item.file_name().to_string_lossy().replace("Account-", "")
                        ),
                        root: path_string(&root),
                    });
                }
            }
        }
        if let Ok(dir) = std::fs::read_dir(&config.settings.default_root) {
            for item in dir.flatten() {
                let root = item.path();
                if root.join("desktop-data").is_dir() && !root.join("codex-home").exists() {
                    let (app, title) = match (
                        root.join("home/.gemini/antigravity").is_dir(),
                        root.join("claude-config").is_dir(),
                    ) {
                        (true, false) => (ANTIGRAVITY, "Antigravity"),
                        (false, true) => (CLAUDE, "Claude"),
                        _ => continue,
                    };
                    let directory = item.file_name();
                    let directory = directory.to_string_lossy();
                    let label: String = if uuid::Uuid::parse_str(&directory).is_ok() {
                        directory.chars().take(8).collect()
                    } else {
                        directory.chars().take(27).collect()
                    };
                    candidates.push(Candidate {
                        app: app.into(),
                        name: format!("{title} {label}"),
                        root: path_string(&root),
                    });
                }
            }
        }
        Bootstrap {
            sources: scan.reports,
            config,
            data_dir: path_string(&self.storage.data),
            installation: scan.installed.remove(CHATGPT),
            antigravity_installation: scan.installed.remove(ANTIGRAVITY),
            claude_installation: scan.installed.remove(CLAUDE),
            candidates,
            logs: logging::read(&self.storage.data),
        }
    }
}
pub fn parse_windows_args(command: &str) -> Vec<String> {
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn CommandLineToArgvW(command: *const u16, count: *mut i32) -> *mut *mut u16;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LocalFree(memory: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    }
    unsafe {
        let mut count = 0;
        let args = CommandLineToArgvW(platform::windows::ffi::wide(command).as_ptr(), &mut count);
        if args.is_null() {
            return Vec::new();
        }
        let result = (0..count as usize)
            .map(|i| platform::windows::ffi::string(*args.add(i)))
            .collect();
        LocalFree(args as _);
        result
    }
}
pub fn export_requests(path: &Path) -> Result<()> {
    std::fs::write(
        path,
        format!(
            "// Generated from Rust. Do not edit.\nimport type {{ ProfileInput, Settings, ProxyConfig }} from './native'\nexport {}\n",
            Request::decl()
        ),
    )?;
    Ok(())
}
