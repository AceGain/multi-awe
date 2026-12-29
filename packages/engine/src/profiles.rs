use crate::{
    Engine,
    error::{Error, Result, require},
    models::*,
    platform::windows::{icon, installation, launcher, process, window},
    storage,
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    thread,
    time::{Duration, Instant},
};

mod admin_lifecycle;
mod candidates;
mod capabilities;
pub mod defaults;
mod workflow;
pub(crate) use admin_lifecycle::{chatgpt_admin_lifecycle, chatgpt_admin_main};
pub(crate) use candidates::candidates;

pub fn get<'a>(config: &'a Config, id: &str) -> Result<&'a Profile> {
    config
        .profiles
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| Error::new("实例不存在，可能已被移除。"))
}
pub(crate) fn reorder(config: &mut Config, ids: &[String]) -> Result<bool> {
    if ids
        .iter()
        .eq(config.profiles.iter().map(|profile| &profile.id))
    {
        return Ok(false);
    }
    let positions: HashMap<_, _> = ids
        .iter()
        .enumerate()
        .map(|(index, id)| (id.as_str(), index))
        .collect();
    require(
        ids.len() == config.profiles.len()
            && positions.len() == ids.len()
            && config
                .profiles
                .iter()
                .all(|profile| positions.contains_key(profile.id.as_str())),
        "实例列表已变化，请刷新后重新排序。",
    )?;
    config
        .profiles
        .sort_by_key(|profile| positions[profile.id.as_str()]);
    Ok(true)
}
pub fn save(
    engine: &Engine,
    config: &mut Config,
    mut input: ProfileInput,
    id: Option<&str>,
) -> Result<Value> {
    input.name = input.name.trim().into();
    storage::validate_profile(&input)?;
    require(
        !config.profiles.iter().any(|p| {
            Some(p.id.as_str()) != id && p.name.to_lowercase() == input.name.to_lowercase()
        }),
        "同名实例已经存在，请使用不同名称。",
    )?;
    let existing = id.map(|id| get(config, id)).transpose()?.cloned();
    if let Some(old) = &existing {
        require(
            old.app == input.app && old.source == input.source && old.root == input.root,
            "已有实例的应用类型、资料位置和来源不能直接修改。",
        )?;
    }
    let id = existing
        .as_ref()
        .map(|p| p.id.clone())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if existing.is_none() && input.source == "managed" && input.root.is_empty() {
        input.root = Path::new(&config.settings.default_root)
            .join(&id)
            .to_string_lossy()
            .into_owned();
    }
    if input.source == "default" {
        require(
            !config
                .profiles
                .iter()
                .any(|p| p.app == input.app && p.source == "default" && p.id != id),
            "此应用的系统默认实例已经接入。",
        )?;
        if let Some(prefs) = &mut config.sources {
            require(
                !prefs.hidden.contains(&input.app),
                "请在「设置 → 实例」恢复隐藏的源实例。",
            )?;
            prefs.pending.retain(|app| app != &input.app);
        }
        input.root.clear();
    }
    let mut profile = Profile {
        id,
        created_at: existing
            .as_ref()
            .map(|p| p.created_at.clone())
            .unwrap_or_else(now),
        input,
    };
    if profile.source != "default" {
        let resolved =
            storage::validate_root(&profile, config, &engine.storage.data, existing.is_none())?;
        if existing.is_none() {
            profile.root = resolved.to_string_lossy().into_owned();
        }
        if existing.is_none() && profile.source == "managed" {
            storage::initialize_app_root(&resolved, &profile.app, true)?;
        } else {
            storage::check_app_root(&resolved, &profile.app, true)?;
        }
        if existing.is_none() {
            icon::for_shell(&engine.storage.data, &profile)?;
        } else {
            icon::ensure(&engine.storage.data, &profile)?;
        }
    }
    if let Some(index) = config.profiles.iter().position(|p| p.id == profile.id) {
        config.profiles[index] = profile.clone();
    } else {
        config.profiles.push(profile.clone());
    }
    engine.storage.save(config)?;
    if profile.source != "default"
        && existing.is_some_and(|old| old.color != profile.color)
        && let Err(error) = crate::platform::windows::shortcut::refresh_icons(
            &engine.storage.data,
            &engine.executable,
            std::slice::from_ref(&profile),
            config.sources.as_ref(),
        )
    {
        let _ = crate::logging::write(
            &engine.storage.data,
            Some(&profile.id),
            "shortcutIcon",
            &error.message,
        );
    }
    let mut result = json!({"config":config,"profile":profile});
    // The sample following a successful edit may be delayed or fail. Include
    // the badge for the last observed launch without rewriting that sample.
    if let Some(runtime) = engine
        .snapshot
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .and_then(|sample| sample.profiles.iter().find(|row| row.id == profile.id))
    {
        result["proxyPending"] = json!(crate::proxy::restart_pending(
            &profile.proxy,
            profile.source == "default",
            runtime.state == "running",
            runtime.applied_proxy.as_ref(),
        ));
    }
    Ok(result)
}
fn state(engine: &Engine, config: &Config, id: &str) -> Result<(Snapshot, ProfileRuntime)> {
    get(config, id)?;
    let snapshot = engine.sample(config)?;
    let runtime = snapshot
        .profiles
        .iter()
        .find(|p| p.id == id)
        .cloned()
        .ok_or_else(|| Error::new("无法读取实例状态。"))?;
    Ok((snapshot, runtime))
}
pub fn focus(engine: &Engine, config: &Config, id: &str) -> Result<Value> {
    let profile = get(config, id)?;
    let (snapshot, runtime) = state(engine, config, id)?;
    require(
        matches!(runtime.state.as_str(), "running" | "unknown"),
        "实例当前没有可定位的进程。",
    )?;
    let main = app_processes(&snapshot, id)
        .find(|p| Some(p.pid) == runtime.main_pid)
        .ok_or_else(|| Error::new("实例没有可定位的主进程。"))?;
    require(
        alive(main.pid, &main.created_at),
        "实例进程已经变化，请刷新。",
    )?;
    let restored = window::restore(main.pid);
    match restored {
        Ok(window::Restore::Focused) => {
            return Ok(crate::notice("native.windowFocused", "已定位窗口。"));
        }
        Ok(window::Restore::Shown) => {
            return Ok(crate::notice(
                "native.windowShown",
                "已显示实例窗口，可从任务栏切换。",
            ));
        }
        _ => (),
    }
    if dispatch_chatgpt_admin(engine, profile, main, "focus")? {
        return Ok(crate::notice(
            "native.adminWindowRequested",
            "已请求恢复管理员权限运行的实例窗口。",
        ));
    }
    restored?;

    let installation = installation::resolve(config.sources.as_ref(), &profile.app)
        .ok_or_else(|| Error::new("未检测到桌面应用，无法重新打开实例窗口。"))?;
    reopen_window(
        &installation,
        &engine.executable,
        &engine.storage.data,
        profile,
        main,
    )?;
    Ok(crate::notice(
        "native.reopenRequested",
        "已请求重新打开实例窗口。",
    ))
}

