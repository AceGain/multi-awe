#![cfg(all(windows, target_arch = "x86_64"))]

#[path = "../src/updates/feed.rs"]
mod feed;
use feed::{find_update, updater_plugin, validate_asset};
use serde_json::{Value, json};
use std::{env, fs, path::PathBuf};
use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};
use tauri_plugin_updater::UpdaterExt;

const UPGRADE_BASELINE: &str = "1.10.0";

fn config() -> Value {
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    config["plugins"]["updater"].clone()
}

fn app(config: Value, version: &str) -> tauri::App<MockRuntime> {
    let mut context = mock_context(noop_assets());
    context
        .config_mut()
        .plugins
        .0
        .insert("updater".into(), config);
    context.package_info_mut().version = version.parse().unwrap();
    mock_builder()
        .plugin(updater_plugin().build())
        .build(context)
        .unwrap()
}

#[test]
fn github_updates_are_stable_newer_and_from_the_same_release() {
    let config = config();
    let endpoint = config["endpoints"][0].as_str().unwrap();
    assert_eq!(
        endpoint,
        "https://github.com/AceGain/multi-awe/releases/latest/download/latest.json"
    );
    assert_eq!(config["requireSignedVersion"], true);
    let url = "https://github.com/AceGain/multi-awe/releases/download/v1.2.3/MultiAWE_1.2.3_x64-setup.exe";
    validate_asset(endpoint, "1.2.3", url).unwrap();
    assert!(validate_asset(endpoint, "1.2.4", url).is_err());
    assert!(validate_asset(endpoint, "1.2.3", &url.replace("AceGain", "another")).is_err());
    let app = app(config, "1.2.2");
    let updater = app.updater().unwrap();
    for (version, expected) in [
        ("1.2.1", false),
        ("1.2.2", false),
        ("1.2.3-beta.1", false),
        ("1.2.3", true),
    ] {
        let manifest = json!({
            "version": version,
            "platforms": {"windows-x86_64": {"url": url, "signature": "invalid"}}
        });
        let update = updater.restore_update(manifest).unwrap();
        assert_eq!(update.is_some(), expected, "{version}");
        if let Some(update) = update {
            assert!(update.verify(b"invalid").is_err());
        }
    }
}

#[test]
#[ignore = "run by the Windows release script with a signed installer"]
fn verify_release() {
    let output = PathBuf::from(env::var_os("MULTIAWE_RELEASE_DIR").unwrap());
    let overlay = fs::read(env::var_os("MULTIAWE_RELEASE_CONFIG").unwrap()).unwrap();
    let config = serde_json::from_slice::<Value>(&overlay).unwrap()["plugins"]["updater"].clone();
    let manifest: Value =
        serde_json::from_slice(&fs::read(output.join("latest.json")).unwrap()).unwrap();
    let version = env!("CARGO_PKG_VERSION");
    let name = format!("MultiAWE_{version}_x64-setup.exe");
    let assets = output.join(version);
    let app = app(config.clone(), UPGRADE_BASELINE);
    let updater = app.updater().unwrap();
    let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
    assert_eq!(update.version, version);
    validate_asset(
        config["endpoints"][0].as_str().unwrap(),
        version,
        update.download_url.as_str(),
    )
    .unwrap();
    assert_eq!(
        update.signature,
        fs::read_to_string(assets.join(format!("{name}.sig")))
            .unwrap()
            .trim()
    );
    let mut bytes = fs::read(assets.join(name)).unwrap();
    update.verify(&bytes).unwrap();
    let mut relabeled = manifest;
    relabeled["version"] = json!("99999.0.0");
    assert!(
        updater
            .restore_update(relabeled)
            .unwrap()
            .unwrap()
            .verify(&bytes)
            .is_err()
    );
    bytes[0] ^= 1;
    assert!(update.verify(&bytes).is_err());
}

#[test]
#[ignore = "checks the public GitHub feed and downloads the latest installer without installing it"]
fn verify_published_release() {
    let previous = app(config(), UPGRADE_BASELINE);
    let current = app(config(), env!("CARGO_PKG_VERSION"));
    tauri::async_runtime::block_on(async {
        let update = find_update(previous.handle()).await.unwrap().unwrap();
        assert_eq!(update.version, env!("CARGO_PKG_VERSION"));
        update.download(|_, _| {}, || {}).await.unwrap();
        assert!(find_update(current.handle()).await.unwrap().is_none());
    });
}
