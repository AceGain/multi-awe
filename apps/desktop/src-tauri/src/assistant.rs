use multi_awe_engine::{error::Error, platform::windows::launcher};
use std::{
    fs,
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, Stdio},
    sync::{Mutex, mpsc},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const READY_PREFIX: &str = "MULTIAWE_ASSISTANT_READY http://127.0.0.1:";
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

fn start(app: &AppHandle) -> Result<RunningServer, Error> {
    let (node, script) = entry(app)?;
    if !script.is_file() {
        return Err(Error::new("缺少助手服务。请重新构建或安装 MultiAWE。"));
    }
    let data = app
        .path()
        .app_data_dir()
        .map_err(|error| Error::new(error.to_string()))?
        .join("assistant");
    fs::create_dir_all(&data)?;

    let token = Uuid::new_v4().to_string();
    let child = launcher::hidden(&node)
        .arg(script)
        .current_dir(data)
        .env("MULTIAWE_ASSISTANT_TOKEN", &token)
        .env("MULTIAWE_ASSISTANT_MANAGED", "1")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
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
