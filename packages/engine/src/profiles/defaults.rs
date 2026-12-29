use crate::{
    identity::source_brand,
    models::{Config, PROFILE_APPS, PROFILE_NAME_LIMIT, ProfileDefaults, ProfileNames},
};
use std::collections::HashSet;

pub const DESKTOP_COLOR: &str = "#be185d";
pub const CLI_COLOR: &str = "#2563EB";

fn taken(config: &Config) -> HashSet<String> {
    config
        .profiles
        .iter()
        .map(|p| p.name.to_lowercase())
        .collect()
}

fn unique(names: &HashSet<String>, base: &str) -> String {
    if !names.contains(&base.to_lowercase()) {
        return base.into();
    }
    for n in 2.. {
        let suffix = format!(" {n}");
        let stem: String = base
            .chars()
            .take(PROFILE_NAME_LIMIT - suffix.len())
            .collect();
        let candidate = format!("{stem}{suffix}");
        if !names.contains(&candidate.to_lowercase()) {
            return candidate;
        }
    }
    unreachable!()
}

pub(crate) fn unique_name(config: &Config, name: &str) -> String {
    unique(&taken(config), name)
}

fn origin(app: &str) -> String {
    format!("{} Origin", source_brand(app).expect("known profile app"))
}

pub(crate) fn source_name(config: &Config, app: &str) -> String {
    unique_name(config, &origin(app))
}

// One read supplies all tabs of the editor. Switching apps never round-trips the draft.
pub(crate) fn editor(config: &Config) -> ProfileDefaults {
    let names = taken(config);
    let suggestions = PROFILE_APPS
        .into_iter()
        .map(|app| {
            let label = source_brand(app).expect("known profile app");
            let mut number = config.profiles.iter().filter(|p| p.app == app).count() + 1;
            while names.contains(&format!("{label} {number}").to_lowercase()) {
                number += 1;
            }
            (
                app.to_owned(),
                ProfileNames {
                    independent: format!("{label} {number}"),
                    origin: unique(&names, &origin(app)),
                },
            )
        })
        .collect();
    ProfileDefaults {
        suggestions,
        color: DESKTOP_COLOR.into(),
        proxy: config.settings.default_proxy.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Engine, Request};
    use serde_json::json;

    #[test]
    fn editor_defaults_follow_the_returned_config_without_an_extra_read() {
        let temp = tempfile::tempdir().unwrap();
        let engine =
            Engine::new(temp.path().join("data"), std::env::current_exe().unwrap()).unwrap();
        let suggestion = |v: &serde_json::Value| {
            v["profileDefaults"]["suggestions"]["chatgpt"]["independent"].clone()
        };
        let initial = engine.execute(Request::Bootstrap).unwrap();
        assert_eq!(suggestion(&initial), "ChatGPT 1");
        let save = |id, name| {
            engine
                .execute(Request::SaveProfile {
                    id,
                    profile: serde_json::from_value(json!({
                        "app":"chatgpt", "source":"default", "root":"", "name":name,
                        "note":"", "color":"#be185d", "proxy":{ "mode":"system", "url":"" }
                    }))
                    .unwrap(),
                })
                .unwrap()
        };
        let created = save(None, "Origin");
        assert_eq!(suggestion(&created), "ChatGPT 2");
        let id = created["profile"]["id"].as_str().unwrap().to_owned();
        let renamed = save(Some(id.clone()), "ChatGPT 2");
        assert_eq!(suggestion(&renamed), "ChatGPT 3");
        let removed = engine.execute(Request::RemoveProfile { id }).unwrap();
        assert_eq!(suggestion(&removed), "ChatGPT 1");
        assert!(removed["hiddenSource"].is_object());
        assert!(
            serde_json::to_value(engine.storage.read().unwrap())
                .unwrap()
                .get("profileDefaults")
                .is_none()
        );
    }

    #[test]
    fn editor_defaults_are_read_only_and_check_names_across_apps() {
        let temp = tempfile::tempdir().unwrap();
        let engine =
            Engine::new(temp.path().join("data"), std::env::current_exe().unwrap()).unwrap();
        let mut config = engine.storage.read().unwrap();
        config.settings.default_proxy.mode = "direct".into();
        for (app, name) in [("chatgpt", "CLAUDE Origin"), ("claude", "ChatGPT 2")] {
            config.profiles.push(serde_json::from_value(json!({
                "id": uuid::Uuid::new_v4().to_string(), "name": name, "app": app, "source":"default",
                "note":"", "root":"", "proxy":config.settings.default_proxy, "createdAt":"", "color":"#000000",
            })).unwrap());
        }
        engine.storage.save(&mut config).unwrap();
        let defaults = engine.execute(Request::ProfileDefaults).unwrap();
        assert_eq!(
            defaults["suggestions"]["claude"]["origin"],
            "Claude Origin 2"
        );
        assert_eq!(
            defaults["suggestions"]["chatgpt"]["independent"],
            "ChatGPT 3"
        );
        assert_eq!(
            defaults["suggestions"]["antigravity"]["independent"],
            "Antigravity 1"
        );
        assert_eq!(defaults["proxy"]["mode"], "direct");
        assert_eq!(defaults["color"], "#be185d");
        assert_eq!(CLI_COLOR, "#2563EB");
        assert_eq!(engine.storage.read().unwrap().revision, config.revision);
        assert!(engine.cached().is_none());
        assert!(!engine.storage.data.join("logs").exists());
    }
}