fn reopen_window(
    installation: &Installation,
    executable: &Path,
    data: &Path,
    profile: &Profile,
    main: &ProcessInfo,
) -> Result<()> {
    if profile.app != CHATGPT {
        require(
            crate::platform::windows::paths::same(&main.executable, &installation.path),
            "无法确认当前主进程的安装位置。",
        )?;
    }
    if profile.source == "default" {
        launcher::start_source(installation, &profile.app)
    } else {
        launcher::reopen(installation, executable, data, &profile.id, main, None)
    }
}

/// Open a local chat through the chosen instance's own Electron second-instance channel.
pub fn open_codex_thread(engine: &Engine, id: &str, thread: Option<uuid::Uuid>) -> Result<()> {
    let _gate = engine
        .gate
        .lock()
        .map_err(|_| Error::new("引擎状态不可用。"))?;
    let _lock = engine.storage.lock()?;
    let config = engine.storage.read()?;
    let snapshot = engine.sample(&config)?;
    let profile = get(&config, id)?;
    require(
        profile.app == CHATGPT && profile.source != "default",
        "此入口仅适用于独立 ChatGPT 实例。",
    )?;
    let main = app_processes(&snapshot, id)
        .find(|p| p.role == "main" && alive(p.pid, &p.created_at))
        .ok_or_else(|| Error::new("实例已经退出。"))?;
    let link = format!(
        "codex://threads/{}",
        thread.map(|id| id.to_string()).unwrap_or("new".into())
    );
    let installation =
        installation::detect().ok_or_else(|| Error::new("未检测到 ChatGPT 安装。"))?;
    launcher::reopen(
        &installation,
        &engine.executable,
        &engine.storage.data,
        id,
        main,
        Some(&link),
    )?;
    engine.maintenance.claim(id, None)
}

