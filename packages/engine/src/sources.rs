use crate::{
    Engine, Request,
    error::{Error, Result, require},
    models::*,
    platform::windows::{installation, process},
    session_maintenance,
};
use std::{collections::HashMap, path::Path};

pub(super) struct Scan {
    pub installed: HashMap<&'static str, Installation>,
    pub reports: Vec<SourceReport>,
}

impl Scan {
    pub fn new(config: &Config) -> Self {
        let mut installed = HashMap::new();
        let prefs = config.sources.as_ref();
        let processes = process::scan_named(&[
            installation::CHATGPT_EXE,
            installation::CLAUDE_EXE,
            installation::ANTIGRAVITY_EXE,
        ])
        .unwrap_or_default();
        let reports = PROFILE_APPS
            .into_iter()
            .map(|app| {
                let result = installation::inspect(prefs, app);
                let suggestions = installation::suggestions(app, result.as_ref().ok(), &processes);
                let issue = match result {
                    Ok(found) => {
                        installed.insert(app, found);
                        None
                    }
                    Err("missing")
                        if app == CHATGPT && installation::running_chatgpt_package(&processes) =>
                    {
                        Some("registration".into())
                    }
                    Err(reason) => Some(reason.to_owned()),
                };
                SourceReport {
                    app: app.into(),
                    issue,
                    suggestions,
                    root: prefs.and_then(|p| p.roots.get(app)).cloned(),
                    hidden: prefs.is_some_and(|p| p.hidden.iter().any(|a| a == app)),
                    pending: prefs.is_some_and(|p| p.pending.iter().any(|a| a == app)),
                }
            })
            .collect();
        Self { installed, reports }
    }
}

fn source_index(config: &Config, app: &str) -> Option<usize> {
    config
        .profiles
        .iter()
        .position(|p| p.app == app && p.source == "default")
}

fn unique_name(config: &Config, name: &str) -> String {
    let taken = |s: &str| {
        config
            .profiles
            .iter()
            .any(|p| p.name.to_lowercase() == s.to_lowercase())
    };
    if !taken(name) {
        return name.into();
    }
    for n in 2.. {
        let suffix = format!(" {n}");
        let candidate = format!(
            "{}{}",
            name.chars().take(40 - suffix.len()).collect::<String>(),
            suffix
        );
        if !taken(&candidate) {
            return candidate;
        }
    }
    unreachable!()
}

fn attach(config: &mut Config, app: &str) {
    let label = match app {
        CHATGPT => "ChatGPT",
        CLAUDE => "Claude",
        ANTIGRAVITY => "Antigravity",
        _ => unreachable!(),
    };
    let name = unique_name(config, &format!("{label} Origin"));
    config.profiles.push(Profile {
        id: uuid::Uuid::new_v4().to_string(),
        created_at: now(),
        input: ProfileInput {
            app: app.into(),
            name,
            note: String::new(),
            color: "#be185d".into(),
            source: "default".into(),
            root: String::new(),
            proxy: ProxyConfig {
                mode: "system".into(),
                url: String::new(),
            },
        },
    });
}

// A missing preferences section identifies a pre-discovery configuration. There is
// no historical distinction between an omitted source and an explicitly removed one.
fn reconcile(config: &mut Config, installed: &[&str]) -> bool {
    let legacy = config.sources.is_none();
    config.sources.get_or_insert_default();
    let mut changed = legacy;
    for &app in installed {
        if source_index(config, app).is_some() {
            continue;
        }
        let prefs = config.sources.as_mut().unwrap();
        if prefs.hidden.iter().chain(&prefs.pending).any(|a| a == app) {
            continue;
        }
        if legacy {
            prefs.pending.push(app.into());
        } else {
            attach(config, app);
        }
        changed = true;
    }
    changed
}

fn set_visible(config: &mut Config, app: &str, visible: bool) {
    let index = source_index(config, app);
    let prefs = config.sources.get_or_insert_default();
    prefs.pending.retain(|a| a != app);
    prefs.hidden.retain(|a| a != app);
    if !visible {
        prefs.hidden.push(app.into());
        if let Some(index) = index {
            let mut slot = index;
            for (reserved, _) in &prefs.archived {
                if *reserved <= slot {
                    slot += 1;
                }
            }
            prefs.archived.push((slot, config.profiles.remove(index)));
            prefs.archived.sort_by_key(|item| item.0);
        }
    } else if let Some(pos) = prefs.archived.iter().position(|(_, p)| p.app == app) {
        let (slot, mut profile) = prefs.archived.remove(pos);
        profile.input.name = unique_name(config, &profile.name);
        config
            .profiles
            .insert(slot.saturating_sub(pos).min(config.profiles.len()), profile);
    }
}

