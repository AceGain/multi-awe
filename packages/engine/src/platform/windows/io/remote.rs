//! A read-only elevated collector behind a local pipe authenticated by both process IDs.
//! The helper accepts only (PID, creation time) targets; it has no file/config/lifecycle commands.
use super::{Collector, IoSampling, ProcessInfo, status};
use crate::error::{Error, Result, require};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    fs::File,
    io::{Read, Write},
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    Storage::FileSystem::{
        CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
    },
    System::{
        Pipes::*,
        Threading::{GetProcessId, WaitForSingleObject},
    },
    UI::Shell::{SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW},
};

const FRAME_LIMIT: usize = 1024 * 1024;
const TARGET_LIMIT: usize = 4096;
#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Command {
    Sample { targets: Vec<(u32, u64)> },
    Retry,
}
#[derive(Serialize, Deserialize)]
struct Readings {
    status: IoSampling,
    processes: Vec<(u32, u64, Option<f64>, Option<f64>)>,
}
pub(super) struct RemoteCollector {
    pipe: Option<File>,
    // Hold the exact launched process identity while establishing the pipe.
    _process: OwnedHandle,
    error: Option<String>,
}
impl RemoteCollector {
    pub(super) fn retry(&mut self) -> Result<()> {
        let pipe = self
            .pipe
            .as_mut()
            .ok_or_else(|| Error::new("采样助手已断开。"))?;
        write_frame(pipe, &Command::Retry, true)?;
        let _: Readings = read_frame(pipe, true)?;
        self.error = None;
        Ok(())
    }
    pub(super) fn start(executable: &Path) -> Result<Self> {
        let pid = std::process::id();
        let id = uuid::Uuid::new_v4();
        let pipe_name = super::super::ffi::wide(format!(r"\\.\pipe\MultiAWE-IO-{pid}-{id}"));
        let handle = unsafe {
            CreateNamedPipeW(
                pipe_name.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                FRAME_LIMIT as u32,
                FRAME_LIMIT as u32,
                0,
                null(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error().into());
        }
        let pipe = unsafe { File::from_raw_handle(handle) };
        let executable = super::super::ffi::wide(executable);
        let verb = super::super::ffi::wide("runas");
        let parameters = super::super::ffi::wide(format!(
            "--io-sampling-helper --parent-pid {pid} --pipe-id {id}"
        ));
        let mut execute = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
            lpVerb: verb.as_ptr(),
            lpFile: executable.as_ptr(),
            lpParameters: parameters.as_ptr(),
            nShow: 0,
            ..Default::default()
        };
        if unsafe { ShellExecuteExW(&mut execute) } == 0 {
            let reason = std::io::Error::last_os_error();
            return Err(Error::new(if reason.raw_os_error() == Some(1223) {
                "已取消采样授权，实例继续运行。".into()
            } else {
                format!("无法启动采样助手：{reason}")
            }));
        }
        require(!execute.hProcess.is_null(), "Windows 未返回采样助手进程。")?;
        let process = unsafe { OwnedHandle::from_raw_handle(execute.hProcess) };
        connect(&pipe, &process)?;
        let mut client_pid = 0;
        require(
            unsafe { GetNamedPipeClientProcessId(handle, &mut client_pid) } != 0
                && client_pid == unsafe { GetProcessId(process.as_raw_handle()) },
            "采样助手身份不匹配。",
        )?;
        Ok(Self {
            pipe: Some(pipe),
            _process: process,
            error: None,
        })
    }
    pub(super) fn sample(&mut self, processes: &mut [ProcessInfo]) -> IoSampling {
        for process in processes.iter_mut() {
            process.disk = None;
            process.network = None;
        }
        if let Some(error) = &self.error {
            return status("error", Some(error.clone()));
        }
        let result: Result<Readings> = (|| {
            require(
                processes.len() <= TARGET_LIMIT,
                "监控进程数量超过采样上限。",
            )?;
            let pipe = self
                .pipe
                .as_mut()
                .ok_or_else(|| Error::new("采样助手已断开。"))?;
            let targets: Vec<_> = processes
                .iter()
                .map(|p| (p.pid, p.creation_ticks))
                .collect();
            write_frame(pipe, &Command::Sample { targets }, true)?;
            read_frame(pipe, true)
        })();
        match result {
            Ok(readings) => {
                if matches!(readings.status.state.as_str(), "ready" | "starting") {
                    for process in processes {
                        if let Some((_, _, disk, network)) =
                            readings.processes.iter().find(|(pid, created, _, _)| {
                                *pid == process.pid && *created == process.creation_ticks
                            })
                        {
                            process.disk = *disk;
                            process.network = *network;
                        }
                    }
                }
                readings.status
            }
            Err(error) => {
                // Closing our end wakes and stops the elevated helper, including its ETW session.
                self.pipe.take();
                self.error = Some(format!("采样助手已断开：{error}"));
                status("error", self.error.clone())
            }
        }
    }
}
fn connect(pipe: &File, process: &OwnedHandle) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let listening = unsafe { ConnectNamedPipe(pipe.as_raw_handle(), null_mut()) } != 0;
        let code = std::io::Error::last_os_error().raw_os_error();
        if code == Some(535) {
            return Ok(());
        } // ERROR_PIPE_CONNECTED
        require(listening || code == Some(536), "无法连接采样助手。")?; // ERROR_PIPE_LISTENING
        require(
            unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } == 258,
            "采样助手启动失败。",
        )?;
        require(Instant::now() < deadline, "连接采样助手超时。")?;
        std::thread::sleep(Duration::from_millis(20));
    }
}
fn read_exact(pipe: &mut File, bytes: &mut [u8], nonblocking: bool) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut offset = 0;
    while offset < bytes.len() {
        match pipe.read(&mut bytes[offset..]) {
            Ok(0) if nonblocking => wait_for_data(pipe, deadline)?,
            Ok(0) => return Err(Error::new("采样管道已关闭。")),
            Ok(count) => offset += count,
            Err(error) if nonblocking && error.raw_os_error() == Some(232) => {
                wait_for_data(pipe, deadline)?;
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}
fn wait_for_data(pipe: &File, deadline: Instant) -> Result<()> {
    require(
        unsafe {
            PeekNamedPipe(
                pipe.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                null_mut(),
            )
        } != 0,
        "采样助手已退出。",
    )?;
    require(Instant::now() < deadline, "读取采样助手超时。")?;
    std::thread::sleep(Duration::from_millis(10));
    Ok(())
}
fn read_frame<T: DeserializeOwned>(pipe: &mut File, nonblocking: bool) -> Result<T> {
    let mut length = [0u8; 4];
    read_exact(pipe, &mut length, nonblocking)?;
    let length = u32::from_le_bytes(length) as usize;
    require(length <= FRAME_LIMIT, "采样响应超过大小限制。")?;
    let mut data = vec![0u8; length];
    read_exact(pipe, &mut data, nonblocking)?;
    Ok(serde_json::from_slice(&data)?)
}
fn write_frame<T: Serialize>(pipe: &mut File, value: &T, nonblocking: bool) -> Result<()> {
    let data = serde_json::to_vec(value)?;
    require(data.len() <= FRAME_LIMIT, "采样请求超过大小限制。")?;
    let bytes = [
        (data.len() as u32).to_le_bytes().as_slice(),
        data.as_slice(),
    ]
    .concat();
    let mut offset = 0;
    let deadline = Instant::now() + Duration::from_secs(5);
    while offset < bytes.len() {
        match pipe.write(&bytes[offset..]) {
            Ok(0) if nonblocking && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10))
            }
            Ok(0) => return Err(Error::new("采样管道写入超时。")),
            Ok(count) => offset += count,
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

pub fn helper(args: &[String]) -> Result<()> {
    let arg = |name| {
        args.windows(2)
            .find(|a| a[0] == name)
            .map(|a| a[1].clone())
            .ok_or_else(|| Error::new("采样助手参数缺失。"))
    };
    let parent: u32 = arg("--parent-pid")?
        .parse()
        .map_err(|_| Error::new("父进程无效。"))?;
    let id =
        uuid::Uuid::parse_str(&arg("--pipe-id")?).map_err(|_| Error::new("采样管道标识无效。"))?;
    let pipe_name = super::super::ffi::wide(format!(r"\\.\pipe\MultiAWE-IO-{parent}-{id}"));
    let handle = unsafe {
        CreateFileW(
            pipe_name.as_ptr(),
            0xc0000000,
            0,
            null(),
            OPEN_EXISTING,
            0,
            null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(std::io::Error::last_os_error().into());
    }
    let mut pipe = unsafe { File::from_raw_handle(handle) };
    let mut server_pid = 0;
    require(
        unsafe { GetNamedPipeServerProcessId(handle, &mut server_pid) } != 0
            && server_pid == parent,
        "采样请求进程身份不匹配。",
    )?;
    let processes = super::super::process::scan()?;
    let executable = std::env::current_exe()?;
    require(
        processes.iter().any(|p| {
            p.pid == parent
                && super::super::paths::same(&p.executable, &executable.to_string_lossy())
        }),
        "采样助手仅接受 MultiAWE 的请求。",
    )?;
    let mut collector = Collector::start();
    loop {
        let command: Command = match read_frame(&mut pipe, false) {
            Ok(command) => command,
            Err(_) => return Ok(()), // Parent exited or closed the pipe; Collector::drop stops ETW.
        };
        let targets = match command {
            Command::Sample { targets } => targets,
            Command::Retry => {
                // Stop the old trace before starting another, keeping the same authorized helper.
                drop(collector);
                collector = Collector::start();
                let state = match &collector {
                    Ok(_) => status("starting", None),
                    Err(reason) => reason.clone(),
                };
                if write_frame(
                    &mut pipe,
                    &Readings {
                        status: state,
                        processes: vec![],
                    },
                    false,
                )
                .is_err()
                {
                    return Ok(());
                }
                continue;
            }
        };
        require(targets.len() <= TARGET_LIMIT, "监控进程数量超过采样上限。")?;
        let mut processes: Vec<_> = targets
            .into_iter()
            .map(|(pid, created)| ProcessInfo {
                pid,
                creation_ticks: created,
                parent_pid: 0,
                created_at: String::new(),
                name: String::new(),
                profile_id: None,
                role: String::new(),
                memory: None,
                cpu_seconds: None,
                cpu: None,
                disk: None,
                network: None,
                visible: false,
                command: String::new(),
                executable: String::new(),
            })
            .collect();
        let state = match &mut collector {
            Ok(collector) => collector.sample(&mut processes),
            Err(reason) => reason.clone(),
        };
        let response = Readings {
            status: state,
            processes: processes
                .into_iter()
                .map(|p| (p.pid, p.creation_ticks, p.disk, p.network))
                .collect(),
        };
        if write_frame(&mut pipe, &response, false).is_err() {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authenticated_local_pipe_roundtrip_and_parent_disconnect_stops_helper() {
        let parent = std::process::id();
        let id = uuid::Uuid::new_v4();
        let name =
            crate::platform::windows::ffi::wide(format!(r"\\.\pipe\MultiAWE-IO-{parent}-{id}"));
        let handle = unsafe {
            CreateNamedPipeW(
                name.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                FRAME_LIMIT as u32,
                FRAME_LIMIT as u32,
                0,
                null(),
            )
        };
        assert_ne!(handle, INVALID_HANDLE_VALUE);
        let pipe = unsafe { File::from_raw_handle(handle) };
        let process = unsafe {
            windows_sys::Win32::System::Threading::OpenProcess(0x1000 | 0x100000, 0, parent)
        };
        assert!(!process.is_null());
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        let helper_thread = std::thread::spawn(move || {
            helper(&[
                "fixture".into(),
                "--parent-pid".into(),
                parent.to_string(),
                "--pipe-id".into(),
                id.to_string(),
            ])
        });
        connect(&pipe, &process).unwrap();
        let mut client = 0;
        assert_ne!(
            unsafe { GetNamedPipeClientProcessId(handle, &mut client) },
            0
        );
        assert_eq!(client, parent);
        let mut collector = RemoteCollector {
            pipe: Some(pipe),
            _process: process,
            error: None,
        };
        let mut processes: Vec<_> = crate::platform::windows::process::scan()
            .unwrap()
            .into_iter()
            .filter(|p| p.pid == parent)
            .collect();
        let state = collector.sample(&mut processes);
        let helper_pid = unsafe { GetProcessId(collector._process.as_raw_handle()) };
        collector.retry().unwrap();
        let retried = collector.sample(&mut processes);
        assert_eq!(
            unsafe { GetProcessId(collector._process.as_raw_handle()) },
            helper_pid
        );
        assert!(
            matches!(retried.state.as_str(), "starting" | "permissionRequired"),
            "{retried:?}"
        );
        drop(collector);
        let result = helper_thread.join().unwrap();
        assert!(
            matches!(state.state.as_str(), "starting" | "permissionRequired"),
            "{state:?}, helper={result:?}"
        );
        assert!(result.is_ok());
    }
    #[test]
    fn helper_rejects_invalid_pipe_identifiers_before_opening_anything() {
        assert!(
            helper(&[
                "--parent-pid".into(),
                "42".into(),
                "--pipe-id".into(),
                "../invalid".into()
            ])
            .is_err()
        );
    }
}
