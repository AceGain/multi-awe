//! Password-protected instance migration, including legacy MAWEB01 login snapshots.
mod archive;
mod desktop_data;
mod desktop_login;
mod encrypted;
mod export_session;
mod identity;
pub(crate) mod maintenance_backup;
mod password;
mod update;
mod windows;
use crate::{
    Engine,
    error::{Error, Result, require},
    models::*,
    platform::windows::paths,
    storage,
};
use aes::cipher::{BlockDecryptMut, BlockEncryptMut, KeyIvInit, block_padding::Pkcs7};
pub(crate) use desktop_login::prepare_antigravity_launch;
pub use export_session::{ExportReceipt, ExportSessions};
use hmac::{Hmac, Mac};
pub use password::generate_password;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
pub(crate) use update::update_login;
use zeroize::Zeroizing;

const MAGIC: &[u8] = b"MAWEB01\n";
const PAYLOAD: &[u8] = b"BLOGIN01";
const FILE_PAYLOAD: &[u8] = b"BLOGIN02";
const ITERATIONS: u32 = 600_000;
const MAX_SIZE: usize = 4 * 1024 * 1024;
const MAX_AGE_SIZE: usize = 1024 * 1024;
const MAX_AUTH_SIZE: usize = 1024 * 1024;
const AGE_HEADER: &[u8] = b"age-encryption.org/v1\n";
const LOGIN_CONFIG: &[u8] = b"cli_auth_credentials_store = \"keyring\"\n";
const FILE_LOGIN_CONFIG: &[u8] = b"cli_auth_credentials_store = \"file\"\n";
const FILE_AUTH: &str = "auth.json";
const KEYRING_AUTH: &str = "secrets/codex_auth.age";

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportScope {
    Login,
    Instance,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportScope {
    #[default]
    Package,
    Login,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize, ts_rs::TS)]
pub struct ImportDestination {
    pub root: String,
    pub name: String,
    #[ts(optional, type = "ProfileInput['app']")]
    pub app: Option<String>,
    #[ts(optional)]
    pub note: Option<String>,
    #[ts(optional)]
    pub color: Option<String>,
    #[ts(optional)]
    pub proxy: Option<ProxyConfig>,
}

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
            (IMPORT_PASSWORD_MIN..=MIGRATION_PASSWORD_MAX).contains(&self.0.chars().count()),
            "迁移包密码须为 6 到 1024 个字符。",
        )?;
        Ok(self.0.as_bytes())
    }
}
#[derive(PartialEq)]
struct Payload {
    home: String,
    target: String,
    exported: String,
    blob: Zeroizing<Vec<u8>>,
    age: Vec<u8>,
}

#[derive(PartialEq)]
enum StoredLogin {
    Keyring(Payload),
    File(Zeroizing<Vec<u8>>, ExportScope),
}

impl StoredLogin {
    fn encode(&self) -> Zeroizing<Vec<u8>> {
        match self {
            Self::Keyring(payload) => encode(payload),
            Self::File(auth, scope) => {
                let mut output = Zeroizing::new(Vec::new());
                output.extend_from_slice(FILE_PAYLOAD);
                output.push(u8::from(*scope == ExportScope::Instance));
                output.extend_from_slice(auth);
                output
            }
        }
    }

    fn decode(bytes: &[u8]) -> Result<Self> {
        let Some(bytes) = bytes.strip_prefix(FILE_PAYLOAD) else {
            return Ok(Self::Keyring(decode(bytes)?));
        };
        let (scope, auth) = match bytes.split_first() {
            Some((0, data)) => (ExportScope::Login, data),
            Some((1, data)) => (ExportScope::Instance, data),
            _ => return Err(Error::new("迁移包导出范围无效。")),
        };
        validate_file_auth(auth)?;
        Ok(Self::File(Zeroizing::new(auth.to_vec()), scope))
    }

    fn minimal_config(&self) -> &'static [u8] {
        match self {
            Self::Keyring(_) => LOGIN_CONFIG,
            Self::File(..) => FILE_LOGIN_CONFIG,
        }
    }
}

struct ExportDirectory {
    path: PathBuf,
    canonical: PathBuf,
}

impl ExportDirectory {
    fn new(path: PathBuf) -> Result<Self> {
        require(path.is_dir(), "实例资料目录尚未初始化，请先启动应用。")?;
        windows::no_links(&path)?;
        let canonical = fs::canonicalize(&path)?;
        Ok(Self { path, canonical })
    }

    fn open(&self, relative: &Path) -> Result<File> {
        windows::open_source_file(&self.path.join(relative), &self.canonical.join(relative))
    }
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
    let age = reader.blob(MAX_AGE_SIZE)?.to_vec();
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
    let mut authenticate = |candidate: &Password| -> Result<bool> {
        pbkdf2::pbkdf2_hmac::<Sha256>(candidate.bytes()?, salt, ITERATIONS, &mut *keys);
        let mut mac = Hmac::<Sha256>::new_from_slice(&keys[32..]).unwrap();
        mac.update(&package[..package.len() - 32]);
        Ok(mac.verify_slice(tag).is_ok())
    };
    if !authenticate(password)? {
        let wrong = || Error::new("密码不正确或迁移包已损坏。未写入任何登录资料。");
        let alternative = password.alternative().ok_or_else(wrong)?;
        if !authenticate(&alternative)? {
            return Err(wrong());
        }
    }
    let mut plaintext = Zeroizing::new(cipher.to_vec());
    let decoded = cbc::Decryptor::<aes::Aes256>::new_from_slices(&keys[..32], iv)
        .unwrap()
        .decrypt_padded_mut::<Pkcs7>(&mut plaintext)
        .map_err(|_| Error::new("迁移包解密失败。"))?;
    decode(decoded)
}
fn read_small(input: impl Read) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    read_limited(input, &mut bytes)?;
    Ok(bytes)
}
fn read_limited(input: impl Read, bytes: &mut Vec<u8>) -> Result<()> {
    input
        .take((MAX_SIZE + 1 - bytes.len()) as u64)
        .read_to_end(bytes)?;
    require(
        !bytes.is_empty() && bytes.len() <= MAX_SIZE,
        "迁移文件为空或超过大小限制。",
    )
}
#[derive(serde::Deserialize)]
struct AuthConfig {
    cli_auth_credentials_store: Option<String>,
    cli_auth_keyring_backend: Option<String>,
    features: Option<AuthFeatures>,
}