impl Engine {
    // Caller holds both locks. All sources discovered in one pass share one config write.
    pub(super) fn update_sources(&self, config: &mut Config, request: &Request) -> Result<Scan> {
        let valid = |app: &str| require(PROFILE_APPS.contains(&app), "不支持的桌面应用。");
        match request {
            Request::DiscoverSources => {}
            Request::ReviewSources { selected } => {
                let pending = config
                    .sources
                    .as_ref()
                    .map(|p| p.pending.clone())
                    .unwrap_or_default();
                require(
                    selected.iter().all(|a| pending.contains(a)),
                    "待接入应用已变化，请重新检测。",
                )?;
                for app in pending {
                    set_visible(config, &app, selected.contains(&app));
                }
            }
            Request::SetSourceVisible { app, visible } => {
                valid(app)?;
                if !visible && let Some(index) = source_index(config, app) {
                    let id = &config.profiles[index].id;
                    session_maintenance::require_available(&self.storage, id)?;
                    let maintenance = session_maintenance::load(&self.storage, config)?;
                    if maintenance.enabled_ids.contains(id) {
                        let enabled: Vec<_> = maintenance
                            .enabled_ids
                            .into_iter()
                            .filter(|item| item != id)
                            .collect();
                        session_maintenance::configure(
                            &self.storage,
                            config,
                            maintenance.interval_days,
                            &enabled,
                        )?;
                    }
                }
                set_visible(config, app, *visible);
            }
            Request::SetInstallationRoot { app, root } => {
                require(
                    matches!(app.as_str(), CLAUDE | ANTIGRAVITY),
                    "此应用必须通过 Windows 应用包检测。",
                )?;
                let previous = installation::resolve(config.sources.as_ref(), app);
                let prefs = config.sources.get_or_insert_default();
                if let Some(root) = root {
                    let resolved = crate::platform::windows::paths::real(Path::new(root))
                        .map_err(|e| e.with_message_key("sources.invalidRoot"))?;
                    if installation::from_root(app, &resolved).is_none() {
                        return Err(Error::new("请选择完整的桌面应用安装目录。")
                            .with_message_key("sources.invalidRoot"));
                    }
                    prefs
                        .roots
                        .insert(app.clone(), resolved.to_string_lossy().into_owned());
                } else {
                    prefs.roots.remove(app);
                }
                let next = installation::resolve(Some(prefs), app);
                if let Some(previous) = previous
                    && !next.is_some_and(|new| {
                        crate::platform::windows::paths::same(&previous.path, &new.path)
                    })
                {
                    for profile in config.profiles.iter().filter(|p| &p.app == app) {
                        session_maintenance::require_available(&self.storage, &profile.id)?;
                    }
                    let running = process::scan_named(&[installation::executable_name(app)])?
                        .into_iter()
                        .any(|p| {
                            crate::platform::windows::paths::same(&p.executable, &previous.path)
                                && process::same_user(p.pid).unwrap_or(false)
                        });
                    require(!running, "请先退出正在使用的桌面应用，再切换安装位置。")
                        .map_err(|e| e.with_message_key("sources.quitFirst"))?;
                }
            }
            _ => unreachable!(),
        }
        let mut scan = Scan::new(config);
        let installed: Vec<_> = PROFILE_APPS
            .into_iter()
            .filter(|app| scan.installed.contains_key(app))
            .collect();
        if reconcile(config, &installed) || !matches!(request, Request::DiscoverSources) {
            self.storage.save(config)?;
        }
        if let Some(prefs) = &config.sources {
            for report in &mut scan.reports {
                report.pending = prefs.pending.contains(&report.app);
            }
        }
        Ok(scan)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn manager(dir: &Path) -> std::sync::Arc<Engine> {
        Engine::new(dir.join("manager"), std::env::current_exe().unwrap()).unwrap()
    }

    #[test]
    fn fresh_discovery_is_idempotent_and_loss_of_installation_preserves_profiles() {
        let dir = tempfile::tempdir().unwrap();
        let engine = manager(dir.path());
        let mut config = engine.storage.read().unwrap();
        config.settings.default_proxy.mode = "direct".into();
        assert!(reconcile(&mut config, &[CHATGPT, CLAUDE]));
        assert_eq!(config.profiles[0].name, "ChatGPT Origin");
        assert_eq!(config.profiles[1].name, "Claude Origin");
        assert!(
            config
                .profiles
                .iter()
                .all(|p| p.source == "default" && p.root.is_empty() && p.proxy.mode == "system")
        );
        config.profiles[0].input.name = "Antigravity Origin".into();
        config.profiles[0].input.note = "note".into();
        config.profiles[0].input.proxy.mode = "direct".into();
        let original = serde_json::to_value(&config.profiles).unwrap();
        assert!(!reconcile(&mut config, &[]));
        assert!(!reconcile(&mut config, &[CLAUDE, CHATGPT]));
        assert_eq!(serde_json::to_value(&config.profiles).unwrap(), original);
        assert!(reconcile(&mut config, &[ANTIGRAVITY]));
        assert_eq!(config.profiles[2].name, "Antigravity Origin 2");
        assert_eq!(config.profiles.len(), 3);
        assert!(
            !Path::new(&config.settings.default_root)
                .join(&config.profiles[0].id)
                .exists()
        );
    }

    #[test]
    fn legacy_installations_require_one_review_and_rejections_survive_refresh() {
        let dir = tempfile::tempdir().unwrap();
        let engine = manager(dir.path());
        let mut config = engine.storage.read().unwrap();
        config.sources = None;
        attach(&mut config, CHATGPT);
        engine.storage.save(&mut config).unwrap();
        let mut config = engine.storage.read().unwrap();
        assert!(reconcile(&mut config, &PROFILE_APPS));
        assert_eq!(config.profiles.len(), 1);
        assert_eq!(
            config.sources.as_ref().unwrap().pending,
            [ANTIGRAVITY, CLAUDE]
        );
        assert!(!reconcile(&mut config, &PROFILE_APPS));
        engine.storage.save(&mut config).unwrap();
        engine
            .execute(Request::ReviewSources {
                selected: vec![CLAUDE.into()],
            })
            .unwrap();
        let mut config = engine.storage.read().unwrap();
        reconcile(&mut config, &PROFILE_APPS);
        assert!(config.sources.as_ref().unwrap().pending.is_empty());
        assert!(source_index(&config, ANTIGRAVITY).is_none());
        assert!(source_index(&config, CLAUDE).is_some());
        assert_eq!(config.profiles.len(), 2);
    }

    #[test]
    fn hiding_preserves_identity_order_and_disables_maintenance_even_on_immediate_restore() {
        let dir = tempfile::tempdir().unwrap();
        let engine = manager(dir.path());
        let mut config = engine.storage.read().unwrap();
        reconcile(&mut config, &PROFILE_APPS);
        config.profiles[0].input.note = "kept".into();
        config.profiles[0].input.proxy.mode = "direct".into();
        engine.storage.save(&mut config).unwrap();
        let original = serde_json::to_value(&config.profiles).unwrap();
        engine
            .execute(Request::SetSessionMaintenance {
                interval_days: 3,
                enabled_ids: vec![config.profiles[0].id.clone(), config.profiles[1].id.clone()],
            })
            .unwrap();
        for app in [CHATGPT, CLAUDE] {
            engine
                .execute(Request::SetSourceVisible {
                    app: app.into(),
                    visible: false,
                })
                .unwrap();
        }
        let hidden = engine.execute(Request::DiscoverSources).unwrap();
        assert_eq!(hidden["config"]["profiles"].as_array().unwrap().len(), 1);
        for app in [CHATGPT, CLAUDE] {
            engine
                .execute(Request::SetSourceVisible {
                    app: app.into(),
                    visible: true,
                })
                .unwrap();
        }
        let restored = engine.storage.read().unwrap();
        assert_eq!(serde_json::to_value(&restored.profiles).unwrap(), original);
        let maintenance = session_maintenance::load(&engine.storage, &restored).unwrap();
        assert_eq!(maintenance.enabled_ids, [config.profiles[1].id.clone()]);
    }

    #[test]
    fn manual_installations_are_validated_and_follow_squirrel_upgrades() {
        let dir = tempfile::tempdir().unwrap();
        let engine = manager(dir.path());
        let root = dir.path().join("standalone");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("Claude.exe"), []).unwrap();
        let pin = |app: &str| Request::SetInstallationRoot {
            app: app.into(),
            root: Some(root.to_string_lossy().into_owned()),
        };
        for app in PROFILE_APPS {
            assert!(engine.execute(pin(app)).is_err());
        }
        assert!(!engine.storage.data.join("config.json").exists());
        let add = |version: &str| {
            let folder = root.join(format!("app-{version}"));
            fs::create_dir_all(folder.join("resources")).unwrap();
            fs::write(folder.join("Claude.exe"), []).unwrap();
            fs::write(folder.join("resources/app.asar"), []).unwrap();
        };
        // Isolate this repair scenario from any real running Claude installation.
        let mut broken = engine.storage.read().unwrap();
        broken.sources.as_mut().unwrap().roots.insert(
            CLAUDE.into(),
            dir.path().join("missing").to_string_lossy().into_owned(),
        );
        engine.storage.save(&mut broken).unwrap();
        add("1.9.0");
        let result = engine.execute(pin(CLAUDE)).unwrap();
        assert_eq!(result["claudeInstallation"]["version"], "1.9.0");
        let config = engine.storage.read().unwrap();
        let id = &config.profiles[source_index(&config, CLAUDE).unwrap()].id;
        add("1.10.0");
        let again = engine.execute(Request::DiscoverSources).unwrap();
        assert_eq!(again["claudeInstallation"]["version"], "1.10.0");
        assert_eq!(again["config"]["revision"], config.revision);
        fs::rename(&root, dir.path().join("moved")).unwrap();
        let missing = engine.execute(Request::DiscoverSources).unwrap();
        assert!(missing["claudeInstallation"].is_null());
        assert!(
            missing["sources"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["app"] == CLAUDE && r["issue"] == "invalidRoot")
        );
        let saved = engine.storage.read().unwrap();
        assert_eq!(
            &saved.profiles[source_index(&saved, CLAUDE).unwrap()].id,
            id
        );
        engine
            .execute(Request::SetInstallationRoot {
                app: CLAUDE.into(),
                root: None,
            })
            .unwrap();
        assert!(
            engine
                .storage
                .read()
                .unwrap()
                .sources
                .unwrap()
                .roots
                .is_empty()
        );
    }

