use crate::{
    error::Result,
    models::{LogEntry, now},
};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};
pub fn write(data: &Path, id: Option<&str>, action: &str, message: &str) -> Result<()> {
    let dir = data.join("logs");
    fs::create_dir_all(&dir)?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(format!(
            "operations-{}.jsonl",
            chrono::Utc::now().format("%Y-%m-%d")
        )))?;
    let entry = LogEntry {
        time: now(),
        profile_id: id.map(String::from),
        action: action.into(),
        message: message.into(),
    };
    file.write_all(&serde_json::to_vec(&entry)?)?;
    file.write_all(b"\n")?;
    Ok(())
}
pub fn read(data: &Path) -> Vec<LogEntry> {
    let Ok(dir) = fs::read_dir(data.join("logs")) else {
        return Vec::new();
    };
    let mut files = dir
        .flatten()
        .filter(|p| p.path().extension().is_some_and(|e| e == "jsonl"))
        .map(|p| p.path())
        .collect::<Vec<_>>();
    files.sort();
    let mut entries = files
        .into_iter()
        .rev()
        .take(2)
        .filter_map(|path| fs::read_to_string(path).ok())
        .flat_map(|text| {
            text.lines()
                .rev()
                .take(80)
                .filter_map(|line| serde_json::from_str::<LogEntry>(line).ok())
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    entries.sort_by(|a, b| b.time.cmp(&a.time));
    entries.truncate(80);
    entries
}