#[derive(serde::Deserialize)]
struct AuthFeatures {
    secret_auth_storage: Option<bool>,
}

fn parse_auth_config(config_bytes: &[u8]) -> Result<AuthConfig> {
    let config_text =
        std::str::from_utf8(config_bytes).map_err(|_| Error::new("实例配置编码无效。"))?;
    toml::from_str(config_text.trim_start_matches('\u{feff}'))
        .map_err(|_| Error::new("无法解析实例登录配置。"))
}

fn validate_login_config(config: &AuthConfig, file_login: bool) -> Result<()> {
    let mode = config.cli_auth_credentials_store.as_deref();
    require(
        if file_login {
            mode.is_none_or(|mode| mode == "file")
        } else {
            mode == Some("keyring")
                && config
                    .cli_auth_keyring_backend
                    .as_deref()
                    .is_none_or(|backend| backend == "secrets")
                && config
                    .features
                    .as_ref()
                    .and_then(|features| features.secret_auth_storage)
                    != Some(false)
        },
        "目前支持文件或 keyring 加密登录存储。实例登录配置与这两种方式均不匹配。",
    )
}

fn validate_file_auth(auth: &[u8]) -> Result<()> {
    use serde::de::IgnoredAny;

    #[derive(serde::Deserialize)]
    struct FileAuth {
        #[serde(rename = "OPENAI_API_KEY")]
        api_key: Option<IgnoredAny>,
        tokens: Option<IgnoredAny>,
        agent_identity: Option<IgnoredAny>,
        personal_access_token: Option<IgnoredAny>,
    }

    require(
        auth.len() <= MAX_AUTH_SIZE
            && auth
                .iter()
                .copied()
                .find(|byte| !byte.is_ascii_whitespace())
                == Some(b'{')
            && serde_json::from_slice::<FileAuth>(auth).is_ok_and(|login| {
                login.api_key.is_some()
                    || login.tokens.is_some()
                    || login.agent_identity.is_some()
                    || login.personal_access_token.is_some()
            }),
        "实例登录文件格式不受支持。",
    )
}

fn read_login_config(home: &ExportDirectory) -> Result<Zeroizing<Vec<u8>>> {
    let relative = Path::new("config.toml");
    let mut bytes = Zeroizing::new(Vec::new());
    match fs::symlink_metadata(home.path.join(relative)) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(bytes),
        Err(error) => return Err(error.into()),
        Ok(_) => (),
    }
    home.open(relative)?
        .take((MAX_SIZE + 1) as u64)
        .read_to_end(&mut bytes)?;
    require(bytes.len() <= MAX_SIZE, "实例登录配置超过大小限制。")?;
    Ok(bytes)
}

fn read_login(
    home: &ExportDirectory,
    file_login: bool,
    scope: ExportScope,
    exported: &str,
) -> Result<(StoredLogin, Option<[u32; 2]>)> {
    if file_login {
        let relative = Path::new(FILE_AUTH);
        require(
            home.path.join(relative).try_exists()?,
            "未找到登录文件，请先登录此实例。",
        )?;
        let mut auth = Zeroizing::new(Vec::new());
        home.open(relative)?
            .take((MAX_AUTH_SIZE + 1) as u64)
            .read_to_end(&mut auth)?;
        validate_file_auth(&auth)?;
        return Ok((StoredLogin::File(auth, scope), None));
    }
    let home_name = home.canonical.to_string_lossy();
    let target = target_from_canonical(&home_name);
    let secret = windows::read(&target)?.ok_or_else(|| {
        Error::new("未找到对应的加密登录密钥。请确认该实例已登录且使用兼容版本。")
    })?;
    let age = read_small(home.open(Path::new(KEYRING_AUTH))?)?;
    require(
        age.len() <= MAX_AGE_SIZE && age.starts_with(AGE_HEADER),
        "实例登录文件格式不受支持。",
    )?;
    Ok((
        StoredLogin::Keyring(Payload {
            home: home_name.into_owned(),
            target,
            exported: exported.to_owned(),
            blob: secret.blob,
            age,
        }),
        Some(secret.written),
    ))
}

pub fn export(
    profile: &Profile,
    file: &Path,
    password: &Password,
    scope: ExportScope,
    config: &Config,
    manager: &Path,
) -> Result<serde_json::Value> {
    password.validate_export()?;
    match (profile.app.as_str(), scope) {
        (CHATGPT, _) => export_chatgpt(profile, file, password, scope),
        (_, ExportScope::Login) => {
            desktop_login::export(profile, file, password, config.sources.as_ref())
        }
        (_, ExportScope::Instance) => {
            desktop_data::export_full(profile, file, password, config, manager)
        }
    }
}

fn export_chatgpt(
    profile: &Profile,
    file: &Path,
    password: &Password,
    scope: ExportScope,
) -> Result<serde_json::Value> {
    let (home, desktop) = if profile.source == "default" {
        (paths::source_codex_home()?, paths::source_chatgpt_desktop())
    } else {
        let root = Path::new(&profile.root);
        (root.join("codex-home"), Some(root.join("desktop-data")))
    };
    export_from(profile, file, password, scope, home, desktop)
}

