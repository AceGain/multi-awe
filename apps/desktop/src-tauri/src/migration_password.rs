use multi_awe_engine::migration;
use tauri::WebviewWindow;
use zeroize::Zeroizing;

#[tauri::command]
pub fn generate_migration_password(window: WebviewWindow) -> Result<Zeroizing<String>, ()> {
    if window.label() != "main" {
        return Err(());
    }
    migration::generate_password().map_err(|_| ())
}
