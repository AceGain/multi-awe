use crate::AppState;
use multi_awe_engine::{
    error::{Error, Result},
    migration::{ExportReceipt, ExportScope, ExportSessions},
};
use std::sync::Arc;
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

fn dialog(label: &str, session_id: &str) -> Result<Uuid> {
    let invalid = || Error::new("导出未完成，请重试。").with_message_key("migration.exportFailed");
    if label != "main" {
        return Err(invalid());
    }
    Uuid::parse_str(session_id).map_err(|_| invalid())
}

#[tauri::command]
pub async fn export_migration(
    window: WebviewWindow,
    session_id: String,
    id: String,
    path: String,
    scope: ExportScope,
) -> Result<ExportReceipt> {
    let token = dialog(window.label(), &session_id)?;
    let attempt = window.state::<Arc<ExportSessions>>().begin(token, id)?;
    let engine = window.state::<AppState>().engine.clone();
    tauri::async_runtime::spawn_blocking(move || attempt.write(&engine, path, scope))
        .await
        .map_err(|_| {
            Error::new("导出未完成，请重试。").with_message_key("migration.exportFailed")
        })?
}

#[tauri::command]
pub fn discard_migration_export(window: WebviewWindow, session_id: String) -> Result<()> {
    let token = dialog(window.label(), &session_id)?;
    window.state::<Arc<ExportSessions>>().discard(token);
    Ok(())
}

#[test]
fn export_receipts_are_restricted_to_valid_main_window_dialogs() {
    let id = Uuid::new_v4().to_string();
    assert!(dialog("main", &id).is_ok());
    assert!(dialog("other", &id).is_err());
    assert!(dialog("main", "invalid").is_err());
}
