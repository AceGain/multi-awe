use crate::{AppState, commands, control};
use multi_awe_engine::{
    Request,
    error::{Error, Result},
    models::{Config, Snapshot},
};
use serde::Serialize;
use serde_json::Value;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Launch {
    Details(String),
    Start(String),
    FocusOrStart(String),
}

impl Launch {
    pub fn parse(args: &[String]) -> Option<Self> {
        let index = args.iter().position(|arg| arg == "--profile")?;
        let id = args.get(index + 1).cloned().unwrap_or_default();
        Some(if args.iter().any(|arg| arg == "--details") {
            Self::Details(id)
        } else if args.iter().any(|arg| arg == "--focus") {
            Self::FocusOrStart(id)
        } else {
            Self::Start(id)
        })
    }

    fn resolve(self, config: &Config, snapshot: Option<&Snapshot>) -> Destination {
        let (id, action) = match self {
            Self::Details(id) => (id, None),
            Self::Start(id) => (id, Some(Action::Start)),
            Self::FocusOrStart(id) => {
                let running = snapshot.is_some_and(|s| {
                    s.profiles
                        .iter()
                        .any(|p| p.id == id && p.capabilities.can_focus)
                });
                (
                    id,
                    Some(if running {
                        Action::Focus
                    } else {
                        Action::Start
                    }),
                )
            }
        };
        if config.profiles.iter().any(|p| p.id == id) {
            Destination::Open { id, action }
        } else {
            Destination::Missing
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Start,
    Focus,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Destination {
    Open { id: String, action: Option<Action> },
    Missing,
}

#[derive(Default)]
pub(crate) struct Session {
    launches: Mutex<Vec<Launch>>,
    hidden: AtomicBool,
    initial: Mutex<Option<oneshot::Receiver<Result<Value>>>>,
}

impl Session {
    pub fn new(args: &[String]) -> Self {
        Self {
            launches: Mutex::new(Launch::parse(args).into_iter().collect()),
            ..Self::default()
        }
    }

    pub fn hide(&self) {
        self.hidden.store(true, Ordering::Release);
    }

    pub fn show(&self) -> bool {
        self.hidden.swap(false, Ordering::AcqRel)
    }

    pub fn visible(&self, document_visible: bool) -> bool {
        document_visible && !self.hidden.load(Ordering::Acquire)
    }

    fn take(&self) -> Vec<Launch> {
        std::mem::take(&mut *self.launches.lock().unwrap())
    }

    pub fn initial(&self) -> Option<oneshot::Receiver<Result<Value>>> {
        self.initial.lock().unwrap().take()
    }
}

// Discover once even when the CLI starts a hidden manager. The pipe must not
// expose an empty inventory before discovery, or depend on a WebView render.
pub(crate) fn initialize(app: AppHandle) {
    let (send, receive) = oneshot::channel();
    *app.state::<Session>().initial.lock().unwrap() = Some(receive);
    tauri::async_runtime::spawn(async move {
        let inventory = commands::dispatch(app.clone(), Request::DiscoverSources, None).await;
        let _ = send.send(inventory);
        control::start(app);
    });
}

pub(crate) fn enqueue(app: &AppHandle, launch: Launch) {
    app.state::<Session>().launches.lock().unwrap().push(launch);
    // Only a wake-up. A launch arriving before the listener is ready stays queued.
    let _ = app.emit("launch-request", ());
}

#[tauri::command]
pub(crate) async fn take_launches(app: AppHandle) -> Result<Vec<Destination>> {
    let launches = app.state::<Session>().take();
    if launches.is_empty() {
        return Ok(Vec::new());
    }
    let engine = app.state::<AppState>().engine.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = engine.storage.read()?;
        let snapshot = engine.cached();
        Ok(launches
            .into_iter()
            .map(|launch| launch.resolve(&config, snapshot.as_ref()))
            .collect())
    })
    .await
    .map_err(|e| Error::new(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn args(raw: &str) -> Vec<String> {
        raw.split_whitespace().map(str::to_string).collect()
    }

    #[test]
    fn cold_and_warm_requests_are_drained_once_in_order() {
        let session = Session::new(&args("app --profile one"));
        session
            .launches
            .lock()
            .unwrap()
            .push(Launch::FocusOrStart("two".into()));
        assert_eq!(
            session.take(),
            [
                Launch::Start("one".into()),
                Launch::FocusOrStart("two".into())
            ]
        );
        assert!(session.take().is_empty());
        assert!(
            Session::new(&args("app --cli-background"))
                .take()
                .is_empty()
        );
        assert_eq!(
            Launch::parse(&args("--focus --profile x --details")),
            Some(Launch::Details("x".into()))
        );
    }

    #[test]
    fn resolve_uses_profile_membership_and_runtime_capabilities() {
        let config: Config = serde_json::from_value(json!({
            "version":1,"revision":1,"profiles":[{"id":"a","name":"A","app":"chatgpt","note":"",
            "root":"","source":"default","color":"#be185d","proxy":{"mode":"system","url":""},"createdAt":""}],
            "settings":{"theme":"auto","closeBehavior":"tray","defaultRoot":"C:/test","defaultProxy":{"mode":"system","url":""}}
        })).unwrap();
        let snapshot: Snapshot = serde_json::from_value(json!({
            "configRevision": 1, "sampledAt":"", "logicalProcessors":1, "processes":[],
            "profiles":[{"id":"a","state":"running","visible":false,"appearanceOwned":false}]
        }))
        .unwrap();
        let resolve =
            |raw: &str, sample| Launch::parse(&args(raw)).unwrap().resolve(&config, sample);
        assert_eq!(resolve("--profile", None), Destination::Missing);
        assert_eq!(
            resolve("--profile unknown --details", None),
            Destination::Missing
        );
        assert_eq!(
            resolve("--profile a --details", None),
            Destination::Open {
                id: "a".into(),
                action: None
            }
        );
        let start = Destination::Open {
            id: "a".into(),
            action: Some(Action::Start),
        };
        assert_eq!(resolve("--profile a --focus", None), start);
        assert_eq!(resolve("--profile a --focus", Some(&snapshot)), start);
        let mut snapshot = snapshot.clone();
        snapshot.profiles[0].capabilities.can_focus = true;
        assert_eq!(resolve("--profile a", Some(&snapshot)), start);
        assert_eq!(
            resolve("--profile a --focus", Some(&snapshot)),
            Destination::Open {
                id: "a".into(),
                action: Some(Action::Focus)
            }
        );
    }

    #[test]
    fn restoring_the_window_only_rediscovers_once_after_a_hide() {
        let state = Session::default();
        assert!(!state.show());
        assert!(state.visible(true));
        state.hide();
        assert!(!state.visible(true));
        assert!(state.show());
        assert!(!state.show());
        assert!(!state.visible(false));
        assert!(state.visible(true));
    }

    #[test]
    fn first_load_consumes_the_native_inventory_only_once() {
        let session = Session::default();
        let (send, receive) = oneshot::channel();
        *session.initial.lock().unwrap() = Some(receive);
        let mut first = session.initial().unwrap();
        assert!(session.initial().is_none());
        send.send(Ok(json!({"config":{"revision": 7}}))).unwrap();
        assert_eq!(first.try_recv().unwrap().unwrap()["config"]["revision"], 7);
    }
}
