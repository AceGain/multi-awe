use super::ffi::*;
use crate::{
    error::{Error, Result},
    models::{ANTIGRAVITY, CHATGPT, CLAUDE, Installation, ProcessInfo, Profile},
};
use std::{
    ffi::c_void,
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
};
pub fn hidden(exe: &Path) -> Command {
    let mut command = Command::new(exe);
    command
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

fn configure_proxy(command: &mut Command, proxy: Option<&str>) {
    for key in [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
    ] {
        command.env_remove(key);
    }
    if let Some(proxy) = proxy {
        command.arg(format!("--proxy-server={proxy}"));
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
            command.env(key, proxy);
        }
        command.env("NO_PROXY", "localhost,127.0.0.1,::1");
    } else {
        command.arg("--no-proxy-server");
    }
}

pub(crate) fn chatgpt_command(
    program: &Path,
    executable: &Path,
    root: &Path,
    proxy: Option<&str>,
) -> Result<Command> {
    let desktop = root.join("desktop-data");
    let mut command = hidden(program);
    command
        .current_dir(
            executable
                .parent()
                .ok_or_else(|| Error::new("ChatGPT 安装路径无效。"))?,
        )
        .arg("--do-not-de-elevate")
        .arg(format!("--user-data-dir={}", desktop.display()))
        .env("CODEX_HOME", root.join("codex-home"))
        .env("CODEX_ELECTRON_USER_DATA_PATH", desktop);
    configure_proxy(&mut command, proxy);
    Ok(command)
}

pub(crate) fn antigravity_command(
    executable: &Path,
    root: &Path,
    proxy: Option<&str>,
) -> Result<Command> {
    let home = root.join("home");
    let file_login = crate::migration::prepare_antigravity_launch(&home)?;
    let mut command = electron_command(executable, executable)?;
    command
        .arg(format!(
            "--user-data-dir={}",
            root.join("desktop-data").display()
        ))
        .arg("--wsl-distro=")
        // Electron uses the command-line directory, while its local Go backend uses USERPROFILE.
        .env("USERPROFILE", &home)
        .env("HOME", &home);
    if file_login {
        // The official backend selects its refreshable per-home token store
        // for SSH environments. Keep this selector private to this child.
        command.env("SSH_TTY", "multiawe-file-login");
    }
    configure_proxy(&mut command, proxy);
    Ok(command)
}

pub(crate) fn claude_command(
    program: &Path,
    executable: &Path,
    root: &Path,
    proxy: Option<&str>,
) -> Result<Command> {
    let mut command = electron_command(program, executable)?;
    command
        .arg(format!(
            "--user-data-dir={}",
            root.join("desktop-data").display()
        ))
        .env_remove("CLAUDE_USER_DATA_DIR")
        .env("CLAUDE_CONFIG_DIR", root.join("claude-config"));
    configure_proxy(&mut command, proxy);
    Ok(command)
}

pub(crate) fn check_claude_isolation(installation: &Installation) -> Result<()> {
    // MSIX 2.42304.x redirects an explicit user-data-dir to the default account.
    crate::error::require(
        installation.family != super::installation::CLAUDE_FAMILY
            || !installation.version.starts_with("2.42304."),
        "此版本的 Claude Desktop 会忽略独立资料目录，请更新应用后重试。",
    )
}

pub(crate) fn start(
    installation: &Installation,
    exe: &Path,
    data: &Path,
    profile: &Profile,
    proxy: Option<&str>,
    request: Option<&str>,
) -> Result<()> {
    if profile.source == "default" {
        // Explorer activation cannot identify a child for automatic shutdown.
        // Tracked launches use the existing helper, preserving the source context.
        if request.is_none() && profile.proxy.mode == "system" && proxy.is_none() {
            return start_source(installation, &profile.app);
        }
        if !installation.family.is_empty() {
            return launch_packaged(
                installation,
                exe,
                data,
                &profile.id,
                &profile.app,
                true,
                request,
            );
        }
    }
    if profile.app == CHATGPT && profile.source != "default" {
        return launch_packaged(
            installation,
            exe,
            data,
            &profile.id,
            CHATGPT,
            false,
            request,
        )
        .map_err(|e| Error::new(format!("无法启动 ChatGPT 独立实例：{e}")));
    }
    if profile.app == CLAUDE && profile.source != "default" {
        check_claude_isolation(installation)?;
    }
    let mut helper = hidden(exe);
    helper
        .args(["--isolated-launch", "--data-dir"])
        .arg(data)
        .args(["--profile", &profile.id]);
    if let Some(token) = request {
        helper.args(["--maintenance-request", token]);
    }
    helper.spawn()?;
    Ok(())
}

