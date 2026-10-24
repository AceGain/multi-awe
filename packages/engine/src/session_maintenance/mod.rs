mod activity;
mod antigravity;
pub(crate) mod chatgpt;
#[cfg(test)]
mod tests;

use crate::{
    Engine, Storage,
    error::{Error, Result, require},
    models::{
        ANTIGRAVITY, CHATGPT, Config, MaintenanceStatus, Profile, SessionMaintenance,
        SessionMaintenanceProfile,
    },
    platform::windows::{installation, paths},
    profiles, proxy, storage,
};
use chrono::{DateTime, TimeDelta, Utc};
use std::{
    collections::{HashMap, HashSet},
    fs::{File, OpenOptions, TryLockError},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};

const STATE_FILE: &str = "session-maintenance.json";

fn supports(profile: &Profile) -> bool {
    matches!(profile.app.as_str(), CHATGPT | ANTIGRAVITY)
}

fn lease_path(storage: &Storage, id: &str) -> PathBuf {
    storage
        .data
        .join("runtime")
        .join(format!("{id}.maintenance.lock"))
}

fn try_lease(file: &File) -> Result<bool> {
    match file.try_lock() {
        Ok(()) => Ok(true),
        Err(TryLockError::WouldBlock) => Ok(false),
        Err(TryLockError::Error(error)) => Err(error.into()),
    }
}