fn validate_export_destination(
    profile: &Profile,
    file: &Path,
    directories: &[(&str, &ExportDirectory)],
    full: bool,
) -> Result<()> {
    require(
        file.is_absolute() && !file.exists(),
        "请选择尚不存在的迁移包文件。",
    )?;
    if profile.source == "default" && full {
        for (_, root) in directories {
            paths::validate_source_archive_root(&root.canonical)?;
        }
    }
    windows::no_links(file)?;
    let (Some(parent), Some(filename)) = (file.parent(), file.file_name()) else {
        return Err(Error::new("请选择有效的迁移包文件名。"));
    };
    require(
        filename.to_str().is_some_and(paths::valid_child_name),
        "请选择有效的迁移包文件名。",
    )?;
    let destination = fs::canonicalize(parent)?.join(filename);
    let managed_root = (profile.source != "default")
        .then(|| fs::canonicalize(&profile.root))
        .transpose()?;
    require(
        directories
            .iter()
            .map(|(_, root)| &root.canonical)
            .chain(managed_root.as_ref())
            .all(|root| !paths::overlap(&destination, root)),
        "迁移包须保存在实例资料目录之外。",
    )?;
    for (index, (_, root)) in directories.iter().enumerate() {
        require(
            directories[..index]
                .iter()
                .all(|(_, other)| !paths::overlap(&root.canonical, &other.canonical)),
            "后端资料和桌面资料目录不能重合或嵌套。",
        )?;
    }
    Ok(())
}

fn export_from(
    profile: &Profile,
    file: &Path,
    password: &Password,
    scope: ExportScope,
    home: PathBuf,
    desktop: Option<PathBuf>,
) -> Result<serde_json::Value> {
    let full = scope == ExportScope::Instance;
    let home = ExportDirectory::new(home)?;
    let desktop = desktop
        .filter(|path| full || path.is_dir())
        .map(ExportDirectory::new)
        .transpose()?;
    let mut directories = vec![("codex-home", &home)];
    if let Some(desktop) = &desktop {
        directories.push(("desktop-data", desktop));
    }
    validate_export_destination(profile, file, &directories, full)?;
    let config_bytes = read_login_config(&home)?;
    let config = parse_auth_config(&config_bytes)?;
    let file_login = config
        .cli_auth_credentials_store
        .as_deref()
        .is_none_or(|mode| mode == "file");
    validate_login_config(&config, file_login)?;
    let exported = now();
    let (login, credential_written) = read_login(&home, file_login, scope, &exported)?;
    password.bytes()?;
    write_package(file, |output| {
        match (&login, scope) {
            (StoredLogin::Keyring(payload), ExportScope::Login) => {
                let package = seal(&encode(payload), password)?;
                let restored = open(&package, password)?;
                require(
                    restored.blob == payload.blob && restored.age == payload.age,
                    "导出校验失败。",
                )?;
                output.write_all(&package)?;
            }
            _ => {
                let mut encrypted = encrypted::Writer::new(output, password, encrypted::MAGIC)?;
                let config = if full && !config_bytes.is_empty() {
                    config_bytes.as_slice()
                } else {
                    login.minimal_config()
                };
                archive::write_header(&mut encrypted, full.then_some(profile), &login, config)?;
                if full {
                    archive::write_entries(
                        &mut encrypted,
                        &directories,
                        &storage::profile_subdirectories(CHATGPT),
                        None,
                    )?;
                } else {
                    encrypted.write_all(&0u32.to_le_bytes())?;
                }
                encrypted.finish()?;
            }
        }
        let (current_login, current_written) = read_login(&home, file_login, scope, &exported)?;
        require(
            current_written == credential_written
                && current_login == login
                && read_login_config(&home)? == config_bytes,
            "导出期间登录资料发生变化，请重试。",
        )?;
        Ok(())
    })?;
    let message = if full {
        "登录状态和实例资料已加密导出。请单独保管迁移密码。"
    } else {
        "登录状态已加密导出。请单独保管迁移密码。"
    };
    Ok(serde_json::json!({"path":file,"message":message}))
}

fn write_package(file: &Path, write: impl FnOnce(&mut File) -> Result<()>) -> Result<()> {
    let mut output = windows::create_package(file)?;
    let result = write(&mut output).and_then(|()| Ok(output.sync_all()?));
    if result.is_err() {
        drop(output);
        let _ = fs::remove_file(file);
    }
    result
}

type InstanceArchive = (
    encrypted::Reader<File>,
    archive::Metadata,
    Zeroizing<Vec<u8>>,
);

fn open_package(file: &Path) -> Result<(File, [u8; 8])> {
    // Deny concurrent writers while authenticating and replaying the same package handle.
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(file)
        .map_err(|error| Error::new(format!("无法打开迁移包 {}：{error}", file.display())))?;
    let mut magic = [0; 8];
    file.read_exact(&mut magic)?;
    Ok((file, magic))
}

fn verify_archive(encrypted: &mut encrypted::Reader<File>) -> Result<()> {
    // Verify every block before creating a destination or touching the credential store.
    let mut buffer = Zeroizing::new(vec![0; 64 * 1024]);
    while encrypted.read(&mut buffer)? != 0 {}
    Ok(())
}

