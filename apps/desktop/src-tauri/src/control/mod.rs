mod operations;
use crate::{AppState, commands, lifecycle, session};
use mawe_protocol::{pipe::Endpoint, *};
use multi_awe_engine::{error::Error, logging, models::Config};
use operations::{Action, target};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::AsyncReadExt,
    net::windows::named_pipe::NamedPipeServer,
    sync::{RwLock, Semaphore, oneshot},
    time::{sleep, timeout},
};

struct Pending {
    view: Value,
    answer: oneshot::Sender<bool>,
}
#[derive(Default)]
pub struct Control {
    pending: Mutex<Option<Pending>>,
    pub update: RwLock<()>,
}
#[tauri::command]
pub fn cli_paths(app: AppHandle) -> Value {
    let state = app.state::<AppState>();
    let root = state.engine.executable.parent().unwrap();
    integration_paths(root)
}

fn integration_paths(root: &std::path::Path) -> Value {
    json!({
        "path": root.join("cli").join("mawe.exe"),
        "skill": root.join("skills").join("multiawe"),
    })
}

#[test]
fn integration_paths_use_windows_separators() {
    let paths = integration_paths(std::path::Path::new(r"C:\Program Files\MultiAWE"));
    assert_eq!(paths["path"], r"C:\Program Files\MultiAWE\cli\mawe.exe");
    assert_eq!(paths["skill"], r"C:\Program Files\MultiAWE\skills\multiawe");
}

#[tauri::command]
pub fn cli_pending(state: tauri::State<Control>) -> Option<Value> {
    state
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .map(|p| p.view.clone())
}
#[tauri::command]
pub fn cli_answer(state: tauri::State<Control>, nonce: String, allow: bool) -> bool {
    let mut entry = state.pending.lock().unwrap();
    if entry.as_ref().is_some_and(|p| p.view["nonce"] == nonce) {
        return entry.take().unwrap().answer.send(allow).is_ok();
    }
    false
}
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = serve(app).await {
            log::error!("CLI listener unavailable: {e}")
        }
    });
}
async fn serve(app: AppHandle) -> std::io::Result<()> {
    let ep = Endpoint::local()?;
    let slots = Arc::new(Semaphore::new(12));
    let mut listener = ep.listen(true)?;
    loop {
        let permit = slots.clone().acquire_owned().await.unwrap();
        listener.connect().await?;
        let mut conn = std::mem::replace(&mut listener, ep.listen(false)?);
        if ep.verify_client(&conn).is_err() {
            continue;
        }
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let Ok(Ok(bytes)) =
                timeout(Duration::from_secs(3), receive(&mut conn, MAX_REQUEST)).await
            else {
                return;
            };
            let Ok(call) = serde_json::from_slice::<Call>(&bytes) else {
                return;
            };
            let result = run(&handle, &call, &mut conn).await;
            let exit = result.is_ok() && !call.dry_run && call.command == "manager exit";
            let response = reply(&call.request_id, result);
            let _ = timeout(
                Duration::from_secs(3),
                send(&mut conn, &response, MAX_REPLY),
            )
            .await;
            if exit {
                sleep(Duration::from_millis(100)).await;
                handle.exit(0)
            }
        });
    }
}
fn busy() -> Failure {
    fail("BUSY", "An update or confirmation is already in progress.")
}
fn engine_error(e: Error) -> Failure {
    fail(
        &e.code,
        "MultiAWE could not complete the operation. Check the manager locally.",
    )
}
#[test]
fn desktop_warnings_match_the_confirmed_operation() {
    assert_eq!(warning_key(true, "replace"), "cli.local");
    for (impact, key) in [
        ("hideSource", "cli.hide"),
        ("unregisterKeepFiles", "cli.remove"),
        ("replace", "cli.replace"),
        ("titles", "cli.titles"),
        ("interrupt", "cli.warning"),
        ("requestedAction", "cli.warning"),
    ] {
        assert_eq!(warning_key(false, impact), key);
    }
}