pub(crate) fn chatgpt_admin_focus(store: &storage::Storage, id: &str) -> Result<()> {
    require(
        process::is_elevated(std::process::id())?,
        "ChatGPT 管理员操作需要 Windows 授权。",
    )?;
    let _lock = store.lock()?;
    let config = store.read()?;
    let profile = get(&config, id)?;
    let installation =
        installation::detect().ok_or_else(|| Error::new("未检测到 ChatGPT 安装。"))?;
    let processes = process::scan()?;
    let main = chatgpt_admin_main(profile, &installation, &processes)?
        .ok_or_else(|| Error::new("未找到该实例的管理员权限主进程。"))?;
    require(
        alive(main.pid, &main.created_at),
        "实例进程已经变化，请刷新。",
    )?;
    if matches!(window::restore(main.pid)?, window::Restore::Missing) {
        reopen_window(
            &installation,
            &std::env::current_exe()?,
            &store.data,
            profile,
            main,
        )?;
    }
    Ok(())
}
pub fn alive(pid: u32, created: &str) -> bool {
    live_process(pid, created).is_some()
}

pub(crate) fn live_process(
    pid: u32,
    created: &str,
) -> Option<crate::platform::windows::ffi::OwnedHandle> {
    use crate::platform::windows::ffi::*;
    unsafe {
        let handle = OwnedHandle(OpenProcess(0x1000 | 0x100000, 0, pid));
        (!handle.0.is_null()
            && WaitForSingleObject(handle.0, 0) == 258
            && process::ticks(handle.0).is_some_and(|(ticks, _)| {
                process::same_creation(&process::created_at(ticks), created)
            }))
        .then_some(handle)
    }
}
pub fn start(engine: &Engine, config: &Config, id: &str) -> Result<Value> {
    let (_, runtime) = state(engine, config, id)?;
    if runtime.state == "running" {
        return focus(engine, config, id);
    }
    require(
        runtime.capabilities.can_start,
        "实例启动中、停止中或存在残留进程，请先核实状态。",
    )
    .map_err(|error| error.with_message_key("native.instanceBusy"))?;
    let profile = get(config, id)?;
    crate::session_maintenance::require_available(&engine.storage, id)?;
    start_stopped(engine, config, profile, None)?;
    Ok(crate::notice("native.startRequested", "启动请求已提交。"))
}

/// The caller holds the engine and storage locks and has checked the latest process state.
pub(crate) fn start_stopped(
    engine: &Engine,
    config: &Config,
    profile: &Profile,
    request: Option<&str>,
) -> Result<()> {
    if profile.source != "default" {
        let root = storage::validate_root(profile, config, &engine.storage.data, false)?;
        storage::check_app_root(&root, &profile.app, true)?;
    }
    let installation =
        installation::resolve(config.sources.as_ref(), &profile.app).ok_or_else(|| {
            Error::new("未检测到对应桌面应用，请先安装并在设置中重新检测。")
                .with_message_key("native.desktopAppMissing")
        })?;
    if profile.source != "default" {
        icon::for_shell(&engine.storage.data, profile)
            .map_err(|e| Error::new(format!("启动前无法准备实例图标：{e}")))?;
    }
    launch_stopped(
        &engine.storage,
        &engine.executable,
        &installation,
        profile,
        request,
    )
}

