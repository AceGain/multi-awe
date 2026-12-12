use crate::{
    models::*,
    platform::windows::{installation, process},
};
use std::collections::HashMap;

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
