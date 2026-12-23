//! Same user/session IPC. Clients also check the server executable before sending arguments.
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, Result},
    os::windows::{ffi::OsStringExt, io::AsRawHandle},
    path::PathBuf,
    ptr::null_mut,
};
use tokio::net::windows::named_pipe::{
    ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, LocalFree},
    Security::{Authorization::*, *},
    System::{Pipes::*, RemoteDesktop::ProcessIdToSessionId, Threading::*},
};

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
fn check(n: i32) -> Result<()> {
    if n == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn identity(pid: u32) -> Result<(String, u32, PathBuf)> {
    // Keep the process and token alive while reading their owned buffers.
    unsafe {
        let process = Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid));
        if process.0.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut session = 0;
        check(ProcessIdToSessionId(pid, &mut session))?;
        let mut token = null_mut();
        check(OpenProcessToken(process.0, TOKEN_QUERY, &mut token))?;
        let token = Handle(token);
        let mut data = [0usize; 128];
        let mut len = 0;
        check(GetTokenInformation(
            token.0,
            TokenUser,
            data.as_mut_ptr().cast(),
            size_of_val(&data) as u32,
            &mut len,
        ))?;
        let user = &*data.as_ptr().cast::<TOKEN_USER>();
        let mut text = null_mut();
        check(ConvertSidToStringSidW(user.User.Sid, &mut text))?;
        let mut count = 0;
        while *text.add(count) != 0 {
            count += 1;
        }
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, count));
        LocalFree(text.cast());
        let mut image = vec![0u16; 32768];
        let mut size = image.len() as u32;
        check(QueryFullProcessImageNameW(
            process.0,
            0,
            image.as_mut_ptr(),
            &mut size,
        ))?;
        let path = std::ffi::OsString::from_wide(&image[..size as usize]);
        Ok((sid, session, PathBuf::from(path)))
    }
}

pub struct Endpoint {
    name: String,
    sid: String,
    session: u32,
    pub manager: PathBuf,
}
impl Endpoint {
    /// A long-lived manager must never retain a caller's redirected stdout
    /// handle. Null standard streams alone do not prevent Windows inheritance.
    pub fn start_manager(&self) -> Result<()> {
        use std::os::windows::ffi::OsStrExt;
        let exe: Vec<_> = self.manager.as_os_str().encode_wide().chain([0]).collect();
        let mut line: Vec<u16> = std::iter::once(b'"' as u16)
            .chain(self.manager.as_os_str().encode_wide())
            .chain("\" --cli-background\0".encode_utf16())
            .collect();
        let startup = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            ..Default::default()
        };
        let mut child = PROCESS_INFORMATION::default();
        // Both UTF-16 buffers live through the call. The executable is fixed
        // by the installed location. No user arguments enter this command line.
        unsafe {
            check(CreateProcessW(
                exe.as_ptr(),
                line.as_mut_ptr(),
                null_mut(),
                null_mut(),
                0,
                CREATE_NO_WINDOW,
                null_mut(),
                std::ptr::null(),
                &startup,
                &mut child,
            ))?;
            CloseHandle(child.hProcess);
            CloseHandle(child.hThread);
        }
        Ok(())
    }

    pub fn local() -> Result<Self> {
        let (sid, session, image) = identity(std::process::id())?;
        let mut dir = image.parent().ok_or(io::ErrorKind::NotFound)?;
        if dir.file_name().is_some_and(|x| x == "cli") {
            dir = dir.parent().ok_or(io::ErrorKind::NotFound)?
        }
        let manager = dir.join("multi-awe.exe").canonicalize()?;
        let mut hash = DefaultHasher::new();
        manager.hash(&mut hash);
        let name = format!(r"\\.\pipe\MultiAWE-v1-{sid}-{session}-{:x}", hash.finish());
        Ok(Self {
            name,
            sid,
            session,
            manager,
        })
    }
    pub fn listen(&self, first: bool) -> Result<NamedPipeServer> {
        let sddl: Vec<u16> = format!("D:P(A;;GA;;;{})\0", self.sid)
            .encode_utf16()
            .collect();
        // Tokio copies the attributes into CreateNamedPipe before this returns.
        unsafe {
            let mut descriptor = null_mut();
            check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut descriptor,
                null_mut(),
            ))?;
            let mut attr = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            };
            let pipe = ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(
                    &self.name,
                    (&mut attr as *mut SECURITY_ATTRIBUTES).cast(),
                );
            LocalFree(descriptor);
            pipe
        }
    }
    fn verify(&self, pid: u32, server: bool) -> Result<()> {
        let (sid, session, image) = identity(pid)?;
        if sid != self.sid
            || session != self.session
            || server && image.canonicalize()? != self.manager
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(())
    }
    pub fn verify_client(&self, pipe: &NamedPipeServer) -> Result<()> {
        let mut pid = 0;
        unsafe { check(GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid))? }
        self.verify(pid, false)
    }
    pub fn connect(&self) -> Result<NamedPipeClient> {
        let pipe = ClientOptions::new()
            .security_qos_flags(0x10000)
            .open(&self.name)?;
        let mut pid = 0;
        unsafe { check(GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid))? }
        self.verify(pid, true)?;
        Ok(pipe)
    }
}
