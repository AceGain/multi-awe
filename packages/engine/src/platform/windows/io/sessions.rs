//! Recover only our own traces whose controller process has definitely exited.
//! Never stop a trace with a live/inaccessible owner or a foreign session name.
use std::mem::size_of;
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{
        Diagnostics::Etw::*,
        Threading::{OpenProcess, WaitForSingleObject},
    },
};

#[repr(C)]
struct QueryProperties {
    properties: EVENT_TRACE_PROPERTIES,
    strings: [u16; 2048],
}
fn session_owner(name: &str) -> Option<u32> {
    let (pid, id) = name.strip_prefix("MultiAWE-IO-")?.split_once('-')?;
    uuid::Uuid::parse_str(id).ok()?;
    let pid = pid.parse::<u32>().ok()?;
    (pid > 0).then_some(pid)
}
fn owner_exited(pid: u32) -> bool {
    unsafe {
        let process = OpenProcess(0x100000, 0, pid); // SYNCHRONIZE; do not require memory access.
        if process.is_null() {
            // Access denied is not evidence that a process exited.
            return std::io::Error::last_os_error().raw_os_error() == Some(87);
        }
        let exited = WaitForSingleObject(process, 0) == 0;
        CloseHandle(process);
        exited
    }
}
pub(super) fn reap_orphans() -> usize {
    let mut capacity = 64;
    loop {
        let mut buffers: Vec<_> = (0..capacity)
            .map(|_| {
                let mut value = Box::new(QueryProperties {
                    properties: EVENT_TRACE_PROPERTIES::default(),
                    strings: [0; 2048],
                });
                value.properties.Wnode.BufferSize = size_of::<QueryProperties>() as u32;
                value
            })
            .collect();
        let mut pointers: Vec<_> = buffers
            .iter_mut()
            .map(|v| &mut v.properties as *mut _)
            .collect();
        let mut count = 0;
        let result = unsafe { QueryAllTracesW(pointers.as_mut_ptr(), capacity, &mut count) };
        if result == 234 && count > capacity && count <= 1024 {
            capacity = count;
            continue;
        }
        if result != 0 {
            return 0;
        }
        let mut reaped = 0;
        for buffer in buffers.iter_mut().take(count as usize) {
            let offset = buffer.properties.LoggerNameOffset as usize;
            if offset < size_of::<EVENT_TRACE_PROPERTIES>()
                || offset >= size_of::<QueryProperties>()
                || !offset.is_multiple_of(2)
            {
                continue;
            }
            let available = (size_of::<QueryProperties>() - offset) / 2;
            let name = unsafe {
                std::slice::from_raw_parts(
                    (buffer.as_ref() as *const QueryProperties as *const u8).add(offset)
                        as *const u16,
                    available,
                )
            };
            let Some(length) = name.iter().position(|c| *c == 0) else {
                continue;
            };
            let Ok(name) = String::from_utf16(&name[..length]) else {
                continue;
            };
            let Some(pid) = session_owner(&name) else {
                continue;
            };
            if !owner_exited(pid) {
                continue;
            }
            let wide = crate::platform::windows::ffi::wide(&name);
            let result = unsafe {
                ControlTraceW(
                    CONTROLTRACE_HANDLE::default(),
                    wide.as_ptr(),
                    &mut buffer.properties,
                    EVENT_TRACE_CONTROL_STOP,
                )
            };
            if result == 0 {
                reaped += 1;
            }
        }
        return reaped;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_well_formed_owned_names_are_candidates() {
        let id = uuid::Uuid::new_v4();
        assert_eq!(session_owner(&format!("MultiAWE-IO-42-{id}")), Some(42));
        for name in [
            "SystemTrace",
            "MultiAWE-IO-42",
            "MultiAWE-IO-42-invalid",
            "MultiAWE-IO-0-00000000-0000-0000-0000-000000000000",
            "Other-IO-42-00000000-0000-0000-0000-000000000000",
        ] {
            assert_eq!(session_owner(name), None);
        }
        assert!(!owner_exited(std::process::id()));
    }
}
