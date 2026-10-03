use super::ffi::*;
use crate::{
    error::{Error, Result, require},
    models::ProcessInfo,
};
use std::{collections::HashSet, ffi::c_void, io, mem::size_of};
use windows_sys::Win32::{
    Foundation::{APPMODEL_ERROR_NO_PACKAGE, ERROR_ACCESS_DENIED, ERROR_INSUFFICIENT_BUFFER},
    Security::{
        GetLengthSid, GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TOKEN_USER,
        TokenElevation, TokenUser,
    },
    Storage::Packaging::Appx::GetPackageFamilyName,
    System::Threading::{OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION},
};

pub(super) fn has_package_identity(pid: u32) -> Result<bool> {
    let process = OwnedHandle(unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) });
    if process.0.is_null() {
        return Err(os_error("无法打开 ChatGPT 进程"));
    }
    let mut length = 0;
    match unsafe { GetPackageFamilyName(process.0, &mut length, std::ptr::null_mut()) } {
        ERROR_INSUFFICIENT_BUFFER => Ok(true),
        APPMODEL_ERROR_NO_PACKAGE => Ok(false),
        status => Err(Error::new(format!(
            "无法读取 ChatGPT 的 Windows 包身份：{}",
            io::Error::from_raw_os_error(status as i32)
        ))),
    }
}

fn query_token(pid: u32) -> io::Result<OwnedHandle> {
    unsafe {
        let process = OwnedHandle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid));
        if process.0.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(process.0, TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(OwnedHandle(token))
    }
}

fn token_error(error: io::Error) -> Error {
    Error::new(format!("无法读取进程令牌：{error}"))
}

fn token_is_elevated(token: &OwnedHandle) -> Result<bool> {
    let mut elevation = TOKEN_ELEVATION::default();
    let mut returned = 0;
    if unsafe {
        GetTokenInformation(
            token.0,
            TokenElevation,
            (&mut elevation as *mut TOKEN_ELEVATION).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        )
    } == 0
    {
        return Err(os_error("无法确认进程的管理员权限"));
    }
    Ok(elevation.TokenIsElevated != 0)
}

pub fn is_elevated(pid: u32) -> Result<bool> {
    token_is_elevated(&query_token(pid).map_err(token_error)?)
}

fn token_user_sid(token: &OwnedHandle) -> Result<Vec<u8>> {
    let mut size = 0;
    unsafe {
        GetTokenInformation(token.0, TokenUser, std::ptr::null_mut(), 0, &mut size);
        require(
            size >= size_of::<TOKEN_USER>() as u32,
            "无法确定进程所属用户。",
        )?;
        let mut buffer = vec![0usize; (size as usize).div_ceil(size_of::<usize>())];
        if GetTokenInformation(
            token.0,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size,
            &mut size,
        ) == 0
        {
            return Err(os_error("无法读取进程所属用户"));
        }
        let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
        let length = GetLengthSid(user.User.Sid) as usize;
        Ok(std::slice::from_raw_parts(user.User.Sid.cast::<u8>(), length).to_vec())
    }
}

fn user_sid(pid: u32) -> Result<Vec<u8>> {
    token_user_sid(&query_token(pid).map_err(token_error)?)
}

pub(crate) fn current_user_sid() -> Result<String> {
    Ok(user_sid(std::process::id())?
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

pub(crate) fn same_user(pid: u32) -> Result<bool> {
    Ok(user_sid(pid)? == user_sid(std::process::id())?)
}

pub(crate) fn session_id(pid: u32) -> Option<u32> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn ProcessIdToSessionId(pid: u32, session: *mut u32) -> i32;
    }
    let mut session = 0;
    (unsafe { ProcessIdToSessionId(pid, &mut session) } != 0).then_some(session)
}

pub(crate) fn needs_chatgpt_admin(pid: u32) -> Result<bool> {
    let token = match query_token(pid) {
        // The elevated helper verifies the target's token and user before acting.
        Err(error) if error.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => return Ok(true),
        token => token.map_err(token_error)?,
    };
    if !token_is_elevated(&token)? {
        return Ok(false);
    }
    require(
        token_user_sid(&token)? == user_sid(std::process::id())?,
        "目标进程不属于当前 Windows 用户。",
    )?;
    Ok(true)
}

