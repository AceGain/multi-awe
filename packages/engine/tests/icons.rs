use multi_awe_engine::{
    models::{ANTIGRAVITY, CHATGPT, CLAUDE, Profile},
    platform::windows::{icon, installation},
};
use std::{io::Cursor, path::Path};

#[test]
fn lobe_icons_are_available_offline_in_brand_and_profile_colors() {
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
        let brand = icon::ensure(temp.path(), &profile).unwrap();
        let source = ico::IconDir::read(std::fs::File::open(&brand).unwrap()).unwrap();
        assert_eq!(source.entries().len(), 16);
        for entry in source.entries() {
            let image = entry.decode().unwrap();
            let mut dominant = [false; 3];
            for rgb in image.rgba_data().chunks_exact(4).filter(|p| p[3] >= 220) {
                for channel in 0..3 {
                    let others = rgb[(channel + 1) % 3].max(rgb[(channel + 2) % 3]);
                    if rgb[channel].saturating_sub(others) > 18 {
                        dominant[channel] = true;
                    }
                }
            }
            let expected = match app {
                CHATGPT => [false; 3],             // black on white
                ANTIGRAVITY => [true, true, true], // gradient across the mark
                CLAUDE => [true, false, false],    // terracotta
                _ => unreachable!(),
            };
            assert_eq!(dominant, expected, "{app} at {}px", image.width());
            if app == CHATGPT && matches!(image.width(), 16 | 32) {
                let pixels = image.rgba_data();
                let area = (image.width() * image.height()) as usize;
                let opaque = pixels.chunks_exact(4).filter(|p| p[3] == 255);
                let white = opaque.clone().filter(|p| p[..3] == [255; 3]).count();
                // Antialiasing covers most knot strokes in the 16 px rendering.
                let max_ink = if image.width() == 16 { 64 } else { 0 };
                let black = opaque
                    .filter(|p| p[..3].iter().all(|&c| c <= max_ink))
                    .count();
                assert!(
                    white >= area / 3,
                    "missing white background at {}px",
                    image.width()
                );
                assert!(
                    black >= area / 40,
                    "missing black knot at {}px",
                    image.width()
                );
            }
        }
        let original = std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("assets/lobe/{app}.ico")),
        )
        .unwrap();
        profile.source = "managed".into();
        let colored = icon::ensure(temp.path(), &profile).unwrap();
        assert_ne!(brand, colored);
        let before = ico::IconDir::read(Cursor::new(original)).unwrap();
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