// Callers hold the storage lock when checking or acquiring a lease. The OS releases a
// worker's lease if the manager exits, including while an official client is offline.
fn busy(storage: &Storage, id: &str) -> Result<bool> {
    match File::open(lease_path(storage, id)) {
        Ok(file) => Ok(!try_lease(&file)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn require_available(storage: &Storage, id: &str) -> Result<()> {
    require(!busy(storage, id)?, "此实例正在进行登录维护，请稍后重试。")
}

fn save(storage: &Storage, state: &SessionMaintenance) -> Result<()> {
    storage::write_json(&storage.data.join(STATE_FILE), state, None)
}

pub(super) fn load(storage: &Storage, config: &Config) -> Result<SessionMaintenance> {
    let file = storage.data.join(STATE_FILE);
    let mut state: SessionMaintenance = match std::fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| Error::new("登录维护配置无法读取，请检查管理器资料目录。"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => SessionMaintenance {
            interval_days: 3,
            enabled_ids: Vec::new(),
            profiles: Vec::new(),
        },
        Err(e) => return Err(e.into()),
    };
    require(
        (1..=30).contains(&state.interval_days),
        "登录维护间隔须为 1 至 30 天。",
    )?;
    let mut previous: HashMap<_, _> = state
        .profiles
        .drain(..)
        .map(|entry| (entry.id.clone(), entry))
        .collect();
    for profile in config.profiles.iter().filter(|p| supports(p)) {
        let entry = previous
            .remove(&profile.id)
            .unwrap_or_else(|| SessionMaintenanceProfile {
                id: profile.id.clone(),
                ..Default::default()
            });
        state.profiles.push(entry);
    }
    let mut changed = !previous.is_empty();
    state
        .enabled_ids
        .retain(|id| state.profiles.iter().any(|p| p.id == *id));
    for entry in &mut state.profiles {
        if entry.status == MaintenanceStatus::Running && !busy(storage, &entry.id)? {
            entry.status = MaintenanceStatus::Error;
            entry.message = "上次维护被中断。".into();
            entry.next_due_at = state
                .enabled_ids
                .contains(&entry.id)
                .then(|| (Utc::now() + TimeDelta::hours(1)).to_rfc3339());
            changed = true;
        }
    }
    if changed {
        save(storage, &state)?;
    }
    Ok(state)
}

pub(super) fn configure(
    storage: &Storage,
    config: &Config,
    days: u8,
    ids: &[String],
) -> Result<SessionMaintenance> {
    require((1..=30).contains(&days), "登录维护间隔须为 1 至 30 天。")?;
    let mut state = load(storage, config)?;
    let selected: HashSet<_> = ids.iter().collect();
    require(
        selected.len() == ids.len()
            && selected
                .iter()
                .all(|id| state.profiles.iter().any(|p| &p.id == *id)),
        "请选择已登记的 ChatGPT 或 Antigravity 实例。",
    )?;
    let now = Utc::now();
    for entry in &mut state.profiles {
        if !selected.contains(&entry.id) {
            entry.next_due_at = None;
        } else if !state.enabled_ids.contains(&entry.id) {
            entry.next_due_at = Some((now + TimeDelta::days(days.into())).to_rfc3339());
        } else if days != state.interval_days
            && entry.status != MaintenanceStatus::Error
            && entry.next_due_at.is_some()
        {
            let base = entry
                .last_attempt_at
                .as_deref()
                .and_then(|s| s.parse::<DateTime<Utc>>().ok())
                .unwrap_or(now);
            entry.next_due_at = Some((base + TimeDelta::days(days.into())).to_rfc3339());
        }
    }
    state.interval_days = days;
    state.enabled_ids = ids.to_vec();
    save(storage, &state)?;
    Ok(state)
}

fn due(entry: &SessionMaintenanceProfile, now: DateTime<Utc>) -> bool {
    entry.status != MaintenanceStatus::Running
        && entry
            .next_due_at
            .as_deref()
            .and_then(|s| s.parse::<DateTime<Utc>>().ok())
            .is_some_and(|at| at <= now)
}

fn next_attempt(status: MaintenanceStatus, days: u8, now: DateTime<Utc>) -> Option<String> {
    let delay = match status {
        MaintenanceStatus::NeedsLogin | MaintenanceStatus::Unsupported => return None,
        MaintenanceStatus::Error => TimeDelta::hours(1),
        _ => TimeDelta::days(days.into()),
    };
    Some((now + delay).to_rfc3339())
}

pub(super) fn run(engine: &Engine, id: &str, automatic: bool) -> Result<SessionMaintenance> {
    let (_lease, app) = {
        let _lock = engine.storage.lock()?;
        let config = engine.storage.read()?;
        let profile = profiles::get(&config, id)?;
        require(supports(profile), "登录维护仅支持 ChatGPT 和 Antigravity。")?;
        let mut state = load(&engine.storage, &config)?;
        let enabled = state.enabled_ids.iter().any(|selected| selected == id);
        let entry = state.profiles.iter_mut().find(|p| p.id == id).unwrap();
        if automatic && !(enabled && due(entry, Utc::now())) {
            return Ok(state);
        }
        let path = lease_path(&engine.storage, id);
        std::fs::create_dir_all(path.parent().unwrap())?;
        let lease = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)?;
        require(try_lease(&lease)?, "此实例的登录维护已在进行。")?;
        entry.status = MaintenanceStatus::Running;
        entry.message = "正在检查实例并联系官方客户端。".into();
        entry.last_attempt_at = Some(Utc::now().to_rfc3339());
        entry.next_due_at = None;
        save(&engine.storage, &state)?;
        (lease, profile.app.clone())
    };
    // Neither network I/O nor a desktop startup wait holds the engine or storage lock.
    let outcome = if app == CHATGPT {
        maintain_chatgpt(engine, id)
    } else {
        antigravity::maintain(engine, id)
    };
    let (status, message) = outcome.unwrap_or_else(|e| (MaintenanceStatus::Error, e.message));
    let _lock = engine.storage.lock()?;
    let config = engine.storage.read()?;
    let mut state = load(&engine.storage, &config)?;
    if let Some(entry) = state.profiles.iter_mut().find(|p| p.id == id) {
        entry.status = status;
        entry.message = message;
        entry.next_due_at = if state.enabled_ids.iter().any(|selected| selected == id) {
            next_attempt(status, state.interval_days, Utc::now())
        } else {
            None
        };
        save(&engine.storage, &state)?;
    }
    Ok(state)
}

fn maintain_chatgpt(engine: &Engine, id: &str) -> Result<(MaintenanceStatus, String)> {
    let (installed, home, proxy) = {
        let _gate = engine
            .gate
            .lock()
            .map_err(|_| Error::new("引擎状态不可用。"))?;
        let _lock = engine.storage.lock()?;
        let config = engine.storage.read()?;
        let profile = profiles::get(&config, id)?;
        let installed = installation::for_app(CHATGPT)
            .ok_or_else(|| Error::new("未检测到 ChatGPT 桌面应用。"))?;
        if activity::is_running(&engine.sample(&config)?, profile, &installed)? {
            return Ok((
                MaintenanceStatus::Active,
                "实例已在运行，由客户端自行维护登录。".into(),
            ));
        }
        let home = if profile.source == "default" {
            let home = paths::source_codex_home()?;
            require(
                home.is_dir(),
                "源实例的 Codex 资料目录不可用，请检查原资料位置。",
            )?;
            home
        } else {
            let root = storage::validate_root(profile, &config, &engine.storage.data, false)?;
            storage::check_app_root(&root, CHATGPT, false)?;
            root.join("codex-home")
        };
        (
            installed,
            home,
            proxy::resolve_for_app(&profile.proxy, CHATGPT)?,
        )
    };
    chatgpt::request_refresh(&installed, &home, proxy.as_deref())
}

fn due_id(engine: &Engine) -> Result<Option<String>> {
    if !engine.storage.data.join(STATE_FILE).try_exists()? {
        return Ok(None);
    }
    let _lock = engine.storage.lock()?;
    let state = load(&engine.storage, &engine.storage.read()?)?;
    let now = Utc::now();
    Ok(state
        .profiles
        .into_iter()
        .filter(|p| state.enabled_ids.contains(&p.id) && due(p, now))
        .min_by(|a, b| a.next_due_at.cmp(&b.next_due_at))
        .map(|p| p.id))
}

impl Engine {
    pub fn start_session_maintenance(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || {
            loop {
                let Some(engine) = weak.upgrade() else { break };
                let worked = due_id(&engine)
                    .ok()
                    .flatten()
                    .is_some_and(|id| run(&engine, &id, true).is_ok());
                drop(engine);
                std::thread::sleep(Duration::from_secs(if worked { 5 } else { 60 }));
            }
        });
    }
}