pub(crate) fn start_source(installation: &Installation, app: &str) -> Result<()> {
    if !installation.family.is_empty() {
        return default_app(installation);
    }
    let image = Path::new(&installation.path);
    source_electron_command(image, image, app)?.spawn()?;
    Ok(())
}

pub(crate) fn source_command(
    program: &Path,
    image: &Path,
    app: &str,
    proxy: Option<&str>,
) -> Result<Command> {
    let mut command = source_electron_command(program, image, app)?;
    if app == CHATGPT {
        command.arg("--do-not-de-elevate");
    }
    configure_proxy(&mut command, proxy);
    Ok(command)
}

pub(crate) fn source_electron_command(program: &Path, image: &Path, app: &str) -> Result<Command> {
    use super::paths;

    let mut command = electron_command(program, image)?;
    let home = paths::windows_user_home().ok_or_else(|| Error::new("用户资料路径不可用。"))?;
    command.env("USERPROFILE", &home);
    if app == ANTIGRAVITY {
        if crate::migration::prepare_antigravity_launch(&home)? {
            command.env("SSH_TTY", "multiawe-file-login");
        }
        command.env("HOME", &home);
    } else {
        let data_overrides: &[&str] = match app {
            CHATGPT => &["CODEX_HOME", "CODEX_ELECTRON_USER_DATA_PATH"],
            CLAUDE => &["CLAUDE_CONFIG_DIR", "CLAUDE_USER_DATA_DIR"],
            _ => &[],
        };
        for key in std::iter::once("HOME").chain(data_overrides.iter().copied()) {
            // Match the shell's source settings if the manager inherited private overrides.
            if let Some(value) = paths::shell_env_path(key) {
                command.env(key, value);
            } else {
                command.env_remove(key);
            }
        }
    }
    Ok(command)
}

fn electron_command(program: &Path, image: &Path) -> Result<Command> {
    let mut command = hidden(program);
    command
        .current_dir(
            image
                .parent()
                .ok_or_else(|| Error::new("桌面应用安装路径无效。"))?,
        )
        .env_remove("DEV_URL")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env_remove("ELECTRON_OZONE_PLATFORM_HINT");
    Ok(command)
}

pub(crate) fn run_chatgpt_admin(exe: &Path, data: &Path, id: &str, action: &str) -> Result<()> {
    use windows_sys::Win32::UI::Shell::{
        SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
    };

    let _apartment = Apartment::new()?;
    let verb = wide("runas");
    let executable = wide(exe);
    let user = super::process::current_user_sid()?;
    let data = data.display().to_string();
    let quoted_end = "\\".repeat(data.chars().rev().take_while(|&c| c == '\\').count());
    let parameters = wide(format!(
        "--chatgpt-admin {action} --data-dir \"{data}{quoted_end}\" --profile {id} --user {user}"
    ));
    let mut execute = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC | SEE_MASK_NOCLOSEPROCESS,
        lpVerb: verb.as_ptr(),
        lpFile: executable.as_ptr(),
        lpParameters: parameters.as_ptr(),
        nShow: 0,
        ..Default::default()
    };
    if unsafe { ShellExecuteExW(&mut execute) } == 0 {
        let error = std::io::Error::last_os_error();
        return Err(Error::new(if error.raw_os_error() == Some(1223) {
            "已取消 ChatGPT 的管理员授权。".into()
        } else {
            format!("无法以管理员身份运行 ChatGPT 助手：{error}")
        }));
    }
    let handle = OwnedHandle(execute.hProcess);
    crate::error::require(!handle.0.is_null(), "未能启动 ChatGPT 管理员助手。")
}