fn read_package(
    file: &Path,
    password: &Password,
    scope: ImportScope,
) -> Result<(StoredLogin, Option<InstanceArchive>)> {
    let (file, magic) = open_package(file)?;
    require(
        magic != encrypted::DATA_MAGIC,
        "迁移包所属应用与所选应用不匹配。",
    )?;
    if magic == encrypted::MAGIC {
        let mut encrypted = encrypted::Reader::new(file, password)?;
        let header = archive::read_header(&mut encrypted)?;
        verify_archive(&mut encrypted)?;
        let archive::Header {
            login,
            metadata,
            config,
        } = header;
        if scope == ImportScope::Package
            && !matches!(login, StoredLogin::File(_, ExportScope::Login))
        {
            validate_login_config(
                &parse_auth_config(&config)?,
                matches!(login, StoredLogin::File(..)),
            )?;
            encrypted.rewind()?;
            archive::read_header(&mut encrypted)?;
            Ok((login, Some((encrypted, metadata, config))))
        } else {
            Ok((login, None))
        }
    } else {
        let mut package = magic.to_vec();
        read_limited(file, &mut package)?;
        Ok((StoredLogin::Keyring(open(&package, password)?), None))
    }
}

pub fn import(
    engine: &Engine,
    config: &mut Config,
    file: &Path,
    destination: &ImportDestination,
    password: &Password,
    scope: ImportScope,
) -> Result<serde_json::Value> {
    let app = destination.app.as_deref().unwrap_or(CHATGPT);
    require(PROFILE_APPS.contains(&app), "不支持的实例应用。")?;
    let content = if app == CHATGPT {
        let (login, instance) = read_package(file, password, scope)?;
        ImportContent::ChatGpt(login, instance)
    } else {
        if desktop_login::is_login_package(file)? {
            let bundle = desktop_login::read_bundle(file, password, app, scope)?;
            ImportContent::DesktopLogin(bundle)
        } else {
            require(
                scope == ImportScope::Package,
                "此旧版资料包需要完整导入，请重新导出仅凭证包。",
            )?;
            let (encrypted, metadata) = desktop_data::read_package(file, password, app)?;
            ImportContent::Data(encrypted, metadata)
        }
    };
    let id = uuid::Uuid::new_v4().to_string();
    let metadata = match &content {
        ImportContent::ChatGpt(_, Some((_, metadata, _))) | ImportContent::Data(_, metadata) => {
            Some(metadata)
        }
        ImportContent::ChatGpt(_, None) => None,
        ImportContent::DesktopLogin(bundle) => {
            bundle.archive.as_ref().map(|(_, metadata)| metadata)
        }
    };
    let input = ProfileInput {
        app: app.into(),
        name: destination.name.trim().into(),
        note: destination.note.clone().unwrap_or_else(|| {
            metadata
                .map(|metadata| metadata.note.clone())
                .unwrap_or_default()
        }),
        color: destination.color.clone().unwrap_or_else(|| {
            metadata.map_or_else(
                || crate::profiles::defaults::DESKTOP_COLOR.into(),
                |metadata| metadata.color.clone(),
            )
        }),
        source: "managed".into(),
        root: if destination.root.trim().is_empty() {
            Path::new(&config.settings.default_root)
                .join(&id)
                .to_string_lossy()
                .into_owned()
        } else {
            destination.root.trim().into()
        },
        proxy: destination
            .proxy
            .clone()
            .unwrap_or_else(|| config.settings.default_proxy.clone()),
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
        entries: Vec::new(),
        target: None,
        blob: Zeroizing::new(Vec::new()),
        committed: false,
    };
    let result = (|| -> Result<serde_json::Value> {
        let roots = storage::profile_subdirectories(app);
        for root in roots {
            transaction.create_dir(Path::new(root))?;
        }
        let mut login_files = None;
        let message = match content {
            ImportContent::ChatGpt(login, instance) => {
                restore_chatgpt(&mut transaction, login, instance, &roots)?
            }
            ImportContent::Data(encrypted, _) => {
                archive::restore_entries(encrypted, &mut transaction, &roots, false)?;
                "实例资料已导入，已创建新实例。打开实例后可能需要重新登录。"
            }
            ImportContent::DesktopLogin(bundle) => {
                let full = bundle.archive.is_some();
                if let Some((encrypted, _)) = bundle.archive {
                    archive::restore_entries(encrypted, &mut transaction, &roots, false)?;
                }
                login_files = Some(desktop_login::restore_import(
                    &bundle.login,
                    &resolved.join(roots[0]),
                    &resolved.join(roots[1]),
                )?);
                if full {
                    "登录状态和实例资料已导入，已创建新实例。"
                } else {
                    "登录状态已导入，已创建新实例。"
                }
            }
        };
        let mut next = config.clone();
        next.profiles.push(profile.clone());
        if let Err(error) = engine.storage.save(&mut next) {
            if let Some(files) = login_files.as_mut() {
                files.rollback()?;
            }
            return Err(error);
        }
        if let Some(files) = login_files.as_mut() {
            files.commit();
        }
        transaction.committed = true;
        *config = next;
        Ok(serde_json::json!({"config":config,"profile":profile,"message":message}))
    })();
    if result.is_err() {
        transaction.rollback()?;
    }
    result
}

enum ImportContent {
    ChatGpt(StoredLogin, Option<InstanceArchive>),
    Data(encrypted::Reader<File>, archive::Metadata),
    DesktopLogin(desktop_login::Bundle),
}

