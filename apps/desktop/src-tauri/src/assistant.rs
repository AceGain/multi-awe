use crate::AppState;
use multi_awe_engine::{
    error::Error,
    platform::windows::{launcher, paths},
    storage::{Storage, read_json, write_json},
};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Mutex, mpsc},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;
use zeroize::Zeroizing;

const READY_PREFIX: &str = "MULTIAWE_ASSISTANT_READY http://127.0.0.1:";
const PROVIDER_RESULT_PREFIX: &str = "MULTIAWE_PROVIDER_RESULT ";
const START_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Clone, serde::Serialize)]
pub(crate) struct AssistantEndpoint {
    url: String,
    token: String,
}

struct RunningServer {
    child: Child,
    endpoint: AssistantEndpoint,
}

impl Drop for RunningServer {
    fn drop(&mut self) {
        // EOF lets Mastra stop this sidecar's background processes before exit.
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(40)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub(crate) struct AssistantServer(Mutex<Option<RunningServer>>);

impl AssistantServer {
    fn endpoint(&self, app: &AppHandle) -> Result<AssistantEndpoint, Error> {
        let mut server = self
            .0
            .lock()
            .map_err(|_| Error::new("助手服务状态不可用。"))?;
        if let Some(running) = server.as_mut()
            && matches!(running.child.try_wait(), Ok(None))
        {
            return Ok(running.endpoint.clone());
        }
        *server = None;
        let running = start(app)?;
        let endpoint = running.endpoint.clone();
        *server = Some(running);
        Ok(endpoint)
    }

    pub(crate) fn stop(&self) {
        // The managed server also exits on stdin EOF if the manager exits during startup.
        if let Ok(mut server) = self.0.try_lock() {
            *server = None;
        }
    }
}

#[tauri::command]
pub(crate) async fn assistant_endpoint(app: AppHandle) -> Result<AssistantEndpoint, Error> {
    tauri::async_runtime::spawn_blocking(move || app.state::<AssistantServer>().endpoint(&app))
        .await
        .map_err(|error| Error::new(error.to_string()))?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProviderRequest {
    Models,
    Test,
}

#[tauri::command]
pub(crate) async fn assistant_provider_request(
    app: AppHandle,
    kind: ProviderRequest,
    request: serde_json::Value,
) -> Result<serde_json::Value, Error> {
    tauri::async_runtime::spawn_blocking(move || {
        let input = Zeroizing::new(serde_json::to_vec(&request).map_err(Error::from)?);
        if input.len() > 16_384 {
            return Err(Error::new("供应商配置超出请求长度限制。"));
        }
        let operation = match kind {
            ProviderRequest::Models => "models",
            ProviderRequest::Test => "test",
        };
        // Pass credentials through stdin so they never appear in process arguments.
        let mut child = assistant_command(&app)?
            .args(["--provider-request", operation])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| Error::new(format!("无法执行供应商请求：{error}")))?;
        let written = child.stdin.take().map(|mut stdin| stdin.write_all(&input));
        let output = child.wait_with_output()?;
        let invalid = || Error::new("供应商请求未完成，请重试。");
        if !output.status.success() || !matches!(written, Some(Ok(()))) {
            return Err(invalid());
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let result = stdout
            .lines()
            .rev()
            .find_map(|line| line.strip_prefix(PROVIDER_RESULT_PREFIX))
            .ok_or_else(invalid)?;
        let value: serde_json::Value = serde_json::from_str(result).map_err(|_| invalid())?;
        if let Some(error) = value.get("error").and_then(serde_json::Value::as_str) {
            return Err(Error::new(error));
        }
        Ok(value)
    })
    .await
    .map_err(|error| Error::new(error.to_string()))?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AssistantWorkspaceSettings {
    directory: Option<PathBuf>,
    default_directory: PathBuf,
}

fn workspace_settings_path(storage: &Storage) -> PathBuf {
    storage
        .data
        .join("assistant")
        .join("workspace-directory.json")
}

fn default_workspace_directory(storage: &Storage) -> PathBuf {
    let profile_root = storage
        .read()
        .map(|config| PathBuf::from(config.settings.default_root))
        .unwrap_or_else(|_| storage.default_profile_root());
    profile_root.parent().unwrap_or(&profile_root).join("Agent")
}

fn read_workspace_settings(storage: &Storage) -> Result<AssistantWorkspaceSettings, Error> {
    let path = workspace_settings_path(storage);
    let directory: Option<PathBuf> = if path.try_exists()? {
        read_json(&path).map_err(|error| Error::new(format!("无法读取助手目录设置：{error}")))?
    } else {
        None
    };
    Ok(AssistantWorkspaceSettings {
        directory: directory.as_deref().map(paths::real).transpose()?,
        default_directory: default_workspace_directory(storage),
    })
}

fn write_workspace_settings(
    storage: &Storage,
    directory: Option<&str>,
) -> Result<AssistantWorkspaceSettings, Error> {
    let directory = directory
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| paths::real(Path::new(value)))
        .transpose()?;
    write_json(&workspace_settings_path(storage), &directory, None)
        .map_err(|error| Error::new(format!("无法保存助手目录设置：{error}")))?;
    Ok(AssistantWorkspaceSettings {
        directory,
        default_directory: default_workspace_directory(storage),
    })
}

#[tauri::command]
pub(crate) async fn assistant_workspace_settings(
    app: AppHandle,
) -> Result<AssistantWorkspaceSettings, Error> {
    tauri::async_runtime::spawn_blocking(move || {
        read_workspace_settings(&app.state::<AppState>().engine.storage)
    })
    .await
    .map_err(|error| Error::new(error.to_string()))?
}

#[tauri::command]
pub(crate) async fn assistant_workspace_save(
    app: AppHandle,
    directory: Option<String>,
) -> Result<AssistantWorkspaceSettings, Error> {
    tauri::async_runtime::spawn_blocking(move || {
        write_workspace_settings(
            &app.state::<AppState>().engine.storage,
            directory.as_deref(),
        )
    })
    .await
    .map_err(|error| Error::new(error.to_string()))?
}

#[cfg(feature = "custom-protocol")]
fn entry(app: &AppHandle) -> Result<(PathBuf, PathBuf), Error> {
    let resources = app
        .path()
        .resolve("assistant-runtime", tauri::path::BaseDirectory::Resource)
        .map_err(|error| Error::new(error.to_string()))?;
    Ok((
        resources.join("node.exe"),
        resources.join("server").join("dist").join("index.mjs"),
    ))
}

#[cfg(not(feature = "custom-protocol"))]
fn entry(_app: &AppHandle) -> Result<(PathBuf, PathBuf), Error> {
    Ok((
        PathBuf::from("node.exe"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../agent/dist/index.mjs"),
    ))
}

fn assistant_command(app: &AppHandle) -> Result<Command, Error> {
    let (node, script) = entry(app)?;
    if !script.is_file() {
        return Err(Error::new("缺少助手运行组件。请重新构建或安装 MultiAWE。"));
    }
    let mut command = launcher::hidden(&node);
    command
        .arg(script)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH");
    Ok(command)
}

fn start(app: &AppHandle) -> Result<RunningServer, Error> {
    let mut command = assistant_command(app)?;
    let state = app.state::<AppState>();
    let storage = &state.engine.storage;
    let data = storage.data.join("assistant");
    fs::create_dir_all(&data)?;
    let settings = read_workspace_settings(storage)?;
    let workspace = settings.directory.unwrap_or(settings.default_directory);

    let token = Uuid::new_v4().to_string();
    let child = command
        .current_dir(data)
        .env("MULTIAWE_ASSISTANT_TOKEN", &token)
        .env("MULTIAWE_ASSISTANT_MANAGED", "1")
        .env("MULTIAWE_ASSISTANT_WORKSPACE", workspace)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|error| Error::new(format!("无法启动助手服务：{error}")))?;
    let mut running = RunningServer {
        child,
        endpoint: AssistantEndpoint {
            url: String::new(),
            token,
        },
    };
    let stdout = running
        .child
        .stdout
        .take()
        .ok_or_else(|| Error::new("无法读取助手服务地址。"))?;
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut ready = Some(tx);
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(port) = ready_port(&line)
                && let Some(tx) = ready.take()
            {
                let _ = tx.send(port);
            }
        }
    });
    let port = rx.recv_timeout(START_TIMEOUT).map_err(|error| {
        Error::new(match error {
            mpsc::RecvTimeoutError::Timeout => "助手服务启动超时，请重试。",
            mpsc::RecvTimeoutError::Disconnected => "助手服务未能启动，请检查安装后重试。",
        })
    })?;
    running.endpoint.url = format!("http://127.0.0.1:{port}");
    Ok(running)
}

