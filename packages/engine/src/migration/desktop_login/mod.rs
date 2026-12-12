//! App-specific credentials remain inside the encrypted migration boundary.
mod antigravity;
mod claude;
#[cfg(test)]
mod tests;

use super::{
    ExportDirectory, ExportScope, ImportScope, Password, archive, encrypted, open_package, windows,
    write_package,
};
use crate::{
    Engine,
    error::{Error, Result, require},
    models::{ANTIGRAVITY, CLAUDE, Profile, SourcePreferences},
    platform::windows::paths,
    profiles, session_maintenance, storage,
};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use zeroize::{Zeroize, Zeroizing};

const MAGIC: &[u8; 8] = b"MAWEB04\n";
pub(super) const MAX_LOGIN: usize = 8 * 1024 * 1024;

pub(super) fn no_login(message: impl Into<String>) -> Error {
    let mut error = Error::new(message);
    error.code = "LOGIN_NOT_FOUND".into();
    error
}

pub(crate) fn prepare_antigravity_launch(backend: &Path) -> Result<bool> {
    antigravity::prepare_launch(backend)
}

pub(super) struct FileChange {
    pub path: PathBuf,
    pub bytes: Option<Zeroizing<Vec<u8>>>,
}

pub(super) struct Login {
    pub app: String,
    pub bytes: Zeroizing<Vec<u8>>,
}

pub(super) fn directories(
    profile: &Profile,
    prefs: Option<&SourcePreferences>,
) -> Result<(PathBuf, PathBuf)> {
    if profile.source != "default" {
        let root = Path::new(&profile.root);
        let [desktop, backend] = storage::profile_subdirectories(&profile.app);
        return Ok((root.join(desktop), root.join(backend)));
    }
    let desktop = paths::source_profile_directory(&profile.app, prefs)?;
    let backend = match profile.app.as_str() {
        ANTIGRAVITY => paths::windows_user_home(),
        CLAUDE => paths::source_claude_config(),
        _ => None,
    }
    .ok_or_else(|| Error::new("无法确定源实例的后端资料位置。"))?;
    Ok((desktop, backend))
}

pub(super) fn capture(app: &str, desktop: &Path, backend: &Path) -> Result<Zeroizing<Vec<u8>>> {
    windows::no_links(desktop)?;
    windows::no_links(backend)?;
    match app {
        ANTIGRAVITY => antigravity::capture(desktop, backend),
        CLAUDE => claude::capture(desktop, backend),
        _ => Err(Error::new("不支持的凭证应用。")),
    }
}

fn account(login: &Login) -> Result<String> {
    match login.app.as_str() {
        ANTIGRAVITY => antigravity::account(&login.bytes),
        CLAUDE => claude::account(&login.bytes),
        _ => Err(Error::new("不支持的凭证应用。")),
    }
}

pub(super) fn export(
    profile: &Profile,
    file: &Path,
    password: &Password,
    prefs: Option<&SourcePreferences>,
) -> Result<serde_json::Value> {
    let (desktop, backend) = directories(profile, prefs)?;
    let desktop_dir = ExportDirectory::new(desktop.clone())?;
    let backend_archive = if profile.source == "default" && profile.app == ANTIGRAVITY {
        backend.join(".gemini")
    } else {
        backend.clone()
    };
    let backend_dir = backend_archive
        .is_dir()
        .then(|| ExportDirectory::new(backend_archive))
        .transpose()?;
    let mut roots = vec![("desktop-data", &desktop_dir)];
    if let Some(directory) = &backend_dir {
        roots.push(("backend", directory));
    }
    super::validate_export_destination(profile, file, &roots, false)?;
    let bytes = capture(&profile.app, &desktop, &backend)?;
    account(&Login {
        app: profile.app.clone(),
        bytes: bytes.clone(),
    })?;
    require(bytes.len() <= MAX_LOGIN, "实例凭证超过迁移大小限制。")?;
    write_package(file, |output| {
        let mut output = encrypted::Writer::new(output, password, MAGIC)?;
        write_header(&mut output, profile, ExportScope::Login, &bytes)?;
        output.write_all(&0u32.to_le_bytes())?;
        output.finish()?;
        require(
            capture(&profile.app, &desktop, &backend)? == bytes,
            "导出期间登录资料发生变化，请重试。",
        )
    })?;
    Ok(serde_json::json!({"path": file, "message": "登录状态已加密导出。请单独保管迁移密码。"}))
}

