#![allow(non_snake_case)]
use crate::error::{Error, Result};
use std::{ffi::c_void, os::windows::ffi::OsStrExt};
pub type Handle = *mut c_void;
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Guid {
    pub a: u32,
    pub b: u16,
    pub c: u16,
    pub d: [u8; 8],
}
impl Guid {
    pub const fn new(a: u32, b: u16, c: u16, d: [u8; 8]) -> Self {
        Self { a, b, c, d }
    }
}
pub const IUNKNOWN: Guid = Guid::new(0, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
pub fn wide(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(Some(0)).collect()
}
/// # Safety
/// `pointer` must be null or point to a readable, nul-terminated UTF-16 string.
pub unsafe fn string(pointer: *const u16) -> String {
    if pointer.is_null() {
        return String::new();
    }
    unsafe {
        let mut n = 0;
        while *pointer.add(n) != 0 && n < 32768 {
            n += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(pointer, n))
    }
}
pub fn hr(code: i32) -> Result<()> {
    if code < 0 {
        Err(Error::new(format!(
            "Windows API 失败 0x{:08X}",
            code as u32
        )))
    } else {
        Ok(())
    }
}
pub fn os_error(context: &str) -> Error {
    Error::new(format!("{context}：{}", std::io::Error::last_os_error()))
}
pub struct OwnedHandle(pub Handle);
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 as isize != -1 {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}
pub struct Com(pub *mut *mut usize);
impl Com {
    /// # Safety
    /// The COM object must be live and `T` must match the ABI of this vtable slot.
    pub unsafe fn method<T: Copy>(&self, index: usize) -> T {
        unsafe { std::mem::transmute_copy(&*(*self.0).add(index)) }
    }
    /// # Safety
    /// COM must be initialized on the calling thread; `iid` must identify the expected interface.
    pub unsafe fn create(class: &Guid, iid: &Guid) -> Result<Self> {
        unsafe {
            let mut p = std::ptr::null_mut();
            hr(CoCreateInstance(
                class,
                std::ptr::null_mut(),
                1 | 4,
                iid,
                &mut p,
            ))?;
            Ok(Self(p as _))
        }
    }
    /// # Safety
    /// This must be a live COM object used on its owning apartment.
    pub unsafe fn query(&self, iid: &Guid) -> Result<Self> {
        unsafe {
            let f: unsafe extern "system" fn(
                *mut *mut usize,
                *const Guid,
                *mut *mut c_void,
            ) -> i32 = self.method(0);
            let mut p = std::ptr::null_mut();
            hr(f(self.0, iid, &mut p))?;
            Ok(Self(p as _))
        }
    }
}
impl Drop for Com {
    fn drop(&mut self) {
        unsafe {
            let release: unsafe extern "system" fn(*mut *mut usize) -> u32 = self.method(2);
            release(self.0);
        }
    }
}
pub struct Apartment(bool);
impl Apartment {
    pub fn new() -> Result<Self> {
        Self::with_model(2) // COINIT_APARTMENTTHREADED
    }
    pub fn multithreaded() -> Result<Self> {
        Self::with_model(0) // COINIT_MULTITHREADED
    }
    fn with_model(model: u32) -> Result<Self> {
        unsafe {
            let code = CoInitializeEx(std::ptr::null(), model);
            if code as u32 == 0x80010106 {
                return Ok(Self(false));
            }
            hr(code)?;
            Ok(Self(true))
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() }
        }
    }
}
#[repr(C)]
#[derive(Default, Clone, Copy)]
pub struct FileTime {
    pub low: u32,
    pub high: u32,
}
impl FileTime {
    pub fn ticks(self) -> u64 {
        ((self.high as u64) << 32) | self.low as u64
    }
}
#[link(name = "kernel32")]
unsafe extern "system" {
    pub fn CloseHandle(handle: Handle) -> i32;
    pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    pub fn GetProcessTimes(
        process: Handle,
        creation: *mut FileTime,
        exit: *mut FileTime,
        kernel: *mut FileTime,
        user: *mut FileTime,
    ) -> i32;
    pub fn ReadProcessMemory(
        process: Handle,
        address: *const c_void,
        buffer: *mut c_void,
        size: usize,
        read: *mut usize,
    ) -> i32;
    pub fn QueryFullProcessImageNameW(
        process: Handle,
        flags: u32,
        buffer: *mut u16,
        size: *mut u32,
    ) -> i32;
    pub fn TerminateProcess(process: Handle, code: u32) -> i32;
    pub fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
    pub fn MoveFileExW(source: *const u16, target: *const u16, flags: u32) -> i32;
    pub fn ReplaceFileW(
        target: *const u16,
        source: *const u16,
        backup: *const u16,
        flags: u32,
        exclude: *const c_void,
        reserved: *const c_void,
    ) -> i32;
    pub fn LoadLibraryW(path: *const u16) -> Handle;
    pub fn GetProcAddress(module: Handle, name: *const u8) -> *const c_void;
    pub fn FreeLibrary(module: Handle) -> i32;
    pub fn CreateMutexW(attributes: *const c_void, owner: i32, name: *const u16) -> Handle;
    pub fn OpenMutexW(access: u32, inherit: i32, name: *const u16) -> Handle;
    pub fn ReleaseMutex(handle: Handle) -> i32;
}
#[link(name = "ole32")]
unsafe extern "system" {
    pub fn CoInitializeEx(reserved: *const c_void, kind: u32) -> i32;
    pub fn CoUninitialize();
    pub fn CoCreateInstance(
        class: *const Guid,
        outer: Handle,
        context: u32,
        iid: *const Guid,
        result: *mut *mut c_void,
    ) -> i32;
    pub fn CoTaskMemFree(pointer: *const c_void);
}
