//! A private, real-time system trace. No ETL files or packet contents are recorded.
//! Disk completions use their initiating IRP or issuing thread, never the completion PID.
use crate::models::{IoSampling, ProcessInfo};
use std::{
    collections::{HashMap, HashSet},
    mem::size_of,
    ptr::null,
    sync::{Arc, Mutex},
    thread::JoinHandle,
    time::{Duration, Instant},
};
use windows_sys::{Win32::System::Diagnostics::Etw::*, core::GUID};
mod remote;
mod sessions;

const DISK: GUID = GUID::from_u128(0x3d6fa8d4_fe05_11d0_9dda_00c04fd7ba7c);
const TCP: GUID = GUID::from_u128(0x9a280ac0_c8e0_11d1_84e2_00c04fb998a2);
const UDP: GUID = GUID::from_u128(0xbf3a50c5_a9c9_4988_a005_2df0b7c80f80);

fn status(state: &str, message: impl Into<Option<String>>) -> IoSampling {
    IoSampling {
        state: state.into(),
        message: message.into(),
    }
}
fn failure(code: u32, operation: &str) -> IoSampling {
    if matches!(code, 5 | 1314) {
        status("permissionRequired", Some("磁盘和网络采样需要系统跟踪权限。点击“授权采样”并确认 Windows 授权，仅采样助手以管理员身份运行。".into()))
    } else if code == 1450 {
        status(
            "error",
            Some(format!(
                "{operation}失败：系统跟踪会话已满或系统资源不足（1450）。请重试采样；若仍失败，请关闭其他性能采集工具后再试。"
            )),
        )
    } else {
        status(
            "error",
            Some(format!(
                "{operation}失败：{}（{code}）",
                std::io::Error::from_raw_os_error(code as i32)
            )),
        )
    }
}

#[derive(Default)]
pub struct IoSampler {
    collector: Mutex<Option<std::result::Result<Source, IoSampling>>>,
}
enum Source {
    Local(Collector),
    Remote(remote::RemoteCollector),
}
impl IoSampler {
    pub fn sample(&self, processes: &mut [ProcessInfo]) -> IoSampling {
        let mut guard = self.collector.lock().unwrap_or_else(|e| e.into_inner());
        match guard.get_or_insert_with(|| Collector::start().map(Source::Local)) {
            Ok(Source::Local(collector)) => collector.sample(processes),
            Ok(Source::Remote(collector)) => collector.sample(processes),
            Err(reason) => reason.clone(),
        }
    }
    pub fn retry(&self, executable: &std::path::Path) -> crate::error::Result<()> {
        let mut guard = self.collector.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(Ok(Source::Remote(remote))) = guard.as_mut() {
            if remote.retry().is_ok() {
                return Ok(());
            }
            guard.take();
            drop(guard);
            return self.enable(executable);
        }
        guard.take();
        Ok(())
    }
    pub fn stop(&self) {
        *self.collector.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(Err(status("error", Some("采样已停止。".into()))));
    }
    pub fn enable(&self, executable: &std::path::Path) -> crate::error::Result<()> {
        let mut guard = self.collector.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(Ok(Source::Remote(remote))) = guard.as_mut()
            && remote.retry().is_ok()
        {
            return Ok(());
        }
        // Release an existing collector before asking for another system-logger slot.
        guard.take();
        drop(guard);
        let source = remote::RemoteCollector::start(executable)?;
        *self.collector.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(Ok(Source::Remote(source)));
        Ok(())
    }
}
pub use remote::helper;