pub(super) fn is_login_package(file: &Path) -> Result<bool> {
    Ok(open_package(file)?.1 == *MAGIC)
}

pub(super) fn write_header(
    mut output: impl Write,
    profile: &Profile,
    scope: ExportScope,
    bytes: &[u8],
) -> Result<()> {
    require(bytes.len() <= MAX_LOGIN, "实例凭证超过迁移大小限制。")?;
    let header = serde_json::to_vec(&archive::DataHeader {
        app: profile.app.clone(),
        metadata: if scope == ExportScope::Instance {
            archive::Metadata::from_profile(profile)
        } else {
            archive::Metadata {
                note: String::new(),
                color: String::new(),
            }
        },
        scope: Some(scope),
    })?;
    output.write_all(&(header.len() as u32).to_le_bytes())?;
    output.write_all(&header)?;
    output.write_all(&(bytes.len() as u32).to_le_bytes())?;
    output.write_all(bytes)?;
    Ok(())
}

pub(super) fn writer<'a>(
    output: &'a mut fs::File,
    password: &Password,
) -> Result<encrypted::Writer<&'a mut fs::File>> {
    encrypted::Writer::new(output, password, MAGIC)
}

pub(super) struct Bundle {
    pub login: Login,
    pub archive: Option<(encrypted::Reader<fs::File>, archive::Metadata)>,
}

pub(super) fn read_bundle(
    file: &Path,
    password: &Password,
    app: &str,
    scope: ImportScope,
) -> Result<Bundle> {
    let (input, magic) = open_package(file)?;
    require(
        magic == *MAGIC,
        "此迁移包不包含可单独恢复的应用凭证，请重新导出仅凭证包。",
    )?;
    let mut input = encrypted::Reader::new(input, password)?;
    let header = archive::read_data_header(&mut input)?;
    require(header.app == app, "迁移包所属应用与所选应用不匹配。")?;
    let mut size = [0; 4];
    input.read_exact(&mut size)?;
    let size = u32::from_le_bytes(size) as usize;
    require((1..=MAX_LOGIN).contains(&size), "实例凭证字段长度无效。")?;
    let mut bytes = Zeroizing::new(vec![0; size]);
    input.read_exact(&mut bytes)?;
    let login = Login {
        app: app.into(),
        bytes,
    };
    account(&login)?;
    if header.scope == Some(ExportScope::Login) {
        let mut end = [0; 4];
        input.read_exact(&mut end)?;
        require(
            end == [0; 4] && input.read(&mut [0])? == 0,
            "凭证包结构无效。",
        )?;
    } else {
        super::verify_archive(&mut input)?;
    }
    if header.scope == Some(ExportScope::Instance) && scope == ImportScope::Package {
        input.rewind()?;
        archive::read_data_header(&mut input)?;
        input.read_exact(&mut [0; 4])?;
        std::io::copy(&mut input.by_ref().take(size as u64), &mut std::io::sink())?;
        Ok(Bundle {
            login,
            archive: Some((input, header.metadata)),
        })
    } else {
        require(header.scope.is_some(), "凭证包导出范围无效。")?;
        Ok(Bundle {
            login,
            archive: None,
        })
    }
}

#[cfg(test)]
pub(super) fn restore(login: &Login, desktop: &Path, backend: &Path) -> Result<FileTransaction> {
    FileTransaction::apply(prepare(login, desktop, backend)?, &[desktop, backend])
}

pub(super) fn restore_import(
    login: &Login,
    desktop: &Path,
    backend: &Path,
) -> Result<FileTransaction> {
    let changes = if login.app == CLAUDE {
        claude::prepare_import(desktop, backend, &login.bytes)?
    } else {
        prepare(login, desktop, backend)?
    };
    let mut files = FileTransaction::apply(changes, &[desktop, backend])?;
    let verify = (|| -> Result<()> {
        let restored = Login {
            app: login.app.clone(),
            bytes: capture(&login.app, desktop, backend)?,
        };
        require(
            account(&restored)? == account(login)?,
            "新实例的凭证账号校验失败。",
        )
    })();
    if let Err(error) = verify {
        files.rollback()?;
        return Err(error);
    }
    Ok(files)
}

