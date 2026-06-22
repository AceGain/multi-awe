//! Password-protected login snapshots, compatible with the validated MAWEB01 Windows tool.
mod windows;
use crate::{
    Engine,
    error::{Error, Result, require},
    models::*,
    platform::windows::paths,
    storage,
};
use aes::cipher::{BlockDecryptMut, BlockEncryptMut, KeyIvInit, block_padding::Pkcs7};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

const MAGIC: &[u8] = b"MAWEB01\n";
const PAYLOAD: &[u8] = b"BLOGIN01";
const ITERATIONS: u32 = 600_000;
const MAX_SIZE: usize = 4 * 1024 * 1024;
const AGE_HEADER: &[u8] = b"age-encryption.org/v1\n";
const LOGIN_CONFIG: &[u8] = b"cli_auth_credentials_store = \"keyring\"\n";

#[derive(Clone, Default)]
pub struct Password(Zeroizing<String>);
impl std::fmt::Debug for Password {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[REDACTED]")
    }
}
impl serde::Serialize for Password {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str("[REDACTED]")
    }
}
impl<'de> serde::Deserialize<'de> for Password {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        Ok(Self(Zeroizing::new(String::deserialize(deserializer)?)))
    }
}
impl Password {
    fn bytes(&self) -> Result<&[u8]> {
        require(
            (16..=1024).contains(&self.0.chars().count()),
            "迁移密码须为 16 到 1024 个字符。",
        )?;
        Ok(self.0.as_bytes())
    }
}
struct Payload {
    home: String,
    target: String,
    exported: String,
    blob: Zeroizing<Vec<u8>>,
    age: Vec<u8>,
}
fn hash(data: &[u8]) -> Vec<u8> {
    Sha256::digest(data).to_vec()
}
fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}
fn target_from_canonical(home: &str) -> String {
    format!("secrets|{}.codex", &hex(&hash(home.as_bytes()))[..16])
}
fn canonical_home(home: &Path) -> Result<String> {
    Ok(fs::canonicalize(home)?.to_string_lossy().into_owned())
}
fn target_for_home(home: &Path) -> Result<String> {
    Ok(target_from_canonical(&canonical_home(home)?))
}
fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| Error::new("无法生成安全随机数。"))?;
    Ok(bytes)
}
fn put_u32(output: &mut Vec<u8>, value: usize) {
    output.extend_from_slice(&(value as u32).to_le_bytes());
}
fn put_blob(output: &mut Vec<u8>, value: &[u8]) {
    put_u32(output, value.len());
    output.extend_from_slice(value);
}
fn put_string(output: &mut Vec<u8>, value: &str) {
    let mut length = value.len();
    while length >= 128 {
        output.push((length as u8 & 0x7f) | 0x80);
        length >>= 7;
    }
    output.push(length as u8);
    output.extend_from_slice(value.as_bytes());
}
struct Reader<'a> {
    input: &'a [u8],
    position: usize,
}
impl<'a> Reader<'a> {
    fn take(&mut self, length: usize) -> Result<&'a [u8]> {
        let end = self
            .position
            .checked_add(length)
            .ok_or_else(|| Error::new("迁移包长度无效。"))?;
        let bytes = self
            .input
            .get(self.position..end)
            .ok_or_else(|| Error::new("迁移包不完整。"))?;
        self.position = end;
        Ok(bytes)
    }
    fn u32(&mut self) -> Result<usize> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()) as usize)
    }
    fn blob(&mut self, maximum: usize) -> Result<&'a [u8]> {
        let length = self.u32()?;
        require(length > 0 && length <= maximum, "迁移包字段长度无效。")?;
        self.take(length)
    }
    fn string(&mut self, maximum: usize) -> Result<String> {
        let mut length = 0usize;
        for shift in [0, 7, 14, 21, 28] {
            let byte = self.take(1)?[0];
            length |= ((byte & 127) as usize) << shift;
            require(length <= maximum, "迁移包文本长度无效。")?;
            if byte & 128 == 0 {
                return String::from_utf8(self.take(length)?.to_vec())
                    .map_err(|_| Error::new("迁移包文本编码无效。"));
            }
        }
        Err(Error::new("迁移包文本格式无效。"))
    }
}
fn encode(payload: &Payload) -> Zeroizing<Vec<u8>> {
    let mut output = Zeroizing::new(Vec::new());
    output.extend_from_slice(PAYLOAD);
    for text in [&payload.home, &payload.target, &payload.exported] {
        put_string(&mut output, text);
    }
    put_blob(&mut output, &payload.blob);
    put_blob(&mut output, &payload.age);
    put_blob(&mut output, &hash(&payload.age));
    output
}
fn decode(bytes: &[u8]) -> Result<Payload> {
    let mut reader = Reader {
        input: bytes,
        position: 0,
    };
    require(reader.take(8)? == PAYLOAD, "迁移包内容版本不受支持。")?;
    let home = reader.string(131072)?;
    let target = reader.string(100)?;
    let exported = reader.string(100)?;
    let blob = Zeroizing::new(reader.blob(2560)?.to_vec());
    let age = reader.blob(1024 * 1024)?.to_vec();
    let checksum = reader.blob(32)?;
    require(
        reader.position == bytes.len() && checksum == hash(&age) && age.starts_with(AGE_HEADER),
        "迁移包内容校验失败。",
    )?;
    require(
        target == target_from_canonical(&home),
        "迁移包凭据索引不匹配。",
    )?;
    Ok(Payload {
        home,
        target,
        exported,
        blob,
        age,
    })
}
fn seal(plaintext: &[u8], password: &Password) -> Result<Vec<u8>> {
    let salt = random::<32>()?;
    let iv = random::<16>()?;
    let mut keys = Zeroizing::new([0u8; 64]);
    pbkdf2::pbkdf2_hmac::<Sha256>(password.bytes()?, &salt, ITERATIONS, &mut *keys);
    let mut buffer = Zeroizing::new(vec![0; plaintext.len() + 16]);
    buffer[..plaintext.len()].copy_from_slice(plaintext);
    let cipher = cbc::Encryptor::<aes::Aes256>::new_from_slices(&keys[..32], &iv)
        .unwrap()
        .encrypt_padded_mut::<Pkcs7>(&mut buffer, plaintext.len())
        .map_err(|_| Error::new("迁移包加密失败。"))?;
    let mut package = Vec::new();
    package.extend_from_slice(MAGIC);
    put_u32(&mut package, ITERATIONS as usize);
    package.extend_from_slice(&salt);
    package.extend_from_slice(&iv);
    put_blob(&mut package, cipher);
    let mut mac = Hmac::<Sha256>::new_from_slice(&keys[32..]).unwrap();
    mac.update(&package);
    package.extend_from_slice(&mac.finalize().into_bytes());
    Ok(package)
}
fn open(package: &[u8], password: &Password) -> Result<Payload> {
    require(
        (112..=MAX_SIZE).contains(&package.len()),
        "迁移包长度无效。",
    )?;
    let mut reader = Reader {
        input: package,
        position: 0,
    };
    require(
        reader.take(8)? == MAGIC && reader.u32()? == ITERATIONS as usize,
        "迁移包版本不受支持。请选择 .mawemig 文件。",
    )?;
    let salt = reader.take(32)?;
    let iv = reader.take(16)?;
    let cipher = reader.blob(MAX_SIZE)?;
    require(
        cipher.len() % 16 == 0 && reader.position + 32 == package.len(),
        "迁移包结构无效。",
    )?;
    let tag = reader.take(32)?;
    let mut keys = Zeroizing::new([0u8; 64]);
    pbkdf2::pbkdf2_hmac::<Sha256>(password.bytes()?, salt, ITERATIONS, &mut *keys);
    let mut mac = Hmac::<Sha256>::new_from_slice(&keys[32..]).unwrap();
    mac.update(&package[..package.len() - 32]);
    mac.verify_slice(tag)
        .map_err(|_| Error::new("密码不正确或迁移包已损坏。未写入任何登录资料。"))?;
    let mut plaintext = Zeroizing::new(cipher.to_vec());
    let decoded = cbc::Decryptor::<aes::Aes256>::new_from_slices(&keys[..32], iv)
        .unwrap()
        .decrypt_padded_mut::<Pkcs7>(&mut plaintext)
        .map_err(|_| Error::new("迁移包解密失败。"))?;
    decode(decoded)
}
fn read_small(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take((MAX_SIZE + 1) as u64)
        .read_to_end(&mut bytes)?;
    require(
        !bytes.is_empty() && bytes.len() <= MAX_SIZE,
        "迁移文件为空或超过大小限制。",
    )?;
    Ok(bytes)
}
pub fn export(profile: &Profile, file: &Path, password: &Password) -> Result<serde_json::Value> {
    require(
        profile.app == "chatgpt" && profile.source != "default",
        "目前支持导出 ChatGPT 独立实例的加密登录状态。",
    )?;
    require(
        file.is_absolute() && !file.exists(),
        "请选择尚不存在的迁移包文件。",
    )?;
    let home = Path::new(&profile.root).join("codex-home");
    windows::no_links(&home)?;
    windows::no_links(&home.join("config.toml"))?;
    let config_bytes = Zeroizing::new(read_small(&home.join("config.toml"))?);
    let config_text =
        std::str::from_utf8(&config_bytes).map_err(|_| Error::new("实例配置编码无效。"))?;
    #[derive(serde::Deserialize)]
    struct AuthConfig {
        cli_auth_credentials_store: Option<String>,
        cli_auth_keyring_backend: Option<String>,
    }
    let auth_config: AuthConfig = toml::from_str(config_text.trim_start_matches('\u{feff}'))
        .map_err(|_| Error::new("无法解析实例登录配置。"))?;
    require(
        auth_config.cli_auth_credentials_store.as_deref() == Some("keyring")
            && auth_config
                .cli_auth_keyring_backend
                .as_deref()
                .is_none_or(|backend| backend == "secrets"),
        "目前支持 keyring 加密登录存储；此实例使用其他方式，未进行导出。",
    )?;
    require(
        !paths::overlap(file, Path::new(&profile.root)),
        "迁移包须保存在实例资料目录之外。",
    )?;
    let target = target_for_home(&home)?;
    let secret = windows::read(&target)?.ok_or_else(|| {
        Error::new("未找到对应的加密登录密钥。请确认该实例已登录且使用兼容版本。")
    })?;
    let age_file = home.join("secrets/codex_auth.age");
    windows::no_links(&age_file)?;
    let age = read_small(&age_file)?;
    require(age.starts_with(AGE_HEADER), "实例登录文件格式不受支持。")?;
    let payload = Payload {
        home: canonical_home(&home)?,
        target: target.clone(),
        exported: now(),
        blob: secret.blob.clone(),
        age,
    };
    let package = seal(&encode(&payload), password)?;
    let restored = open(&package, password)?;
    require(
        restored.blob == payload.blob && restored.age == payload.age,
        "导出校验失败。",
    )?;
    let current =
        windows::read(&target)?.ok_or_else(|| Error::new("导出期间登录凭据发生变化，请重试。"))?;
    require(
        current.written == secret.written
            && current.blob == secret.blob
            && read_small(&age_file)? == payload.age
            && read_small(&home.join("config.toml"))? == *config_bytes,
        "导出期间登录资料发生变化，请重试。",
    )?;
    let mut output = windows::create_package(file)?;
    if let Err(error) = output.write_all(&package).and_then(|_| output.sync_all()) {
        drop(output);
        let _ = fs::remove_file(file);
        return Err(error.into());
    }
    Ok(serde_json::json!({"path":file,"message":"登录状态已加密导出。请单独保管迁移密码。"}))
}

