use crate::{
    error::{Error, Result, require},
    models::*,
    platform::windows::{ffi::*, icon, installation, launcher, process, window},
    profiles,
    storage::{self, Storage},
};
use std::{path::PathBuf, time::Duration};

pub use crate::upgrade::appearance_paused;

struct BackendGuard(Option<Identity>);
impl Drop for BackendGuard {
    fn drop(&mut self) {
        if let Some(identity) = &self.0 {
            let _ = process::terminate(identity.pid, &identity.created_at);
        }
    }
}
fn arg(args: &[String], name: &str) -> Result<String> {
    args.windows(2)
        .find(|p| p[0] == name)
        .map(|p| p[1].clone())
        .ok_or_else(|| Error::new(format!("缺少参数 {name}")))
}
pub fn dispatch(args: &[String]) -> Option<Result<()>> {
    if args.get(1).is_some_and(|arg| arg == "--chatgpt-admin") {
        Some(chatgpt_admin(args))
    } else if args.iter().any(|a| a == "--package-launch") {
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
    let result: Result<()> = (|| {
        let _lock = store.lock()?;
        let config = store.read()?;
        let profile = profiles::get(&config, &id)?;
        let mut run = store.runtime(&id);
        let reopen_target = if reopen {
            let pid = arg(args, "--pid")?
                .parse::<u32>()
                .map_err(|_| Error::new("实例进程 ID 无效。"))?;
            let created = arg(args, "--created")?;
            require(
                profile.source != "default" && ["running", "unknown"].contains(&run.phase.as_str()),
                "实例已退出或正在变更，无法重新打开窗口。",
            )?;
            let identity = run
                .identities
                .iter()
                .find(|identity| {
                    identity.pid == pid && process::same_creation(&identity.created_at, &created)
                })
                .ok_or_else(|| Error::new("无法确认进程归属，未重新打开窗口。"))?;
            require(profiles::alive(pid, &created), "实例进程已经变化，请刷新。")?;
            Some(identity.clone())
        } else {
            require(run.phase == "starting", "启动请求已失效。")?;
            None
        };
        storage::validate_root(profile, &config, &store.data, false)?;
        let installation = installation::for_app(&profile.app)
            .ok_or_else(|| Error::new("桌面应用安装状态已经变化。"))?;
        let executable = std::path::Path::new(&installation.path);
        let profile_root = std::path::Path::new(&profile.root);
        let use_alias = profile.app == "chatgpt" && args.iter().any(|a| a == "--chatgpt-use-alias");
        let alias = if use_alias {
            installation::chatgpt_alias()?
        } else {
            None
        };
        require(
            !reopen || !use_alias || alias.is_some(),
            "ChatGPT 的 Windows 执行别名已不可用，请重试。",
        )?;
        let mut command = if profile.app == "opencode" {
            installation::check_opencode_isolation(&installation)?;
            let mut command = launcher::hidden(executable);
            // Packaged Electron builds expose this internal isolation hook. It sets userData,
            // sessionData and all four XDG roots before acquiring the single-instance lock.
            for (key, _) in std::env::vars_os() {
                if key
                    .to_string_lossy()
                    .to_ascii_uppercase()
                    .starts_with("OPENCODE_")
                {
                    command.env_remove(key);
                }
            }
            command
                .env_remove("ELECTRON_RUN_AS_NODE")
                .env("OPENCODE_DESKTOP_TEST_ROOT", &profile.root)
                .env("USERPROFILE", &profile.root)
                .env("HOME", &profile.root)
                .env("OPENCODE_DESKTOP_DISABLE_PROTOCOL_REGISTRATION", "1")
                .arg(format!(
                    "--user-data-dir={}",
                    PathBuf::from(&profile.root).join("desktop").display()
                ));
            // Set XDG roots before service discovery. USERPROFILE also isolates the Windows
            // fallback when desktop initialization later clears XDG_STATE_HOME.
            for (key, directory) in [
                ("XDG_DATA_HOME", "data"),
                ("XDG_CONFIG_HOME", "config"),
                ("XDG_CACHE_HOME", "cache"),
                ("XDG_STATE_HOME", ".local/state"),
            ] {
                command.env(key, PathBuf::from(&profile.root).join(directory));
            }
            launcher::configure_proxy(&mut command, run.proxy.as_deref());
            command
        } else {
            launcher::chatgpt_command(
                alias.as_deref().unwrap_or(executable),
                executable,
                profile_root,
                run.proxy.as_deref(),
            )?
        };
        let backend_ready = if let Some(target) = &reopen_target {
            if target.role == "main" {
                // In a running Electron instance, the same userData directory routes this
                // launch to the existing process's second-instance activation handler.
                if args.iter().any(|arg| arg == "--codex-link") {
                    let link = arg(args, "--codex-link")?;
                    require(
                        profile.app == "chatgpt"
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
            require(
                profile.app == "opencode" && target.role == "child",
                "实例没有可恢复窗口的后台服务。",
            )?;
            let cli = PathBuf::from(&installation.path)
                .parent()
                .unwrap()
                .join("resources/opencode-cli.exe");
            let registered = storage::read_json::<serde_json::Value>(
                &PathBuf::from(&profile.root).join(".local/state/opencode/service.json"),
            )?;
            require(
                registered["pid"].as_u64() == Some(target.pid as u64)
                    && registered["url"]
                        .as_str()
                        .and_then(|url| url::Url::parse(url).ok())
                        .is_some_and(|url| {
                            url.scheme() == "http"
                                && url.host_str() == Some("127.0.0.1")
                                && url.port().is_some()
                        })
                    && process::scan()?.iter().any(|process| {
                        process.pid == target.pid
                            && process::same_creation(&process.created_at, &target.created_at)
                            && crate::platform::windows::paths::same(
                                &process.executable,
                                &cli.to_string_lossy(),
                            )
                    }),
                "无法确认 OpenCode 独立后台归属，未重新打开窗口。",
            )?;
            Some(target.clone())
        } else {
            None
        };
        let mut backend_guard = BackendGuard(None);
        let mut backend_identity = None;
        if profile.app == "opencode" && backend_ready.is_none() {
            // Desktop-managed services use a fixed port. Prestart this profile's service on
            // an ephemeral port so the desktop discovers it through its isolated registry.
            let cli = PathBuf::from(&installation.path)
                .parent()
                .unwrap()
                .join("resources/opencode-cli.exe");
            let mut backend = launcher::hidden(&cli);
            for (key, value) in command.get_envs() {
                if let Some(value) = value {
                    backend.env(key, value);
                } else {
                    backend.env_remove(key);
                }
            }
            let mut child = backend
                .current_dir(&profile.root)
                .args([
                    "serve",
                    "--service",
                    "--hostname",
                    "127.0.0.1",
                    "--port",
                    "0",
                ])
                .spawn()?;
            let pid = child.id();
            let created = unsafe {
                let handle = OwnedHandle(OpenProcess(0x1000, 0, pid));
                process::ticks(handle.0)
                    .map(|(ticks, _)| process::created_at(ticks))
                    .ok_or_else(|| Error::new("无法确认 OpenCode 后台进程身份。"))?
            };
            let identity = Identity {
                pid,
                created_at: created,
                role: "child".into(),
            };
            backend_guard.0 = Some(identity.clone());
            // Persist ownership before waiting, including the failure path.
            run.identities = vec![identity.clone()];
            store.write_runtime(&id, &run)?;
            let registration =
                PathBuf::from(&profile.root).join(".local/state/opencode/service.json");
            let deadline = std::time::Instant::now() + Duration::from_secs(25);
            loop {
                if let Ok(value) = storage::read_json::<serde_json::Value>(&registration)
                    && value["pid"].as_u64() == Some(pid as u64)
                    && value["url"].as_str().is_some()
                {
                    break;
                }
                if child.try_wait()?.is_some() || std::time::Instant::now() >= deadline {
                    let _ = process::terminate(pid, &identity.created_at);
                    return Err(Error::new("OpenCode 独立后台未能启动，请检查本地日志。"));
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            backend_identity = Some(identity);
        }
        let spawned = command.spawn().or_else(|error| {
            use windows_sys::Win32::Foundation::{
                ERROR_CANT_ACCESS_FILE, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND,
            };
            let alias_unavailable = matches!(
                error.raw_os_error().map(|code| code as u32),
                Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND | ERROR_CANT_ACCESS_FILE)
            );
            if alias.is_some() && alias_unavailable {
                let _ = crate::logging::write(
                    &store.data,
                    Some(&id),
                    "chatgptLaunchFallback",
                    &format!("执行别名不可用，改用已安装的 ChatGPT：{error}"),
                );
                return Ok(launcher::chatgpt_command(
                    executable,
                    executable,
                    profile_root,
                    run.proxy.as_deref(),
                )?
                .spawn()?);
            }
            Err(Error::from(error))
        });
        let child = match spawned {
            Ok(child) => child,
            Err(error) => {
                if let Some(identity) = backend_identity {
                    let _ = process::terminate(identity.pid, &identity.created_at);
                }
                return Err(Error::new(format!(
                    "无法启动桌面应用 {}：{error}",
                    installation.path
                )));
            }
        };
        let pid = child.id();
        let created = unsafe {
            let handle = OwnedHandle(OpenProcess(0x1000, 0, pid));
            process::ticks(handle.0)
                .map(|(ticks, _)| process::created_at(ticks))
                .ok_or_else(|| Error::new("无法确认启动进程身份。"))?
        };
        run.phase = "running".into();
        run.identities = vec![Identity {
            pid,
            created_at: created.clone(),
            role: "main".into(),
        }];
        if let Some(identity) = backend_ready.or(backend_identity) {
            run.identities.push(identity);
        }
        store.write_runtime(&id, &run)?;
        // An appearance failure must not turn a successfully started application into a launch failure.
        backend_guard.0 = None;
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
        let mut record = store.runtime(&id);
        record.phase = "error".into();
        record.error = Some(error.message.clone());
        let _ = store.write_runtime(&id, &record);
        let _ = crate::logging::write(&store.data, Some(&id), "launchError", &error.message);
    }
    result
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
    let mut appearance = window::Appearance::default();
    while profiles::alive(pid, &created) {
        let result: Result<()> = (|| {
            let config = store.read()?;
            let profile = profiles::get(&config, &id)?;
            let install = installation::for_app(&profile.app)
                .ok_or_else(|| Error::new("桌面应用安装不可用。"))?;
            let icon = icon::ensure(&store.data, profile, &install)?;
            appearance.apply(pid, profile, &icon, &std::env::current_exe()?)
        })();
        let error = result.err().map(|e: Error| e.message);
        let _ = storage::write_json(
            &store.data.join(format!("runtime/{id}.appearance.json")),
            &serde_json::json!({"error":error,"time":now()}),
            None,
        );
        std::thread::sleep(Duration::from_secs(2));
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