fn warning_key(form: bool, impact: &str) -> &'static str {
    if form {
        return "cli.local";
    }
    match impact {
        "hideSource" => "cli.hide",
        "unregisterKeepFiles" => "cli.remove",
        "replace" => "cli.replace",
        "titles" => "cli.titles",
        _ => "cli.warning",
    }
}
async fn config(app: &AppHandle) -> Result<Config> {
    let engine = app.state::<AppState>().engine.clone();
    tauri::async_runtime::spawn_blocking(move || engine.storage.read())
        .await
        .map_err(|_| busy())?
        .map_err(engine_error)
}
async fn approve(
    app: &AppHandle,
    c: &Call,
    mut view: Value,
    conn: &mut NamedPipeServer,
) -> Result<()> {
    if !c.interactive {
        return Err(fail(
            "APPROVAL_REQUIRED",
            "Use --interactive and confirm in MultiAWE.",
        ));
    }
    let state = app.state::<Control>();
    let nonce = request_id();
    view["nonce"] = json!(nonce);
    let (tx, rx) = oneshot::channel();
    {
        let mut p = state.pending.lock().unwrap();
        if p.is_some() {
            return Err(busy());
        }
        *p = Some(Pending { view, answer: tx });
    }
    lifecycle::show(app);
    let _ = app.emit("cli-pending", ());
    // A closed caller can never leave an outstanding authorization behind.
    let answer = tokio::select! {
    biased;
    _=conn.read_u8()=>false,
    result=timeout(Duration::from_secs(c.timeout.into()),rx)=>matches!(result,Ok(Ok(true))),
    };
    {
        let mut p = state.pending.lock().unwrap();
        if p.as_ref().is_some_and(|x| x.view["nonce"] == nonce) {
            *p = None
        }
    }
    let _ = app.emit("cli-pending", ());
    if !answer {
        return Err(fail("DENIED", "Confirmation declined or expired."));
    }
    Ok(())
}
async fn run(app: &AppHandle, c: &Call, conn: &mut NamedPipeServer) -> Result<Value> {
    let spec = c.validate()?;
    let control = app.state::<Control>();
    let _permit = control.update.try_read().map_err(|_| busy())?;
    let cfg = config(app).await?;
    let p = target(c, &cfg)?;
    // Pin the maintenance plan before waiting for interactive approval.
    let plan_revision = if c.command == "maintenance configure" {
        let plan = commands::dispatch(
            app.clone(),
            multi_awe_engine::Request::GetSessionMaintenance,
            Some(cfg.revision),
        )
        .await
        .map_err(engine_error)?;
        serde_json::from_value(plan["planRevision"].clone()).map_err(|_| busy())?
    } else {
        0
    };
    let action = operations::plan(c, &cfg, plan_revision)?;
    let needs = matches!(spec.policy, Policy::Confirm | Policy::Form);
    let impact = match c.command.as_str() {
        "instance remove" if p.is_some_and(|p| p.source == "default") => "hideSource",
        "instance remove" => "unregisterKeepFiles",
        "source hide" => "hideSource",
        "instance stop" | "instance restart" | "instance force-stop" => "interrupt",
        "config restore" | "config reset" | "maintenance configure" | "source review" => "replace",
        "codex list" => "titles",
        _ => "requestedAction",
    };
    let mut view = json!({
        "requestId": c.request_id, "command": c.command, "args": c.args, "revision": cfg.revision,
        "impact":impact,
        "target":p.map(|p|json!({"id":p.id,"name":p.name,"source":p.source,"app":p.app})),
        "approvalRequired":needs,"form":spec.policy==Policy::Form
    });
    if c.dry_run {
        return Ok(view);
    }
    if needs {
        // Keep the command-line preview independent of desktop translation keys.
        view["warningKey"] = json!(warning_key(spec.policy == Policy::Form, impact));
        approve(app, c, view, conn).await?;
        if config(app).await?.revision != cfg.revision {
            return Err(fail("CONFLICT", "Configuration changed. Preview again."));
        }
    }
    let result = perform(app, c, action, &cfg).await;
    if spec.policy != Policy::Read {
        let outcome = result.as_ref().err().map(|e| e.code.as_str()).unwrap_or(
            if spec.policy == Policy::Form {
                "FORM_OPENED"
            } else {
                "ACCEPTED"
            },
        );
        let state = app.state::<AppState>();
        let _ = logging::write(
            &state.engine.storage.data,
            c.get("id"),
            "cli",
            &format!("{}|{}|{}", c.request_id, c.command, outcome),
        );
        let _ = app.emit("cli-changed", ());
    }
    result
}
async fn perform(app: &AppHandle, c: &Call, action: Action, cfg: &Config) -> Result<Value> {
    let id = c.arg("id").to_owned();
    let response = match action {
        Action::Engine(request) => {
            let data = commands::dispatch(app.clone(), *request, Some(cfg.revision))
                .await
                .map_err(engine_error)?;
            operations::project(c, cfg, data)?
        }
        Action::Open => {
            lifecycle::show(app);
            if let Some(id) = c.get("profile") {
                session::enqueue(app, session::Launch::Details(id.into()));
            }
            json!({"accepted":true})
        }
        Action::Exit => json!({"accepted":true}),
        Action::Migration(kind) => {
            app.emit("cli-form", json!({"kind":kind,"id":id}))
                .map_err(|_| busy())?;
            json!({"status":"formOpened","completed":false})
        }
        Action::Chats => {
            let chats = commands::recent_codex_chats(app.clone(), id.clone())
                .await
                .map_err(engine_error)?;
            json!({"chats":chats.into_iter().map(|x|json!({"id":x.id,"title":x.title})).collect::<Vec<_>>()})
        }
        Action::Thread(thread) => {
            if let Some(t) = thread
                && !commands::recent_codex_chats(app.clone(), id.clone())
                    .await
                    .map_err(engine_error)?
                    .iter()
                    .any(|chat| chat.id == t.to_string())
            {
                return Err(fail(
                    "NOT_FOUND",
                    "Thread is not in this instance's recent list.",
                ));
            }
            commands::open_codex_thread(app.clone(), id.clone(), thread.map(|t| t.to_string()))
                .await
                .map_err(engine_error)?;
            json!({"accepted":true})
        }
    };
    if c.wait {
        let expected = if matches!(c.command.as_str(), "instance start" | "instance restart") {
            "running"
        } else {
            "stopped"
        };
        return timeout(Duration::from_secs(c.timeout.into()), async {
            loop {
                let engine = app.state::<AppState>().engine.clone();
                let snapshot = tauri::async_runtime::spawn_blocking(move || engine.refresh())
                    .await
                    .map_err(|_| busy())?
                    .map_err(engine_error)?;
                if let Some(p) = snapshot.profiles.iter().find(|p| p.id == id) {
                    if p.state == expected {
                        return Ok(json!({"id":id,"state":expected}));
                    }
                    if p.state == "error" {
                        return Err(fail("ENGINE_ERROR", "Instance entered an error state."));
                    }
                }
                sleep(Duration::from_millis(500)).await;
            }
        })
        .await
        .map_err(|_| fail("TIMEOUT", "Check instance status."))?;
    }
    Ok(response)
}
