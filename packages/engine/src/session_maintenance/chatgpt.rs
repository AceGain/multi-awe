use crate::{
    error::{Error, Result},
    models::{Installation, MaintenanceStatus},
    platform::windows::{installation::FAMILY, launcher},
};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(40);
const MAX_FRAME: u64 = 256 * 1024;
type Outcome = (MaintenanceStatus, String);

pub(super) fn request_refresh(
    installation: &Installation,
    codex_home: &Path,
    proxy: Option<&str>,
) -> Result<Outcome> {
    let Some(cli) = account_cli(installation) else {
        return Ok((
            MaintenanceStatus::Unsupported,
            "当前 ChatGPT 安装未提供本地账号服务，请更新桌面应用。".into(),
        ));
    };
    request_account(&cli, codex_home, proxy, run_protocol)
}

fn account_cli(installation: &Installation) -> Option<PathBuf> {
    let cli = Path::new(&installation.path)
        .parent()?
        .join("resources/codex.exe");
    (installation.family == FAMILY && cli.is_file()).then_some(cli)
}

pub(crate) fn read_account_id(installation: &Installation, codex_home: &Path) -> Result<String> {
    let cli = account_cli(installation).ok_or_else(|| {
        Error::new("当前 ChatGPT 安装未提供本地账号服务，请更新桌面应用。")
            .with_message_key("migration.loginAccountServiceUnavailable")
    })?;
    // Account identity comes from the local copy. Prevent proxy-aware background
    // requests from reusing the imported session while inspecting it.
    request_account(&cli, codex_home, Some("http://127.0.0.1:0"), read_account)
}

fn request_account<T: Send + 'static>(
    cli: &Path,
    codex_home: &Path,
    proxy: Option<&str>,
    protocol: impl FnOnce(ChildStdin, BufReader<ChildStdout>) -> Result<T> + Send + 'static,
) -> Result<T> {
    if !codex_home.is_absolute() || !codex_home.is_dir() {
        return Err(Error::new("ChatGPT 资料目录不可用，请检查实例的资料位置。"));
    }
    let mut command = launcher::hidden(cli);
    command
        .arg("app-server")
        .current_dir(cli.parent().expect("account service resources"))
        .env("CODEX_HOME", codex_home)
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .env_remove("CODEX_ACCESS_TOKEN")
        .env_remove("CODEX_REFRESH_TOKEN_URL_OVERRIDE")
        .env_remove("CODEX_SQLITE_HOME")
        .env_remove("RUST_LOG")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
        if let Some(address) = proxy {
            command.env(key, address);
        } else {
            command.env_remove(key);
        }
    }
    command.env(
        "NO_PROXY",
        if proxy.is_some() {
            "localhost,127.0.0.1,::1"
        } else {
            "*"
        },
    );
    let mut child = command
        .spawn()
        .map_err(|_| Error::new("无法启动 ChatGPT 自带的本地账号服务。"))?;
    let input = child.stdin.take().expect("piped stdin");
    let output = child.stdout.take().expect("piped stdout");
    let (send, receive) = mpsc::sync_channel(1);
    let worker = thread::Builder::new()
        .name("chatgpt-account-rpc".into())
        .spawn(move || {
            let result = protocol(input, BufReader::new(output));
            let _ = send.send(result);
        });
    let result = match worker {
        Err(_) => Err(Error::new("无法启动本地账号服务通信。")),
        Ok(_) => receive.recv_timeout(REQUEST_TIMEOUT).unwrap_or_else(|err| {
            Err(Error::new(match err {
                mpsc::RecvTimeoutError::Timeout => {
                    "ChatGPT 账号服务在 40 秒内没有响应，请检查网络和代理后重试。"
                }
                mpsc::RecvTimeoutError::Disconnected => "与 ChatGPT 账号服务的通信意外中断。",
            }))
        }),
    };
    // Closing stdin requests normal stdio shutdown. Never leave a hidden account
    // server running against the profile after this operation returns.
    if !wait_for_exit(&mut child, Duration::from_secs(1)) {
        let _ = child.kill();
        if !wait_for_exit(&mut child, Duration::from_secs(1)) {
            return Err(Error::new("无法确认本次启动的 ChatGPT 账号服务已停止。"));
        }
    }
    result
}

