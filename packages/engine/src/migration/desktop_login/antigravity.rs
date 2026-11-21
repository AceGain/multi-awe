//! Antigravity 2 desktop OAuth token profiles. The backend accepts the same JSON
//! profile from the Windows keyring and its per-home file token store.
use super::FileChange;
use crate::{
    error::{Error, Result, require},
    migration::windows,
};
use serde_json::Value;
use std::{fs, io::Read, path::Path};
use zeroize::Zeroizing;

const TOKEN_FILE: &str = ".gemini/jetski-standalone-oauth-token";
const FILE_MODE_MARKER: &str = ".gemini/cache/antigravity-keyring-unavailable";
const KEYRING_TARGET: &str = "gemini:antigravity";
const MAX_TOKEN_SIZE: usize = 1024 * 1024;

fn read_file(path: &Path) -> Result<Option<Zeroizing<Vec<u8>>>> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
        Ok(_) => (),
    }
    windows::no_links(path)?;
    let mut bytes = Zeroizing::new(Vec::new());
    fs::File::open(path)?
        .take((MAX_TOKEN_SIZE + 1) as u64)
        .read_to_end(&mut bytes)?;
    require(
        bytes.len() <= MAX_TOKEN_SIZE,
        "Antigravity 登录资料超过大小限制。",
    )?;
    Ok(Some(bytes))
}

#[derive(serde::Deserialize)]
struct Token<'a> {
    #[serde(borrow)]
    refresh_token: &'a str,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum AuthMethod {
    Consumer,
    Gcp,
    Wif,
}

#[derive(serde::Deserialize)]
struct TokenProfile<'a> {
    #[serde(borrow)]
    token: Token<'a>,
    id_token_email: &'a str,
    auth_method: AuthMethod,
}

fn validate(payload: &[u8]) -> Result<TokenProfile<'_>> {
    require(
        payload.len() <= MAX_TOKEN_SIZE,
        "Antigravity 登录资料超过大小限制。",
    )?;
    let value: TokenProfile<'_> = serde_json::from_slice(payload)
        .map_err(|_| Error::new("Antigravity 登录资料格式无效。"))?;
    require(
        !value.token.refresh_token.is_empty(),
        "Antigravity 登录资料缺少可恢复的刷新凭证。",
    )?;
    require(
        !value.id_token_email.trim().is_empty(),
        "无法读取 Antigravity 登录账号，请先在源实例登录。",
    )?;
    Ok(value)
}

#[derive(serde::Serialize, serde::Deserialize)]
struct LoginPayload {
    version: u8,
    profile: Zeroizing<Vec<u8>>,
    #[serde(default)]
    is_gcp_tos: Option<Value>,
}

fn decode(payload: &[u8]) -> Result<LoginPayload> {
    if let Ok(login) = serde_json::from_slice::<LoginPayload>(payload) {
        require(login.version == 1, "Antigravity 凭证包版本不受支持。")?;
        validate(&login.profile)?;
        require(
            login.is_gcp_tos.as_ref().is_none_or(|value| {
                matches!(value, Value::Bool(_))
                    || matches!(value, Value::String(text) if text == "true" || text == "false")
            }),
            "Antigravity 登录条款标记格式无效。",
        )?;
        return Ok(login);
    }
    // Earlier MAWEB04 packages stored the raw official token profile.
    validate(payload)?;
    Ok(LoginPayload {
        version: 1,
        profile: Zeroizing::new(payload.to_vec()),
        is_gcp_tos: None,
    })
}

