mod activity;
mod desktop;
mod interaction;
mod outcome;
pub(super) use interaction::Controls;
use outcome::Outcome;
#[cfg(test)]
mod tests;

use crate::{
    Engine, Storage,
    error::{Error, Result, require},
    models::{
        ANTIGRAVITY, CHATGPT, CLAUDE, Config, DeadlineKind, MaintenanceStatus, MaintenanceTrigger,
        Profile, SessionMaintenance, SessionMaintenanceProfile,
    },
    profiles, storage,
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
    matches!(profile.app.as_str(), CHATGPT | ANTIGRAVITY | CLAUDE)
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
pub(crate) fn busy(storage: &Storage, id: &str) -> Result<bool> {
    match File::open(lease_path(storage, id)) {
        Ok(file) => Ok(!try_lease(&file)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn require_available(storage: &Storage, id: &str) -> Result<()> {
    require(!busy(storage, id)?, "此实例正在进行登录维护，请稍后重试。")
}

fn save_plan(storage: &Storage, state: &mut SessionMaintenance) -> Result<()> {
    state.plan_revision = state
        .plan_revision
        .checked_add(1)
        .ok_or_else(|| Error::new("维护计划版本已达上限。"))?;
    save(storage, state)
}

fn save(storage: &Storage, state: &SessionMaintenance) -> Result<()> {
    storage::write_json(&storage.data.join(STATE_FILE), state, None)
}

pub(super) fn set_enabled(
    storage: &Storage,
    config: &Config,
    enabled: bool,
) -> Result<SessionMaintenance> {
    let mut state = load(storage, config)?;
    if state.enabled != enabled {
        state.enabled = enabled;
        // Preserve membership, never catch up work from a disabled period.
        let next = Utc::now() + TimeDelta::days(state.interval_days.into());
        for entry in &mut state.profiles {
            entry.next_due_at =
                (enabled && state.enabled_ids.contains(&entry.id)).then(|| next.to_rfc3339());
            entry.deadline_kind = entry.next_due_at.as_ref().map(|_| DeadlineKind::Fresh);
        }
        save_plan(storage, &mut state)?;
    }
    Ok(state)
}

fn require_enabled(state: &SessionMaintenance) -> Result<()> {
    require(state.enabled, "请先在设置中启用登录维护。")
}

pub(super) fn set_auto_backup(
    storage: &Storage,
    config: &Config,
    enabled: bool,
) -> Result<SessionMaintenance> {
    let mut state = load(storage, config)?;
    require_enabled(&state)?;
    state.auto_backup = enabled;
    save_plan(storage, &mut state)?;
    Ok(state)
}

// Called under the storage lock. Never replace other schedules with a UI snapshot.
pub(super) fn disable(storage: &Storage, config: &Config, id: &str) -> Result<SessionMaintenance> {
    let state = load(storage, config)?;
    require_enabled(&state)?;
    remove_from_schedule(storage, state, id)
}

// Hiding a source also removes it from a paused schedule.
pub(super) fn remove_from_schedule(
    storage: &Storage,
    mut state: SessionMaintenance,
    id: &str,
) -> Result<SessionMaintenance> {
    let entry = state
        .profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| Error::new("未找到要关闭自动维护的实例。"))?;
    entry.next_due_at = None;
    entry.deadline_kind = None;
    state.enabled_ids.retain(|other| other != id);
    save_plan(storage, &mut state)?;
    Ok(state)
}

#[derive(Debug, PartialEq, Eq)]
enum LaunchPolicy {
    Skip,
    BackupFirst,
    Direct,
}

// The caller holds the storage lock until launch or rechecks after backup.
// Re-enabling assigns a new deadline and must not revive the old claimed job.
fn launch_policy(
    storage: &Storage,
    config: &Config,
    id: &str,
    trigger: MaintenanceTrigger,
) -> Result<LaunchPolicy> {
    if trigger == MaintenanceTrigger::Manual {
        return Ok(LaunchPolicy::Direct);
    }
    let state = load(storage, config)?;
    let active = state.enabled
        && state.enabled_ids.iter().any(|enabled| enabled == id)
        && state.profiles.iter().any(|p| {
            p.id == id
                && p.status == MaintenanceStatus::Running
                && p.last_trigger == Some(MaintenanceTrigger::Automatic)
                && p.next_due_at.is_none()
        });
    Ok(if !active {
        LaunchPolicy::Skip
    } else if state.auto_backup {
        LaunchPolicy::BackupFirst
    } else {
        LaunchPolicy::Direct
    })
}

// A legacy record describes the last outcome, not the reason for the next
// deadline. Keep the saved instant intact. A retry cannot be over an hour
// away. If a normal deadline cannot be attributed to the old attempt, treat
// it as a new plan rather than backdating an interval edit.
fn legacy_deadline(
    entry: &SessionMaintenanceProfile,
    days: u8,
    now: DateTime<Utc>,
) -> DeadlineKind {
    let parse = |raw: &Option<String>| raw.as_ref()?.parse::<DateTime<Utc>>().ok();
    let Some(next) = parse(&entry.next_due_at) else {
        return DeadlineKind::Fresh;
    };
    if next <= now + TimeDelta::hours(1) {
        match entry.status {
            MaintenanceStatus::Error => return DeadlineKind::FailureRetry,
            MaintenanceStatus::Interrupted => return DeadlineKind::RecoveryRetry,
            _ => {}
        }
    }
    if matches!(
        entry.status,
        MaintenanceStatus::Running | MaintenanceStatus::Error
    ) {
        return DeadlineKind::Fresh;
    }
    if let Some(last) = parse(&entry.last_attempt_at) {
        let elapsed = next - last - TimeDelta::days(days.into());
        if (TimeDelta::zero()..=TimeDelta::minutes(10)).contains(&elapsed) {
            return DeadlineKind::Regular;
        }
    }
    DeadlineKind::Fresh
}

pub(super) fn load(storage: &Storage, config: &Config) -> Result<SessionMaintenance> {
    let file = storage.data.join(STATE_FILE);
    let mut state: SessionMaintenance = match std::fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| Error::new("登录维护配置无法读取，请检查管理器资料目录。"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => SessionMaintenance {
            plan_revision: 0,
            enabled: false,
            auto_backup: true,
            interval_days: 3,
            enabled_ids: Vec::new(),
            profiles: Vec::new(),
        },
        Err(e) => return Err(e.into()),
    };
    require(
        (1..=crate::models::MAINTENANCE_DAYS_MAX).contains(&state.interval_days),
        "登录维护间隔须为 1 至 30 天。",
    )?;
    let mut previous: HashMap<_, _> = state
        .profiles
        .drain(..)
        .map(|entry| (entry.id.clone(), entry))
        .collect();
    for profile in config.profiles.iter().filter(|p| supports(p)) {
        let mut entry = previous
            .remove(&profile.id)
            .unwrap_or_else(|| SessionMaintenanceProfile {
                id: profile.id.clone(),
                ..Default::default()
            });
        // The published backup directories are authoritative, including after
        // a crash between publishing a backup and starting the desktop client.
        match crate::migration::maintenance_backup::inventory(&storage.data, &profile.id) {
            Ok((times, extras)) => {
                entry.backup_extras = extras;
                entry.backup_cleanup_pending =
                    times.len() > crate::migration::maintenance_backup::KEEP;
                entry.backup_times = times
                    .into_iter()
                    .take(crate::migration::maintenance_backup::KEEP)
                    .collect();
                entry.backup_unavailable = false;
            }
            Err(_) => {
                entry.backup_extras = false;
                entry.backup_times.clear();
                entry.backup_cleanup_pending = false;
                entry.backup_unavailable = true;
            }
        }
        state.profiles.push(entry);
    }
    let mut changed = !previous.is_empty();
    let count = state.enabled_ids.len();
    state
        .enabled_ids
        .retain(|id| state.profiles.iter().any(|p| p.id == *id));
    let membership_changed = count != state.enabled_ids.len();
    for entry in &mut state.profiles {
        if !state.enabled || !state.enabled_ids.contains(&entry.id) {
            entry.next_due_at = None;
            entry.deadline_kind = None;
        } else if entry.next_due_at.is_some() && entry.deadline_kind.is_none() {
            entry.deadline_kind = Some(legacy_deadline(entry, state.interval_days, Utc::now()));
            changed = true;
        }
        let locale = config.settings.locale;
        match entry.status {
            MaintenanceStatus::Active => {
                (entry.status, entry.message) = Outcome::Skipped.describe(locale);
                changed = true;
            }
            MaintenanceStatus::Verified
            | MaintenanceStatus::Requested
            | MaintenanceStatus::Awakened => {
                entry.status = MaintenanceStatus::Completed;
                entry.message = locale
                    .text(
                        "旧版已执行维护，未记录实例关闭结果。",
                        "舊版已執行維護，未記錄實例關閉結果。",
                        "A previous version ran maintenance without recording shutdown.",
                    )
                    .into();
                changed = true;
            }
            MaintenanceStatus::Unsupported | MaintenanceStatus::NeedsLogin => {
                entry.status = MaintenanceStatus::Interrupted;
                entry.message = locale
                    .text(
                        "旧版暂停了此计划，可点击“立即执行”恢复。",
                        "舊版暫停了此計劃，可按「立即執行」恢復。",
                        "Paused by a previous version. Select Run now to resume.",
                    )
                    .into();
                changed = true;
            }
            MaintenanceStatus::Completed if entry.message.is_empty() => {
                entry.message = Outcome::Closed.describe(locale).1;
                changed = true;
            }
            MaintenanceStatus::Interrupted if entry.message.is_empty() => {
                entry.message = locale
                    .text(
                        "旧版记录显示实例提前退出或进程发生变化。",
                        "舊版記錄顯示實例提前結束或處理程序發生變更。",
                        "A previous version reported an early exit or process change.",
                    )
                    .into();
                changed = true;
            }
            _ => {}
        }
        if entry.status == MaintenanceStatus::Running && !busy(storage, &entry.id)? {
            entry.status = MaintenanceStatus::Interrupted;
            entry.message = locale
                .text(
                    "维护进程提前结束，本轮中断。",
                    "維護處理程序提前結束，本輪中斷。",
                    "The maintenance worker stopped unexpectedly.",
                )
                .into();
            // The claim clears its deadline. A newer plan owns any subsequent deadline.
            if state.enabled && state.enabled_ids.contains(&entry.id) && entry.next_due_at.is_none()
            {
                entry.next_due_at = Some((Utc::now() + TimeDelta::hours(1)).to_rfc3339());
                entry.deadline_kind = Some(DeadlineKind::RecoveryRetry);
            }
            changed = true;
        }
    }
    if membership_changed {
        save_plan(storage, &mut state)?;
    } else if changed {
        save(storage, &state)?;
    }
    Ok(state)
}

pub(super) fn configure(
    storage: &Storage,
    config: &Config,
    days: u8,
    ids: &[String],
    plan_revision: u32,
) -> Result<SessionMaintenance> {
    require(
        (1..=crate::models::MAINTENANCE_DAYS_MAX).contains(&days),
        "登录维护间隔须为 1 至 30 天。",
    )?;
    let mut state = load(storage, config)?;
    require_enabled(&state)?;
    if state.plan_revision != plan_revision {
        let mut error = Error::new(config.settings.locale.text(
            "维护计划已更改，请刷新并核对后重新保存。",
            "維護計畫已變更，請重新整理並核對後重新儲存。",
            "The schedule changed. Reload and review it before saving again.",
        ));
        error.code = "CONFLICT".into();
        return Err(error);
    }
    let selected: HashSet<_> = ids.iter().collect();
    require(
        selected.len() == ids.len()
            && selected
                .iter()
                .all(|id| state.profiles.iter().any(|p| &p.id == *id)),
        "请选择已登记的 ChatGPT、Antigravity 或 Claude 实例。",
    )?;
    let now = Utc::now();
    for entry in &mut state.profiles {
        if !selected.contains(&entry.id) {
            entry.next_due_at = None;
            entry.deadline_kind = None;
        } else if !state.enabled_ids.contains(&entry.id) {
            entry.next_due_at = Some((now + TimeDelta::days(days.into())).to_rfc3339());
            entry.deadline_kind = Some(DeadlineKind::Fresh);
        } else if days != state.interval_days
            && entry.next_due_at.is_some()
            && !matches!(
                entry.deadline_kind,
                Some(DeadlineKind::FailureRetry | DeadlineKind::RecoveryRetry)
            )
        {
            let base = if entry.deadline_kind == Some(DeadlineKind::Fresh) {
                now
            } else {
                entry
                    .last_attempt_at
                    .as_deref()
                    .and_then(|s| s.parse::<DateTime<Utc>>().ok())
                    .unwrap_or(now)
            };
            entry.next_due_at = Some((base + TimeDelta::days(days.into())).to_rfc3339());
        }
    }
    state.interval_days = days;
    state.enabled_ids = ids.to_vec();
    save_plan(storage, &mut state)?;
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
        MaintenanceStatus::Error => TimeDelta::hours(1),
        _ => TimeDelta::days(days.into()),
    };
    Some((now + delay).to_rfc3339())
}

pub(super) fn run(
    engine: &Arc<Engine>,
    id: &str,
    trigger: MaintenanceTrigger,
) -> Result<SessionMaintenance> {
    run_with(engine, id, trigger, desktop::maintain)
}

fn run_with(
    engine: &Arc<Engine>,
    id: &str,
    trigger: MaintenanceTrigger,
    maintain: impl FnOnce(&Engine, &str, MaintenanceTrigger) -> Result<Outcome> + Send + 'static,
) -> Result<SessionMaintenance> {
    let automatic = trigger == MaintenanceTrigger::Automatic;
    let (lease, visit, running) = {
        let _lock = engine.storage.lock()?;
        let config = engine.storage.read()?;
        let profile = profiles::get(&config, id)?;
        require(
            supports(profile),
            "登录维护仅支持 ChatGPT、Antigravity 和 Claude。",
        )?;
        let mut state = load(&engine.storage, &config)?;
        let enabled = state.enabled && state.enabled_ids.iter().any(|selected| selected == id);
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
        entry.last_trigger = Some(trigger);
        entry.message = config
            .settings
            .locale
            .text(
                "正在检查实例，启动后静置 5 分钟。",
                "正在檢查實例，啟動後靜置 5 分鐘。",
                "Checking the instance. The 5-minute timer starts after launch.",
            )
            .into();
        let attempt = crate::models::now();
        let visit = engine.maintenance.register(id, attempt.clone());
        entry.last_attempt_at = Some(attempt);
        entry.deadline_kind = None;
        entry.next_due_at = None;
        save(&engine.storage, &state)?;
        let message = match trigger {
            MaintenanceTrigger::Automatic => config.settings.locale.text(
                "自动计划触发登录维护。",
                "自動計劃觸發登入維護。",
                "Scheduled sign-in maintenance triggered.",
            ),
            MaintenanceTrigger::Manual => config.settings.locale.text(
                "手动触发登录维护。",
                "手動觸發登入維護。",
                "Manual sign-in maintenance triggered.",
            ),
        };
        let _ = crate::logging::write(
            &engine.storage.data,
            Some(id),
            "runSessionMaintenance",
            message,
        );
        (lease, visit, state)
    };
    // Keep scheduled work serial. A manual request returns immediately so the
    // CLI and settings panel can poll while the client is open.
    let engine = Arc::clone(engine);
    let id = id.to_owned();
    let work = move || {
        let _lease = lease;
        let _visit = visit;
        let outcome = maintain(&engine, &id, trigger);
        finish(&engine, &id, outcome)
    };
    if automatic {
        return work();
    }
    std::thread::Builder::new()
        .name("desktop-maintenance".into())
        .spawn(work)?;
    Ok(running)
}

fn finish(engine: &Engine, id: &str, outcome: Result<Outcome>) -> Result<SessionMaintenance> {
    let _lock = engine.storage.lock()?;
    let config = engine.storage.read()?;
    let (status, message) = match outcome {
        Ok(result) => result.describe(config.settings.locale),
        Err(error) => (MaintenanceStatus::Error, error.message),
    };
    let mut state = load(&engine.storage, &config)?;
    if let Some(entry) = state.profiles.iter_mut().find(|p| p.id == id) {
        entry.status = status;
        entry.message = message;
        if !state.enabled || !state.enabled_ids.iter().any(|selected| selected == id) {
            entry.next_due_at = None;
        } else if entry.next_due_at.is_none() {
            // A new plan saved during this attempt already has its own deadline.
            entry.next_due_at = next_attempt(status, state.interval_days, Utc::now());
            entry.deadline_kind = Some(if status == MaintenanceStatus::Error {
                DeadlineKind::FailureRetry
            } else {
                DeadlineKind::Regular
            });
        }
        save(&engine.storage, &state)?;
    }
    Ok(state)
}

fn due_id(engine: &Engine) -> Result<Option<String>> {
    if !engine.storage.data.join(STATE_FILE).try_exists()? {
        return Ok(None);
    }
    let _lock = engine.storage.lock()?;
    let state = load(&engine.storage, &engine.storage.read()?)?;
    if !state.enabled {
        return Ok(None);
    }
    let now = Utc::now();
    Ok(state
        .profiles
        .into_iter()
        .filter(|p| state.enabled_ids.contains(&p.id) && due(p, now))
        .min_by_key(|p| p.next_due_at.as_ref()?.parse::<DateTime<Utc>>().ok())
        .map(|p| p.id))
}

fn schedule_once(engine: &Arc<Engine>) -> Result<bool> {
    let Some(id) = due_id(engine)? else {
        return Ok(false);
    };
    run(engine, &id, MaintenanceTrigger::Automatic)?;
    Ok(true)
}

fn report_failure(engine: &Engine, last: &mut Option<String>, result: Result<bool>) -> bool {
    match result {
        Ok(worked) => {
            *last = None;
            worked
        }
        Err(error) => {
            if last.as_ref() != Some(&error.message) {
                let message = format!("登录维护调度失败，稍后重试。{}", error.message);
                let _ = crate::logging::write(
                    &engine.storage.data,
                    None,
                    "maintenanceScheduler",
                    &message,
                );
                let listener = engine
                    .errors
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                if let Some(listener) = listener {
                    let mut notification = Error::new(error.message.clone());
                    notification.code = "MAINTENANCE_SCHEDULER".into();
                    listener(notification);
                }
                *last = Some(error.message);
            }
            false
        }
    }
}

impl Engine {
    pub fn start_session_maintenance(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || {
            let mut last = None;
            loop {
                let Some(engine) = weak.upgrade() else { break };
                let worked = report_failure(&engine, &mut last, schedule_once(&engine));
                drop(engine);
                std::thread::sleep(Duration::from_secs(if worked { 5 } else { 60 }));
            }
        });
    }
}
