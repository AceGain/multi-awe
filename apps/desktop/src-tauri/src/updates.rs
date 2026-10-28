use crate::{AppState, assistant::AssistantServer};
use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const EVENT: &str = "desktop-update";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    revision: u64,
    current_version: String,
    phase: Phase,
    version: Option<String>,
    notes: Option<String>,
    downloaded: u64,
    total: Option<u64>,
    detail: Option<String>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Unconfigured,
    Idle,
    Checking,
    Current,
    Available,
    Downloading,
    Ready,
    Installing,
    CheckFailed,
    DownloadFailed,
    InstallFailed,
}

struct Release {
    status: Status,
    update: Option<Update>,
    payload: Option<Vec<u8>>,
}

struct Updates {
    operation: tokio::sync::Mutex<()>,
    release: Mutex<Release>,
}

impl Updates {
    fn status(&self) -> Status {
        self.release
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .status
            .clone()
    }

    fn publish(&self, app: &AppHandle, change: impl FnOnce(&mut Release)) {
        let status = {
            let mut release = self.release.lock().unwrap_or_else(|e| e.into_inner());
            change(&mut release);
            release.status.revision += 1;
            release.status.clone()
        };
        let _ = app.emit(EVENT, status);
    }
}

pub(crate) fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let configured = app.config().plugins.0.get("updater").is_some();
    app.manage(Updates {
        operation: tokio::sync::Mutex::new(()),
        release: Mutex::new(Release {
            status: Status {
                revision: 0,
                current_version: app.package_info().version.to_string(),
                phase: if configured {
                    Phase::Idle
                } else {
                    Phase::Unconfigured
                },
                version: None,
                notes: None,
                downloaded: 0,
                total: None,
                detail: None,
            },
            update: None,
            payload: None,
        }),
    });
    if configured {
        app.handle().plugin(
            tauri_plugin_updater::Builder::new()
                .default_version_comparator(|current, remote| {
                    remote.version.pre.is_empty() && remote.version > current
                })
                .build(),
        )?;
        let handle = app.handle().clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(3)).await;
            let mut schedule = tokio::time::interval(Duration::from_secs(24 * 60 * 60));
            schedule.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                schedule.tick().await;
                check(&handle, false).await;
            }
        });
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn update_status(app: AppHandle) -> Status {
    app.state::<Updates>().status()
}

async fn find_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app
        .updater_builder()
        .restart_after_install(false)
        .installer_arg("/R")
        .build()
        .map_err(|error| error.to_string())?;
    tokio::time::timeout(Duration::from_secs(20), updater.check())
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

async fn check(app: &AppHandle, manual: bool) {
    let state = app.state::<Updates>();
    let Ok(_operation) = state.operation.try_lock() else {
        return;
    };
    if matches!(state.status().phase, Phase::Unconfigured)
        || !manual && matches!(state.status().phase, Phase::Ready | Phase::InstallFailed)
    {
        return;
    }
    state.publish(app, |release| {
        release.status.phase = Phase::Checking;
        release.status.detail = None;
    });
    let result = find_update(app).await;
    state.publish(app, |release| match result {
        Ok(update) => {
            release.status.version = update.as_ref().map(|update| update.version.clone());
            release.status.notes = update.as_ref().and_then(|update| update.body.clone());
            release.status.phase = if update.is_some() {
                Phase::Available
            } else {
                Phase::Current
            };
            release.update = update;
            release.payload = None;
        }
        Err(error) => {
            release.status.phase = Phase::CheckFailed;
            release.status.detail = Some(error);
            release.status.version = None;
            release.status.notes = None;
            release.update = None;
            release.payload = None;
        }
    });
}

#[tauri::command]
pub(crate) async fn check_update(app: AppHandle) {
    check(&app, true).await;
}

#[tauri::command]
pub(crate) async fn download_update(app: AppHandle, version: String) -> bool {
    let state = app.state::<Updates>();
    let Ok(_operation) = state.operation.try_lock() else {
        return false;
    };
    let Some(update) = state
        .release
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .update
        .clone()
        .filter(|update| update.version == version)
    else {
        return false;
    };
    state.publish(&app, |release| {
        release.status.phase = Phase::Downloading;
        release.status.downloaded = 0;
        release.status.total = None;
        release.status.detail = None;
        release.payload = None;
    });
    let mut downloaded = 0u64;
    let mut reported = 0u64;
    let download = update.download(
        |chunk, total| {
            downloaded += chunk as u64;
            if reported == 0 || downloaded - reported >= 512 * 1024 || total == Some(downloaded) {
                reported = downloaded;
                state.publish(&app, |release| {
                    release.status.downloaded = downloaded;
                    release.status.total = total;
                });
            }
        },
        || {},
    );
    let result = tokio::time::timeout(Duration::from_secs(15 * 60), download)
        .await
        .map_err(|error| error.to_string())
        .and_then(|result| result.map_err(|error| error.to_string()));
    let ready = result.is_ok();
    state.publish(&app, |release| match result {
        Ok(payload) => {
            release.status.phase = Phase::Ready;
            release.payload = Some(payload);
        }
        Err(error) => {
            release.status.phase = Phase::DownloadFailed;
            release.status.detail = Some(error);
        }
    });
    ready
}

#[tauri::command]
pub(crate) async fn install_update(app: AppHandle, version: String) {
    let state = app.state::<Updates>();
    let Ok(_operation) = state.operation.try_lock() else {
        return;
    };
    let (update, payload) = {
        let mut release = state.release.lock().unwrap_or_else(|e| e.into_inner());
        let Some(update) = release
            .update
            .clone()
            .filter(|update| update.version == version)
        else {
            return;
        };
        let Some(payload) = release.payload.take() else {
            return;
        };
        (update, payload)
    };
    state.publish(&app, |release| {
        release.status.phase = Phase::Installing;
        release.status.detail = None;
    });
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let engine = handle.state::<AppState>().engine.clone();
        // The monitor acquires the storage lock during a scan. Stop it before
        // waiting for a writer; keep the lock until the installer takes over.
        engine.stop_monitor();
        let result = engine
            .storage
            .lock()
            .map_err(|error| error.to_string())
            .and_then(|_lock| {
                handle.state::<AssistantServer>().stop();
                update.install(&payload).map_err(|error| error.to_string())
            });
        engine.start_monitor();
        (payload, result)
    })
    .await;
    state.publish(&app, |release| {
        release.status.phase = Phase::InstallFailed;
        match result {
            Ok((payload, result)) => {
                release.payload = Some(payload);
                release.status.detail = result.err();
            }
            Err(error) => release.status.detail = Some(error.to_string()),
        }
    });
}
