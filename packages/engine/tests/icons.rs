use multi_awe_engine::{
    models::{ANTIGRAVITY, CHATGPT, CLAUDE, Profile},
    platform::windows::{icon, installation},
};
use std::{io::Cursor, path::Path};

#[test]
fn independent_lobe_icons_are_available_offline_in_profile_colors() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("assets");
    std::fs::create_dir(&dir).unwrap();
    let legacy = dir.join("test-be185d-1-rust.ico");
    std::fs::write(&legacy, b"legacy cache").unwrap();
    let mut profile: Profile = serde_json::from_value(serde_json::json!({
        "id":"test","createdAt":"","app":CHATGPT,"name":"Test","note":"",
        "color":"#be185d","source":"default","root":"","proxy":{"mode":"direct","url":""}
    }))
    .unwrap();
    for app in [CHATGPT, ANTIGRAVITY, CLAUDE] {
        profile.app = app.into();
        profile.source = "default".into();
        assert!(icon::ensure(temp.path(), &profile).is_err());
        let original = std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("assets/lobe/{app}.ico")),
        )
        .unwrap();
        let before = ico::IconDir::read(Cursor::new(original)).unwrap();
        assert_eq!(before.entries().len(), 16);
        profile.source = "managed".into();
        let colored = icon::ensure(temp.path(), &profile).unwrap();

        let after = ico::IconDir::read(std::fs::File::open(&colored).unwrap()).unwrap();
        assert_eq!(before.entries().len(), after.entries().len());
        for (a, b) in before.entries().iter().zip(after.entries()) {
            assert_eq!((a.width(), a.height()), (b.width(), b.height()));
            let (a, b) = (a.decode().unwrap(), b.decode().unwrap());
            for (a, b) in a
                .rgba_data()
                .chunks_exact(4)
                .zip(b.rgba_data().chunks_exact(4))
            {
                assert_eq!(a[3], b[3]);
                assert_eq!(&b[..3], &[190, 24, 93]);
            }
        }
        profile.color = "#345678".into();
        assert_ne!(colored, icon::ensure(temp.path(), &profile).unwrap());
        profile.color = "#be185d".into();
        assert_eq!(colored, icon::ensure(temp.path(), &profile).unwrap());
    }
    assert_eq!(std::fs::read(legacy).unwrap(), b"legacy cache");
}
#[test]
fn all_official_icon_frames_keep_alpha_and_dimensions() {
    let Some(installation) = installation::detect() else {
        eprintln!("No official icon installed; skipping pixel comparison");
        return;
    };
    let source = std::path::Path::new(&installation.path)
        .parent()
        .unwrap()
        .join("resources/icon-chatgpt.ico");
    if !source.is_file() {
        eprintln!("This installation does not ship a separate desktop ICO");
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let target = temp.path().join("colored.ico");
    icon::recolor(&source, &target, "#be185d").unwrap();
    let original = std::fs::read(source).unwrap();
    let colored = std::fs::read(target).unwrap();
    let before = ico::IconDir::read(Cursor::new(&original)).unwrap();
    let after = ico::IconDir::read(Cursor::new(&colored)).unwrap();
    assert!(!before.entries().is_empty());
    assert_eq!(before.entries().len(), after.entries().len());
    assert_eq!(&original[..6], &colored[..6]);
    for (index, (a, b)) in before.entries().iter().zip(after.entries()).enumerate() {
        let entry = 6 + index * 16;
        assert_eq!(&original[entry..entry + 8], &colored[entry..entry + 8]);
        let (a, b) = (a.decode().unwrap(), b.decode().unwrap());
        assert_eq!((a.width(), a.height()), (b.width(), b.height()));
        for (a, b) in a
            .rgba_data()
            .chunks_exact(4)
            .zip(b.rgba_data().chunks_exact(4))
        {
            assert_eq!(a[3], b[3]);
            if b[3] > 0 {
                assert_eq!(&b[..3], &[190, 24, 93]);
            }
        }
    }
}
