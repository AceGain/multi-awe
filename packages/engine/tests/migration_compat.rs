use multi_awe_engine::{Engine, Request, models::*};
use serde_json::json;
use std::fs;

#[test]
fn imports_both_maweb03_header_layouts() {
    // Each named revision generated its package from a synthetic profile.
    let fixtures: [(&str, &str, &[u8], &str); 3] = [
        (
            "antigravity-flat",
            ANTIGRAVITY,
            include_bytes!("fixtures/antigravity-data-v3-725e43a.mawemig"),
            "home/.gemini/antigravity/fixture.txt",
        ),
        (
            "claude-flat",
            CLAUDE,
            include_bytes!("fixtures/claude-data-v3-725e43a.mawemig"),
            "claude-config/projects/fixture.txt",
        ),
        (
            "claude-nested",
            CLAUDE,
            include_bytes!("fixtures/claude-data-v3-7a9c7a9.mawemig"),
            "claude-config/projects/fixture.txt",
        ),
    ];
    let temp = tempfile::tempdir().unwrap();
    let engine = Engine::new(
        temp.path().join("manager"),
        std::env::current_exe().unwrap(),
    )
    .unwrap();

    for (fixture, app, bytes, backend_file) in fixtures {
        let package = temp.path().join(format!("{fixture}.mawemig"));
        let root = temp.path().join(fixture);
        fs::write(&package, bytes).unwrap();
        let request: Request = serde_json::from_value(json!({
            "action": "importInstance",
            "app": app,
            "path": package,
            "password": "synthetic-maweb03-test-password",
            "scope": "package",
            "root": root,
            "name": format!("Imported {fixture}"),
        }))
        .unwrap();
        let imported = engine.execute(request).unwrap();

        assert_eq!(imported["profile"]["app"], app);
        assert_eq!(imported["profile"]["note"], "Legacy fixture");
        assert_eq!(imported["profile"]["color"], "#153456");
        for file in ["desktop-data/fixture.txt", backend_file] {
            assert_eq!(
                fs::read(root.join(file)).unwrap().as_slice(),
                b"Synthetic migration data\n",
            );
        }
    }
}