pub(super) fn capture(desktop: &Path, backend: &Path) -> Result<Zeroizing<Vec<u8>>> {
    let storage = match read_file(&desktop.join("app_storage.json"))? {
        Some(bytes) => {
            let value: Value = serde_json::from_slice(&bytes)
                .map_err(|_| Error::new("Antigravity 桌面配置格式无效。"))?;
            require(value.is_object(), "Antigravity 桌面配置格式无效。")?;
            Some(value)
        }
        None => None,
    };
    let is_gcp_tos = match storage
        .as_ref()
        .and_then(|value| value.get("jetski.onboarding.lastLoginIsGcpTos"))
    {
        None | Some(Value::Null) => None,
        Some(value @ Value::Bool(_)) => Some(value.clone()),
        Some(Value::String(value)) if value == "true" || value == "false" => {
            Some(Value::String(value.clone()))
        }
        _ => return Err(Error::new("Antigravity 登录条款标记格式无效。")),
    };
    let marker = backend.join(FILE_MODE_MARKER);
    windows::no_links(&marker)?;
    let file_mode = match fs::metadata(&marker) {
        Ok(metadata) => {
            require(metadata.is_file(), "Antigravity 登录存储标记无效。")?;
            true
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(error.into()),
    };
    let profile = if file_mode {
        read_file(&backend.join(TOKEN_FILE))?
            .ok_or_else(|| Error::new("未找到此 Antigravity 实例的文件登录凭证。"))?
    } else {
        // The OS credential is shared by the official client. Require an account
        // record in this exact desktop profile before accessing that credential.
        let storage = storage
            .as_ref()
            .ok_or_else(|| super::no_login("此 Antigravity 实例尚未登录。"))?;
        let previous_account = match storage.get("jetski.onboarding.lastLoginUsername") {
            None | Some(Value::Null) => {
                return Err(super::no_login("此 Antigravity 实例尚未记录登录账号。"));
            }
            Some(Value::String(value)) if value.trim().is_empty() => {
                return Err(super::no_login("此 Antigravity 实例尚未记录登录账号。"));
            }
            Some(Value::String(value)) => value,
            _ => return Err(Error::new("Antigravity 桌面登录账号格式无效。")),
        };
        let bytes = match windows::read(KEYRING_TARGET)? {
            Some(stored) => stored.blob,
            None => read_file(&backend.join(TOKEN_FILE))?
                .ok_or_else(|| super::no_login("未找到 Antigravity 登录凭证，请先登录此实例。"))?,
        };
        let current_account = validate(&bytes)?.id_token_email;
        require(
            previous_account
                .trim()
                .eq_ignore_ascii_case(current_account.trim()),
            "Antigravity 的共享登录账号与此实例记录的账号不同，请先核对此实例登录状态。",
        )?;
        bytes
    };
    validate(&profile)?;
    Ok(Zeroizing::new(serde_json::to_vec(&LoginPayload {
        version: 1,
        profile,
        is_gcp_tos,
    })?))
}

/// Select file credentials only for a home containing a restored token profile.
/// The launcher uses the returned flag to enable the client's file-storage
/// detector in the child process environment.
pub(crate) fn prepare_launch(backend: &Path) -> Result<bool> {
    let marker = backend.join(FILE_MODE_MARKER);
    windows::no_links(&marker)?;
    if !marker.try_exists()? {
        return Ok(false);
    }
    let Some(bytes) = read_file(&backend.join(TOKEN_FILE))? else {
        return Ok(false);
    };
    validate(&bytes)?;
    let file = fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(marker)?;
    file.sync_all()?;
    Ok(true)
}

pub(super) fn account(payload: &[u8]) -> Result<String> {
    let login = decode(payload)?;
    let value = validate(&login.profile)?;
    Ok(value.id_token_email.trim().to_lowercase())
}

pub(super) fn prepare(desktop: &Path, backend: &Path, payload: &[u8]) -> Result<Vec<FileChange>> {
    let login = decode(payload)?;
    let value = validate(&login.profile)?;
    let email = value.id_token_email;
    let is_gcp_tos = login.is_gcp_tos.unwrap_or_else(|| {
        Value::String(matches!(value.auth_method, AuthMethod::Gcp | AuthMethod::Wif).to_string())
    });
    let storage_path = desktop.join("app_storage.json");
    let mut storage = match read_file(&storage_path)? {
        Some(bytes) => serde_json::from_slice::<Value>(&bytes)
            .map_err(|_| Error::new("Antigravity 桌面配置格式无效。"))?,
        None => serde_json::json!({}),
    };
    let object = storage
        .as_object_mut()
        .ok_or_else(|| Error::new("Antigravity 桌面配置格式无效。"))?;
    object.insert(
        "jetski.onboarding.lastLoginUsername".into(),
        Value::String(email.into()),
    );
    object
        .entry("jetski.onboarding.lastLoginIsGcpTos")
        .or_insert(is_gcp_tos);
    Ok(vec![
        FileChange {
            path: backend.join(TOKEN_FILE),
            bytes: Some(login.profile),
        },
        FileChange {
            path: storage_path,
            bytes: Some(Zeroizing::new(serde_json::to_vec(&storage)?)),
        },
        FileChange {
            path: backend.join(FILE_MODE_MARKER),
            bytes: Some(Zeroizing::new(Vec::new())),
        },
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn token() -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "token": { "access_token": "synthetic-access", "refresh_token": "synthetic-refresh", "token_type": "Bearer", "expiry": "2099-01-01T00:00:00Z" },
            "auth_method": "consumer", "id_token_email": "Same@Example.test", "writer_id": "synthetic-writer"
        })).unwrap()
    }

    #[test]
    fn credential_restore_preserves_desktop_and_conversation_data() {
        let temp = tempfile::tempdir().unwrap();
        let desktop = temp.path().join("desktop");
        let backend = temp.path().join("home");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(&backend).unwrap();
        fs::write(
            desktop.join("app_storage.json"),
            br#"{"projectsOrder":["keep-project"],"sidebarWidth":281}"#,
        )
        .unwrap();
        fs::create_dir_all(backend.join(".gemini/antigravity")).unwrap();
        fs::write(
            backend.join(".gemini/antigravity/conversation_summaries.db"),
            b"keep conversations",
        )
        .unwrap();
        let bytes = token();
        assert_eq!(account(&bytes).unwrap(), "same@example.test");
        let changes = prepare(&desktop, &backend, &bytes).unwrap();
        assert_eq!(changes.len(), 3);
        let storage: Value = serde_json::from_slice(changes[1].bytes.as_ref().unwrap()).unwrap();
        assert_eq!(
            storage["projectsOrder"],
            serde_json::json!(["keep-project"])
        );
        assert_eq!(storage["sidebarWidth"], 281);
        assert_eq!(
            fs::read(backend.join(".gemini/antigravity/conversation_summaries.db")).unwrap(),
            b"keep conversations"
        );
        for change in &changes {
            fs::create_dir_all(change.path.parent().unwrap()).unwrap();
            fs::write(&change.path, change.bytes.as_ref().unwrap()).unwrap();
        }
        assert!(prepare_launch(&backend).unwrap());
        assert_eq!(
            decode(&capture(&desktop, &backend).unwrap())
                .unwrap()
                .profile
                .as_slice(),
            bytes
        );
    }

    #[test]
    fn ordinary_homes_keep_the_default_authentication_selection() {
        let temp = tempfile::tempdir().unwrap();
        assert!(!prepare_launch(temp.path()).unwrap());
        let marker = temp.path().join(FILE_MODE_MARKER);
        fs::create_dir_all(marker.parent().unwrap()).unwrap();
        fs::write(&marker, b"").unwrap();
        assert!(!prepare_launch(temp.path()).unwrap());
    }

    #[test]
    fn authentication_method_selects_the_matching_onboarding_terms() {
        let temp = tempfile::tempdir().unwrap();
        for (method, business) in [("consumer", false), ("gcp", true), ("wif", true)] {
            let mut profile: Value = serde_json::from_slice(&token()).unwrap();
            profile["auth_method"] = method.into();
            let bytes = serde_json::to_vec(&profile).unwrap();
            let changes = prepare(temp.path(), temp.path(), &bytes).unwrap();
            let storage: Value =
                serde_json::from_slice(changes[1].bytes.as_ref().unwrap()).unwrap();
            assert_eq!(
                storage["jetski.onboarding.lastLoginIsGcpTos"],
                business.to_string()
            );
        }
        let mut profile: Value = serde_json::from_slice(&token()).unwrap();
        profile["auth_method"] = "unknown-future-method".into();
        let bytes = serde_json::to_vec(&profile).unwrap();
        assert!(account(&bytes).is_err());
        assert!(prepare(temp.path(), temp.path(), &bytes).is_err());
    }

    #[test]
    fn captures_onboarding_metadata_for_new_instances_and_preserves_existing_values() {
        let temp = tempfile::tempdir().unwrap();
        let desktop = temp.path().join("desktop");
        let backend = temp.path().join("home");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(backend.join(".gemini/cache")).unwrap();
        let bytes = token();
        fs::write(backend.join(TOKEN_FILE), &bytes).unwrap();
        fs::write(backend.join(FILE_MODE_MARKER), b"").unwrap();
        fs::write(
            desktop.join("app_storage.json"),
            br#"{"jetski.onboarding.lastLoginIsGcpTos":true}"#,
        )
        .unwrap();
        let captured = capture(&desktop, &backend).unwrap();
        assert_eq!(account(&captured).unwrap(), "same@example.test");
        let login = decode(&captured).unwrap();
        assert_eq!(login.is_gcp_tos, Some(Value::Bool(true)));
        assert_eq!(login.profile.as_slice(), bytes);
        let fresh_desktop = temp.path().join("fresh");
        let changes = prepare(&fresh_desktop, &backend, &captured).unwrap();
        assert_eq!(changes[0].bytes.as_ref().unwrap().as_slice(), bytes);
        let storage: Value = serde_json::from_slice(changes[1].bytes.as_ref().unwrap()).unwrap();
        assert_eq!(storage["jetski.onboarding.lastLoginIsGcpTos"], true);
        fs::write(
            desktop.join("app_storage.json"),
            br#"{"jetski.onboarding.lastLoginIsGcpTos":false,"sidebarWidth":281}"#,
        )
        .unwrap();
        let changes = prepare(&desktop, &backend, &captured).unwrap();
        let storage: Value = serde_json::from_slice(changes[1].bytes.as_ref().unwrap()).unwrap();
        assert_eq!(storage["jetski.onboarding.lastLoginIsGcpTos"], false);
        assert_eq!(storage["sidebarWidth"], 281);
    }

    #[test]
    fn string_terms_flags_keep_their_native_storage_type() {
        let temp = tempfile::tempdir().unwrap();
        let desktop = temp.path().join("desktop");
        let backend = temp.path().join("home");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(backend.join(".gemini/cache")).unwrap();
        fs::write(backend.join(TOKEN_FILE), token()).unwrap();
        fs::write(backend.join(FILE_MODE_MARKER), b"").unwrap();
        for original in ["true", "false"] {
            fs::write(
                desktop.join("app_storage.json"),
                serde_json::to_vec(&serde_json::json!({
                    "jetski.onboarding.lastLoginIsGcpTos": original,
                }))
                .unwrap(),
            )
            .unwrap();
            let captured = capture(&desktop, &backend).unwrap();
            assert_eq!(
                decode(&captured).unwrap().is_gcp_tos,
                Some(Value::String(original.into()))
            );
            let changes = prepare(&temp.path().join("fresh"), &backend, &captured).unwrap();
            let fresh: Value = serde_json::from_slice(changes[1].bytes.as_ref().unwrap()).unwrap();
            assert_eq!(fresh["jetski.onboarding.lastLoginIsGcpTos"], original);
            let changes = prepare(&desktop, &backend, &token()).unwrap();
            let existing: Value =
                serde_json::from_slice(changes[1].bytes.as_ref().unwrap()).unwrap();
            assert_eq!(existing["jetski.onboarding.lastLoginIsGcpTos"], original);
        }
    }

    #[test]
    fn rejects_profiles_without_a_stable_account_or_refresh_credential() {
        assert!(account(br#"{"token":{"refresh_token":"fake"}}"#).is_err());
        assert!(
            account(br#"{"token":{"access_token":"fake"},"id_token_email":"a@example.test"}"#)
                .is_err()
        );
    }
}
