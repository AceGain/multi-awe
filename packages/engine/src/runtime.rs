use crate::{
    error::Result,
    models::*,
    platform::windows::{installation, launcher, paths, process},
    storage::Storage,
};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

fn isolated_user_data(profile: &Profile) -> PathBuf {
    Path::new(&profile.root).join("desktop-data")
}

fn has_user_data(process: &ProcessInfo, directory: &Path) -> bool {
    let expected = format!("--user-data-dir={}", directory.display());
    crate::parse_windows_args(&process.command)
        .iter()
        .any(|arg| paths::same(arg, &expected))
}

fn is_chatgpt_main(process: &ProcessInfo) -> bool {
    process.name.eq_ignore_ascii_case("ChatGPT.exe") && !process.command.contains("--type=")
}

fn is_source_chatgpt(
    process: &ProcessInfo,
    installation: &Installation,
    profiles: &[Profile],
    isolated_pids: &HashSet<u32>,
) -> bool {
    is_chatgpt_main(process)
        && paths::same(&process.executable, &installation.path)
        && !isolated_pids.contains(&process.pid)
        && !profiles
            .iter()
            .any(|profile| has_user_data(process, &isolated_user_data(profile)))
}

/// Running profiles and the process IDs of source-instance ChatGPT processes.
pub struct TrayProfiles {
    pub profiles: Vec<(Profile, u32)>,
    pub source_pids: HashSet<u32>,
}

/// Read only the process ownership needed by the independent tray process.
pub fn tray_profiles(storage: &Storage) -> Result<Vec<Profile>> {
    Ok(tray_profiles_with_pids(storage)?
        .profiles
        .into_iter()
        .map(|(profile, _)| profile)
        .collect())
}

/// Read independent profiles, their ChatGPT main processes, and source PIDs.
///
/// The companion tray uses the process IDs to reconcile the native ChatGPT
/// tray icon with its per-instance replacement. Keeping the process matching
/// here ensures the companion and the manager use the same ownership rules.
pub fn tray_profiles_with_pids(storage: &Storage) -> Result<TrayProfiles> {
    let config = storage.read()?;
    let mut profiles = config.profiles;
    profiles.retain(|profile| profile.source != "default");
    let profiles_config = profiles.clone();
    let processes = process::scan_named(&["ChatGPT.exe"])?;
    let profiles: Vec<(Profile, u32)> = profiles
        .into_iter()
        .filter_map(|profile| {
            let record = storage.runtime(&profile.id);
            let directory = isolated_user_data(&profile);
            processes
                .iter()
                .find(|main| {
                    is_chatgpt_main(main)
                        && (has_user_data(main, &directory)
                            || main.command.is_empty()
                                && record.identities.iter().any(|identity| {
                                    identity.role == "main"
                                        && identity.pid == main.pid
                                        && process::same_creation(
                                            &main.created_at,
                                            &identity.created_at,
                                        )
                                }))
                })
                .map(|main| (profile, main.pid))
        })
        .collect();
    let isolated_pids = profiles.iter().map(|(_, pid)| *pid).collect::<HashSet<_>>();
    let source_pids = installation::detect()
        .map(|installation| {
            processes
                .iter()
                .filter(|process| {
                    is_source_chatgpt(process, &installation, &profiles_config, &isolated_pids)
                })
                .map(|process| process.pid)
                .collect()
        })
        .unwrap_or_default();
    Ok(TrayProfiles {
        profiles,
        source_pids,
    })
}

