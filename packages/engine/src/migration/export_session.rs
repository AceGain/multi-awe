use super::{ExportScope, Password, generate_password};
use crate::{
    Engine, Request,
    error::{Error, Result},
};
use std::{
    collections::{HashMap, hash_map::Entry},
    sync::{Arc, Mutex},
};
use uuid::Uuid;
use zeroize::Zeroizing;

/// One entry per open dialog. Only the successful receipt can serialize its password.
#[derive(Default)]
pub struct ExportSessions(Mutex<HashMap<Uuid, Arc<Draft>>>);

struct Draft {
    id: String,
    password: Password,
}

pub struct ExportAttempt {
    sessions: Arc<ExportSessions>,
    token: Uuid,
    draft: Arc<Draft>,
}

#[derive(serde::Serialize, ts_rs::TS)]
pub struct ExportReceipt {
    pub path: String,
    #[ts(type = "string")]
    pub password: Zeroizing<String>,
}

fn unavailable() -> Error {
    Error::new("导出未完成，请重试。").with_message_key("migration.exportFailed")
}

impl ExportSessions {
    pub fn begin(self: &Arc<Self>, token: Uuid, id: String) -> Result<ExportAttempt> {
        self.acquire(token, id, generate_password)
    }

    fn acquire(
        self: &Arc<Self>,
        token: Uuid,
        id: String,
        generate: impl FnOnce() -> Result<Zeroizing<String>>,
    ) -> Result<ExportAttempt> {
        let mut sessions = self.0.lock().map_err(|_| unavailable())?;
        let draft = match sessions.entry(token) {
            Entry::Occupied(entry) => {
                let draft = entry.into_mut();
                // Only this locked map can issue attempts. A second strong
                // reference belongs to a write that has not finished yet.
                if draft.id != id || Arc::strong_count(draft) != 1 {
                    return Err(unavailable());
                }
                draft
            }
            Entry::Vacant(entry) => {
                let password = generate().map_err(|_| {
                    Error::new("无法生成密码，请重试。")
                        .with_message_key("migration.generateFailed")
                })?;
                entry.insert(Arc::new(Draft {
                    id,
                    password: Password(password),
                }))
            }
        };
        Ok(ExportAttempt {
            sessions: self.clone(),
            token,
            draft: draft.clone(),
        })
    }

