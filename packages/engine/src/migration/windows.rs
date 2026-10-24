//! Exact generic-credential access. Secret blobs never cross the engine boundary.
use crate::{
    error::{Error, Result, require},
    platform::windows::ffi::{string, wide},
};
use std::{
    ffi::c_void,
    fs::{self, File, OpenOptions},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle},
    },
    path::Path,
    ptr,
};
use zeroize::{Zeroize, Zeroizing};

const CRED_PERSIST_SESSION: u32 = 1;
const CRED_PERSIST_LOCAL_MACHINE: u32 = 2;

#[repr(C)]
#[derive(Clone, Copy, Default)]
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
#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: *mut c_void,
    inherit: i32,
}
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
    fn OpenProcessToken(process: *mut c_void, access: u32, token: *mut *mut c_void) -> i32;
    fn GetTokenInformation(
        token: *mut c_void,
        class: u32,
        buffer: *mut c_void,
        size: u32,
        needed: *mut u32,
    ) -> i32;
    fn ConvertSidToStringSidW(sid: *mut c_void, text: *mut *mut u16) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        text: *const u16,
        revision: u32,
        descriptor: *mut *mut c_void,
        size: *mut u32,
    ) -> i32;
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetCurrentProcess() -> *mut c_void;
    fn CloseHandle(handle: *mut c_void) -> i32;
    fn LocalFree(pointer: *mut c_void) -> *mut c_void;
    fn CreateDirectoryW(path: *const u16, security: *const SecurityAttributes) -> i32;
    fn CreateFileW(
        path: *const u16,
        access: u32,
        share: u32,
        security: *const SecurityAttributes,
        disposition: u32,
        attributes: u32,
        template: *mut c_void,
    ) -> *mut c_void;
}
fn failed(message: &str) -> Error {
    Error::new(format!("{message}：{}", std::io::Error::last_os_error()))
}

pub(super) struct Secret {
    pub blob: Zeroizing<Vec<u8>>,
    pub written: [u32; 2],
}

struct CredentialGuard(*mut Credential);

impl Drop for CredentialGuard {
    fn drop(&mut self) {
        unsafe {
            let value = &mut *self.0;
            if !value.blob.is_null() && value.size <= 2560 {
                std::slice::from_raw_parts_mut(value.blob, value.size as usize).zeroize();
            }
            CredFree(self.0.cast());
        }
    }
}

impl CredentialGuard {
    fn value(&self) -> &Credential {
        unsafe { &*self.0 }
    }

    fn blob(&self) -> Result<&[u8]> {
        let value = self.value();
        require(
            !value.blob.is_null() && (1..=2560).contains(&value.size),
            "实例凭据格式不受支持。",
        )?;
        Ok(unsafe { std::slice::from_raw_parts(value.blob, value.size as usize) })
    }
}

fn credential(target: &str) -> Result<Option<CredentialGuard>> {
    unsafe {
        let mut native = ptr::null_mut();
        if CredReadW(wide(target).as_ptr(), 1, 0, &mut native) == 0 {
            if std::io::Error::last_os_error().raw_os_error() == Some(1168) {
                return Ok(None);
            }
            return Err(failed("无法读取实例凭据"));
        }
        Ok(Some(CredentialGuard(native)))
    }
}

pub(super) fn read(target: &str) -> Result<Option<Secret>> {
    let Some(current) = credential(target)? else {
        return Ok(None);
    };
    Ok(Some(Secret {
        blob: Zeroizing::new(current.blob()?.to_vec()),
        written: current.value().written,
    }))
}

pub(super) fn replace_matching(
    target: &str,
    previous_blob: &[u8],
    previous_written: [u32; 2],
    blob: &[u8],
) -> Result<()> {
    let changed = || {
        Error::new("校验期间实例凭据发生变化，请重新尝试。")
            .with_message_key("migration.loginChanged")
    };
    let current = credential(target)?.ok_or_else(changed)?;
    if current.value().written != previous_written || current.blob()? != previous_blob {
        return Err(changed());
    }
    let replacement = Credential {
        size: blob.len() as u32,
        blob: blob.as_ptr().cast_mut(),
        ..*current.value()
    };
    if unsafe { CredWriteW(&replacement, 0) } == 0 {
        return Err(failed("无法更新实例凭据"));
    }
    Ok(())
}

pub(super) fn write_new(target: &str, blob: &[u8]) -> Result<()> {
    create_credential(target, blob, CRED_PERSIST_LOCAL_MACHINE)
}

pub(super) fn write_temporary(target: &str, blob: &[u8]) -> Result<()> {
    create_credential(target, blob, CRED_PERSIST_SESSION)
}