fn launch_stopped(
    store: &storage::Storage,
    executable: &Path,
    installation: &Installation,
    profile: &Profile,
    request: Option<&str>,
) -> Result<()> {
    let resolved = crate::proxy::resolve_for_app(&profile.proxy, &profile.app);
    let proxy = if profile.source == "default" && profile.proxy.mode == "system" {
        // Native activation also supports Windows automatic proxy configurations.
        resolved.unwrap_or_default()
    } else {
        resolved?
    };
    let mut record = RuntimeRecord {
        phase: "starting".into(),
        requested_at: now(),
        maintenance_request: request.map(str::to_owned),
        proxy,
        applied_proxy: Some(profile.proxy.clone()),
        appearance_owned: profile.source != "default",
        ..Default::default()
    };
    store.write_runtime(&profile.id, &record)?;
    let started = launcher::start(
        installation,
        executable,
        &store.data,
        profile,
        record.proxy.as_deref(),
        request,
    );
    if let Err(error) = started {
        record.phase = "error".into();
        record.error = Some(error.message.clone());
        store.write_runtime(&profile.id, &record)?;
        return Err(error);
    }
    Ok(())
}
fn app_processes<'a>(snapshot: &'a Snapshot, id: &'a str) -> impl Iterator<Item = &'a ProcessInfo> {
    snapshot
        .processes
        .iter()
        .filter(|p| p.profile_id.as_deref() == Some(id) && p.role != "helper")
}
pub(crate) fn require_stopped_for_migration(
    engine: &Engine,
    config: &Config,
    id: &str,
    running_error: Error,
) -> Result<()> {
    let profile = get(config, id)?;
    let (snapshot, runtime) = state(engine, config, id)?;
    let executable = installation::executable_name(&profile.app);
    if profile.source == "default"
        && config
            .sources
            .as_ref()
            .is_some_and(|p| p.roots.contains_key(&profile.app))
    {
        require(
            installation::resolve(config.sources.as_ref(), &profile.app).is_some(),
            "手动指定的安装目录已失效，请重新定位。",
        )
        .map_err(|e| e.with_message_key("sources.invalidRoot"))?;
    }
    let unclassified_source_running = profile.source == "default"
        && snapshot.processes.iter().any(|process| {
            process.profile_id.is_none() && process.name.eq_ignore_ascii_case(executable)
        });
    if ["stopped", "error"].contains(&runtime.state.as_str())
        && app_processes(&snapshot, id).next().is_none()
        && !unclassified_source_running
    {
        Ok(())
    } else {
        Err(running_error)
    }
}
fn request_close(snapshot: &Snapshot, id: &str) -> bool {
    app_processes(snapshot, id)
        .filter(|p| p.role == "main" && alive(p.pid, &p.created_at))
        .map(|p| window::control(p.pid, true))
        .sum::<usize>()
        > 0
}
pub(crate) enum StopMode<'a> {
    Normal,
    Force,
    Maintenance {
        hidden_only: bool,
        check: &'a mut dyn FnMut() -> Result<()>,
    },
}

fn check_maintenance_cleanup(targets: &HashSet<(u32, u64)>, apps: &[&ProcessInfo]) -> Result<()> {
    if apps
        .iter()
        .any(|p| !targets.contains(&(p.pid, p.creation_ticks)))
    {
        let mut error = Error::new("实例进程已变化，已取消自动关闭。");
        error.code = "MAINTENANCE_CHANGED".into();
        return Err(error);
    }
    // Some clients minimize to the tray on close. Do not force a visible
    // client past a confirmation or an unsaved-work dialog.
    require(
        !apps.iter().any(|p| p.visible),
        "客户端仍有可见窗口，请手动关闭。",
    )
}