pub fn import(
    engine: &Engine,
    config: &mut Config,
    file: &Path,
    root: &str,
    name: &str,
    password: &Password,
) -> Result<serde_json::Value> {
    // Authenticate and fully parse before creating a directory or touching the credential store.
    let payload = open(&read_small(file)?, password)?;
    let id = uuid::Uuid::new_v4().to_string();
    let input = ProfileInput {
        app: "chatgpt".into(),
        name: name.trim().into(),
        note: String::new(),
        color: "#be185d".into(),
        source: "managed".into(),
        root: if root.trim().is_empty() {
            Path::new(&config.settings.default_root)
                .join(&id)
                .to_string_lossy()
                .into_owned()
        } else {
            root.trim().into()
        },
        proxy: config.settings.default_proxy.clone(),
    };
    storage::validate_profile(&input)?;
    require(
        !config
            .profiles
            .iter()
            .any(|p| p.name.eq_ignore_ascii_case(&input.name)),
        "同名实例已存在，请使用其他名称。",
    )?;
    let mut profile = Profile {
        id,
        created_at: now(),
        input,
    };
    let proposed = Path::new(&profile.root);
    windows::no_links(proposed)?;
    let resolved = storage::validate_root(&profile, config, &engine.storage.data, true)?;
    require(
        !resolved.exists(),
        "导入需要尚不存在的新目录，请修改资料位置。",
    )?;
    profile.root = resolved.to_string_lossy().into_owned();
    windows::create_root(&resolved)?;
    let mut transaction = ImportedRoot {
        root: resolved.clone(),
        target: None,
        blob: payload.blob.clone(),
        committed: false,
    };
    let result = (|| -> Result<serde_json::Value> {
        let home = resolved.join("codex-home");
        let secrets = home.join("secrets");
        fs::create_dir_all(&secrets)?;
        fs::create_dir(resolved.join("desktop-data"))?;
        let target = target_for_home(&home)?;
        require(
            target != payload.target,
            "目标资料路径与来源相同，请选择其他新路径。",
        )?;
        require(
            windows::read(&target)?.is_none(),
            "目标路径已有凭据，请选择其他新目录。",
        )?;
        fs::write(secrets.join("codex_auth.age"), &payload.age)?;
        fs::write(home.join("config.toml"), LOGIN_CONFIG)?;
        windows::write_new(&target, &payload.blob)?;
        transaction.target = Some(target.clone());
        require(
            windows::read(&target)?.is_some_and(|stored| stored.blob == payload.blob),
            "新实例凭据校验失败。",
        )?;
        let mut next = config.clone();
        next.profiles.push(profile.clone());
        engine.storage.save(&mut next)?;
        transaction.committed = true;
        *config = next;
        Ok(
            serde_json::json!({"config":config,"profile":profile,"message":"登录状态已导入并创建新实例。请核对代理后启动验证。"}),
        )
    })();
    if result.is_err() {
        transaction.rollback()?;
    }
    result
}
struct ImportedRoot {
    root: PathBuf,
    target: Option<String>,
    blob: Zeroizing<Vec<u8>>,
    committed: bool,
}
impl ImportedRoot {
    fn rollback(&mut self) -> Result<()> {
        if self.committed {
            return Ok(());
        }
        if let Some(target) = &self.target {
            windows::delete_matching(target, &self.blob).map_err(|_| {
                Error::new(format!(
                    "导入失败，目标凭据无法自动回滚。请保留并检查新目录：{}",
                    self.root.display()
                ))
            })?;
            self.target = None;
        }
        for name in [
            "codex-home/secrets/codex_auth.age",
            "codex-home/config.toml",
        ] {
            if let Err(error) = fs::remove_file(self.root.join(name)) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    return Err(Error::new(format!(
                        "导入失败，请检查新建资料目录：{}",
                        self.root.display()
                    )));
                }
            }
        }
        for name in ["codex-home/secrets", "codex-home", "desktop-data", ""] {
            if let Err(error) = fs::remove_dir(self.root.join(name)) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    return Err(Error::new(format!(
                        "导入失败，新目录中有其他内容或无法清理，已保留：{}",
                        self.root.display()
                    )));
                }
            }
        }
        self.committed = true;
        Ok(())
    }
}
impl Drop for ImportedRoot {
    fn drop(&mut self) {
        if self.committed {
            return;
        }
        let _ = self.rollback();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const FIXTURE: &[u8] = include_bytes!("../../tests/fixtures/login-v1.mawemig");
    const TEST_PASSWORD: &str = "synthetic-password-1234567890";
    fn password(text: &str) -> Password {
        Password(Zeroizing::new(text.into()))
    }
    fn fixture_file(parent: &Path) -> PathBuf {
        let file = parent.join("fixture.mawemig");
        fs::write(&file, FIXTURE).unwrap();
        file
    }
    fn engine(parent: &Path) -> std::sync::Arc<Engine> {
        Engine::new(parent.join("manager"), std::env::current_exe().unwrap()).unwrap()
    }
    struct TestCredential {
        target: String,
        blob: Zeroizing<Vec<u8>>,
    }
    impl Drop for TestCredential {
        fn drop(&mut self) {
            windows::delete_matching(&self.target, &self.blob).unwrap();
        }
    }
    #[test]
    fn reads_legacy_csharp_package_and_roundtrips_unicode() {
        let pw = password(TEST_PASSWORD);
        let legacy = open(FIXTURE, &pw).unwrap();
        assert_eq!(&*legacy.blob, &(0..88).collect::<Vec<u8>>());
        assert!(legacy.age.starts_with(AGE_HEADER));
        let mut unicode = legacy;
        unicode.home = "\\\\?\\C:\\迁移测试\\codex-home".into();
        unicode.target = target_from_canonical(&unicode.home);
        let package = seal(&encode(&unicode), &pw).unwrap();
        if let Some(path) = std::env::var_os("MULTIAWE_MIGRATION_INTEROP_OUTPUT") {
            fs::write(path, &package).unwrap();
        }
        let restored = open(&package, &pw).unwrap();
        assert_eq!(restored.home, unicode.home);
        assert_eq!(restored.blob, unicode.blob);
        assert_eq!(restored.age, unicode.age);
    }
    #[test]
    fn password_and_debug_serialization_never_expose_secrets() {
        let request = crate::Request::ExportLogin {
            id: "fixture".into(),
            path: "fixture".into(),
            password: password(TEST_PASSWORD),
        };
        assert!(!format!("{request:?}").contains(TEST_PASSWORD));
        assert!(
            !serde_json::to_string(&request)
                .unwrap()
                .contains(TEST_PASSWORD)
        );
        let decoded: crate::Request = serde_json::from_value(serde_json::json!({"action":"exportLogin","id":"fixture","path":"fixture","password":TEST_PASSWORD})).unwrap();
        if let crate::Request::ExportLogin { password, .. } = decoded {
            assert_eq!(password.bytes().unwrap(), TEST_PASSWORD.as_bytes());
        } else {
            panic!();
        }
        assert!(password("short").bytes().is_err());
    }
    #[test]
    fn rejects_wrong_password_tamper_truncation_and_oversize_before_writes() {
        let temp = tempfile::tempdir().unwrap();
        let engine = engine(temp.path());
        let file = fixture_file(temp.path());
        let root = temp.path().join("never-created");
        let mut config = engine.storage.read().unwrap();
        assert!(
            import(
                &engine,
                &mut config,
                &file,
                root.to_str().unwrap(),
                "Wrong password",
                &password("wrong-password-1234567890")
            )
            .is_err()
        );
        assert!(!root.exists());
        assert!(config.profiles.is_empty());
        let mut tampered = FIXTURE.to_vec();
        tampered[70] ^= 1;
        assert!(open(&tampered, &password(TEST_PASSWORD)).is_err());
        assert!(open(&FIXTURE[..FIXTURE.len() - 1], &password(TEST_PASSWORD)).is_err());
        let mut invalid_iterations = FIXTURE.to_vec();
        invalid_iterations[8] ^= 1;
        assert!(open(&invalid_iterations, &password(TEST_PASSWORD)).is_err());
        assert!(open(&vec![0; MAX_SIZE + 1], &password(TEST_PASSWORD)).is_err());
    }
    #[test]
    fn windows_import_registers_profile_export_preserves_source_and_refuses_collisions() {
        let temp = tempfile::tempdir().unwrap();
        let engine = engine(temp.path());
        let file = fixture_file(temp.path());
        let root = temp.path().join("restored");
        let pw = password(TEST_PASSWORD);
        let result = engine
            .execute(crate::Request::ImportLogin {
                path: file.to_string_lossy().into_owned(),
                root: root.to_string_lossy().into_owned(),
                name: "Synthetic migrated".into(),
                password: pw.clone(),
            })
            .unwrap();
        let profile: Profile = serde_json::from_value(result["profile"].clone()).unwrap();
        let target = target_for_home(&root.join("codex-home")).unwrap();
        let secret = windows::read(&target).unwrap().unwrap();
        let _cleanup = TestCredential {
            target: target.clone(),
            blob: secret.blob.clone(),
        };
        assert_eq!(&*secret.blob, &(0..88).collect::<Vec<u8>>());
        assert!(root.join("desktop-data").is_dir());
        assert!(root.join("codex-home/secrets/codex_auth.age").is_file());
        assert_eq!(engine.storage.read().unwrap().profiles[0].id, profile.id);
        let exported = temp.path().join("exported.mawemig");
        export(&profile, &exported, &pw).unwrap();
        assert_eq!(
            open(&fs::read(&exported).unwrap(), &pw).unwrap().blob,
            secret.blob
        );
        assert_eq!(
            windows::read(&target).unwrap().unwrap().written,
            secret.written
        );
        assert!(export(&profile, &exported, &pw).is_err());
        let logs = serde_json::to_string(&crate::logging::read(&engine.storage.data)).unwrap();
        assert!(!logs.contains(TEST_PASSWORD));
        let mut config = engine.storage.read().unwrap();
        assert!(
            import(
                &engine,
                &mut config,
                &file,
                root.to_str().unwrap(),
                "Existing directory",
                &pw
            )
            .is_err()
        );
        assert_eq!(windows::read(&target).unwrap().unwrap().blob, secret.blob);
        let new_root = temp.path().join("duplicate-name");
        assert!(
            import(
                &engine,
                &mut config,
                &file,
                new_root.to_str().unwrap(),
                "Synthetic migrated",
                &pw
            )
            .is_err()
        );
        assert!(!new_root.exists());
        fs::write(
            root.join("codex-home/config.toml"),
            b"cli_auth_credentials_store = \"file\"\n",
        )
        .unwrap();
        assert!(export(&profile, &temp.path().join("stale.mawemig"), &pw).is_err());
        assert!(!temp.path().join("stale.mawemig").exists());
    }
    #[test]
    fn existing_credential_is_preserved_and_failed_config_save_rolls_back() {
        let temp = tempfile::tempdir().unwrap();
        let engine = engine(temp.path());
        let file = fixture_file(temp.path());
        let root = temp.path().join("credential-collision");
        let home = root.join("codex-home");
        fs::create_dir_all(&home).unwrap();
        let target = target_for_home(&home).unwrap();
        let fake = Zeroizing::new(vec![77; 44]);
        windows::write_new(&target, &fake).unwrap();
        let _cleanup = TestCredential {
            target: target.clone(),
            blob: fake.clone(),
        };
        fs::remove_dir(&home).unwrap();
        fs::remove_dir(&root).unwrap();
        let mut config = engine.storage.read().unwrap();
        let pw = password(TEST_PASSWORD);
        assert!(
            import(
                &engine,
                &mut config,
                &file,
                root.to_str().unwrap(),
                "Collision",
                &pw
            )
            .is_err()
        );
        assert!(!root.exists());
        assert_eq!(windows::read(&target).unwrap().unwrap().blob, fake);
        fs::create_dir(engine.storage.data.join("config.json")).unwrap();
        let failed = temp.path().join("failed-save");
        let predicted_home = fs::canonicalize(temp.path())
            .unwrap()
            .join("failed-save/codex-home");
        let failed_target = target_from_canonical(&predicted_home.to_string_lossy());
        assert!(windows::read(&failed_target).unwrap().is_none());
        assert!(
            import(
                &engine,
                &mut config,
                &file,
                failed.to_str().unwrap(),
                "Failed save",
                &pw
            )
            .is_err()
        );
        assert!(!failed.exists());
        assert!(windows::read(&failed_target).unwrap().is_none());
        assert!(config.profiles.is_empty());
    }
    #[test]
    fn blank_destination_creates_complete_profile_in_configured_root() {
        let temp = tempfile::tempdir().unwrap();
        let engine = engine(temp.path());
        let mut config = engine.storage.read().unwrap();
        config.settings.default_root = temp
            .path()
            .join("isolated-profiles")
            .to_string_lossy()
            .into_owned();
        let file = fixture_file(temp.path());
        let value = import(
            &engine,
            &mut config,
            &file,
            "",
            "Default destination",
            &password(TEST_PASSWORD),
        )
        .unwrap();
        let profile: Profile = serde_json::from_value(value["profile"].clone()).unwrap();
        let root = Path::new(&profile.root);
        let target = target_for_home(&root.join("codex-home")).unwrap();
        let stored = windows::read(&target).unwrap().unwrap();
        let _cleanup = TestCredential {
            target,
            blob: stored.blob.clone(),
        };
        assert!(root.starts_with(temp.path().join("isolated-profiles")));
        assert!(root.join("desktop-data").is_dir());
        assert!(root.join("codex-home/secrets/codex_auth.age").is_file());
        assert_eq!(
            fs::read(root.join("codex-home/config.toml")).unwrap(),
            LOGIN_CONFIG
        );
        assert_eq!(engine.storage.read().unwrap().profiles[0].id, profile.id);
    }
}