fn prepare(login: &Login, desktop: &Path, backend: &Path) -> Result<Vec<FileChange>> {
    let changes = match login.app.as_str() {
        ANTIGRAVITY => antigravity::prepare(desktop, backend, &login.bytes)?,
        CLAUDE => claude::prepare(desktop, backend, &login.bytes)?,
        _ => return Err(Error::new("不支持的凭证应用。")),
    };
    Ok(changes)
}

pub(crate) fn update_login(
    engine: &Engine,
    id: &str,
    file: &Path,
    password: &Password,
) -> Result<()> {
    let _gate = engine
        .gate
        .lock()
        .map_err(|_| Error::new("引擎状态不可用。"))?;
    let _lock = engine.storage.lock()?;
    let config = engine.storage.read()?;
    let profile = profiles::get(&config, id)?;
    session_maintenance::require_available(&engine.storage, id)?;
    profiles::require_stopped_for_migration(
        engine,
        &config,
        id,
        Error::new("请先停止实例，再更新登录状态。")
            .with_message_key("migration.stopToUpdateLogin"),
    )?;
    if profile.source != "default" {
        let root = storage::validate_root(profile, &config, &engine.storage.data, false)?;
        storage::check_app_root(&root, &profile.app, false)?;
    }
    let incoming = read_bundle(file, password, &profile.app, ImportScope::Login)?.login;
    let (desktop, backend) = directories(profile, config.sources.as_ref())?;
    let original = capture(&profile.app, &desktop, &backend)?;
    let original = Login {
        app: profile.app.clone(),
        bytes: original,
    };
    require(
        account(&original)? == account(&incoming)?,
        "迁移包中的账号与原实例不同。",
    )
    .map_err(|e| e.with_message_key("migration.loginAccountMismatch"))?;
    // The engine and storage locks serialize managed starts. Recheck the actual
    // credentials after preparing the incoming package before committing writes.
    let changes = prepare(&incoming, &desktop, &backend)?;
    require(
        capture(&profile.app, &desktop, &backend)? == original.bytes,
        "校验期间实例登录资料已变化，请重试。",
    )?;
    profiles::require_stopped_for_migration(
        engine,
        &config,
        id,
        Error::new("校验期间实例已启动，请先停止再重试。"),
    )?;
    let mut transaction = FileTransaction::apply(changes, &[&desktop, &backend])?;
    let verification = (|| -> Result<()> {
        let restored = Login {
            app: profile.app.clone(),
            bytes: capture(&profile.app, &desktop, &backend)?,
        };
        require(
            account(&restored)? == account(&incoming)?,
            "更新后的账号校验失败。",
        )
    })();
    if let Err(error) = verification {
        transaction.rollback()?;
        return Err(error);
    }
    transaction.commit();
    Ok(())
}

struct Replacement {
    destination: PathBuf,
    stage: PathBuf,
    existed: bool,
    installed: bool,
}

pub(super) struct FileTransaction {
    files: Vec<Replacement>,
    directories: Vec<PathBuf>,
    committed: bool,
}

impl FileTransaction {
    fn apply(changes: Vec<FileChange>, roots: &[&Path]) -> Result<Self> {
        let mut transaction = Self {
            files: Vec::new(),
            directories: Vec::new(),
            committed: false,
        };
        let result = (|| -> Result<()> {
            for change in changes {
                require(
                    change.path.is_absolute()
                        && !change.path.components().any(|part| {
                            matches!(
                                part,
                                std::path::Component::ParentDir | std::path::Component::CurDir
                            )
                        }),
                    "凭证写入路径无效。",
                )?;
                require(
                    roots
                        .iter()
                        .any(|root| change.path.starts_with(root) && change.path != *root),
                    "凭证写入路径无效。",
                )?;
                require(
                    !transaction.files.iter().any(|file| {
                        paths::same(
                            &file.destination.to_string_lossy(),
                            &change.path.to_string_lossy(),
                        )
                    }),
                    "凭证写入路径重复。",
                )?;
                windows::no_links(&change.path)?;
                let parent = change
                    .path
                    .parent()
                    .ok_or_else(|| Error::new("凭证写入路径无效。"))?;
                transaction.ensure_directory(parent)?;
                let stage = parent.join(format!(".multiawe-login-{}", uuid::Uuid::new_v4()));
                windows::create_root(&stage)?;
                let existed = change.path.try_exists()?;
                transaction.files.push(Replacement {
                    destination: change.path.clone(),
                    stage: stage.clone(),
                    existed,
                    installed: false,
                });
                if existed {
                    let mut source = ExportDirectory::new(parent.to_path_buf())?
                        .open(change.path.file_name().map(Path::new).unwrap())?;
                    let mut backup = fs::File::create_new(stage.join("original"))?;
                    std::io::copy(&mut source, &mut backup)?;
                    backup.sync_all()?;
                }
                if let Some(bytes) = change.bytes {
                    let mut file = fs::File::create_new(stage.join("replacement"))?;
                    file.write_all(&bytes)?;
                    file.sync_all()?;
                    drop(file);
                    fs::rename(stage.join("replacement"), &change.path)?;
                } else if existed {
                    fs::remove_file(&change.path)?;
                }
                transaction.files.last_mut().unwrap().installed = true;
            }
            Ok(())
        })();
        if let Err(error) = result {
            transaction.rollback()?;
            return Err(error);
        }
        Ok(transaction)
    }