pub(crate) fn sample(
    storage: &Storage,
    config: &Config,
    exe: &Path,
    previous: Option<&Snapshot>,
    io: &crate::platform::windows::io::IoSampler,
    appearance: &crate::appearance::Supervisor,
) -> Result<Snapshot> {
    let mut processes = process::scan()?;
    let mut excluded: HashSet<u32> = processes
        .iter()
        .filter(|p| {
            paths::same(&p.executable, &exe.to_string_lossy())
                && !p.command.contains("--appearance-helper")
        })
        .map(|p| p.pid)
        .collect();
    for _ in 0..30 {
        let mut changed = false;
        for p in &processes {
            if excluded.contains(&p.parent_pid)
                && !p.name.eq_ignore_ascii_case("ChatGPT.exe")
                && !p.command.contains("--appearance-helper")
                && excluded.insert(p.pid)
            {
                changed = true
            }
        }
        if !changed {
            break;
        }
    }
    let mut owners: HashMap<u32, (String, String)> = HashMap::new();
    let mut records = HashMap::new();
    for profile in &config.profiles {
        let record = storage.runtime(&profile.id);
        let installation = installation::detect();
        let user_data = isolated_user_data(profile);
        for p in &processes {
            if p.name.eq_ignore_ascii_case("ChatGPT.exe")
                && !p.command.is_empty()
                && !p.command.contains("--type=")
            {
                let matched = if profile.source == "default" {
                    installation
                        .as_ref()
                        .is_some_and(|i| paths::same(&p.executable, &i.path))
                        && !p.command.contains("--user-data-dir")
                } else {
                    has_user_data(p, &user_data)
                };
                if matched {
                    owners.insert(p.pid, (profile.id.clone(), "main".into()));
                }
            }
            if paths::same(&p.executable, &exe.to_string_lossy())
                && p.command.contains("--appearance-helper")
                && super::parse_windows_args(&p.command)
                    .windows(2)
                    .any(|args| args == ["--profile", profile.id.as_str()])
            {
                excluded.remove(&p.pid);
                owners.insert(p.pid, (profile.id.clone(), "helper".into()));
            }
        }
        for identity in &record.identities {
            if let Some(p) = processes.iter().find(|p| {
                p.pid == identity.pid && process::same_creation(&p.created_at, &identity.created_at)
            }) {
                owners
                    .entry(p.pid)
                    .or_insert((profile.id.clone(), identity.role.clone()));
            }
        }
        records.insert(profile.id.clone(), record);
    }
    let by_pid: HashMap<_, _> = processes.iter().map(|p| (p.pid, p)).collect();
    for _ in 0..30 {
        let mut changed = false;
        for p in &processes {
            if excluded.contains(&p.pid) || owners.contains_key(&p.pid) {
                continue;
            }
            if let Some((id, role)) = owners.get(&p.parent_pid).cloned()
                && role != "helper"
                && by_pid
                    .get(&p.parent_pid)
                    .is_some_and(|parent| parent.creation_ticks <= p.creation_ticks)
            {
                owners.insert(p.pid, (id, "child".into()));
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    processes.retain(|p| {
        !excluded.contains(&p.pid)
            && (owners.contains_key(&p.pid)
                || p.name.eq_ignore_ascii_case("ChatGPT.exe")
                || p.name.eq_ignore_ascii_case("codex.exe"))
    });
    let sampled_at = now();
    let elapsed = previous
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s.sampled_at).ok())
        .map(|t| {
            (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_milliseconds() as f64 / 1000.0
        })
        .unwrap_or(0.0);
    let cores = std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(1);
    for p in &mut processes {
        if let Some((id, role)) = owners.get(&p.pid) {
            p.profile_id = Some(id.clone());
            p.role = if p.name.eq_ignore_ascii_case("codex.exe") {
                "codex".into()
            } else {
                role.clone()
            };
        }
        p.cpu = cpu_usage(p, previous, elapsed, cores);
    }
    let appearance_paused = crate::upgrade::appearance_paused(&storage.data);
    let mut states = Vec::new();
    for profile in &config.profiles {
        let mut record = records.remove(&profile.id).unwrap_or_default();
        let apps: Vec<_> = processes
            .iter()
            .filter(|p| p.profile_id.as_deref() == Some(&profile.id) && p.role != "helper")
            .collect();
        let main = apps.iter().find(|p| p.role == "main");
        let mut state = if main.is_some() {
            "running"
        } else if apps.is_empty() {
            "stopped"
        } else {
            "unknown"
        };
        let mut error = if state == "unknown" {
            Some("存在归属此实例的残留进程。".into())
        } else {
            None
        };
        if state == "stopped" && record.phase == "starting" {
            let age = chrono::DateTime::parse_from_rfc3339(&record.requested_at)
                .map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds())
                .unwrap_or(61);
            if age < 60 {
                state = "starting"
            } else {
                state = "error";
                error = Some("启动超时，未发现实例主进程。".into());
            }
        }
        if state == "stopped" && record.phase == "error" {
            state = "error";
            error = record.error.clone();
        }
        if !apps.is_empty() && record.phase == "stopping" {
            let age = chrono::DateTime::parse_from_rfc3339(&record.requested_at)
                .map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds())
                .unwrap_or(15);
            if age >= 15 {
                error = Some("停止超时，实例仍在后台运行。可使用“强制结束”。".into());
            } else {
                state = "stopping";
            }
        }
        let mut appearance_error = crate::storage::read_json::<serde_json::Value>(
            &storage
                .data
                .join(format!("runtime/{}.appearance.json", profile.id)),
        )
        .ok()
        .and_then(|v| v["error"].as_str().map(String::from));
        let helper_alive = processes
            .iter()
            .any(|p| p.profile_id.as_deref() == Some(&profile.id) && p.role == "helper")
            || crate::helpers::appearance_alive(&profile.id);
        match appearance.ensure(
            &profile.id,
            main.copied(),
            record.appearance_owned
                && profile.source != "default"
                && state == "running"
                && !appearance_paused,
            helper_alive,
            || {
                let main = main.expect("recovery requires a live main process");
                // Clear errors left by an older helper before starting its replacement.
                let _ = crate::storage::write_json(
                    &storage
                        .data
                        .join(format!("runtime/{}.appearance.json", profile.id)),
                    &serde_json::json!({"error":null,"time":now(),"recovering":true}),
                    None,
                );
                let result = launcher::appearance(
                    exe,
                    &storage.data,
                    &profile.id,
                    main.pid,
                    &main.created_at,
                );
                let message = result
                    .as_ref()
                    .map(|_| "已提交窗口标识助手自动恢复请求。".to_string())
                    .unwrap_or_else(|error| error.message.clone());
                let _ = crate::logging::write(
                    &storage.data,
                    Some(&profile.id),
                    "appearanceRecovery",
                    &message,
                );
                result
            },
        ) {
            Ok(true) => appearance_error = None,
            Ok(false) => {}
            Err(error) => appearance_error = Some(error.message),
        }
        record.phase = state.into();
        record.error = error.clone();
        record.identities = apps
            .iter()
            .map(|p| Identity {
                pid: p.pid,
                created_at: p.created_at.clone(),
                role: p.role.clone(),
            })
            .collect();
        if apps.is_empty() && state != "starting" {
            record.appearance_owned = false;
        }
        storage.write_runtime(&profile.id, &record)?;
        states.push(ProfileRuntime {
            id: profile.id.clone(),
            state: state.into(),
            main_pid: main.map(|p| p.pid),
            visible: apps.iter().any(|p| p.visible),
            started_at: main.map(|p| p.created_at.clone()),
            proxy: record.proxy,
            applied_proxy: record.applied_proxy,
            appearance_owned: record.appearance_owned,
            appearance_error,
            error,
        });
    }
    let io_sampling = io.sample(&mut processes);
    Ok(Snapshot {
        config_revision: config.revision,
        sampled_at,
        logical_processors: cores,
        profiles: states,
        processes,
        io_sampling,
    })
}