#[test]
fn maintenance_cleanup_only_accepts_original_hidden_processes() {
    let targets = HashSet::from([(12, 77), (13, 78)]);
    let mut process: ProcessInfo = serde_json::from_value(json!({
        "pid":12, "parentPid":7, "createdAt":"", "name":"Test.exe",
        "role":"main","visible":true
    }))
    .unwrap();
    process.creation_ticks = 77;
    assert!(check_maintenance_cleanup(&targets, &[&process]).is_err());
    process.visible = false;
    assert!(check_maintenance_cleanup(&targets, &[&process]).is_ok());
    let mut replacement = process.clone();
    replacement.creation_ticks += 1;
    assert_eq!(
        check_maintenance_cleanup(&targets, &[&process, &replacement])
            .unwrap_err()
            .code,
        "MAINTENANCE_CHANGED"
    );
    replacement.pid = 14;
    assert!(check_maintenance_cleanup(&targets, &[&replacement]).is_err());
}

pub(crate) fn finish_stop(
    engine: &Engine,
    config: &Config,
    id: &str,
    mut snapshot: Snapshot,
    mut mode: StopMode<'_>,
) -> Result<()> {
    // A scheduled close must not follow a replacement process into a new session.
    let maintenance_targets = matches!(mode, StopMode::Maintenance { .. }).then(|| {
        app_processes(&snapshot, id)
            .map(|p| (p.pid, p.creation_ticks))
            .collect::<HashSet<_>>()
    });
    let check = |mode: &mut StopMode<'_>| -> Result<()> {
        if let StopMode::Maintenance { check, .. } = mode {
            check()?;
        }
        Ok(())
    };
    check(&mut mode)?;
    if !matches!(
        mode,
        StopMode::Force
            | StopMode::Maintenance {
                hidden_only: true,
                ..
            }
    ) && request_close(&snapshot, id)
    {
        let deadline = Instant::now() + Duration::from_secs(3);
        while app_processes(&snapshot, id).next().is_some() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(300));
            check(&mut mode)?;
            snapshot = engine.sample(config)?;
        }
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while app_processes(&snapshot, id).next().is_some() {
        let mut apps: Vec<_> = app_processes(&snapshot, id).collect();
        if let Some(targets) = &maintenance_targets {
            check(&mut mode)?;
            check_maintenance_cleanup(targets, &apps)?;
        }
        // End the main process first so it cannot spawn replacements during cleanup.
        apps.sort_by_key(|p| p.role != "main");
        let mut failures = Vec::new();
        for p in apps {
            if maintenance_targets.is_some() {
                check(&mut mode)?;
                window::require_hidden(p.pid)?;
            }
            if let Err(error) = process::terminate(p.pid, &p.created_at) {
                failures.push((p.pid, p.created_at.clone(), error));
            }
        }
        snapshot = engine.sample(config)?;
        if let Some((_, _, error)) = failures.into_iter().find(|(pid, created, _)| {
            app_processes(&snapshot, id)
                .any(|p| p.pid == *pid && process::same_creation(&p.created_at, created))
        }) {
            return Err(error);
        }
        require(
            app_processes(&snapshot, id).next().is_none() || Instant::now() < deadline,
            "仍有归属该实例的进程，尚未确认停止。",
        )?;
    }
    Ok(())
}

fn dispatch_admin_lifecycle(
    engine: &Engine,
    profile: &Profile,
    snapshot: &Snapshot,
    runtime: &ProfileRuntime,
    action: &str,
) -> Result<bool> {
    if profile.app != CHATGPT || process::is_elevated(std::process::id())? {
        return Ok(false);
    }
    let Some(main) = app_processes(snapshot, &profile.id).find(|p| Some(p.pid) == runtime.main_pid)
    else {
        return Ok(false);
    };
    dispatch_chatgpt_admin(engine, profile, main, action)
}

fn dispatch_chatgpt_admin(
    engine: &Engine,
    profile: &Profile,
    main: &ProcessInfo,
    action: &str,
) -> Result<bool> {
    if profile.app != CHATGPT {
        return Ok(false);
    }
    let Some(installed) = installation::detect() else {
        return Ok(false);
    };
    if !crate::platform::windows::paths::same(&main.executable, &installed.path)
        || !alive(main.pid, &main.created_at)
        || !process::needs_chatgpt_admin(main.pid)?
    {
        return Ok(false);
    }
    launcher::run_chatgpt_admin(
        &engine.executable,
        &engine.storage.data,
        &profile.id,
        action,
    )?;
    Ok(true)
}