    fn ensure_directory(&mut self, path: &Path) -> Result<()> {
        windows::no_links(path)?;
        if path.is_dir() {
            return Ok(());
        }
        if let Some(parent) = path.parent() {
            self.ensure_directory(parent)?;
        }
        windows::create_root(path)?;
        self.directories.push(path.to_path_buf());
        Ok(())
    }

    pub(super) fn commit(&mut self) {
        self.committed = true;
        self.cleanup();
    }

    pub(super) fn rollback(&mut self) -> Result<()> {
        for file in self.files.iter_mut().rev().filter(|file| file.installed) {
            windows::no_links(&file.destination)?;
            let result = if file.existed {
                fs::rename(file.stage.join("original"), &file.destination)
            } else if file.destination.is_file() {
                fs::remove_file(&file.destination)
            } else {
                Ok(())
            };
            result.map_err(|_| {
                Error::new(format!(
                    "凭证更新失败，无法自动恢复。原文件已保存在 {}",
                    file.stage.display()
                ))
            })?;
            file.installed = false;
        }
        self.cleanup();
        for directory in self.directories.iter().rev() {
            let _ = fs::remove_dir(directory);
        }
        self.committed = true;
        Ok(())
    }

    fn cleanup(&self) {
        for file in &self.files {
            if windows::no_links(&file.stage).is_ok() {
                let _ = fs::remove_dir_all(&file.stage);
            }
        }
    }
}

impl Drop for FileTransaction {
    fn drop(&mut self) {
        if !self.committed {
            let _ = self.rollback();
        }
    }
}

#[repr(C)]
struct Blob {
    size: u32,
    data: *mut u8,
}
#[link(name = "crypt32")]
unsafe extern "system" {
    fn CryptProtectData(
        input: *const Blob,
        description: *const u16,
        entropy: *const Blob,
        reserved: *mut std::ffi::c_void,
        prompt: *mut std::ffi::c_void,
        flags: u32,
        output: *mut Blob,
    ) -> i32;
    fn CryptUnprotectData(
        input: *const Blob,
        description: *mut *mut u16,
        entropy: *const Blob,
        reserved: *mut std::ffi::c_void,
        prompt: *mut std::ffi::c_void,
        flags: u32,
        output: *mut Blob,
    ) -> i32;
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn LocalFree(memory: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
}

pub(super) fn protect(bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    crypt(bytes, true)
}
pub(super) fn unprotect(bytes: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    crypt(bytes, false)
}

fn crypt(bytes: &[u8], protect: bool) -> Result<Zeroizing<Vec<u8>>> {
    let input = Blob {
        size: u32::try_from(bytes.len()).map_err(|_| Error::new("凭证过长。"))?,
        data: bytes.as_ptr().cast_mut(),
    };
    let mut output = Blob {
        size: 0,
        data: std::ptr::null_mut(),
    };
    unsafe {
        let result = if protect {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                1,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                1,
                &mut output,
            )
        };
        if result == 0 {
            return Err(Error::new("无法解密或保护此 Windows 用户的应用凭证。"));
        }
        let native = std::slice::from_raw_parts_mut(output.data, output.size as usize);
        let bytes = Zeroizing::new(native.to_vec());
        native.zeroize();
        LocalFree(output.data.cast());
        Ok(bytes)
    }
}
