//! Claude Desktop's first-party sign-in cookies. Chat and project databases stay in place.
use super::{FileChange, protect, unprotect};
use crate::error::{Error, Result, require};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce, aead::Aead};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OpenFlags, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use zeroize::Zeroizing;

const COOKIE_NAMES: &[&str] = &[
    "sessionKey",
    "sessionKeyV2",
    "sessionKeyV3",
    "sessionKeyLC",
    "sessionKeyV3LC",
    "lastActiveOrg",
    "routingHint",
    "anthropic-device-id",
];
const COOKIE_SCHEMA: &str = "
CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY,value LONGVARCHAR);
INSERT INTO meta VALUES('version','24'),('last_compatible_version','24');
CREATE TABLE cookies(creation_utc INTEGER NOT NULL,host_key TEXT NOT NULL,
top_frame_site_key TEXT NOT NULL,name TEXT NOT NULL,value TEXT NOT NULL,
encrypted_value BLOB NOT NULL,path TEXT NOT NULL,expires_utc INTEGER NOT NULL,
is_secure INTEGER NOT NULL,is_httponly INTEGER NOT NULL,last_access_utc INTEGER NOT NULL,
has_expires INTEGER NOT NULL,is_persistent INTEGER NOT NULL,priority INTEGER NOT NULL,
samesite INTEGER NOT NULL,source_scheme INTEGER NOT NULL,source_port INTEGER NOT NULL,
last_update_utc INTEGER NOT NULL,source_type INTEGER NOT NULL,has_cross_site_ancestor INTEGER NOT NULL);
CREATE UNIQUE INDEX cookies_unique_index ON cookies(host_key,top_frame_site_key,
has_cross_site_ancestor,name,path,source_scheme,source_port);";

#[derive(Serialize, Deserialize)]
struct Login {
    version: u8,
    account: String,
    cookies: Vec<Cookie>,
}

#[derive(Serialize, Deserialize)]
struct Cookie {
    host: String,
    name: String,
    value: Zeroizing<String>,
    path: String,
    top_frame_site: String,
    creation: i64,
    expires: i64,
    secure: i64,
    httponly: i64,
    last_access: i64,
    has_expires: i64,
    persistent: i64,
    priority: i64,
    same_site: i64,
    source_scheme: i64,
    source_port: i64,
    last_update: i64,
    source_type: i64,
    cross_site_ancestor: i64,
}

fn supported_host(host: &str) -> bool {
    matches!(
        host,
        "claude.ai" | ".claude.ai" | "claude.com" | ".claude.com"
    )
}

fn is_session(name: &str) -> bool {
    matches!(name, "sessionKey" | "sessionKeyV2" | "sessionKeyV3")
}

fn parse(payload: &[u8]) -> Result<Login> {
    let login: Login =
        serde_json::from_slice(payload).map_err(|_| Error::new("Claude 登录凭证格式无效。"))?;
    require(login.version == 1, "Claude 登录凭证版本不受支持。")?;
    uuid::Uuid::parse_str(&login.account)
        .map_err(|_| Error::new("Claude 登录凭证缺少账号 ID。"))?;
    require(
        !login.cookies.is_empty()
            && login.cookies.len() <= 64
            && login.cookies.iter().all(|cookie| {
                supported_host(&cookie.host)
                    && COOKIE_NAMES.contains(&cookie.name.as_str())
                    && cookie.path == "/"
                    && cookie.top_frame_site.is_empty()
                    && cookie.value.len() <= 64 * 1024
                    && [
                        cookie.secure,
                        cookie.httponly,
                        cookie.has_expires,
                        cookie.persistent,
                        cookie.cross_site_ancestor,
                    ]
                    .iter()
                    .all(|value| (0..=1).contains(value))
                    && (0..=2).contains(&cookie.priority)
                    && (-1..=2).contains(&cookie.same_site)
                    && (0..=2).contains(&cookie.source_scheme)
                    && (-1..=65535).contains(&cookie.source_port)
                    && (0..=3).contains(&cookie.source_type)
            })
            && login
                .cookies
                .iter()
                .any(|cookie| is_session(&cookie.name) && !cookie.value.is_empty()),
        "Claude 登录凭证中未找到受支持的会话。",
    )?;
    Ok(login)
}