fn wait_for_exit(child: &mut Child, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(40)),
            _ => return false,
        }
    }
}

struct Protocol<W, R> {
    input: W,
    output: R,
    next_id: u64,
}

impl<W: Write, R: BufRead> Protocol<W, R> {
    fn initialize(input: W, output: R) -> Result<Self> {
        let mut rpc = Self {
            input,
            output,
            next_id: 0,
        };
        rpc.request("initialize", json!({"clientInfo":{"name":"multi_awe","title":"MultiAWE","version":env!("CARGO_PKG_VERSION")}}))?
            .ok_or_else(protocol_error)?;
        rpc.send(&json!({"method":"initialized"}))?;
        Ok(rpc)
    }

    fn send(&mut self, message: &Value) -> Result<()> {
        serde_json::to_writer(&mut self.input, message).map_err(|_| protocol_error())?;
        self.input
            .write_all(b"\n")
            .and_then(|()| self.input.flush())
            .map_err(|_| protocol_error())
    }

    // None means method-not-found. Server error text and returned account details
    // are never included in the maintenance result or written to the manager log.
    fn request(&mut self, method: &str, params: Value) -> Result<Option<Value>> {
        self.next_id += 1;
        self.send(&json!({"id": self.next_id, "method":method, "params":params}))?;
        let mut frame = Vec::new();
        loop {
            frame.clear();
            self.output
                .by_ref()
                .take(MAX_FRAME)
                .read_until(b'\n', &mut frame)
                .map_err(|_| protocol_error())?;
            if frame.last() != Some(&b'\n') {
                return Err(protocol_error());
            }
            let reply: Value = serde_json::from_slice(&frame).map_err(|_| protocol_error())?;
            if reply.get("method").is_some() {
                if let Some(id) = reply.get("id") {
                    self.send(&json!({"id":id,"error":{"code":-32601,"message":"Unsupported client method"}}))?;
                }
                continue;
            }
            if reply["id"].as_u64() != Some(self.next_id) {
                continue;
            }
            if reply["error"]["code"].as_i64() == Some(-32601) {
                return Ok(None);
            }
            if reply.get("error").is_some() {
                return Err(Error::new(
                    "ChatGPT 账号请求失败，请检查网络、代理和实例内的登录状态后重试。",
                ));
            }
            return reply
                .get("result")
                .filter(|result| result.is_object())
                .cloned()
                .map(Some)
                .ok_or_else(protocol_error);
        }
    }
}

fn protocol_error() -> Error {
    Error::new("ChatGPT 本地账号服务响应无效或已退出，请更新应用后重试。")
}

fn needs_login() -> Outcome {
    (
        MaintenanceStatus::NeedsLogin,
        "请打开此 ChatGPT 实例并登录，再进行会话维护。".into(),
    )
}

fn unsupported() -> Outcome {
    (
        MaintenanceStatus::Unsupported,
        "此登录方式或客户端版本不支持托管 ChatGPT 会话续期。".into(),
    )
}