fn ready_port(line: &str) -> Option<u16> {
    let port = line.strip_prefix(READY_PREFIX)?.parse::<u16>().ok()?;
    (port != 0).then_some(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_directory_can_be_saved_and_restored_to_the_profile_default() {
        let data = std::env::temp_dir().join(format!("multi-awe-workspace-{}", Uuid::new_v4()));
        let storage = Storage::new(data.clone()).unwrap();
        let mut config = storage.read().unwrap();
        let profile_parent = data.join("MultiGPT");
        config.settings.default_root = profile_parent.join("Profiles").to_str().unwrap().into();
        storage.save(&mut config).unwrap();
        let default_directory = profile_parent.join("Agent");
        let settings = read_workspace_settings(&storage).unwrap();
        assert_eq!(settings.directory, None);
        assert_eq!(settings.default_directory, default_directory);

        let custom = paths::real(&data).unwrap().join("自定义 助手");
        write_workspace_settings(&storage, custom.to_str()).unwrap();
        assert!(write_workspace_settings(&storage, Some("relative/dir")).is_err());
        let settings = read_workspace_settings(&storage).unwrap();
        assert_eq!(settings.directory, Some(custom));

        write_workspace_settings(&storage, None).unwrap();
        let settings = read_workspace_settings(&storage).unwrap();
        assert_eq!(settings.directory, None);
        assert_eq!(settings.default_directory, default_directory);
        fs::remove_dir_all(data).unwrap();
    }
}
