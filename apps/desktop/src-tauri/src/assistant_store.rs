use crate::assistant_state;
use multi_awe_engine::storage::write_json;
use serde::{Deserialize, Serialize};
use std::{
    ffi::c_void,
    fs, io,
    path::{Path, PathBuf},
    ptr,
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;
use zeroize::Zeroize;

const STORE_FILE: &str = "providers.json";
const CRED_TYPE_GENERIC: u32 = 1;
const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;
const ERROR_NOT_FOUND: i32 = 1168;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssistantProfile {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_k: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presence_penalty: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frequency_penalty: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_sequences: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_steps: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_retries: Option<u32>,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssistantProfileInput {
    pub id: Option<String>,
    pub name: String,
    pub provider: String,
    pub model: String,
    pub base_url: Option<String>,
    pub api: Option<String>,
    pub api_key: Option<String>,
    pub reasoning_effort: Option<String>,
    pub temperature: Option<f32>,
    pub max_output_tokens: Option<u32>,
    pub top_p: Option<f32>,
    pub top_k: Option<u32>,
    pub presence_penalty: Option<f32>,
    pub frequency_penalty: Option<f32>,
    pub stop_sequences: Option<Vec<String>>,
    pub seed: Option<u32>,
    pub timeout_ms: Option<u64>,
    pub max_steps: Option<u32>,
    pub max_retries: Option<u32>,
}

pub(crate) fn store_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|path| path.join("assistant"))
        .map_err(|error| error.to_string())
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(store_dir(app)?.join(STORE_FILE))
}

fn read_profiles(path: &Path) -> Result<Vec<AssistantProfile>, String> {
    match fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|error| format!("助手供应商配置无效：{error}"))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(format!("无法读取助手供应商配置：{error}")),
    }
}

fn write_profiles(path: &Path, profiles: &[AssistantProfile]) -> Result<(), String> {
    write_json(path, &profiles, None).map_err(|error| format!("无法保存助手供应商配置：{error}"))
}

fn valid_model(provider: &str, model: &str) -> bool {
    provider.len() <= 128
        && model.len() <= 240
        && provider.len() + 1 + model.len() <= 256
        && provider
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && provider
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && model.split('/').all(|part| {
            part.as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
                && part.bytes().all(|b| {
                    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'@' | b'-')
                })
        })
}

fn validate_profile(profile: &AssistantProfile) -> Result<(), String> {
    if Uuid::parse_str(&profile.id).is_err() {
        return Err("供应商配置 ID 无效。".into());
    }
    if profile.name.trim().is_empty() || profile.name.chars().count() > 128 {
        return Err("供应商配置名称无效。".into());
    }
    if !valid_model(&profile.provider, &profile.model) {
        return Err("供应商标识或模型名称无效。".into());
    }
    if let Some(url) = profile.base_url.as_deref() {
        let parsed = url::Url::parse(url).map_err(|_| "API 地址无效。".to_string())?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err("API 地址必须使用 HTTP 或 HTTPS。".into());
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err("请在 API 密钥字段填写凭据。".into());
        }
    }
    if let Some(api) = profile.api.as_deref()
        && !matches!(api, "chat" | "responses" | "anthropic-messages")
    {
        return Err("接口协议无效。".into());
    }
    if let Some(effort) = profile.reasoning_effort.as_deref()
        && !matches!(effort, "low" | "medium" | "high")
    {
        return Err("推理强度无效。".into());
    }
    if let Some(value) = profile.temperature
        && !(0.0..=2.0).contains(&value)
    {
        return Err("温度必须介于 0 和 2 之间。".into());
    }
    if let Some(value) = profile.max_output_tokens
        && !(1..=200_000).contains(&value)
    {
        return Err("最大输出 Token 数无效。".into());
    }
    if let Some(value) = profile.top_p
        && !(0.0..=1.0).contains(&value)
    {
        return Err("Top P 必须介于 0 和 1 之间。".into());
    }
    if let Some(value) = profile.top_k
        && value > 10_000
    {
        return Err("Top K 无效。".into());
    }
    if let Some(value) = profile.presence_penalty
        && !(-2.0..=2.0).contains(&value)
    {
        return Err("存在惩罚必须介于 -2 和 2 之间。".into());
    }
    if let Some(value) = profile.frequency_penalty
        && !(-2.0..=2.0).contains(&value)
    {
        return Err("频率惩罚必须介于 -2 和 2 之间。".into());
    }
    if let Some(values) = profile.stop_sequences.as_ref()
        && (values.len() > 8
            || values
                .iter()
                .any(|value| value.trim().is_empty() || value.chars().count() > 128))
    {
        return Err("停止序列无效。".into());
    }
    if profile.seed.is_some_and(|value| value > 2_147_483_647) {
        return Err("随机种子无效。".into());
    }
    if let Some(value) = profile.timeout_ms
        && !(1_000..=600_000).contains(&value)
    {
        return Err("请求超时时间无效。".into());
    }
    if let Some(value) = profile.max_steps
        && !(1..=50).contains(&value)
    {
        return Err("最大步骤数无效。".into());
    }
    if let Some(value) = profile.max_retries
        && value > 10
    {
        return Err("最大重试次数无效。".into());
    }
    Ok(())
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