fn run_protocol(input: impl Write, output: impl BufRead) -> Result<Outcome> {
    let mut rpc = Protocol::initialize(input, output)?;
    // account/read represents PAT and externally supplied tokens as an account too.
    // The auth-mode discriminator lets us request rotation only for managed ChatGPT.
    let Some(auth) = rpc.request(
        "getAuthStatus",
        json!({"includeToken":false,"refreshToken":false}),
    )?
    else {
        return Ok(unsupported());
    };
    match auth.get("authMethod") {
        Some(Value::String(mode)) if mode == "chatgpt" => {}
        Some(Value::Null) if auth["requiresOpenaiAuth"] == true => {
            let Some(account) = rpc.request("account/read", json!({"refreshToken":false}))? else {
                return Ok(unsupported());
            };
            return match account.get("account") {
                Some(Value::Null) => Ok(needs_login()),
                Some(Value::Object(_)) => {
                    Err(Error::new("ChatGPT 尚未确认当前认证方式，请稍后重试。"))
                }
                _ => Err(protocol_error()),
            };
        }
        Some(Value::String(_) | Value::Null) => return Ok(unsupported()),
        _ => return Err(protocol_error()),
    }
    let Some(refreshed) = rpc.request("account/read", json!({"refreshToken":true}))? else {
        return Ok(unsupported());
    };
    match refreshed.get("account") {
        Some(Value::Null) => return Ok(needs_login()),
        Some(account) if account["type"] == "chatgpt" => {}
        Some(account) if account["type"].is_string() => return Ok(unsupported()),
        _ => return Err(protocol_error()),
    }
    // account/read can return cached identity even after a refresh error. This
    // separate read contacts the authenticated backend without starting a turn.
    match rpc.request(
        "account/rateLimits/read",
        json!({"excludeResetCreditDetails":true}),
    )? {
        Some(limits) if limits["rateLimits"].is_object() => Ok((
            MaintenanceStatus::Verified,
            "已请求续期，并已联网验证当前 ChatGPT 会话可用。".into(),
        )),
        None => Ok((
            MaintenanceStatus::Requested,
            "已请求 ChatGPT 续期；当前客户端未提供联网验证接口。".into(),
        )),
        Some(_) => Err(protocol_error()),
    }
}