fn cpu_usage(
    process: &ProcessInfo,
    previous: Option<&Snapshot>,
    elapsed: f64,
    cores: u32,
) -> Option<f64> {
    let before = previous.and_then(|s| {
        s.processes
            .iter()
            .find(|p| p.pid == process.pid && p.created_at == process.created_at)
    });
    let delta = before
        .and_then(|old| Some(process.cpu_seconds? - old.cpu_seconds?))
        .or_else(|| {
            let start = chrono::DateTime::parse_from_rfc3339(&process.created_at).ok()?;
            let old = chrono::DateTime::parse_from_rfc3339(&previous?.sampled_at).ok()?;
            (start >= old).then_some(process.cpu_seconds).flatten()
        });
    delta
        .filter(|d| *d >= 0.0 && elapsed > 0.0)
        .map(|d| (d / elapsed / cores.max(1) as f64 * 100.0).min(100.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn process() -> ProcessInfo {
        ProcessInfo {
            pid: 42,
            parent_pid: 1,
            created_at: "2026-11-13T00:00:00Z".into(),
            name: "codex.exe".into(),
            profile_id: None,
            role: "codex".into(),
            memory: None,
            cpu_seconds: Some(2.0),
            cpu: None,
            disk: None,
            network: None,
            visible: false,
            command: String::new(),
            executable: String::new(),
            creation_ticks: 0,
        }
    }
    fn previous() -> Snapshot {
        Snapshot {
            config_revision: 1,
            sampled_at: "2026-11-13T00:00:00Z".into(),
            logical_processors: 4,
            profiles: vec![],
            processes: vec![process()],
            io_sampling: IoSampling::default(),
        }
    }

    fn chatgpt_process(command: &str, executable: &str) -> ProcessInfo {
        let mut process = process();
        process.name = "ChatGPT.exe".into();
        process.command = command.into();
        process.executable = executable.into();
        process
    }

    #[test]
    fn source_chatgpt_detection_excludes_isolated_and_renderer_processes() {
        let installation = Installation {
            version: "1.0.0".into(),
            path: r"C:\ChatGPT\ChatGPT.exe".into(),
            family: "OpenAI.Codex".into(),
        };
        assert!(is_source_chatgpt(
            &chatgpt_process("ChatGPT.exe", r"C:\ChatGPT\ChatGPT.exe"),
            &installation,
            &[],
            &HashSet::new(),
        ));
        assert!(!is_source_chatgpt(
            &chatgpt_process(
                r#"ChatGPT.exe --user-data-dir=C:\Profiles\A\desktop-data"#,
                r"C:\ChatGPT\ChatGPT.exe",
            ),
            &installation,
            &[],
            &HashSet::from([42]),
        ));
        assert!(!is_source_chatgpt(
            &chatgpt_process("ChatGPT.exe --type=renderer", r"C:\ChatGPT\ChatGPT.exe",),
            &installation,
            &[],
            &HashSet::new(),
        ));
        assert!(!is_source_chatgpt(
            &chatgpt_process("ChatGPT.exe", r"C:\Other\ChatGPT.exe"),
            &installation,
            &[],
            &HashSet::new(),
        ));
    }

    #[test]
    fn cpu_normalized() {
        let mut p = process();
        p.cpu_seconds = Some(4.0);
        assert_eq!(cpu_usage(&p, Some(&previous()), 2.0, 4), Some(25.0));
        assert_eq!(cpu_usage(&p, None, 2.0, 4), None);
    }
    #[test]
    fn pid_reuse_does_not_reuse_counter() {
        let mut p = process();
        p.created_at = "2026-11-13T00:00:01Z".into();
        p.cpu_seconds = Some(1.0);
        assert_eq!(cpu_usage(&p, Some(&previous()), 2.0, 4), Some(12.5));
        p.cpu_seconds = None;
        assert_eq!(cpu_usage(&p, Some(&previous()), 2.0, 4), None);
    }
    #[test]
    fn old_missing_process_unavailable() {
        let mut p = process();
        p.pid = 99;
        p.created_at = "2026-11-12T23:59:59Z".into();
        assert_eq!(cpu_usage(&p, Some(&previous()), 2.0, 4), None);
    }
}
