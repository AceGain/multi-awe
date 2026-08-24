use crate::assistant_store::{AssistantProfile, store_dir};
use rusqlite::{Connection, Transaction, TransactionBehavior};
use serde::Serialize;
use std::{fs, path::Path, time::Duration};
use tauri::AppHandle;
use uuid::Uuid;

const DATABASE: &str = "state.sqlite3";
const CONVERSATION_CONFLICT: &str = "本机对话已在其他窗口更新。请重新启动 MultiAWE 读取最新记录。";

fn database_error(error: rusqlite::Error) -> String {
    format!("无法读写助手本机数据：{error}")
}

fn open(directory: &Path) -> Result<Connection, String> {
    fs::create_dir_all(directory).map_err(|error| format!("无法创建助手数据目录：{error}"))?;
    let db = Connection::open(directory.join(DATABASE)).map_err(database_error)?;
    db.busy_timeout(Duration::from_secs(3))
        .map_err(database_error)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            active_profile_id TEXT,
            conversation TEXT,
            conversation_revision INTEGER NOT NULL DEFAULT 0
        );
        INSERT OR IGNORE INTO assistant_state (id) VALUES (1);",
    )
    .map_err(database_error)?;
    Ok(db)
}

pub(crate) fn transaction<T>(
    directory: &Path,
    operation: impl FnOnce(&Transaction<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let mut db = open(directory)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database_error)?;
    let value = operation(&tx)?;
    tx.commit().map_err(database_error)?;
    Ok(value)
}

