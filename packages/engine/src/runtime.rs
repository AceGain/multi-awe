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

mod metrics;

fn isolated_user_data(profile: &Profile) -> PathBuf {
    Path::new(&profile.root).join("desktop-data")
}

// Chromium accepts these switch prefixes and ASCII case-insensitive names on
// Windows. In particular, an alternate spelling must not look like source data.
fn switch_value<'a>(arg: &'a str, name: &str) -> Option<Option<&'a str>> {
    let switch = arg
        .strip_prefix("--")
        .or_else(|| arg.strip_prefix(['-', '/']))?;
    let (key, value) = switch
        .split_once('=')
        .map_or((switch, None), |(key, value)| (key, Some(value)));
    key.eq_ignore_ascii_case(name).then_some(value)
}

fn switch_args(args: &[String]) -> &[String] {
    let rest = args.get(1..).unwrap_or_default();
    &rest[..rest
        .iter()
        .position(|arg| arg == "--")
        .unwrap_or(rest.len())]
}

pub(crate) fn user_data_arg(args: &[String]) -> Option<&str> {
    let switches = switch_args(args);
    switches.iter().enumerate().rev().find_map(|(index, arg)| {
        switch_value(arg, "user-data-dir").map(|value| {
            value.unwrap_or_else(|| switches.get(index + 1).map_or("", String::as_str))
        })
    })
}

fn main_args(process: &ProcessInfo, app: &str) -> Option<Vec<String>> {
    if !process
        .name
        .eq_ignore_ascii_case(installation::executable_name(app))
    {
        return None;
    }
    let command = process.command.trim();
    if command.is_empty() {
        // Previously recorded identities can still recognize this process.
        // Direct matching, including source-window observation, needs argv[0].
        return Some(Vec::new());
    }
    let args = crate::parse_windows_args(command);
    (!switch_args(&args)
        .iter()
        .any(|arg| switch_value(arg, "type").is_some()))
    .then_some(args)
}

pub(crate) fn source_candidate(process: &ProcessInfo, app: &str) -> bool {
    main_args(process, app).is_some_and(|args| !args.is_empty() && user_data_arg(&args).is_none())
}

fn is_app_main(process: &ProcessInfo, app: &str) -> bool {
    main_args(process, app).is_some()
}

pub(crate) fn matches_main(
    process: &ProcessInfo,
    profile: &Profile,
    installed: Option<&Installation>,
) -> bool {
    let Some(args) = main_args(process, &profile.app) else {
        return false;
    };
    if args.first().is_none_or(|arg| arg.is_empty()) {
        return false;
    }
    if (profile.source == "default" || profile.app != CHATGPT)
        && !installed.is_some_and(|app| paths::same(&process.executable, &app.path))
    {
        return false;
    }
    let user_data = user_data_arg(&args);
    if profile.source == "default" {
        return user_data.is_none();
    }
    user_data
        .is_some_and(|value| paths::same(value, &isolated_user_data(profile).to_string_lossy()))
}

fn is_source_chatgpt(
    process: &ProcessInfo,
    installation: &Installation,
    isolated_pids: &HashSet<u32>,
) -> bool {
    paths::same(&process.executable, &installation.path)
        && !isolated_pids.contains(&process.pid)
        && main_args(process, CHATGPT).is_some_and(|args| user_data_arg(&args).is_none())
}

fn retain_source_launch_proxy(record: &mut RuntimeRecord, state: &str, main: Option<&ProcessInfo>) {
    let native_activation = record.phase == "starting"
        && record.proxy.is_none()
        && record
            .applied_proxy
            .as_ref()
            .is_some_and(|proxy| proxy.mode == "system");
    let matches_launch = main.is_some_and(|main| {
        record.identities.iter().any(|identity| {
            identity.role == "main"
                && identity.pid == main.pid
                && process::same_creation(&identity.created_at, &main.created_at)
        })
    });
    if state != "starting" && !(native_activation && main.is_some()) && !matches_launch {
        record.proxy = None;
        record.applied_proxy = None;
    }
}

/// Running profiles and the process IDs of source-instance ChatGPT processes.
pub struct TrayProfiles {
    pub profiles: Vec<(Profile, u32)>,
    pub source_pids: HashSet<u32>,
    pub installations: HashMap<&'static str, Installation>,
    pub locale: Locale,
}

