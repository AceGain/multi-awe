use multi_awe_engine::platform::windows::{icon, installation};
use std::io::Cursor;

#[test]
fn first_launch_can_prepare_an_icon_with_an_unreadable_msix_resource() {
    use multi_awe_engine::models::{Installation, Profile};
    let temp = tempfile::tempdir().unwrap();
    let app = temp.path().join("app");
    let resource = app.join("resources/chatgpt-app-light.ico");
    // Reading a directory as a file returns ERROR_ACCESS_DENIED on Windows.
    std::fs::create_dir_all(&resource).unwrap();
    assert_eq!(
        std::fs::read(&resource).unwrap_err().raw_os_error(),
        Some(5)
    );
    let installation = Installation {
        path: app.join("ChatGPT.exe").to_string_lossy().into_owned(),
        family: "test".into(),
        version: "1".into(),
    };
    let profile: Profile = serde_json::from_value(serde_json::json!({
        "id": "test", "createdAt": "", "app": "chatgpt", "name": "Test", "note": "",
        "color": "#be185d", "source": "managed", "root": "",
        "proxy": {"mode": "direct", "url": ""}
    }))
    .unwrap();
    let result = icon::ensure(temp.path(), &profile, &installation).unwrap();
    let expected = temp.path().join("expected.ico");
    let backup =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/chatgpt-app-light.ico");
    icon::recolor(&backup, &expected, &profile.color).unwrap();
    assert_eq!(
        std::fs::read(result).unwrap(),
        std::fs::read(expected).unwrap()
    );
}
fn frame(bytes: &[u8], index: usize) -> (Vec<u8>, u32, u32) {
    let entry = 6 + index * 16;
    let size = u32::from_le_bytes(bytes[entry + 8..entry + 12].try_into().unwrap()) as usize;
    let start = u32::from_le_bytes(bytes[entry + 12..entry + 16].try_into().unwrap()) as usize;
    let mut decoder = png::Decoder::new(Cursor::new(&bytes[start..start + size]));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().unwrap();
    let mut buffer = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut buffer).unwrap();
    assert_eq!(info.color_type, png::ColorType::Rgba);
    buffer.truncate(info.buffer_size());
    (buffer, info.width, info.height)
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
        .join("resources/chatgpt-app-light.ico");
    let temp = tempfile::tempdir().unwrap();
    let target = temp.path().join("colored.ico");
    icon::recolor(&source, &target, "#be185d").unwrap();
    let original = std::fs::read(source).unwrap();
    let colored = std::fs::read(target).unwrap();
    let count = u16::from_le_bytes([original[4], original[5]]) as usize;
    assert_eq!(&original[..6], &colored[..6]);
    for index in 0..count {
        let entry = 6 + index * 16;
        assert_eq!(&original[entry..entry + 8], &colored[entry..entry + 8]);
        let (a, aw, ah) = frame(&original, index);
        let (b, bw, bh) = frame(&colored, index);
        assert_eq!((aw, ah), (bw, bh));
        for (a, b) in a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0.iter()) {
            assert_eq!(a[3], b[3]);
            if b[3] > 0 {
                assert_eq!(&b[..3], &[190, 24, 93]);
            }
        }
    }
    assert!(count >= 15);
}