#[derive(Default)]
struct Target {
    created: u64,
    disk: u64,
    network: u64,
    previous: Option<(u64, u64, Instant)>,
}
#[derive(Default)]
struct Counters {
    targets: HashMap<u32, Target>,
    inflight: HashMap<u64, (u32, u64, Instant)>,
    failure: Option<String>,
}
impl Counters {
    fn track(&mut self, processes: &mut [ProcessInfo], now: Instant, lost: bool) -> bool {
        let ids: HashSet<_> = processes.iter().map(|p| p.pid).collect();
        self.targets.retain(|pid, _| ids.contains(pid));
        self.inflight.retain(|_, (pid, _, since)| {
            ids.contains(pid) && now.duration_since(*since) < Duration::from_secs(60)
        });
        let mut ready = processes.is_empty();
        for process in processes {
            let target = self.targets.entry(process.pid).or_default();
            if target.created != process.creation_ticks {
                *target = Target {
                    created: process.creation_ticks,
                    ..Target::default()
                };
            }
            process.disk = None;
            process.network = None;
            if let Some((disk, network, before)) = target.previous {
                let elapsed = now.duration_since(before).as_secs_f64();
                if !lost && elapsed > 0.0 {
                    process.disk = rate(target.disk, disk, elapsed);
                    process.network = rate(target.network, network, elapsed);
                    ready = true;
                }
            }
            target.previous = Some((target.disk, target.network, now));
        }
        ready
    }
    fn accept(&mut self, header: &EVENT_HEADER, data: &[u8]) {
        let provider = &header.ProviderId;
        let opcode = header.EventDescriptor.Opcode;
        let version = header.EventDescriptor.Version;
        let pointer_size = if header.Flags & EVENT_HEADER_FLAG_32_BIT_HEADER as u16 != 0 {
            4
        } else {
            8
        };
        let pid = header.ProcessId;
        let timestamp = header.TimeStamp as u64;
        if same_guid(provider, &DISK) {
            if matches!(opcode, 12 | 13) {
                if let (Some(irp), Some(target)) =
                    (pointer(data, 0, pointer_size), self.targets.get(&pid))
                    && timestamp >= target.created
                    && self.inflight.len() < 100_000
                {
                    self.inflight
                        .insert(irp, (pid, target.created, Instant::now()));
                }
            } else if matches!(opcode, 10 | 11)
                && version >= 2
                && let (Some(irp), Some(bytes)) = (
                    pointer(data, 24 + pointer_size, pointer_size),
                    integer(data, 8),
                )
            {
                let identity = self
                    .inflight
                    .remove(&irp)
                    .map(|(pid, created, _)| (pid, created))
                    .or_else(|| {
                        let tid = integer(data, 32 + 2 * pointer_size)?;
                        self.thread_identity(tid, timestamp)
                    });
                if let Some((pid, created)) = identity
                    && let Some(target) = self.targets.get_mut(&pid)
                    && target.created == created
                    && timestamp >= created
                {
                    target.disk = target.disk.saturating_add(bytes as u64);
                }
            }
        } else if (same_guid(provider, &TCP) || same_guid(provider, &UDP))
            && matches!(opcode, 10 | 11 | 26 | 27)
            && version >= 2
        {
            // Both TCP and UDP, IPv4 and IPv6 begin with PID and payload size.
            // Exclude connect, disconnect, copy and retransmit events to avoid double counting.
            if let (Some(pid), Some(bytes)) = (integer(data, 0), integer(data, 4))
                && let Some(target) = self.targets.get_mut(&pid)
                && timestamp >= target.created
            {
                target.network = target.network.saturating_add(bytes as u64);
            }
        }
    }
    fn thread_identity(&self, tid: u32, timestamp: u64) -> Option<(u32, u64)> {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, FILETIME},
            System::Threading::{GetProcessIdOfThread, GetThreadTimes, OpenThread},
        };
        unsafe {
            let thread = OpenThread(0x800, 0, tid); // THREAD_QUERY_LIMITED_INFORMATION
            if thread.is_null() {
                return None;
            }
            let pid = GetProcessIdOfThread(thread);
            let result = self.targets.get(&pid).and_then(|target| {
                let mut creation = FILETIME::default();
                let mut exit = FILETIME::default();
                let mut kernel = FILETIME::default();
                let mut user = FILETIME::default();
                if GetThreadTimes(thread, &mut creation, &mut exit, &mut kernel, &mut user) == 0 {
                    return None;
                }
                let created =
                    (u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime);
                (timestamp >= created && timestamp >= target.created)
                    .then_some((pid, target.created))
            });
            CloseHandle(thread);
            result
        }
    }
}
fn integer(data: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        data.get(offset..offset + 4)?.try_into().ok()?,
    ))
}
fn same_guid(a: &GUID, b: &GUID) -> bool {
    a.data1 == b.data1 && a.data2 == b.data2 && a.data3 == b.data3 && a.data4 == b.data4
}
fn pointer(data: &[u8], offset: usize, size: usize) -> Option<u64> {
    match size {
        4 => integer(data, offset).map(u64::from),
        8 => Some(u64::from_le_bytes(
            data.get(offset..offset + 8)?.try_into().ok()?,
        )),
        _ => None,
    }
}
fn rate(current: u64, previous: u64, elapsed: f64) -> Option<f64> {
    if !elapsed.is_finite() || elapsed <= 0.0 {
        return None;
    }
    Some(current.checked_sub(previous)? as f64 / elapsed)
}