struct Module(Handle);
impl Drop for Module {
    fn drop(&mut self) {
        unsafe {
            FreeLibrary(self.0);
        }
    }
}
pub fn packaged(installation: &Installation, exe: &Path, data: &Path, id: &str) -> Result<()> {
    launch_packaged(installation, exe, data, id, CHATGPT, false, None)
}

fn launch_packaged(
    installation: &Installation,
    exe: &Path,
    data: &Path,
    id: &str,
    app: &str,
    source: bool,
    request: Option<&str>,
) -> Result<()> {
    let mut helper = hidden(exe);
    helper
        .args(["--package-launch", "--data-dir"])
        .arg(data)
        .args(["--profile", id]);
    if let Some(token) = request {
        helper.args(["--maintenance-request", token]);
    }
    if app == CHATGPT && super::installation::chatgpt_alias()?.is_some() {
        helper.arg("--chatgpt-use-alias").spawn()?;
        return Ok(());
    }
    if app == CLAUDE && super::installation::claude_alias()?.is_some() {
        helper.arg("--claude-use-alias").spawn()?;
        return Ok(());
    }

    // Older installs and elevated starts cannot use the per-user alias.
    let activation = launch_in_package(installation, exe, data, id, request);
    if let Err(error) = activation {
        // A source launch needs the registered package's original data context.
        if source {
            return Err(error);
        }
        let _ = crate::logging::write(
            data,
            Some(id),
            "chatgptLaunchFallback",
            &format!("MSIX 启动助手不可用，改用已安装的 ChatGPT：{error}"),
        );
        helper.spawn().map_err(|e| {
            Error::new(format!(
                "无法启动 ChatGPT 助手：{e}（MSIX 启动失败：{error}）"
            ))
        })?;
    }
    Ok(())
}

pub(crate) fn launch_in_package(
    installation: &Installation,
    exe: &Path,
    data: &Path,
    id: &str,
    request: Option<&str>,
) -> Result<()> {
    let extra = request
        .map(|token| format!(" --maintenance-request {token}"))
        .unwrap_or_default();
    packaged_helper(
        installation,
        exe,
        &format!(
            "--package-launch --data-dir \"{}\" --profile {id}{extra}",
            data.display()
        ),
    )
}

pub(crate) fn reopen(
    installation: &Installation,
    exe: &Path,
    data: &Path,
    id: &str,
    target: &ProcessInfo,
    codex_link: Option<&str>,
) -> Result<()> {
    let pid = target.pid.to_string();
    let created = &target.created_at;
    let mut helper = hidden(exe);
    helper
        .args(["--package-reopen", "--data-dir"])
        .arg(data)
        .args(["--profile", id, "--pid", &pid, "--created", created]);
    if let Some(link) = codex_link {
        helper.args(["--codex-link", link]);
    }
    // Reopen in the same package context as the running instance. Existing
    // profiles may still be running a process from a breakaway or direct launch.
    if installation.family == super::installation::FAMILY
        && super::process::has_package_identity(target.pid)?
    {
        if super::installation::chatgpt_alias()?.is_some() {
            helper.arg("--chatgpt-use-alias");
        } else {
            let link_argument = codex_link
                .map(|link| format!(" --codex-link {link}"))
                .unwrap_or_default();
            return packaged_helper(
                installation,
                exe,
                &format!(
                    "--package-reopen --data-dir \"{}\" --profile {id} --pid {pid} --created {created}{link_argument}",
                    data.display()
                ),
            );
        }
    }
    helper.spawn()?;
    Ok(())
}

