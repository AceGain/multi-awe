use crate::{
    error::{Error, Result, require},
    models::{Installation, Profile},
};
use std::{
    io::Cursor,
    path::{Path, PathBuf},
};

pub(crate) fn ensure_shortcut(data: &Path) -> Result<PathBuf> {
    let dir = data.join("assets");
    let target = dir.join("chatgpt-shortcut.ico");
    if !target.is_file() {
        std::fs::create_dir_all(&dir)?;
        let temp = target.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let result = std::fs::write(&temp, include_bytes!("../../../assets/chatgpt.ico"))
            .map_err(Error::from)
            .and_then(|()| super::paths::replace(&temp, &target, None));
        if let Err(error) = result {
            let _ = std::fs::remove_file(&temp);
            if !target.is_file() {
                return Err(error);
            }
        }
    }
    Ok(target)
}

fn word(bytes: &[u8], offset: usize) -> Result<u32> {
    bytes
        .get(offset..offset + 4)
        .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
        .ok_or_else(|| Error::new("图标文件损坏。"))
}
pub fn recolor(source: &Path, target: &Path, color: &str) -> Result<()> {
    recolor_bytes(&std::fs::read(source)?, target, color)
}
fn recolor_bytes(input: &[u8], target: &Path, color: &str) -> Result<()> {
    require(input.len() >= 6, "图标格式无效。")?;
    let count = u16::from_le_bytes([input[4], input[5]]) as usize;
    require(count > 0 && input.len() >= 6 + count * 16, "图标目录损坏。")?;
    let rgb = [
        u8::from_str_radix(&color[1..3], 16).map_err(|_| Error::new("颜色无效。"))?,
        u8::from_str_radix(&color[3..5], 16).map_err(|_| Error::new("颜色无效。"))?,
        u8::from_str_radix(&color[5..7], 16).map_err(|_| Error::new("颜色无效。"))?,
    ];
    let mut frames = Vec::new();
    for i in 0..count {
        let entry = 6 + i * 16;
        let len = word(input, entry + 8)? as usize;
        let start = word(input, entry + 12)? as usize;
        let data = input
            .get(start..start + len)
            .ok_or_else(|| Error::new("图标帧损坏。"))?;
        let mut decoder = png::Decoder::new(Cursor::new(data));
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().map_err(|e| Error::new(e.to_string()))?;
        let mut buffer = vec![
            0;
            reader
                .output_buffer_size()
                .ok_or_else(|| Error::new("图标过大。"))?
        ];
        let info = reader
            .next_frame(&mut buffer)
            .map_err(|e| Error::new(e.to_string()))?;
        let channels = info.color_type.samples();
        let mut rgba = Vec::with_capacity((info.width * info.height * 4) as usize);
        for pixel in buffer[..info.buffer_size()].chunks_exact(channels) {
            let alpha = match info.color_type {
                png::ColorType::Rgba => pixel[3],
                png::ColorType::GrayscaleAlpha => pixel[1],
                _ => 255,
            };
            rgba.extend_from_slice(&[rgb[0], rgb[1], rgb[2], alpha]);
        }
        let mut output = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut output, info.width, info.height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder
                .write_header()
                .map_err(|e| Error::new(e.to_string()))?
                .write_image_data(&rgba)
                .map_err(|e| Error::new(e.to_string()))?;
        }
        frames.push(output);
    }
    let mut output = input[..6 + count * 16].to_vec();
    let mut offset = output.len();
    for (i, frame) in frames.iter().enumerate() {
        let entry = 6 + i * 16;
        output[entry + 8..entry + 12].copy_from_slice(&(frame.len() as u32).to_le_bytes());
        output[entry + 12..entry + 16].copy_from_slice(&(offset as u32).to_le_bytes());
        offset += frame.len();
    }
    for frame in frames {
        output.extend(frame);
    }
    std::fs::write(target, output)?;
    Ok(())
}
pub fn ensure(data: &Path, profile: &Profile, installation: &Installation) -> Result<PathBuf> {
    let dir = data.join("assets");
    std::fs::create_dir_all(&dir)?;
    let target = dir.join(format!(
        "{}-{}-{}-rust.ico",
        profile.id,
        profile.color.trim_start_matches('#').to_lowercase(),
        installation.version
    ));
    if !target.is_file() {
        let source = Path::new(&installation.path)
            .parent()
            .unwrap()
            .join("resources/chatgpt-app-light.ico");
        let temp = target.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let installed_icon = match std::fs::read(&source) {
            Ok(bytes) => Some(bytes),
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::NotFound
                ) =>
            {
                None
            }
            Err(error) => return Err(error.into()),
        };
        recolor_bytes(
            installed_icon
                .as_deref()
                .unwrap_or(include_bytes!("../../../assets/chatgpt-app-light.ico")),
            &temp,
            &profile.color,
        )?;
        super::paths::replace(&temp, &target, None)?;
    }
    Ok(target)
}