#[repr(C)]
struct Properties {
    properties: EVENT_TRACE_PROPERTIES,
    name: [u16; 96],
}
impl Properties {
    fn new(name: &[u16], guid: GUID) -> Self {
        let mut value = Self {
            properties: EVENT_TRACE_PROPERTIES::default(),
            name: [0; 96],
        };
        value.name[..name.len()].copy_from_slice(name);
        value.properties.Wnode.BufferSize = size_of::<Self>() as u32;
        value.properties.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
        value.properties.Wnode.ClientContext = 1; // QPC; ProcessTrace converts event times to FILETIME.
        value.properties.Wnode.Guid = guid;
        value.properties.BufferSize = 64;
        value.properties.MinimumBuffers = 4;
        value.properties.MaximumBuffers = 64;
        value.properties.FlushTimer = 1;
        value.properties.LogFileMode = EVENT_TRACE_REAL_TIME_MODE | EVENT_TRACE_SYSTEM_LOGGER_MODE;
        value.properties.EnableFlags = EVENT_TRACE_FLAG_DISK_IO
            | EVENT_TRACE_FLAG_DISK_IO_INIT
            | EVENT_TRACE_FLAG_NETWORK_TCPIP;
        value.properties.LoggerNameOffset = size_of::<EVENT_TRACE_PROPERTIES>() as u32;
        value
    }
}