/// A registered process matched directly in this scan, including its creation
/// time so the window observer can detect PID reuse.
pub(crate) struct ObservedMain {
    pub pid: u32,
    pub creation_ticks: u64,
    pub profile: Profile,
}

fn observed_window_mains(
    profiles: &[Profile],
    processes: &[ProcessInfo],
    installations: &HashMap<&str, Installation>,
    records: &HashMap<String, RuntimeRecord>,
) -> Vec<ObservedMain> {
    let mut targets = Vec::new();
    for profile in profiles {
        // Independents started by the manager already have their own appearance helper.
        if profile.source == "default"
            || records.get(&profile.id).is_some_and(|r| r.appearance_owned)
        {
            continue;
        }
        let Some(installed) = installations.get(profile.app.as_str()) else {
            continue;
        };
        // The general ownership map also accepts saved identities for processes
        // with unreadable arguments. Changing a window requires a direct match.
        for main in processes.iter().filter(|p| {
            p.visible
                && p.role == "main"
                && p.profile_id.as_ref() == Some(&profile.id)
                && paths::same(&p.executable, &installed.path)
                && matches_main(p, profile, Some(installed))
        }) {
            targets.push(ObservedMain {
                pid: main.pid,
                creation_ticks: main.creation_ticks,
                profile: profile.clone(),
            });
        }
    }
    targets
}

/// Read the active profiles represented in the system tray.
pub fn tray_profiles(storage: &Storage) -> Result<Vec<Profile>> {
    Ok(tray_profiles_with_pids(storage)?
        .profiles
        .into_iter()
        .map(|(profile, _)| profile)
        .collect())
}

/// Read independent profiles, their main processes, and all ChatGPT source PIDs.
///
/// The companion uses these IDs to reconcile native and per-instance icons.
/// ChatGPT shares one native registration across all processes, so an
/// unregistered source must also be detectable when isolated profiles run.
pub fn tray_profiles_with_pids(storage: &Storage) -> Result<TrayProfiles> {
    let config = storage.read()?;
    let mut profiles = config.profiles;
    profiles.retain(|profile| profile.source != "default");
    let processes = process::scan_named(&[
        installation::CHATGPT_EXE,
        installation::ANTIGRAVITY_EXE,
        installation::CLAUDE_EXE,
    ])?;
    let installations = PROFILE_APPS
        .into_iter()
        .filter(|app| *app == CHATGPT || profiles.iter().any(|profile| profile.app == *app))
        .filter_map(|app| Some((app, installation::resolve(config.sources.as_ref(), app)?)))
        .collect::<HashMap<_, _>>();
    let session = process::session_id(std::process::id());
    let profiles: Vec<(Profile, u32)> = profiles
        .into_iter()
        .filter_map(|profile| {
            let record = storage.runtime(&profile.id);
            let installed = installations.get(profile.app.as_str());
            processes
                .iter()
                .find(|main| {
                    tray_matches_main(main, &profile, installed, &record)
                        && session.is_some_and(|id| process::session_id(main.pid) == Some(id))
                        && process::same_user(main.pid).unwrap_or(false)
                })
                .map(|main| (profile, main.pid))
        })
        .collect();
    let isolated_pids = profiles.iter().map(|(_, pid)| *pid).collect::<HashSet<_>>();
    let source_pids = installations
        .get(CHATGPT)
        .map(|installation| {
            processes
                .iter()
                .filter(|main| {
                    is_source_chatgpt(main, installation, &isolated_pids)
                        && session.is_some_and(|id| process::session_id(main.pid) == Some(id))
                })
                .map(|process| process.pid)
                .collect()
        })
        .unwrap_or_default();
    Ok(TrayProfiles {
        profiles,
        source_pids,
        installations,
        locale: config.settings.locale,
    })
}

fn tray_matches_main(
    main: &ProcessInfo,
    profile: &Profile,
    installed: Option<&Installation>,
    record: &RuntimeRecord,
) -> bool {
    matches_main(main, profile, installed)
        || (main.command.is_empty()
            && is_app_main(main, &profile.app)
            && record.identities.iter().any(|identity| {
                identity.role == "main"
                    && identity.pid == main.pid
                    && process::same_creation(&main.created_at, &identity.created_at)
            }))
}

