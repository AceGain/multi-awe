use crate::{
    error::{Error, Result, require},
    models::{Installation, ProcessInfo, Profile, Snapshot},
    platform::windows::{installation, paths},
    runtime,
};
use std::path::Path;

// Every operation below leaves foreground windows and existing processes alone.
pub(super) fn running_main<'a>(
    snapshot: &'a Snapshot,
    profile: &Profile,
    app: &Installation,
) -> Result<Option<&'a ProcessInfo>> {
    let state = snapshot
        .profiles
        .iter()
        .find(|p| p.id == profile.id)
        .ok_or_else(|| Error::new("找不到实例的运行状态。"))?;
    let owned = || {
        snapshot
            .processes
            .iter()
            .filter(|p| p.profile_id.as_deref() == Some(profile.id.as_str()) && p.role != "helper")
    };
    let ambiguous = snapshot.processes.iter().any(|p| {
        if p.profile_id.is_some()
            || !p
                .name
                .eq_ignore_ascii_case(installation::executable_name(&profile.app))
        {
            return false;
        }
        if p.command.is_empty() {
            return true;
        }
        let args = crate::parse_windows_args(&p.command);
        match runtime::user_data_arg(&args) {
            Some("") => true,
            Some(path) => {
                profile.source != "default"
                    && paths::same(
                        path,
                        &Path::new(&profile.root)
                            .join("desktop-data")
                            .to_string_lossy(),
                    )
            }
            None => profile.source == "default" || is_orphan_worker(p, snapshot),
        }
    });
    require(
        !ambiguous,
        "存在无法确认归属的桌面进程，本次未执行登录维护。",
    )?;
    match state.state.as_str() {
        "running" => {
            let mut mains = owned().filter(|p| p.role == "main");
            let main = mains.next().filter(|main| {
                Some(main.pid) == state.main_pid
                    && paths::same(&main.executable, &app.path)
                    && runtime::matches_main(main, profile, Some(app))
            });
            main.filter(|_| mains.next().is_none())
                .map(Some)
                .ok_or_else(|| Error::new("无法确认此实例的主进程，本次未执行登录维护。"))
        }
        "stopped" | "error" if state.main_pid.is_none() && owned().next().is_none() => Ok(None),
        _ => Err(Error::new("实例正在启动、停止或存在残留进程，请稍后重试。")),
    }
}

fn is_orphan_worker(worker: &ProcessInfo, snapshot: &Snapshot) -> bool {
    worker.command.contains("--type=")
        && !snapshot.processes.iter().any(|parent| {
            parent.pid == worker.parent_pid && parent.creation_ticks <= worker.creation_ticks
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture(source: &str) -> (Profile, Installation, Snapshot) {
        let profile = serde_json::from_value(json!({
            "id":"profile", "createdAt":"", "app":"antigravity", "name":"Test", "note":"",
            "source":source, "color":"#000000", "root":r"C:\Profiles\A",
            "proxy":{"mode":"direct","url":""}
        }))
        .unwrap();
        let app = Installation {
            path: r"C:\Program Files\Antigravity\Antigravity.exe".into(),
            family: String::new(),
            version: "test".into(),
        };
        let snapshot = serde_json::from_value(json!({
            "configRevision":0,"sampledAt":"","logicalProcessors":1,
            "profiles":[{"id":"profile","state":"stopped","visible":false,"appearanceOwned":false}],
            "processes":[]
        }))
        .unwrap();
        (profile, app, snapshot)
    }

    fn process(app: &Installation, command: &str) -> ProcessInfo {
        let mut p: ProcessInfo = serde_json::from_value(json!({
            "pid":12, "parentPid":7, "createdAt":"", "name":"Antigravity.exe",
            "role":"unassigned","visible":false
        }))
        .unwrap();
        p.executable = app.path.clone();
        p.command = command.into();
        p
    }

    #[test]
    fn source_running_requires_one_verified_main_and_a_consistent_state() {
        let (profile, app, mut snapshot) = fixture("default");
        assert!(running_main(&snapshot, &profile, &app).unwrap().is_none());
        snapshot.profiles[0].state = "running".into();
        snapshot.profiles[0].main_pid = Some(12);
        let mut main = process(&app, "Antigravity.exe");
        main.profile_id = Some(profile.id.clone());
        main.role = "main".into();
        snapshot.processes.push(main.clone());
        assert!(running_main(&snapshot, &profile, &app).unwrap().is_some());
        snapshot.processes[0].command.clear();
        assert!(running_main(&snapshot, &profile, &app).is_err());
        snapshot.processes[0] = main.clone();
        main.pid += 1;
        snapshot.processes.push(main);
        assert!(running_main(&snapshot, &profile, &app).is_err());
        snapshot.profiles[0].state = "stopping".into();
        assert!(running_main(&snapshot, &profile, &app).is_err());
    }

    #[test]
    fn stopped_profile_rejects_ambiguous_or_residual_processes() {
        let (profile, app, mut snapshot) = fixture("managed");
        let source_command = "Antigravity.exe";
        snapshot.processes.push(process(&app, source_command));
        assert!(
            running_main(&snapshot, &profile, &app).unwrap().is_none(),
            "unregistered source is distinct"
        );
        for command in [
            "",
            "Antigravity.exe --type=renderer",
            r"Antigravity.exe --user-data-dir=C:\Profiles\A\desktop-data",
        ] {
            snapshot.processes[0].command = command.into();
            assert!(
                running_main(&snapshot, &profile, &app).is_err(),
                "{command}"
            );
        }
        snapshot.processes[0].profile_id = Some(profile.id.clone());
        snapshot.processes[0].role = "child".into();
        assert!(running_main(&snapshot, &profile, &app).is_err());
        let (source, _, mut source_snapshot) = fixture("default");
        source_snapshot
            .processes
            .push(process(&app, source_command));
        assert!(running_main(&source_snapshot, &source, &app).is_err());
    }
}