fn credential_target(id: &str) -> String {
    format!("MultiAWE/assistant/provider/{id}")
}

fn require_profile(app: &AppHandle, id: &str) -> Result<(), String> {
    let profiles = read_profiles(&store_path(app)?)?;
    if profiles.iter().any(|profile| profile.id == id) {
        Ok(())
    } else {
        Err("供应商配置不存在。".into())
    }
}

#[cfg(windows)]
#[repr(C)]
struct Credential {
    flags: u32,
    kind: u32,
    target: *mut u16,
    comment: *mut u16,
    written: [u32; 2],
    size: u32,
    blob: *mut u8,
    persist: u32,
    count: u32,
    attributes: *mut c_void,
    alias: *mut u16,
    user: *mut u16,
}

#[cfg(windows)]
#[link(name = "advapi32")]
unsafe extern "system" {
    fn CredReadW(
        target: *const u16,
        kind: u32,
        flags: u32,
        credential: *mut *mut Credential,
    ) -> i32;
    fn CredWriteW(credential: *const Credential, flags: u32) -> i32;
    fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
    fn CredFree(buffer: *mut c_void);
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn credential_read(id: &str) -> Result<Option<String>, String> {
    let target = wide(&credential_target(id));
    unsafe {
        let mut native = ptr::null_mut();
        if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut native) == 0 {
            if io::Error::last_os_error().raw_os_error() == Some(ERROR_NOT_FOUND) {
                return Ok(None);
            }
            return Err(format!("无法读取助手密钥：{}", io::Error::last_os_error()));
        }
        struct Guard(*mut Credential);
        impl Drop for Guard {
            fn drop(&mut self) {
                unsafe {
                    CredFree(self.0.cast());
                }
            }
        }
        let guard = Guard(native);
        let value = &*guard.0;
        if value.blob.is_null() || value.size == 0 || value.size > 8192 {
            return Err("助手密钥格式无效。".into());
        }
        let bytes = std::slice::from_raw_parts(value.blob, value.size as usize);
        String::from_utf8(bytes.to_vec())
            .map(Some)
            .map_err(|_| "助手密钥编码无效。".into())
    }
}

#[cfg(not(windows))]
fn credential_read(_id: &str) -> Result<Option<String>, String> {
    Err("助手安全密钥存储仅支持 Windows。".into())
}

