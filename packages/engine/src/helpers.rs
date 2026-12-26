use crate::{
    error::{Error, Result, require},
    models::*,
    platform::windows::{ffi::*, icon, installation, launcher, process, window},
    profiles,
    storage::{self, Storage},
};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

pub use crate::upgrade::appearance_paused;

fn arg(args: &[String], name: &str) -> Result<String> {
    args.windows(2)
        .find(|p| p[0] == name)
        .map(|p| p[1].clone())
        .ok_or_else(|| Error::new(format!("缺少参数 {name}")))
}
pub fn dispatch(args: &[String]) -> Option<Result<()>> {
    if args.get(1).is_some_and(|arg| arg == "--chatgpt-admin") {
        Some(chatgpt_admin(args))
    } else if args
        .iter()
        .any(|a| a == "--package-launch" || a == "--isolated-launch")
    {
        Some(launch(args, false))
    } else if args.iter().any(|a| a == "--package-reopen") {
        Some(launch(args, true))
    } else if args.iter().any(|a| a == "--appearance-helper") {
        Some(watch(args))
    } else if args.iter().any(|a| a == "--io-sampling-helper") {
        Some(crate::platform::windows::io::helper(args))
    } else {
        crate::upgrade::dispatch(args)
    }
}

/// A named mutex is held for the lifetime of each appearance helper. This also
/// works when the helper is elevated and its command line cannot be inspected
/// by the unelevated manager.
pub fn appearance_alive(id: &str) -> bool {
    let name = wide(format!("{}.{id}", crate::identity::APPEARANCE_MUTEX_PREFIX));
    unsafe {
        let mutex = OpenMutexW(0x0010_0000, 0, name.as_ptr());
        if mutex.is_null() {
            false
        } else {
            drop(OwnedHandle(mutex));
            true
        }
    }
}

fn chatgpt_admin(args: &[String]) -> Result<()> {
    let action = arg(args, "--chatgpt-admin")?;
    let data = PathBuf::from(arg(args, "--data-dir")?);
    let id = arg(args, "--profile")?;
    require(uuid::Uuid::parse_str(&id).is_ok(), "实例 ID 无效。")?;
    require(
        matches!(action.as_str(), "focus" | "stop" | "force-stop" | "restart"),
        "ChatGPT 管理员操作无效。",
    )?;
    require(
        process::is_elevated(std::process::id())?,
        "ChatGPT 助手需要 Windows 管理员授权。",
    )?;
    require(
        process::current_user_sid()? == arg(args, "--user")?,
        "请使用当前 Windows 用户确认管理员授权。",
    )?;
    let store = Storage::new(data)?;
    let result = match action.as_str() {
        "focus" => profiles::chatgpt_admin_focus(&store, &id),
        action => profiles::chatgpt_admin_lifecycle(&store, &id, action),
    };
    if let Err(error) = &result {
        let _ = crate::logging::write(&store.data, Some(&id), "chatgptAdmin", &error.message);
    }
    result
}