struct Collector {
    session: CONTROLTRACE_HANDLE,
    trace: PROCESSTRACE_HANDLE,
    name: Vec<u16>,
    guid: GUID,
    counters: Arc<Mutex<Counters>>,
    thread: Option<JoinHandle<()>>,
    lost: u64,
}
impl Collector {
    fn start() -> std::result::Result<Self, IoSampling> {
        enable_profile_privilege();
        sessions::reap_orphans();
        let id = uuid::Uuid::new_v4();
        let guid = GUID::from_u128(id.as_u128());
        let mut name = super::ffi::wide(format!("MultiAWE-IO-{}-{id}", std::process::id()));
        let mut properties = Properties::new(&name, guid);
        let mut session = CONTROLTRACE_HANDLE::default();
        let result =
            unsafe { StartTraceW(&mut session, name.as_ptr(), &mut properties.properties) };
        if result != 0 {
            return Err(failure(result, "启动系统跟踪"));
        }
        let counters = Arc::new(Mutex::new(Counters::default()));
        let mut logfile = EVENT_TRACE_LOGFILEW {
            LoggerName: name.as_mut_ptr(),
            Context: Arc::as_ptr(&counters) as *mut _,
            ..Default::default()
        };
        logfile.Anonymous1.ProcessTraceMode =
            PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD;
        logfile.Anonymous2.EventRecordCallback = Some(event);
        let trace = unsafe { OpenTraceW(&mut logfile) };
        if trace.Value == u64::MAX {
            let error = std::io::Error::last_os_error().raw_os_error().unwrap_or(1) as u32;
            unsafe {
                ControlTraceW(
                    session,
                    name.as_ptr(),
                    &mut properties.properties,
                    EVENT_TRACE_CONTROL_STOP,
                );
            }
            return Err(failure(error, "订阅系统跟踪"));
        }
        let shared = counters.clone();
        let thread = match std::thread::Builder::new()
            .name("process-io-events".into())
            .spawn(move || {
                let result = unsafe { ProcessTrace(&trace, 1, null(), null()) };
                if !matches!(result, 0 | 1223) {
                    shared.lock().unwrap_or_else(|e| e.into_inner()).failure =
                        Some(format!("系统跟踪中断（{result}），请重试采样。"));
                }
            }) {
            Ok(thread) => thread,
            Err(error) => {
                unsafe {
                    ControlTraceW(
                        session,
                        name.as_ptr(),
                        &mut properties.properties,
                        EVENT_TRACE_CONTROL_STOP,
                    );
                    CloseTrace(trace);
                }
                return Err(status("error", Some(format!("无法创建采样线程：{error}"))));
            }
        };
        Ok(Self {
            session,
            trace,
            name,
            guid,
            counters,
            thread: Some(thread),
            lost: 0,
        })
    }
    fn sample(&mut self, processes: &mut [ProcessInfo]) -> IoSampling {
        let mut properties = Properties::new(&self.name, self.guid);
        let result = unsafe {
            ControlTraceW(
                self.session,
                self.name.as_ptr(),
                &mut properties.properties,
                EVENT_TRACE_CONTROL_QUERY,
            )
        };
        if result != 0 {
            return failure(result, "读取系统跟踪状态");
        }
        let lost = u64::from(properties.properties.EventsLost)
            + u64::from(properties.properties.RealTimeBuffersLost);
        let dropped = lost != self.lost;
        self.lost = lost;
        let mut counters = self.counters.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(error) = &counters.failure {
            return status("error", Some(error.clone()));
        }
        let ready = counters.track(processes, Instant::now(), dropped);
        if dropped {
            status(
                "starting",
                Some("本次采样有事件丢失，正在重新建立基线。".into()),
            )
        } else {
            status(if ready { "ready" } else { "starting" }, None)
        }
    }
}
fn enable_profile_privilege() {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        Security::*,
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    };
    unsafe {
        let mut token = std::ptr::null_mut();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        ) == 0
        {
            return;
        }
        let mut privileges = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            ..Default::default()
        };
        let name = super::ffi::wide("SeSystemProfilePrivilege");
        if LookupPrivilegeValueW(null(), name.as_ptr(), &mut privileges.Privileges[0].Luid) != 0 {
            privileges.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;
            AdjustTokenPrivileges(
                token,
                0,
                &privileges,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
        }
        CloseHandle(token);
    }
}
impl Drop for Collector {
    fn drop(&mut self) {
        let mut properties = Properties::new(&self.name, self.guid);
        unsafe {
            ControlTraceW(
                self.session,
                self.name.as_ptr(),
                &mut properties.properties,
                EVENT_TRACE_CONTROL_STOP,
            );
            CloseTrace(self.trace);
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
unsafe extern "system" fn event(record: *mut EVENT_RECORD) {
    // ETW owns this record for the duration of the callback; the consumer thread owns the Arc.
    let Some(record) = (unsafe { record.as_ref() }) else {
        return;
    };
    let Some(shared) = (unsafe { (record.UserContext as *const Mutex<Counters>).as_ref() }) else {
        return;
    };
    if record.UserData.is_null() {
        return;
    }
    let data = unsafe {
        std::slice::from_raw_parts(record.UserData as *const u8, record.UserDataLength as usize)
    };
    shared
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .accept(&record.EventHeader, data);
}

#[cfg(test)]
mod tests {
    use super::*;
    fn header(
        provider: GUID,
        opcode: u8,
        version: u8,
        pointer_size: usize,
        pid: u32,
        timestamp: u64,
    ) -> EVENT_HEADER {
        EVENT_HEADER {
            ProviderId: provider,
            EventDescriptor: EVENT_DESCRIPTOR {
                Opcode: opcode,
                Version: version,
                ..Default::default()
            },
            Flags: if pointer_size == 4 {
                EVENT_HEADER_FLAG_32_BIT_HEADER as u16
            } else {
                0
            },
            ProcessId: pid,
            TimeStamp: timestamp as i64,
            ..Default::default()
        }
    }
    fn process() -> ProcessInfo {
        ProcessInfo {
            pid: 42,
            parent_pid: 1,
            created_at: String::new(),
            name: "fixture".into(),
            profile_id: None,
            role: "main".into(),
            memory: None,
            cpu_seconds: None,
            cpu: None,
            disk: None,
            network: None,
            visible: false,
            command: String::new(),
            executable: String::new(),
            creation_ticks: 100,
        }
    }
    #[test]
    fn rates_idle_first_sample_and_pid_reuse() {
        let mut counters = Counters::default();
        let mut processes = vec![process()];
        let now = Instant::now();
        assert!(!counters.track(&mut processes, now, false));
        assert_eq!(processes[0].network, None);
        counters.targets.get_mut(&42).unwrap().network = 2048;
        assert!(counters.track(&mut processes, now + Duration::from_secs(2), false));
        assert_eq!(processes[0].network, Some(1024.0));
        assert_eq!(processes[0].disk, Some(0.0));
        processes[0].creation_ticks = 200;
        counters.track(&mut processes, now + Duration::from_secs(4), false);
        assert_eq!(processes[0].network, None);
        assert_eq!(rate(1, 2, 1.0), None);
        assert_eq!(rate(2, 1, 0.0), None);
    }
    #[test]
    fn network_payload_pid_ipv4_ipv6_tcp_udp_and_exclusions() {
        let mut counters = Counters::default();
        counters.track(&mut [process()], Instant::now(), false);
        let mut payload = [0u8; 8];
        payload[..4].copy_from_slice(&42u32.to_le_bytes());
        payload[4..].copy_from_slice(&512u32.to_le_bytes());
        for provider in [TCP, UDP] {
            for opcode in [10, 11, 26, 27] {
                counters.accept(&header(provider, opcode, 2, 8, 4, 101), &payload);
            }
        }
        assert_eq!(counters.targets[&42].network, 4096);
        for opcode in [12, 13, 14, 18] {
            counters.accept(&header(TCP, opcode, 2, 8, 42, 101), &payload);
        }
        counters.accept(&header(TCP, 10, 2, 8, 42, 99), &payload); // Earlier PID generation.
        counters.accept(&header(TCP, 10, 1, 8, 42, 101), &payload); // Unsupported legacy layout.
        counters.accept(&header(TCP, 10, 2, 8, 42, 101), &[0]); // Truncated payload.
        assert_eq!(counters.targets[&42].network, 4096);
    }
    #[test]
    fn disk_uses_initiating_process_for_both_pointer_widths() {
        for width in [4, 8] {
            let mut counters = Counters::default();
            counters.track(&mut [process()], Instant::now(), false);
            let mut init = vec![0u8; width];
            init[0] = 9;
            let mut completion = vec![0u8; 24 + 2 * width];
            completion[8..12].copy_from_slice(&4096u32.to_le_bytes());
            completion[24 + width] = 9;
            for (init_opcode, opcode) in [(12, 10), (13, 11)] {
                counters.accept(&header(DISK, init_opcode, 3, width, 42, 101), &init);
                counters.accept(&header(DISK, opcode, 3, width, 4, 102), &completion);
            }
            assert_eq!(counters.targets[&42].disk, 8192);
            counters.accept(&header(DISK, 10, 3, width, 42, 102), &completion); // No init; no guess.
            assert_eq!(counters.targets[&42].disk, 8192);
        }
    }
    #[test]
    fn disk_completion_resolves_issuing_thread_when_init_context_is_system() {
        let mut counters = Counters::default();
        let mut target = process();
        target.pid = std::process::id();
        counters.track(&mut [target], Instant::now(), false);
        let tid = unsafe { windows_sys::Win32::System::Threading::GetCurrentThreadId() };
        assert!(counters.thread_identity(tid, 0).is_none());
        let mut completion = [0u8; 52];
        completion[8..12].copy_from_slice(&4096u32.to_le_bytes());
        completion[48..52].copy_from_slice(&tid.to_le_bytes());
        counters.accept(&header(DISK, 10, 3, 8, u32::MAX, u64::MAX), &completion);
        assert_eq!(counters.targets[&std::process::id()].disk, 4096);
    }
    #[test]
    fn event_loss_and_retired_targets_do_not_report_false_zeroes() {
        let mut counters = Counters::default();
        let mut processes = [process()];
        let now = Instant::now();
        counters.track(&mut processes, now, false);
        counters.track(&mut processes, now + Duration::from_secs(1), true);
        assert_eq!(processes[0].disk, None);
        counters.track(&mut processes, now + Duration::from_secs(2), false);
        assert_eq!(processes[0].disk, Some(0.0));
        counters.track(&mut [], now + Duration::from_secs(3), false);
        assert!(counters.targets.is_empty());
    }
}
