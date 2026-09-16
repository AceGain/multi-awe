use multi_awe_engine::models::CLAUDE;
use std::path::Path;

#[path = "support/desktop_pair.rs"]
mod desktop_pair;

#[test]
#[ignore = "Requires Claude Desktop for Windows and launches two temporary local instances"]
fn isolated_desktop_lifecycle() {
    desktop_pair::isolated_lifecycle(CLAUDE, "Claude", |snapshot, profile| {
        let desktop = Path::new(&profile.root).join("desktop-data");
        let renderer = snapshot.processes.iter().any(|process| {
            process.profile_id.as_deref() == Some(&profile.id)
                && process.role == "child"
                && process.command.contains("--type=renderer")
        });
        // Only Electron creates these Chromium state files. Check metadata of the test
        // profile to verify real writes without opening any account data.
        renderer
            && [
                "Local State",
                "Preferences",
                "Local Storage/leveldb/CURRENT",
            ]
            .iter()
            .any(|name| {
                desktop
                    .join(name)
                    .metadata()
                    .is_ok_and(|m| m.is_file() && m.len() > 0)
            })
    });
}
