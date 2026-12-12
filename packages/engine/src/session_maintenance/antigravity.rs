use super::activity;
use crate::{
    Engine,
    error::{Error, Result, require},
    models::{ANTIGRAVITY, MaintenanceStatus},
    platform::windows::installation,
    profiles,
};
use std::time::{Duration, Instant};

pub(super) fn maintain(engine: &Engine, id: &str) -> Result<(MaintenanceStatus, String)> {
    let (profile, app) = {
        let _gate = engine
            .gate
            .lock()
            .map_err(|_| Error::new("引擎状态不可用。"))?;
        let _lock = engine.storage.lock()?;
        let config = engine.storage.read()?;
        let profile = profiles::get(&config, id)?;
        require(
            profile.app == ANTIGRAVITY,
            "此维护操作仅适用于 Antigravity。",
        )?;
        let app = installation::resolve(config.sources.as_ref(), ANTIGRAVITY)
            .ok_or_else(|| Error::new("未检测到 Antigravity 桌面应用。"))?;
        let snapshot = engine.sample(&config)?;
        if activity::is_running(&snapshot, profile, &app)? {
            return Ok((
                MaintenanceStatus::Active,
                "Antigravity 已在运行，由客户端自行维护登录。".into(),
            ));
        }
        profiles::start_stopped(engine, &config, profile)?;
        (profile.clone(), app)
    };

    // The isolated launch helper takes the same storage lock before spawning the client.
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let snapshot = engine.refresh()?;
        let state = snapshot
            .profiles
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| Error::new("等待启动时实例已被移除。"))?;
        if state.state == "running" && activity::is_running(&snapshot, &profile, &app)? {
            return Ok((
                MaintenanceStatus::Awakened,
                "已启动 Antigravity 并保持运行；客户端是否续期尚未验证。".into(),
            ));
        }
        if state.state != "starting" {
            return Err(Error::new(
                state
                    .error
                    .as_deref()
                    .unwrap_or("实例未能保持运行，无法确认唤醒。"),
            ));
        }
        require(
            Instant::now() < deadline,
            "等待 Antigravity 主进程超时，无法确认唤醒。",
        )?;
        std::thread::sleep(Duration::from_millis(350));
    }
}