#[repr(C)]
struct Entry {
    size: u32,
    usage: u32,
    pid: u32,
    heap: usize,
    module: u32,
    threads: u32,
    parent: u32,
    priority: i32,
    flags: u32,
    exe: [u16; 260],
}
#[repr(C)]
struct Counters {
    size: u32,
    faults: u32,
    peak: usize,
    working: usize,
    peak_paged: usize,
    paged: usize,
    peak_nonpaged: usize,
    nonpaged: usize,
    pagefile: usize,
    peak_pagefile: usize,
    private: usize,
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> Handle;
    fn Process32FirstW(snapshot: Handle, entry: *mut Entry) -> i32;
    fn Process32NextW(snapshot: Handle, entry: *mut Entry) -> i32;
    fn K32GetProcessMemoryInfo(process: Handle, counters: *mut Counters, size: u32) -> i32;
}
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQueryInformationProcess(
        process: Handle,
        class: u32,
        info: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
}
pub fn created_at(ticks: u64) -> String {
    let unix = ticks as i128 - 116444736000000000i128;
    chrono::DateTime::from_timestamp(
        (unix / 10000000) as i64,
        ((unix % 10000000).max(0) * 100) as u32,
    )
    .unwrap_or_default()
    .to_rfc3339_opts(chrono::SecondsFormat::Nanos, true)
}
/// # Safety
/// `process` must be a valid process handle for the duration of this call.
pub unsafe fn ticks(process: Handle) -> Option<(u64, f64)> {
    unsafe {
        let (mut creation, mut exit, mut kernel, mut user) = (
            FileTime::default(),
            FileTime::default(),
            FileTime::default(),
            FileTime::default(),
        );
        if GetProcessTimes(process, &mut creation, &mut exit, &mut kernel, &mut user) == 0 {
            return None;
        }
        Some((
            creation.ticks(),
            (kernel.ticks() + user.ticks()) as f64 / 1e7,
        ))
    }
}

/// The handle must remain valid for the duration of the call.
pub(super) unsafe fn image_path(process: Handle) -> Option<String> {
    let mut path = vec![0u16; 32768];
    let mut len = path.len() as u32;
    (unsafe { QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len) } != 0)
        .then(|| String::from_utf16_lossy(&path[..len as usize]))
}

fn read(process: Handle, address: usize, buffer: &mut [u8]) -> bool {
    unsafe {
        let mut got = 0;
        ReadProcessMemory(
            process,
            address as _,
            buffer.as_mut_ptr() as _,
            buffer.len(),
            &mut got,
        ) != 0
            && got == buffer.len()
    }
}
fn pointer(process: Handle, address: usize) -> Option<usize> {
    let mut b = [0u8; 8];
    read(process, address, &mut b).then(|| u64::from_le_bytes(b) as usize)
}
fn parameters(process: Handle) -> Option<usize> {
    unsafe {
        let mut data = [0usize; 6];
        let mut returned = 0;
        if NtQueryInformationProcess(
            process,
            0,
            data.as_mut_ptr() as _,
            size_of_val(&data) as u32,
            &mut returned,
        ) < 0
        {
            return None;
        }
        pointer(process, data[1] + 0x20)
    }
}
fn command(process: Handle) -> String {
    let Some(p) = parameters(process) else {
        return String::new();
    };
    let mut descriptor = [0u8; 16];
    if !read(process, p + 0x70, &mut descriptor) {
        return String::new();
    }
    let len = u16::from_le_bytes([descriptor[0], descriptor[1]]) as usize;
    if len > 65534 {
        return String::new();
    }
    let address = u64::from_le_bytes(descriptor[8..16].try_into().unwrap()) as usize;
    let mut bytes = vec![0; len];
    if !read(process, address, &mut bytes) {
        return String::new();
    }
    String::from_utf16_lossy(
        &bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect::<Vec<_>>(),
    )
}
pub fn scan() -> Result<Vec<ProcessInfo>> {
    scan_named(&[])
}