// Compatibility path for installations without a usable AppExecutionAlias.
fn packaged_helper(installation: &Installation, exe: &Path, arguments: &str) -> Result<()> {
    let _apartment = Apartment::new()?;
    unsafe {
        let class = Guid::new(
            0x168eb462,
            0x775f,
            0x42ae,
            [0x91, 0x11, 0xd7, 0x14, 0xb2, 0x30, 0x6c, 0x2e],
        );
        let iid = Guid::new(
            0xf158268a,
            0xd5a5,
            0x45ce,
            [0x99, 0xcf, 0, 0xd6, 0xc3, 0xf3, 0xfc, 0x0a],
        );
        let dll = std::path::PathBuf::from(
            std::env::var_os("SystemRoot").ok_or_else(|| Error::new("Windows 目录不可用。"))?,
        )
        .join("System32/twinui.appcore.dll");
        let module = Module(LoadLibraryW(wide(dll).as_ptr()));
        if module.0.is_null() {
            return Err(os_error("加载 MSIX 启动接口失败"));
        }
        let entry = GetProcAddress(module.0, c"DllGetClassObject".as_ptr() as _);
        if entry.is_null() {
            return Err(Error::new("MSIX 启动接口不可用。"));
        }
        let get: unsafe extern "system" fn(*const Guid, *const Guid, *mut *mut c_void) -> i32 =
            std::mem::transmute(entry);
        let mut factory = std::ptr::null_mut();
        hr(get(
            &class,
            &Guid::new(1, 0, 0, [0xc0, 0, 0, 0, 0, 0, 0, 0x46]),
            &mut factory,
        ))
        .map_err(|e| Error::new(format!("获取 MSIX 启动类工厂失败：{e}")))?;
        let factory = Com(factory as _);
        let create: unsafe extern "system" fn(
            *mut *mut usize,
            *mut c_void,
            *const Guid,
            *mut *mut c_void,
        ) -> i32 = factory.method(3);
        let mut activator = std::ptr::null_mut();
        hr(create(
            factory.0,
            std::ptr::null_mut(),
            &iid,
            &mut activator,
        ))
        .map_err(|e| Error::new(format!("创建 MSIX 启动接口失败：{e}")))?;
        let activator = Com(activator as _);
        let activate: unsafe extern "system" fn(
            *mut *mut usize,
            *const u16,
            *const u16,
            *const u16,
            u32,
            u32,
            *mut Handle,
        ) -> i32 = activator.method(4);
        let aumid = wide(package_aumid(installation));
        let program = wide(exe);
        let args = wide(arguments);
        let mut process = std::ptr::null_mut();
        // Keep the app in its registered MSIX context for its data and updater.
        const DAXAO_NONPACKAGED_EXE_PROCESS_TREE: u32 = 4;
        const DAXAO_NO_ERROR_UI: u32 = 8;
        const DAXAO_CHECK_FOR_APPINSTALLER_UPDATES: u32 = 16;
        const DAXAO_CENTENNIAL_PROCESS: u32 = 32;
        let status = activate(
            activator.0,
            aumid.as_ptr(),
            program.as_ptr(),
            args.as_ptr(),
            DAXAO_NONPACKAGED_EXE_PROCESS_TREE
                | DAXAO_NO_ERROR_UI
                | DAXAO_CHECK_FOR_APPINSTALLER_UPDATES
                | DAXAO_CENTENNIAL_PROCESS,
            0,
            &mut process,
        );
        let _handle = OwnedHandle(process);
        hr(status).map_err(|e| Error::new(format!("激活 MSIX 启动助手失败：{e}")))
    }
}
fn package_aumid(installation: &Installation) -> String {
    let app_id = if installation.family == super::installation::CLAUDE_FAMILY {
        "Claude"
    } else {
        "App"
    };
    format!("{}!{app_id}", installation.family)
}

