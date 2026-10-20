//! Stable identifiers from the original product. Renaming them would split existing state.
pub const APP_IDENTIFIER: &str = "com.acegain.multigpt";
pub const APPEARANCE_MUTEX_PREFIX: &str = "Local\\MultiGPT.Appearance";
pub const TASKBAR_ID_PREFIX: &str = "Local.MultiGPT";

pub(crate) fn source_brand(app: &str) -> Option<&'static str> {
    ["ChatGPT", "Claude", "Antigravity"]
        .into_iter()
        .find(|brand| app.eq_ignore_ascii_case(brand))
}

pub(crate) fn source_taskbar_id(brand: &str) -> String {
    format!("MultiAWE.Source.{brand}")
}

pub(crate) fn taskbar_id(profile: &crate::models::Profile) -> String {
    if profile.source == "default"
        && let Some(brand) = source_brand(&profile.app)
    {
        // Keep source shortcut identities across upgrades. Native windows use their own AppID.
        return source_taskbar_id(brand);
    }
    format!("{TASKBAR_ID_PREFIX}.{}", profile.id)
}