    #[test]
    fn process_hints_never_auto_select_an_isolated_profile_or_renderer() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("resources/bin")).unwrap();
        fs::write(root.join("Antigravity.exe"), []).unwrap();
        fs::write(root.join("resources/app.asar"), []).unwrap();
        fs::write(root.join("resources/bin/language_server.exe"), []).unwrap();
        let mut process: ProcessInfo = serde_json::from_value(serde_json::json!({
            "pid":std::process::id(), "parentPid":0, "createdAt":"", "name":"Antigravity.exe",
            "cpuSeconds":0.0, "role":"unassigned", "visible":false
        }))
        .unwrap();
        process.executable = root.join("Antigravity.exe").to_string_lossy().into_owned();
        for command in [
            "",
            "Antigravity.exe --user-data-dir=C:/private",
            "Antigravity.exe --type=renderer",
        ] {
            process.command = command.into();
            assert!(
                installation::suggestions(ANTIGRAVITY, None, std::slice::from_ref(&process))
                    .is_empty()
            );
        }
        process.command = "Antigravity.exe".into();
        let hints = installation::suggestions(ANTIGRAVITY, None, &[process]);
        assert_eq!(hints, [root.to_string_lossy().into_owned()]);
    }

    #[test]
    fn antigravity_requires_the_desktop_server_and_rejects_partial_updates() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("resources/bin")).unwrap();
        fs::write(root.join("Antigravity.exe"), []).unwrap();
        fs::write(root.join("resources/app.asar"), []).unwrap();
        assert!(installation::from_root(ANTIGRAVITY, root).is_none());
        fs::write(root.join("resources/bin/language_server.exe"), []).unwrap();
        assert!(installation::from_root(ANTIGRAVITY, root).is_some());
    }
}
