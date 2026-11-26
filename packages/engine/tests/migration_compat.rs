use multi_awe_engine::{Engine, Request, models::*};
use serde_json::json;
use std::fs;

#[test]
fn imports_flat_maweb03_headers_exported_by_725e43a() {
    // The original engine generated these packages from synthetic profiles.
    let fixtures: [(&str, &[u8], &str); 2] = [
        (
            ANTIGRAVITY,
            include_bytes!("fixtures/antigravity-data-v3-725e43a.mawemig"),
            "home/.gemini/antigravity/fixture.txt",
        ),
        (
            CLAUDE,
            include_bytes!("fixtures/claude-data-v3-725e43a.mawemig"),
            "claude-config/projects/fixture.txt",
        ),
    ];
    let temp = tempfile::tempdir().unwrap();
    let engine = Engine::new(
        temp.path().join("manager"),
        std::env::current_exe().unwrap(),
    )
    .unwrap();

    for (app, bytes, backend_file) in fixtures {
        let package = temp.path().join(format!("{app}.mawemig"));
        let root = temp.path().join(app);
        fs::write(&package, bytes).unwrap();
        let request: Request = serde_json::from_value(json!({
            "action": "importInstance",
            "app": app,
            "path": package,
            "password": "synthetic-maweb03-test-password",
            "scope": "package",
            "root": root,
            "name": format!("Imported {app}"),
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
