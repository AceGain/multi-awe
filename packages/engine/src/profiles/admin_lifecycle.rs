use super::{alive, get};
use crate::{
    error::{Error, Result, require},
    models::{Installation, ProcessInfo, Profile, now},
    platform::windows::{installation, launcher, paths, process, window},
    storage::Storage,
};
use std::{
    collections::HashMap,
    path::Path,
    thread,
    time::{Duration, Instant},
};

pub(crate) fn chatgpt_admin_main<'a>(
    profile: &Profile,
    installation: &Installation,
    processes: &'a [ProcessInfo],
) -> Result<Option<&'a ProcessInfo>> {
    require(
        profile.app == crate::models::CHATGPT,
        "此入口仅适用于 ChatGPT 实例。",
    )?;
    let expected = (profile.source != "default").then(|| {
        Path::new(&profile.root)
            .join("desktop-data")
            .to_string_lossy()
            .into_owned()
    });
    let mut main = None;
    for candidate in processes
        .iter()
        .filter(|p| paths::same(&p.executable, &installation.path) && !p.command.is_empty())
    {
        if !main_command_matches(&candidate.command, expected.as_deref())
            || !alive(candidate.pid, &candidate.created_at)
            || !process::is_elevated(candidate.pid)?
            || !process::same_user(candidate.pid)?
        {
            continue;
        }
        require(
            main.is_none(),
            "发现多个匹配的 ChatGPT 主进程，已取消操作。",
        )?;
        main = Some(candidate);
    }
    Ok(main)
}

fn switches(args: &[String]) -> impl Iterator<Item = (&str, Option<&str>)> {
    args.iter()
        .skip(1)
        .take_while(|arg| arg.as_str() != "--")
        .filter_map(|arg| {
            let text = arg
                .strip_prefix("--")
                .or_else(|| arg.strip_prefix(['-', '/']))?;
            Some(match text.split_once('=') {
                Some((name, value)) => (name, Some(value)),
                None => (text, None),
            })
        })
}

fn main_command_matches(command: &str, expected_root: Option<&str>) -> bool {
    let args = crate::parse_windows_args(command);
    if switches(&args).any(|(name, _)| name.eq_ignore_ascii_case("type")) {
        return false;
    }
    let mut roots = switches(&args).filter(|(name, _)| name.eq_ignore_ascii_case("user-data-dir"));
    let matches_profile = match (expected_root, roots.next()) {
        (None, None) => true,
        (Some(expected), Some((_, Some(path)))) => paths::same(path, expected),
        _ => false,
    };
    matches_profile && roots.next().is_none()
}

pub(crate) fn chatgpt_admin_lifecycle(store: &Storage, id: &str, action: &str) -> Result<()> {
    let (force, restart) = match action {
        "stop" => (false, false),
        "force-stop" => (true, false),
        "restart" => (false, true),
        _ => return Err(Error::new("ChatGPT 管理员操作无效。")),
    };
    require(
        process::is_elevated(std::process::id())?,
        "ChatGPT 管理员操作需要 Windows 授权。",
    )?;
    let _lock = store.lock()?;
    let config = store.read()?;
    let profile = get(&config, id)?;
    let installation =
        installation::detect().ok_or_else(|| Error::new("未检测到已安装的 ChatGPT。"))?;
    let processes = process::scan()?;
    let main = chatgpt_admin_main(profile, &installation, &processes)?
        .ok_or_else(|| Error::new("未找到此实例仍在运行的 ChatGPT 管理员主进程。"))?;
    if restart && profile.source != "default" {
        crate::storage::check_app_root(Path::new(&profile.root), &profile.app, false)?;
    }
    let mut targets = vec![(main.pid, main.created_at.clone())];
    observe_descendants(&installation, &processes, &mut targets)?;

    if !force && request_close(main) {
        let grace = if restart { 12 } else { 3 };
        let deadline = Instant::now() + Duration::from_secs(grace);
        while targets.iter().any(|(pid, created)| alive(*pid, created)) {
            if Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(300));
            observe_descendants(&installation, &process::scan()?, &mut targets)?;
        }
    } else if restart && alive(main.pid, &main.created_at) {
        return Err(Error::new("没有可正常关闭的窗口，可确认后使用强制结束。"));
    }

    if restart {
        require(
            !targets.iter().any(|(pid, created)| alive(*pid, created)),
            "实例仍在后台运行，请确认强制结束后再启动。",
        )?;
        let executable = std::env::current_exe()?;
        let mut record = store.runtime(id);
        record.phase = "starting".into();
        record.requested_at = now();
        record.identities.clear();
        record.error = None;
        store.write_runtime(id, &record)?;
        let result = launcher::start_chatgpt(&installation, &executable, &store.data, profile);
        if let Err(error) = &result {
            record.phase = "error".into();
            record.error = Some(error.message.clone());
            store.write_runtime(id, &record)?;
        }
        return result;
    }
    // The main was recorded first. End it before its verified workers so it cannot respawn them.
    for (pid, created) in targets {
        process::terminate(pid, &created)?;
    }
    Ok(())
}