pub(crate) fn sample(
    storage: &Storage,
    config: &Config,
    exe: &Path,
    previous: Option<&Snapshot>,
    appearance: &crate::appearance::Supervisor,
    observed_windows: Option<&mut Vec<ObservedMain>>,
) -> Result<Snapshot> {
    let mut processes = process::scan()?;
    let installations = PROFILE_APPS
        .into_iter()
        .filter(|app| {
            config.profiles.iter().any(|p| {
                p.app == *app
                    && (*app != CHATGPT || p.source == "default" || observed_windows.is_some())
            }) || *app == CLAUDE
                && processes
                    .iter()
                    .any(|p| p.name.eq_ignore_ascii_case(installation::CLAUDE_EXE))
        })
        .filter_map(|app| Some((app, installation::resolve(config.sources.as_ref(), app)?)))
        .collect::<HashMap<_, _>>();
    // The standalone Claude Code CLI and Claude Desktop share the executable name.
    let is_desktop_image = |process: &ProcessInfo| {
        installation::is_app_executable(&process.name)
            && (!process.name.eq_ignore_ascii_case(installation::CLAUDE_EXE)
                || installations
                    .get(CLAUDE)
                    .is_some_and(|app| paths::same(&process.executable, &app.path)))
    };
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
                && !is_desktop_image(p)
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
        let installed = installations.get(profile.app.as_str());
        for p in &processes {
            if matches_main(p, profile, installed) {
                owners.insert(p.pid, (profile.id.clone(), "main".into()));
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
                p.pid == identity.pid
                    && process::same_creation(&p.created_at, &identity.created_at)
                    && (identity.role != "main" || is_app_main(p, &profile.app))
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
            if excluded.contains(&p.pid)
                || owners.contains_key(&p.pid)
                || is_desktop_image(p) && !p.command.contains("--type=")
            {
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
                || is_desktop_image(p)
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
    if let Some(targets) = observed_windows
        && !appearance_paused
    {
        *targets = observed_window_mains(&config.profiles, &processes, &installations, &records);
    }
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
        let (mut error, mut error_code) = if state == "unknown" {
            (
                Some("存在归属此实例的残留进程。".into()),
                Some(RuntimeErrorCode::ResidualProcesses),
            )
        } else {
            (None, None)
        };
        if state == "stopped" && record.phase == "starting" {
            let age = chrono::DateTime::parse_from_rfc3339(&record.requested_at)
                .map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds())
                .unwrap_or(61);
            if age < 60 {
                state = "starting"
            } else {
                state = "error";
                error_code = Some(RuntimeErrorCode::StartTimeout);
                error = Some("启动超时，未发现实例主进程。".into());
            }
        }
        if state == "stopped" && record.phase == "error" {
            state = "error";
            error = record.error.clone();
            error_code = error.as_ref().map(|_| RuntimeErrorCode::StartFailed);
        }
        if !apps.is_empty() && record.phase == "stopping" {
            let age = chrono::DateTime::parse_from_rfc3339(&record.requested_at)
                .map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds())
                .unwrap_or(15);
            if age >= 15 {
                error_code = Some(RuntimeErrorCode::StopTimeout);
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
        if profile.source == "default" {
            retain_source_launch_proxy(&mut record, state, main.copied());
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
        let (proxy_pending, launch_proxy_mode) = crate::proxy::launch_status(
            &profile.proxy,
            profile.source == "default",
            state == "running",
            &record,
        );
        states.push(ProfileRuntime {
            id: profile.id.clone(),
            state: state.into(),
            metrics: ProfileMetrics::from_app_processes(&apps),
            capabilities: ProfileCapabilities::from_sample(
                state,
                &profile.source,
                record.appearance_owned,
            ),
            started_externally: state == "running"
                && profile.source == "imported"
                && !record.appearance_owned,
            error_code,
            main_pid: main.map(|p| p.pid),
            visible: apps.iter().any(|p| p.visible),
            started_at: main.map(|p| p.created_at.clone()),
            proxy: record.proxy,
            applied_proxy: record.applied_proxy,
            proxy_pending,
            launch_proxy_mode,
            appearance_owned: record.appearance_owned,
            appearance_error,
            error,
        });
    }
    Ok(Snapshot {
        config_revision: config.revision,
        sampled_at,
        logical_processors: cores,
        profiles: states,
        processes,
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

    #[test]
    fn source_proxy_is_bound_to_the_main_process_from_its_launch() {
        let mut main = process();
        let manual = ProxyConfig {
            mode: "manual".into(),
            url: "http://127.0.0.1:7890".into(),
        };
        let mut record = RuntimeRecord {
            phase: "running".into(),
            proxy: Some(manual.url.clone()),
            applied_proxy: Some(manual.clone()),
            identities: vec![Identity {
                pid: main.pid,
                created_at: main.created_at.clone(),
                role: "main".into(),
            }],
            ..Default::default()
        };
        retain_source_launch_proxy(&mut record, "running", Some(&main));
        assert_eq!(record.applied_proxy, Some(manual));

        main.created_at = "2026-11-13T00:00:01Z".into();
        retain_source_launch_proxy(&mut record, "running", Some(&main));
        assert_eq!(record.applied_proxy, None);
        assert_eq!(record.proxy, None);
    }

    #[test]
    fn source_proxy_tracks_native_activation_without_an_explicit_address() {
        let system = ProxyConfig {
            mode: "system".into(),
            url: String::new(),
        };
        let mut record = RuntimeRecord {
            phase: "starting".into(),
            applied_proxy: Some(system.clone()),
            ..Default::default()
        };
        retain_source_launch_proxy(&mut record, "starting", None);
        assert_eq!(record.applied_proxy, Some(system.clone()));
        retain_source_launch_proxy(&mut record, "running", Some(&process()));
        assert_eq!(record.applied_proxy, Some(system));
        assert_eq!(record.proxy, None);
    }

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
            visible: false,
            command: String::new(),
            executable: String::new(),
            creation_ticks: 0,
        }
    }
    #[test]
    fn metrics_preserve_empty_and_partial_samples() {
        let empty = ProfileMetrics::from_app_processes(&[]);
        assert_eq!((empty.count, empty.cpu, empty.memory), (0, None, None));
        let mut a = process();
        a.cpu = Some(3.25);
        a.memory = Some(100.);
        let mut b = a.clone();
        b.pid += 1;
        b.cpu = None;
        let metrics = ProfileMetrics::from_app_processes(&[&a, &b]);
        assert_eq!(
            (metrics.count, metrics.cpu, metrics.memory),
            (2, None, Some(200.))
        );
        b.cpu = Some(2.);
        b.memory = None;
        let metrics = ProfileMetrics::from_app_processes(&[&a, &b]);
        assert_eq!((metrics.cpu, metrics.memory), (Some(5.25), None));
    }

    fn previous() -> Snapshot {
        Snapshot {
            config_revision: 1,
            sampled_at: "2026-11-13T00:00:00Z".into(),
            logical_processors: 4,
            profiles: vec![],
            processes: vec![process()],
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
            &HashSet::new(),
        ));
        assert!(!is_source_chatgpt(
            &chatgpt_process(
                r#"ChatGPT.exe --user-data-dir=C:\Profiles\A\desktop-data"#,
                r"C:\ChatGPT\ChatGPT.exe",
            ),
            &installation,
            &HashSet::new(),
        ));
        assert!(!is_source_chatgpt(
            &chatgpt_process("ChatGPT.exe --type=renderer", r"C:\ChatGPT\ChatGPT.exe",),
            &installation,
            &HashSet::new(),
        ));
        assert!(!is_source_chatgpt(
            &chatgpt_process("ChatGPT.exe", r"C:\Other\ChatGPT.exe"),
            &installation,
            &HashSet::new(),
        ));
    }

    #[test]
    fn tray_detects_background_independent_profiles_from_arguments_or_saved_ownership() {
        for (app, executable) in [
            (CHATGPT, "ChatGPT.exe"),
            (ANTIGRAVITY, "Antigravity.exe"),
            (CLAUDE, "Claude.exe"),
        ] {
            let image = format!(r"C:\Programs\{executable}");
            let installed = Installation {
                path: image.clone(),
                family: String::new(),
                version: "1".into(),
            };
            let mut profile: Profile = serde_json::from_value(serde_json::json!({
                "id":"tray","createdAt":"","app":app,"name":"sample","source":"default",
                "root":r"C:\Profile","color":"#123456","note":"","proxy":{"mode":"system","url":""}
            }))
            .unwrap();
            let mut main = chatgpt_process(executable, &image);
            main.name = executable.into();
            // A tray-only window is still represented; no visible taskbar window is required.
            assert!(!main.visible);
            let record = RuntimeRecord {
                identities: vec![Identity {
                    role: "main".into(),
                    pid: main.pid,
                    created_at: main.created_at.clone(),
                }],
                ..Default::default()
            };
            main.command.clear();
            for source in ["managed", "imported"] {
                profile.source = source.into();
                assert!(tray_matches_main(
                    &main,
                    &profile,
                    Some(&installed),
                    &record
                ));
                main.command = format!(r"{executable} --user-data-dir=C:\Profile\desktop-data");
                assert!(tray_matches_main(
                    &main,
                    &profile,
                    Some(&installed),
                    &record
                ));
                main.command = executable.into();
                assert!(!tray_matches_main(
                    &main,
                    &profile,
                    Some(&installed),
                    &record
                ));
                main.command.clear();
            }
        }
    }

    #[test]
    fn windows_profile_switches_preserve_order_quoted_paths_and_split_values() {
        for (command, expected) in [
            (
                r#""C:\Dir --type=beta\ChatGPT.exe" "\Docs\--user-data-dir=A""#,
                None,
            ),
            (
                r#"ChatGPT.exe --name="--user-data-dir=A" -- --user-data-dir=A"#,
                None,
            ),
            (
                r#"ChatGPT.exe --user-data-dir "C:\My Profile" --flag"#,
                Some(r"C:\My Profile"),
            ),
            (
                r#"ChatGPT.exe --flag --user-data-dir=A -USER-DATA-DIR="C:\Last Value""#,
                Some(r"C:\Last Value"),
            ),
            (r#"ChatGPT.exe --user-data-dir"#, Some("")),
        ] {
            let main = chatgpt_process(command, r"C:\ChatGPT.exe");
            let args = main_args(&main, CHATGPT).expect("not an Electron child");
            assert_eq!(user_data_arg(&args), expected, "{command}");
        }
        for command in ["ChatGPT.exe --type=renderer", "ChatGPT.exe /TyPe utility"] {
            assert!(main_args(&chatgpt_process(command, r"C:\ChatGPT.exe"), CHATGPT).is_none());
        }
    }

    #[test]
    fn taskbar_changes_only_verified_independent_windows_without_an_appearance_helper() {
        for app in PROFILE_APPS {
            let name = installation::executable_name(app);
            let path = format!(r"C:\Programs\Desktop\{name}");
            let installed = Installation {
                version: "1".into(),
                path: path.clone(),
                family: String::new(),
            };
            let installations = HashMap::from([(app, installed)]);
            let mut profile: Profile = serde_json::from_value(serde_json::json!({
                "id": "source", "createdAt": "", "app": app, "name": "Source", "note": "",
                "source": "default", "color": "#000000", "root": "", "proxy": {"mode": "system", "url": ""}
            })).unwrap();
            let mut main = ProcessInfo {
                name: name.into(),
                command: format!("\"{path}\""),
                executable: path,
                visible: true,
                role: "main".into(),
                profile_id: Some(profile.id.clone()),
                creation_ticks: 10,
                ..process()
            };
            assert!(matches_main(&main, &profile, installations.get(app)));
            assert!(
                observed_window_mains(
                    std::slice::from_ref(&profile),
                    std::slice::from_ref(&main),
                    &installations,
                    &HashMap::new()
                )
                .is_empty()
            );
            profile.source = "imported".into();
            profile.root = r"C:\Profiles\Work".into();
            main.command = format!(
                r#"{} "--user-data-dir={}""#,
                main.name,
                isolated_user_data(&profile).display()
            );
            let targets = |main: &ProcessInfo| {
                observed_window_mains(
                    std::slice::from_ref(&profile),
                    std::slice::from_ref(main),
                    &installations,
                    &HashMap::new(),
                )
            };
            let matched = targets(&main);
            assert_eq!((matched[0].pid, matched[0].creation_ticks), (main.pid, 10));
            assert!(
                observed_window_mains(
                    &[],
                    std::slice::from_ref(&main),
                    &installations,
                    &HashMap::new()
                )
                .is_empty()
            );
            for candidate in [
                ProcessInfo {
                    command: String::new(),
                    ..main.clone()
                },
                ProcessInfo {
                    command: format!(r#"{name} "--user-data-dir=C:\Other""#),
                    ..main.clone()
                },
                ProcessInfo {
                    command: format!("{} --TYPE=renderer", main.command),
                    ..main.clone()
                },
                ProcessInfo {
                    executable: format!(r"C:\Other\{name}"),
                    ..main.clone()
                },
                ProcessInfo {
                    visible: false,
                    ..main.clone()
                },
                ProcessInfo {
                    profile_id: Some("other".into()),
                    ..main.clone()
                },
            ] {
                assert!(
                    targets(&candidate).is_empty(),
                    "{app} accepted an unrelated window"
                );
            }
            let profiles = [profile];
            let processes = [main];
            let records = HashMap::from([(
                profiles[0].id.clone(),
                RuntimeRecord {
                    appearance_owned: true,
                    ..Default::default()
                },
            )]);
            assert!(
                observed_window_mains(&profiles, &processes, &installations, &records).is_empty()
            );
        }
    }

    #[test]
    fn antigravity_ownership_uses_app_path_and_desktop_data() {
        let installed = Installation {
            version: "2.35.2".into(),
            path: r"C:\Programs\antigravity\Antigravity.exe".into(),
            family: String::new(),
        };
        let mut profile: Profile = serde_json::from_value(serde_json::json!({
            "id": "fixture", "createdAt": "", "app": "antigravity", "name": "Test", "note": "",
            "source": "managed", "color": "#be185d", "root": r"C:\Profile A",
            "proxy": {"mode": "direct", "url": ""}
        }))
        .unwrap();
        let mut main = process();
        main.name = "Antigravity.exe".into();
        main.executable = installed.path.clone();
        main.command = r#"Antigravity.exe "--user-data-dir=C:\Profile A\desktop-data""#.into();
        assert!(matches_main(&main, &profile, Some(&installed)));
        main.command = r#"Antigravity.exe --user-data-dir "C:\Profile A\desktop-data""#.into();
        assert!(matches_main(&main, &profile, Some(&installed)));
        main.executable = r"C:\Other\Antigravity.exe".into();
        assert!(!matches_main(&main, &profile, Some(&installed)));
        main.executable = installed.path.clone();
        profile.input.source = "default".into();
        assert!(!matches_main(&main, &profile, Some(&installed)));
        main.command = "Antigravity.exe --type=renderer".into();
        assert!(!matches_main(&main, &profile, Some(&installed)));
        main.command = "Antigravity.exe".into();
        assert!(matches_main(&main, &profile, Some(&installed)));
    }

    #[test]
    fn claude_desktop_and_cli_with_the_same_name_are_distinguished() {
        let installed = Installation {
            version: "6.0.0".into(),
            path: r"C:\Programs\Claude\Claude.exe".into(),
            family: installation::CLAUDE_FAMILY.into(),
        };
        let mut profile: Profile = serde_json::from_value(serde_json::json!({
            "id": "fixture", "createdAt": "", "app": "claude", "name": "Claude A", "note": "",
            "source": "managed", "color": "#be185d", "root": r"C:\Profile A",
            "proxy": {"mode": "direct", "url": ""}
        }))
        .unwrap();
        let mut main = process();
        main.name = "claude.exe".into();
        main.command = r#"Claude.exe "--user-data-dir=C:\Profile A\desktop-data""#.into();
        main.executable = installed.path.clone();
        assert!(matches_main(&main, &profile, Some(&installed)));
        main.executable = r"C:\CLI\claude.exe".into();
        assert!(!matches_main(&main, &profile, Some(&installed)));
        main.executable = installed.path.clone();
        profile.input.source = "default".into();
        assert!(!matches_main(&main, &profile, Some(&installed)));
        main.command = "Claude.exe".into();
        assert!(matches_main(&main, &profile, Some(&installed)));
        main.executable = r"C:\CLI\claude.exe".into();
        assert!(!matches_main(&main, &profile, Some(&installed)));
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