fn launch(args: &[String], reopen: bool) -> Result<()> {
    let data = PathBuf::from(arg(args, "--data-dir")?);
    let id = arg(args, "--profile")?;
    require(uuid::Uuid::parse_str(&id).is_ok(), "实例 ID 无效。")?;
    let store = Storage::new(data)?;
    let ticket = args
        .windows(2)
        .find(|a| a[0] == "--maintenance-request")
        .map(|a| a[1].as_str());
    if let Some(token) = ticket {
        require(uuid::Uuid::parse_str(token).is_ok(), "维护启动编号无效。")?;
    }
    let result: Result<()> = (|| {
        let _lock = store.lock()?;
        let config = store.read()?;
        let profile = profiles::get(&config, &id)?;
        let source = profile.source == "default";
        let mut run = store.runtime(&id);
        if reopen {
            require(!source, "此入口仅适用于独立实例。")?;
            let pid = arg(args, "--pid")?
                .parse::<u32>()
                .map_err(|_| Error::new("实例进程 ID 无效。"))?;
            let created = arg(args, "--created")?;
            require(
                ["running", "unknown"].contains(&run.phase.as_str()),
                "实例已退出或正在变更，无法重新打开窗口。",
            )?;
            require(
                run.identities.iter().any(|identity| {
                    identity.role == "main"
                        && identity.pid == pid
                        && process::same_creation(&identity.created_at, &created)
                }),
                "无法确认主进程归属，未重新打开窗口。",
            )?;
            require(profiles::alive(pid, &created), "实例进程已经变化，请刷新。")?;
        } else {
            require(
                run.phase == "starting" && run.maintenance_request.as_deref() == ticket,
                "启动请求已失效。",
            )?;
            if ticket.is_some() {
                require(
                    crate::session_maintenance::busy(&store, &id)?,
                    "维护已结束，取消启动。",
                )?;
            }
        }
        if !source {
            let root = storage::validate_root(profile, &config, &store.data, false)?;
            storage::check_app_root(&root, &profile.app, false)?;
        }
        let installation = installation::resolve(config.sources.as_ref(), &profile.app)
            .ok_or_else(|| Error::new("桌面应用安装状态已经变化。"))?;
        let executable = std::path::Path::new(&installation.path);
        let profile_root = std::path::Path::new(&profile.root);
        let use_chatgpt_alias =
            profile.app == CHATGPT && args.iter().any(|a| a == "--chatgpt-use-alias");
        let use_claude_alias =
            profile.app == CLAUDE && args.iter().any(|a| a == "--claude-use-alias");
        let alias = if profile.app == CLAUDE && installation.family == installation::CLAUDE_FAMILY {
            if !source {
                launcher::check_claude_isolation(&installation)?;
            }
            if !source || use_claude_alias {
                installation::claude_alias()?
            } else {
                None
            }
        } else if use_chatgpt_alias {
            installation::chatgpt_alias()?
        } else {
            None
        };
        let launch_in_package = || {
            launcher::launch_in_package(
                &installation,
                &std::env::current_exe()?,
                &store.data,
                &id,
                ticket,
            )
        };
        if source && (use_chatgpt_alias || use_claude_alias) && alias.is_none() {
            return launch_in_package();
        }
        require(
            !reopen || !use_chatgpt_alias || alias.is_some(),
            "ChatGPT 的 Windows 执行别名已不可用，请重试。",
        )?;
        let app_command = |program: &std::path::Path| {
            let proxy = run.proxy.as_deref();
            if source {
                if ticket.is_some() && profile.proxy.mode == "system" && proxy.is_none() {
                    return launcher::source_electron_command(program, executable, &profile.app);
                }
                return launcher::source_command(program, executable, &profile.app, proxy);
            }
            match profile.app.as_str() {
                CLAUDE => launcher::claude_command(program, executable, profile_root, proxy),
                ANTIGRAVITY => launcher::antigravity_command(executable, profile_root, proxy),
                CHATGPT => launcher::chatgpt_command(program, executable, profile_root, proxy),
                _ => Err(Error::new("不支持此桌面应用。")),
            }
        };
        let mut command = app_command(alias.as_deref().unwrap_or(executable))?;
        if reopen {
            // In a running Electron instance, the same userData directory routes this
            // launch to the existing process's second-instance activation handler.
            if args.iter().any(|arg| arg == "--codex-link") {
                let link = arg(args, "--codex-link")?;
                require(
                    profile.app == CHATGPT
                        && link.strip_prefix("codex://threads/").is_some_and(|thread| {
                            thread == "new" || uuid::Uuid::parse_str(thread).is_ok()
                        }),
                    "会话链接无效。",
                )?;
                command.arg(link);
            }
            command.spawn()?;
            return Ok(());
        }
        let child = match command.spawn() {
            Ok(child) => child,
            Err(error) if alias.is_some() && unavailable_alias(&error) => {
                if source {
                    return launch_in_package();
                }
                let _ = crate::logging::write(
                    &store.data,
                    Some(&id),
                    &format!("{}LaunchFallback", profile.app),
                    &format!("执行别名不可用，改用已安装的桌面应用：{error}"),
                );
                app_command(executable)?.spawn()?
            }
            Err(error) => {
                return Err(Error::new(format!(
                    "无法启动桌面应用 {}：{error}",
                    installation.path
                )));
            }
        };
        let pid = child.id();
        let created = unsafe {
            use std::os::windows::io::AsRawHandle;
            process::ticks(child.as_raw_handle())
                .map(|(ticks, _)| process::created_at(ticks))
                .ok_or_else(|| Error::new("无法确认启动进程身份。"))?
        };
        run.phase = "running".into();
        run.identities = vec![Identity {
            pid,
            created_at: created.clone(),
            role: "main".into(),
        }];
        run.launched_main = ticket.and_then(|_| run.identities.first().cloned());
        store.write_runtime(&id, &run)?;
        if source {
            return Ok(());
        }
        // An appearance failure must not turn a successfully started application into a launch failure.
        if let Err(error) =
            launcher::appearance(&std::env::current_exe()?, &store.data, &id, pid, &created)
        {
            let _ =
                crate::logging::write(&store.data, Some(&id), "appearanceError", &error.message);
        }
        Ok(())
    })();
    if let Err(error) = &result {
        if reopen {
            let _ = crate::logging::write(&store.data, Some(&id), "focusError", &error.message);
            return result;
        }
        let _lock = store.lock()?;
        let mut record = store.runtime(&id);
        if record.maintenance_request.as_deref() != ticket || record.phase != "starting" {
            return result;
        }
        record.phase = "error".into();
        record.error = Some(error.message.clone());
        let _ = store.write_runtime(&id, &record);
        let _ = crate::logging::write(&store.data, Some(&id), "launchError", &error.message);
    }
    result
}

