use multi_awe_engine::models::{CHATGPT, Profile};
use rusqlite::{Connection, OpenFlags};
use std::{fs, path::Path, time::Duration};
use uuid::Uuid;

#[derive(PartialEq, serde::Serialize)]
pub(crate) struct Chat {
    pub id: String,
    pub title: String,
    pub project: String,
}

pub(crate) fn for_profile(profile: &Profile) -> Vec<Chat> {
    if profile.app != CHATGPT || profile.source == "default" {
        return Vec::new();
    }
    recent(&Path::new(&profile.root).join("codex-home"))
}

fn recent(home: &Path) -> Vec<Chat> {
    let Some(path) = fs::read_dir(home)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name();
            let version = name
                .to_str()?
                .strip_prefix("state_")?
                .strip_suffix(".sqlite")?;
            Some((version.parse::<u32>().ok()?, entry.path()))
        })
        .max_by_key(|(version, _)| *version)
        .map(|(_, path)| path)
    else {
        return Vec::new();
    };
    let Ok(db) = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return Vec::new();
    };
    let _ = db.busy_timeout(Duration::from_millis(100));
    read_chats(&db).unwrap_or_default()
}

fn read_chats(db: &Connection) -> rusqlite::Result<Vec<Chat>> {
    let mut statement = db
        .prepare(
            "SELECT id, COALESCE(NULLIF(TRIM(name), ''), title), cwd
         FROM threads WHERE archived = 0 AND agent_path IS NULL
         ORDER BY COALESCE(NULLIF(recency_at_ms, 0), updated_at_ms, updated_at * 1000) DESC, id DESC
         LIMIT 33",
        )
        .or_else(|_| {
            db.prepare(
                "SELECT id, title, cwd FROM threads WHERE archived = 0
         ORDER BY updated_at DESC, id DESC LIMIT 33",
            )
        })?;
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    Ok(rows
        .filter_map(|row| {
            let (id, title, cwd) = row.ok()?;
            let id = Uuid::parse_str(&id).ok()?;
            let title = title.trim();
            if title.is_empty() {
                return None;
            }
            let project = Path::new(&cwd)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default();
            Some(Chat {
                id: id.to_string(),
                title: title.into(),
                project: project.into(),
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_chats_use_titles_and_exclude_archived_or_agent_threads() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE threads (id TEXT, title TEXT, name TEXT, cwd TEXT, archived INTEGER,
              agent_path TEXT, recency_at_ms INTEGER, updated_at_ms INTEGER, updated_at INTEGER);
             INSERT INTO threads VALUES
              ('00000000-0000-0000-0000-000000000001', 'First', NULL, '/demo/project', 0, NULL, 10, 50, 0),
              ('00000000-0000-0000-0000-000000000002', 'Old title', 'Renamed', '/demo/project', 0, NULL, 30, 40, 0),
              ('00000000-0000-0000-0000-000000000003', 'Archived', NULL, '', 1, NULL, 90, 90, 0),
              ('00000000-0000-0000-0000-000000000004', 'Agent', NULL, '', 0, 'child', 90, 90, 0);",
        ).unwrap();
        let chats = read_chats(&db).unwrap();
        assert_eq!(
            chats
                .iter()
                .map(|chat| chat.title.as_str())
                .collect::<Vec<_>>(),
            ["Renamed", "First"]
        );
        assert_eq!(chats[0].project, "project");
    }
}