fn create_credential(target: &str, blob: &[u8], persist: u32) -> Result<()> {
    require(
        read(target)?.is_none(),
        "目标路径已有凭据，请使用其他新目录。",
    )?;
    let target_w = wide(target);
    let user = wide(target.strip_suffix(".codex").unwrap_or(target));
    let comment = wide("MultiAWE login migration");
    let credential = Credential {
        kind: 1,
        target: target_w.as_ptr().cast_mut(),
        comment: comment.as_ptr().cast_mut(),
        size: blob.len() as u32,
        blob: blob.as_ptr().cast_mut(),
        persist,
        user: user.as_ptr().cast_mut(),
        ..Default::default()
    };
    if unsafe { CredWriteW(&credential, 0) } == 0 {
        return Err(failed("无法写入新实例凭据"));
    }
    Ok(())
}
pub(super) fn delete_matching(target: &str, blob: &[u8]) -> Result<()> {
    if let Some(current) = read(target)? {
        require(
            current.blob.as_slice() == blob,
            "回滚时发现目标凭据已变化，已保留，请检查目标实例。",
        )?;
        if unsafe { CredDeleteW(wide(target).as_ptr(), 1, 0) } == 0 {
            return Err(failed("无法回滚新建凭据"));
        }
    }
    Ok(())
}
struct Descriptor(*mut c_void);
impl Drop for Descriptor {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}
fn descriptor() -> Result<Descriptor> {
    unsafe {
        let mut token = ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), 8, &mut token) == 0 {
            return Err(failed("无法读取当前用户"));
        }
        let mut needed = 0;
        GetTokenInformation(token, 1, ptr::null_mut(), 0, &mut needed);
        let mut buffer = vec![0u64; (needed as usize).div_ceil(8)];
        let status = GetTokenInformation(
            token,
            1,
            buffer.as_mut_ptr().cast(),
            (buffer.len() * 8) as u32,
            &mut needed,
        );
        CloseHandle(token);
        require(status != 0, "无法读取当前用户身份。")?;
        let sid = *buffer.as_ptr().cast::<*mut c_void>();
        let mut text = ptr::null_mut();
        if ConvertSidToStringSidW(sid, &mut text) == 0 {
            return Err(failed("无法解析当前用户"));
        }
        let user = string(text);
        LocalFree(text.cast());
        let sddl = wide(format!("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{user})"));
        let mut descriptor = ptr::null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            ptr::null_mut(),
        ) == 0
        {
            return Err(failed("无法设置资料权限"));
        }
        Ok(Descriptor(descriptor))
    }
}
pub(super) fn no_links(path: &Path) -> Result<()> {
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) => require(
                metadata.file_attributes() & 0x400 == 0,
                "迁移路径不能经过符号链接或目录联接。",
            )?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}
pub(super) fn open_source_file(path: &Path, expected: &Path) -> Result<File> {
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_OPEN_REPARSE_POINT, GetFinalPathNameByHandleW,
    };

    no_links(path)?;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = file.metadata()?;
    require(
        metadata.is_file() && metadata.file_attributes() & 0x400 == 0,
        "实例资料在导出期间发生变化，请重试。",
    )?;
    let mut actual = vec![0; expected.as_os_str().len() + 1];
    let length = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            actual.as_mut_ptr(),
            actual.len() as u32,
            0,
        )
    } as usize;
    require(
        length > 0
            && length < actual.len()
            && crate::platform::windows::paths::same(
                &String::from_utf16_lossy(&actual[..length]),
                &expected.to_string_lossy(),
            ),
        "实例资料路径在导出期间发生变化，请重试。",
    )?;
    Ok(file)
}
pub(super) fn create_root(path: &Path) -> Result<()> {
    no_links(path)?;
    let parent = path.parent().ok_or_else(|| Error::new("资料目录无效。"))?;
    fs::create_dir_all(parent)
        .map_err(|e| Error::new(format!("无法创建资料父目录 {}：{e}", parent.display())))?;
    no_links(parent)?;
    let descriptor = descriptor()?;
    let security = SecurityAttributes {
        length: size_of::<SecurityAttributes>() as u32,
        descriptor: descriptor.0,
        inherit: 0,
    };
    if unsafe { CreateDirectoryW(wide(path).as_ptr(), &security) } == 0 {
        let error = std::io::Error::last_os_error();
        return Err(Error::new(format!(
            "无法建立新的资料目录 {}：{error}",
            path.display()
        )));
    }
    Ok(())
}
pub(super) fn create_package(path: &Path) -> Result<File> {
    no_links(path)?;
    let descriptor = descriptor()?;
    let security = SecurityAttributes {
        length: size_of::<SecurityAttributes>() as u32,
        descriptor: descriptor.0,
        inherit: 0,
    };
    let handle = unsafe {
        CreateFileW(
            wide(path).as_ptr(),
            0x40000000,
            0,
            &security,
            1,
            0x80,
            ptr::null_mut(),
        )
    };
    if handle as isize == -1 {
        return Err(failed("无法新建迁移包，请选择不存在的文件名"));
    }
    Ok(unsafe { File::from_raw_handle(handle) })
}