pub(crate) fn scan_named(names: &[&str]) -> Result<Vec<ProcessInfo>> {
    unsafe {
        let snapshot = OwnedHandle(CreateToolhelp32Snapshot(2, 0));
        require(snapshot.0 as isize != -1, "无法枚举系统进程。")?;
        let mut entry: Entry = std::mem::zeroed();
        entry.size = size_of::<Entry>() as u32;
        let mut more = Process32FirstW(snapshot.0, &mut entry);
        let mut output = Vec::new();
        let visible = super::window::visible_pids();
        while more != 0 {
            let name = string(entry.exe.as_ptr());
            if !names.is_empty()
                && !names
                    .iter()
                    .any(|expected| name.eq_ignore_ascii_case(expected))
            {
                more = Process32NextW(snapshot.0, &mut entry);
                continue;
            }
            let process = OwnedHandle(OpenProcess(0x1000 | 0x10, 0, entry.pid));
            let process = if process.0.is_null() {
                OwnedHandle(OpenProcess(0x1000, 0, entry.pid))
            } else {
                process
            };
            if !process.0.is_null()
                && let Some((created, cpu)) = ticks(process.0)
            {
                let executable = image_path(process.0).unwrap_or_default();
                let mut counters: Counters = std::mem::zeroed();
                counters.size = size_of::<Counters>() as u32;
                let memory = (K32GetProcessMemoryInfo(process.0, &mut counters, counters.size)
                    != 0)
                    .then_some(counters.working as f64);
                output.push(ProcessInfo {
                    pid: entry.pid,
                    parent_pid: entry.parent,
                    created_at: created_at(created),
                    name,
                    profile_id: None,
                    role: "unassigned".into(),
                    memory,
                    cpu_seconds: Some(cpu),
                    cpu: None,
                    disk: None,
                    network: None,
                    visible: visible.contains(&entry.pid),
                    command: command(process.0),
                    executable,
                    creation_ticks: created,
                });
            }
            more = Process32NextW(snapshot.0, &mut entry);
        }
        Ok(output)
    }
}
pub fn terminate(pid: u32, created: &str) -> Result<()> {
    unsafe {
        // Keep a query/synchronize handle even if termination permission is no longer available.
        // It identifies the original process and lets us observe concurrent/asynchronous exit.
        let observed = OwnedHandle(OpenProcess(0x1000 | 0x100000, 0, pid));
        if observed.0.is_null() {
            let error = std::io::Error::last_os_error();
            // ERROR_INVALID_PARAMETER means the PID no longer exists. Access denied is a failure.
            if pid != 0 && error.raw_os_error() == Some(87) {
                return Ok(());
            }
            return Err(crate::error::Error::new(format!(
                "无法打开目标进程：{error}"
            )));
        }
        let Some((stamp, _)) = ticks(observed.0) else {
            return Err(os_error("无法核验目标进程身份"));
        };
        require(
            same_creation(&created_at(stamp), created),
            "PID 已被复用，已取消结束操作。",
        )?;
        match WaitForSingleObject(observed.0, 0) {
            0 => return Ok(()),
            258 => {}
            _ => return Err(os_error("无法检查目标进程退出状态")),
        }
        let target = OwnedHandle(OpenProcess(0x1000 | 1 | 0x100000, 0, pid));
        let termination = if target.0.is_null() {
            Err(std::io::Error::last_os_error())
        } else {
            let Some((stamp, _)) = ticks(target.0) else {
                return Err(os_error("无法核验目标进程身份"));
            };
            require(
                same_creation(&created_at(stamp), created),
                "PID 已被复用，已取消结束操作。",
            )?;
            if TerminateProcess(target.0, 0) == 0 {
                Err(std::io::Error::last_os_error())
            } else {
                Ok(())
            }
        };
        // Windows can return ACCESS_DENIED for an already terminating process. Only a signaled
        // original handle proves completion; genuine permission errors and timeouts stay errors.
        match WaitForSingleObject(observed.0, 2000) {
            0 => Ok(()),
            258 => match termination {
                Err(error) => Err(crate::error::Error::new(format!(
                    "结束进程 {pid} 失败：{error}"
                ))),
                Ok(()) => Err(crate::error::Error::new(format!(
                    "进程 {pid} 仍在退出中，尚未确认结束，请稍后刷新。"
                ))),
            },
            _ => Err(os_error("等待目标进程退出失败")),
        }
    }
}
pub fn same_creation(left: &str, right: &str) -> bool {
    match (
        chrono::DateTime::parse_from_rfc3339(left),
        chrono::DateTime::parse_from_rfc3339(right),
    ) {
        (Ok(a), Ok(b)) => (a - b).num_nanoseconds().is_some_and(|n| n.abs() < 1000),
        _ => false,
    }
}
pub fn environment(pid: u32) -> Result<std::collections::BTreeMap<String, String>> {
    unsafe {
        let process = OwnedHandle(OpenProcess(0x410, 0, pid));
        require(!process.0.is_null(), "无法检查测试进程。")?;
        let params = parameters(process.0)
            .ok_or_else(|| crate::error::Error::new("无法读取测试进程参数。"))?;
        let address = pointer(process.0, params + 0x80)
            .ok_or_else(|| crate::error::Error::new("无法读取测试环境。"))?;
        let allowed: HashSet<&str> = [
            "CODEX_HOME",
            "CODEX_ELECTRON_USER_DATA_PATH",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
        ]
        .into_iter()
        .collect();
        let mut bytes = Vec::new();
        for offset in (0..262144).step_by(512) {
            let mut block = [0u8; 512];
            if !read(process.0, address + offset, &mut block) {
                break;
            }
            bytes.extend(block);
            if bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect::<Vec<_>>()
                .windows(2)
                .any(|w| w == [0, 0])
            {
                break;
            }
        }
        let text = String::from_utf16_lossy(
            &bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect::<Vec<_>>(),
        );
        Ok(text
            .split('\0')
            .filter_map(|s| s.split_once('='))
            .filter(|(name, _)| allowed.contains(name))
            .map(|(a, b)| (a.into(), b.into()))
            .collect())
    }
}
