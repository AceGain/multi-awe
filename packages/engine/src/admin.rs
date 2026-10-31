//! User-approved ChatGPT startup via the ordinary Windows elevation prompt.
use crate::{
    error::{Error, Result, require},
    models::{Identity, Installation, Profile, RuntimeRecord},
    platform::windows::{installation, launcher, paths, process},
    profiles,
    storage::{self, Storage},
};
use std::{
    os::windows::io::{AsHandle, AsRawHandle},
    path::Path,
    process::Command,
};

pub(crate) fn chatgpt_command(
    installation: &Installation,
    profile: &Profile,
    run: &RuntimeRecord,
) -> Result<Command> {
    let executable = Path::new(&installation.path);
    let mut command = launcher::hidden(executable);
    command
        .current_dir(
            executable
                .parent()
                .ok_or_else(|| Error::new("ChatGPT 安装路径无效。"))?,
        )
        // Keep the token the user authorized instead of letting Chromium relaunch unelevated.
        .arg("--do-not-de-elevate")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env_remove("NODE_OPTIONS");
    if profile.source == "default" {
        command.env("CODEX_HOME", paths::source_codex_home()?);
        // Direct elevation can run outside the MSIX context that redirects AppData.
        if let Some(desktop) =
            paths::source_chatgpt_desktop_override().or_else(paths::source_chatgpt_desktop)
        {
            command.env("CODEX_ELECTRON_USER_DATA_PATH", desktop);
        } else {
            command.env_remove("CODEX_ELECTRON_USER_DATA_PATH");
        }
    } else {
        let root = Path::new(&profile.root);
        let desktop = root.join("desktop-data");
        command
            .arg(format!("--user-data-dir={}", desktop.display()))
            .env("CODEX_HOME", root.join("codex-home"))
            .env("CODEX_ELECTRON_USER_DATA_PATH", desktop);
        launcher::configure_proxy(&mut command, run.proxy.as_deref());
    }
    Ok(command)
}

pub(crate) fn launch(store: &Storage, id: &str, restart: bool) -> Result<()> {
    let _lock = store.lock()?;
    let config = store.read()?;
    let profile = profiles::get(&config, id)?;
    require(
        profile.app == "chatgpt",
        "管理员启动仅适用于 ChatGPT 实例。",
    )?;
    let mut run = store.runtime(id);
    require(run.phase == "starting", "启动请求已失效。")?;
    let result = (|| {
        if restart {
            run.proxy = if profile.source == "default" {
                None
            } else {
                crate::proxy::resolve(&profile.proxy)?
            };
            run.applied_proxy = (profile.source != "default").then(|| profile.proxy.clone());
            run.appearance_owned = profile.source != "default";
        }
        launch_instance(store, &config, profile, &mut run)
    })();
    if let Err(error) = result {
        run.phase = "error".into();
        run.error = Some(error.message.clone());
        let _ = store.write_runtime(id, &run);
        return Err(error);
    }
    Ok(())
}

fn launch_instance(
    store: &Storage,
    config: &crate::models::Config,
    profile: &Profile,
    run: &mut RuntimeRecord,
) -> Result<()> {
    let manager = std::env::current_exe()?;
    if profile.source != "default" {
        storage::validate_root(profile, config, &store.data, false)?;
        storage::initialize_app_root(&profile.app, Path::new(&profile.root), false)?;
    }
    let installed =
        installation::detect().ok_or_else(|| Error::new("找不到官方 ChatGPT 安装。"))?;
    let mut child = chatgpt_command(&installed, profile, run)?.spawn()?;
    let pid = child.id();
    let register = (|| -> Result<String> {
        require(
            process::is_elevated(pid)?,
            "Windows 未授予 ChatGPT 进程管理员权限。",
        )?;
        require(
            process::same_user(pid)?,
            "ChatGPT 使用了其他 Windows 账户。",
        )?;
        require(
            installation::is_chatgpt_process(child.as_handle(), &installed),
            "无法确认 ChatGPT 的官方应用包身份。",
        )?;
        let created = unsafe { process::ticks(child.as_raw_handle()) }
            .map(|(ticks, _)| process::created_at(ticks))
            .ok_or_else(|| Error::new("无法确认启动进程身份。"))?;
        run.phase = "running".into();
        run.identities = vec![Identity {
            pid,
            created_at: created.clone(),
            role: "main".into(),
        }];
        store.write_runtime(&profile.id, run)?;
        Ok(created)
    })();
    let created = match register {
        Ok(created) => created,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            run.identities.clear();
            return Err(error);
        }
    };
    if profile.source != "default"
        && let Err(error) = launcher::appearance(&manager, &store.data, &profile.id, pid, &created)
    {
        let _ = crate::logging::write(
            &store.data,
            Some(&profile.id),
            "appearanceError",
            &error.message,
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ProfileInput;
    use std::ffi::OsStr;

    #[test]
    fn chatgpt_admin_command_keeps_profile_isolation_and_proxy() {
        let installation = Installation {
            family: installation::FAMILY.into(),
            path: r"C:\Program Files\WindowsApps\OpenAI.Codex\app\ChatGPT.exe".into(),
            version: "1.0".into(),
        };
        let profile = Profile {
            id: String::new(),
            created_at: String::new(),
            input: ProfileInput {
                app: "chatgpt".into(),
                source: "managed".into(),
                root: r"C:\Profiles\测试 B".into(),
                name: String::new(),
                note: String::new(),
                color: String::new(),
                proxy: crate::models::ProxyConfig {
                    mode: "direct".into(),
                    url: String::new(),
                },
            },
        };
        let run = RuntimeRecord {
            proxy: Some("http://127.0.0.1:7890".into()),
            ..Default::default()
        };
        let command = chatgpt_command(&installation, &profile, &run).unwrap();
        assert_eq!(command.get_program(), OsStr::new(&installation.path));
        assert!(command.get_args().any(|arg| arg == "--do-not-de-elevate"));
        assert!(
            command
                .get_args()
                .any(|arg| arg == r"--user-data-dir=C:\Profiles\测试 B\desktop-data")
        );
        assert!(
            command
                .get_args()
                .any(|arg| arg == "--proxy-server=http://127.0.0.1:7890")
        );
        assert!(command.get_envs().any(|(key, value)| {
            key == "CODEX_HOME" && value == Some(OsStr::new(r"C:\Profiles\测试 B\codex-home"))
        }));
    }
}