fn restore_chatgpt(
    transaction: &mut ImportedRoot,
    login: StoredLogin,
    instance: Option<InstanceArchive>,
    roots: &[&str],
) -> Result<&'static str> {
    let target = if let StoredLogin::Keyring(payload) = &login {
        let target = target_for_home(&transaction.root.join("codex-home"))?;
        require(
            target != payload.target,
            "目标资料路径与来源相同，请选择其他新路径。",
        )?;
        require(
            windows::read(&target)?.is_none(),
            "目标路径已有凭据，请选择其他新目录。",
        )?;
        Some(target)
    } else {
        None
    };
    let message = if let Some((encrypted, _, config_bytes)) = instance {
        transaction
            .create_file(Path::new(archive::CONFIG_PATH))?
            .write_all(&config_bytes)?;
        archive::restore_entries(
            encrypted,
            transaction,
            roots,
            matches!(login, StoredLogin::File(..)),
        )?;
        "登录状态和实例资料已导入，已创建新实例。"
    } else {
        if target.is_some() {
            transaction.create_dir(Path::new("codex-home/secrets"))?;
        }
        transaction
            .create_file(Path::new(archive::CONFIG_PATH))?
            .write_all(login.minimal_config())?;
        "登录状态已导入，已创建新实例。"
    };
    match login {
        StoredLogin::Keyring(payload) => {
            transaction
                .create_file(Path::new(archive::LOGIN_PATH))?
                .write_all(&payload.age)?;
            let target = target.expect("keyring migration requires a credential target");
            windows::write_new(&target, &payload.blob)?;
            transaction.blob = payload.blob;
            transaction.target = Some(target.clone());
            require(
                windows::read(&target)?.is_some_and(|stored| stored.blob == transaction.blob),
                "新实例凭据校验失败。",
            )?;
        }
        StoredLogin::File(auth, _) => transaction
            .create_file(Path::new(archive::FILE_AUTH_PATH))?
            .write_all(&auth)?,
    }
    Ok(message)
}