#[cfg(windows)]
fn credential_write(id: &str, secret: &str) -> Result<(), String> {
    let target = wide(&credential_target(id));
    let user = wide("MultiAWE");
    let comment = wide("MultiAWE assistant provider credential");
    let mut blob = secret.as_bytes().to_vec();
    let credential = Credential {
        kind: CRED_TYPE_GENERIC,
        target: target.as_ptr() as *mut u16,
        comment: comment.as_ptr() as *mut u16,
        size: blob.len() as u32,
        blob: blob.as_mut_ptr(),
        persist: CRED_PERSIST_LOCAL_MACHINE,
        user: user.as_ptr() as *mut u16,
        flags: 0,
        written: [0, 0],
        count: 0,
        attributes: ptr::null_mut(),
        alias: ptr::null_mut(),
    };
    let result = unsafe { CredWriteW(&credential, 0) };
    blob.zeroize();
    if result == 0 {
        return Err(format!("无法保存助手密钥：{}", io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn credential_write(_id: &str, _secret: &str) -> Result<(), String> {
    Err("助手安全密钥存储仅支持 Windows。".into())
}

#[cfg(windows)]
fn credential_delete(id: &str) -> Result<(), String> {
    let target = wide(&credential_target(id));
    let result = unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
    if result == 0 && io::Error::last_os_error().raw_os_error() != Some(ERROR_NOT_FOUND) {
        return Err(format!("无法删除助手密钥：{}", io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn credential_delete(_id: &str) -> Result<(), String> {
    Err("助手安全密钥存储仅支持 Windows。".into())
}

pub(crate) async fn save(
    app: AppHandle,
    input: AssistantProfileInput,
) -> Result<AssistantProfile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = store_dir(&app)?;
        assistant_state::transaction(&directory, |tx| {
            let input_id = input.id.clone();
            let id = input_id
                .clone()
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let timestamp = now();
            let path = directory.join(STORE_FILE);
            let mut profiles = read_profiles(&path)?;
            let existing = input_id
                .as_deref()
                .and_then(|id| profiles.iter().find(|item| item.id == id));
            let profile = AssistantProfile {
                id,
                name: input.name.trim().to_string(),
                provider: input.provider.trim().to_string(),
                model: input.model.trim().to_string(),
                base_url: input.base_url.and_then(|url| {
                    let trimmed = url.trim().trim_end_matches('/').to_string();
                    (!trimmed.is_empty()).then_some(trimmed)
                }),
                api: input.api,
                reasoning_effort: input.reasoning_effort,
                temperature: input.temperature,
                max_output_tokens: input.max_output_tokens,
                top_p: input.top_p,
                top_k: input.top_k,
                presence_penalty: input.presence_penalty,
                frequency_penalty: input.frequency_penalty,
                stop_sequences: input.stop_sequences,
                seed: input.seed,
                timeout_ms: input.timeout_ms,
                max_steps: input.max_steps,
                max_retries: input.max_retries,
                created_at: existing.map_or(timestamp, |item| item.created_at),
                updated_at: timestamp,
            };
            validate_profile(&profile)?;
            assistant_state::set_active_profile(tx, &profile.id)?;
            let previous_secret = if input.api_key.is_some() {
                credential_read(&profile.id)?
            } else {
                None
            };
            if let Some(secret) = input.api_key.as_deref() {
                if secret.trim().is_empty() {
                    credential_delete(&profile.id)?;
                } else {
                    credential_write(&profile.id, secret.trim())?;
                }
            }
            if let Some(index) = profiles.iter().position(|item| item.id == profile.id) {
                profiles[index] = profile.clone();
            } else {
                profiles.push(profile.clone());
            }
            if let Err(error) = write_profiles(&path, &profiles) {
                if input.api_key.is_some() {
                    match previous_secret {
                        Some(secret) => {
                            let _ = credential_write(&profile.id, &secret);
                        }
                        None => {
                            let _ = credential_delete(&profile.id);
                        }
                    }
                }
                return Err(error);
            }
            Ok(profile)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) async fn delete(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        Uuid::parse_str(&id).map_err(|_| "供应商配置 ID 无效。".to_string())?;
        let directory = store_dir(&app)?;
        assistant_state::transaction(&directory, |_| {
            let path = directory.join(STORE_FILE);
            let mut profiles = read_profiles(&path)?;
            let previous_secret = credential_read(&id)?;
            profiles.retain(|profile| profile.id != id);
            credential_delete(&id)?;
            if let Err(error) = write_profiles(&path, &profiles) {
                if let Some(secret) = previous_secret {
                    let _ = credential_write(&id, &secret);
                }
                return Err(error);
            }
            Ok(())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) async fn get_secret(app: AppHandle, id: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Uuid::parse_str(&id).map_err(|_| "供应商配置 ID 无效。".to_string())?;
        require_profile(&app, &id)?;
        credential_read(&id)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) async fn set_secret(app: AppHandle, id: String, secret: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        Uuid::parse_str(&id).map_err(|_| "供应商配置 ID 无效。".to_string())?;
        require_profile(&app, &id)?;
        if secret.trim().is_empty() {
            credential_delete(&id)
        } else {
            credential_write(&id, secret.trim())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) async fn delete_secret(app: AppHandle, id: String) -> Result<(), String> {
    set_secret(app, id, String::new()).await
}

#[derive(Serialize)]
pub(crate) struct TavilySettings {
    key: Option<String>,
    configured: bool,
}

#[tauri::command]
pub(crate) async fn assistant_tavily_key(secret: Option<String>) -> Result<TavilySettings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        const ID: &str = "tavily-search";
        if let Some(value) = secret {
            if value.trim().is_empty() {
                credential_delete(ID)?;
            } else {
                credential_write(ID, value.trim())?;
            }
        }
        let key = credential_read(ID)?;
        let configured = key.as_ref().is_some_and(|key| !key.is_empty())
            || std::env::var_os("TAVILY_API_KEY").is_some_and(|value| !value.is_empty());
        Ok(TavilySettings { key, configured })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssistantProfiles {
    profiles: Vec<AssistantProfile>,
    active_profile_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    initial_model: Option<String>,
}

#[tauri::command]
pub(crate) async fn assistant_profiles_list(
    app: AppHandle,
    legacy_active_profile_id: Option<String>,
) -> Result<AssistantProfiles, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = store_dir(&app)?;
        assistant_state::transaction(&directory, |tx| {
            let profiles = read_profiles(&directory.join(STORE_FILE))?;
            let active_profile_id = assistant_state::select_profile(
                tx,
                &profiles,
                legacy_active_profile_id.as_deref(),
            )?;
            let initial_model = std::env::var("MULTIAWE_ASSISTANT_MODEL")
                .ok()
                .map(|model| model.trim().to_owned())
                .filter(|model| {
                    model
                        .split_once('/')
                        .is_some_and(|(provider, id)| valid_model(provider, id))
                });
            Ok(AssistantProfiles {
                profiles,
                active_profile_id,
                initial_model,
            })
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn assistant_profile_save(
    app: AppHandle,
    input: AssistantProfileInput,
) -> Result<AssistantProfile, String> {
    save(app, input).await
}

#[tauri::command]
pub(crate) async fn assistant_profile_delete(app: AppHandle, id: String) -> Result<(), String> {
    delete(app, id).await
}

#[tauri::command]
pub(crate) async fn assistant_secret_get(
    app: AppHandle,
    id: String,
) -> Result<Option<String>, String> {
    get_secret(app, id).await
}

#[tauri::command]
pub(crate) async fn assistant_secret_set(
    app: AppHandle,
    id: String,
    secret: String,
) -> Result<(), String> {
    set_secret(app, id, secret).await
}

#[tauri::command]
pub(crate) async fn assistant_secret_delete(app: AppHandle, id: String) -> Result<(), String> {
    delete_secret(app, id).await
}
