use multi_awe_engine::{models::ANTIGRAVITY, platform::windows::installation};
use std::path::Path;

#[path = "support/desktop_pair.rs"]
mod desktop_pair;

#[test]
#[ignore = "Requires Antigravity for Windows and launches two temporary local instances"]
fn isolated_desktop_and_language_server_lifecycle() {
    let installed = installation::for_app(ANTIGRAVITY).expect("installed standalone Antigravity");
    assert_ne!(installed.version, "unknown");
    desktop_pair::isolated_lifecycle(ANTIGRAVITY, "Antigravity", |snapshot, profile| {
        let root = Path::new(&profile.root);
        snapshot.processes.iter().any(|process| {
            process.profile_id.as_deref() == Some(&profile.id)
                && process.name.eq_ignore_ascii_case("language_server.exe")
        }) && root.join("desktop-data/app_storage.json").is_file()
            && root
                .join("home/.gemini/antigravity/conversation_summaries.db")
                .is_file()
    });
}
