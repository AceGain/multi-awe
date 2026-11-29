use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

pub(crate) fn updater_plugin() -> tauri_plugin_updater::Builder {
    tauri_plugin_updater::Builder::new().default_version_comparator(|current, remote| {
        remote.version.pre.is_empty() && remote.version > current
    })
}

// The manifest is public and unsigned. Only fetch the matching asset from
// the configured GitHub repository. Tauri then verifies its bytes and version.
pub(crate) fn validate_asset(endpoint: &str, version: &str, url: &str) -> Result<(), String> {
    if let Some(base) = endpoint.strip_suffix("/releases/latest/download/latest.json") {
        let expected =
            format!("{base}/releases/download/v{version}/MultiAWE_{version}_x64-setup.exe");
        if url != expected {
            return Err("Unexpected GitHub release asset URL".into());
        }
    }
    Ok(())
}

pub(crate) async fn find_update<R: tauri::Runtime>(
    app: &AppHandle<R>,
) -> Result<Option<Update>, String> {
    let updater = app
        .updater_builder()
        .restart_after_install(false)
        .installer_arg("/R")
        .build()
        .map_err(|error| error.to_string())?;
    let update = tokio::time::timeout(Duration::from_secs(20), updater.check())
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    if let Some(release) = &update {
        let endpoint = app.config().plugins.0["updater"]["endpoints"][0]
            .as_str()
            .ok_or("Missing update endpoint")?;
        validate_asset(endpoint, &release.version, release.download_url.as_str())?;
    }
    Ok(update)
}