fn unavailable_alias(error: &std::io::Error) -> bool {
    use windows_sys::Win32::Foundation::{
        ERROR_CANT_ACCESS_FILE, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND,
    };
    matches!(
        error.raw_os_error().map(|code| code as u32),
        Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND | ERROR_CANT_ACCESS_FILE)
    )
}

fn watch(args: &[String]) -> Result<()> {
    let store = Storage::new(PathBuf::from(arg(args, "--data-dir")?))?;
    let id = arg(args, "--profile")?;
    require(uuid::Uuid::parse_str(&id).is_ok(), "实例 ID 无效。")?;
    let pid = arg(args, "--pid")?
        .parse::<u32>()
        .map_err(|_| Error::new("PID 无效。"))?;
    let created = arg(args, "--created")?;
    let mutex = unsafe {
        OwnedHandle(CreateMutexW(
            std::ptr::null(),
            0,
            wide(format!("{}.{id}", crate::identity::APPEARANCE_MUTEX_PREFIX)).as_ptr(),
        ))
    };
    require(!mutex.0.is_null(), "无法创建外观助手锁。")?;
    // A recently stopped instance's helper can take one poll interval to release this mutex.
    // Give the replacement helper time to take over instead of leaving a reopened app unlabeled.
    let code = unsafe { WaitForSingleObject(mutex.0, 5000) };
    if code != 0 && code != 0x80 {
        return Ok(());
    }
    if let Some(process) = profiles::live_process(pid, &created) {
        let events = window::AppearanceEvents::new(pid, process);
        let exe = std::env::current_exe()?;
        let mut appearance = window::Appearance::default();
        let mut target = None;
        let mut refresh = Instant::now();
        while events.wait_until(refresh) {
            // Window creation and tray reopens use the cached profile immediately.
            // Keep config reads, heartbeat writes and missed-event recovery periodic.
            let periodic = Instant::now() >= refresh;
            let result: Result<()> = (|| {
                if periodic {
                    target = None;
                    let config = store.read()?;
                    let profile = profiles::get(&config, &id)?;
                    let icon = icon::ensure(&store.data, profile)?;
                    target = Some((profile.clone(), icon));
                }
                if let Some((profile, icon)) = &target {
                    appearance.apply(pid, profile, icon, &exe)?;
                }
                Ok(())
            })();
            if periodic {
                let error = result.err().map(|e| e.message);
                let _ = storage::write_json(
                    &store.data.join(format!("runtime/{id}.appearance.json")),
                    &serde_json::json!({"error":error,"time":now()}),
                    None,
                );
                refresh = Instant::now() + Duration::from_secs(2);
            }
        }
    }
    unsafe {
        ReleaseMutex(mutex.0);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_alive_tracks_the_helper_mutex() {
        let id = uuid::Uuid::new_v4().to_string();
        let name = wide(format!("{}.{id}", crate::identity::APPEARANCE_MUTEX_PREFIX));
        let mutex = unsafe { OwnedHandle(CreateMutexW(std::ptr::null(), 1, name.as_ptr())) };
        assert!(!mutex.0.is_null());
        assert!(appearance_alive(&id));
        unsafe {
            ReleaseMutex(mutex.0);
        }
        drop(mutex);
        assert!(!appearance_alive(&id));
    }
}
