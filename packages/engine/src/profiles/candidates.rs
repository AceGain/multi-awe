use crate::{
    models::{ANTIGRAVITY, CHATGPT, CLAUDE, Candidate, Config},
    platform::windows::paths::{configured_location, path_string},
};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

fn location(root: &str) -> String {
    let path = Path::new(root);
    let resolved = configured_location(path).unwrap_or_else(|_| path.components().collect());
    path_string(&resolved).to_lowercase()
}

pub(crate) fn candidates(config: &Config) -> Vec<Candidate> {
    let mut candidates = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA")
        && let Ok(dir) = std::fs::read_dir(PathBuf::from(local).join("ChatGPT-Profiles"))
    {
        for item in dir.flatten() {
            let root = item.path();
            if root.join("codex-home").is_dir() && root.join("desktop-data").is_dir() {
                candidates.push(Candidate {
                    app: CHATGPT.into(),
                    name: format!(
                        "ChatGPT {}",
                        item.file_name().to_string_lossy().replace("Account-", "")
                    ),
                    root: path_string(&root),
                });
            }
        }
    }
    if let Ok(dir) = std::fs::read_dir(&config.settings.default_root) {
        for item in dir.flatten() {
            let root = item.path();
            if root.join("desktop-data").is_dir() && !root.join("codex-home").exists() {
                let (app, title) = match (
                    root.join("home/.gemini/antigravity").is_dir(),
                    root.join("claude-config").is_dir(),
                ) {
                    (true, false) => (ANTIGRAVITY, "Antigravity"),
                    (false, true) => (CLAUDE, "Claude"),
                    _ => continue,
                };
                let directory = item.file_name();
                let directory = directory.to_string_lossy();
                let label: String = if uuid::Uuid::parse_str(&directory).is_ok() {
                    directory.chars().take(8).collect()
                } else {
                    directory.chars().take(27).collect()
                };
                candidates.push(Candidate {
                    app: app.into(),
                    name: format!("{title} {label}"),
                    root: path_string(&root),
                });
            }
        }
    }

    if !candidates.is_empty() {
        let registered: HashSet<_> = config
            .profiles
            .iter()
            .filter(|profile| !profile.root.is_empty())
            .map(|profile| location(&profile.root))
            .collect();
        candidates.retain(|candidate| !registered.contains(&location(&candidate.root)));
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Engine, Request, storage};
    use serde_json::{Value, json};

    #[test]
    fn attach_and_remove_update_candidates_without_deleting_history() {
        let temp = tempfile::tempdir().unwrap();
        let engine =
            Engine::new(temp.path().join("data"), std::env::current_exe().unwrap()).unwrap();
        let mut config = engine.storage.read().unwrap();
        let base = temp.path().join("profiles");
        config.settings.default_root = path_string(&base);
        engine.storage.save(&mut config).unwrap();
        let root = base.join("History");
        storage::initialize_app_root(&root, CLAUDE, false).unwrap();
        let file = root.join("claude-config/keep.txt");
        std::fs::write(&file, "keep").unwrap();
        let listed = |value: &Value| {
            value["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["app"] == CLAUDE && item["name"] == "Claude History")
        };
        assert!(listed(&engine.execute(Request::Bootstrap).unwrap()));
        let profile = serde_json::from_value(json!({
            "app": CLAUDE, "source": "imported", "root": path_string(&root),
            "name": "History", "note": "", "color": "#be185d",
            "proxy": { "mode": "system", "url": "" }
        }))
        .unwrap();
        let saved = engine
            .execute(Request::SaveProfile { profile, id: None })
            .unwrap();
        assert!(!listed(&saved));
        assert!(!listed(&engine.execute(Request::Bootstrap).unwrap()));
        let mut alias = engine.storage.read().unwrap();
        alias.profiles[0].input.root =
            format!("{}/history/", path_string(&base).replace('\\', "/"));
        assert!(
            !candidates(&alias)
                .iter()
                .any(|c| c.name == "Claude History")
        );
        let id = saved["profile"]["id"].as_str().unwrap().to_owned();
        let removed = engine.execute(Request::RemoveProfile { id }).unwrap();
        assert!(removed["hiddenSource"].is_null());
        assert!(removed["profiles"].as_array().unwrap().is_empty());
        assert!(listed(&removed));
        assert_eq!(std::fs::read_to_string(file).unwrap(), "keep");
    }
}