pub(super) fn account(payload: &[u8]) -> Result<String> {
    Ok(uuid::Uuid::parse_str(&parse(payload)?.account)
        .map_err(|_| Error::new("Claude 登录凭证缺少账号 ID。"))?
        .to_string())
}

fn read_json(path: &Path) -> Result<serde_json::Value> {
    super::super::windows::no_links(path)?;
    match fs::read(path) {
        Ok(bytes) => {
            let value: serde_json::Value = serde_json::from_slice(&bytes)
                .map_err(|_| Error::new("Claude 本地登录配置无效。"))?;
            require(value.is_object(), "Claude 本地登录配置无效。")?;
            Ok(value)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::json!({})),
        Err(error) => Err(error.into()),
    }
}

fn master_key(state: &serde_json::Value) -> Result<Zeroizing<Vec<u8>>> {
    let encoded = state
        .pointer("/os_crypt/encrypted_key")
        .and_then(|value| value.as_str())
        .ok_or_else(|| Error::new("Claude 本地加密密钥尚未初始化。"))?;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| Error::new("Claude 本地加密密钥格式无效。"))?;
    let protected = bytes
        .strip_prefix(b"DPAPI")
        .ok_or_else(|| Error::new("Claude 本地加密密钥格式不受支持。"))?;
    let key = unprotect(protected)?;
    require(key.len() == 32, "Claude 本地加密密钥长度无效。")?;
    Ok(key)
}

fn cipher(key: &[u8]) -> Result<Aes256Gcm> {
    Aes256Gcm::new_from_slice(key).map_err(|_| Error::new("Claude 本地加密密钥长度无效。"))
}

fn decrypt_cookie(
    key: &[u8],
    host: &str,
    encrypted: &[u8],
    version: i64,
) -> Result<Zeroizing<String>> {
    let plaintext = if encrypted.starts_with(b"v10") || encrypted.starts_with(b"v11") {
        require(encrypted.len() >= 31, "Claude 会话加密数据无效。")?;
        Zeroizing::new(
            cipher(key)?
                .decrypt(Nonce::from_slice(&encrypted[3..15]), &encrypted[15..])
                .map_err(|_| {
                    Error::new("无法解密 Claude 会话，请在拥有该实例的 Windows 账号中导出。")
                })?,
        )
    } else {
        require(
            !encrypted.starts_with(b"v20"),
            "此 Claude 会话使用的设备绑定加密暂不支持迁移。",
        )?;
        unprotect(encrypted)?
    };
    let value = if version >= 24 {
        let digest = Sha256::digest(host.as_bytes());
        require(
            plaintext.starts_with(&digest),
            "Claude 会话所属域校验失败。",
        )?;
        &plaintext[32..]
    } else {
        plaintext.as_slice()
    };
    Ok(Zeroizing::new(
        std::str::from_utf8(value)
            .map_err(|_| Error::new("Claude 会话内容格式无效。"))?
            .to_owned(),
    ))
}

fn encrypt_cookie(key: &[u8], cookie: &Cookie, version: i64) -> Result<Zeroizing<Vec<u8>>> {
    let mut plaintext = Zeroizing::new(Vec::new());
    if version >= 24 {
        plaintext.extend_from_slice(&Sha256::digest(cookie.host.as_bytes()));
    }
    plaintext.extend_from_slice(cookie.value.as_bytes());
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| Error::new("无法生成安全随机数。"))?;
    let encrypted = cipher(key)?
        .encrypt(Nonce::from_slice(&nonce), plaintext.as_slice())
        .map_err(|_| Error::new("无法加密 Claude 会话。"))?;
    let mut output = Zeroizing::new(b"v10".to_vec());
    output.extend_from_slice(&nonce);
    output.extend_from_slice(&encrypted);
    Ok(output)
}

fn database_version(db: &Connection) -> Result<i64> {
    db.query_row("SELECT value FROM meta WHERE key='version'", [], |row| {
        let value: String = row.get(0)?;
        value.parse().map_err(|_| rusqlite::Error::InvalidQuery)
    })
    .map_err(|_| Error::new("Claude 会话数据库版本无效。"))
}