pub fn default_app(installation: &Installation) -> Result<()> {
    Command::new("explorer.exe")
        .arg(format!("shell:AppsFolder\\{}", package_aumid(installation)))
        .spawn()?;
    Ok(())
}
pub fn appearance(exe: &Path, data: &Path, id: &str, pid: u32, created: &str) -> Result<()> {
    hidden(exe)
        .args(["--appearance-helper", "--data-dir"])
        .arg(data)
        .args([
            "--profile",
            id,
            "--pid",
            &pid.to_string(),
            "--created",
            created,
        ])
        .spawn()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_commands_set_proxy_without_isolating_app_data() {
        use std::ffi::OsStr;

        let proxy = "http://127.0.0.1:7890";
        for (app, executable) in [
            (CHATGPT, r"C:\Apps\ChatGPT.exe"),
            (CLAUDE, r"C:\Apps\Claude.exe"),
            (ANTIGRAVITY, r"C:\Apps\Antigravity.exe"),
        ] {
            let executable = Path::new(executable);
            for address in [Some(proxy), None] {
                let command = source_command(executable, executable, app, address).unwrap();
                let args: Vec<_> = command.get_args().collect();
                assert!(
                    !args
                        .iter()
                        .any(|arg| arg.to_string_lossy().starts_with("--user-data-dir"))
                );
                assert!(args.contains(&OsStr::new(if address.is_some() {
                    "--proxy-server=http://127.0.0.1:7890"
                } else {
                    "--no-proxy-server"
                })));
                let env: std::collections::HashMap<_, _> = command.get_envs().collect();
                for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
                    let value = env
                        .iter()
                        .find_map(|(name, value)| name.eq_ignore_ascii_case(key).then_some(*value));
                    assert_eq!(value, Some(address.map(OsStr::new)));
                }
                assert_eq!(
                    env[OsStr::new("USERPROFILE")],
                    super::super::paths::windows_user_home()
                        .as_deref()
                        .map(Path::as_os_str)
                );
            }
        }
    }

    #[test]
    fn claude_separates_desktop_and_code_data_for_alias_and_image() {
        let executable = Path::new(r"C:\Program Files\WindowsApps\Claude\app\Claude.exe");
        let alias = Path::new(r"C:\Aliases\claude-desktop.exe");
        let root = Path::new(r"C:\实例资料\Claude A");
        for program in [alias, executable] {
            let command =
                claude_command(program, executable, root, Some("http://localhost:8080")).unwrap();
            assert_eq!(command.get_program(), program.as_os_str());
            assert_eq!(command.get_current_dir(), executable.parent());
            let args = command.get_args().collect::<Vec<_>>();
            assert_eq!(
                args,
                [
                    r"--user-data-dir=C:\实例资料\Claude A\desktop-data",
                    "--proxy-server=http://localhost:8080"
                ]
            );
            let env: std::collections::HashMap<_, _> = command.get_envs().collect();
            assert_eq!(
                env[std::ffi::OsStr::new("CLAUDE_CONFIG_DIR")],
                Some(std::ffi::OsStr::new(r"C:\实例资料\Claude A\claude-config"))
            );
            assert!(!env.contains_key(std::ffi::OsStr::new("CODEX_HOME")));
        }
    }

    #[test]
    fn only_known_claude_msix_regression_is_blocked() {
        let mut installed = Installation {
            version: "2.42304.2.0".into(),
            path: "Claude.exe".into(),
            family: super::super::installation::CLAUDE_FAMILY.into(),
        };
        assert!(check_claude_isolation(&installed).is_err());
        for version in ["2.37337.1.0", "3.1623.0.0", "6.28899.6.0"] {
            installed.version = version.into();
            assert!(check_claude_isolation(&installed).is_ok());
        }
        installed.family.clear();
        installed.version = "2.42304.2".into();
        assert!(check_claude_isolation(&installed).is_ok());
    }

    #[test]
    fn chatgpt_alias_and_image_launches_use_the_same_isolation_settings() {
        let executable = Path::new(r"C:\Program Files\WindowsApps\OpenAI.Codex\app\ChatGPT.exe");
        let alias = Path::new(r"C:\Aliases\chatgpt-desktop.exe");
        let root = Path::new(r"C:\实例资料\GPT D");
        let proxy = "http://127.0.0.1:8080";
        for program in [alias, executable] {
            let command = chatgpt_command(program, executable, root, Some(proxy)).unwrap();
            assert_eq!(command.get_program(), program.as_os_str());
            assert_eq!(command.get_current_dir(), executable.parent());
            let args = command.get_args().collect::<Vec<_>>();
            assert_eq!(
                args,
                [
                    "--do-not-de-elevate",
                    r"--user-data-dir=C:\实例资料\GPT D\desktop-data",
                    "--proxy-server=http://127.0.0.1:8080",
                ]
            );
            let env = command
                .get_envs()
                .collect::<std::collections::HashMap<_, _>>();
            for (name, value) in [
                ("CODEX_HOME", r"C:\实例资料\GPT D\codex-home"),
                (
                    "CODEX_ELECTRON_USER_DATA_PATH",
                    r"C:\实例资料\GPT D\desktop-data",
                ),
                ("HTTPS_PROXY", proxy),
            ] {
                assert_eq!(
                    env.get(std::ffi::OsStr::new(name)),
                    Some(&Some(std::ffi::OsStr::new(value)))
                );
            }
        }
    }
}