fn request_close(main: &ProcessInfo) -> bool {
    use crate::platform::windows::ffi::{OpenProcess, OwnedHandle, WaitForSingleObject};

    // Keep the verified process object alive while sending the window-close message.
    let handle = OwnedHandle(unsafe { OpenProcess(0x1000 | 0x100000, 0, main.pid) });
    !handle.0.is_null()
        && unsafe { process::ticks(handle.0) }
            .is_some_and(|(created, _)| created == main.creation_ticks)
        && unsafe { WaitForSingleObject(handle.0, 0) } == 258
        && window::control(main.pid, true) > 0
}

fn observe_descendants(
    installation: &Installation,
    processes: &[ProcessInfo],
    targets: &mut Vec<(u32, String)>,
) -> Result<()> {
    let codex = Path::new(&installation.path)
        .with_file_name("resources")
        .join("codex.exe");
    let installed_codex = codex.to_string_lossy();
    let mut observed: HashMap<_, _> = processes
        .iter()
        .filter(|p| {
            targets.iter().any(|(pid, created)| {
                p.pid == *pid && process::same_creation(&p.created_at, created)
            })
        })
        .map(|p| (p.pid, p.creation_ticks))
        .collect();
    // Follow only package workers of this tree. A worker may launch arbitrary external apps.
    let candidates: Vec<_> = processes
        .iter()
        .filter(|p| {
            paths::same(&p.executable, &installed_codex)
                || (paths::same(&p.executable, &installation.path)
                    && switches(&crate::parse_windows_args(&p.command))
                        .any(|(name, _)| name.eq_ignore_ascii_case("type")))
        })
        .collect();
    loop {
        let mut changed = false;
        for p in &candidates {
            if !observed.contains_key(&p.pid)
                && observed
                    .get(&p.parent_pid)
                    .is_some_and(|created| p.creation_ticks >= *created)
                && alive(p.pid, &p.created_at)
                && process::same_user(p.pid)?
            {
                targets.push((p.pid, p.created_at.clone()));
                observed.insert(p.pid, p.creation_ticks);
                changed = true;
            }
        }
        if !changed {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::main_command_matches;

    #[test]
    fn main_command_excludes_other_instance_roots_and_chromium_workers() {
        let isolated = r#"ChatGPT.exe "--user-data-dir=C:\Profiles\GPT B\desktop-data""#;
        let root = r"C:\Profiles\GPT B\desktop-data";
        assert!(main_command_matches("ChatGPT.exe", None));
        assert!(!main_command_matches(isolated, None));
        assert!(main_command_matches(isolated, Some(root)));
        assert!(!main_command_matches(
            isolated,
            Some(r"C:\Profiles\GPT C\desktop-data")
        ));
        assert!(!main_command_matches(
            &format!("{isolated} /TYPE=renderer"),
            Some(root)
        ));
        assert!(!main_command_matches(
            &format!(r"{isolated} /USER-DATA-DIR=C:\Elsewhere"),
            Some(root)
        ));
    }
}
