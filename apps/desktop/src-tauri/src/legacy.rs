//! Preserve old shortcut targets while running the renamed application.
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

fn main() {
    let result = (|| -> std::io::Result<()> {
        let exe = std::env::current_exe()?;
        let target = exe.with_file_name(if cfg!(windows) {
            "multi-awe.exe"
        } else {
            "multi-awe"
        });
        let mut command = std::process::Command::new(target);
        command.args(std::env::args_os().skip(1));
        command
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        command.spawn()?;
        Ok(())
    })();
    if result.is_err() {
        std::process::exit(1);
    }
}