struct ImportedRoot {
    root: PathBuf,
    entries: Vec<(PathBuf, bool)>,
    target: Option<String>,
    blob: Zeroizing<Vec<u8>>,
    committed: bool,
}
impl ImportedRoot {
    fn create_dir(&mut self, relative: &Path) -> Result<()> {
        let path = self.root.join(relative);
        windows::no_links(&path)?;
        fs::create_dir(&path)?;
        self.entries.push((path, true));
        Ok(())
    }
    fn create_file(&mut self, relative: &Path) -> Result<File> {
        let path = self.root.join(relative);
        windows::no_links(&path)?;
        let file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&path)?;
        self.entries.push((path, false));
        Ok(file)
    }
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
        let cleanup = (|| -> Result<()> {
            for (path, is_directory) in self.entries.iter().rev() {
                windows::no_links(path)?;
                let removed = if *is_directory {
                    fs::remove_dir(path)
                } else {
                    fs::remove_file(path)
                };
                ignore_missing(removed)?;
            }
            ignore_missing(fs::remove_dir(&self.root))?;
            Ok(())
        })();
        cleanup.map_err(|_| {
            Error::new(format!(
                "导入失败，新目录中有其他内容或无法清理，已保留：{}",
                self.root.display()
            ))
        })?;
        self.committed = true;
        Ok(())
    }
}
fn ignore_missing(result: io::Result<()>) -> io::Result<()> {
    result.or_else(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            Ok(())
        } else {
            Err(error)
        }
    })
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
    fn destination_for(root: &Path, name: &str) -> ImportDestination {
        ImportDestination {
            root: root.to_str().unwrap().into(),
            name: name.into(),
            ..Default::default()
        }
    }
    fn fixture_file(parent: &Path) -> PathBuf {
        let file = parent.join("fixture.mawemig");
        fs::write(&file, FIXTURE).unwrap();
        file
    }
    fn engine(parent: &Path) -> std::sync::Arc<Engine> {
        Engine::new(parent.join("manager"), std::env::current_exe().unwrap()).unwrap()
    }

    #[test]
    fn desktop_full_export_preserves_credential_errors_and_leaves_no_package() {
        let temp = tempfile::tempdir().unwrap();
        let engine = engine(temp.path());
        let pw = password(TEST_PASSWORD);
        for (app, config_file, missing_reason, invalid_reason) in [
            (
                ANTIGRAVITY,
                "desktop-data/app_storage.json",
                "此 Antigravity 实例尚未登录。",
                "Antigravity 桌面配置格式无效。",
            ),
            (
                CLAUDE,
                "desktop-data/config.json",
                "此 Claude 实例尚未记录登录账号。",
                "Claude 本地登录配置无效。",
            ),
        ] {
            let source = temp.path().join(app);
            let saved = engine
                .execute(crate::Request::SaveProfile {
                    id: None,
                    profile: ProfileInput {
                        app: app.into(),
                        name: format!("{app} source"),
                        note: "迁移备注".into(),
                        color: "#123456".into(),
                        root: source.to_string_lossy().into_owned(),
                        source: "managed".into(),
                        proxy: ProxyConfig {
                            mode: "system".into(),
                            url: String::new(),
                        },
                    },
                })
                .unwrap();
            let profile: Profile = serde_json::from_value(saved["profile"].clone()).unwrap();
            let package = temp.path().join(format!("{app}.mawemig"));
            let export_full = || {
                engine.execute(crate::Request::ExportInstance {
                    id: profile.id.clone(),
                    path: package.to_string_lossy().into_owned(),
                    password: pw.clone(),
                    scope: ExportScope::Instance,
                })
            };
            let missing = export_full().unwrap_err();
            assert_eq!(missing.code, "LOGIN_NOT_FOUND");
            assert_eq!(missing.message, missing_reason);
            assert!(!package.exists());
            fs::write(source.join(config_file), b"synthetic unrecognized config").unwrap();
            let invalid = export_full().unwrap_err();
            assert_eq!(invalid.code, "ENGINE_ERROR");
            assert_eq!(invalid.message, invalid_reason);
            assert!(!package.exists());
        }
    }

    #[test]
    fn export_requests_only_accept_the_two_credential_scopes() {
        assert!(
            serde_json::from_value::<crate::Request>(serde_json::json!({
                "action": "exportInstance",
                "id": "fixture",
                "path": "fixture.mawemig",
                "password": TEST_PASSWORD,
                "scope": "data",
            }))
            .is_err()
        );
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
        let request = crate::Request::ExportInstance {
            id: "fixture".into(),
            path: "fixture".into(),
            password: password(TEST_PASSWORD),
            scope: ExportScope::Login,
        };
        assert!(!format!("{request:?}").contains(TEST_PASSWORD));
        assert!(
            !serde_json::to_string(&request)
                .unwrap()
                .contains(TEST_PASSWORD)
        );
        let decoded: crate::Request = serde_json::from_value(serde_json::json!({"action":"exportInstance","id":"fixture","path":"fixture","password":TEST_PASSWORD,"scope":"login"})).unwrap();
        if let crate::Request::ExportInstance { password, .. } = decoded {
            assert_eq!(password.bytes().unwrap(), TEST_PASSWORD.as_bytes());
        } else {
            panic!();
        }
    }
    #[test]
    fn generated_passwords_and_exact_legacy_spellings_roundtrip() {
        let generated = Password(generate_password().unwrap());
        let compact = password(&generated.0.to_ascii_lowercase().replace('-', ""));
        let payload = open(FIXTURE, &password(TEST_PASSWORD)).unwrap();
        let sealed = seal(&encode(&payload), &generated).unwrap();
        assert!(open(&sealed, &compact).unwrap() == payload);
        for (original, supplied) in [
            (&generated, &compact),
            (&compact, &compact),
            (&password("123456"), &password("123456")),
        ] {
            let mut writer =
                encrypted::Writer::new(Vec::new(), original, encrypted::MAGIC).unwrap();
            writer.write_all(b"synthetic").unwrap();
            let package = writer.finish().unwrap();
            let mut input = std::io::Cursor::new(package);
            input.set_position(encrypted::MAGIC.len() as u64);
            let mut reader = encrypted::Reader::new(input, supplied).unwrap();
            for _ in 0..2 {
                let mut text = String::new();
                reader.read_to_string(&mut text).unwrap();
                assert_eq!(text, "synthetic");
                reader.rewind().unwrap();
            }
        }
    }

    #[test]
    fn password_length_counts_unicode_characters() {
        assert!(password("甲乙丙丁戊").bytes().is_err());
        assert!(password("甲乙丙丁戊己").bytes().is_ok());
        assert!(password(&"a".repeat(1024)).bytes().is_ok());
        assert!(password(&"a".repeat(1025)).bytes().is_err());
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
                &destination_for(&root, "Wrong password"),
                &password("wrong-password-1234567890"),
                ImportScope::Package,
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
            .execute(crate::Request::ImportInstance {
                path: file.to_string_lossy().into_owned(),
                destination: ImportDestination {
                    note: Some("导入备注".into()),
                    ..destination_for(&root, "Synthetic migrated")
                },
                password: pw.clone(),
                scope: ImportScope::Package,
            })
            .unwrap();
        let profile: Profile = serde_json::from_value(result["profile"].clone()).unwrap();
        assert_eq!(profile.note, "导入备注");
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
        export_chatgpt(&profile, &exported, &pw, ExportScope::Login).unwrap();
        assert_eq!(
            open(&fs::read(&exported).unwrap(), &pw).unwrap().blob,
            secret.blob
        );
        assert_eq!(
            windows::read(&target).unwrap().unwrap().written,
            secret.written
        );
        assert!(export_chatgpt(&profile, &exported, &pw, ExportScope::Login).is_err());
        let logs = serde_json::to_string(&crate::logging::read(&engine.storage.data)).unwrap();
        assert!(!logs.contains(TEST_PASSWORD));
        let mut config = engine.storage.read().unwrap();
        assert!(
            import(
                &engine,
                &mut config,
                &file,
                &destination_for(&root, "Existing directory"),
                &pw,
                ImportScope::Package,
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
                &destination_for(&new_root, "Synthetic migrated"),
                &pw,
                ImportScope::Package,
            )
            .is_err()
        );
        assert!(!new_root.exists());
        fs::write(
            root.join("codex-home/config.toml"),
            b"cli_auth_credentials_store = \"file\"\n",
        )
        .unwrap();
        assert!(
            export_chatgpt(
                &profile,
                &temp.path().join("stale.mawemig"),
                &pw,
                ExportScope::Login
            )
            .is_err()
        );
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
                &destination_for(&root, "Collision"),
                &pw,
                ImportScope::Package,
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
                &destination_for(&failed, "Failed save"),
                &pw,
                ImportScope::Package,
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
        engine.storage.save(&mut config).unwrap();
        let import = crate::Request::ImportInstance {
            path: file.to_string_lossy().into_owned(),
            destination: destination_for(Path::new(""), "Default destination"),
            password: password(TEST_PASSWORD),
            scope: ImportScope::Package,
        };
        // A settings write while the import form is open must survive the append.
        let revision = config.revision;
        config.settings.close_behavior = "exit".into();
        engine.storage.save(&mut config).unwrap();
        let conflict = engine
            .execute_checked(import.clone(), Some(revision))
            .unwrap_err();
        assert_eq!(conflict.code, "CONFLICT");
        let value = engine
            .execute_with_launch(import, None, |request| {
                let crate::Request::Start { id } = request else {
                    panic!("expected start")
                };
                assert_eq!(engine.storage.read().unwrap().profiles[0].id, id);
                Err(Error::new("unavailable"))
            })
            .unwrap();
        let profile: Profile = serde_json::from_value(value["profile"].clone()).unwrap();
        let root = Path::new(&profile.root);
        let target = target_for_home(&root.join("codex-home")).unwrap();
        let stored = windows::read(&target).unwrap().unwrap();
        let _cleanup = TestCredential {
            target,
            blob: stored.blob.clone(),
        };
        // Windows may expose TEMP through an 8.3 alias while the saved path uses long names.
        assert_eq!(value["config"]["settings"]["closeBehavior"], "exit");
        assert_eq!(value["config"]["profiles"].as_array().unwrap().len(), 1);
        assert_eq!(
            value["profileDefaults"]["suggestions"]["chatgpt"]["independent"],
            "ChatGPT 2"
        );
        assert_eq!(value["launch"]["status"], "failed");
        assert_eq!(value["launch"]["error"]["message"], "unavailable");
        let expected = fs::canonicalize(temp.path().join("isolated-profiles")).unwrap();
        assert_eq!(fs::canonicalize(root).unwrap(), expected.join(&profile.id));
        assert!(root.join("desktop-data").is_dir());
        assert!(root.join("codex-home/secrets/codex_auth.age").is_file());
        assert_eq!(
            fs::read(root.join("codex-home/config.toml")).unwrap(),
            LOGIN_CONFIG
        );
        assert_eq!(engine.storage.read().unwrap().profiles[0].id, profile.id);
    }

    #[test]
    fn source_file_auth_exports_both_scopes_from_separate_directories() {
        let temp = tempfile::tempdir().unwrap();
        let manager = engine(temp.path());
        let mut config = manager.storage.read().unwrap();
        let profile = Profile {
            id: uuid::Uuid::new_v4().to_string(),
            created_at: now(),
            input: ProfileInput {
                app: "chatgpt".into(),
                name: "Source ChatGPT".into(),
                note: "源实例备注".into(),
                color: "#123456".into(),
                source: "default".into(),
                root: String::new(),
                proxy: config.settings.default_proxy.clone(),
            },
        };
        let home = temp.path().join("home/.codex");
        let desktop = temp.path().join("roaming/Codex");
        fs::create_dir_all(home.join("secrets")).unwrap();
        fs::create_dir_all(&desktop).unwrap();
        let auth = br#"{"OPENAI_API_KEY":"synthetic-test-value"}"#;
        fs::write(home.join("auth.json"), auth).unwrap();
        fs::write(home.join("secrets/codex_auth.age"), b"stale synthetic age").unwrap();
        fs::write(desktop.join("desktop.db"), b"fixture desktop").unwrap();
        let pw = password(TEST_PASSWORD);
        assert!(
            export_from(
                &profile,
                &desktop.join("bad.mawemig"),
                &pw,
                ExportScope::Instance,
                home.clone(),
                Some(desktop.clone()),
            )
            .is_err()
        );

        for (name, scope) in [
            ("login", ExportScope::Login),
            ("full", ExportScope::Instance),
        ] {
            let full = scope == ExportScope::Instance;
            let source_config = b"cli_auth_credentials_store = \"file\"\nmodel = \"test\"\n";
            if full {
                fs::write(home.join("config.toml"), source_config).unwrap();
            }
            let bundle = temp.path().join(format!("{name}.mawemig"));
            export_from(
                &profile,
                &bundle,
                &pw,
                scope,
                home.clone(),
                Some(desktop.clone()),
            )
            .unwrap();

            let destination = temp.path().join(name);
            let result = import(
                &manager,
                &mut config,
                &bundle,
                &destination_for(&destination, name),
                &pw,
                ImportScope::Package,
            )
            .unwrap();
            assert_eq!(
                fs::read(destination.join(archive::FILE_AUTH_PATH)).unwrap(),
                auth
            );
            assert!(!destination.join(archive::LOGIN_PATH).exists());
            let restored_config = fs::read(destination.join(archive::CONFIG_PATH)).unwrap();
            if full {
                assert_eq!(result["profile"]["note"], profile.note);
                assert_eq!(restored_config, source_config);
                assert_eq!(
                    fs::read(destination.join("desktop-data/desktop.db")).unwrap(),
                    b"fixture desktop"
                );
            } else {
                assert_eq!(result["profile"]["note"], "");
                assert_eq!(restored_config, FILE_LOGIN_CONFIG);
                assert!(!destination.join("desktop-data/desktop.db").exists());
            }
        }
        assert_eq!(fs::read(home.join("auth.json")).unwrap(), auth);
        assert_eq!(
            fs::read(home.join("secrets/codex_auth.age")).unwrap(),
            b"stale synthetic age"
        );
        assert!(!desktop.join("bad.mawemig").exists());

        fs::write(
            home.join("config.toml"),
            b"cli_auth_credentials_store = \"keyring\"\ncli_auth_keyring_backend = \"direct\"\n",
        )
        .unwrap();
        let unsupported = temp.path().join("unsupported.mawemig");
        assert!(
            export_from(
                &profile,
                &unsupported,
                &pw,
                ExportScope::Login,
                home,
                Some(desktop)
            )
            .is_err()
        );
        assert!(!unsupported.exists());
    }

    #[test]
    fn full_bundle_roundtrips_data_and_supports_login_only_import() {
        let temp = tempfile::tempdir().unwrap();
        let manager = engine(temp.path());
        let mut config = manager.storage.read().unwrap();
        let legacy = fixture_file(temp.path());
        let source = temp.path().join("source");
        import(
            &manager,
            &mut config,
            &legacy,
            &destination_for(&source, "Source"),
            &password(TEST_PASSWORD),
            ImportScope::Package,
        )
        .unwrap();
        let source_target = target_for_home(&source.join("codex-home")).unwrap();
        let source_blob = windows::read(&source_target).unwrap().unwrap().blob;
        let _source_cleanup = TestCredential {
            target: source_target,
            blob: source_blob.clone(),
        };
        let profile = &mut config.profiles[0];
        profile.note = "迁移备注".into();
        profile.color = "#010203".into();
        let source_id = profile.id.clone();
        manager.storage.save(&mut config).unwrap();

        let config_bytes = b"cli_auth_credentials_store = \"keyring\"\nmodel = \"test\"\n";
        fs::write(source.join(archive::CONFIG_PATH), config_bytes).unwrap();
        fs::create_dir_all(source.join("codex-home/sessions/空目录")).unwrap();
        fs::write(
            source.join("codex-home/sessions/会话.jsonl"),
            b"local session",
        )
        .unwrap();
        fs::write(source.join("codex-home/sessions/empty"), []).unwrap();
        let database = vec![0x5c; MAX_SIZE + 1234];
        fs::write(source.join("desktop-data/desktop.db"), &database).unwrap();
        fs::write(source.join("other-root-file"), b"outside both app roots").unwrap();

        let bundle = temp.path().join("full.mawemig");
        let pw = Password(generate_password().unwrap());
        manager
            .execute(crate::Request::ExportInstance {
                id: source_id,
                path: bundle.to_string_lossy().into_owned(),
                password: pw.clone(),
                scope: ExportScope::Instance,
            })
            .unwrap();
        let mut package = fs::read(&bundle).unwrap();
        assert!(package.starts_with(encrypted::MAGIC));

        let target = temp.path().join("target");
        let value = import(
            &manager,
            &mut config,
            &bundle,
            &destination_for(&target, "Imported"),
            &pw,
            ImportScope::Package,
        )
        .unwrap();
        let credential = target_for_home(&target.join("codex-home")).unwrap();
        let _target_cleanup = TestCredential {
            target: credential.clone(),
            blob: source_blob.clone(),
        };
        assert_eq!(
            windows::read(&credential).unwrap().unwrap().blob,
            source_blob
        );
        assert_eq!(value["profile"]["name"], "Imported");
        assert_eq!(value["profile"]["note"], "迁移备注");
        assert_eq!(value["profile"]["color"], "#010203");
        assert_eq!(
            fs::read(target.join(archive::CONFIG_PATH)).unwrap(),
            config_bytes
        );
        assert_eq!(
            fs::read(target.join("codex-home/sessions/会话.jsonl")).unwrap(),
            b"local session"
        );
        assert_eq!(
            fs::metadata(target.join("codex-home/sessions/empty"))
                .unwrap()
                .len(),
            0
        );
        assert!(target.join("codex-home/sessions/空目录").is_dir());
        assert_eq!(
            fs::read(target.join("desktop-data/desktop.db")).unwrap(),
            database
        );
        assert!(!target.join("other-root-file").exists());

        let login = temp.path().join("login-only");
        let value = import(
            &manager,
            &mut config,
            &bundle,
            &destination_for(&login, "Login only"),
            &pw,
            ImportScope::Login,
        )
        .unwrap();
        let credential = target_for_home(&login.join("codex-home")).unwrap();
        let _login_cleanup = TestCredential {
            target: credential.clone(),
            blob: source_blob.clone(),
        };
        assert_eq!(
            windows::read(&credential).unwrap().unwrap().blob,
            source_blob
        );
        assert_eq!(value["profile"]["note"], "");
        assert_eq!(value["profile"]["color"], "#be185d");
        assert_eq!(
            fs::read(login.join(archive::CONFIG_PATH)).unwrap(),
            LOGIN_CONFIG
        );
        assert!(!login.join("desktop-data/desktop.db").exists());

        let damaged = temp.path().join("damaged.mawemig");
        *package.last_mut().unwrap() ^= 1;
        fs::write(&damaged, package).unwrap();
        let rejected = temp.path().join("rejected");
        assert!(
            import(
                &manager,
                &mut config,
                &damaged,
                &destination_for(&rejected, "Rejected"),
                &pw,
                ImportScope::Login
            )
            .is_err()
        );
        assert!(!rejected.exists());
        assert_eq!(manager.storage.read().unwrap().profiles.len(), 3);
    }

    #[test]
    fn authenticated_unsafe_bundle_rolls_back_extracted_files() {
        let temp = tempfile::tempdir().unwrap();
        let manager = engine(temp.path());
        let mut config = manager.storage.read().unwrap();
        let pw = password(TEST_PASSWORD);
        let login = open(FIXTURE, &pw).unwrap();
        let profile = Profile {
            id: "fixture".into(),
            created_at: now(),
            input: ProfileInput {
                app: "chatgpt".into(),
                name: "Fixture".into(),
                note: String::new(),
                color: "#be185d".into(),
                root: String::new(),
                source: "managed".into(),
                proxy: config.settings.default_proxy.clone(),
            },
        };
        let mut output = encrypted::Writer::new(Vec::new(), &pw, encrypted::MAGIC).unwrap();
        archive::write_header(
            &mut output,
            Some(&profile),
            &StoredLogin::Keyring(login),
            LOGIN_CONFIG,
        )
        .unwrap();
        for path in ["desktop-data/safe.txt", "desktop-data/../../escaped"] {
            output
                .write_all(&(path.len() as u32).to_le_bytes())
                .unwrap();
            output.write_all(&1u64.to_le_bytes()).unwrap();
            output.write_all(path.as_bytes()).unwrap();
            output.write_all(b"x").unwrap();
        }
        output.write_all(&0u32.to_le_bytes()).unwrap();
        let bundle = temp.path().join("unsafe.mawemig");
        fs::write(&bundle, output.finish().unwrap()).unwrap();
        let root = temp.path().join("never-committed");
        let error = import(
            &manager,
            &mut config,
            &bundle,
            &destination_for(&root, "Unsafe"),
            &pw,
            ImportScope::Package,
        )
        .unwrap_err();
        assert!(error.message.contains("实例包资料文件名无效"), "{error:?}");
        assert!(!root.exists());
        assert!(!temp.path().join("escaped").exists());
        assert!(manager.storage.read().unwrap().profiles.is_empty());
    }
}