fn read_account(input: impl Write, output: impl BufRead) -> Result<String> {
    let mut rpc = Protocol::initialize(input, output)?;
    let unknown_account = || {
        Error::new("无法确认 ChatGPT 账号身份。请更新 ChatGPT，或在原实例登录后重新导出凭证。")
            .with_message_key("migration.loginIdentityUnavailable")
    };
    let status = rpc
        .request(
            "getAuthStatus",
            json!({"includeToken":false,"refreshToken":false}),
        )?
        .ok_or_else(unknown_account)?;
    if status["authMethod"] != "chatgpt" {
        return Err(unknown_account());
    }
    let account = rpc
        .request("account/read", json!({"refreshToken":false}))?
        .ok_or_else(unknown_account)?;
    account["userId"]
        .as_str()
        .filter(|id| !id.trim().is_empty() && account["account"]["type"] == "chatgpt")
        .map(str::to_owned)
        .ok_or_else(unknown_account)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn simulate<T>(
        replies: &[Value],
        operation: impl FnOnce(&mut Vec<u8>, &[u8]) -> Result<T>,
    ) -> (Result<T>, Vec<Value>) {
        let mut stream = Vec::new();
        for reply in replies {
            serde_json::to_writer(&mut stream, reply).unwrap();
            stream.push(b'\n');
        }
        let mut input = Vec::new();
        let result = operation(&mut input, stream.as_slice());
        let requests = serde_json::Deserializer::from_slice(&input)
            .into_iter()
            .collect::<serde_json::Result<_>>()
            .unwrap();
        (result, requests)
    }

    #[test]
    fn verifies_only_after_authenticated_backend_read() {
        let mut replies = vec![
            json!({"id":1,"result":{}}),
            json!({"method":"account/updated","params":{"authMode":"chatgpt"}}),
            json!({"id":2,"result":{"authMethod":"chatgpt","requiresOpenaiAuth":true}}),
            json!({"id":3,"result":{"account":{"type":"chatgpt","email":"private@example.test"}}}),
            json!({"id":4,"result":{"rateLimits":{"limitId":"sensitive-plan"}}}),
        ];
        let (result, requests) = simulate(&replies, |input, output| run_protocol(input, output));
        let (status, message) = result.unwrap();
        assert_eq!(status, MaintenanceStatus::Verified);
        assert!(!message.contains("private") && !message.contains("sensitive-plan"));
        assert_eq!(
            requests[2]["params"],
            json!({"includeToken":false,"refreshToken":false})
        );
        assert_eq!(
            requests[3],
            json!({"id":3,"method":"account/read","params":{"refreshToken":true}})
        );
        assert_eq!(requests[4]["method"], "account/rateLimits/read");
        replies[4] = json!({"id":4,"error":{"code":-32601,"message":"unknown method"}});
        assert_eq!(
            simulate(&replies, |input, output| run_protocol(input, output))
                .0
                .unwrap()
                .0,
            MaintenanceStatus::Requested
        );
        replies[4] = json!({"id":4,"error":{"code":-32603,"message":"sensitive-network-details"}});
        let error = simulate(&replies, |input, output| run_protocol(input, output))
            .0
            .unwrap_err();
        assert!(!error.message.contains("sensitive-network-details"));
        replies[3] = json!({"id":3,"result":{"account":null,"requiresOpenaiAuth":true}});
        let (result, requests) = simulate(&replies, |input, output| run_protocol(input, output));
        assert_eq!(result.unwrap().0, MaintenanceStatus::NeedsLogin);
        assert_eq!(requests.last().unwrap()["method"], "account/read");
    }

    #[test]
    fn distinguishes_signed_out_and_external_auth_without_requesting_refresh() {
        let (result, requests) = simulate(
            &[
                json!({"id":1,"result":{}}),
                json!({"id":2,"result":{"authMethod":null,"requiresOpenaiAuth":true}}),
                json!({"id":3,"result":{"account":null}}),
            ],
            |input, output| run_protocol(input, output),
        );
        assert_eq!(result.unwrap().0, MaintenanceStatus::NeedsLogin);
        assert_eq!(requests.last().unwrap()["params"]["refreshToken"], false);
        for mode in [
            "apikey",
            "chatgptAuthTokens",
            "personalAccessToken",
            "headers",
        ] {
            let (result, requests) = simulate(
                &[
                    json!({"id":1,"result":{}}),
                    json!({"id":2,"result":{"authMethod":mode,"requiresOpenaiAuth":true}}),
                ],
                |input, output| run_protocol(input, output),
            );
            assert_eq!(result.unwrap().0, MaintenanceStatus::Unsupported);
            assert_eq!(requests.len(), 3);
        }
    }

    #[test]
    fn verifies_identity_locally_and_requires_the_chatgpt_user_id() {
        let mut replies = [
            json!({"id":1,"result":{}}),
            json!({"id":2,"result":{"authMethod":"chatgpt"}}),
            json!({"id":3,"result":{"account":{"type":"chatgpt"},"userId":"fixture-user"}}),
        ];
        let (result, requests) = simulate(&replies, |input, output| read_account(input, output));
        assert_eq!(result.unwrap(), "fixture-user");
        assert_eq!(requests.len(), 4);
        assert_eq!(
            requests[2]["params"],
            json!({"includeToken":false,"refreshToken":false})
        );
        assert_eq!(
            requests[3],
            json!({"id":3,"method":"account/read","params":{"refreshToken":false}})
        );

        replies[2] =
            json!({"id":3,"result":{"account":{"type":"chatgpt","email":"test@example.test"}}});
        let error = simulate(&replies, |input, output| read_account(input, output))
            .0
            .unwrap_err();
        assert_eq!(
            error.message_key,
            Some("migration.loginIdentityUnavailable")
        );
    }

    #[test]
    #[ignore = "Starts the installed ChatGPT account server against an empty temporary profile"]
    fn bundled_cli_identifies_signed_out_profile_offline() {
        let installation =
            crate::platform::windows::installation::detect().expect("installed ChatGPT");
        let home = tempfile::tempdir().unwrap();
        std::fs::write(
            home.path().join("config.toml"),
            "cli_auth_credentials_store = \"file\"\n",
        )
        .unwrap();
        let result =
            request_refresh(&installation, home.path(), Some("http://127.0.0.1:9")).unwrap();
        assert_eq!(result.0, MaintenanceStatus::NeedsLogin);
        let error = read_account_id(&installation, home.path()).unwrap_err();
        assert_eq!(
            error.message_key,
            Some("migration.loginIdentityUnavailable")
        );
    }
}
