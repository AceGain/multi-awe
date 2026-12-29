use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub const CHATGPT: &str = "chatgpt";
pub const ANTIGRAVITY: &str = "antigravity";
pub const CLAUDE: &str = "claude";
pub const PROFILE_APPS: [&str; 3] = [CHATGPT, ANTIGRAVITY, CLAUDE];
pub const PROFILE_NAME_LIMIT: usize = 40;
pub const PROFILE_NOTE_LIMIT: usize = 200;
pub const IMPORT_PASSWORD_MIN: usize = 6;
pub const MIGRATION_PASSWORD_MAX: usize = 1024;
pub const MAINTENANCE_DAYS_MAX: u8 = 30;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct ProfileNames {
    pub independent: String,
    pub origin: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct ProfileDefaults {
    #[ts(type = "Record<ProfileInput['app'], ProfileNames>")]
    pub suggestions: std::collections::BTreeMap<String, ProfileNames>,
    pub color: String,
    pub proxy: ProxyConfig,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, TS)]
pub struct ProxyConfig {
    #[ts(type = "'system' | 'manual' | 'direct'")]
    pub mode: String,
    pub url: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInput {
    #[serde(default = "default_app")]
    #[ts(type = "'chatgpt' | 'antigravity' | 'claude'")]
    pub app: String,
    pub name: String,
    pub note: String,
    pub color: String,
    #[ts(type = "'default' | 'managed' | 'imported'")]
    pub source: String,
    pub root: String,
    pub proxy: ProxyConfig,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub created_at: String,
    #[serde(flatten)]
    #[ts(flatten)]
    pub input: ProfileInput,
}
impl std::ops::Deref for Profile {
    type Target = ProfileInput;
    fn deref(&self) -> &ProfileInput {
        &self.input
    }
}
impl std::ops::DerefMut for Profile {
    fn deref_mut(&mut self) -> &mut ProfileInput {
        &mut self.input
    }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
pub enum Locale {
    #[default]
    #[serde(rename = "zh-CN")]
    SimplifiedChinese,
    #[serde(rename = "zh-TW")]
    TraditionalChinese,
    #[serde(rename = "en-US")]
    AmericanEnglish,
}

impl Locale {
    pub fn text(
        self,
        simplified: &'static str,
        traditional: &'static str,
        english: &'static str,
    ) -> &'static str {
        match self {
            Self::SimplifiedChinese => simplified,
            Self::TraditionalChinese => traditional,
            Self::AmericanEnglish => english,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub default_root: String,
    pub default_proxy: ProxyConfig,
    #[ts(type = "'tray' | 'exit'")]
    pub close_behavior: String,
    #[ts(type = "'auto' | 'light' | 'dark'")]
    pub theme: String,
    #[serde(default)]
    pub locale: Locale,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Config {
    pub version: u32,
    pub revision: u32,
    pub profiles: Vec<Profile>,
    pub settings: Settings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(skip)]
    pub sources: Option<SourcePreferences>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SourcePreferences {
    pub pending: Vec<String>,
    pub hidden: Vec<String>,
    pub archived: Vec<(usize, Profile)>,
    pub roots: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceReport {
    #[ts(type = "ProfileInput['app']")]
    pub app: String,
    pub hidden: bool,
    pub pending: bool,
    pub root: Option<String>,
    pub suggestions: Vec<String>,
    #[ts(type = "'missing' | 'registration' | 'incomplete' | 'invalidRoot' | null")]
    pub issue: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub pid: u32,
    pub parent_pid: u32,
    pub created_at: String,
    pub name: String,
    pub profile_id: Option<String>,
    #[ts(type = "'main' | 'codex' | 'child' | 'helper' | 'unassigned'")]
    pub role: String,
    pub memory: Option<f64>,
    pub cpu_seconds: Option<f64>,
    pub cpu: Option<f64>,
    pub visible: bool,
    #[serde(skip)]
    #[ts(skip)]
    pub command: String,
    #[serde(skip)]
    #[ts(skip)]
    pub executable: String,
    #[serde(skip)]
    #[ts(skip)]
    pub creation_ticks: u64,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeRecord {
    #[serde(default)]
    pub phase: String,
    #[serde(default)]
    pub requested_at: String,
    // Only the launch helper may attest the actual child. Runtime scans update
    // identities independently and must never manufacture this proof.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maintenance_request: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launched_main: Option<Identity>,
    #[serde(default)]
    pub identities: Vec<Identity>,
    #[serde(default)]
    pub proxy: Option<String>,
    #[serde(default)]
    pub applied_proxy: Option<ProxyConfig>,
    #[serde(default)]
    pub appearance_owned: bool,
    #[serde(default)]
    pub error: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub pid: u32,
    pub created_at: String,
    pub role: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMetrics {
    pub count: usize,
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
}

/// Eligibility from the last sample. Commands still check live state under the engine lock.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileCapabilities {
    pub can_start: bool,
    pub can_focus: bool,
    pub can_stop: bool,
    pub can_force_stop: bool,
    pub can_restart: bool,
    pub can_remove: bool,
    pub can_export: bool,
    pub can_update_login: bool,
    pub can_apply_appearance: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RuntimeErrorCode {
    StartTimeout,
    StartFailed,
    StopTimeout,
    ResidualProcesses,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileRuntime {
    pub id: String,
    #[ts(type = "'stopped' | 'starting' | 'running' | 'stopping' | 'error' | 'unknown'")]
    pub state: String,
    pub main_pid: Option<u32>,
    pub visible: bool,
    pub started_at: Option<String>,
    pub proxy: Option<String>,
    pub applied_proxy: Option<ProxyConfig>,
    pub appearance_owned: bool,
    pub appearance_error: Option<String>,
    #[serde(default)]
    pub proxy_pending: bool,
    #[ts(type = "'system' | 'direct' | 'manual' | null")]
    pub launch_proxy_mode: Option<String>,
    pub error: Option<String>,
    pub error_code: Option<RuntimeErrorCode>,
    #[serde(default)]
    pub capabilities: ProfileCapabilities,
    #[serde(default)]
    pub metrics: ProfileMetrics,
    #[serde(default)]
    pub started_externally: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub config_revision: u32,
    pub sampled_at: String,
    pub logical_processors: u32,
    pub profiles: Vec<ProfileRuntime>,
    pub processes: Vec<ProcessInfo>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Installation {
    pub version: String,
    pub path: String,
    pub family: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Candidate {
    #[ts(type = "ProfileInput['app']")]
    pub app: String,
    pub name: String,
    pub root: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub time: String,
    pub profile_id: Option<String>,
    pub action: String,
    pub message: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceInventory {
    pub installation: Option<Installation>,
    pub antigravity_installation: Option<Installation>,
    pub claude_installation: Option<Installation>,
    pub sources: Vec<SourceReport>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub config: Config,
    pub profile_defaults: ProfileDefaults,
    pub data_dir: String,
    #[serde(flatten)]
    pub inventory: SourceInventory,
    pub candidates: Vec<Candidate>,
    pub logs: Vec<LogEntry>,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProfileRemoval<'a> {
    // Keep the original top-level Config fields for existing engine consumers.
    #[serde(flatten)]
    pub config: &'a Config,
    pub profile_defaults: ProfileDefaults,
    pub candidates: Vec<Candidate>,
    pub hidden_source: Option<SourceInventory>,
}

#[derive(Debug, Serialize, TS)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum LaunchOutcome {
    Submitted {
        #[ts(type = "{ message: string; messageKey?: string }")]
        notice: serde_json::Value,
    },
    Failed {
        error: crate::error::Error,
    },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MaintenanceStatus {
    #[default]
    Idle,
    Running,
    Completed,
    TakenOver,
    Interrupted,
    Error,
    // Read-only compatibility. load() converts old results before returning them.
    #[ts(skip)]
    Active,
    #[ts(skip)]
    Requested,
    #[ts(skip)]
    Verified,
    #[ts(skip)]
    Awakened,
    #[ts(skip)]
    NeedsLogin,
    #[ts(skip)]
    Unsupported,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MaintenanceTrigger {
    Automatic,
    Manual,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeadlineKind {
    Fresh,
    Regular,
    FailureRetry,
    RecoveryRetry,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionMaintenanceProfile {
    pub id: String,
    pub status: MaintenanceStatus,
    #[serde(default)]
    pub last_trigger: Option<MaintenanceTrigger>,
    #[serde(default)]
    pub backup_times: Vec<String>,
    #[serde(default)]
    pub backup_unavailable: bool,
    #[serde(default)]
    pub backup_cleanup_pending: bool,
    #[serde(default)]
    pub backup_extras: bool,
    #[serde(default)]
    #[ts(skip)]
    pub deadline_kind: Option<DeadlineKind>,
    pub last_attempt_at: Option<String>,
    pub next_due_at: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionMaintenance {
    #[serde(default)]
    pub plan_revision: u32,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_auto_backup")]
    pub auto_backup: bool,
    pub interval_days: u8,
    pub enabled_ids: Vec<String>,
    pub profiles: Vec<SessionMaintenanceProfile>,
}

fn default_auto_backup() -> bool {
    true
}

pub fn default_app() -> String {
    CHATGPT.into()
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Nanos, true)
}

#[cfg(test)]
mod bindings {
    use super::*;
    #[test]
    fn export_types() {
        let declarations = [
            crate::error::Error::decl(),
            crate::migration::ExportReceipt::decl(),
            ProxyConfig::decl(),
            ProfileNames::decl(),
            ProfileDefaults::decl(),
            ProfileInput::decl(),
            Profile::decl(),
            Locale::decl(),
            Settings::decl(),
            Config::decl(),
            ProcessInfo::decl(),
            ProfileMetrics::decl(),
            ProfileCapabilities::decl(),
            RuntimeErrorCode::decl(),
            ProfileRuntime::decl(),
            Snapshot::decl(),
            Installation::decl(),
            Candidate::decl(),
            LogEntry::decl(),
            SourceReport::decl(),
            SourceInventory::decl(),
            Bootstrap::decl(),
            ProfileRemoval::decl(),
            LaunchOutcome::decl(),
            MaintenanceStatus::decl(),
            MaintenanceTrigger::decl(),
            SessionMaintenanceProfile::decl(),
            SessionMaintenance::decl(),
        ];
        let limits = serde_json::json!({
            "profileName": PROFILE_NAME_LIMIT,
            "profileNote": PROFILE_NOTE_LIMIT,
            "importPasswordMin": IMPORT_PASSWORD_MIN,
            "migrationPasswordMax": MIGRATION_PASSWORD_MAX,
            "maintenanceDaysMax": MAINTENANCE_DAYS_MAX,
            "portMax": u16::MAX,
        });
        let output = format!(
            "// Generated from packages/engine/src/models.rs. Do not edit.\nexport const inputLimits = {limits} as const\n{}\n",
            declarations
                .into_iter()
                .map(|s| format!("export {s}"))
                .collect::<Vec<_>>()
                .join("\n")
        );
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../shared/src/generated/native.ts");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, output).unwrap();
        crate::export_requests(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../shared/src/generated/requests.ts"),
        )
        .unwrap();
    }
}