pub(crate) fn select_profile(
    tx: &Transaction<'_>,
    profiles: &[AssistantProfile],
    legacy_id: Option<&str>,
) -> Result<Option<String>, String> {
    let current: Option<String> = tx
        .query_row(
            "SELECT active_profile_id FROM assistant_state WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .map_err(database_error)?;
    let valid_id = |id: &str| profiles.iter().any(|profile| profile.id == id);
    let selected = current
        .as_deref()
        .filter(|id| valid_id(id))
        .or_else(|| legacy_id.filter(|id| valid_id(id)))
        .or_else(|| {
            profiles
                .iter()
                .rev()
                .max_by_key(|profile| profile.updated_at.max(profile.created_at))
                .map(|profile| profile.id.as_str())
        })
        .map(str::to_owned);
    if selected != current {
        tx.execute(
            "UPDATE assistant_state SET active_profile_id = ?1 WHERE id = 1",
            [&selected],
        )
        .map_err(database_error)?;
    }
    Ok(selected)
}

pub(crate) fn set_active_profile(tx: &Transaction<'_>, id: &str) -> Result<(), String> {
    tx.execute(
        "UPDATE assistant_state SET active_profile_id = ?1 WHERE id = 1",
        [id],
    )
    .map_err(database_error)?;
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct SavedConversation {
    snapshot: Option<String>,
    revision: i64,
}

fn read_conversation(db: &Connection) -> rusqlite::Result<SavedConversation> {
    db.query_row(
        "SELECT conversation, conversation_revision FROM assistant_state WHERE id = 1",
        [],
        |row| {
            Ok(SavedConversation {
                snapshot: row.get(0)?,
                revision: row.get(1)?,
            })
        },
    )
}

fn validate_snapshot(snapshot: &str) -> Result<(), String> {
    let value: serde_json::Value =
        serde_json::from_str(snapshot).map_err(|error| format!("助手对话格式无效：{error}"))?;
    if value["sessionId"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok())
        .is_none()
        || !value["messages"].is_array()
        || !value["draft"].is_string()
        || !value["attachments"].is_array()
    {
        return Err("助手对话缺少有效的会话数据。".into());
    }
    Ok(())
}

fn load_conversation(
    directory: &Path,
    legacy_snapshot: Option<String>,
) -> Result<SavedConversation, String> {
    transaction(directory, |tx| {
        let mut result = read_conversation(tx).map_err(database_error)?;
        if result.snapshot.is_none()
            && let Some(snapshot) = legacy_snapshot
        {
            validate_snapshot(&snapshot)?;
            result.revision = write_conversation(tx, &snapshot)?;
            result.snapshot = Some(snapshot);
        }
        Ok(result)
    })
}

fn write_conversation(tx: &Transaction<'_>, snapshot: &str) -> Result<i64, String> {
    tx.query_row(
        "UPDATE assistant_state SET conversation = ?1, conversation_revision = conversation_revision + 1
         WHERE id = 1 RETURNING conversation_revision",
        [snapshot],
        |row| row.get(0),
    )
    .map_err(database_error)
}

fn save_conversation(directory: &Path, revision: i64, snapshot: &str) -> Result<i64, String> {
    validate_snapshot(snapshot)?;
    transaction(directory, |tx| {
        let current = read_conversation(tx).map_err(database_error)?;
        if current.snapshot.as_deref() == Some(snapshot) {
            Ok(current.revision)
        } else if current.revision == revision {
            write_conversation(tx, snapshot)
        } else {
            Err(CONVERSATION_CONFLICT.into())
        }
    })
}

#[tauri::command]
pub(crate) async fn assistant_conversation_load(
    app: AppHandle,
    legacy_snapshot: Option<String>,
) -> Result<SavedConversation, String> {
    tauri::async_runtime::spawn_blocking(move || {
        load_conversation(&store_dir(&app)?, legacy_snapshot)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn assistant_conversation_save(
    app: AppHandle,
    revision: i64,
    snapshot: String,
) -> Result<i64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_conversation(&store_dir(&app)?, revision, &snapshot)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDirectory(std::path::PathBuf);

    impl Default for TestDirectory {
        fn default() -> Self {
            Self(std::env::temp_dir().join(format!("multi-awe-assistant-state-{}", Uuid::new_v4())))
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_file(self.0.join(DATABASE));
            let _ = fs::remove_dir(&self.0);
        }
    }

    fn snapshot(draft: &str) -> String {
        serde_json::json!({
            "sessionId": Uuid::new_v4().to_string(),
            "draft": draft,
            "messages": [],
            "attachments": []
        })
        .to_string()
    }

    #[test]
    fn imports_legacy_conversation_once_and_rejects_stale_writes() {
        let directory = TestDirectory::default();
        let path = &directory.0;
        assert_eq!(load_conversation(path, None).unwrap().revision, 0);
        let original = snapshot("旧草稿");
        let imported = load_conversation(path, Some(original.clone())).unwrap();
        assert_eq!(imported.snapshot.as_deref(), Some(original.as_str()));
        let edited = snapshot("桌面草稿");
        let revision = save_conversation(path, imported.revision, &edited).unwrap();
        assert_eq!(
            save_conversation(path, imported.revision, &edited).unwrap(),
            revision
        );
        assert_eq!(
            save_conversation(path, imported.revision, &original).unwrap_err(),
            CONVERSATION_CONFLICT
        );
        let reopened = load_conversation(path, Some(snapshot("另一窗口的旧草稿"))).unwrap();
        assert_eq!(reopened.snapshot.as_deref(), Some(edited.as_str()));
        assert_eq!(reopened.revision, revision);
    }

    #[test]
    fn imports_a_valid_preference_and_prefers_the_native_selection_on_later_opens() {
        let directory = TestDirectory::default();
        let make_profile = |updated_at| {
            serde_json::from_value::<AssistantProfile>(serde_json::json!({
                "id": Uuid::new_v4().to_string(), "provider": "custom", "model": "model",
                "name": "测试供应商", "updatedAt": updated_at
            }))
            .unwrap()
        };
        let profiles = [make_profile(1), make_profile(2)];
        let first = &profiles[0].id;
        let second = &profiles[1].id;
        let select = |profiles: &[AssistantProfile], from_webview: Option<&str>| {
            transaction(&directory.0, |tx| {
                select_profile(tx, profiles, from_webview)
            })
            .unwrap()
        };
        assert_eq!(select(&profiles, Some(first)).as_ref(), Some(first));
        assert_eq!(select(&profiles, Some(second)).as_ref(), Some(first));
        transaction(&directory.0, |tx| set_active_profile(tx, second)).unwrap();
        assert_eq!(select(&profiles, Some(first)).as_ref(), Some(second));
        assert_eq!(select(&profiles[..1], None).as_ref(), Some(first));
    }
}