    pub fn discard(&self, token: Uuid) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&token);
    }

    pub fn clear(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

impl ExportAttempt {
    pub fn write(
        self,
        engine: &Arc<Engine>,
        path: String,
        scope: ExportScope,
    ) -> Result<ExportReceipt> {
        // Use the ordinary engine path for live process checks, maintenance gates
        // and redacted operation logs. On failure the dialog retains its draft.
        let response = engine.execute(Request::ExportInstance {
            id: self.draft.id.clone(),
            password: self.draft.password.clone(),
            path: path.clone(),
            scope,
        })?;
        self.finish(response["path"].as_str().map_or(path, str::to_owned))
    }

    fn finish(self, path: String) -> Result<ExportReceipt> {
        let mut sessions = self.sessions.0.lock().map_err(|_| unavailable())?;
        // Closing or reloading the window may have invalidated this attempt.
        if !sessions
            .get(&self.token)
            .is_some_and(|entry| Arc::ptr_eq(entry, &self.draft))
        {
            return Err(unavailable());
        }
        sessions.remove(&self.token);
        let draft = Arc::try_unwrap(self.draft).map_err(|_| unavailable())?;
        Ok(ExportReceipt {
            path,
            password: draft.password.0,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{logging, models::Profile};
    use serde_json::json;
    use std::{fs, path::Path};

    #[test]
    fn generation_failure_is_retryable_and_drafts_are_isolated() {
        let sessions = Arc::new(ExportSessions::default());
        let token = Uuid::new_v4();
        let failure = sessions
            .acquire(token, "one".into(), || Err(Error::new("rng")))
            .err()
            .unwrap();
        assert_eq!(failure.message_key, Some("migration.generateFailed"));
        assert!(sessions.0.lock().unwrap().is_empty());

        let first = sessions.begin(token, "one".into()).unwrap();
        assert!(sessions.begin(token, "one".into()).is_err());
        let other = sessions.begin(Uuid::new_v4(), "one".into()).unwrap();
        assert!(!Arc::ptr_eq(&first.draft, &other.draft));
        let weak = Arc::downgrade(&first.draft);
        drop(first);
        assert!(sessions.begin(token, "two".into()).is_err());
        let retry = sessions
            .acquire(token, "one".into(), || panic!("regenerated"))
            .unwrap();
        assert!(weak.ptr_eq(&Arc::downgrade(&retry.draft)));
        drop(retry);
        sessions.discard(token);
        assert!(weak.upgrade().is_none());
        let fresh = sessions.begin(token, "one".into()).unwrap();
        assert!(!weak.ptr_eq(&Arc::downgrade(&fresh.draft)));
        sessions.clear();
        drop((fresh, other));
        assert!(sessions.0.lock().unwrap().is_empty());
    }

    #[test]
    fn closing_a_dialog_invalidates_an_in_flight_receipt_without_affecting_a_new_one() {
        let sessions = Arc::new(ExportSessions::default());
        let token = Uuid::new_v4();
        let old = sessions.begin(token, "one".into()).unwrap();
        sessions.discard(token);
        let new = sessions.begin(token, "one".into()).unwrap();
        assert!(old.finish("old".into()).is_err());
        assert_eq!(new.finish("new".into()).unwrap().path, "new");
        let old = sessions.begin(token, "one".into()).unwrap();
        sessions.clear();
        assert!(old.finish("stale".into()).is_err());
    }

    #[test]
    fn collision_retry_returns_the_actual_package_password_only_on_success() {
        let dir = tempfile::tempdir().unwrap();
        let engine =
            Engine::new(dir.path().join("manager"), std::env::current_exe().unwrap()).unwrap();
        let root = dir.path().join("profile");
        let saved = engine
            .execute(Request::SaveProfile {
                profile: serde_json::from_value(json!({
                    "app":"chatgpt", "source":"managed", "root":root, "name":"Test", "note":"",
                    "color":"#be185d", "proxy":{ "mode":"direct", "url":"" }
                }))
                .unwrap(),
                id: None,
            })
            .unwrap();
        let profile: Profile = serde_json::from_value(saved["profile"].clone()).unwrap();
        let home = Path::new(&profile.root).join("codex-home");
        fs::write(home.join("config.toml"), super::super::FILE_LOGIN_CONFIG).unwrap();
        let auth = br#"{"OPENAI_API_KEY":"synthetic-test-value"}"#;
        fs::write(home.join("auth.json"), auth).unwrap();
        let sessions = Arc::new(ExportSessions::default());
        let token = Uuid::new_v4();
        let occupied = dir.path().join("exists.mawemig");
        fs::write(&occupied, "keep").unwrap();
        let attempt = sessions.begin(token, profile.id.clone()).unwrap();
        let original = attempt.draft.password.clone();
        let error = attempt
            .write(
                &engine,
                occupied.to_string_lossy().into_owned(),
                ExportScope::Login,
            )
            .err()
            .unwrap();
        assert!(
            !serde_json::to_string(&error)
                .unwrap()
                .contains(original.0.as_str())
        );
        assert_eq!(fs::read_to_string(&occupied).unwrap(), "keep");

        let output = dir.path().join("new.mawemig");
        let retry = sessions
            .acquire(token, profile.id, || panic!("regenerated"))
            .unwrap();
        let receipt = retry
            .write(
                &engine,
                output.to_string_lossy().into_owned(),
                ExportScope::Login,
            )
            .unwrap();
        assert!(sessions.0.lock().unwrap().is_empty());
        assert_eq!(Path::new(&receipt.path), output);
        assert!(receipt.password.as_str() == original.0.as_str());
        let destination = dir.path().join("restored");
        engine
            .execute(Request::ImportInstance {
                path: receipt.path,
                destination: crate::migration::ImportDestination {
                    name: "Restored".into(),
                    root: destination.to_string_lossy().into_owned(),
                    ..Default::default()
                },
                password: Password(receipt.password.clone()),
                scope: crate::migration::ImportScope::Package,
            })
            .unwrap();
        assert_eq!(
            fs::read(destination.join("codex-home/auth.json")).unwrap(),
            auth
        );
        let logs = serde_json::to_string(&logging::read(&engine.storage.data)).unwrap();
        assert!(logs.contains("exportInstance"));
        assert!(!logs.contains(receipt.password.as_str()));
        assert!(
            !fs::read_to_string(engine.storage.data.join("config.json"))
                .unwrap()
                .contains(receipt.password.as_str())
        );
    }
}