fn columns(db: &Connection) -> Result<Vec<String>> {
    let mut statement = db.prepare("PRAGMA table_info(cookies)").map_err(db_error)?;
    statement
        .query_map([], |row| row.get(1))
        .map_err(db_error)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(db_error)
}

fn db_error(_: rusqlite::Error) -> Error {
    Error::new("无法读取或准备 Claude 会话数据库，请先完全停止实例。")
}

pub(super) fn capture(desktop: &Path, _backend: &Path) -> Result<Zeroizing<Vec<u8>>> {
    let config = read_json(&desktop.join("config.json"))?;
    let account = match config.get("lastKnownAccountUuid") {
        None | Some(serde_json::Value::Null) => {
            return Err(super::no_login("此 Claude 实例尚未记录登录账号。"));
        }
        Some(serde_json::Value::String(value)) if value.trim().is_empty() => {
            return Err(super::no_login("此 Claude 实例尚未记录登录账号。"));
        }
        Some(serde_json::Value::String(value)) => value.to_owned(),
        _ => return Err(Error::new("Claude 桌面登录账号格式无效。")),
    };
    uuid::Uuid::parse_str(&account).map_err(|_| Error::new("Claude 桌面登录账号 ID 无效。"))?;
    for relative in ["Local State", "Network/Cookies"] {
        let path = desktop.join(relative);
        super::super::windows::no_links(&path)?;
        if !path.try_exists()? {
            return Err(super::no_login("此 Claude 实例尚未初始化登录存储。"));
        }
    }
    let key = master_key(&read_json(&desktop.join("Local State"))?)?;
    super::super::windows::no_links(&desktop.join("Network/Cookies"))?;
    let db = Connection::open_with_flags(
        desktop.join("Network/Cookies"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(db_error)?;
    let version = database_version(&db)?;
    require(
        (20..=24).contains(&version),
        "Claude 会话数据库版本不受支持。",
    )?;
    let available = columns(&db)?;
    let optional = |name: &str, fallback: &str| {
        if available.iter().any(|column| column == name) {
            name.to_owned()
        } else {
            fallback.to_owned()
        }
    };
    let sql = format!(
        "SELECT host_key,name,value,encrypted_value,path,{},creation_utc,expires_utc,
        is_secure,is_httponly,last_access_utc,has_expires,is_persistent,priority,samesite,
        source_scheme,source_port,{},{},{} FROM cookies WHERE host_key IN
        ('claude.ai','.claude.ai','claude.com','.claude.com') ORDER BY host_key,name,path",
        optional("top_frame_site_key", "''"),
        optional("last_update_utc", "0"),
        optional("source_type", "0"),
        optional("has_cross_site_ancestor", "0")
    );
    let mut statement = db.prepare(&sql).map_err(db_error)?;
    let mut rows = statement.query([]).map_err(db_error)?;
    let mut cookies = Vec::new();
    while let Some(row) = rows.next().map_err(db_error)? {
        let name: String = row.get(1).map_err(db_error)?;
        if !COOKIE_NAMES.contains(&name.as_str()) {
            continue;
        }
        let host: String = row.get(0).map_err(db_error)?;
        let encrypted: Vec<u8> = row.get(3).map_err(db_error)?;
        let value = if encrypted.is_empty() {
            Zeroizing::new(row.get::<_, String>(2).map_err(db_error)?)
        } else {
            decrypt_cookie(&key, &host, &encrypted, version)?
        };
        cookies.push(Cookie {
            host,
            name,
            value,
            path: row.get(4).map_err(db_error)?,
            top_frame_site: row.get(5).map_err(db_error)?,
            creation: row.get(6).map_err(db_error)?,
            expires: row.get(7).map_err(db_error)?,
            secure: row.get(8).map_err(db_error)?,
            httponly: row.get(9).map_err(db_error)?,
            last_access: row.get(10).map_err(db_error)?,
            has_expires: row.get(11).map_err(db_error)?,
            persistent: row.get(12).map_err(db_error)?,
            priority: row.get(13).map_err(db_error)?,
            same_site: row.get(14).map_err(db_error)?,
            source_scheme: row.get(15).map_err(db_error)?,
            source_port: row.get(16).map_err(db_error)?,
            last_update: row.get(17).map_err(db_error)?,
            source_type: row.get(18).map_err(db_error)?,
            cross_site_ancestor: row.get(19).map_err(db_error)?,
        });
    }
    if !cookies
        .iter()
        .any(|cookie| is_session(&cookie.name) && !cookie.value.is_empty())
    {
        return Err(super::no_login("此 Claude 实例未保存登录会话。"));
    }
    let payload = Zeroizing::new(serde_json::to_vec(&Login {
        version: 1,
        account,
        cookies,
    })?);
    parse(&payload)?;
    Ok(payload)
}

pub(super) fn prepare(desktop: &Path, _backend: &Path, payload: &[u8]) -> Result<Vec<FileChange>> {
    prepare_impl(desktop, payload, false)
}

pub(super) fn prepare_import(
    desktop: &Path,
    _backend: &Path,
    payload: &[u8],
) -> Result<Vec<FileChange>> {
    prepare_impl(desktop, payload, true)
}

fn prepare_impl(desktop: &Path, payload: &[u8], allow_rekey: bool) -> Result<Vec<FileChange>> {
    let login = parse(payload)?;
    let mut state = read_json(&desktop.join("Local State"))?;
    let mut changes = Vec::new();
    let previous_key = if state.pointer("/os_crypt/encrypted_key").is_some() {
        match master_key(&state) {
            Ok(key) => Some(key),
            Err(_) if allow_rekey => None,
            Err(error) => return Err(error),
        }
    } else {
        None
    };
    let key = if let Some(key) = previous_key {
        key
    } else {
        let mut key = Zeroizing::new(vec![0u8; 32]);
        getrandom::fill(&mut key).map_err(|_| Error::new("无法生成安全随机数。"))?;
        let mut encoded = b"DPAPI".to_vec();
        encoded.extend_from_slice(&protect(&key)?);
        if state.get("os_crypt").is_none() {
            state["os_crypt"] = serde_json::json!({});
        }
        require(state["os_crypt"].is_object(), "Claude 本地加密配置无效。")?;
        state["os_crypt"]["encrypted_key"] = serde_json::Value::String(STANDARD.encode(encoded));
        changes.push(FileChange {
            path: desktop.join("Local State"),
            bytes: Some(Zeroizing::new(serde_json::to_vec(&state)?)),
        });
        key
    };
    let scratch = tempfile::tempdir()?;
    let database = scratch.path().join("Cookies");
    let existing = desktop.join("Network/Cookies");
    super::super::windows::no_links(&existing)?;
    if existing.is_file() {
        let source = Connection::open_with_flags(&existing, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(db_error)?;
        source.backup("main", &database, None).map_err(db_error)?;
    }
    let mut db = Connection::open(&database).map_err(db_error)?;
    if !existing.is_file() {
        db.execute_batch(COOKIE_SCHEMA).map_err(db_error)?;
    }
    let version = database_version(&db)?;
    require(
        (20..=24).contains(&version),
        "Claude 会话数据库版本不受支持。",
    )?;
    let available = columns(&db)?;
    let transaction = db.transaction().map_err(db_error)?;
    for host in ["claude.ai", ".claude.ai", "claude.com", ".claude.com"] {
        for name in COOKIE_NAMES {
            transaction
                .execute(
                    "DELETE FROM cookies WHERE host_key=?1 AND name=?2",
                    params![host, name],
                )
                .map_err(db_error)?;
        }
    }
    for cookie in &login.cookies {
        insert_cookie(&transaction, &available, &key, cookie, version)?;
    }
    transaction.commit().map_err(db_error)?;
    db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;")
        .map_err(db_error)?;
    drop(db);
    changes.push(FileChange {
        path: existing,
        bytes: Some(Zeroizing::new(fs::read(database)?)),
    });
    for suffix in ["Cookies-wal", "Cookies-shm"] {
        let path = desktop.join("Network").join(suffix);
        if path.exists() {
            changes.push(FileChange { path, bytes: None });
        }
    }
    let mut config = read_json(&desktop.join("config.json"))?;
    config["lastKnownAccountUuid"] = login.account.into();
    config["windowSizeWasSignedIn"] = true.into();
    changes.push(FileChange {
        path: desktop.join("config.json"),
        bytes: Some(Zeroizing::new(serde_json::to_vec(&config)?)),
    });
    Ok(changes)
}

fn insert_cookie(
    db: &Connection,
    available: &[String],
    key: &[u8],
    cookie: &Cookie,
    version: i64,
) -> Result<()> {
    use rusqlite::types::Value;
    let encrypted = encrypt_cookie(key, cookie, version)?;
    let fields = [
        ("host_key", Value::Text(cookie.host.clone())),
        ("name", Value::Text(cookie.name.clone())),
        ("value", Value::Text(String::new())),
        ("encrypted_value", Value::Blob(encrypted.to_vec())),
        ("path", Value::Text(cookie.path.clone())),
        (
            "top_frame_site_key",
            Value::Text(cookie.top_frame_site.clone()),
        ),
        ("creation_utc", Value::Integer(cookie.creation)),
        ("expires_utc", Value::Integer(cookie.expires)),
        ("is_secure", Value::Integer(cookie.secure)),
        ("is_httponly", Value::Integer(cookie.httponly)),
        ("last_access_utc", Value::Integer(cookie.last_access)),
        ("has_expires", Value::Integer(cookie.has_expires)),
        ("is_persistent", Value::Integer(cookie.persistent)),
        ("priority", Value::Integer(cookie.priority)),
        ("samesite", Value::Integer(cookie.same_site)),
        ("source_scheme", Value::Integer(cookie.source_scheme)),
        ("source_port", Value::Integer(cookie.source_port)),
        ("last_update_utc", Value::Integer(cookie.last_update)),
        ("source_type", Value::Integer(cookie.source_type)),
        (
            "has_cross_site_ancestor",
            Value::Integer(cookie.cross_site_ancestor),
        ),
    ];
    let fields: Vec<_> = fields
        .into_iter()
        .filter(|(name, _)| available.iter().any(|column| column == name))
        .collect();
    let names = fields
        .iter()
        .map(|(name, _)| *name)
        .collect::<Vec<_>>()
        .join(",");
    let placeholders = vec!["?"; fields.len()].join(",");
    db.execute(
        &format!("INSERT INTO cookies({names}) VALUES({placeholders})"),
        rusqlite::params_from_iter(fields.iter().map(|(_, value)| value)),
    )
    .map_err(db_error)?;
    Ok(())
}

#[cfg(test)]
pub(super) fn fixture(account: &str, value: &str) -> Zeroizing<Vec<u8>> {
    let mut login = parse(&tests::payload(value)).unwrap();
    login.account = account.into();
    Zeroizing::new(serde_json::to_vec(&login).unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACCOUNT: &str = "7ad2fb55-3b55-4b20-925f-a11b4eac3632";

    fn cookie(value: &str) -> Cookie {
        Cookie {
            host: ".claude.ai".into(),
            name: "sessionKey".into(),
            value: Zeroizing::new(value.into()),
            path: "/".into(),
            top_frame_site: String::new(),
            creation: 1,
            expires: 99_999_999_999_999_999,
            secure: 1,
            httponly: 1,
            last_access: 1,
            has_expires: 1,
            persistent: 1,
            priority: 1,
            same_site: -1,
            source_scheme: 2,
            source_port: 443,
            last_update: 1,
            source_type: 2,
            cross_site_ancestor: 0,
        }
    }

    pub(super) fn payload(value: &str) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(
            serde_json::to_vec(&Login {
                version: 1,
                account: ACCOUNT.into(),
                cookies: vec![cookie(value)],
            })
            .unwrap(),
        )
    }

    fn apply(changes: Vec<FileChange>) {
        for change in changes {
            if let Some(bytes) = change.bytes {
                fs::create_dir_all(change.path.parent().unwrap()).unwrap();
                fs::write(change.path, &*bytes).unwrap();
            } else if change.path.exists() {
                fs::remove_file(change.path).unwrap();
            }
        }
    }

    #[test]
    fn fresh_restore_reencrypts_cookies_and_preserves_only_login() {
        let root = tempfile::tempdir().unwrap();
        let first = root.path().join("first");
        let second = root.path().join("second");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        apply(prepare(&first, root.path(), &payload("synthetic-session-one")).unwrap());
        let exported = capture(&first, root.path()).unwrap();
        assert_eq!(account(&exported).unwrap(), ACCOUNT);
        apply(prepare(&second, root.path(), &exported).unwrap());
        let restored = parse(&capture(&second, root.path()).unwrap()).unwrap();
        assert_eq!(restored.cookies[0].value.as_str(), "synthetic-session-one");
        let source_key = master_key(&read_json(&first.join("Local State")).unwrap()).unwrap();
        let target_key = master_key(&read_json(&second.join("Local State")).unwrap()).unwrap();
        assert_ne!(*source_key, *target_key);
        assert!(!second.join("IndexedDB").exists());
    }

    #[test]
    fn prepared_update_keeps_other_cookies_settings_and_history() {
        let root = tempfile::tempdir().unwrap();
        apply(prepare(root.path(), root.path(), &payload("synthetic-old")).unwrap());
        let config_path = root.path().join("config.json");
        let mut config = read_json(&config_path).unwrap();
        config["locale"] = "keep-locale".into();
        fs::write(&config_path, serde_json::to_vec(&config).unwrap()).unwrap();
        let history = root.path().join("local-agent-mode-sessions");
        fs::create_dir(&history).unwrap();
        fs::write(history.join("original.json"), b"keep history").unwrap();
        let database_path = root.path().join("Network/Cookies");
        let db = Connection::open(&database_path).unwrap();
        let mut other = cookie("not an auth cookie");
        other.name = "CH-prefers-color-scheme".into();
        let key = master_key(&read_json(&root.path().join("Local State")).unwrap()).unwrap();
        insert_cookie(&db, &columns(&db).unwrap(), &key, &other, 24).unwrap();
        drop(db);
        let before = capture(root.path(), root.path()).unwrap();
        let changes = prepare(root.path(), root.path(), &payload("synthetic-updated")).unwrap();
        assert_eq!(*capture(root.path(), root.path()).unwrap(), *before);
        apply(changes);
        assert_eq!(
            parse(&capture(root.path(), root.path()).unwrap())
                .unwrap()
                .cookies[0]
                .value
                .as_str(),
            "synthetic-updated"
        );
        assert_eq!(read_json(&config_path).unwrap()["locale"], "keep-locale");
        assert_eq!(
            fs::read(history.join("original.json")).unwrap(),
            b"keep history"
        );
        let db = Connection::open(&database_path).unwrap();
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM cookies WHERE name='CH-prefers-color-scheme'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            *master_key(&read_json(&root.path().join("Local State")).unwrap()).unwrap(),
            *key
        );
    }

    #[test]
    fn rejects_modified_host_and_damaged_ciphertext() {
        let mut login = parse(&payload("synthetic-session")).unwrap();
        login.cookies[0].host = "example.com".into();
        assert!(account(&serde_json::to_vec(&login).unwrap()).is_err());
        let key = [2u8; 32];
        let mut encrypted = encrypt_cookie(&key, &cookie("synthetic-session"), 24).unwrap();
        let last = encrypted.len() - 1;
        encrypted[last] ^= 1;
        assert!(decrypt_cookie(&key, ".claude.ai", &encrypted, 24).is_err());
        let encrypted = encrypt_cookie(&key, &cookie("synthetic-session"), 24).unwrap();
        assert!(decrypt_cookie(&key, "claude.com", &encrypted, 24).is_err());
    }

    #[test]
    fn fresh_import_can_rekey_foreign_dpapi_state_while_updates_refuse_it() {
        let root = tempfile::tempdir().unwrap();
        apply(prepare(root.path(), root.path(), &payload("synthetic-old")).unwrap());
        let state_path = root.path().join("Local State");
        fs::write(
            &state_path,
            serde_json::to_vec(&serde_json::json!({
                "os_crypt": {"encrypted_key": STANDARD.encode(b"DPAPIforeign-windows-protection")},
                "uninstall_metrics": {"keep": true}
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(prepare(root.path(), root.path(), &payload("synthetic-new")).is_err());
        apply(prepare_import(root.path(), root.path(), &payload("synthetic-new")).unwrap());
        assert_eq!(
            parse(&capture(root.path(), root.path()).unwrap())
                .unwrap()
                .cookies[0]
                .value
                .as_str(),
            "synthetic-new"
        );
        assert_eq!(
            read_json(&state_path).unwrap()["uninstall_metrics"]["keep"],
            true
        );
    }
}
