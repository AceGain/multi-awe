use crate::{
    Engine, Request,
    error::{Error, Result},
    models::LaunchOutcome,
};
use serde_json::{Value, json};
use std::sync::Arc;

impl Request {
    pub(crate) fn creates_profile(&self) -> bool {
        matches!(
            self,
            Self::SaveProfile { id: None, .. } | Self::ImportInstance { .. }
        )
    }
}

impl Engine {
    /// Complete the write before invoking the normal start command. Starting
    /// uses a fresh lock and its own lifecycle checks, sampling and log entry.
    pub fn execute_with_launch(
        self: &Arc<Self>,
        request: Request,
        expected_revision: Option<u32>,
        start: impl FnOnce(Request) -> Result<Value>,
    ) -> Result<Value> {
        let creating = request.creates_profile();
        let mut result = self.execute_checked(request, expected_revision)?;
        if creating {
            let launch = result
                .pointer("/profile/id")
                .and_then(Value::as_str)
                .ok_or_else(|| Error::new("实例不存在，可能已被移除。"))
                .and_then(|id| start(Request::Start { id: id.into() }));
            // The profile is committed. A failed launch must never prompt a
            // retry of the original write, especially for credential imports.
            result["launch"] = json!(match launch {
                Ok(notice) => LaunchOutcome::Submitted { notice },
                Err(error) => LaunchOutcome::Failed { error },
            });
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Profile, ProfileInput};

    fn new_source() -> ProfileInput {
        serde_json::from_value(json!({
            "app": "chatgpt", "source": "default", "root": "",
            "name": "Origin", "note": "", "color": "#be185d",
            "proxy": { "mode": "system", "url": "" }
        }))
        .unwrap()
    }

    #[test]
    fn edits_report_pending_proxy_against_the_last_launch_before_resampling() {
        let temp = tempfile::tempdir().unwrap();
        let engine =
            Engine::new(temp.path().join("data"), std::env::current_exe().unwrap()).unwrap();
        let saved = engine
            .execute(Request::SaveProfile {
                id: None,
                profile: new_source(),
            })
            .unwrap();
        let id = saved["profile"]["id"].as_str().unwrap();
        for (mode, pending) in [("direct", true), ("system", false)] {
            {
                let mut sample = engine.snapshot.lock().unwrap();
                let runtime = &mut sample.as_mut().unwrap().profiles[0];
                runtime.state = "running".into();
                runtime.applied_proxy = Some(new_source().proxy);
                runtime.proxy_pending = !pending;
            }
            let mut profile = new_source();
            profile.proxy.mode = mode.into();
            let edit = engine
                .execute(Request::SaveProfile {
                    id: Some(id.into()),
                    profile,
                })
                .unwrap();
            assert_eq!(edit["proxyPending"], pending);
            assert!(edit["config"]["profiles"][0].get("proxyPending").is_none());
        }
    }

    #[test]
    fn only_a_successful_create_starts_once_and_only_after_persistence() {
        let temp = tempfile::tempdir().unwrap();
        let engine =
            Engine::new(temp.path().join("data"), std::env::current_exe().unwrap()).unwrap();
        let revision = engine.storage.read().unwrap().revision;
        let create = || Request::SaveProfile {
            profile: new_source(),
            id: None,
        };
        let saved = engine
            .execute_with_launch(create(), Some(revision), |request| {
                let Request::Start { id } = request else {
                    panic!("expected start")
                };
                let _lock = engine.storage.lock().unwrap();
                assert_eq!(engine.storage.read().unwrap().profiles[0].id, id);
                Ok(crate::notice("native.startRequested", "启动请求已提交。"))
            })
            .unwrap();
        assert_eq!(saved["launch"]["status"], "submitted");
        assert_eq!(
            saved["launch"]["notice"]["messageKey"],
            "native.startRequested"
        );
        let profile: Profile = serde_json::from_value(saved["profile"].clone()).unwrap();
        let edit = Request::SaveProfile {
            id: Some(profile.id),
            profile: profile.input,
        };
        let edited = engine
            .execute_with_launch(edit, None, |_| panic!("edit launched"))
            .unwrap();
        assert!(edited.get("launch").is_none());
        let stale = engine
            .execute_with_launch(create(), Some(revision), |_| panic!("conflict launched"))
            .unwrap_err();
        assert_eq!(stale.code, "CONFLICT");
        assert!(
            engine
                .execute_with_launch(create(), None, |_| panic!("duplicate launched"))
                .is_err()
        );
        assert_eq!(engine.storage.read().unwrap().profiles.len(), 1);
    }

    #[test]
    fn failed_launch_keeps_the_saved_profile_and_structured_error() {
        let temp = tempfile::tempdir().unwrap();
        let engine =
            Engine::new(temp.path().join("data"), std::env::current_exe().unwrap()).unwrap();
        let saved = engine
            .execute_with_launch(
                Request::SaveProfile {
                    profile: new_source(),
                    id: None,
                },
                None,
                |_| Err(Error::new("busy").with_message_key("native.instanceBusy")),
            )
            .unwrap();
        assert_eq!(saved["launch"]["status"], "failed");
        assert_eq!(
            saved["launch"]["error"]["messageKey"],
            "native.instanceBusy"
        );
        assert_eq!(
            engine.storage.read().unwrap().profiles[0].id,
            saved["profile"]["id"]
        );
    }
}
