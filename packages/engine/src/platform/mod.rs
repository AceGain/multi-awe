#[cfg(windows)]
pub mod windows;
#[cfg(not(windows))]
compile_error!("MultiAWE engine currently supports Windows only");