pub fn stop(engine: &Engine, config: &Config, id: &str, force: bool) -> Result<Value> {
    let (snapshot, runtime) = state(engine, config, id)?;
    require(runtime.state != "starting", "实例正在启动，请稍后重试。")?;
    let stopped = || crate::notice("native.instanceStopped", "实例已停止。");
    if app_processes(&snapshot, id).next().is_none() {
        return Ok(stopped());
    }
    if dispatch_admin_lifecycle(
        engine,
        get(config, id)?,
        &snapshot,
        &runtime,
        if force { "force-stop" } else { "stop" },
    )? {
        return Ok(crate::notice(
            "native.adminStopRequested",
            "已提交 ChatGPT 管理员停止请求。",
        ));
    }
    let mut record = engine.storage.runtime(id);
    record.phase = "stopping".into();
    record.requested_at = now();
    engine.storage.write_runtime(id, &record)?;
    let result = finish_stop(
        engine,
        config,
        id,
        snapshot,
        if force {
            StopMode::Force
        } else {
            StopMode::Normal
        },
    );
    if result.is_ok() {
        engine.maintenance.stopped(id);
    } else {
        let mut record = engine.storage.runtime(id);
        record.phase.clear();
        let _ = engine.storage.write_runtime(id, &record);
        let _ = engine.sample(config);
    }
    result.map(|()| stopped())
}
pub fn restart(engine: &Engine, config: &Config, id: &str) -> Result<Value> {
    let profile = get(config, id)?;
    if profile.source != "default" {
        storage::check_app_root(Path::new(&profile.root), &profile.app, true)?;
    }
    require(
        installation::resolve(config.sources.as_ref(), &profile.app).is_some(),
        "未检测到对应桌面应用，请重新检测。",
    )
    .map_err(|e| e.with_message_key("native.desktopAppMissing"))?;
    if profile.app != CHATGPT {
        // Claude and Antigravity can stay in the tray after their windows close.
        stop(engine, config, id, false)?;
        return start(engine, config, id);
    }
    let (snapshot, runtime) = state(engine, config, id)?;
    if dispatch_admin_lifecycle(engine, profile, &snapshot, &runtime, "restart")? {
        return Ok(crate::notice(
            "native.adminRestartRequested",
            "已提交 ChatGPT 管理员重启请求。",
        ));
    }
    require(
        app_processes(&snapshot, id).next().is_none() || request_close(&snapshot, id),
        "没有可正常关闭的窗口，可确认后使用强制结束。",
    )?;
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let (_, runtime) = state(engine, config, id)?;
        if runtime.capabilities.can_start {
            return start(engine, config, id);
        }
        require(
            Instant::now() < deadline,
            "实例仍在后台运行，请确认强制结束后再启动。",
        )?;
        thread::sleep(Duration::from_millis(400));
    }
}
pub fn appearance(engine: &Engine, config: &Config, id: &str) -> Result<Value> {
    engine.appearance.reset(id);
    let (snapshot, runtime) = state(engine, config, id)?;
    require(
        runtime.appearance_owned && runtime.main_pid.is_some(),
        "仅可重新应用由 MultiAWE 启动的独立实例外观。",
    )?;
    let main = snapshot
        .processes
        .iter()
        .find(|p| Some(p.pid) == runtime.main_pid)
        .unwrap();
    let helper_seen = snapshot
        .processes
        .iter()
        .any(|p| p.profile_id.as_deref() == Some(id) && p.role == "helper");
    let helper_alive = helper_seen || crate::helpers::appearance_alive(id);
    if !helper_alive {
        // The fresh sample above already requested a replacement through the supervisor.
        if let Some(error) = runtime.appearance_error {
            return Err(Error::new(error));
        }
    } else if helper_seen {
        launcher::appearance(
            &engine.executable,
            &engine.storage.data,
            id,
            main.pid,
            &main.created_at,
        )?;
    }
    Ok(crate::notice(
        "native.appearanceRequested",
        "已重新提交窗口外观应用请求。",
    ))
}
