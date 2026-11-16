use crate::{
    error::{Error, Result, require},
    models::*,
    platform::windows::{ffi::*, icon, installation, launcher, process, window},
    profiles,
    storage::{self, Storage},
};
use std::{path::PathBuf, time::Duration};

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
    if args.iter().any(|a| a == "--package-launch") {
        Some(launch(args))
    } else if args.iter().any(|a| a == "--appearance-helper") {
        Some(watch(args))
    } else if args.iter().any(|a| a == "--io-sampling-helper") {
        Some(crate::platform::windows::io::helper(args))
    } else {
        crate::upgrade::dispatch(args)
    }
}
fn launch(args: &[String]) -> Result<()> {
    let data = PathBuf::from(arg(args, "--data-dir")?);
    let id = arg(args, "--profile")?;
    require(uuid::Uuid::parse_str(&id).is_ok(), "实例 ID 无效。")?;
    let store = Storage::new(data)?;
    let result: Result<()> = (|| {
        let _lock = store.lock()?;
        let config = store.read()?;
        let profile = profiles::get(&config, &id)?;
        let mut run = store.runtime(&id);
        require(run.phase == "starting", "启动请求已失效。")?;
        storage::validate_root(profile, &config, &store.data, false)?;
        let installation = installation::for_app(&profile.app)
            .ok_or_else(|| Error::new("桌面应用安装状态已经变化。"))?;
        let mut command = launcher::hidden(std::path::Path::new(&installation.path));
        if profile.app == "opencode" {
            installation::check_opencode_isolation(&installation)?;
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
        } else {
            command
                .current_dir(std::path::Path::new(&installation.path).parent().unwrap())
                .arg(format!(
                    "--user-data-dir={}",
                    std::path::Path::new(&profile.root)
                        .join("desktop-data")
                        .display()
                ))
                .env(
                    "CODEX_HOME",
                    std::path::Path::new(&profile.root).join("codex-home"),
                )
                .env(
                    "CODEX_ELECTRON_USER_DATA_PATH",
                    std::path::Path::new(&profile.root).join("desktop-data"),
                );
        }
        for key in [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "http_proxy",
            "https_proxy",
            "all_proxy",
            "no_proxy",
        ] {
            command.env_remove(key);
        }
        if let Some(proxy) = &run.proxy {
            command.arg(format!("--proxy-server={proxy}"));
            for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
                command.env(key, proxy);
            }
            command.env("NO_PROXY", "localhost,127.0.0.1,::1");
        } else {
            command.arg("--no-proxy-server");
        }
        let mut backend_guard = BackendGuard(None);
        let mut backend_identity = None;
        if profile.app == "opencode" {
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
        let child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                if let Some(identity) = backend_identity {
                    let _ = process::terminate(identity.pid, &identity.created_at);
                }
                return Err(error.into());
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
        if let Some(identity) = backend_identity {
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
